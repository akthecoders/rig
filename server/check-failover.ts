// Disposable Compose exercise. It can only create a fresh namespace and
// target an empty standby, never adopt an existing recovery target.
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import pg from 'pg';
import {FixtureLedger} from './ledger.ts';
import {migratePostgres} from './migrations.ts';
import {digest,type Identity,type Data} from './team-access.ts';
import {onboardForRecovery} from './check-recovery-board.ts';
import {serviceRehearsal,witnessedStore} from './team-recovery.ts';
import {failoverFixture,failoverFixtureApproval,failoverSigned,failoverSigningBytes,inspectFailover,
  inspectPendingFailover,inspectInterruption,witnessedService,type FailoverInputs,type PendingFailover} from './failover.ts';
import {fresh,postgresStore,versions,type State} from './team-state.ts';
import {teamFixture} from './teams.ts';

const {RIG_SERVICE_REHEARSAL:run,PGHOST:host,PGUSER:user,PGDATABASE:database,PGPASSWORD:password}=process.env;
assert.ok(run&&/^rig-verify-[a-f0-9]{20}$/.test(run)&&host==='db'&&user==='harness_fixture'&&database==='harness'&&password);
const options={host,user,password,port:5432,connectionTimeoutMillis:5000,max:4,statement_timeout:10000};
const primary=new pg.Pool({...options,database});
const target='harness_standby_'+run.slice(-20),standby=new pg.Pool({...options,database:target});
const dir=mkdtempSync(join(tmpdir(),'rig-switchover-'));
const ledger=new FixtureLedger(join(dir,'authority.sqlite'),Date.now);
async function exercise(mode:'service'|'standby',run:string,interrupt?:'absent'|'installed'){
  const orgId=randomUUID(),projectId=randomUUID(),epoch=ledger.epoch(orgId);
  const paths={backupPath:join(mkdtempSync(join(dir,'base-')),'base.json'),witnessPath:join(mkdtempSync(join(dir,'latest-')),'latest.json')};
  const clock=Date.now,witness=serviceRehearsal(orgId,ledger,clock,paths);
  const actor=():Identity=>({orgId,principalId:randomUUID(),deviceId:randomUUID(),credentialVersion:'1',policyVersion:'1',
    visibilityVersion:'1',active:true,expiresAt:clock()+3600000});
  const owner=actor(),reviewer=actor(),observer=actor(),actors=[owner,reviewer,...(interrupt?[observer]:[])];
  owner.canCreateProject=true;owner.roles={[projectId]:['view','admin','prepare','dispatch']};
  reviewer.roles={[projectId]:['view','review']};
  await primary.query('INSERT INTO team_lab(org_id,state) VALUES($1,$2)',[orgId,fresh(orgId,epoch)]);
  const store=witnessedStore(orgId,postgresStore(primary,{requireExisting:true}),actors,witness);
  const before=teamFixture({actors,store,ledger,clock});
  const state=async(db=primary):Promise<State>=>(await db.query('SELECT state FROM team_lab WHERE org_id=$1',[orgId])).rows[0].state;
  const request=(s:State,a:Identity,input:Data)=>({version:2,requestId:randomUUID(),...versions(s,a),input});
  const call=async(path:string,input:Data={},a=owner)=>before.execute(a,path,request(await state(),a,input));
  const event=(label:string,revision:string)=>({eventId:randomUUID(),projectId,eventVersion:1,sourceTime:new Date().toISOString(),
    expectedRevision:revision,type:revision==='0'?'project.registered':'project.labelUpdated',
    payload:revision==='0'?{shareLabel:label,offline:true}:{shareLabel:label}});
  const initial=await call('sync/push',{events:[event('Initial organization','0')]});
  assert.equal((initial.receipts as Data[])[0].status,'accepted');
  const board=await onboardForRecovery(projectId,actors,actor(),reviewer,clock(),call);
  const old=await call('sync/snapshot');
  witness.snapshot(await state());
  const stale=witness.currentPosition();
  const update=await call('sync/push',{events:[event('Changed after snapshot','1')]});
  assert.equal((update.receipts as Data[])[0].status,'accepted');
  await board.handoff(clock());
  const position=structuredClone(witness.currentPosition());
  assert.notEqual(position.revocationDigest,stale.revocationDigest);
  const prior=await state(),next=actors.map(a=>({...structuredClone(a),grants:[],
    credentialVersion:String(BigInt(a.credentialVersion)+1n),visibilityVersion:String(BigInt(a.visibilityVersion)+1n)}));
  if(interrupt)next.find(a=>a.principalId===observer.principalId)!.active=false;
  const input:FailoverInputs={primary,...(mode==='standby'&&{standby}),paths,actors:next,ledger,
    profile:{version:1,mode:'disposable',orgId,run,position,target:mode,startedAt:clock(),maxLossMs:300000,maxRecoveryMs:900000}};
  const profile=input.profile;
  await assert.rejects(failoverFixture({...input,profile:{...profile,position:stale}}));
  await assert.rejects(failoverFixture({...input,actors:next.slice(0,1)}));
  assert.equal(ledger.epoch(orgId),epoch);
  assert.equal(digest(await state()),digest(prior));
  const installationId=interrupt?randomUUID():undefined;
  async function reconcile(id:string,outcome:'absent'|'installed'){
    const operator=generateKeyPairSync('ed25519'),independent=generateKeyPairSync('ed25519');
    const keys={installationId:id,operatorSpki:operator.publicKey.export({type:'spki',format:'der'}).toString('base64'),
      reviewerSpki:independent.publicKey.export({type:'spki',format:'der'}).toString('base64')};
    const authorize=(action:'install'|PendingFailover)=>({installationId:id,current:()=>true,
      operatorSignature:sign(null,failoverSigningBytes(input,action,'operator',id),operator.privateKey).toString('base64'),
      reviewerSignature:sign(null,failoverSigningBytes(input,action,'reviewer',id),independent.privateKey).toString('base64')});
    const request=authorize('install');
    await assert.rejects(failoverSigned(input,'install',request),/UNKNOWN_AUTHORITY/);
    await assert.rejects(failoverFixtureApproval(input,'install',{...request,current:()=>false},keys),/UNKNOWN_AUTHORITY/);
    await assert.rejects(failoverFixtureApproval(input,'install',{...request,
      reviewerSignature:request.operatorSignature},keys),/UNKNOWN_AUTHORITY/);
    const finish=ledger.finishInstall;
    if(outcome==='absent'){
      assert.equal(input.standby,standby);
      await standby.query(`CREATE FUNCTION interrupt_rehearsal() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'qualification interruption'; END $$;
        CREATE TRIGGER simulated_loss BEFORE UPDATE ON public.team_lab FOR EACH ROW EXECUTE FUNCTION interrupt_rehearsal()`);
    }else ledger.finishInstall=()=>{throw new Error('Acknowledgement lost')};
    try{
      await assert.rejects(failoverFixtureApproval(input,'install',request,keys),/RECOVERY_OUTCOME_UNKNOWN/);
    }finally{
      ledger.finishInstall=finish;
      if(outcome==='absent')await standby.query('DROP TRIGGER simulated_loss ON public.team_lab; DROP FUNCTION interrupt_rehearsal()');
    }
    assert.throws(()=>ledger.checkAuthority(orgId),/RECOVERY_REQUIRED/);
    const pending=await inspectPendingFailover(input,id);
    assert.equal(pending.status,outcome);
    await assert.rejects(inspectPendingFailover(input,randomUUID()));
    await assert.rejects(failoverFixtureApproval(input,pending,request,keys),/UNKNOWN_AUTHORITY/);
    const permit=authorize(pending);
    await assert.rejects(failoverFixtureApproval(input,{...pending,stateDigest:'0'.repeat(64)},permit,keys));
    const version=async()=>(await (input.standby??primary).query('SELECT xmin::text FROM team_lab WHERE org_id=$1',[orgId])).rows[0]?.xmin;
    const before=await version();
    assert.equal(before===undefined,outcome==='absent');
    if(outcome==='absent'){
      // Advance only this disposable checker past the allowed loss window.
      // The original approval must not make an old backup installable.
      try{
        Date.now=()=>clock()+input.profile.maxLossMs+1;
        await assert.rejects(failoverFixtureApproval(input,pending,permit,keys),/INVALID_SNAPSHOT/);
      }finally{Date.now=clock}
      assert.equal(await version(),before);
    }
    const receipt=await failoverFixtureApproval(input,pending,permit,keys);
    assert.equal(receipt.stateDigest,pending.stateDigest);
    if(outcome==='installed')assert.equal(await version(),before);
    await assert.rejects(failoverFixtureApproval(input,pending,permit,keys));
    return receipt;
  }
  const result=interrupt&&installationId?await reconcile(installationId,interrupt):await failoverFixture(input);
  assert.ok(result.priorEpochFenced&&result.withinRecoveryWindow&&!result.replayAllowed);
  assert.equal(result.lostLabels,1);
  const measurement=result.lossMeasurement;
  assert.equal(measurement.version,1);
  assert.equal(measurement.basis,interrupt==='installed'?'staged_image':'before_commit');
  assert.ok(measurement.snapshotAt<=measurement.measuredAt&&measurement.measuredAt<=clock());
  assert.equal(measurement.measuredAt-measurement.snapshotAt,result.snapshotAgeMs);
  assert.equal((await inspectFailover(input,installationId)).stateDigest,result.stateDigest);
  await assert.rejects(failoverFixture(input));
  assert.equal(result.incarnation,ledger.epoch(orgId));
  await assert.rejects(before.execute(owner,'sync/snapshot',request(prior,owner,{})));
  const target=input.standby??primary,restored=await state(target);
  assert.equal(digest(restored),result.stateDigest);
  const service=teamFixture({actors:next,ledger,clock,store:postgresStore(target,{requireExisting:true})});
  const freshCall=(path:string,input:Data={},a:Identity=next[0])=>service.execute(a,path,request(restored,a,input));
  await board.checkRestored(freshCall,next[1]);
  if(interrupt)await assert.rejects(freshCall('sync/snapshot',{},observer),/UNAUTHENTICATED/);
  await assert.rejects(freshCall('sync/open',{},owner),/UNAUTHENTICATED/);
  await assert.rejects(freshCall('sync/pull',{cursor:old.cursor}),/RESYNC_REQUIRED/);
  const page=await freshCall('sync/snapshot');
  assert.notEqual(page.cursor,old.cursor);
  const measured=clock()-profile.startedAt;
  assert.ok(measured<=profile.maxRecoveryMs&&result.oldestLostMs<=profile.maxLossMs);
  console.log(JSON.stringify({target:mode,interruption:interrupt,elapsedMs:measured,lossBasis:measurement.basis,
    oldestLostMs:result.oldestLostMs,lostLabels:result.lostLabels,
    preservedOffboarding:true,fenced:true,replay:false,verifiedReadback:true}));
}
async function interruptWrite(run:string,changed:boolean){
  const orgId=randomUUID(),incarnation=ledger.epoch(orgId),root=mkdtempSync(join(dir,'recovery-'));
  const actors:Identity[]=[{orgId,principalId:randomUUID(),deviceId:randomUUID(),credentialVersion:'1',policyVersion:'1',
    visibilityVersion:'1',active:true,expiresAt:Date.now()+3600000,grants:[],canCreateProject:true}];
  await primary.query('INSERT INTO team_lab(org_id,state) VALUES($1,$2)',[orgId,fresh(orgId,incarnation)]);
  const options={run,root,pool:primary,ledger,actors};
  const service=await witnessedService(options),position=service.position(orgId),paths=service.paths(orgId);
  const inspect=()=>inspectInterruption({...options,orgId});
  await assert.rejects(inspect());
  const reserve=ledger.reservePosition;
  let stopped=false;
  try{
    ledger.reservePosition=(...args)=>{
      reserve.apply(ledger,args);
      stopped=true;
      throw Error('Simulated interruption before the database response');
    };
    await assert.rejects(service.store.mutate(orgId,incarnation,s=>{s.visibility='2'}));
  }finally{ledger.reservePosition=reserve}
  assert.ok(stopped);
  assert.throws(()=>service.position(orgId));
  await assert.rejects(witnessedService(options));
  const prior=await inspect();
  assert.deepEqual(prior.position,position);
  assert.equal(prior.interruption.source,'service');
  await assert.rejects(inspectInterruption({...options,orgId,pool:standby}));
  const next=[{...actors[0],credentialVersion:'2',visibilityVersion:'2'}];
  const input:FailoverInputs={primary,paths,actors:next,ledger,profile:{version:1,mode:'disposable',orgId,run,
    position,interruption:prior.interruption,target:'service',startedAt:Date.now(),maxLossMs:300000,maxRecoveryMs:900000}};
  const {interruption:_,...unbound}=input.profile;
  await assert.rejects(failoverFixture({...input,profile:unbound}));
  await assert.rejects(failoverFixture({...input,profile:{...unbound,interruption:{...prior.interruption,stamp:'0'.repeat(64)}}}));
  const installationId=randomUUID(),operator=generateKeyPairSync('ed25519'),reviewer=generateKeyPairSync('ed25519');
  const keys={installationId,operatorSpki:operator.publicKey.export({type:'spki',format:'der'}).toString('base64'),
    reviewerSpki:reviewer.publicKey.export({type:'spki',format:'der'}).toString('base64')};
  const request={installationId,current:()=>true,
    operatorSignature:sign(null,failoverSigningBytes(input,'install','operator',installationId),operator.privateKey).toString('base64'),
    reviewerSignature:sign(null,failoverSigningBytes(input,'install','reviewer',installationId),reviewer.privateKey).toString('base64')};
  if(changed){
    await primary.query("UPDATE team_lab SET state=jsonb_set(state, '{visibility}', to_jsonb('2'::text)) WHERE org_id=$1",[orgId]);
    await assert.rejects(inspect());
    await assert.rejects(failoverFixtureApproval(input,'install',request,keys));
    await assert.rejects(witnessedService(options));
    return;
  }
  const result=await failoverFixtureApproval(input,'install',request,keys);
  assert.notEqual(result.incarnation,incarnation);
  await assert.rejects(inspect());
  await assert.rejects(failoverFixtureApproval(input,'install',request,keys));
  const resumed=await witnessedService({...options,actors:next});
  assert.equal(resumed.position(orgId).incarnation,result.incarnation);
  assert.equal(await resumed.store.mutate(orgId,result.incarnation,s=>s.orgId),orgId);
}
async function restart(run:string){
  const orgId=randomUUID(),incarnation=ledger.epoch(orgId),root=mkdtempSync(join(dir,'persist-'));
  const actors:Identity[]=[{orgId,principalId:randomUUID(),deviceId:randomUUID(),credentialVersion:'1',policyVersion:'1',
    visibilityVersion:'1',active:true,expiresAt:Date.now()+3600000,grants:[],canCreateProject:true}];
  await primary.query('INSERT INTO team_lab(org_id,state) VALUES($1,$2)',[orgId,fresh(orgId,incarnation)]);
  const options={run,root,pool:primary,ledger,actors};
  const original=await witnessedService(options);
  await original.store.mutate(orgId,incarnation,s=>{s.visibility='2'});
  const initial=original.position(orgId);
  const reopened=await witnessedService(options);
  const position=reopened.position(orgId);
  assert.ok(position.sequence>initial.sequence);
  assert.equal(initial.stateDigest,position.stateDigest);
  assert.throws(()=>original.position(orgId));
  await assert.rejects(original.store.mutate(orgId,incarnation,()=>assert.fail('Retired service wrote')));
  const next=[{...actors[0],credentialVersion:'2',visibilityVersion:'2'}];
  const input:FailoverInputs={primary,standby,paths:reopened.paths(orgId),actors:next,ledger,
    profile:{version:1,mode:'disposable',orgId,run,position,target:'standby',startedAt:Date.now(),maxLossMs:300000,maxRecoveryMs:900000}};
  await assert.rejects(failoverFixture({...input,profile:{...input.profile,position:initial}}));
  const result=await failoverFixture(input);
  assert.equal(result.lostLabels,0);
  await assert.rejects(witnessedService({...options,actors:next}));
  const service=await witnessedService({...options,pool:standby,actors:next});
  assert.equal(service.position(orgId).incarnation,result.incarnation);
  assert.equal(await service.store.mutate(orgId,result.incarnation,s=>s.orgId),orgId);
  const after=[{...actors[0],credentialVersion:'3',visibilityVersion:'3'}];
  const repeated:FailoverInputs={primary:standby,paths:service.paths(orgId),actors:after,ledger,
    profile:{version:2,source:'standby',target:'service',mode:'disposable',orgId,run,position:service.position(orgId),
      startedAt:Date.now(),maxLossMs:300000,maxRecoveryMs:900000}};
  const {source:_,...profile}=repeated.profile;
  await assert.rejects(failoverFixture({...repeated,profile:{...profile,version:1}}));
  await assert.rejects(failoverFixture({...repeated,profile:{...profile,version:2,source:'service'}}));
  await assert.rejects(failoverFixture({...repeated,primary}));
  assert.deepEqual(service.position(orgId),repeated.profile.position);
  const restored=await failoverFixture(repeated);
  assert.equal(restored.source,'standby');
  assert.equal(restored.activeSource,'standby');
  assert.equal(restored.lostLabels,0);
  assert.equal((await inspectFailover(repeated)).incarnation,restored.incarnation);
  assert.notEqual(restored.incarnation,result.incarnation);
  await assert.rejects(service.store.mutate(orgId,result.incarnation,()=>assert.fail('Writer survived second recovery')));
  const active=await witnessedService({...options,pool:standby,actors:after});
  assert.equal(active.position(orgId).incarnation,restored.incarnation);
  assert.equal(await active.store.mutate(orgId,restored.incarnation,s=>s.orgId),orgId);
  rmSync(active.paths(orgId).witnessPath);
  await assert.rejects(witnessedService({...options,pool:standby,actors:after}));
  console.log('Witnessed service reopened, fenced the retired writer, switched targets, recovered the active standby and rejected missing witness data.');
}
try{
  await primary.query('CREATE DATABASE '+target);
  await migratePostgres(standby);
  await exercise('service',run);
  await exercise('standby',run);
  await exercise('standby',run,'absent');
  await exercise('service',run,'installed');
  await restart(run);
  await interruptWrite(run,false);
  await interruptWrite(run,true);
  console.log('Interrupted private writes recovered only with unchanged state and two fresh signatures. Changed state remained fenced.');
}finally{
  await Promise.all([primary.end(),standby.end()]);
  ledger.close();rmSync(dir,{recursive:true,force:true});
}
