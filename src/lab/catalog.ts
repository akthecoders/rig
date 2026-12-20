import {createHash} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {lexicalTerms,relatedKinds} from './intents.ts'
import {discoveryChannels,protocol,type CapabilityInventory,type InventoryRoute} from './broker.ts'
import {cases,datasets,routes,seed,sourceFor,sources,type Source,type Dataset,type Route} from '../../fixtures/lab/seeds.ts'

// These are the only read mappings the fictional broker implements. Neither
// descriptors, observations nor feedback can add a mapping to this table.
const topics:Record<Source,string>={
  directory:'person people identity username email engineer user',
  tracker:'ticket issue gus feature dev work item backlog',
  forge:'repository git github pull request pr commit change review code',
  ci:'build checks integration tests pipeline',
  catalog:'service contract api limit dependency owner',
  pager:'pagerduty alert page incident inc triage',
  release:'deploy deployment release rollback rollout falcon',
  monitoring:'metric metrics latency p95 log logs argus timeout',
  rotation:'responder oncall rotation shift call'
}
const names=new Set(sources.map(source=>source+'.read'))
// Reuse the trusted topic vocabulary for matching descriptor names only.
// Matching a name conveys no permission to invoke it.
export function toolTopics(name:string){
  const source=sources.find(s=>name==='read_'+s)
  return {source,words:source?topics[source].split(' '):[]}
}
const ttl=300_000
type Item={capability:string,support:string[],helpful:boolean|null}
type Snapshot={dataset:Dataset,route:Route,authority:string,items:Item[],inventory?:CapabilityInventory}
const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const unavailable=():never=>{throw Error('NOT_AVAILABLE')}

export function installCatalog(db:DatabaseSync){
  db.exec(`CREATE TABLE IF NOT EXISTS lab_catalog(
    project_id TEXT PRIMARY KEY, grant_revision INTEGER NOT NULL CHECK(grant_revision>0),
    discovered INTEGER NOT NULL, snapshot TEXT NOT NULL CHECK(json_valid(snapshot))
  ) STRICT`)
}
export function purgeCatalog(db:DatabaseSync,p:string){
  db.prepare('DELETE FROM lab_catalog WHERE project_id=?').run(p)
}
function read(db:DatabaseSync,p:string,revision:number,refresh=false){
  const row=db.prepare('SELECT discovered,snapshot FROM lab_catalog WHERE project_id=? AND grant_revision=?').get(p,revision)
  if(!row)return
  const age=Date.now()-Number(row.discovered)
  if(age<0||(!refresh&&age>=ttl))return
  const state:Snapshot=JSON.parse(String(row.snapshot))
  if(!datasets.includes(state.dataset)||!routes.includes(state.route))return
  state.items=state.items.filter(i=>names.has(i.capability))
  return state
}

const healthStates=new Set(['reachable','partial','schema_changed','denied','timeout','rate_limited','unavailable'])
function verifiedInventory(input:Record<string,any>,route:Route,capabilities:string[]):CapabilityInventory|undefined{
  const channels=discoveryChannels(route)
  if(!input||!Number.isSafeInteger(input.checkedAt)||input.checkedAt>Date.now()||input.checkedAt<Date.now()-60_000||
     !Array.isArray(input.routes)||input.routes.length!==channels.length||
     !Array.isArray(input.capabilities)||input.capabilities.length>sources.length)return
  const routes:InventoryRoute[]=[]
  for(const channel of channels){
    const matches=input.routes.filter((item:InventoryRoute)=>item?.channel===channel)
    if(matches.length!==1)return
    const row=matches[0] as InventoryRoute
    if(row.protocol!==protocol[channel]||!healthStates.has(row.status)||
       !Number.isSafeInteger(row.observedMs)||row.observedMs<0||row.observedMs>60_000)return
    routes.push({channel,protocol:protocol[channel],status:row.status,observedMs:row.observedMs,capabilityCount:0})
  }
  const seen=new Set<string>()
  const entries:CapabilityInventory['capabilities']=[]
  for(const row of input.capabilities){
    if(!row||!names.has(row.id)||seen.has(row.id)||row.contract!=='fixture.read.v1'||!Array.isArray(row.channels)||
       !row.channels.length||row.channels.length>channels.length||new Set(row.channels).size!==row.channels.length||
       row.channels.some((channel:unknown)=>!routes.some(item=>item.channel===channel&&item.status==='reachable')))return
    seen.add(row.id)
    if(!capabilities.includes(row.id))continue
    const verified=channels.filter(channel=>row.channels.includes(channel))
    entries.push({id:row.id,contract:'fixture.read.v1',channels:verified})
    for(const item of routes)if(verified.includes(item.channel))item.capabilityCount++
  }
  if(capabilities.some(item=>!seen.has(item)))return
  const verified=routes.filter(item=>item.status==='reachable').length
  return {status:verified===routes.length?'complete':verified?'partial':'unavailable',
    checkedAt:input.checkedAt,routes,capabilities:entries}
}

// Only the dispatcher calls this with the complete broker report, under its
// live grant check and transaction. Replace the entire snapshot in one write.
// Removing a capability removes its support and vote even if it returns later.
export function updateCatalog(db:DatabaseSync,p:string,grantRevision:number,report:Record<string,any>){
  const {dataset,route,capabilities,observations}=report
  const discard=()=>{db.prepare('DELETE FROM lab_catalog WHERE project_id=? AND grant_revision<=?').run(p,grantRevision)}
  if(!datasets.includes(dataset)||!routes.includes(route)||report.synthetic!==true||
     !Array.isArray(capabilities)||capabilities.length>sources.length||
     !Array.isArray(observations)||observations.length>256)return discard()
  const scenario=report.case??cases[dataset as Dataset][0]
  if(!cases[dataset as Dataset].includes(scenario)&&
     !(dataset==='relay'&&['feature','incident','changed'].includes(scenario)))return discard()
  const fixture=seed(dataset,scenario,report.asOf,scenario==='changed'?'tighten':undefined)
  if(scenario==='revoke'||scenario==='revoked')fixture.revoke(dataset==='work'?'operations':'contract.read')
  const authority=digest([1,dataset,route,fixture.org,fixture.project,fixture.caller,fixture.generation])
  const prior=read(db,p,grantRevision,true)
  const eligible=fixture.allowed().map(source=>source+'.read').filter(capability=>capabilities.includes(capability))
  const inventory=report.inventory===undefined?undefined:verifiedInventory(report.inventory,route,eligible)
  if(report.inventory!==undefined&&!inventory)return discard()
  const items:Item[]=[]
  for(const source of fixture.allowed()){
    const capability=source+'.read'
    if(!eligible.includes(capability))continue
    const old=prior?.authority===authority?prior.items.find(i=>i.capability===capability):undefined
    // Reconstruct approved IDs using the same normalized identity as the
    // fixture broker. Persist no record, credential, label from upstream or query.
    const observed=new Set(observations.filter(o=>o?.source===source).map(o=>o.evidenceId))
    const known=observed.size||old?.support.length?
      fixture.read(source).map(r=>digest([fixture.org,r.project,source,r.kind,r.id,r.revision,r.value])):[]
    const support=known.filter(id=>observed.has(id)||old?.support.includes(id))
    const previous=prior?.inventory?.capabilities.find(item=>item.id===capability)
    const current=inventory?.capabilities.find(item=>item.id===capability)
    const drift=old?.support.some(id=>!support.includes(id))||
      previous&&current&&digest(previous.channels)!==digest(current.channels)
    items.push({capability,support,helpful:drift?null:old?.helpful??null})
  }
  const snapshot:Snapshot={dataset,route,authority,items,inventory}
  db.prepare(`INSERT INTO lab_catalog VALUES(?,?,?,?)
    ON CONFLICT(project_id) DO UPDATE SET grant_revision=excluded.grant_revision,
    discovered=excluded.discovered,snapshot=excluded.snapshot
    WHERE excluded.grant_revision>=lab_catalog.grant_revision`)
    .run(p,grantRevision,Date.now(),JSON.stringify(snapshot))
}

export function catalogCoverage(db:DatabaseSync,p:string,grantRevision:number){
  const snapshot=read(db,p,grantRevision)
  if(!snapshot)return {status:'refresh_required' as const,routes:[]}
  return snapshot.inventory??{status:'metadata_unavailable' as const,routes:[]}
}

export function feedback(db:DatabaseSync,p:string,grantRevision:number,capability:string,helpful:boolean){
  if(typeof helpful!=='boolean'||!names.has(capability))return unavailable()
  const snapshot=read(db,p,grantRevision)
  const item=snapshot?.items.find(i=>i.capability===capability)
  if(!snapshot||!item)return unavailable()
  // A single replaceable local preference. Repeating the vote cannot increase
  // its weight, extend freshness or count as corroborating evidence.
  const previous=JSON.stringify(snapshot)
  item.helpful=helpful
  const {changes}=db.prepare('UPDATE lab_catalog SET snapshot=? WHERE project_id=? AND grant_revision=? AND snapshot=?')
    .run(JSON.stringify(snapshot),p,grantRevision,previous)
  if(Number(changes)!==1)return unavailable()
  return {decision:helpful?'helpful':'unhelpful'}
}

export function rankCatalog(db:DatabaseSync,p:string,grantRevision:number,query=''){
  const snapshot=read(db,p,grantRevision)
  if(!snapshot)return []
  if(typeof query!=='string')return unavailable()
  const phrase=query.slice(0,200).trim()
  const needle=phrase.toLowerCase()
  const relevant=new Set(relatedKinds(phrase).map(sourceFor))
  const words=new Set(lexicalTerms(phrase))
  // Give an explicit provider name priority over a weak term shared with
  // another source. Feedback remains a tiebreaker within a relevance group.
  const relevance=new Map<string,number>()
  const order={exact:2,topic:1,none:0}
  const vote=(helpful:boolean|null)=>helpful===null?0:helpful?1:-1
  const {dataset,route}=snapshot
  const health=new Map(snapshot.inventory?.routes.map(row=>[row.channel,row]))
  return snapshot.items.map(({capability,support,helpful})=>{
    const source=capability.split('.')[0] as Source
    const exact=needle===capability||needle===source
    const affinity=topics[source].split(' ').filter(word=>words.has(word)).length
    const score=Number(words.has(source))*2+Number(relevant.has(source))*2+Math.min(2,affinity)
    relevance.set(capability,score)
    const match=exact?'exact' as const:score?'topic' as const:'none' as const
    const item=snapshot.inventory?.capabilities.find(item=>item.id===capability)
    const channels=item?.channels??[]
    return {capability,dataset,route,evidenceCount:support.length,helpful,match,channels,contract:item?.contract,
      coverage:snapshot.inventory?.status??'metadata_unavailable',
      reasons:[...(match==='exact'?['Exact capability name']:match==='topic'?['Relevant to the requested evidence']:[]),
        ...(support.length?['Has permitted prior evidence']:[]),
        ...(channels.length?['Listed by current fictional metadata']:[])]}
  }).sort((a,b)=>order[b.match]-order[a.match]||relevance.get(b.capability)!-relevance.get(a.capability)!||
    Number(b.evidenceCount>0)-Number(a.evidenceCount>0)||
    vote(b.helpful)-vote(a.helpful)||b.channels.length-a.channels.length||
    Math.min(60_001,...a.channels.map(channel=>health.get(channel)?.observedMs??60_001))-
      Math.min(60_001,...b.channels.map(channel=>health.get(channel)?.observedMs??60_001))||
    a.capability.localeCompare(b.capability,'en'))
}
