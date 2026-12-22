import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,generateKeyPairSync,sign} from 'node:crypto';
import {fixedJobSubject,fixedJobSigningBytes} from '../src/isolation/installation.ts';
import {grantPlan,isInstalledAuthority,fixedJobAllowed,signatureBytes,installAuthority,provisionApprovals,qualificationApprovals,type GrantPlan} from '../src/isolation/approvals.ts';
import {DatabaseSync} from 'node:sqlite';
import {chmodSync,mkdtempSync,rmSync,mkdirSync,realpathSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {canonical,digest} from '../src/contracts.ts';
import {unified} from '../src/source-files.ts';
import {type Authority,type Runtime,type NodeJob} from '../src/isolation/supervisor.ts';
import {isAdmission,nodeVerification,simulateVerification,verificationReview,
  type ReviewedCandidate,type VerificationInput} from '../src/delivery/node-verification.ts';
import {jobSummary} from '../src/delivery/job-summary.ts';
import {appliedPredecessors} from '../src/delivery/checkout-operator.ts';
import {planCheckout,reconcileCheckout,type ApprovedCheckout,type CheckoutObservation} from '../src/delivery/checkout-broker.ts';

function fixture(){
  const uid=()=>randomUUID();
  const scope:VerificationInput['scope']=[uid(),uid(),uid(),uid(),uid()];
  const sourceIds=[uid(),uid()];
  function candidate(repaired=false):ReviewedCandidate{
    const files=['sum','total'].map((name,i)=>{
      const before='export const '+name+' = (a, b) => a - b;\n';
      const after='export const '+name+' = (a, b) => '+(repaired||i?'a + b':'Math.abs(a + b)')+';\n';
      name+='.mjs';
      return {name,before,after,kind:'source',fileId:sourceIds[i],revision:'1',draftRevision:repaired?'2':'1',
        beforeDigest:digest(before),afterDigest:digest(after),diff:unified(name,before,after)};
    });
    const basis={format:'private-text-patch.v1' as const,repository:'demo/sum',base:'main',head:'topic',
      taskRevision:'1',files,baseDigest:digest(files.map(f=>[f.name,f.beforeDigest])),
      headDigest:digest(files.map(f=>[f.name,f.afterDigest]))};
    return {deliveryId:uid(),revision:'2',reviewDigest:digest(uid()),proofId:uid(),
      exact:{...basis,bundleDigest:digest(['delivery.patch.v1',scope,basis])}};
  }
  const input:VerificationInput={version:1,attemptId:uid(),epoch:1,scope,preparedAt:Date.now(),
    toolchain:'node',checks:[{checkId:'unit',path:'sum.test.mjs',text:"import test from 'node:test';\nimport {sum} from './sum.mjs';\ntest('sum',()=>{if(sum(3, 4)!==7)throw Error()});\n"}],
    independent:{reviewerId:uid(),sourceRevision:'1',checks:[{checkId:'negative-case',path:'sealed.test.mjs',
      text:"import test from 'node:test';\nimport {sum} from './sum.mjs';\ntest('signed',()=>{if(sum(-8, 1)!==-7)throw Error()});\n"}]},
    support:[],maxSteps:6,maxOutputBytes:65536,maxSeconds:120,candidate:candidate()};
  return {input,replacement:candidate(true)};
}
function exercise(outcome:(job:NodeJob)=>boolean){
  const db=new DatabaseSync(':memory:');
  const dispatches:NodeJob[]=[],cleaned:string[]=[],deadlines:number[]=[];
  const authority:Authority={consume:r=>({version:1,runId:r.runId,jobDigest:r.jobDigest,
    supervisorDigest:r.supervisorDigest,approvalId:randomUUID(),runtimeDigest:digest('fixture'),
    reviewDigest:digest('review'),endpoint:'system-socket',expiresAt:r.requestedAt+190000}),current:()=>true};
  const runtime:Runtime={
    async prepare(ctx){
      for(const resource of ['volume','stageId','guestId'] as const){
        ctx.reserve(resource);
        ctx.own(resource,resource==='volume'?'rig-node-'+ctx.review.runId:digest([resource,ctx.review.runId]));
      }
      ctx.inspected();
    },
    async execute(ctx){
      ctx.beforeLaunch();
      dispatches.push(ctx.job);
      deadlines.push(ctx.deadline??0);
      const passed=outcome(ctx.job);
      const output=Buffer.from('TAP version 13\n# Subtest: sum\n'+(passed?'':'not ')+'ok 1 - sum\n1..1\n# tests 1\n# suites 0\n# pass '+
        Number(passed)+'\n# fail '+Number(!passed)+'\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 2.5\n');
      return {startedAt:Date.now(),stoppedAt:Date.now(),exitCode:passed?0:1,output};
    },
    async cleanup(ctx){cleaned.push(ctx.review.runId);return true}
  };
  return {db,runtime,authority,current:()=>true,dispatches,cleaned,deadlines};
}

test('a withheld failure requests one fresh review, then retests independent cases without granting a checkout',async t=>{
  const {input,replacement}=fixture(),driver=exercise(job=>job.stage!=='baseline'&&(job.stage!=='withheld'||job.epoch===2));
  t.after(()=>driver.db.close());
  let repairs=0;
  const engine=simulateVerification({...driver,repair:async query=>{
    ++repairs;assert.equal(query.check,'independent');
    assert.doesNotMatch(JSON.stringify(query),/signed|sealed|negative-case|sum\(-8|!==-7/);
    return replacement;
  }});
  const result=await engine.run(input);
  assert.equal(result.status,'simulated');
  assert.equal(result.applicationAllowed,false);assert.equal(result.patch,undefined);
  assert.equal(repairs,1);assert.equal(driver.cleaned.length,6);
  assert.ok(driver.deadlines[0]>=input.preparedAt+input.maxSeconds*1000);
  assert.ok(driver.deadlines.every(d=>d===driver.deadlines[0]));
  assert.deepEqual(driver.dispatches.map(j=>j.stage),['baseline','candidate','withheld','candidate','withheld','retest']);
  const [first,proposed,hidden,revised]=driver.dispatches;
  assert.equal(first.files.find(f=>f.path==='sum.mjs')!.text,input.candidate.exact.files[0].before);
  assert.equal(proposed.files.find(f=>f.path==='sum.mjs')!.text,input.candidate.exact.files[0].after);
  assert.equal(revised.files.find(f=>f.path==='sum.mjs')!.text,replacement.exact.files[0].after);
  assert.ok(!JSON.stringify(proposed).includes('sealed'));
  assert.ok(!JSON.stringify(hidden).includes('sum.test.mjs'));
  assert.ok(driver.dispatches.reduce((n,j)=>n+j.maxOutputBytes,0)<=input.maxOutputBytes);
  assert.deepEqual(verificationReview(input,replacement,'negative-case'),result.review);
  assert.equal(engine.status(input,replacement,'negative-case').repairBound,true);
  assert.equal((await engine.run(input,undefined,replacement)).testsDigest,result.testsDigest);
  assert.equal(driver.dispatches.length,6);assert.equal(repairs,1);
  assert.throws(()=>engine.admission(input,replacement,'negative-case'));
  const pass={review:result.review,current:()=>true};
  driver.db.prepare('UPDATE verification_fixture_v1 SET final=NULL WHERE attempt=?').run(input.attemptId);
  assert.throws(()=>engine.passAvailable(input,replacement,'negative-case',pass));
  await engine.reconcile(input,replacement,'negative-case',pass);
  assert.equal(driver.db.prepare('SELECT final FROM verification_fixture_v1 WHERE attempt=?').get(input.attemptId)?.final,null);
  assert.equal(driver.dispatches.length,6);
  assert.throws(()=>engine.admission(input,replacement,'negative-case'));
  assert.throws(()=>engine.status({...input,epoch:2}));
  assert.throws(()=>verificationReview(input,input.candidate,'negative-case'));
  assert.throws(()=>verificationReview({...input,maxOutputBytes:1024}));
  assert.throws(()=>verificationReview({...input,independent:{...input.independent,reviewerId:input.scope[4]}}));
});
test('candidate, repair and retest cannot drop or replace the failing cases',async t=>{
  for(const [at,change] of [[2,'rename'],[2,'counter'],[2,'truncated'],[4,'rename'],[5,'rename'],[6,'rename']] as const){
    const {input,replacement}=fixture();
    const driver=exercise(job=>job.stage!=='baseline'&&(job.stage!=='withheld'||job.epoch===2));
    t.after(()=>driver.db.close());
    const original=driver.runtime.execute;
    driver.runtime.execute=async context=>{
      const result=await original(context);
      if(driver.dispatches.length!==at)return result;
      const text=Buffer.from(result.output).toString();
      result.output=Buffer.from(change==='rename'?text.replaceAll('sum','another private test'):
        change==='counter'?text.replace('# tests 1','# tests 2').replace('# pass 1','# pass 2'):
        text.replace('1..1','# Interrupted while running: sum\n1..1'));
      return result;
    };
    let repairs=0;
    const result=await simulateVerification({...driver,repair:async()=>{repairs++;return replacement}}).run(input);
    assert.equal(result.status,'blocked',change+' at step '+at);
    if(change==='rename')assert.equal(result.coverageMismatch,true);
    assert.equal(result.applicationAllowed,false);
    assert.equal(result.patch,undefined);
    assert.equal(driver.dispatches.length,at);
    assert.equal(driver.cleaned.length,at);
    assert.equal(repairs,Number(at>2));
    assert.doesNotMatch(JSON.stringify(result),/another private test/);
  }
});

test('equivalent nested TAP suites retain identity across order, duration and outcome changes',async t=>{
  const {input}=fixture(),driver=exercise(job=>job.stage!=='baseline');
  t.after(()=>driver.db.close());
  const original=driver.runtime.execute;
  driver.runtime.execute=async context=>{
    const run=await original(context),fail=run.exitCode!==0;
    const cases=(fail?['first','second']:['second','first']).map((name,i)=>
      '    # Subtest: '+name+'\n    '+(fail&&i===0?'not ':'')+'ok '+(i+1)+' - '+name+'\n').join('');
    run.output=Buffer.from("TAP version 13\n# Subtest: suite\n"+cases+"    1..2\n"+(fail?'not ':'')+
      "ok 1 - suite\n  ---\n  type: 'suite'\n  ...\n1..1\n# tests 2\n# suites 1\n# pass "+(fail?1:2)+
      '\n# fail '+Number(fail)+'\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms '+(fail?12:2)+'\n');
    return run;
  };
  const result=await simulateVerification(driver).run(input);
  assert.equal(result.status,'simulated');
  assert.equal(result.applicationAllowed,false);
});

test('a repair retains the reviewed dependency chain and the exact original non-code basis',()=>{
  const {input,replacement}=fixture();
  const after={deliveryId:randomUUID(),proofId:randomUUID(),reviewDigest:digest('reviewed parent')};
  const withParent=(value:ReviewedCandidate,parent=after)=>{
    const {bundleDigest:_,...rest}=value.exact;
    const basis={...rest,after:parent};
    return {...value,exact:{...basis,bundleDigest:digest(['delivery.patch.v1',input.scope,basis])}};
  };
  input.candidate=withParent(input.candidate);
  assert.doesNotThrow(()=>verificationReview(input,withParent(replacement),'negative-case'));
  assert.throws(()=>verificationReview(input,replacement,'negative-case'));
  const changed=withParent(replacement,{...after,proofId:randomUUID()});
  assert.throws(()=>verificationReview(input,changed,'negative-case'));
});

test('a lost repair reply, stale review, exhausted budget and cancellation do not redispatch',async t=>{
  for(const mode of ['lost','stale','budget','cancel','clean','pending','wrong'] as const){
    const {input,replacement}=fixture(),driver=exercise(job=>mode==='clean'||job.stage==='candidate');
    t.after(()=>driver.db.close());
    let calls=0;
    if(mode==='budget')input.maxSteps=3;
    if(mode==='pending')driver.runtime.cleanup=async()=>false;
    const abort=new AbortController();
    const engine=simulateVerification({...driver,current:()=>mode!=='stale'||!driver.dispatches.length,
      async repair(){
        calls++;
        if(mode==='lost')throw Error('response lost');
        if(mode==='cancel')abort.abort();
        return replacement;
      }});
    const result=await engine.run(input,abort.signal);
    assert.equal(result.status,({lost:'needs_reconciliation',stale:'blocked',budget:'budget',cancel:'cancelled',
      clean:'baseline_passed',pending:'needs_reconciliation',wrong:'rejected'})[mode]);
    if(mode==='lost'){
      assert.equal(engine.status(input).repairReserved,true);
      assert.equal(engine.status(input).repairBound,false);
      await engine.reconcile(input);
      assert.equal(engine.status(input).repairReserved,true);
      assert.equal((await engine.run(input)).status,'needs_reconciliation');assert.equal(calls,1);
      await assert.rejects(engine.run(input,undefined,replacement));assert.equal(driver.dispatches.length,3);
    }
    if(mode==='pending'){
      assert.equal((await engine.run(input)).status,'needs_reconciliation');
      await engine.reconcile(input);assert.equal(driver.dispatches.length,1);
    }
    engine.cancel(input);
    assert.equal((await engine.run(input)).status,'cancelled');
    assert.ok(calls<=1);
  }
});
test('simulated verification keeps two overlapping projects separate during cancellation and interrupted cleanup',
  {timeout:6000},async t=>{
  // This driver emits fixed receipts. It never executes job text or contacts an engine.
  const first=fixture().input,second=fixture().input,driver=exercise(job=>job.stage!=='baseline');
  const both=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  t.after(()=>{release.resolve();driver.db.close()});
  const execute=driver.runtime.execute,cleanup=driver.runtime.cleanup;
  const active=new Map<string,{runId:string;signal:AbortSignal;resources:string[]}>();
  const owner=new Map<string,string>();
  driver.runtime.execute=async ctx=>{
    const result=await execute(ctx);
    if(ctx.job.stage==='baseline'){
      const {projectId}=ctx.job,resources=Object.values(ctx.resources);
      assert.equal(active.has(projectId),false);
      for(const key of resources){
        assert.equal(owner.has(key),false);
        owner.set(key,ctx.review.runId);
      }
      active.set(projectId,{runId:ctx.review.runId,signal:ctx.signal,resources});
      if(active.size===2)both.resolve();
      await release.promise;
    }
    return result;
  };
  let interrupted=true;
  driver.runtime.cleanup=async ctx=>{
    if(ctx.review.runId===active.get(first.scope[0])?.runId&&interrupted){
      interrupted=false;
      return false;
    }
    for(const key of Object.values(ctx.resources)){
      if(!owner.has(key))continue;
      assert.equal(owner.get(key),ctx.review.runId);
      owner.delete(key);
    }
    return cleanup(ctx);
  };
  const engine=simulateVerification(driver);
  const a=engine.run(first),b=engine.run(second);
  await both.promise;
  assert.equal(owner.size,6);
  assert.equal((await simulateVerification(driver).run(first)).status,'needs_reconciliation');
  assert.equal(driver.dispatches.length,2);
  engine.cancel(first);
  assert.equal((await a).status,'needs_reconciliation');
  assert.ok(active.get(first.scope[0])?.signal.aborted);
  assert.equal(active.get(second.scope[0])?.signal.aborted,false);
  const resumed=simulateVerification(driver);
  await resumed.reconcile(first);
  assert.equal((await resumed.run(first)).status,'cancelled');
  assert.equal(owner.size,3);
  assert.ok(active.get(second.scope[0])!.resources.every(key=>owner.has(key)));
  release.resolve();
  const result=await b;
  assert.equal(result.status,'simulated');
  assert.equal(result.applicationAllowed,false);
  assert.equal(owner.size,0);
  assert.equal(driver.dispatches.length,4);
  assert.equal(new Set(driver.cleaned).size,4);
  assert.equal(driver.cleaned.length,4);
});

test('the installed operator cannot start a worker or mint admission with a private delivery preview',async t=>{
  const root=mkdtempSync(join(tmpdir(),'rig-operator-check-')),path=join(root,'journal.sqlite'),db=new DatabaseSync(path);
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true})});
  chmodSync(path,0o600);
  const {input}=fixture();
  const engine=nodeVerification({db,current:()=>true});
  const result=await engine.run(input);
  assert.equal(result.status,'blocked');
  const read=engine.admission(input);
  assert.equal(isAdmission(read),true);
  assert.equal(isAdmission(()=>result),false);
  assert.equal(read(result.review),undefined);
  assert.equal(engine.status(input).jobs[0].receipt?.status,'denied');
  assert.equal(engine.status(input).jobs[0].receipt?.launchRequestedAt,undefined);
});
test('checkout reconciliation binds exact exchange identity, branch, index, edits, content and file versions',()=>{
  const {input}=fixture(),{candidate,scope}=input;
  const value:ApprovedCheckout={version:1,scope,...candidate,testsDigest:digest('tests'),target:{
    repository:candidate.exact.repository,rootIdentity:'1:1:12345',gitIdentity:'1:2:12345',checkoutGeneration:'1',branch:'main',commit:'b'.repeat(40)}};
  const base:CheckoutObservation={head:value.target.commit,branch:'main',tree:'c'.repeat(40),
    headVersion:digest('head'),unaffectedDigest:digest('other'),indexDigest:digest('index'),
    files:candidate.exact.files.map(f=>({path:f.name,identity:digest(f.name),version:digest(f.fileId),mode:0o644 as const,
      headDigest:f.beforeDigest,contentDigest:f.beforeDigest}))};
  const plan=planCheckout(value,base,'apply');
  const partial=structuredClone(base),stagedIdentity=digest('replacement');
  Object.assign(partial.files[0],{contentDigest:value.exact.files[0].afterDigest,identity:stagedIdentity,version:digest('next')});
  const checkpoint={action:'apply' as const,subject:plan.subject,remaining:[0,1],observed:base,stagedIdentity};
  assert.deepEqual(reconcileCheckout(value,partial,checkpoint),{state:'mixed',manual:false,interrupted:true,actions:['finish','reverse']});
  const prior={subject:plan.subject,observed:partial};
  assert.deepEqual(planCheckout(value,partial,'finish',prior).changes.map(f=>f.index),[1]);
  assert.deepEqual(planCheckout(value,partial,'reverse',prior).changes.map(f=>f.index),[0]);
  assert.throws(()=>planCheckout(value,partial,'apply'));
  for(const change of [{identity:digest('alien')},{mode:0o755 as const},{contentDigest:digest('outside')}])
    assert.equal(reconcileCheckout(value,{...partial,files:[{...partial.files[0],...change},partial.files[1]]},checkpoint).manual,true);
  for(const change of [{head:'d'.repeat(40)},{headVersion:digest('moved')},{branch:'other'},{indexDigest:digest('dirty')}]){
    assert.throws(()=>planCheckout(value,{...partial,...change},'finish',prior));
  }
  const edited=structuredClone(partial);edited.files[0].version=digest('later');
  assert.throws(()=>planCheckout(value,edited,'reverse',prior));
  assert.equal(planCheckout(value,{...partial,unaffectedDigest:digest('new unselected edit')},'reverse',prior).changes.length,1);
});

test('distinct operator and reviewer signatures, single-use job slots, cancellation and rollback witnesses',t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'rig-signed-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {input}=fixture(),review=verificationReview(input),job=review.planned[0];
  for(const name of ['access','witness'])mkdirSync(join(dir,name),{mode:0o700});
  const first=generateKeyPairSync('ed25519'),second=generateKeyPairSync('ed25519');
  let current=true;
  const config={installationId:randomUUID(),projectId:input.scope[0],endpoint:'system-socket' as const,
    runtimeDigest:digest('controlled-install'),operatorKey:first.publicKey,reviewerKey:second.publicKey,
    journalPath:join(dir,'access','grants.sqlite'),witnessPath:join(dir,'witness','witness.sqlite'),authorized:()=>current};
  assert.throws(()=>provisionApprovals({...config,operatorKey:second.publicKey},'fixture'));
  const {anchor}=provisionApprovals(config,'fixture');
  const {installationId,endpoint,runtimeDigest}=config;
  const selected={anchor,installationId,approvalId:randomUUID(),reviewDigest:review.packetDigest,endpoint,runtimeDigest,
    issuedAt:Date.now(),expiresAt:Date.now()+120000};
  const plan=grantPlan(job,selected,'fixture');
  const signed=(plan:GrantPlan)=>({plan,operatorSignature:sign(null,signatureBytes(plan,'operator'),first.privateKey),
    reviewerSignature:sign(null,signatureBytes(plan,'reviewer'),second.privateKey)});
  const request=()=>({...job,runId:randomUUID(),requestedAt:Date.now(),supervisorDigest:plan.supervisorDigest});
  const old=readFileSync(config.witnessPath);
  let grants=qualificationApprovals(config);
  try{
    const pair=signed(plan);
    assert.throws(()=>grants.record({...pair,operatorSignature:pair.reviewerSignature}));
    assert.throws(()=>grants.record(signed(grantPlan(job,selected,'operator'))));
    grants.record(pair);
    assert.equal(grants.status(plan.approvalId),'ready');
    assert.equal(grants.exercise({...request(),maxOutputBytes:1024}),undefined);
    assert.equal(grants.exercise({...request(),packetDigest:digest('other')}),undefined);
    assert.equal(grants.status(plan.approvalId),'ready');
    const lease=grants.exercise(request());
    assert.ok(lease);assert.equal(lease.evidence,'fixture');assert.equal(grants.fixtureCurrent(lease),true);
    assert.equal(grants.status(plan.approvalId),'spent');
    current=false;assert.equal(grants.fixtureCurrent(lease),false);current=true;
    grants.close();
    grants=qualificationApprovals(config);
    assert.equal(grants.status(plan.approvalId),'spent');
    assert.equal(grants.exercise(request()),undefined);
    assert.throws(()=>grants.record(signed(grantPlan(job,{...selected,approvalId:randomUUID()},'fixture'))));
    grants.cancel(plan.approvalId);
    assert.equal(grants.status(plan.approvalId),'cancelled');
    assert.equal(grants.fixtureCurrent(lease),false);
  }finally{grants.close()}
  assert.throws(()=>installAuthority(config));
  writeFileSync(config.witnessPath,old);
  assert.throws(()=>qualificationApprovals(config));
});

test('caller-selected keys cannot enroll an installation or turn a signed declaration into permission',t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'rig-closed-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {input}=fixture();
  for(const name of ['access','witness'])mkdirSync(join(dir,name),{mode:0o700});
  const newSigner=()=>generateKeyPairSync('ed25519');
  const owner=newSigner(),reviewer=newSigner(),operator=newSigner(),checker=newSigner();
  const config={installationId:randomUUID(),projectId:input.scope[0],endpoint:'system-socket' as const,
    runtimeDigest:digest('test-only'),operatorKey:operator.publicKey,reviewerKey:checker.publicKey,
    journalPath:join(dir,'access','grants.sqlite'),witnessPath:join(dir,'witness','witness.sqlite'),authorized:()=>true};
  const {anchor}=provisionApprovals(config,'operator');
  const issuedAt=Date.now(),expiresAt=issuedAt+120000;
  const statement={...fixedJobSubject(config,anchor),epoch:1,reviewEvidenceDigest:digest('test-only'),issuedAt,expiresAt};
  const ownerBytes=fixedJobSigningBytes(statement,'owner'),reviewerBytes=fixedJobSigningBytes(statement,'independent');
  assert.ok(!ownerBytes.equals(reviewerBytes));
  assert.throws(()=>fixedJobSigningBytes({...statement,expiresAt:issuedAt+900001},'owner'));
  assert.throws(()=>fixedJobSigningBytes({...statement,expiresAt:issuedAt+1000},'owner'));
  const declaration=canonical({statement,ownerSignature:sign(null,ownerBytes,owner.privateKey).toString('base64'),
    independentSignature:sign(null,reviewerBytes,reviewer.privateKey).toString('base64')});
  let calls=0;
  const grants=installAuthority({...config,declaration,declarationCurrent:()=>{calls++;return true}});
  t.after(grants.close);
  assert.ok(isInstalledAuthority(grants.authority)&&!isInstalledAuthority({...grants.authority}));
  const limited=grants.restrict({allow:()=>true,retain:()=>true});
  assert.ok(isInstalledAuthority(limited));
  for(const value of [grants.authority,limited,{...limited},undefined])assert.equal(fixedJobAllowed(value),false);
  const review=verificationReview(input);
  const scope={anchor,installationId:config.installationId,approvalId:randomUUID(),reviewDigest:review.packetDigest,
    endpoint:config.endpoint,runtimeDigest:config.runtimeDigest,issuedAt,expiresAt};
  const plan=grantPlan(review.planned[0],scope,'operator');
  assert.throws(()=>grants.record({plan,operatorSignature:sign(null,signatureBytes(plan,'operator'),operator.privateKey),
    reviewerSignature:sign(null,signatureBytes(plan,'reviewer'),checker.privateKey)}));
  assert.equal(calls,0);
});


test('operator status locates visible failures without surfacing paths or independent identities even on a retest',()=>{
  const {input}=fixture();
  const counts={class:'failed' as const,tests:3,passed:2,failed:1};
  const receipt={evidence:'admitted' as const,version:1 as const,status:'completed' as const,runId:randomUUID(),
    requestedAt:900,startedAt:1000,stoppedAt:1200,jobDigest:digest('job'),retryAllowed:false as const,
    exitCode:1,outputBytes:1200,outputDigest:digest('report'),diagnostic:{...counts,location:{path:'sum.mjs',line:1,column:4}}};
  const job={stage:'candidate' as const,checkId:'unit' as const,receipt};
  const detail=jobSummary(input,job);
  assert.ok('observation' in detail);
  assert.deepEqual(detail.observation,{version:1,runId:receipt.runId,jobDigest:receipt.jobDigest,checkId:'unit',
    exitCode:1,durationMs:200,outputBytes:1200,outputDigest:receipt.outputDigest,tests:3,passed:2,failed:1,
    location:{input:'source',fileId:input.candidate.exact.files[0].fileId,line:1,column:4}});
  assert.doesNotMatch(JSON.stringify(detail),/sum\.mjs/);
  const unrelated=jobSummary(input,{...job,receipt:{...receipt,diagnostic:{...counts,location:{path:'sealed.test.mjs',line:3,column:1}}}});
  assert.ok('observation' in unrelated);
  assert.equal(unrelated.observation.location,undefined);
  for(const stage of ['withheld','retest'] as const){
    assert.deepEqual(jobSummary(input,{...job,stage,checkId:'negative-case'}),{stage,status:'completed',result:'failed'});
  }
  for(const evidence of ['synthetic','unadmitted'] as const){
    assert.equal('observation' in jobSummary(input,{...job,receipt:{...receipt,evidence}}),false);
  }
});

test('checkout recovery requires the same ordered predecessor proofs as application',()=>{
  const order=['first','second'].map((name,i)=>({deliveryId:randomUUID(),proofId:randomUUID(),repository:'demo/'+name,revision:String(i+1)}));
  const after={...order[1],order:order.map(r=>r.deliveryId)};
  const links={priorCurrent:true,order};
  const project=(l:unknown,a:unknown=after)=>appliedPredecessors({links:l,bundle:{after:a}});
  assert.deepEqual(project(links),order);
  assert.notEqual(digest(project(links)),digest(after.order));
  assert.deepEqual(project({},null),[]);
  for(const change of [{proofId:randomUUID()},{revision:'3'},{repository:'demo/third'}]){
    assert.throws(()=>project({...links,order:[order[0],{...order[1],...change}]}));
    assert.notEqual(digest(project({...links,order:[{...order[0],...change},order[1]]})),digest(order));
  }
  assert.throws(()=>project({...links,priorCurrent:false}));
  assert.throws(()=>project({...links,order:[...order].reverse()}));
  assert.throws(()=>project({...links,order:[order[1],order[1]]},{...after,order:[order[1].deliveryId,order[1].deliveryId]}));
  assert.throws(()=>project(links,null));
});
