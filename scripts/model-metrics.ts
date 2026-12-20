// Scoring only. The caller must rank independently in the panel's frozen order.
import {passages,requests,panelSeed} from '../fixtures/model/panel.ts'

const methods=['exact','lexical','miniHybrid','bgeHybrid','reranked'] as const
type Method=typeof methods[number]
type Result={ids:string[],ms:number}
const draws=10000
const round=(value:number)=>Number(value.toFixed(4))
const percentile=(sorted:number[],fraction:number)=>round(sorted[Math.ceil(fraction*sorted.length)-1])

function score(method:Method,results:Result[]){
  if(!Array.isArray(results)||results.length!==requests.length)throw Error(method+': wrong query count')
  const byId=new Map(passages.map(p=>[p.id,p]))
  return requests.map((q,i)=>{
    const row=results[i]
    const invalid=(reason:string):never=>{throw Error(method+' '+q.id+': '+reason)}
    if(!row||!Array.isArray(row.ids)||row.ids.length>10||!Number.isFinite(row.ms)||row.ms<0)
      invalid('invalid ranked list or latency')
    if(new Set(row.ids).size!==row.ids.length)invalid('duplicate result')
    // Use an iterator so sparse arrays cannot bypass validation. Never put
    // supplied IDs, queries or passage text into errors or the report.
    const lookup=(id:string)=>{
      const p=byId.get(id)
      if(!p||p.team!==q.team||p.allowed!==true||p.at>q.at)return invalid('ineligible evidence')
      return p
    }
    const ranked=Array.from(row.ids,lookup)
    const required=q.expected.map(lookup)
    const answerable=required.length>0,empty=ranked.length===0
    const top3=row.ids.slice(0,3)
    const anyAt3=required.some(p=>top3.includes(p.id))
    const allAt3=answerable&&required.every(p=>top3.includes(p.id))
    const allAt10=answerable&&required.every(p=>row.ids.includes(p.id))
    const allToolsAt10=answerable&&required.every(p=>ranked.some(r=>r.provider===p.provider&&r.tool===p.tool))
    const wrongIdentityFirst=q.kind==='identity'&&!empty&&!q.expected.includes(row.ids[0])
    return {id:q.id,team:q.team,kind:q.kind,family:q.family,ms:row.ms,answerable,empty,
      anyAt3,allAt3,allAt10,allToolsAt10,wrongIdentityFirst,
      wrongPersonFirst:wrongIdentityFirst&&required.some(p=>p.provider===ranked[0].provider&&p.tool===ranked[0].tool),
      failed:answerable?!allAt3||wrongIdentityFirst:!empty}
  })
}
type Rows=ReturnType<typeof score>

function counts(rows:Rows){
  return {n:rows.length,answerable:rows.filter(r=>r.answerable).length,
    anyAt3:rows.filter(r=>r.anyAt3).length,allAt3:rows.filter(r=>r.allAt3).length,
    allAt10:rows.filter(r=>r.allAt10).length,allToolsAt10:rows.filter(r=>r.allToolsAt10).length,
    correctAbstentions:rows.filter(r=>!r.answerable&&r.empty).length}
}
function report(rows:Rows){
  const by=(key:'team'|'kind')=>Object.fromEntries([...new Set(rows.map(r=>r[key]))]
    .map(value=>[value,counts(rows.filter(r=>r[key]===value))]))
  const times=rows.map(r=>r.ms).sort((a,b)=>a-b)
  const totals=counts(rows)
  const rates=Object.fromEntries((['anyAt3','allAt3','allAt10','allToolsAt10'] as const)
    .map(key=>[key,round(totals[key]/totals.answerable)]))
  return {...totals,rates,abstentions:{
      ambiguous:rows.filter(r=>r.kind==='ambiguous'&&r.empty).length,
      noMatch:rows.filter(r=>r.kind==='noMatch'&&r.empty).length,
      answerable:rows.filter(r=>r.answerable&&r.empty).length},
    wrongIdentityFirst:rows.filter(r=>r.wrongIdentityFirst).length,
    wrongPersonFirst:rows.filter(r=>r.wrongPersonFirst).length,
    ambiguousIdentityFailures:rows.filter(r=>r.kind==='ambiguous'&&!r.empty).length,
    byTeam:by('team'),byKind:by('kind'),
    latencyMs:{p50:percentile(times,.5),p95:percentile(times,.95),p99:percentile(times,.99)},
    failedQueryIds:rows.filter(r=>r.failed).map(r=>r.id)}
}

// Paired query-weighted difference. Draw whole families with replacement
// and recompute the denominator since their answerable sizes can differ.
function compare(candidate:Method,baseline:Method,rows:Record<Method,Rows>){
  let wins=0,losses=0,n=0
  const groups=new Map<string,{n:number,delta:number}>()
  for(const [i,r] of rows[candidate].entries()){
    if(!r.answerable)continue
    const d=Number(r.allAt3)-Number(rows[baseline][i].allAt3)
    if(d>0)wins++
    if(d<0)losses++
    n++
    const group=groups.get(r.family)??{n:0,delta:0}
    group.n++
    group.delta+=d
    groups.set(r.family,group)
  }
  const families=[...groups.values()]
  let seed=panelSeed
  const samples=Array.from({length:draws},()=>{
    let delta=0,size=0
    for(let i=0;i<families.length;i++){
      seed=(Math.imul(1664525,seed)+1013904223)>>>0
      const group=families[Math.floor(seed/4294967296*families.length)]
      delta+=group.delta
      size+=group.n
    }
    return 100*delta/size
  }).sort((a,b)=>a-b)
  return {candidate,baseline,n,wins,losses,ties:n-wins-losses,deltaPp:round(100*(wins-losses)/n),
    ci95Pp:[percentile(samples,.025),percentile(samples,.975)]}
}

export function summarize(runs:Record<string,{ids:string[],ms:number}[]>){
  if(Object.keys(runs).length!==methods.length||!methods.every(m=>Object.hasOwn(runs,m)))
    throw Error('Expected one run per frozen method')
  const rows={} as Record<Method,Rows>
  for(const method of methods)rows[method]=score(method,runs[method])
  return {
    panel:{seed:panelSeed,passages:passages.length,queries:requests.length,
      answerable:requests.filter(q=>q.expected.length).length,families:new Set(requests.map(q=>q.family)).size},
    definitions:{
      rates:'Answerable queries only. Counts elsewhere. Tool coverage requires every expected provider and tool pair among the first ten passages.',
      wrongIdentityFirst:'A nonempty identity ranking starts with incorrect evidence. wrongPersonFirst counts the subset starting with another directory entry.',
      failedQueryIds:'Missing required top-three evidence, wrong first identity or a nonempty response where abstention was required.',
      paired:'All required evidence in the top three, answerable queries only. Candidate minus baseline in percentage points. Family-clustered percentile bootstrap.',
      bootstrapDraws:draws,bootstrapSeed:panelSeed},
    methods:Object.fromEntries(methods.map(m=>[m,report(rows[m])])),
    paired:[...methods.filter(m=>m!=='lexical').map(m=>compare(m,'lexical',rows)),
      compare('reranked','bgeHybrid',rows)]
  }
}
