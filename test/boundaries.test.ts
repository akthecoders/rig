import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {newRegistry} from '../src/registry.ts';
import {newWorkspace} from '../src/rpc.ts';
import {investigations} from '../src/investigations.ts';
import type {Data} from '../src/contracts.ts';

async function example(t:TestContext){
  const home=mkdtempSync('/tmp/rig-proof-'),registry=newRegistry(':memory:'),dispatch=newWorkspace(registry,home);
  t.after(()=>{dispatch.close();registry.close();rmSync(home,{recursive:true,force:true})});
  const envelope=(operation:string,input:Data,projectId?:string,requestId:string=randomUUID())=>dispatch({version:2,requestId,operation,projectId,input});
  const {contextId,generation,deviceId}=await envelope('project.list',{});
  const {projectId,items}=await envelope('lab.seed',{contextId});
  const call=(operation:string,input:Data={},key?:string)=>envelope(operation,{...input,contextId},projectId,key);
  async function open(i:number){
    const {taskId,workItemId}=items[i];
    const {sessionId}=await call('session.open',{taskId,workItemId});
    return {taskId,workItemId,sessionId,contextId};
  }
  return {call,open,generation,deviceId,projectId,db:registry.db};
}

test('activation, dependency failure, late responses and total call budget share one bounded scheduler',async t=>{
  const {open,projectId,db}=await example(t);
  const scope=await open(1);
  const seen:string[]=[];
  const service=investigations(db,source=>{seen.push(source);if(source==='monitoring')throw Error('fixture source offline')});
  t.after(()=>service.close());
  const run=(op:string,fields:Data)=>service.handle(projectId,op,{...scope,...fields}) as Data;
  const branches=[{source:'monitoring',after:[]},{source:'pager',after:[]},{source:'ci',after:[0]},{source:'release',after:[1]}];
  const {planId,planDigest}=run('assistant.plan',{branches});
  assert.equal(seen.length,0);
  const {investigationId}=run('investigation.start',{planId,planDigest});
  let result;
  for(let i=0;i<100;i++){
    result=run('investigation.get',{investigationId});
    if(result.status!=='running')break;
    await wait(25);
  }
  assert.equal(result!.status,'partial');
  assert.deepEqual(result!.steps.map((s:Data)=>s.state),['failed','complete','blocked','complete']);
  assert.deepEqual(result!.gaps,['monitoring','ci']);
  assert.equal(result!.calls,3);assert.equal(seen.length,3);
  const late=run('assistant.plan',{branches});
  const next=run('investigation.start',{planId:late.planId,planDigest:late.planDigest});
  const now=performance.now();
  const clock=t.mock.method(performance,'now',()=>now+20500);
  try{
    const status=run('investigation.get',{investigationId:next.investigationId});
    assert.equal(status.status,'cancelled');
    assert.ok(status.steps.every((s:Data)=>s.state==='cancelled'&&!s.observations));
  }finally{clock.mock.restore()}
});

test('proposal races with a saved body, a removed passage, reattachment, pending review and project deletion',async t=>{
  const {open,call,db}=await example(t);
  const scope=await open(0),other=await open(0);
  const {documentId}=await call('document.create',{...scope,expectedRevision:'0',title:'Manual proposal'});
  const doc=(op:string,a:Data={},ctx:Data=scope)=>call(op,{...ctx,documentId,...a});
  const commit=async(rev:string,blocks:Data[])=>{
    const d=await doc('document.saveDraft',{expectedRevision:'0',baseRevision:rev,title:'Manual proposal',blocks},other);
    return doc('document.save',{draftId:d.draftId,draftRevision:d.revision,expectedRevision:rev},other);
  };
  const para={type:'paragraph',text:'Same 🟢'};
  await commit('1',[para,para]);
  const {blocks}=await doc('document.get');
  const anchor=(i:number)=>({blockId:blocks[i].id,from:5,to:6,quote:'🟢'});
  const {threadId}=await doc('thread.create',{anchor:anchor(0),message:'Clarify',expectedRevision:'2',expectedThreadRevision:'0'});
  const info=await doc('suggestion.prepare',{threadId,expectedRevision:'2',expectedThreadRevision:'1',replacement:'green'});
  const peek=await doc('suggestion.get',{threadId,suggestionId:info.suggestionId});
  await commit('2',[blocks[1]]);
  await assert.rejects(doc('suggestion.decide',{threadId,suggestionId:info.suggestionId,expectedRevision:'2',expectedThreadRevision:'1',
    expectedSuggestionRevision:'1',decision:'accept',inspectionToken:peek.inspectionToken,proposalDigest:peek.proposalDigest}),{status:409});
  const detached=await doc('thread.get',{threadId});
  assert.equal(detached.attachment,'detached');
  const change={threadId,anchor:anchor(1),expectedRevision:'3',expectedThreadRevision:detached.threadRevision};
  await assert.rejects(doc('thread.reattach',change),{status:400});
  const fresh=await doc('thread.reattach',{...change,confirmed:true});
  assert.equal(fresh.attachment,'attached');
  await doc('suggestion.prepare',{threadId,expectedRevision:'3',expectedThreadRevision:fresh.threadRevision,replacement:'green'});
  await call('project.archive',{expectedRevision:'1',authority:'local'});
  await assert.rejects(doc('thread.get',{threadId}),{status:404});
  const {previewId,previewDigest}=await call('project.deletePreview');
  await call('project.delete',{previewId,previewDigest});
  for(const table of ['document_threads','document_revisions','document_suggestions','document_messages']){
    assert.equal(db.prepare('SELECT count(*) n FROM '+table).get()?.n,0);
  }
});

test('an explicit fence and delayed edit serialize in either order and cannot both win',async t=>{
  const {open,generation,deviceId,call}=await example(t);
  const scope=await open(0);
  for(const cancelFirst of [false,true]){
    const key=randomUUID();
    const fence=()=>call('request.fenceLocal',{originalRequestId:key,originalOperation:'work.saveDraft',generation,deviceId});
    const save=()=>call('work.saveDraft',{...scope,expectedRevision:'0',baseRevision:'0',patch:{nextStep:'preserve'}},key);
    const [a,b]=await Promise.allSettled(cancelFirst?[fence(),wait(10).then(save)]:[save(),wait(10).then(fence)]);
    assert.equal(a.status,'fulfilled');assert.equal(b.status,cancelFirst?'rejected':'fulfilled');
    const proof=await call('request.status',{originalRequestId:key});
    assert.equal(proof.status,cancelFirst?'cancelled':'committed');
    assert.equal((await fence()).status,proof.status);
  }
  assert.equal((await call('work.get',scope)).drafts.length,1);
});
