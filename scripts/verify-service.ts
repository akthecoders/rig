// Deliberately separate from local tests. Only a uniquely named disposable
// fixture on the local engine is eligible for this operational rehearsal.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {serviceLoad} from './service-load.ts'
import {fileURLToPath} from 'node:url'
import {teamClient} from '../src/teams/client.ts'

const root=fileURLToPath(new URL('..',import.meta.url))
const load=process.argv[2]==='--load'
const investigation=process.argv[2]==='--investigation'
const readiness=process.argv[2]==='--readiness'
const failover=process.argv[2]==='--failover'
const isolated=investigation||readiness||failover
// Local-only rehearsals can use cached images and npm packages. A
// cold cache must stop the run rather than trigger an online installation.
const offlineBuild=process.env.RIG_FIXTURE_OFFLINE==='1'
assert.equal(process.argv.length,load||isolated?3:2,'Usage: node scripts/verify-service.ts [--load|--investigation|--readiness|--failover]')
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
let buildDirectory:string|undefined
function offlineContext(){
  const dir=mkdtempSync(join(tmpdir(),'rig-service-build-'))
  try{
    const server=readdirSync(join(root,'server'),{withFileTypes:true})
      .filter(f=>f.isFile()&&/\.(?:ts|sql|json)$/.test(f.name)).map(f=>'server/'+f.name)
    for(const file of [...server,'src/onboarding/core.ts','src/source-checks.ts','src/retrieval/runtime-rank.ts']){
      const target=join(dir,file)
      mkdirSync(dirname(target),{recursive:true})
      copyFileSync(join(root,file),target)
    }
    // Install only the locked JS dependencies in a new private directory.
    // Never copy the user's npm config, cache, or existing node_modules
    // into a container, even if those directories contain extra packages.
    const recipe=readFileSync(join(root,'Dockerfile'),'utf8')
    const command='RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund'
    assert.ok(recipe.split('\n').includes(command),'Review the changed server dependency step')
    for(const name of ['package.json','package-lock.json'])copyFileSync(join(dir,'server',name),join(dir,name))
    execFileSync('npm',['ci','--offline','--omit=dev','--ignore-scripts','--no-audit','--no-fund'],{
      env:{PATH:env.PATH,HOME:env.HOME,LANG:'C',npm_config_userconfig:'/dev/null'},cwd:dir,timeout:30_000,stdio:'pipe'})
    writeFileSync(join(dir,'Dockerfile'),recipe.replace(command,'COPY --chown=node:node node_modules ./node_modules'))
    return dir
  }catch(error){
    rmSync(dir,{recursive:true,force:true})
    throw error
  }
}
if(failover)override=JSON.stringify({services:{control:{environment:{
  RIG_SERVICE_REHEARSAL:namespace,RIG_WITNESSED_SERVICE:namespace
}}}})
if(load){
  const image=docker(['image','ls','--filter','label=com.docker.compose.service=control','--format','{{.Repository}}'])
    .split('\n').find(name=>/^rig-verify-[a-f0-9]{20}-control$/.test(name))
  assert.ok(image,'Build a local control image with npm run verify:service first.')
  override=JSON.stringify({services:{control:{image,cpus:1,mem_limit:'512m'},db:{cpus:1.5,mem_limit:'512m'}}})
}
if(offlineBuild){
  for(const image of ['postgres:17-alpine',...load?[]:['node:24-bookworm-slim']]){
    docker(['image','inspect','--format','{{.Id}}',image])
  }
  const previous=JSON.parse(override??'{}')
  const services=previous.services??={}
  if(!load){
    buildDirectory=offlineContext()
    services.control={...services.control,build:{context:buildDirectory,network:'none',pull:false}}
  }
  if(failover||investigation)previous.networks={default:{internal:true}}
  override=JSON.stringify(previous)
}
const compose=(...args:string[])=>docker(['compose','--env-file','/dev/null','-f','compose.yaml',
  ...override?['-f','-']:[],'--project-name',namespace,...args],override)
const projects=groups.map(g=>g.project)
function checkOperatorRestart(){
  const orgId=organizations[0],position={version:1,action:'position',orgId}
  const offline=(request:unknown)=>{
    const args=['compose','--env-file','/dev/null','-f','compose.yaml','--project-name',namespace,
      'run','--rm','-T','--no-deps',...offlineBuild?['--pull','never']:[],'-e','RIG_SERVICE_REHEARSAL='+namespace,'-e','RIG_WITNESSED_SERVICE='+namespace,
      'control','node','server/failover-operator.ts']
    const output=docker(args,JSON.stringify(request))
    assert.ok(!actors.some(({token})=>output.includes(token))&&!output.includes(env.HARNESS_DB_PASSWORD))
    return JSON.parse(output)
  }
  const blocked=(request:unknown)=>assert.throws(()=>offline(request),e=>
    e instanceof Error&&/Controlled handoff unavailable/.test(e.message))
  blocked(position)
  compose('stop','-t','30','control')
  const slot=offline(position)
  assert.equal(slot.source,'service')
  const retained=slot.position
  assert.equal(retained.orgId,orgId)
  const roster=actors.filter(row=>row.identity.orgId===orgId)
    .map(({identity})=>({...identity,credentialVersion:'2',visibilityVersion:'2',grants:[]}))
  const request={operation:'install',action:'prepare',version:1,actors:roster,installationId:randomUUID(),
    profile:{version:1,mode:'disposable',orgId,run:namespace,position:retained,target:'service',startedAt:Date.now(),
      maxLossMs:300000,maxRecoveryMs:900000}}
  const prepared=offline(request)
  assert.match(prepared.requestDigest,/^[0-9a-f]{64}$/)
  assert.equal(prepared.active,roster.length)
  assert.equal(prepared.grants,0)
  assert.deepEqual(offline(request),prepared)
  assert.notEqual(prepared.signingBytes.operator,prepared.signingBytes.reviewer)
  assert.equal(Buffer.from(prepared.signingBytes.reviewer,'base64').toString().includes(prepared.requestDigest),true)
  blocked({...request,action:'execute',authorization:{operatorSignature:'untrusted',reviewerSignature:'untrusted'}})
  assert.deepEqual(offline(position).position,retained)
  compose('up','-d','--no-build','--pull','never','--wait','--wait-timeout','55','control')
  blocked(position)
  compose('stop','-t','30','control')
  const restarted=offline(position).position
  assert.ok(restarted.sequence>retained.sequence&&restarted.incarnation===retained.incarnation)
  blocked(request)
  console.log('Witnessed service excluded simultaneous handoff, preserved state on a refused install and rejected old positions after restart.')
}
function stats(times:number[]){
  const sorted=times.toSorted((a,b)=>a-b)
  const rank=(p:number)=>Number(sorted[Math.ceil(sorted.length*p)-1].toFixed(2))
  return {n:times.length,p50Ms:rank(.5),p95Ms:rank(.95),p99Ms:rank(.99)}
}

try{
  const startup=performance.now()
  compose('up',load?'--no-build':'--build',...(load||offlineBuild)?['--pull','never']:[],'--wait','--wait-timeout','100')
  const startupMs=Math.ceil(performance.now()-startup)
  const internal=offlineBuild&&(failover||investigation)
  const host=internal?'':compose('port','control','8080')
  if(!internal)assert.match(host,/^127\.0\.0\.1:\d+$/)
  const origin='http://'+host
  if(load||isolated){
    // Enumerate independently so stale extra files fail too. Include paths
    // and per-file hashes, not just concatenated bytes without delimiters.
    const manifest=String.raw`
      const fs=require('node:fs'),{createHash}=require('node:crypto')
      const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
      const files=fs.readdirSync('server',{recursive:true}).filter(f=>
        !f.startsWith('node_modules/')&&/\.(ts|sql|json)$/.test(f)).sort()
      const shared=['src/onboarding/core.ts','src/source-checks.ts','src/retrieval/runtime-rank.ts']
      const paths=files.map(f=>'server/'+f).concat(shared)
      console.log(hash(JSON.stringify(paths.map(f=>[f,hash(fs.readFileSync(f))]))))
    `
    const hostHash=execFileSync(process.execPath,['-e',manifest],{cwd:root,env:{},encoding:'utf8'}).trim()
    const imageHash=compose('exec','-T','control','node','-e',manifest)
    assert.equal(imageHash,hostHash,'Rebuild the local rehearsal image after server changes')
  }else for(const name of ['migrations','recovery']){
    console.log(compose('exec','-T','-e','RIG_SERVICE_REHEARSAL='+namespace,'control','node','server/check-'+name+'.ts'))
  }
  if(failover){
    console.log(compose('exec','-T','control','node','server/check-failover.ts'))
    checkOperatorRestart()
  }
  else if(readiness)await checkReadiness(origin)
  else if(investigation){
    console.log(compose('exec','-T','-e','RIG_SERVICE_REHEARSAL='+namespace,'control','node','server/check-investigation.ts'))
  }else await checkClients(origin,startupMs)
}finally{
  if(buildDirectory)rmSync(buildDirectory,{recursive:true,force:true})
  compose('down','--volumes',...isolated?['--rmi','local']:[])
  if(isolated)for(const resource of ['container','network','volume']){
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

// The namespace, org IDs and role below are generated here for this disposable
// Compose project. Never use a URL, SQL script or service ID from an argument.
async function checkReadiness(origin:string){
  const sql=(statement:string)=>compose('exec','-T','db','psql','-v','ON_ERROR_STOP=1',
    '-d','harness','-U','harness_fixture','-XAtq','-c',statement)
  const open=(index:number)=>teamClient({origin,token:actors[index].token}).open()
  async function probe(){
    const response=await fetch(origin+'/ready',{signal:AbortSignal.timeout(4000),redirect:'error'})
    assert.equal(response.headers.get('cache-control'),'no-store')
    assert.ok([200,503].includes(response.status))
    assert.deepEqual(await response.json(),{mode:'fixture',ok:response.status===200})
    return response.status
  }
  async function afterRestart(expected:number){
    for(let i=0;i<50;i++){
      try{if(await probe()===expected)return}
      catch(error){if(!(error instanceof TypeError))throw error}
      await new Promise(resolve=>setTimeout(resolve,200))
    }
    assert.fail('Unexpected readiness after fixture restart')
  }
  const service=compose('ps','-q','control')
  assert.match(service,/^[a-f0-9]{12,64}$/)
  const restarts=()=>docker(['inspect','--format','{{.RestartCount}}',service])
  const first=await open(0),other=await open(10),org=organizations[0]
  assert.equal(first.orgId,org)
  assert.equal(other.orgId,organizations[1])
  assert.equal(await probe(),200)
  // Drop active and idle connections. Health must still answer without
  // retrying any write. A healthy pool must recover without a new process.
  const start=restarts()
  compose('stop','-t','2','db')
  assert.deepEqual(await Promise.all(Array.from({length:12},probe)),Array(12).fill(503))
  compose('start','db')
  await afterRestart(200)
  assert.equal(restarts(),start)
  assert.equal(compose('ps','-q','control'),service)
  assert.deepEqual(await open(0),first)
  // Matching database credentials and a reachable DB cannot replace a
  // missing organization. Other tenants can still open with their own grants.
  sql(`BEGIN; CREATE SCHEMA rehearsal; CREATE TABLE rehearsal.rig_hold AS SELECT * FROM team_lab WHERE org_id='${org}';
    DELETE FROM team_lab WHERE org_id='${org}'; COMMIT`)
  async function fenced(){
    assert.equal(await probe(),503)
    await assert.rejects(open(0),/RECOVERY_REQUIRED/)
    assert.deepEqual(await open(10),other)
    assert.equal(await probe(),503)
  }
  await fenced()
  compose('restart','-t','2','control')
  const rebound=compose('port','control','8080')
  assert.match(rebound,/^127\.0\.0\.1:\d+$/)
  origin='http://'+rebound
  await afterRestart(503)
  await fenced()
  assert.equal(sql(`SELECT count(*) FROM team_lab WHERE org_id='${org}'`),'0')
  sql(`INSERT INTO team_lab SELECT org_id,state||'{"recoveryAuthority":null}' FROM rehearsal.rig_hold`)
  await fenced()
  sql(`UPDATE team_lab SET state=jsonb_set(state-'recoveryAuthority','{incarnation}','"${randomUUID()}"') WHERE org_id='${org}'`)
  await fenced()
  sql(`UPDATE team_lab SET state=rig_hold.state FROM rehearsal.rig_hold WHERE team_lab.org_id=rig_hold.org_id`)
  assert.equal(await probe(),200)
  assert.deepEqual(await open(0),first)
  sql('ALTER TABLE team_lab DISABLE ROW LEVEL SECURITY')
  assert.equal(await probe(),503)
  await assert.rejects(open(0),/RECOVERY_REQUIRED/)
  await assert.rejects(open(10),/RECOVERY_REQUIRED/)
  sql('ALTER TABLE team_lab ENABLE ROW LEVEL SECURITY')
  assert.equal(await probe(),200)
  assert.deepEqual(await open(10),other)
  console.log('Disabling row security blocked both organizations until it was restored.')
  console.log('Fixture service survived database loss. Missing, unpaired and stale rows blocked readiness and access across restart. Peer access and matching recovery verified.')
}
