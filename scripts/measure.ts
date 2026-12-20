// node scripts/measure.ts
// Offline index benchmark. Each team owns a disposable in-memory SQLite index.
// The synchronous index serves logical clients in one event loop. Each burst
// queues two requests per client before any can run. No broker or network.
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {arch,platform,release} from 'node:os'
import {sources} from '../fixtures/lab/seeds.ts'
import type {Observation} from '../src/lab/broker.ts'
import {KnowledgeIndex} from '../src/lab/knowledge.ts'

const seeds=[1741,2741,3741]
const observedAt='2026-12-20T10:42:00Z'
const descriptors=100*sources.length
const rounds=8
const start=performance.now()
const cpu=process.cpuUsage()
const ms=(n:number)=>Number(n.toFixed(3))
function timings(samples:number[]){
  const ordered=[...samples].sort((a,b)=>a-b)
  const p=(fraction:number)=>ms(ordered[Math.ceil(fraction*ordered.length)-1]!)
  return {n:samples.length,p50:p(.5),p95:p(.95),p99:p(.99),max:p(1)}
}
function hash(data:Buffer|string){
  return createHash('sha256').update(data).digest('hex')
}
function file(path:string){return hash(readFileSync(new URL(path,import.meta.url)))}
function generator(seed:number){
  let state=seed
  return (count:number)=>{
    state=(Math.imul(1664525,state)+1013904223)>>>0
    return Math.floor((state/4294967296)*count)
  }
}

function fixture(seed:number,team:number,i:number,perSource=100):Observation{
  const project='team'+team
  const source=sources[i%sources.length]!
  const id='item'+i
  const evidenceId=hash([seed,project,source,id].join('/'))
  const kind=i<perSource*sources.length?'descriptor':'record'
  return {source,kind,id,project,evidenceId,route:'direct',observedAt,revision:'1',
    value:{topic:'delivery retries',name:'key'+evidenceId.slice(0,18)}}
}

function scope(){
  const grant={active:true}
  const index=new KnowledgeIndex(()=>grant.active)
  return {index,grant,rows:[] as Observation[],visible:new Set<string>()}
}
type Scope=ReturnType<typeof scope>
type Profile={name:string,teamSizes:number[],clientsPerTeam:number}
const profiles:Profile[]=[
  {name:'single-engineer',teamSizes:[10000],clientsPerTeam:2},
  // Teams 0 and 1 belong to organization A, teams 2 and 3 to B.
  {name:'two-organizations',teamSizes:[7000,1000,1000,1000],clientsPerTeam:5}
]
function counters(){
  return {lookups:0,failedLookups:0,missing:0,foreignHits:0,unexpectedMatches:0,denials:0,
    unexpectedGrant:0,retainedAfterRegrant:0}
}

async function measure(profile:Profile,seed:number){
  const rng=generator(seed)
  const stats=counters()
  const began=performance.now()
  const scopes=profile.teamSizes.map(scope)
  const corpus=createHash('sha256')
  const clients=scopes.flatMap(s=>Array.from({length:profile.clientsPerTeam},()=>s))
  const service:number[]=[],response:number[]=[],first:number[]=[],purge:number[]=[]
  function query(s:Scope,text:string,expected:string|undefined,empty=false){
    const t=performance.now()
    const hits=s.index.search(text)
    const elapsed=performance.now()-t
    stats.lookups++
    const leaks=hits.filter(h=>!s.visible.has(h.evidenceId)).length
    const missing=!empty && (expected ? hits[0]?.evidenceId!==expected : hits.length!==25)
    stats.foreignHits+=leaks
    if(empty)stats.unexpectedMatches+=hits.length
    if(missing)stats.missing++
    if(leaks||missing||(empty&&hits.length))stats.failedLookups++
    return elapsed
  }

  try{
    for(const [team,s] of scopes.entries()){
      const size=profile.teamSizes[team]!
      if(size<=descriptors)throw new Error('Dataset must include some ordinary records')
      for(let i=0;i<size;i++){
        const row=fixture(seed,team,i)
        if(!s.index.put(row))throw new Error('Unexpected duplicate')
        s.rows.push(row)
        s.visible.add(row.evidenceId)
        corpus.update(JSON.stringify(row))
      }
    }
    const loadMs=ms(performance.now()-began)
    for(const s of scopes){
      const row=s.rows[rng(s.rows.length)]!
      first.push(query(s,row.id,row.evidenceId))
    }
    const active=performance.now()
    for(let round=0;round<rounds;round++){
      // At most one outstanding request per stream. Search time excludes
      // generating the input and checking the response against the oracle.
      for(let n=clients.length-1;n>0;n--){
        const j=rng(n+1),last=clients[n]!
        clients[n]=clients[j]!
        clients[j]=last
      }
      const burst=clients.flatMap(s=>['identifier','lexical'].map(stream=>{
        const i=(round%2===0)?rng(descriptors):descriptors+rng(s.rows.length-descriptors)
        const row=s.rows[i]!
        const broad=stream==='lexical'&&round%4===3
        const needle=stream==='identifier'?row.id:broad?'delivery':row.value.name
        const queued=performance.now()
        return new Promise<void>((resolve,reject)=>{
          setImmediate(()=>{
            try{
              service.push(query(s,needle,broad?undefined:row.evidenceId))
              response.push(performance.now()-queued)
              resolve()
            }catch(e){reject(e)}
          })
        })
      }))
      await Promise.all(burst)
    }
    const duration=performance.now()-active
    // Reused IDs are intentionally identical across teams. Check a foreign
    // lexical key from every other team as well as an absent key.
    let negativeChecks=0
    for(const [team,s] of scopes.entries()){
      query(s,'absent'+seed,undefined,true)
      negativeChecks++
      for(const peer of scopes){
        if(peer===s)continue
        for(const i of [0,descriptors]){
          query(s,peer.rows[i]!.value.name,undefined,true)
          negativeChecks++
        }
      }
      if(team===0 && scopes.length===1){
        query(s,fixture(seed,1,0).value.name,undefined,true)
        negativeChecks++
      }
    }
    for(const s of scopes){
      s.grant.active=false
      const t=performance.now()
      try{s.index.search('delivery'); stats.unexpectedGrant++}
      catch(e){
        if(!(e instanceof Error)||e.message!=='ACCESS_DENIED')throw e
        stats.denials++
      }
      purge.push(performance.now()-t)
      s.grant.active=true
      stats.retainedAfterRegrant+=s.index.search('delivery').length
    }
    const failures=stats.failedLookups+stats.unexpectedGrant+stats.retainedAfterRegrant
    if(failures)process.exitCode=1
    return {seed,corpusSha256:corpus.digest('hex'),loadMs,firstSearchMs:timings(first),
      burstDepth:clients.length*2,steadySearchMs:timings(service),queuedCompletionMs:timings(response),
      steadyQueriesPerSecond:ms(1000*service.length/duration),denyAndClearMs:timings(purge),
      negativeChecks,...stats,lookupErrorRate:stats.failedLookups/stats.lookups,failures}
  }finally{for(const s of scopes)s.index.close()}
}

// The descriptor limit belongs to discovery. This checks only that the
// underlying index can retrieve the boundary row and its immediate successor.
function boundary(seed:number){
  const index=new KnowledgeIndex(()=>true)
  const results=[]
  try{
    const began=performance.now()
    for(let i=0;i<=1000;i++){
      const row=fixture(seed,0,i*sources.length,1001)
      index.put(row)
      if(i<999)continue
      const found=index.search(row.id)[0]?.evidenceId===row.evidenceId
      if(!found)process.exitCode=1
      results.push({entries:i+1,found,elapsedMs:ms(performance.now()-began)})
    }
    return {seed,results}
  }finally{index.close()}
}

const measurements=[]
for(const profile of profiles){
  const runs=[]
  for(const seed of seeds)runs.push(await measure(profile,seed))
  measurements.push({...profile,runs})
}
const indexOnlyBoundary=seeds.map(boundary)
const usage=process.cpuUsage(cpu)
console.log(JSON.stringify({
  schema:1,synthetic:true,scope:'In-memory KnowledgeIndex only, logical client bursts on one event loop',
  revision:execFileSync('git',['rev-parse','HEAD'],{cwd:new URL('../',import.meta.url),encoding:'utf8'}).trim(),
  sha256:{script:file('./measure.ts'),index:file('../src/lab/knowledge.ts'),seeds:file('../fixtures/lab/seeds.ts')},
  os:platform(),release:release(),arch:arch(),node:process.version,sqlite:process.versions.sqlite,
  observedAt,sources,descriptorsPerSourcePerTeam:100,rounds,streamsPerClient:2,
  measurements,indexOnlyBoundary,elapsedMs:ms(performance.now()-start),
  cpuMs:ms((usage.user+usage.system)/1000),processPeakRssKiB:process.resourceUsage().maxRSS
},null,2))

