import assert from 'node:assert/strict';
import {randomUUID as uuid} from 'node:crypto';
import type {Data} from '../../src/contracts.ts';
import {organization,title,pageTitle,type Check} from './organization.ts';
import {reconcileReview} from './review.ts';
import {workspace} from './workspace.ts';
import {base,head,repository,repositories,type Build} from './build.ts';

type Step=(name:string)=>void;
export async function drill(dir:string,restart:()=>Promise<void>,pass:Check,phase:Step,inspect?:(viewer:{origin:string;token:string})=>Promise<void>){
  phase('Git fixture setup');
  const git=repositories(dir,pass);
  const local=workspace(pass);
  const engine=git.roots[3];
  try{
    phase('private daemon and four-repository impact');
    await local.connect(engine);
    await local.listen();
    const old=await local.map(git.roots,git.oid);
    phase('fixed baseline build');
    const baseline=git.build(2);
    assert.equal(baseline.oid,git.baseOid);
    assert.ok(baseline.checks.budget&&!baseline.checks.contract);
    const controlRun=git.build(2);
    assert.equal(controlRun.artifact,baseline.artifact);
    assert.notEqual(controlRun.run,baseline.run);
    phase('organization enrollment and role checks');
    const org=organization(pass,!!inspect);
    try{
      const taskTitle=await org.setup();
      assert.equal(taskTitle,title);
      phase('assignment polling and report');
      const ticket={id:'wm-assignment-31',type:'task.assigned',title:taskTitle,reference:'WM-31',inputs:[
        {kind:'ticket',text:'Increase initial retry delay to 3 seconds. Keep the existing 10 second ceiling.'},
        {kind:'contract',text:'Use exponential backoff. The second delay is twice the first.'},
        {kind:'test',text:'The legacy fixed strategy must still wait four seconds across two retries.'}]};
      await local.receive([ticket],1);
      const scope=await local.task('WM-31');
      const design=await local.design(scope,baseline.text);
      const build=async(delay:3|4)=>{
        const b=git.build(delay);
        const refreshed=await local.scan(3,engine,b.oid);
        assert.equal(refreshed.stats.parsed,1);
        assert.equal(refreshed.stats.reused,3);
        return b;
      };
      phase('first CI failure and stale graph rejection');
      const bad=await build(4);
      assert.equal(git.verify(bad),false);
      assert.equal(bad.checks.budget,false);
      await assert.rejects(local.call('graph.detail',old));
      const draft=await design.prepare(bad,'0');
      assert.equal(draft.bundle.baseDigest,baseline.snapshot);
      const red=await design.ci('ci-attempt-1',bad,baseline);
      const failed=await design.update(draft,{ciFileId:red});
      assert.equal(failed.ci.status,'reported_fail');
      pass('First build rejected','The proposed four-second delay produced twelve seconds of waiting. CI failed both the requirement and the ten-second budget. An obsolete graph generation was rejected.');
      phase('repair and CI binding');
      const fixed=await build(3);
      assert.equal(git.verify(fixed),true);
      assert.throws(()=>git.verify(bad));
      const corrected=await design.prepare(fixed,'1');
      assert.equal((await design.get(failed)).status,'stale');
      const mismatch=await design.update(corrected,{ciFileId:red});
      assert.equal(mismatch.ci.status,'mismatch');
      const green=await design.ci('ci-attempt-2',fixed,baseline);
      let current=await design.update(mismatch,{ciFileId:green});
      assert.equal(current.ci.status,'reported_pass');
      assert.equal(current.bundle.baseDigest,baseline.snapshot);
      pass('Repaired build verified','Three plus six seconds passed five fixed checks. Rig marked the earlier bundle stale and refused to credit CI for another digest. Three unchanged map files were reused.');
      phase('lost review response and independent readback');
      const pr=await reconcileReview(dir,baseline,fixed,current.bundle,()=>git.verify(fixed));
      assert.equal(pr.headOid,fixed.oid);
      assert.equal(pr.baseOid,baseline.oid);
      pass('Lost response reconciled','The dummy review server rejected a different Git head. It dropped the connection immediately after saving the correct request. A separate lookup and a read-only SQLite audit found exactly one request without a second submission.');
      phase('artifact correlation and canary');
      const end=Date.now(),start=end-60_000;
      const service='retry-engine',environment='waymark-simulation';
      const identity={schemaVersion:1,service,environment};
      const location=(b:Build)=>({artifact:b.artifact,deployment:uuid()});
      const candidate=location(fixed),prior={...location(baseline),start:start-60_000,end:start},control=location(controlRun);
      const makeMetric=(cohort:string,b:Build,where:Data)=>design.evidence('signal-'+cohort+'-'+b.oid.slice(0,10),'metrics',
        {...identity,start,end,...where,cohort,measurements:[{name:'retry_wait_ms',value:b.waitMs,samples:b.samples}]});
      const baseMetric=await makeMetric('baseline',baseline,prior);
      const controlMetric=await makeMetric('control',controlRun,control);
      const candidateMetric=await makeMetric('candidate',fixed,candidate);
      const unrelated=await makeMetric('candidate',bad,{...candidate,artifact:bad.artifact});
      const release=(limit:number)=>design.evidence('canary-'+limit,'release',{...identity,repository,head,
        headDigest:fixed.snapshot,commit:pr.headOid,build:pr.run,...candidate,start,end,baseline:prior,control,
        objectives:[{name:'retry_wait_ms',direction:'atMost',limit,maxRegression:3000}]});
      const policy=await release(9000);
      async function assess(id:string,metricFileIds:string[],expected:string){
        current=await design.update(current,{releaseFileId:id,metricFileIds,ciFileId:green});
        assert.equal(current.release.status,expected);
        assert.equal(current.ci.status,'reported_pass');
      }
      const good=[baseMetric,controlMetric,candidateMetric];
      await assess(policy,[baseMetric,candidateMetric],'unknown');
      await assess(policy,[baseMetric,controlMetric,unrelated],'mismatch');
      await assess(policy,good,'reported_healthy');
      const limit=8000;
      await assess(await release(limit),good,'reported_degraded');
      const reviewed=await local.call('delivery.review',{...scope,expectedTaskRevision:'1',deliveryId:current.deliveryId,
        expectedRevision:current.revision,reviewDigest:current.reviewDigest});
      assert.deepEqual(reviewed.proof.effects,[]);
      pass('Canary held despite green CI','Missing control returned unknown. A different artifact returned mismatch. Nine seconds met the test threshold exactly but exceeded the separate eight-second canary objective. The review issued no external effect.');
      phase('service incident enrollment, paging and deduplication');
      const event=await org.alarm(fixed.artifactId,fixed.waitMs,limit,fixed.observedAt);
      const {verifySources}=await import('./sources.ts');
      await verifySources(org.authority,event,fixed,taskTitle,pass);
      const page={id:event.eventId,type:'incident.triggered',title:pageTitle,reference:'WM-92',inputs:[
        {kind:'pager',text:'Waymark canary exceeded the retry wait objective. Impact unconfirmed.'},
        {kind:'metrics',text:'Baseline p95 6000 ms. Candidate p95 '+event.reading.value+' ms. Limit 8000 ms.'},
        {kind:'release',text:'Canary artifact '+fixed.artifact+' in the simulated cohort.'}]};
      await local.receive([ticket,page,page],1);
      const incident=await local.task('WM-92');
      assert.notEqual(incident.sessionId,scope.sessionId);
      assert.match((await local.call('journey.get',incident)).stages[1].analysis.text,/9000/);
      const shared=await local.call('file.open',{...incident,fileId:design.fileId});
      assert.equal(shared.text,baseline.text);
      assert.equal(shared.hasDraft,false);
      const privateTicket=(await local.call('file.list',scope)).files.find((file:Data)=>file.kind==='ticket');
      await assert.rejects(local.call('file.open',{...incident,fileId:privateTicket.fileId}),{code:'NOT_AVAILABLE'});
      phase('local restart and source isolation');
      await restart();
      await local.connect();
      const recheck={specversion:'1.0',id:'wm-followup',type:'slo.review.requested',source:'urn:waymark:ops',
        data:{reference:'WM-93',title:'Review recovery criteria',inputs:[{kind:'logs',text:'Wait for independent recovery evidence.'}]}};
      await local.receive([ticket,page,recheck],1);
      assert.deepEqual(await local.task('WM-31'),scope);
      assert.deepEqual(await local.task('WM-92'),incident);
      await local.task('WM-93');
      assert.equal((await local.call('file.open',{...scope,fileId:design.fileId})).text,fixed.text);
      assert.equal((await design.get(reviewed)).release.status,'reported_degraded');
      await design.checkDoc(false);
      pass('Work survived an interruption','WM-92 had an initial diagnosis before review and could not read the feature draft. After daemon restart, replay created no extra task. The exact draft and release warning survived. The earlier report correctly showed stale evidence. A new type of event created WM-93.');
      phase('ownership transfer, permission changes and retention');
      await org.handoff(event,fixed.waitMs/1000);
      if(inspect)await inspect(org.viewer());
      return [baseline,controlRun,bad,fixed].map(({oid,artifact,artifactId,run,checks,waitMs,samples},i)=>({cohort:['baseline','control','initial','repair'][i],oid,artifact,artifactId,run,checks,waitMs,samples}));
    }finally{org.close()}
  }finally{local.close()}
}
