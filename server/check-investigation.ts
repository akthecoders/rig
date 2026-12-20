// Only inside a disposable verification stack. Interrupt a real Node process
// between evidence and publication. Use independent connections and the DB clock.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {randomUUID as id} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import pg from 'pg';
import {FixtureLedger} from './ledger.ts';
import {type Data,type Identity} from './team-access.ts';
import {InvestigationFixture} from './team-investigation.ts';
import {serviceRehearsal} from './team-recovery.ts';
import {postgresStore,versions,type State} from './team-state.ts';
import {teamFixture} from './teams.ts';

const {PGHOST:host,PGDATABASE:database,PGUSER:user,PGPASSWORD:password,RIG_SERVICE_REHEARSAL:namespace}=process.env;
assert.ok(/^rig-verify-[a-f0-9]{20}$/.test(namespace??'')&&host==='db'&&database==='harness'&&user==='harness_fixture'&&password);
const pool=new pg.Pool({host,user,database,password,port:5432,max:2,statement_timeout:4000,connectionTimeoutMillis:4000});
const store=postgresStore(pool);
type Trial={actors:Identity[];projectId:string;sourceId:string;selector:string;journal:string;samples:Data[]};
type Service=ReturnType<typeof teamFixture>;
const audit=async(org:string):Promise<State>=>{
  const row=await pool.query('SELECT state FROM team_lab WHERE org_id=$1',[org]);
  assert.equal(row.rowCount,1);
  return row.rows[0].state;
};
async function send(service:Service,actor:Identity,path:string,input:Data={}){
  const state=await audit(actor.orgId);
  return service.execute(actor,path,{version:2,requestId:id(),...versions(state,actor),input});
}

async function primary(){
  const [message]=await once(process,'message',{signal:AbortSignal.timeout(6000)});
  const {trial,notice}=message as {trial:Trial;notice:Data};
  const {actors,projectId,samples,journal}=trial;
  const ledger=new FixtureLedger(journal);
  const primary=teamFixture({store,ledger,actors,investigationEvidence:new InvestigationFixture(samples),
    async afterInvestigationRead(signal){
      process.send!('evidence-read');
      await wait(6000,undefined,{signal});
    }});
  const reply=await send(primary,actors[1],'projects/'+projectId+'/intake/deliver',notice);
  assert.equal(reply.investigation,'queued');
  process.send!('delivery-accepted');
  // Bound the fixture lifetime even if the parent goes away.
  await wait(6500);
  await primary.closeInvestigations();
  ledger.close();
  throw Error('The primary was not interrupted on time.');
}

function makeTrial(dir:string):Trial{
  const orgId=id(),projectId=id(),sourceId=id(),selector=id(),now=Date.now(),expiresAt=now+300_000;
  const actors:Identity[]=['subscription.enroll','event.deliver','brief.read','investigation.read','brief.read'].map((operation,i)=>({
    orgId,principalId:id(),deviceId:id(),credentialVersion:'1',visibilityVersion:'1',policyVersion:'1',
    active:true,expiresAt,canCreateProject:i===0,...(i%2?{serviceKind:'fixture-intake' as const}:{}),
    roles:i%2?{}:{[projectId]:i===0?['view','admin']:['view']},
    grants:[{id:id(),revision:'1',projectId,source:'fixture-event',resource:sourceId,purpose:'synthetic-triage',
      destination:'team-board',active:true,upstream:true,expiresAt,operation}]}));
  actors[0].grants!.push({...actors[2].grants![0],id:id()});
  const samples=['duration_ms','queue_depth'].map((kind,i)=>{
    const artifactId=id();
    return {orgId,projectId,sourceId,eventId:id(),evidenceRevision:'1',
      release:{id:id(),artifactId,observedAt:now},
      metric:{id:id(),artifactId,observedAt:now,kind,value:i?25:900,limit:100}};
  });
  return {actors,projectId,sourceId,selector,journal:join(dir,'private.sqlite'),samples};
}

async function interrupt(trial:Trial,notice:Data){
  const child=fork(new URL(import.meta.url),['--primary'],{stdio:['ignore','ignore','inherit','ipc'],
    env:{PGHOST:host,PGUSER:user,PGDATABASE:database,PGPASSWORD:password,RIG_SERVICE_REHEARSAL:namespace}});
  const exit=once(child,'exit');
  try{
    const seen=new Set<string>();
    const ready=new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Investigator did not reach the read barrier')),7000);
      exit.then(()=>{clearTimeout(timer);reject(Error('Unexpected primary exit'))},reject);
      child.on('message',phase=>{
        seen.add(String(phase));
        if(seen.has('evidence-read')&&seen.has('delivery-accepted')){clearTimeout(timer);resolve()}
      });
    });
    child.send({trial,notice});
    await ready;
  }finally{
    if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
    const [,signal]=await exit;
    assert.equal(signal,'SIGKILL');
  }
}

async function exercise(trial:Trial,ledger:FixtureLedger){
  const {projectId,sourceId,selector,samples}=trial;
  const org=trial.actors[0].orgId,route='projects/'+projectId+'/';
  const initial=ledger.epoch(org);
  await store.mutate(org,initial,()=>{});
  const events=(s:State)=>s.boards![projectId].intake!.events;
  const report=async()=>events(await audit(org));
  const evidence=new InvestigationFixture(samples);
  let worker:string|undefined;
  const start=()=>teamFixture({store,ledger,actors:trial.actors,investigationEvidence:evidence,
    async afterInvestigationRead(){worker=(await report()).at(-1)!.investigation!.attempt!.worker}});
  let standby=start();
  const call=(i:number,op:string,input:Data={})=>send(standby,trial.actors[i],route+op,input);
  const board=(i:number)=>call(i,'work/list');
  const register=await send(standby,trial.actors[0],'sync/push',{events:[{eventVersion:1,eventId:id(),projectId,
    type:'project.registered',sourceTime:new Date().toISOString(),expectedRevision:'0',payload:{shareLabel:'Signal lab',offline:false}}]});
  assert.equal((register.receipts as Data[])[0].status,'accepted');
  const {taskId}=await call(0,'work/assign',{expectedRevision:(await board(0)).revision,ownerId:trial.actors[2].principalId,
    kind:'oncall',title:'Monitor the delivery queue'});
  const witness=serviceRehearsal(org,ledger,Date.now);
  let snapshot:ReturnType<typeof witness.snapshot>|undefined;
  let previousNotice:Data|undefined;
  for(const [i,sample] of samples.entries()){
    const {leaseId}=await call(0,'intake/enroll',{sourceId,selector,previousLeaseId:null,deviceId:trial.actors[1].deviceId,
      investigatorDeviceId:trial.actors[3].deviceId,expiresAt:Date.now()+120000});
    if(previousNotice){
      await assert.rejects(call(1,'intake/deliver',previousNotice),/NOT_AVAILABLE/);
      assert.equal((await call(1,'intake/deliver',{...previousNotice,leaseId})).status,'duplicate');
    }
    const notice={eventId:sample.eventId,sourceId,selector,leaseId,sequence:i+1,evidenceRevision:'1'};
    await interrupt(trial,notice);
    const interrupted=await audit(org);
    const claimed=events(interrupted)[i].investigation!;
    assert.ok(claimed.status==='running'&&claimed.attempts===1&&claimed.attempt);
    assert.equal(events(interrupted)[i].reading,undefined);
    if(!i)snapshot=witness.snapshot(interrupted);
    assert.equal((await call(1,'intake/deliver',notice)).status,'duplicate');
    assert.equal(await standby.investigate!(org),'idle');
    const now=async()=>Number((await pool.query('SELECT floor(extract(epoch FROM clock_timestamp())*1000) AS clock')).rows[0].clock);
    const remaining=claimed.attempt.expiresAt-await now();
    assert.ok(remaining>0&&remaining<=15000);
    await wait(remaining+100);
    assert.ok(await now()>=claimed.attempt.expiresAt);
    // The same service sweeper that runs with all clients disconnected.
    await standby.expire(org);
    let rows=await report();
    for(let n=0;n<60&&rows[i].investigation?.status!=='complete';n++){await wait(50);rows=await report()}
    const job=rows[i].investigation!;
    assert.equal(rows.length,i+1);
    assert.ok(worker&&worker!==claimed.attempt.worker);
    worker=undefined;
    assert.ok(job.status==='complete'&&job.attempts===2&&!job.attempt);
    assert.deepEqual(job.citations,['release','metric'].map(kind=>({kind,id:(sample[kind] as Data).id,revision:'1'})));
    assert.equal((await call(1,'intake/deliver',notice)).status,'duplicate');
    assert.equal(await standby.investigate!(org),'idle');
    const briefs=(await board(i?4:2)).intakeBriefs as Data[];
    assert.equal(briefs.length,1);
    assert.equal(briefs[0].status,i?'reported_within_limit':'reported_above_limit');
    assert.deepEqual(briefs[0].citations,job.citations);
    if(i){
      assert.equal((await board(2)).intakeBriefs,undefined);
      assert.equal((await report())[0].investigation?.reason,'authorization_ended');
      assert.equal(((await board(4)).tasks as Data[])[0].intakeRef,undefined);
      break;
    }

    const intakeRef={version:1,sourceId,eventId:sample.eventId};
    await call(0,'work/handoff',{expectedRevision:(await board(0)).revision,taskId,ownerId:trial.actors[4].principalId,intakeRef});
    for(const viewer of [2,4])assert.deepEqual(((await board(viewer)).tasks as Data[])[0].intakeRef,intakeRef);
    const priorRoster=trial.actors;
    priorRoster[2].grants![0].active=false;
    assert.equal(((await board(2)).tasks as Data[])[0].intakeRef,undefined);
    assert.deepEqual(((await board(4)).tasks as Data[])[0].intakeRef,intakeRef);
    assert.equal((await board(2)).intakeBriefs,undefined);
    assert.equal(((await board(4)).intakeBriefs as Data[]).length,1);
    const latest=await audit(org);
    witness.acknowledge(latest,priorRoster);
    const history=witness.stop();
    await standby.closeInvestigations();
    const old=standby;
    assert.ok(snapshot);
    // Roll back only this isolated organization while its clients are offline.
    const copy=snapshot;
    await store.mutate(org,initial,s=>{assert.deepEqual(s,latest);Object.assign(s,structuredClone(copy.state))});
    assert.deepEqual(await audit(org),copy.state);
    const restored=witness.recover(copy,history);
    await store.mutate(org,initial,s=>{assert.deepEqual(s,copy.state);Object.assign(s,restored.state)});
    const current=await audit(org);
    assert.notEqual(current.incarnation,initial);
    assert.equal(events(current)[0].investigation?.attempts,2);
    assert.equal(events(current)[0].investigation?.citations,undefined);
    assert.equal(events(current)[0].reading,undefined);
    assert.equal(current.boards![projectId].tasks[String(taskId)].ownerId,priorRoster[4].principalId);
    await assert.rejects(send(old,priorRoster[0],'sync/open'),/RECOVERY_REQUIRED/);
    await assert.rejects(old.expire(org),/RECOVERY_REQUIRED/);
    trial.actors=restored.actors;
    assert.ok(trial.actors.every(actor=>!actor.grants?.length));
    standby=start();
    await assert.rejects(send(standby,priorRoster[0],'sync/open'),/UNAUTHENTICATED/);
    assert.equal((await board(4)).intakeBriefs,undefined);
    await assert.rejects(call(1,'intake/deliver',notice),/NOT_AVAILABLE/);
    for(const [k,actor] of trial.actors.entries()){
      actor.grants=priorRoster[k].grants!.filter(g=>g.active).map(g=>({...g,id:id(),revision:'2'}));
    }
    previousNotice=notice;
  }
  await standby.closeInvestigations();
  console.log('Verified two real investigator exits, two DB-clock takeovers, exactly one cited brief per event, handoff, stale writer denial, duplicate suppression and renewed enrollment after restore.');
}

try{
  if(process.argv[2]==='--primary')await primary();
  else{
    const dir=mkdtempSync(join(tmpdir(),'rig-intake-'));
    const trial=makeTrial(dir),ledger=new FixtureLedger(trial.journal);
    try{await exercise(trial,ledger)}finally{ledger.close();rmSync(dir,{recursive:true,force:true})}
  }
}finally{await pool.end()}
