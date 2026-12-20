// Opt in with npm run verify:service -- --load. No queue or retry. A busy
// client can decline a slot, and this is reported separately from failures.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {setTimeout as sleep} from 'node:timers/promises'

type Profile={namespace:string;env:NodeJS.ProcessEnv;teams:number[];read:(client:number)=>Promise<number>}
const round=(n:number)=>Number(n.toFixed(2))
const durationMs=4000
const seeds=[1741,2741,3741]
const weighted=[0,0,0,1,0,0,2,0,0,3]
const balanced=[0,2,1,3,0,2,1,3]
const profiles=[{name:'skew',plan:weighted,rates:[200,500,900,1500]},
  {name:'balanced',plan:balanced,rates:[900,1500]}]
function percentiles(values:number[]){
  const sorted=values.toSorted((a,b)=>a-b)
  const rank=(p:number)=>sorted.length?round(sorted[Math.ceil(p*sorted.length)-1]):null
  return {p50Ms:rank(.5),p95Ms:rank(.95),p99Ms:rank(.99),maxMs:rank(1)}
}

function monitor({namespace,env}:Profile){
  const sample=()=>({samples:0,peakCpuPercent:0,peakMiB:0})
  const control=sample(),db=sample()
  const names=[namespace+'-control-1',namespace+'-db-1']
  const proc=spawn('docker',['stats','--format','{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}',...names],
    {env:{PATH:env.PATH,HOME:env.HOME,LANG:'C'},stdio:['ignore','pipe','ignore']})
  const exited=new Promise<void>(resolve=>proc.once('close',()=>resolve()))
  createInterface({input:proc.stdout}).on('line',line=>{
    const row=line.match(/(rig-verify-[a-f0-9]+-(?:control|db)-1)\|([\d.]+)%\|([\d.]+)(KiB|MiB|GiB)/)
    if(!row||!names.includes(row[1]))return
    const resource=row[1]===names[0]?control:db
    const mib=Number(row[3])*(row[4]==='GiB'?1024:row[4]==='KiB'?1/1024:1)
    resource.samples++
    resource.peakCpuPercent=Math.max(resource.peakCpuPercent,Number(row[2]))
    resource.peakMiB=Math.max(resource.peakMiB,round(mib))
  })
  return {control,db,async stop(){
    proc.kill('SIGTERM')
    await exited
  }}
}

async function step(profile:Profile,seed:number,plan:number[],rate:number){
  const members=[0,1,2,3].map(team=>profile.teams.flatMap((t,i)=>t===team?[i]:[]))
  const occupied=profile.teams.map(()=>0)
  const next=members.map(m=>seed%m.length),sentByTeam=members.map(()=>0)
  const active=new Set<Promise<void>>(),times:number[]=[]
  let peakConcurrent=0,clientBusy=0,driverLate=0,failed=0,incorrect=0,peakRssMiB=0
  const offered=durationMs*rate/1000
  const start=performance.now()
  for(let slot=0;slot<offered;){
    const target=start+slot*1000/rate
    const delay=target-performance.now()
    if(delay>0){await sleep(Math.max(1,delay));continue}
    const team=plan[(slot++ + seed)%plan.length],group=members[team]
    if(delay< -10){driverLate++;continue}
    let device=-1
    for(let attempt=0;attempt<group.length;attempt++){
      const i=group[next[team]++%group.length]
      if(occupied[i]<2){device=i;break}
    }
    if(device<0){clientBusy++;continue}
    occupied[device]++
    sentByTeam[team]++
    const request=profile.read(device).then(elapsed=>{times.push(elapsed)},err=>{
      failed++
      if(err instanceof assert.AssertionError)incorrect++
    }).finally(()=>{occupied[device]--;active.delete(request)})
    active.add(request)
    peakConcurrent=Math.max(peakConcurrent,active.size)
    if(slot%50===0)peakRssMiB=Math.max(peakRssMiB,round(process.memoryUsage.rss()/1048576))
  }
  await Promise.all(active)
  const wallMs=Math.max(durationMs,performance.now()-start),sent=times.length+failed
  assert.equal(offered,clientBusy+driverLate+sent)
  return {seed,scheduledPerSecond:rate,wallMs:round(wallMs),offered,clientBusy,driverLate,sent,sentByTeam,
    failed,incorrect,peakConcurrent,peakRssMiB,verifiedPerSecond:round(1000*times.length/wallMs),...percentiles(times)}
}

export async function serviceLoad(profile:Profile){
  assert.equal(profile.teams.length,20)
  const resources=monitor(profile)
  const windows=[]
  const start=performance.now()
  try{
    for(const seed of seeds)for(const {name,plan,rates} of profiles)for(const rate of rates){
      const result=await step(profile,seed,plan,rate)
      console.log(JSON.stringify({profile:name,...result}))
      windows.push({profile:name,...result})
      if(result.incorrect||result.failed>10)throw Error('Stop on incorrect access or repeated failures')
    }
  }finally{await resources.stop()}
  const {control,db}=resources
  assert.ok(control.samples>0&&db.samples>0,'Missing Docker resource measurements')
  const total=windows.reduce((t,w)=>({offered:t.offered+w.offered,sent:t.sent+w.sent,
    failed:t.failed+w.failed,incorrect:t.incorrect+w.incorrect,driverLate:t.driverLate+w.driverLate,
    clientBusy:t.clientBusy+w.clientBusy}),{offered:0,sent:0,failed:0,incorrect:0,driverLate:0,clientBusy:0})
  return {clientNode:process.version,arch:process.arch,measurementMs:Math.round(performance.now()-start),
    route:'POST /v2/sync/lifecycle',organizations:2,teamDevices:[7,3,7,3],projects:4,
    streamsPerDevice:2,durationMs,seeds,weightsPercent:{skew:[70,10,10,10],balanced:[25,25,25,25]},
    workload:'Seeded team and device order. One visible and three hidden project states checked on each read.',
    accounting:'Fixed-rate arrivals. Slots over 10 ms late or without a free team stream never sent. No retries. Verified throughput includes drain. Latency covers sent successes including validation.',
    limits:{controlCpu:1,dbCpu:1.5,eachContainerMiB:512},
    resourceSampling:'Docker stats over all windows (100% = one CPU). Load driver RSS sampled every 50 scheduled slots when sent.',
    control,db,total:{...total,errorRate:total.failed/total.sent},windows}
}
