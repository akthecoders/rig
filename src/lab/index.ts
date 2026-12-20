import {z} from 'zod'
import {cases,datasets,routes,seed,sources,type Dataset,type Seed,type Source} from '../../fixtures/lab/seeds.ts'
import {discoverCapabilities,readSources,type Observation} from './broker.ts'
import {conclude,people,readPlan,reviewStatus} from './answers.ts'
import {KnowledgeIndex} from './knowledge.ts'
import {relatedKinds} from './intents.ts'

const schema=z.strictObject({
  dataset:z.enum(datasets).optional(),case:z.string().max(40).optional(),
  route:z.enum(routes).default('mixed'),
  operation:z.enum(['cases','capabilities','people','search','query']).default('query'),
  query:z.string().trim().min(1).max(200).optional(),
  asOf:z.iso.datetime({precision:0}).optional()
})

const defaults={work:'me',media:'reuse',relay:'journey'}
const variants={work:[],media:[],relay:['incident','feature','changed']} as const
function scenarioFor(dataset:Dataset,id?:string) {
  const scenario=id??defaults[dataset]
  if(![...cases[dataset],...variants[dataset]].includes(scenario))throw new Error('UNKNOWN_CASE')
  return scenario
}

// Explicit identities and exact revision checks cannot be inferred by text
// similarity. Only join verified accounts and currently visible records.
function requiredEvidence(state:Seed,rows:Observation[],query:string){
  const kinds=relatedKinds(query)
  if(query.includes('@')){
    const handles=query.match(/(?:[\w.+-]+:?)?@[\w.-]+/g)??[]
    const result=handles.length===1?people(rows,handles[0].replace(/[.]+$/,'')):undefined
    if(!result?.matches)return {evidence:[],summary:'No unique authorized identity.'}
    const principal=result.matches[0]
    if(!kinds.includes('review'))return result
    const links=rows.filter(r=>r.kind==='link'&&r.value.principal===principal)
    const relation=/\b(author\w*|opened|created)\b/i.test(query)?'author':'requestedFrom'
    const reviews=rows.filter(r=>r.kind==='review'&&r.value.state==='open'&&links.some(l=>
      l.project===r.project&&l.value.source===r.value.source&&l.value.accountId===r.value[relation]))
    return {evidence:reviews.map(r=>r.id),summary:reviews.length?reviews.map(r=>r.id).join(', '):'No matching open review.'}
  }
  const requested=query.toLowerCase().match(/\bpr-\d+\b/g)
  if(state.dataset==='work'&&requested&&(kinds.includes('ci')||/\bblocked\b/i.test(query))){
    const pr=requested.length===1?rows.find(r=>r.kind==='review'&&r.id.toLowerCase()===requested[0]):undefined
    return reviewStatus(state,rows,pr)
  }
}

// A provider can list multiple authorized versions at once. Require an
// explicit same-endpoint predecessor before excluding an obsolete contract.
// An exact ID can still retrieve that revision for a historical comparison.
function effectiveRows(rows:Observation[],query:string,asOf:string){
  const contracts=rows.filter(r=>r.kind==='contract'&&r.value.predecessor)
  return rows.filter(row=>{
    if(query.trim().toLowerCase()===row.id.toLowerCase())return true
    if(row.kind==='shift')return Date.parse(row.value.from)<=Date.parse(asOf)&&Date.parse(asOf)<Date.parse(row.value.until)
    if(row.kind!=='contract')return true
    return !contracts.some(next=>next.project===row.project&&next.value.predecessor===row.id&&
      ['service','method','path'].every(field=>row.value[field]&&next.value[field]===row.value[field]))
  })
}

/** Explicitly fictional queries. No caller, arbitrary connector, grant, URL or process override. */
export async function labQuery(input:Record<string,any>,scope?:{deadline:number;checkAccess:()=>void}):Promise<any>{
  const parsed=schema.safeParse(input)
  if(!parsed.success)throw new Error('INVALID_ARGUMENT')
  const {data:q}=parsed
  const dataset=q.dataset??(q.operation==='people'?'work':'relay')
  const key=scenarioFor(dataset,q.case)
  const route=q.route
  if(q.operation==='cases')return {synthetic:true,cases:structuredClone(cases),routes:[...routes],summary:'19 fictional scenarios on 4 routes.'}
  if((q.operation==='people'||q.operation==='search')&&!q.query)throw new Error('INVALID_ARGUMENT')
  if(q.asOf && dataset!=='relay'&&!(dataset==='media'&&key==='release'))throw new Error('INVALID_ARGUMENT')
  const state=seed(dataset,key,q.asOf,key==='changed'?'tighten':undefined)
  if(q.operation==='capabilities'){
    if(key==='revoke'||key==='revoked')state.revoke(dataset==='work'?'operations':'contract.read')
    const inventory=await discoverCapabilities(state,route,scope)
    const capabilities=inventory.capabilities.map(item=>item.id)
    const summary=inventory.status==='unavailable'?'No fictional source catalog could be verified.':
      inventory.status==='partial'?'Catalog coverage is partial. Verified routes: '+capabilities.join(', '):
      capabilities.join(', ')||'No available capabilities.'
    return {synthetic:true,dataset,case:key,route,asOf:state.asOf,capabilities,calls:0,
      inventory,answer:'catalog',summary,evidence:[],observations:[]}
  }
  const plan:Source[]=q.operation==='people'?['directory']:
    q.operation==='search'?[...sources]:readPlan(dataset,key)
  if(key==='revoke'||key==='revoked'){
    // Warm a separate, now obsolete generation. The second read must not serve any of it.
    await readSources(state,route,plan,scope)
    state.revoke(dataset==='work'?'operations':'contract.read')
  }
  const version=state.generation
  const {capabilities,calls,inventory,observations:rows}=await readSources(state,route,plan,scope)
  const common={synthetic:true,dataset,case:key,route,asOf:state.asOf,capabilities,calls,inventory}
  let report
  if(q.operation==='people'){
    report=people(rows,q.query!)
  }else if(q.operation==='search'){
    // This one request already has the broker's authorized projections.
    // A media contract and its caller may be in different projects.
    const index=new KnowledgeIndex(()=>version===state.generation,rows.map(row=>row.project))
    try{
      for(const row of effectiveRows(rows,q.query!,state.asOf))index.put(row)
      const required=requiredEvidence(state,rows,q.query!)
      const hits=required?required.evidence.slice(0,25).flatMap(id=>index.search(id,1).filter(hit=>hit.id===id)):index.search(q.query!)
      const evidence=hits.map(hit=>hit.id)
      report={answer:'search',summary:required?.summary??(evidence.join(', ')||'No matches.'),hits,evidence}
    }finally{index.close()}
  }else{
    report=conclude(state,key,rows)
  }
  const observations=rows.filter(row=>report.evidence.includes(row.id))
  if(version!==state.generation)throw new Error('ACCESS_DENIED')
  return {...common,...report,observations}
}
