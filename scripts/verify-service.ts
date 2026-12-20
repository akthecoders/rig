// Deliberately separate from local tests. Only a uniquely named disposable
// fixture on the local engine is eligible for this operational rehearsal.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {existsSync,writeFileSync} from 'node:fs'
import {serviceLoad} from './service-load.ts'
import {fileURLToPath} from 'node:url'
import {teamClient} from '../src/teams/client.ts'

const root=fileURLToPath(new URL('..',import.meta.url))
const load=process.argv[2]==='--load'
const investigation=process.argv[2]==='--investigation'
assert.equal(process.argv.length,load||investigation?3:2,'Usage: node scripts/verify-service.ts [--load|--investigation]')
const secret=()=>randomBytes(32).toString('hex')
const namespace='rig-verify-'+randomBytes(10).toString('hex')
const groups=Array.from({length:4},()=>({id:randomUUID(),project:randomUUID()}))
const organizations=[randomUUID(),randomUUID()]
const actors=Array.from({length:20},(_,i)=>{
  const org=Math.floor(i/10),team=2*org+Number(i%10>=7)
  const {id,project}=groups[team]
  const token=secret()
  return {token,team,identity:{
    orgId:organizations[org],principalId:randomUUID(),deviceId:randomUUID(),
    teams:[{id,roles:{[project]:!load&&i%10===0?['view','review']:['view']},active:true}],
    canCreateProject:i%10===0||i%10===7,credentialVersion:'1',policyVersion:'1',visibilityVersion:'1',
    active:true,expiresAt:Date.now()+900_000
  }}
})
const env={PATH:process.env.PATH,HOME:process.env.HOME,LANG:'C',HARNESS_PORT:'0',HARNESS_DB_PASSWORD:secret(),
  HARNESS_FIXTURE_IDENTITIES:JSON.stringify(Object.fromEntries(actors.map(a=>[a.token,a.identity])))}
function docker(args:string[],input?:string){
  return execFileSync('docker',args,{cwd:root,env,timeout:180_000,encoding:'utf8',input,stdio:['pipe','pipe','pipe']}).trim()
}
const endpoint=docker(['context','inspect','--format','{{.Endpoints.docker.Host}}'])
assert.match(endpoint,/^unix:\/\/\//)
// Reuse a previously built local rehearsal image with the same server source.
// No build, image pull, migrations rehearsal or restore drill during a load run.
let override:string|undefined
if(load){
  const image=docker(['image','ls','--filter','label=com.docker.compose.service=control','--format','{{.Repository}}'])
    .split('\n').find(name=>/^rig-verify-[a-f0-9]{20}-control$/.test(name))
  assert.ok(image,'Build a local control image with npm run verify:service first.')
  override=JSON.stringify({services:{control:{image,cpus:1,mem_limit:'512m'},db:{cpus:1.5,mem_limit:'512m'}}})
}
const compose=(...args:string[])=>docker(['compose','--env-file','/dev/null','-f','compose.yaml',
  ...load?['-f','-']:[],'--project-name',namespace,...args],override)
const projects=groups.map(g=>g.project)
function stats(times:number[]){
  const sorted=times.toSorted((a,b)=>a-b)
  const rank=(p:number)=>Number(sorted[Math.ceil(sorted.length*p)-1].toFixed(2))
  return {n:times.length,p50Ms:rank(.5),p95Ms:rank(.95),p99Ms:rank(.99)}
}

try{
  const startup=performance.now()
  compose('up',...load?['--no-build','--pull','never']:['--build'],'--wait','--wait-timeout','100')
  const startupMs=Math.ceil(performance.now()-startup)
  const host=compose('port','control','8080')
  assert.match(host,/^127\.0\.0\.1:\d+$/)
  const origin='http://'+host
  if(load||investigation){
    // Enumerate independently so stale extra files fail too. Include paths
    // and per-file hashes, not just concatenated bytes without delimiters.
    const manifest=String.raw`
      const fs=require('node:fs'),{createHash}=require('node:crypto')
      const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
      const files=fs.readdirSync('server',{recursive:true}).filter(f=>
        !f.startsWith('node_modules/')&&/\.(ts|sql|json)$/.test(f)).sort()
      console.log(hash(JSON.stringify(files.map(f=>[f,hash(fs.readFileSync('server/'+f))]))))
    `
    const hostHash=execFileSync(process.execPath,['-e',manifest],{cwd:root,env:{},encoding:'utf8'}).trim()
    const imageHash=compose('exec','-T','control','node','-e',manifest)
    assert.equal(imageHash,hostHash,'Rebuild the local rehearsal image after server changes')
  }else for(const name of ['migrations','recovery']){
    console.log(compose('exec','-T','-e','RIG_SERVICE_REHEARSAL='+namespace,'control','node','server/check-'+name+'.ts'))
  }
  if(investigation){
    console.log(compose('exec','-T','-e','RIG_SERVICE_REHEARSAL='+namespace,'control','node','server/check-investigation.ts'))
  }else await checkClients(origin,startupMs)
}finally{
  compose('down','--volumes',...investigation?['--rmi','local']:[])
  if(investigation)for(const resource of ['container','network','volume']){
    assert.equal(docker([resource,'ls',resource==='container'?'-aq':'-q','--filter','label=com.docker.compose.project='+namespace]),'')
  }
}

async function checkClients(origin:string,startupMs:number){
  const clients=actors.map(({token})=>teamClient({origin,token}))
  for(const [i,a] of actors.entries()){
    if(!a.identity.canCreateProject)continue
    const client=clients[i]
    await client.open()
    const reply=await client.call('sync/push',{events:[{eventId:randomUUID(),projectId:projects[a.team],
      eventVersion:1,type:'project.registered',expectedRevision:'0',sourceTime:new Date().toISOString(),
      payload:{shareLabel:'Fixture '+a.team,offline:true}}]})
    assert.deepEqual((reply.receipts as {status:string}[]).map(r=>r.status),['accepted'])
  }
  async function read(i:number){
    const started=performance.now()
    const result=await clients[i].call('sync/lifecycle',{projectIds:projects})
    assert.deepEqual(result.projects,projects.map((projectId,index)=>index===actors[i].team?
      {projectId,state:'active',revision:'1'}:{projectId,state:'NOT_AVAILABLE'}))
    return performance.now()-started
  }
  const first:number[]=[]
  for(const [i,client] of clients.entries()){
    const rows=await client.refresh()
    assert.deepEqual(rows.map(x=>x.projectId),[projects[actors[i].team]])
    first.push(await read(i))
  }
  if(!load){
    // The real service must authorize a visible board independently of the label feed.
    for(const [i,a] of actors.entries()){
      if(!a.identity.canCreateProject)continue
      const endpoint='projects/'+projects[a.team]+'/work/'
      const ownerId=actors[i+1].identity.principalId
      const {revision}=await clients[i].call(endpoint+'list')
      const assignment=await clients[i].call(endpoint+'assign',{expectedRevision:revision,title:'Review delivery delay',kind:'oncall',ownerId})
      const page=await clients[i+1].call(endpoint+'list')
      assert.equal((page.tasks as {ownerId:string}[])[0].ownerId,ownerId)
      await clients[i].call(endpoint+'handoff',{expectedRevision:assignment.revision,taskId:assignment.taskId,
        teamId:groups[a.team].id,ownerId:a.identity.principalId})
      await assert.rejects(clients[(i+10)%actors.length].call(endpoint+'list'))
    }
    const prefix='projects/'+projects[0]+'/work/'
    const patterns=async(i:number)=>(await clients[i].call(prefix+'list')).patterns as {status:string}[]
    async function contribute(i:number,decision:string){
      const {revision}=await clients[i].call(prefix+'list')
      await clients[i].call(prefix+'pattern',{expectedRevision:revision,decision,teamId:groups[0].id,
        level:decision==='promote'?'team':'personal',patternId:'incident.compare-signals'})
    }
    await contribute(1,'share')
    await contribute(2,'share')
    assert.deepEqual(await patterns(0),[])
    await contribute(3,'share')
    assert.equal((await patterns(0))[0].status,'ready')
    await contribute(0,'promote')
    assert.equal((await patterns(4))[0].status,'approved')
    await contribute(1,'withdraw')
    assert.deepEqual(await patterns(4),[])
    console.log('Verified opt-in team pattern threshold, review, publication and withdrawal.')
    console.log('Team board verification passed across four team projects and two organizations')
  }
  if(load){
    const results=await serviceLoad({read,teams:actors.map(a=>a.team),env,namespace})
    const evidence={schemaVersion:1,synthetic:true,observedAt:new Date().toISOString(),serverStartupMs:startupMs,
      firstLifecycleAfterRefresh:stats(first),...results}
    const date=new Date().toLocaleDateString('sv-SE')
    const path=root+'docs/evidence/service-load-'+date+'.json'
    // Repeating the opt-in run must not erase the recorded baseline.
    if(existsSync(path))console.log(JSON.stringify(evidence))
    else writeFileSync(path,JSON.stringify(evidence,null,2)+'\n',{flag:'wx'})
    assert.equal(results.total.failed,0,'Unexpected service or response verification failure')
  }else{
    // Each burst has up to two overlapping requests per logical client.
    // No automatic retry. Every response is checked for peer and tenant leaks.
    for(const parallel of [1,5,20,40]){
      const times:number[]=[],throughput:number[]=[]
      for(let round=0;round<3;round++){
        const start=performance.now()
        const waves=Math.max(3,Math.ceil(20/parallel))
        for(let step=0;step<waves;step++){
          const calls=Array.from({length:parallel},(_,i)=>read((step*parallel+i+round)%clients.length))
          times.push(...await Promise.all(calls))
        }
        throughput.push(Math.round(1000*waves*parallel/(performance.now()-start)))
      }
      console.log(JSON.stringify({parallel,...stats(times),requestsPerSecond:throughput}))
    }
    console.log('Verified isolated snapshots and lifecycle responses across 20 devices, four teams and two organizations.')
  }
}
