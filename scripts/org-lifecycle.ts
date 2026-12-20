// Lifecycle lab only. Recreate the disposable control service with each
// change to its static token map. Keep the two volumes through all changes.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {joiner,leaver,people,successor,tasks,teams} from '../fixtures/org/people.ts'
import {dispatcher,type Scan} from '../fixtures/org/project/dispatch.ts'
import {binding,bytesDigest,digest,Enrollment,type Data,type Identity,type Role} from '../server/team-access.ts'
import type {State} from '../server/team-state.ts'
import {teamClient} from '../src/teams/client.ts'

const secret=()=>randomBytes(32).toString('hex')
const leads:Record<string,string>={gateway:'amir',routing:successor,data:'jo',reliability:'ada',shared:'ada'}
type Device={key:string,owner:string,token:string,identity:Identity}

function roster(){
  const orgId=randomUUID(),expiresAt=Date.now()+900000
  const projects:Record<string,string>=Object.fromEntries(Object.keys(leads).map(id=>[id,randomUUID()]))
  const groups=Object.fromEntries(teams.map(t=>[t.id,randomUUID()]))
  const devices:Device[]=people.map(({id,team})=>{
    const projectId=projects[team],lead=leads[team]===id
    const roles:Role[]=['view','prepare']
    if(lead)roles.push('admin','review')
    const grants:Identity['grants']=[]
    if(id===leaver||id===successor){
      roles.push('dispatch')
      grants.push({id:randomUUID(),revision:'1',projectId,source:'ledger',resource:'fixture-ledger',
        operation:'fixture.record',purpose:'synthetic-review',destination:'fixture-ledger',expiresAt,active:true,upstream:true})
    }
    return {key:id,owner:id,token:secret(),identity:{orgId,principalId:randomUUID(),deviceId:randomUUID(),
      credentialVersion:'1',visibilityVersion:'1',policyVersion:'1',expiresAt,active:true,canCreateProject:lead,grants,
      teams:[{id:groups[team],active:true,roles:{[projectId]:roles,[projects.shared]:id==='kai'?['view','prepare']:['view']}}]}}
  })
  const second=structuredClone(devices.find(d=>d.owner===leaver)!)
  second.key='second';second.token=secret();second.identity.deviceId=randomUUID()
  // Another tenant deliberately has roles for colliding project UUIDs.
  const outside=structuredClone(devices.find(d=>d.owner===successor)!)
  outside.owner=outside.key='outside';outside.token=secret();outside.identity.orgId=randomUUID()
  outside.identity.deviceId=randomUUID()
  devices.push(second,outside)
  return {orgId,projects,devices}
}

export function stack(label:'harbor'|'waymark'='harbor'){
  const project='rig-'+label+'-'+randomBytes(10).toString('hex')
  const env={PATH:process.env.PATH,HOME:process.env.HOME,LANG:'C',HARNESS_DB_PASSWORD:secret(),HARNESS_PORT:'0',
    HARNESS_FIXTURE_INVESTIGATION_EVIDENCE:'[]',HARNESS_FIXTURE_IDENTITIES:'{}'}
  function docker(...args:string[]){
    const r=spawnSync('docker',args,{cwd:new URL('..',import.meta.url),env,timeout:180000,encoding:'utf8',maxBuffer:2097152})
    // Never relay Docker logs or the generated environment.
    if(r.status!==0)throw Error('Local organization command failed for '+project+' ('+args[0]+')')
    return r.stdout.trim()
  }
  const endpoint=docker('context','inspect','--format','{{.Endpoints.docker.Host}}')
  assert.match(endpoint,/^unix:\/\/\//)
  const compose=(...args:string[])=>docker('--host',endpoint,'compose','--env-file','/dev/null','-f','compose.yaml',
    '--project-name',project,...args)
  return {
    start(active:Pick<Device,"token"|"identity">[],evidence?:unknown[]){
      env.HARNESS_FIXTURE_INVESTIGATION_EVIDENCE=JSON.stringify(evidence??[])
      env.HARNESS_FIXTURE_IDENTITIES=JSON.stringify(Object.fromEntries(active.map(d=>[d.token,d.identity])))
      if(env.HARNESS_PORT==='0')compose('up','--build','--pull','never','--wait','--wait-timeout','90')
      else compose('up','--no-build','--pull','never','--force-recreate','--no-deps','--wait','--wait-timeout','60','control')
      const host=compose('port','control','8080')
      assert.match(host,/^127\.0\.0\.1:\d+$/)
      if(env.HARNESS_PORT!=='0')assert.equal(host,'127.0.0.1:'+env.HARNESS_PORT)
      env.HARNESS_PORT=host.split(':')[1]
      return 'http://'+host
    },
    // Restricted read-only audit. The private aggregate never enters the report.
    audit(orgId:string):State{
      assert.match(orgId,/^[0-9a-f-]{36}$/)
      const sql="BEGIN READ ONLY; SET LOCAL ROLE rig_lab; SET LOCAL rig.org = '"+orgId+"'; SELECT state FROM team_lab; COMMIT;"
      const state:State=JSON.parse(compose('exec','-T','db','psql','-XqAt','-v','ON_ERROR_STOP=1',
        '-U','harness_fixture','-d','harness','-c',sql))
      assert.ok(state.orgId===orgId)
      return state
    },
    close(){
      compose('down','--volumes','--rmi','local')
      const filter='label=com.docker.compose.project='+project
      for(const resource of ['container','network','volume']){
        assert.equal(docker('--host',endpoint,resource,'ls',resource==='container'?'-aq':'-q','--filter',filter),'')
      }
    }
  }
}

function exerciseDispatch(){
  const route=dispatcher()
  const scan:Scan={carrier:'Blue Parcel',eventId:'scan-18',parcel:'Box-9',region:'west',status:'delivered'}
  const fallback=new Set(['overflow'])
  assert.throws(()=>route(scan,new Set()),/No available delivery route/)
  assert.deepEqual(route(scan,new Set(['west'])),{route:'west',enqueue:true})
  assert.deepEqual(route(scan,fallback),{route:'west',enqueue:false})
  assert.throws(()=>route({...scan,parcel:'Box-10'},fallback),/Conflicting scan/)
  assert.deepEqual(route({...scan,carrier:'Gold Freight'},fallback),{route:'overflow',enqueue:true})
  return 'A retry keeps its first route. Use carrier and event ID together. Escalate conflicting payloads.'
}


export async function lifecycle(){
  const observedAt=new Date().toISOString(),started=performance.now()
  const checks:{id:string,title:string,detail:string,passed:boolean}[]=[]
  const timeline:{time:string,title:string,detail:string}[]=[]
  const pass=(time:string,title:string,detail:string)=>{
    checks.push({id:'ORG-'+String(checks.length+1).padStart(2,'0'),title,detail,passed:true})
    timeline.push({time,title,detail})
  }
  assert.equal(people.length,12)
  assert.equal(new Set(tasks.map(t=>t.owner)).size,people.length)
  assert.equal(tasks.length,people.length)
  for(const team of teams)assert.equal(people.filter(p=>p.team===team.id).length,3)
  const {orgId,projects,devices}=roster()
  const device=(key:string)=>devices.find(d=>d.key===key)!
  const issuer=new Enrollment(),lab=stack()
  const clients=new Map<string,ReturnType<typeof teamClient>>()
  const login=(key:string)=>clients.get(key)!
  const project=(key:string,scope:string,op:string,input:Data={})=>
    login(key).call('projects/'+projects[scope]+'/'+op,input)
  const routing=(key:string,op:string,input:Data={})=>project(key,'routing',op,input)
  const removed=devices.filter(d=>d.owner===leaver)
  assert.equal(removed.length,2)
  const assignments:{id:string,owner:string,team:string,phase:string}[]=[]
  let auditPhases:string[]=[]
  try{
    const initial=devices.filter(d=>d.owner!==joiner)
    const origin=lab.start(initial)
    for(const d of devices)clients.set(d.key,teamClient({origin,token:d.token}))
    async function changeDirectory(active:Device[]){
      assert.ok(lab.start(active)===origin)
      // Drain closed sockets after the synchronous Compose replacement.
      await new Promise(resolve=>setTimeout(resolve,100))
    }
    function enroll(d:Device){
      const key=secret(),challenge=issuer.begin(d.identity,origin,key)
      const proof=issuer.consume(challenge,origin,key)
      assert.ok(binding(issuer.verify(proof))===binding(d.identity))
      assert.throws(()=>issuer.consume(challenge,origin,key),/UNAUTHENTICATED/)
    }
    for(const d of initial)enroll(d)
    // Invalid tokens are rejected before the fixture parses any v2 envelope.
    async function unauthorized(d:Device,path='sync/open',input:Data={},versions:Data={}){
      const r=await fetch(origin+'/v2/'+path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
        headers:{Authorization:'Bearer '+d.token,'Content-Type':'application/json'},
        body:JSON.stringify({version:2,requestId:randomUUID(),input,...versions})})
      assert.equal(r.status,401)
      assert.deepEqual(await r.json(),{error:'UNAUTHENTICATED'})
    }
    for(const scope of Object.keys(projects)){
      const actor=login(leads[scope])
      await actor.open()
      const alias=teams.find(t=>t.id===scope)?.name??'Shared'
      const event={eventId:randomUUID(),projectId:projects[scope],eventVersion:1,type:'project.registered',
        sourceTime:observedAt,expectedRevision:'0',payload:{offline:true,shareLabel:'Dispatch · '+alias}}
      const r=await actor.call('sync/push',{events:[event]})
      assert.equal((r.receipts as Data[])[0].status,'accepted')
    }
    assert.deepEqual(await login('outside').refresh(),[])
    await unauthorized(device(joiner))
    pass('09:00','Open Dispatch for 11 engineers',
      'Four team leads registered four team projects and a shared project. Another tenant saw none. Maya had no access before enrollment.')

    enroll(device(joiner))
    await changeDirectory(devices)
    for(const p of people){
      const visible=await login(p.id).refresh()
      assert.ok(visible.length===2&&[projects.shared,projects[p.team]].every(id=>visible.some(v=>v.projectId===id)))
      const scope=await login(p.id).call('sync/lifecycle',{projectIds:Object.values(projects)})
      assert.equal((scope.projects as Data[]).filter(row=>row.state==='NOT_AVAILABLE').length,3)
    }
    await login('second').open()
    await assert.rejects(project(joiner,'gateway','runs/list'),/NOT_AVAILABLE/)
    pass('09:05','Enroll Maya in Routing',
      'All 12 engineers saw only Dispatch Shared and their own team project. Replaying any enrollment challenge failed.')

    const sharedWork=randomUUID()
    const jobs=new Map<string,{taskId:string,workItemId:string,scope:string}>()
    for(const task of tasks){
      const scope=task.id==='INC-42'?'shared':task.team
      const taskId=randomUUID(),workItemId=[successor,leaver].includes(task.owner)?sharedWork:randomUUID()
      const input={taskId,workItemId,targetId:'fixture-ledger',requiresTaskIds:[],inputDigest:digest(task)}
      const submitted=await project(task.owner,scope,'runs/submit',input)
      assert.ok(submitted.taskId===taskId&&submitted.phase==='queued')
      jobs.set(task.owner,{taskId,workItemId,scope})
    }
    const assigned=lab.audit(orgId)
    assert.equal(Object.keys(assigned.jobs).length,tasks.length)
    for(const task of tasks){
      const {taskId,workItemId,scope}=jobs.get(task.owner)!
      const job=assigned.jobs[taskId]
      assert.ok(job.assignee===binding(device(task.owner).identity)&&job.inputDigest===digest(task)&&
        job.workItemId===workItemId&&job.projectId===projects[scope])
      const visible=await project(task.owner,scope,'runs/status',{taskId})
      assert.ok(visible.taskId===taskId&&visible.phase==='queued')
    }
    pass('09:15','Assign one task per engineer',
      'Each engineer submitted a task. PostgreSQL and the team API confirmed 12 assignments, including linked work for Luca and Nora.')

    const incident=jobs.get('kai')!.taskId
    for(const team of teams){
      const shared=await project(leads[team.id],'shared','runs/status',{taskId:incident})
      assert.equal(shared.phase,'queued')
    }
    await assert.rejects(project(joiner,'shared','runs/submit',{taskId:randomUUID()}),/ACCESS_DENIED/)
    await assert.rejects(routing('outside','runs/list'),/NOT_AVAILABLE/)
    await assert.rejects(routing('kai','runs/status',{taskId:jobs.get(leaver)!.taskId}),/NOT_AVAILABLE/)
    pass('09:20','Share incident work across teams',
      'All four leads could see INC-42. Maya could not submit there. Kai and the other tenant could not see Routing work.')
    const note=exerciseDispatch()
    pass('09:25','Replay a carrier scan',note)

    async function publish(key:string,text:string){
      const taskId=jobs.get(key)!.taskId
      const claim=await routing(key,'runs/claim')
      assert.ok(claim.taskId===taskId)
      const proposalId=randomUUID(),data=Buffer.from(text)
      const attempt={taskId,proposalId,attemptId:claim.attemptId,generation:claim.generation}
      const chunk={...attempt,index:0,count:1,bytes:data.toString('base64'),digest:bytesDigest(data)}
      await routing(key,'runs/chunk',chunk)
      const proposal=await routing(key,'runs/publish',{...attempt,artifactDigest:chunk.digest})
      assert.equal(proposal.phase,'waiting_review')
      const query={taskId,proposalId}
      const decision={...query,expectedRevision:proposal.revision,manifestDigest:proposal.manifestDigest,
        decision:'approve',confirmed:true}
      return {query,decision,bytes:chunk.bytes}
    }
    const original=await publish(leaver,'RTE-82 · '+note+' Replay window: process lifetime in the route fixture.')
    const preview=await routing(successor,'reviews/get',original.query)
    assert.ok(preview.bytes===original.bytes&&preview.manifestDigest===original.decision.manifestDigest)
    await assert.rejects(routing(joiner,'reviews/get',original.query),/ACCESS_DENIED/)
    pass('09:35','Inspect Luca’s handover',
      'Nora read the exact RTE-82 proposal while Luca was active. Maya could see task status but could not read the proposal.')

    async function bookmark(key:string){
      const {incarnation,policyVersion,visibilityVersion}=await login(key).open()
      const page=await routing(key,'runs/list',{limit:1})
      assert.ok(typeof page.nextCursor==='string')
      return {input:{limit:1,cursor:page.nextCursor},versions:{incarnation,policyVersion,visibilityVersion}}
    }
    const saved=new Map<string,Awaited<ReturnType<typeof bookmark>>>()
    for(const d of removed)saved.set(d.key,await bookmark(d.key))
    const old=await bookmark(joiner)
    await assert.rejects(routing(joiner,'runs/list',saved.get(leaver)!.input),/RESYNC_REQUIRED/)
    await login(joiner).open()
    const maya=device(joiner).identity
    maya.teams![0].roles[projects.routing].push('review')
    maya.policyVersion='2'
    await changeDirectory(devices)
    await assert.rejects(routing(joiner,'runs/status',{taskId:original.query.taskId}),/RESYNC_REQUIRED/)
    await login(joiner).open()
    await assert.rejects(routing(joiner,'runs/list',old.input),/RESYNC_REQUIRED/)
    await login(joiner).open()
    const review=await routing(joiner,'reviews/get',original.query)
    assert.ok(review.bytes===original.bytes&&review.manifestDigest===original.decision.manifestDigest)
    await assert.rejects(routing(joiner,'runs/cancel',{taskId:original.query.taskId,
      expectedRevision:original.decision.expectedRevision}),/ACCESS_DENIED/)
    pass('09:45','Grant Maya review access',
      'A borrowed cursor, the old session and the pre-promotion cursor failed. Maya could now review RTE-82 but could not cancel Luca’s task.')


    const before=lab.audit(orgId).jobs[original.query.taskId]
    assert.ok(before.phase==='waiting_review'&&before.proposal?.pages[0]===original.bytes)
    for(const d of removed){
      issuer.revoke(d.identity.deviceId)
      assert.throws(()=>issuer.verify(d.identity),/UNAUTHENTICATED/)
    }
    await changeDirectory(devices.filter(d=>d.owner!==leaver))
    for(const d of removed){
      const stale=saved.get(d.key)!,path='projects/'+projects.routing+'/'
      await unauthorized(d)
      await unauthorized(d,path+'runs/list',stale.input,stale.versions)
      await unauthorized(d,path+'runs/submit',{taskId:randomUUID(),workItemId:randomUUID(),targetId:'fixture-ledger',
        requiresTaskIds:[],inputDigest:digest({request:'after removal'})},stale.versions)
    }
    const prior=await routing(successor,'runs/status',{taskId:original.query.taskId})
    assert.equal(prior.phase,'stale')
    await assert.rejects(routing(joiner,'reviews/decide',original.decision),/STALE_APPROVAL/)
    await assert.rejects(routing(successor,'reviews/get',original.query),/STALE_APPROVAL/)
    await assert.rejects(routing('outside','reviews/get',original.query),/NOT_AVAILABLE/)
    pass('10:30','Revoke both of Luca’s devices',
      'Six attempts to open a session, page old results and submit work returned HTTP 401. The old proposal became stale and could no longer be read or approved.')

    // Use only the content delivered to Nora before departure. The database
    // audit checks retention separately and is never a source for a proposal.
    const text=Buffer.from(preview.bytes,'base64').toString('utf8')
    const fresh=await publish(successor,'RTE-81 · Routing handover from Luca\n'+text)
    await assert.rejects(routing(successor,'reviews/get',fresh.query),/STALE_APPROVAL/)
    await assert.rejects(routing(joiner,'reviews/decide',fresh.decision),/STALE_APPROVAL/)
    await assert.rejects(routing('kai','reviews/get',fresh.query),/NOT_AVAILABLE/)
    const inspected=await routing(joiner,'reviews/get',fresh.query)
    assert.ok(inspected.bytes===fresh.bytes&&inspected.manifestDigest===fresh.decision.manifestDigest)
    const approved=await routing(joiner,'reviews/decide',fresh.decision)
    assert.equal(approved.phase,'approved')
    pass('10:35','Require independent review of the handover',
      'Nora republished the previously reviewed copy as RTE-81. Self-review and approval before inspection failed. Maya inspected the new bytes and approved.')

    const reserve=await routing(successor,'actions/reserve',{...fresh.query,expectedRevision:approved.revision,
      manifestDigest:fresh.decision.manifestDigest,approvalId:approved.approvalId,actionId:randomUUID()})
    assert.equal(reserve.state,'reserved')
    const attempt={actionId:reserve.actionId,taskId:fresh.query.taskId,attemptId:reserve.attemptId,
      generation:reserve.generation,brokerInstanceId:reserve.brokerInstanceId,expectedRevision:reserve.revision}
    const sent=await routing(successor,'actions/begin',attempt)
    assert.equal(sent.state,'sending')
    const receipt=await routing(successor,'actions/receipt',{...attempt,expectedRevision:sent.revision})
    assert.equal(receipt.state,'applied')
    const final=lab.audit(orgId)
    const kept=final.jobs[original.query.taskId],completed=final.jobs[fresh.query.taskId]
    assert.ok(kept.assignee===before.assignee&&kept.principal===before.principal&&kept.inputDigest===before.inputDigest&&
      kept.proposal?.digest===before.proposal.digest&&kept.proposal.pages[0]===original.bytes&&kept.phase==='stale')
    assert.ok(completed.workItemId===kept.workItemId&&completed.phase==='complete'&&
      completed.assignee===binding(device(successor).identity)&&completed.approval?.reviewer===binding(maya))
    assert.equal(Object.keys(final.jobs).length,tasks.length)
    assert.equal(Object.keys(final.actions).length,1)
    assert.equal(final.actions[String(reserve.actionId)].proof?.outcome,'applied')
    const history=(taskId:string)=>final.runEvents.filter(row=>row.taskId===taskId).map(row=>String(row.phase))
    auditPhases=history(kept.taskId)
    assert.deepEqual(auditPhases,['queued','preparing','waiting_review','stale'])
    assert.deepEqual(history(completed.taskId),['queued','preparing','waiting_review','approved','dispatching','complete'])
    for(const {id,owner,team} of tasks)assignments.push({id,owner,team,phase:final.jobs[jobs.get(owner)!.taskId].phase})
    pass('10:40','Verify retention and the new receipt',
      'PostgreSQL retained Luca’s author, proposal bytes and event history. Nora completed the linked work with one applied receipt from the inert local ledger.')
  }finally{
    lab.close()
  }
  pass('10:44','Remove the disposable stack',
    'The unique Compose project had no remaining containers, networks or volumes after cleanup.')
  return {schema:1,synthetic:true,observedAt,durationMs:Math.round(performance.now()-started),
    engine:'Docker Compose · Rig v2 team API · PostgreSQL 17 · SQLite fixture ledger',
    checks,timeline,assignments,
    retention:{retained:true,removedDevices:removed.length,author:leaver,successor,
      originalTask:'RTE-82',successorTask:'RTE-81',phases:auditPhases},
    limitations:[
      'Directory changes replace the control container with a new synthetic token map. No live identity provider is connected.',
      'Retention is verified before teardown. The successor uses a copy reviewed before departure. Stale proposals cannot be fetched again.',
      'The 12 assignments exercise submission and visibility. Only the Routing handover is executed to completion in this scenario.'
    ]}
}

if(import.meta.main){
  assert.ok(process.argv.length===3&&process.argv[2]==='--run','Pass --run to start a disposable local Compose rehearsal.')
  console.log(JSON.stringify(await lifecycle(),null,2))
}

