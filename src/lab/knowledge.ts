import {DatabaseSync} from 'node:sqlite'
import {lexicalTerms,normalize,relatedKinds} from './intents.ts'
import type {Observation} from './broker.ts'

type Entry=Omit<Observation,'route'|'evidenceId'>
type Candidate={evidence:string;body:string}
type Hit={evidenceId:string,id:string,kind:string,revision:string,score:number,byteSpan:[number,number]}

// Search a normalized copy, keeping the exact observation for revision,
// offsets and provenance. JSON syntax and retrieval timestamps add noise.
function searchable(fact:Entry){
  const fields=Object.entries(fact.value).flatMap(([key,v])=>{
    if(v==null||typeof v==='object'&&!Array.isArray(v))return []
    if(Array.isArray(v))return [key,...v.filter(x=>typeof x==='string')]
    return [key,String(v)]
  })
  return normalize([fact.id,fact.source,fact.kind,fact.revision,...fields].join(' '))
}

// Only reviewed relationships are traversable. Shared words, timestamps,
// revision labels and matching aliases alone cannot connect records.
function links(f:Entry){
  const keys:string[]=[]
  const add=(pair:string,...parts:unknown[])=>{
    if(parts.every(s=>typeof s==='string'&&s.length>0))keys.push(JSON.stringify([f.project,pair,...parts]))
  }
  const v=f.value
  if(f.kind==='merge'||f.kind==='build')add('merge/build',v.commitAlias)
  if(f.kind==='build'||f.kind==='deployment')add('build/deployment',v.artifact)
  if(f.kind==='deployment'||f.kind==='rollback')
    add('deployment/rollback',f.kind==='rollback'?v.reverses:f.id,v.artifact,v.service,v.environment)
  if(f.kind==='shift')add('person/shift',v.responder)
  if(f.kind==='person')add('person/shift',f.id)
  if(f.kind==='service'||f.kind==='shift')add('service/shift',f.kind==='service'?v.owner:v.team)
  if(f.kind==='review')add('link/review',v.source,v.requestedFrom)
  if(f.kind==='link')add('link/review',v.source,v.accountId)
  if(f.kind==='ci-list'&&v.complete===true&&Array.isArray(v.checks))
    for(const check of v.checks.slice(0,20))add('ci/ci-list',f.revision,check)
  if(f.kind==='ci')add('ci/ci-list',f.revision,f.id)
  return keys
}

// One namespace per approved fixture identity. A broker may explicitly pass
// the complete set of allowed projected projects. Otherwise pin the first.
export class KnowledgeIndex {
  private db=new DatabaseSync(':memory:')
  private active:()=>boolean
  private projects?:Set<string>
  constructor(active:()=>boolean,projects?:Iterable<string>){
    this.active=active
    if(projects)this.projects=new Set(projects)
    this.db.exec(
      "CREATE TABLE facts(evidence TEXT PRIMARY KEY,subject TEXT NOT NULL,generation INTEGER NOT NULL,"+
      "body TEXT NOT NULL,current INTEGER NOT NULL CHECK(current IN (0,1)),UNIQUE(subject,generation)) STRICT;"+
      "CREATE UNIQUE INDEX head ON facts(subject) WHERE current=1;"+
      "CREATE INDEX record_id ON facts(lower(json_extract(body,'$.id')),evidence) WHERE current=1;"+
      "CREATE INDEX record_kind ON facts(json_extract(body,'$.kind'),evidence) WHERE current=1;"+
      "CREATE TABLE routes(evidence TEXT REFERENCES facts(evidence) ON DELETE CASCADE,channel TEXT NOT NULL,PRIMARY KEY(evidence,channel)) STRICT;"+
      "CREATE TABLE links(edge TEXT,evidence TEXT REFERENCES facts(evidence) ON DELETE CASCADE,PRIMARY KEY(edge,evidence)) STRICT;"+
      "CREATE INDEX links_by_fact ON links(evidence);"+
      "CREATE VIRTUAL TABLE terms USING fts5(evidence UNINDEXED,words,tokenize='porter unicode61');"
    )
  }
  close(){this.db.close()}
  private guard(){
    if(this.active()!==true){
      this.db.exec('DELETE FROM terms; DELETE FROM links; DELETE FROM routes; DELETE FROM facts;')
      throw new Error('ACCESS_DENIED')
    }
  }
  put(row:Observation,expected?:string) {
    this.guard()
    const {route,evidenceId,...fact}=row
    this.projects??=new Set([row.project])
    if(!this.projects.has(row.project))throw new Error('ACCESS_DENIED')
    const subject=JSON.stringify([row.project,row.source,row.kind,row.id])
    const db=this.db
    db.exec('BEGIN IMMEDIATE')
    try{
      const head=db.prepare('SELECT evidence,generation,body FROM facts WHERE subject=? AND current=1').get(subject)
      if(head?.evidence!==evidenceId){
        if(head?.evidence!==expected)throw new Error('STALE_EVIDENCE')
        if(head){
          db.prepare('UPDATE facts SET current=0 WHERE evidence=?').run(expected!)
          db.prepare('DELETE FROM terms WHERE evidence=?').run(expected!)
          db.prepare('DELETE FROM links WHERE evidence=?').run(expected!)
        }
        db.prepare('INSERT INTO facts VALUES(?,?,?,?,1)').run(evidenceId,subject,Number(head?.generation??0)+1,JSON.stringify(fact))
        db.prepare('INSERT INTO terms VALUES(?,?)').run(evidenceId,searchable(fact))
        for(const edge of links(fact))db.prepare('INSERT OR IGNORE INTO links VALUES(?,?)').run(edge,evidenceId)
      }else{
        const old:Entry=JSON.parse(String(head.body))
        if(old.revision!==fact.revision||JSON.stringify(old.value)!==JSON.stringify(fact.value))throw new Error('CONFLICTING_EVIDENCE')
      }
      db.prepare('INSERT OR IGNORE INTO routes VALUES(?,?)').run(evidenceId,route)
      db.exec('COMMIT')
      return head?.evidence!==evidenceId
    }catch(e){db.exec('ROLLBACK');throw e}
  }
  private lookup(column:'kind'|'id',values:string[]){
    if(!values.length)return []
    const field=column==='id'?"lower(json_extract(body,'$.id'))":"json_extract(body,'$.kind')"
    const args=values.map(()=>'?').join(',')
    return this.db.prepare('SELECT evidence,body FROM facts WHERE current=1 AND '+field+
      ' IN ('+args+') ORDER BY evidence LIMIT 50').all(...values) as Candidate[]
  }
  private expand(seeds:string[]){
    if(!seeds.length)return []
    // Depth one, both endpoints still active. Do not walk from another
    // link, or from one object to an unrelated object of the same kind.
    const args=seeds.map(()=>'?').join(',')
    return this.db.prepare("SELECT DISTINCT b.evidence,b.body FROM facts a JOIN links x ON x.evidence=a.evidence "+
      "JOIN links y ON y.edge=x.edge JOIN facts b ON b.evidence=y.evidence "+
      "WHERE a.current=1 AND b.current=1 AND a.evidence IN ("+args+") "+
      "AND json_extract(a.body,'$.kind')<>json_extract(b.body,'$.kind') ORDER BY b.evidence LIMIT 20")
      .all(...seeds) as Candidate[]
  }
  search(query:string,limit=25) {
    this.guard()
    const needle=query.trim().toLowerCase()
    const ids=[needle,...needle.match(/[\p{Letter}\p{Number}]+(?:[-_.\/][\p{Letter}\p{Number}]+)+/gu)??[]]
    const exact=this.lookup('id',[...new Set(ids)].slice(0,16))
    const terms=lexicalTerms(query)
    const lexical=terms.length?this.db.prepare('SELECT terms.evidence,body FROM terms JOIN facts ON terms.evidence=facts.evidence '+
      'WHERE current=1 AND terms MATCH ? ORDER BY rank,terms.evidence LIMIT 50')
      .all(terms.map(t=>'"'+t+'"').join(' OR ')) as Candidate[]:[]
    const kinds=relatedKinds(query)
    const structured=this.lookup('kind',kinds)
    const hits=new Map<string,Hit>()
    for(const branch of [exact,lexical,structured]){
      branch.forEach(({evidence,body},index)=>{
        const {id,kind,revision}:Entry=JSON.parse(body)
        const score=(hits.get(evidence)?.score??0)+(branch===structured?1.05:1)/(61+index)
        hits.set(evidence,{evidenceId:evidence,id,kind,revision,score,byteSpan:[0,Buffer.byteLength(body)]})
      })
    }
    const exactIds=new Set(exact.map(r=>r.evidence))
    const order=(a:Hit,b:Hit)=>Number(b.id.toLowerCase()===needle)-Number(a.id.toLowerCase()===needle)||
      Number(exactIds.has(b.evidenceId))-Number(exactIds.has(a.evidenceId))||b.score-a.score||a.evidenceId.localeCompare(b.evidenceId)
    const basis=exact.length?exact.map(h=>h.evidence):[...hits.values()].sort(order).slice(0,3).map(h=>h.evidenceId)
    for(const [i,{evidence,body}] of this.expand(basis).entries()){
      const {id,kind,revision}:Entry=JSON.parse(body)
      const found=hits.get(evidence)
      // Keep related results below direct matches unless the user asked
      // for this type or an exact identifier anchors the relationship.
      if(!found&&!exactIds.size&&!kinds.includes(kind))continue
      const score=(found?.score??0)+(kinds.includes(kind)?0.4:0.1)/(61+i)
      hits.set(evidence,{evidenceId:evidence,id,kind,revision,score,byteSpan:[0,Buffer.byteLength(body)]})
    }
    this.guard()
    return [...hits.values()].sort(order).slice(0,Math.min(25,Math.max(0,limit)))
  }
}
