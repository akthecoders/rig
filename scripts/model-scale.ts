// Explicit CPU-only rehearsal. No model, network, persistent index or provider.
// node --max-old-space-size=64 scripts/model-scale.ts --run
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {arch,freemem,platform} from 'node:os'
import {setImmediate as tick} from 'node:timers/promises'

if(process.argv.length!==3||process.argv[2]!=='--run')throw Error('Opt in with --run')
const dimensions=384,k=5,sizes=[10000,100000,1000000],seeds=[1741,2741,3741]
const maximum=Math.max(...sizes),mib=1048576,rssLimit=512*mib,deadlineMs=110000
const before=process.cpuUsage(),start=performance.now()
const peak=()=>process.resourceUsage().maxRSS*1024
const plannedBytes=maximum*(dimensions+Uint16Array.BYTES_PER_ELEMENT+Uint8Array.BYTES_PER_ELEMENT)
const available=process.availableMemory()||freemem()
assert.ok(available>=2*plannedBytes&&freemem()>plannedBytes,'Insufficient available memory')
assert.ok(peak()+plannedBytes+32*mib<rssLimit,'Insufficient RSS headroom')
function guard(){
  if(peak()>rssLimit||performance.now()-start>deadlineMs)throw Error('Rehearsal budget exceeded')
}
const vectors=new Int8Array(maximum*dimensions),words=new Uint32Array(vectors.buffer)
const grants=new Uint16Array(maximum),allowed=new Uint8Array(maximum)
const ms=(n:number)=>Number(n.toFixed(5))
function timings(values:number[]){
  const sorted=values.toSorted((a,b)=>a-b)
  const rank=(q:number)=>ms(sorted[Math.ceil(q*values.length)-1])
  return {samples:sorted.length,p50:rank(.5),p95:rank(.95),p99:rank(.99),max:rank(1)}
}
function random(seed:number){
  let x=seed
  return ()=>{
    x^=x<<13;x^=x>>>17;x^=x<<5
    return x>>>0
  }
}
function build(size:number,seed:number){
  const began=performance.now(),next=random(seed)
  // Each team occupies a multiple of 1,000 rows. A permutation per block
  // gives exact selectivity across all teams, including the smallest tier.
  for(let i=0;i<size;i+=1000){
    const offset=next()%1000
    for(let j=0;j<1000;j++)grants[i+j]=(j*137+offset)%1000
    const end=(i+1000)*dimensions/4
    for(let w=i*dimensions/4;w<end;w++)words[w]=next()
    if(i%50000===0)guard()
  }
  return ms(performance.now()-began)
}
function samples(){
  return {maskBuildMs:[] as number[],firstMs:[] as number[],warmMs:[] as number[],
    burstCompletionMs:[] as number[],writeQueuedMs:[] as number[],refreshMs:[] as number[],
    deleteMs:[] as number[],readAfterRefreshMs:[] as number[],maskRebuildMs:[] as number[],
    searches:0,scored:0,hiddenScored:0,verifiedHits:0,overloadRejected:0,hiddenCanaries:0}
}
type Samples=ReturnType<typeof samples>
async function measure(size:number,seed:number,limit:number,stats:Samples){
  const permitted=size*limit/1000
  let deleted=-1
  function rebuild(){
    const began=performance.now()
    for(let id=0;id<size;id++)allowed[id]=Number(grants[id]<limit&&id!==deleted)
    return performance.now()-began
  }
  stats.maskBuildMs.push(rebuild())
  // Spread the planted neighbors over all four teams. Keep an ordinary
  // permitted slot for a refresh and one forbidden zero-distance canary.
  const positions=[1,3,5,7,8,9].map(i=>i*permitted/10)
  const rows:number[]=[]
  let count=0,hidden=-1
  for(let i=0;i<size;i++){
    if(allowed[i]){
      if(count===positions[rows.length])rows.push(i)
      count++
    }else if(hidden<0)hidden=i
  }
  assert.equal(count,permitted)
  assert.equal(rows.length,6)
  const edit=rows.pop()!
  const changed=[...rows,edit,...hidden<0?[]:[hidden]]
  const saved=changed.map(id=>vectors.slice(id*dimensions,(id+1)*dimensions))
  const next=random(seed+size+limit)
  const base=Int8Array.from({length:dimensions},()=>next()%201-100)
  const neighbors=rows.map((id,i)=>{
    const distance=[5,2,1,4,2][i]
    vectors.set(base,id*dimensions)
    vectors[id*dimensions]+=distance
    return {id,d2:distance**2}
  }).sort((a,b)=>a.d2-b.d2||a.id-b.id)
  if(hidden>=0){
    vectors.set(base,hidden*dimensions)
    stats.hiddenCanaries++
  }
  function query(updated=false){
    guard()
    const q=base.slice(),delta=next()%17
    q[1+next()%(dimensions-1)]+=delta
    const began=performance.now()
    const best=new Int32Array(k).fill(2147483647),ids=new Int32Array(k)
    let scored=0
    for(let id=0;id<size;id++){
      if(!allowed[id])continue
      // Check the authoritative grant independently of the derived mask,
      // before reading a single coordinate. A stale grant stops the run.
      if(grants[id]>=limit||deleted===id){
        stats.hiddenScored++
        throw Error('Forbidden candidate at scorer boundary')
      }
      scored++
      let d2=0
      const pos=id*dimensions
      for(let j=0;j<dimensions;j++){
        const d=vectors[pos+j]-q[j]
        d2+=d*d
      }
      // Stable ascending row ID breaks ties because the scan is ordered.
      if(d2>=best[k-1])continue
      let j=k-1
      while(j>0&&d2<best[j-1]){best[j]=best[j-1];ids[j]=ids[j-1];j--}
      best[j]=d2;ids[j]=id
    }
    const elapsed=performance.now()-began
    assert.equal(scored,permitted-Number(deleted>=0))
    const ranked=updated?[{id:edit,d2:0},...neighbors]:neighbors
    for(let i=0;i<k;i++){
      assert.equal(ids[i],ranked[i].id)
      assert.equal(best[i],ranked[i].d2+delta*delta)
    }
    stats.searches++
    stats.scored+=scored
    stats.verifiedHits+=k
    return elapsed
  }
  stats.firstMs.push(query())
  for(let i=0;i<12;i++)stats.warmMs.push(query())

  // Synchronous scan, two pending client reads and one queued write. Reject
  // additional work before allocation. Queue time includes result checking.
  let pending=0
  function enqueue(fn:()=>void){
    if(pending===3){stats.overloadRejected++;return}
    pending++
    return tick().then(()=>{try{fn()}finally{pending--}})
  }
  const queued=performance.now()
  const read=enqueue(()=>{query();stats.burstCompletionMs.push(performance.now()-queued)})
  const write=enqueue(()=>{
    const began=performance.now()
    vectors.set(base,edit*dimensions)
    stats.refreshMs.push(performance.now()-began)
    stats.writeQueuedMs.push(performance.now()-queued)
  })
  const reread=enqueue(()=>{
    stats.readAfterRefreshMs.push(query(true))
    stats.burstCompletionMs.push(performance.now()-queued)
  })
  assert.equal(enqueue(()=>assert.fail('Queue exceeded capacity')),undefined)
  await Promise.all([read,write,reread])
  const began=performance.now()
  deleted=edit
  allowed[edit]=0
  vectors.fill(0,edit*dimensions,(edit+1)*dimensions)
  stats.deleteMs.push(performance.now()-began)
  query()
  allowed.fill(0,0,size)
  stats.maskRebuildMs.push(rebuild())
  query()
  // Reset synthetic input for the next independent permission tier.
  changed.forEach((id,i)=>vectors.set(saved[i],id*dimensions))
  guard()
}

const results=[]
let total=0
for(const size of sizes){
  const tiers=[1,10,100,1000].map(limit=>({limit,stats:samples()}))
  const buildMs=[]
  for(const seed of seeds){
    buildMs.push(build(size,seed))
    for(const {limit,stats} of tiers)await measure(size,seed,limit,stats)
  }
  total+=tiers.reduce((n,t)=>n+t.stats.searches,0)
  results.push({size,teamSizes:[7,1,1,1].map(weight=>weight*size/10),buildMs,
    activePayloadBytes:size*(dimensions+3),processPeakRssKiB:peak()/1024,
    tiers:tiers.map(({limit,stats})=>({eligiblePercent:limit/10,permitted:size*limit/1000,
      ...Object.fromEntries(Object.entries(stats).map(([key,value])=>[key,Array.isArray(value)?timings(value):value]))}))})
}
const usage=process.cpuUsage(before)
const cpuMs=(usage.user+usage.system)/1000
guard()
console.log(JSON.stringify({schema:1,observedAt:new Date().toISOString(),synthetic:true,platform:platform(),
  arch:arch(),node:process.version,scriptSha256:createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex'),
  dimensions,k,seeds,plannedBytes,rssLimit,deadlineMs,persistentIndexBytes:0,
  workload:'Seeded dense signed int8 vectors. Exhaustive squared L2, stable row-ID ties. Each query checks five planted neighbors and exact distances. Restricted tiers include a closer denied row.',
  concurrency:'One CPU thread. After 12 warm probes per seed, queue a read, single-row refresh and read. Reject a fourth submission. Recheck after delete and permission-mask rebuild.',
  timing:'Milliseconds, nearest rank across seeds. First search after preparing a tier is not a cold process or disk read. Small samples make extreme percentiles descriptive only.',
  limits:'No embeddings, semantic quality, approximate index, model latency, disconnection, network, disk recovery or monetary cost measured. Mask rebuild retains vectors and grants. CPU cost is for this harness including generation and checks.',
  results,totalVerifiedSearches:total,cpuMs:ms(cpuMs),cpuMsPerVerifiedSearch:ms(cpuMs/total),
  wallMs:ms(performance.now()-start),peakRssKiB:peak()/1024},null,2))
