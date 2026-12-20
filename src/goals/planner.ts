import {digest, fail, isRecord, only, textField, type Data} from '../contracts.ts';

export type Criterion = {
  type:'contains'|'absent'|'research'|'human';
  query:string;
  sourceIds?:string[];
  sourceKind?:string;
  maxAgeSeconds?:number;
};
export type Source = {id:string;name:string;kind:string;revision:string;bytes:number;complete?:boolean;read:()=>string};
export type Observation = {sourceId:string;revision:string;criterionId:string;observedAt:number;line:number;column:number};
export type Budget = {calls:number;bytes:number;spentCalls:number;spentBytes:number};
export type Verdict = 'satisfied'|'disproved'|'unknown';
export const criterionId = (c:Criterion) => digest(c);
export const maximum = {calls:12,bytes:2*1024*1024,observation:256*1024,nodes:6};
function integer(value:unknown,min:number,max:number){
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)fail(400,'Invalid goal limit.');
  return value;
}
export function newBudget(value:unknown):Budget{
  if(value!==undefined)only(value as Data,'calls bytes');
  const v=value as Data|undefined;
  return {calls:integer(v?.calls===undefined?12:v.calls,1,12),bytes:integer(v?.bytes===undefined?maximum.bytes:v.bytes,1,maximum.bytes),spentCalls:0,spentBytes:0};
}
function ids(v:unknown,max:number){
  if(!Array.isArray(v)||v.length<1||v.length>max)fail(400,'Choose a bounded list of source references.');
  const entries=v.map(s=>textField(s,220));
  if(new Set(entries).size!==entries.length)fail(400,'Repeated source reference.');
  return entries;
}
// Decompose only explicitly separated intentions. Quoted data and code may
// contain sequencing words. A clause proposes evidence checks, never effects.
export function researchCriteria(outcome:string):Criterion[]{
  const clauses=/["`“”]/u.test(outcome)?[outcome]:outcome.split(/(?:\s*(?:;|\n)\s*|,?\s+(?:and then|then|after that|also check)\s+)/iu);
  const distinct=[...new Set(clauses.map(c=>c.trim()).filter(Boolean))];
  const queries=distinct.length>=2&&distinct.length<=6&&distinct.every(c=>c.length>=3)?distinct:[outcome];
  return queries.map(query=>({type:'research',query}));
}
export function criteria(input:unknown,outcome:string):Criterion[]{
  if(input===undefined)return researchCriteria(outcome);
  if(!Array.isArray(input)||!input.length||input.length>6)fail(400,'Choose one to six observable criteria.');
  const parsed=input.map((row:unknown):Criterion=>{
    if(!isRecord(row))fail(400,'Expected a typed criterion.');
    only(row,'type query sourceKind sourceIds maxAgeSeconds');
    if(!['contains','absent','human','research'].includes(row.type))fail(400,'Unknown goal criterion.');
    const criterion:Criterion={type:row.type,query:textField(row.query,2000)};
    if(row.sourceIds!==undefined)criterion.sourceIds=ids(row.sourceIds,24).sort();
    if(row.sourceKind!==undefined)criterion.sourceKind=textField(row.sourceKind,60);
    if(row.maxAgeSeconds!==undefined)criterion.maxAgeSeconds=integer(row.maxAgeSeconds,1,86400*30);
    return criterion;
  });
  if(new Set(parsed.map(criterionId)).size!==parsed.length)fail(400,'Repeated criterion.');
  return parsed;
}
export function proposal(value:unknown):string[]{
  if(value===undefined)return [];
  if(!isRecord(value))fail(400,'Expected a versioned proposal.');
  only(value,'version sourceIds');
  if(value.version!==1)fail(400,'Unsupported proposal version.');
  return ids(value.sourceIds,6);
}
const stopwords=new Set('a an are as at be by can did do does for from how i in into is it me of on or our that the their there this to we what which who why will with would and please find show'.split(' '));
const terms=(s:string)=>new Set((s.toLowerCase().match(/[\p{L}\p{N}_]+/gu)??[]).filter(w=>!stopwords.has(w)));
function matches(query:Set<string>,text:string){
  let count=0;
  for(const word of terms(text))if(query.has(word))count++;
  return count;
}
export function observe(c:Criterion,s:Source,body:string,now:number):Observation{
  let line=0,column=0;
  if(c.type==='research'){
    const query=terms(c.query);
    let best=0;
    const lines=body.split(/\r\n|\n|\r/);
    for(let i=0;i<lines.length;i++){
      const score=matches(query,lines[i]);
      if(score>best){best=score;line=i+1;column=1;}
    }
  }else{
    const at=body.indexOf(c.query);
    if(at>=0){
      const prefix=body.slice(0,at).split(/\r\n|\n|\r/);
      line=prefix.length;column=prefix.at(-1)!.length+1;
    }
  }
  return {sourceId:s.id,revision:s.revision,criterionId:criterionId(c),observedAt:now,line,column};
}

export function assess(criteria:Criterion[],sources:Source[],observations:Observation[],now:number){
  return criteria.map(c=>{
    const key=criterionId(c);
    const eligible=sources.filter(s=>(!c.sourceIds||c.sourceIds.includes(s.id))&&(!c.sourceKind||s.kind===c.sourceKind));
    const current=observations.filter(o=>o.criterionId===key&&eligible.some(s=>s.id===o.sourceId&&s.revision===o.revision)
      &&o.observedAt<=now&&(!c.maxAgeSeconds||now-o.observedAt<c.maxAgeSeconds*1000));
    const pending=eligible.filter(s=>!current.some(o=>o.sourceId===s.id));
    const matched=current.filter(o=>o.line>0);
    const complete=!!c.sourceIds&&current.length===c.sourceIds.length&&eligible.every(s=>s.complete!==false);
    let status:Verdict='unknown';
    let reason='Review the missing snapshot evidence.';
    if(c.type==='human'){
      reason='This criterion requires a decision by the engineer.';
    }else if(c.type==='research'){
      reason=matched.length?'Review the cited lines to decide the outcome.':'No relevant lines have been observed.';
    }else if(matched.length){
      status=c.type==='contains'?'satisfied':'disproved';
      reason='An authorized snapshot contains the exact text.';
    }else if(complete){
      status=c.type==='absent'?'satisfied':'disproved';
      reason='Every explicitly named snapshot was checked for the exact text.';
    }else if(!pending.length){
      reason=eligible.some(s=>s.complete===false)?'The source projection is incomplete. Absence requires complete snapshots.':c.sourceIds?'One or more required snapshots are unavailable.':'Select the complete source set before concluding absence.';
    }
    const evidence=(matched.length?matched:current).slice(0,24).map(o=>{
      const s=eligible.find(s=>s.id===o.sourceId)!;
      return {sourceId:o.sourceId,name:s.name,revision:o.revision,line:o.line,column:o.column,observedAt:o.observedAt,
        classification:'observed',coverage:s.complete===false?'partial private snapshot':'current private snapshot',verifier:'snapshot.text.v1'};
    });
    return {criterion:c,key,status,reason,evidence,pending,matched:matched.length};
  });
}

export function plan(rows:ReturnType<typeof assess>,budget:Budget,priority:string[]){
  const candidates=new Map<string,{source:Source;keys:string[];score:number}>();
  if(!rows.some(r=>r.status==='disproved')){
    for(const r of rows){
      if(r.status!=='unknown'||r.criterion.type==='human'||(r.criterion.type==='research'&&r.matched))continue;
      const q=terms(r.criterion.query);
      for(const s of r.pending){
        if(s.bytes>maximum.observation||s.bytes>budget.bytes-budget.spentBytes)continue;
        const candidate=candidates.get(s.id)??{source:s,keys:[],score:0};
        candidate.keys.push(r.key);
        candidate.score+=1+matches(q,s.name+' '+s.kind)+(r.criterion.sourceIds?2:0);
        candidates.set(s.id,candidate);
      }
    }
  }
  if(priority.some(id=>!candidates.has(id)))fail(400,'The proposed source is outside the unresolved criteria or budget.');
  const rank=(id:string)=>{const index=priority.indexOf(id);return index<0?Number.MAX_SAFE_INTEGER:index;};
  const ranked=[...candidates.values()].sort((a,b)=>rank(a.source.id)-rank(b.source.id)||b.score-a.score||a.source.name.localeCompare(b.source.name,'en')||a.source.id.localeCompare(b.source.id,'en'));
  const nodes=[];
  let remaining=budget.bytes-budget.spentBytes;
  for(const row of ranked){
    if(nodes.length>=Math.min(maximum.nodes,budget.calls-budget.spentCalls))break;
    if(row.source.bytes>remaining)continue;
    remaining-=row.source.bytes;
    nodes.push({nodeId:digest([row.source.id,row.source.revision,row.keys]),sourceId:row.source.id,name:row.source.name,
      revision:row.source.revision,criteria:row.keys,capability:'snapshot.read.v1',destination:'local',effect:'read',
      prerequisites:[],bytes:row.source.bytes,reason:'Read the current snapshot for the unresolved criteria.'});
  }
  return nodes;
}
