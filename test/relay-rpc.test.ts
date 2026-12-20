import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as wait} from 'node:timers/promises';
import {newRegistry} from '../src/registry.ts';
import {newWorkspace} from '../src/rpc.ts';
import type {Data} from '../src/contracts.ts';

// Two independent v2 clients share one device. Each call crosses the public dispatcher.
// No direct database manipulation or bypass of the fixture broker.
function workspace() {
  const home=mkdtempSync(join(tmpdir(),'rig-rpc-'));
  const open=()=>newRegistry(join(home,'private.sqlite'));
  let registry=open(),dispatch=newWorkspace(registry,home);
  async function client(projectId?:string){
    const owner=await dispatch({version:2,operation:'project.list',requestId:randomUUID(),input:{}});
    function call(operation:string,input:Data={},requestId:string=randomUUID()){
      return dispatch({version:2,projectId,requestId,operation,input:{contextId:owner.contextId,...input}});
    }
    async function session(item:Data){
      const {taskId,workItemId}=item;
      const {sessionId}=await call('session.open',{workItemId,taskId});
      return {taskId,workItemId,sessionId};
    }
    return {call,session,owner};
  }
  return {
    client,
    restart(){registry.close();registry=open();dispatch=newWorkspace(registry,home)},
    close(){registry.close();rmSync(home,{recursive:true,force:true})}
  };
}
type Client=Awaited<ReturnType<ReturnType<typeof workspace>['client']>>;
async function inspect(client:Client,scope:Data){
  const r=await client.call('suggestion.get',scope);
  assert.equal(r.state,'pending');
  assert.match(r.after,/6 seconds/);
  return {...scope,expectedRevision:r.revision,expectedThreadRevision:r.threadRevision,expectedSuggestionRevision:r.suggestionRevision,
    proposalDigest:r.proposalDigest,inspectionToken:r.inspectionToken,decision:'accept'};
}
function previewBinding(preview:Data){
  return {previewId:preview.previewId,previewDigest:preview.previewDigest,expectedRevision:'0'};
}
const stale={code:'STALE_REVISION'},hidden={code:'NOT_AVAILABLE'};
const quote='Retry server errors twice with exponential backoff.';
const nextStep='Check delivery ID retention after rollback.';

for(const route of ['legacy','current','direct','mixed']){
  test('Relay v2 RPC · '+route+' · interrupt, restart, reject stale edit, accept once and reconcile',async t=>{
    const ws=workspace();
    t.after(()=>ws.close());
    const admin=await ws.client();
    const {projectId,items}=await admin.call('lab.seed',{route});
    const [task,incident]=items;
    let mac=await ws.client(projectId),term=await ws.client(projectId);
    assert.notEqual(mac.owner.contextId,term.owner.contextId);
    const ask=await mac.call('assistant.route',{text:'Open DEV-284'});
    assert.equal(ask.status,'open');
    const target={turnId:ask.turnId,workItemId:task.workItemId,taskId:task.taskId};
    await assert.rejects(term.call('assistant.select',target),stale);
    await assert.rejects(mac.call('assistant.select',{...target,taskId:incident.taskId}),hidden);
    const m=await mac.session(await mac.call('assistant.select',target));
    const other=await term.session(task);
    assert.notEqual(m.sessionId,other.sessionId);
    const feature=await mac.call('lab.read',{...m,case:'feature'});
    assert.equal(feature.route,route);
    assert.deepEqual(feature.evidence,['DEV-284','relay-a7']);
    const draftId=randomUUID();
    let revision='0';
    for(const [mode,delay,total,passed] of [
      ['exponential',2,6,3],['exponential',4,12,2],['fixed',4,8,3],['exponential',2,6,3]
    ] as const){
      const draft=await mac.call('flow.saveDraft',{...m,draftId,kind:'retry',expectedRevision:revision,
        expectedTaskRevision:'1',payload:{mode,delay}});
      revision=draft.revision;
      const result=await mac.call('flow.simulate',{...m,draftId,draftRevision:revision});
      assert.equal(result.total,total);
      assert.equal(result.passed,passed);
      assert.deepEqual(result.stop,[400]);
      assert.deepEqual(result.cap,[503,502,503]);
      assert.deepEqual(result.recovered,[503,503,200]);
      assert.equal(new Set(result.attempts.map((v:Data)=>v.eventId)).size,1);
    }
    const request={...m,draftId,draftRevision:revision,purpose:'design',expectedTaskRevision:'1'};
    const preview=await mac.call('assistant.preview',request);
    const creation={...m,...previewBinding(preview)};
    await assert.rejects(mac.call('document.create',{...creation,previewDigest:'changed'}),stale);
    const outcomes=await Promise.allSettled([mac.call('document.create',creation),mac.call('document.create',creation)]);
    assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
    const docs=(await mac.call('document.list',m)).documents;
    assert.equal(docs.length,1);
    const documentId=docs[0].documentId;
    const first=await mac.call('document.get',{...m,documentId});
    const block=first.blocks.find((b:Data)=>b.text===quote);
    assert.ok(block);
    const {threadId}=await mac.call('thread.create',{...m,documentId,expectedRevision:'1',expectedThreadRevision:'0',
      anchor:{blockId:block.id,quote,from:0,to:quote.length},message:'How much time is spent waiting?'});
    const discussion={documentId,threadId,expectedRevision:'1',expectedThreadRevision:'1'};
    const a=await mac.call('suggestion.prepare',{...m,...discussion});
    const aIds={...m,documentId,threadId,suggestionId:a.suggestionId};
    const old=await inspect(mac,aIds);
    const checkpoint=await mac.call('work.saveDraft',{...m,expectedRevision:'0',baseRevision:'0',patch:{nextStep}});
    const page=await mac.session(incident);
    const alert=await mac.call('lab.read',{...page,case:'incident'});
    const i=alert.incident;
    assert.equal(i.p95Ms/i.baselineMs,7.5);
    assert.deepEqual([i.releaseTime,i.pageTime,i.sampleTime,i.responder],['10:31','10:36','10:42','Kai Liu']);
    assert.deepEqual([i.cause,i.impact,i.acknowledgement],['unknown','unknown','unknown']);
    const update=await mac.call('assistant.preview',{...page,expectedTaskRevision:'1',purpose:'incident'});
    const unsent=await mac.call('flow.saveDraft',{...page,...previewBinding(update),kind:'incident',
      expectedTaskRevision:'1',draftId:randomUUID(),payload:{text:update.text}});

    ws.restart();
    await assert.rejects(mac.call('work.get',m),{code:'INVALID_CONTEXT'});
    mac=await ws.client(projectId);
    term=await ws.client(projectId);
    for(const [client,session] of [[mac,m],[term,other],[mac,page]] as const){
      assert.equal((await client.call('session.open',session)).sessionId,session.sessionId);
    }
    const reopened=(await mac.call('work.get',m)).drafts;
    assert.equal(reopened[0].draftId,checkpoint.draftId);
    assert.equal(reopened[0].body.nextStep,nextStep);
    const stored=await mac.call('flow.get',{...page,draftId:unsent.draftId});
    assert.deepEqual(stored.payload,{text:update.text});
    await assert.rejects(mac.call('suggestion.decide',old),stale);
    await mac.call('lab.read',{...m,case:'feature'});
    const staleAction=await inspect(mac,aIds);
    const dirty=await term.call('document.saveDraft',{...other,documentId,title:first.title,
      blocks:first.blocks,baseRevision:'1',expectedRevision:'0'});
    await assert.rejects(mac.call('suggestion.decide',staleAction),{code:'DRAFT_PENDING'});
    await term.call('document.discardDraft',{...other,documentId,draftId:dirty.draftId,expectedRevision:'1'});
    await term.call('thread.reply',{...other,...discussion,message:'Include both waits.'});
    await assert.rejects(mac.call('suggestion.decide',staleAction),stale);
    assert.equal((await mac.call('document.get',{...m,documentId})).digest,first.digest);
    const b=await mac.call('suggestion.prepare',{...m,...discussion,expectedThreadRevision:'2'});
    const ids={documentId,threadId,suggestionId:b.suggestionId};
    const macInput=await inspect(mac,{...m,...ids}),termInput=await inspect(term,{...other,...ids});
    const keys=[randomUUID(),randomUUID()] as const;
    const race=await Promise.allSettled([mac.call('suggestion.decide',macInput,keys[0]),term.call('suggestion.decide',termInput,keys[1])]);
    assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
    // Lose both replies. Resolve by the original operation IDs after reopening the store.
    ws.restart();
    mac=await ws.client(projectId);
    term=await ws.client(projectId);
    const statuses=await Promise.all(keys.map(originalRequestId=>mac.call('request.status',{originalRequestId})));
    const winner=statuses.findIndex(s=>s.status==='committed');
    assert.ok(winner===0||winner===1);
    assert.equal(statuses[1-winner]!.status,'unresolved');
    assert.equal(statuses[winner]!.receipt.revision,'2');
    assert.equal(statuses[winner]!.receipt.threadRevision,'3');
    await assert.rejects(mac.call('suggestion.decide',{...macInput,decision:'reject'},keys[winner]),{code:'REQUEST_CONFLICT'});
    const left=await mac.call('document.get',{...m,documentId});
    const right=await term.call('document.get',{...other,documentId});
    assert.equal(left.revision,'2');
    assert.equal(left.digest,right.digest);
    const thread=await term.call('thread.get',{...other,documentId,threadId});
    assert.equal(thread.status,'open');
    assert.equal(thread.threadRevision,'3');
    assert.match(thread.anchor.quote,/6 seconds/);
    assert.equal((await mac.call('document.history',{...m,documentId})).history.length,2);
    const events=await mac.call('events.read',{limit:100});
    assert.equal(events.events.filter((e:Data)=>e.kind==='suggestion.decide').length,1);
    assert.doesNotMatch(JSON.stringify(events),/rollback|6 seconds|delivery-api/i);
  });
}

test('Relay scopes, expired previews, request fences, stale source and withdrawal survive restart',async t=>{
  const ws=workspace();
  t.after(()=>ws.close());
  const admin=await ws.client();
  const {projectId,items}=await admin.call('lab.seed',{route:'mixed'});
  const other=await admin.call('lab.seed',{route:'direct'});
  const ambiguous=await admin.call('assistant.route',{text:'Open DEV-284'});
  assert.equal(ambiguous.status,'choose');
  assert.equal(ambiguous.choices.length,2);
  let client=await ws.client(projectId);
  const m=await client.session(items[0]);
  const outsider=await ws.client(other.projectId);
  await assert.rejects(outsider.call('work.get',m),hidden);
  assert.equal((await client.call('assistant.route',{text:'Deploy DEV-284'})).status,'blocked');
  const scope={...m,purpose:'design',expectedTaskRevision:'1'};
  const report=await client.call('lab.read',{...m,case:'feature'});
  const evidenceId=report.observations.find((o:Data)=>o.id==='DEV-284').evidenceId;
  const expiring=await client.call('assistant.preview',scope);
  const now=performance.now();
  const clock=t.mock.method(performance,'now',()=>now+61_000);
  try{await assert.rejects(client.call('document.create',{...m,...previewBinding(expiring)}),stale)}
  finally{clock.mock.restore()}
  const preview=await client.call('assistant.preview',scope);
  const changed=await client.call('lab.read',{...m,case:'changed'});
  assert.equal(changed.feature.budgetSeconds,5);
  assert.equal((await client.call('evidence.read',{evidenceId})).current,false);
  await assert.rejects(client.call('document.create',{...m,...previewBinding(preview)}),stale);

  const mutation={...m,expectedRevision:'0',baseRevision:'0',patch:{nextStep}};
  const originalRequestId=randomUUID();
  const fence={originalRequestId,originalOperation:'work.saveDraft',generation:client.owner.generation,deviceId:client.owner.deviceId};
  await assert.rejects(client.call('request.fenceLocal',{...fence,deviceId:randomUUID()}),stale);
  assert.equal((await client.call('request.fenceLocal',fence)).status,'cancelled');
  await assert.rejects(client.call('work.saveDraft',mutation,originalRequestId),{code:'REQUEST_CONFLICT'});
  const savedId=randomUUID();
  const saved=await client.call('work.saveDraft',mutation,savedId);
  const committed=await client.call('request.fenceLocal',{...fence,originalRequestId:savedId});
  assert.equal(committed.status,'committed');
  assert.equal(committed.receipt.draftId,saved.draftId);
  assert.equal((await client.call('work.saveDraft',mutation,savedId)).recovered,true);
  assert.equal((await client.call('work.get',m)).drafts.length,1);

  const current=await client.call('assistant.preview',scope);
  const doc=await client.call('document.create',{...m,...previewBinding(current)});
  const local=await client.call('document.create',{...m,expectedRevision:'0',title:'Private notes'});
  const draft=await client.call('document.saveDraft',{...m,documentId:local.documentId,baseRevision:'1',expectedRevision:'0',
    title:'Private draft',blocks:[],evidenceIds:[changed.observations.find((o:Data)=>o.id==='DEV-284').evidenceId]});
  const pending=client.call('lab.read',{...m,case:'feature'});
  const revoke=client.call('lab.access',{enabled:false,expectedRevision:'1'});
  const [read,withdraw]=await Promise.allSettled([pending,revoke]);
  assert.equal(withdraw.status,'fulfilled');
  assert.equal(read.status,'rejected');
  ws.restart();
  client=await ws.client(projectId);
  await assert.rejects(client.call('lab.read',{...m,case:'feature'}),{code:'ACCESS_DENIED'});
  await assert.rejects(client.call('document.get',{...m,documentId:doc.documentId}),hidden);
  await assert.rejects(client.call('document.getDraft',{...m,documentId:local.documentId,draftId:draft.draftId}),hidden);
  assert.deepEqual((await client.call('document.get',{...m,documentId:local.documentId})).drafts,[]);
  assert.equal((await client.call('work.get',m)).drafts[0].body.nextStep,nextStep);
  await client.call('lab.access',{enabled:true,expectedRevision:'2'});
  await client.call('lab.read',{...m,case:'feature'});
  await assert.rejects(client.call('document.get',{...m,documentId:doc.documentId}),hidden);
});

test('Bounded read plans are session-bound, cancellable, and never change the selected task',async t=>{
  const ws=workspace();
  t.after(()=>ws.close());
  const {projectId,items}=await (await ws.client()).call('lab.seed',{route:'mixed'});
  const mac=await ws.client(projectId),term=await ws.client(projectId);
  const s=await mac.session(items[1]);
  const plan=(branches?:Data[])=>mac.call('assistant.plan',{...s,branches});
  await assert.rejects(plan([{source:'pager',after:[0]}]),{status:400});
  await assert.rejects(plan([{source:'deploy',after:[]}]),{status:400});
  await assert.rejects(plan(Array.from({length:7},()=>({source:'pager',after:[]}))),{status:400});
  const start=async()=>{
    const {planId,planDigest}=await plan();
    const input={...s,planId,planDigest};
    await assert.rejects(term.call('investigation.start',input),hidden);
    await assert.rejects(mac.call('investigation.start',{...input,planDigest:'edited'}),stale);
    const result=await mac.call('investigation.start',input);
    assert.ok(result.calls<=4);
    return {...s,investigationId:result.investigationId};
  };
  const job=await start();
  const cancelled=await mac.call('investigation.cancel',job);
  assert.equal(cancelled.status,'cancelled');
  const next=await start();
  let result=await mac.call('investigation.get',next);
  for(let i=0;i<200&&result.status==='running';i++){
    await wait(20);result=await mac.call('investigation.get',next);
  }
  assert.equal(result.status,'complete');
  assert.equal(result.calls,6);
  assert.deepEqual(result.gaps,[]);
  assert.ok(result.steps.every((b:Data)=>b.observations.length>0));
  const late=await mac.call('investigation.get',job);
  assert.ok(late.steps.every((b:Data)=>b.state==='cancelled'&&!b.observations));
  assert.equal((await mac.call('work.get',s)).taskId,s.taskId);
  await mac.call('lab.access',{enabled:false,expectedRevision:'1'});
  await assert.rejects(mac.call('investigation.get',next),{code:'ACCESS_DENIED'});
});


test('Rejected edits, superseded suggestions and stale evidence preserve the cited document and thread',async t=>{
  const ws=workspace();
  t.after(()=>ws.close());
  const {projectId,items}=await (await ws.client()).call('lab.seed',{route:'mixed'});
  const mac=await ws.client(projectId),term=await ws.client(projectId);
  const m=await mac.session(items[0]),other=await term.session(items[0]);
  await mac.call('lab.read',{...m,case:'feature'});
  const preview=await mac.call('assistant.preview',{...m,purpose:'design',expectedTaskRevision:'1'});
  const {documentId}=await mac.call('document.create',{...m,...previewBinding(preview)});
  const before=await mac.call('document.get',{...m,documentId});
  const block=before.blocks.find((b:Data)=>b.text===quote);
  const {threadId}=await mac.call('thread.create',{...m,documentId,expectedRevision:'1',expectedThreadRevision:'0',
    anchor:{blockId:block.id,quote,from:0,to:quote.length},message:'Check waits'});
  const prepare=async()=>{
    const {suggestionId}=await mac.call('suggestion.prepare',{...m,documentId,threadId,expectedRevision:'1',expectedThreadRevision:'1'});
    return inspect(mac,{...m,documentId,threadId,suggestionId});
  };
  const rejected=await prepare();
  assert.equal((await mac.call('suggestion.decide',{...rejected,decision:'reject'})).state,'rejected');
  const superseded=await prepare();
  const waiting=await prepare();
  await assert.rejects(mac.call('suggestion.decide',superseded),stale);
  await term.call('lab.read',{...other,case:'changed'});
  await assert.rejects(mac.call('suggestion.decide',waiting),{code:'STALE_EVIDENCE'});
  const after=await term.call('document.get',{...other,documentId});
  assert.equal(after.digest,before.digest);
  assert.equal(after.revision,'1');
  const thread=await term.call('thread.get',{...other,documentId,threadId});
  assert.equal(thread.status,'open');
  assert.equal(thread.threadRevision,'1');
});
