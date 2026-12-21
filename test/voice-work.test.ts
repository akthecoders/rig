import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {newRegistry} from '../src/registry.ts';
import {newWorkspace} from '../src/rpc.ts';
import type {Data} from '../src/contracts.ts';

async function fixture(t:TestContext){
  const store=newRegistry(':memory:'),dir=mkdtempSync('/tmp/rig-voice-work-');
  const revision=randomUUID(),stream=randomUUID();
  const calls:string[]=[];
  const dispatch=newWorkspace(store,dir,undefined,undefined,{available:r=>r===revision,generate:async(_,role)=>{
    calls.push(role);
    return role==='code'?'const latency = 320;':'approve';
  }});
  t.after(()=>{dispatch.close();store.close();rmSync(dir,{recursive:true,force:true})});
  const {contextId}=await dispatch({operation:'project.list',input:{},requestId:randomUUID(),version:2});
  const view:Data={stream,revision,panel:'overview',workspace:true};
  let projectId:string|undefined;
  const rpc=(operation:string,input:Data={},rid=randomUUID())=>dispatch({version:2,requestId:rid,operation,projectId,input:{contextId,...input}});
  const say=(text:string)=>rpc('assistant.drive',{...view,text});
  const confirm=async(r:Data)=>{
    while(r.review==='Next part')r=await say('Next part.');
    assert.match(r.review??'',/^Confirm /,r.summary);
    const decision=await say(r.review);
    assert.ok(decision.permit,decision.summary);
    const rid=randomUUID();
    const applied=await rpc('assistant.voiceConfirm',{...view,permit:decision.permit},rid);
    const checked=await rpc('request.status',{originalRequestId:rid});
    assert.equal(checked.status,'committed');
    assert.equal(checked.operation,'assistant.voiceConfirm');
    await assert.rejects(rpc('assistant.voiceConfirm',{...view,permit:decision.permit}));
    return applied;
  };
  async function create(title='Create an incident named Worker backlog.'){
    const result=await confirm(await say('Create project named Cedar.'));
    projectId=result.selectProject;
    const task=(await confirm(await say(title))).selectTask;
    const {workItemId,taskId}=task;
    const {sessionId}=await rpc('session.open',{workItemId,taskId});
    view.focus={workItemId,taskId,sessionId};
  }
  return {calls,confirm,create,view,rpc,say};
}

test('voice research keeps the complete grounded passage and abstains on a mismatched measure',async t=>{
  const {rpc,say,create,calls}=await fixture(t);
  await create();
  const {previewId}=await rpc('context.preview',{kind:'folder',name:'Operations'});
  const {generation,source}=await rpc('context.apply',{previewId});
  const passage='Billing latency '+('measured during the exercise '.repeat(8))+'was 840 ms.';
  assert.ok(passage.length>210&&passage.length<=320);
  await rpc('context.refresh',{generation,version:source.version,sourceId:source.id,revision:'r1',
    files:[...['chart','notes','dashboard','observations'].map((kind,index)=>({
      path:'appendix'+index+'.md',text:'Billing latency '+kind
    })),{path:'latency.md',text:passage},{path:'volume.md',text:'Queue retries took 3 seconds.'}]});
  const answer=await say('Research what was the billing latency?');
  assert.ok(answer.summary.includes(passage),answer.summary);
  assert.ok(answer.detail.includes(passage),answer.detail);
  assert.match(answer.summary,/Passage 5/);
  assert.match(answer.detail,/Passage 5.*line 1/i);
  assert.ok(answer.detail.indexOf('Passage 5')<answer.detail.indexOf('Passage 1'));
  const missing=await say('Research how many queue retries?');
  assert.match(missing.summary,/cannot confirm/i);
  assert.doesNotMatch(missing.summary,/3 seconds/i);
  assert.deepEqual(calls,[]);
});

test('voice research follows a cited service across roles and measurements without a model or stale answer',async t=>{
  const {rpc,say,create,calls}=await fixture(t);
  await create();
  const {previewId}=await rpc('context.preview',{kind:'folder',name:'Reviews'});
  const {generation,source}=await rpc('context.apply',{previewId});
  const files=[{path:'desk.md',text:[
    'Nimbus on-call: Uma','Leif owns Nimbus.','Nimbus timeout: 8 seconds.',
    'Arc on-call: Ren','Kai owns Arc.','Arc timeout: 14 seconds.'
  ].join('\n')}];
  const initial=await rpc('context.refresh',{generation,sourceId:source.id,version:source.version,revision:'one',files});
  assert.match((await say('Research who is on call for Nimbus?')).summary,/Nimbus on-call: Uma/);
  assert.match((await say('Who owns it?')).summary,/Leif owns Nimbus/);
  assert.match((await say("What's its timeout?")).summary,/Nimbus timeout: 8 seconds/);
  assert.match((await say('Research follow-up who is on call for Arc?')).summary,/Arc on-call: Ren/);
  const response=await say('What was its timeout?');
  assert.match(response.summary,/Arc timeout: 14 seconds/);
  assert.doesNotMatch(response.summary,/Nimbus/);
  await rpc('context.refresh',{generation:initial.generation,sourceId:source.id,version:initial.source.version,
    revision:'two',files:[{path:files[0].path,text:files[0].text.replace('Kai owns Arc','Ru owns Arc')}]});
  await assert.rejects(say('Who owns it?'),(err:Data)=>err.status===409);
  assert.match((await say('Research who owns Arc?')).summary,/Ru owns Arc/);
  assert.match((await say('Research who owns Nebula?')).summary,/no matching|cannot confirm/i);
  assert.match((await say('Who owns it?')).summary,/Name the service/);
  assert.match((await say('Stop research.')).summary,/Stopped/);
  assert.match((await say('Research follow-up who owns it?')).summary,/Begin a local search/);
  assert.deepEqual(calls,[]);
});

test('voice impact traces HTTP callers and dependencies without guessing path or host',async t=>{
  const {rpc,say,create,calls}=await fixture(t);
  await create();
  const add=async(name:string,path:string,text:string)=>{
    const {previewId}=await rpc('context.preview',{kind:'folder',name});
    const {generation,source}=await rpc('context.apply',{previewId});
    return rpc('context.refresh',{sourceId:source.id,generation,version:source.version,revision:'one',files:[{path,text}]});
  };
  const service=[
    "import express from 'express';",'const app=express();','const router=express.Router();',
    "router.get('/stock', handler);","app.use('/v2', router);"
  ].join('\n');
  await add('inventory','items.ts',service);
  await add('orders','submit.py',"requests.get('http://inventory/v2/stock')");
  await add('audit','archive.rs','async fn scan(){ reqwest::get("http://orders/status").await; }');
  await add('sweeper','cache.js',"fetch('http://inventory/v2/stock', {headers: options});");
  const callers=await say('Which services call GET slash v2 slash stock?');
  assert.match(callers.summary,/GET \/v2\/stock on inventory/);
  assert.match(callers.summary,/direct dependents including orders/);
  assert.doesNotMatch(callers.detail,/sweeper/);
  assert.match(callers.detail,/audit · unknown at 2 hops/);
  assert.match(callers.summary,/only the service host/);
  const deps=await say('What does orders depend on?');
  assert.match(deps.summary,/direct dependencies including inventory/);
  assert.doesNotMatch(deps.detail,/audit/);
  assert.match((await say('Show dependencies of sweeper')).summary,/only the service host/);
  await add('archive','old.ts',service);
  assert.match((await say('Who calls GET /v2/stock?')).summary,/Several routes/);
  assert.match((await say('Who calls GET /v2/stock on inventory?')).summary,/including orders/);
  assert.match((await say('Who calls GET /v2/stock on archive?')).summary,/no supporting impact path/i);
  assert.match((await say('Who calls POST /v2/stock on inventory?')).summary,/could not identify/);
  assert.deepEqual(calls,[]);
});

test('opt-in voice mode switches private work and binds each decision to one current review',async t=>{
  const {calls,rpc,say,view,confirm,create}=await fixture(t);
  const {projectId}=await rpc('lab.seed',{route:'mixed'});
  assert.equal((await say('open project Relay')).selectProject,projectId);
  assert.ok((await say('Resume DEV 284.')).selectTask.taskId);
  assert.ok((await say('Open INC 42.')).selectTask.taskId);
  await create();
  assert.match((await say('What is on my screen?')).summary,/Worker backlog/);
  assert.equal((await say('Next tab')).tab,'documents');
  assert.equal((await say('Go to another project')).selectProject,projectId);
  assert.match((await say('List incidents')).summary,/Worker backlog/);
  const first=await say('Set the next step to Check the backlog');
  assert.ok(first.review);
  assert.equal((await say('yes')).permit,undefined);
  assert.equal((await say(first.review)).permit,undefined);
  const second=await say('Set the next step to Check the backlog');
  view.panel='documents';
  assert.equal((await say(second.review)).permit,undefined);
  assert.equal((await rpc('work.get',view.focus)).drafts.length,0);
  await confirm(await say('Set the next step to Inspect  the workers, please.'));
  await confirm(await say('Save the checkpoint'));
  assert.match((await rpc('work.get',view.focus)).checkpoint.nextStep,/Inspect the workers/);
  assert.match((await say('Deploy the fix')).summary,/unavailable/);
  const pending=await say('Set my blocker to stale CI');
  const token=await say(pending.review);
  await rpc('assistant.endDrive',{stream:view.stream});
  await assert.rejects(rpc('assistant.voiceConfirm',{...view,permit:token.permit}));
  await assert.rejects(rpc('assistant.drive',{...view,revision:randomUUID(),text:'next tab'}));
  assert.deepEqual(calls,[]);
});

test('private voice drafts produce inspected diffs, editable documents and scoped comments',async t=>{
  const {calls,rpc,say,view,confirm,create}=await fixture(t);
  await create('Create feature named Retry policy.');
  await confirm(await say('Create file named retry.ts saying const latency = 100;'));
  await say('List files');
  await say('Read file one');
  assert.match((await say('Check file one')).summary,/No code or tests ran/);
  await say('Replace file one saying const latency = ;');
  assert.match((await say('Check the proposed file draft')).summary,/rejected/);
  assert.deepEqual(calls,[]);
  assert.match((await say('Fix syntax errors')).detail,/\+const latency = 320/);
  assert.match((await say('Check the proposed file draft')).summary,/Checked TypeScript/);
  assert.match((await say('Fix syntax errors')).summary,/No parser error/);
  await say('Discard proposed file draft');
  await say('Draft code for file one saying set latency to 320');
  assert.match((await say('Show the diff')).detail,/\+const latency = 320/);
  await confirm(await say('Save file draft'));
  assert.match((await say('Show the diff')).detail,/\+const latency = 320/);
  assert.deepEqual(calls,['code','code']);
  await confirm(await say('Create document titled Recovery'));
  await say('List documents');
  await say('Read document one');
  assert.match((await say('Append paragraph saying Keep retries bounded')).detail,/Keep retries bounded/);
  await confirm(await say('Save document draft'));
  const documentId=(await rpc('document.list',view.focus)).documents[0].documentId;
  assert.equal((await rpc('document.get',{...view.focus,documentId})).drafts.length,1);
  await confirm(await say('Add a comment saying Review the retry delay'));
  assert.match((await say('List comments')).summary,/1 thread/);
  assert.match((await say('Read thread one')).detail,/retry delay/);
  await confirm(await say('Reply to thread one saying Yes please'));
  assert.match((await say('Read thread')).detail,/Yes please/);
});

test('incident, monitoring, planning and testing use attached evidence and report their limits',async t=>{
  const {rpc,create,say,view,confirm}=await fixture(t);
  await create();
  await rpc('file.import',{...view.focus,name:'latency.json',kind:'metrics',text:'{"p95":2400,"unit":"ms"}'});
  await rpc('file.import',{...view.focus,name:'ci.log',kind:'ci',text:'Worker retry tests failed, 2 failed, 10 passed.'});
  await rpc('file.import',{...view.focus,name:'metric.json',kind:'metrics',text:JSON.stringify({
    schemaVersion:1,service:'delivery',environment:'practice',artifact:'worker-28',deployment:'roll-28',cohort:'candidate',
    start:Date.now()-600000,end:Date.now()-30000,measurements:[{name:'p95',value:2400,samples:50}]})});
  assert.match((await say('Show metrics snapshot two')).summary,/2400/);
  const monitoring=await say('Show monitoring status');
  assert.match(monitoring.summary+' '+monitoring.detail,/2400|latency/);
  const testing=await say('Show test evidence');
  assert.match(testing.summary,/2 failed, 10 passed/);
  await confirm(await say('Plan how to verify worker retries'));
  assert.match((await say('Show my plan')).summary,/worker retries/i);
  assert.match((await say('Run tests')).summary,/execution is unavailable/i);
  const prepared=await say('Preview goal reads');
  await confirm(prepared);
  await confirm(await say('Run goal investigation'));
  const investigate=await say('Investigate this incident');
  assert.match(investigate.detail??investigate.summary,/latency|ci\.log/i);
  await confirm(await say('Run prepared investigation'));
  assert.match((await say('Show investigation status')).summary,/investigation|evidence|local|completed|running/i);
  await say('Prepare local investigation');
  assert.match((await say('Show investigation status')).summary,/local read plan is ready/i);
  const mismatch=await say('Run incident investigation');
  assert.ok(!mismatch.review);
  assert.match(mismatch.summary,/no matching prepared/i);
  await rpc('file.import',{...view.focus,name:'later.md',kind:'decision',text:'Recheck the estimates.'});
  assert.match((await say('Show investigation status')).summary,/expired|changed/i);
});

test('spoken reviews spell out code, page over long changes and reject changed drafts and replay',async t=>{
  const {create,say,rpc,view,confirm}=await fixture(t);
  await create();
  await confirm(await say('Create file named guard.ts saying if (armed) return;'));
  await say('List files');
  await say('Replace file one saying if (!armed) return;');
  const review=await say('Save file draft');
  assert.match(review.summary,/bang/);
  const source=(await rpc('file.list',view.focus)).files[0];
  await rpc('file.saveDraft',{...view.focus,fileId:source.fileId,baseDigest:source.baseDigest,expectedRevision:'0',expectedTaskRevision:'1',text:'// changed in another window'});
  const allowed=await say(review.review);
  await assert.rejects(rpc('assistant.voiceConfirm',{...view,permit:allowed.permit}));
  const read=await rpc('file.open',{...view.focus,fileId:source.fileId});
  assert.equal(read.text,'// changed in another window');
  let result=await say('Create file named sample.ts saying '+('x = !x;\n'.repeat(25)));
  assert.equal(result.review,'Next part');
  for(let step=0;result.review==='Next part';step++){
    assert.ok(step<12&&result.summary.length<730);
    result=await say('Next part');
  }
  assert.ok(result.summary.length<730&&result.review.startsWith('Confirm '));
  await say('Dismiss review');
  assert.equal((await say(result.review)).permit,undefined);
  assert.equal((await rpc('file.list',view.focus)).files.length,1);
});

test('native focus requests are bound to a rendered task and cannot carry an earlier approval across a focus change',async t=>{
  const {say,create,view}=await fixture(t);
  await create();
  view.screen={version:1,surface:'task',focus:'workspace',focused:false,controls:['checkpoint']};
  assert.equal((await say('enter focus mode')).focusMode,true);
  const proposed=await say('set the next step to check budgets');
  assert.ok(proposed.review);
  view.screen.focused=true;
  assert.equal((await say(proposed.review)).permit,undefined);
  assert.equal((await say('exit focus mode')).focusMode,false);
  assert.match((await say('describe the screen')).summary,/Focus mode is on/);
  view.workspace=false;
  await assert.rejects(say('enter focus mode'));
});

test('spoken next-step hints use only this session and never invoke a model or create the suggested document',async t=>{
  const {rpc,say,create,view,calls}=await fixture(t);
  await create('Create a task named Plan the workshop');
  assert.match((await say('What do I usually do next?')).summary,/no current private/i);
  await rpc('preference.configure',{expectedRevision:'0',nextStepLearning:true});
  const open=(scope:Data)=>rpc('goal.open',{...scope,expectedTaskRevision:'1',outcome:'Check availability'});
  for(let i=0;i<3;i++){
    const {workItemId}=await rpc('work.create',{title:'Seminar '+i,kind:'local'});
    const {taskId}=await rpc('task.create',{workItemId,objective:'Compare rooms',target:'checkout',expectedRevision:'1'});
    const {sessionId}=await rpc('session.open',{taskId,workItemId});
    const scope={workItemId,taskId,sessionId};
    await open(scope);
    await rpc('document.create',{...scope,title:'Summary',expectedRevision:'0'});
  }
  await open(view.focus);
  const hint=await say('What do I usually do next?');
  assert.match(hint.summary,/create a document.*3 of 3/i);
  assert.ok(!hint.review);
  assert.equal((await rpc('document.list',view.focus)).documents.length,0);
  await rpc('preference.configure',{expectedRevision:'1',nextStepLearning:false});
  assert.match((await say('Read me my suggested next step')).summary,/no current private/i);
  assert.deepEqual(calls,[]);
});

test('spoken ordinals follow the offered goal through reordering and fail closed on a changed revision',async t=>{
  const {rpc,say,view,create}=await fixture(t);
  await create('Create a task named Workshop');
  const open=(outcome:string)=>rpc('goal.open',{...view.focus,expectedTaskRevision:'1',outcome});
  const first=await open('Plan the morning');
  assert.match((await say('Show goals')).detail,/Plan the morning/);
  await open('Plan the evening');
  assert.match((await say('Show goal one')).summary,/Plan the morning/);
  await rpc('goal.revise',{...view.focus,goalId:first.goalId,expectedRevision:first.revision,outcome:'Changed in another client'});
  const refresh=await say('Show goal one');
  assert.match(refresh.summary,/changed/);
  assert.ok(!refresh.review);
  assert.match((await say('Show goal one')).summary,/Plan the evening/);
});

test('voice delivery evidence excludes unrelated green logs and unrelated project metrics',async t=>{
  const {rpc,create,say,view}=await fixture(t);
  await create('Create a task named Review');
  const save=(name:string,kind:string,text:string)=>rpc('file.import',{...view.focus,name,kind,text});
  const {fileId}=await save('prices.js','source','export const cost=1;');
  const {baseDigest}=await rpc('file.open',{...view.focus,fileId});
  const edit={...view.focus,expectedTaskRevision:'1'};
  const change=(expectedRevision:string,text:string)=>rpc('file.saveDraft',{...edit,fileId,baseDigest,expectedRevision,text});
  await change('0','export const cost=2;');
  await save('success.log','ci','23415 tests passed');
  await save('other.json','metrics','{"p95":9831,"unit":"ms"}');
  await rpc('delivery.prepare',{...edit,repository:'fictional/pricing',base:'main',head:'price-adjust',fileIds:[fileId],
    plan:{summary:'Update the price.',risks:['Rounding'],checks:['Check cents']},
    critique:{findings:[],openQuestions:['Price ranges?']},pr:{title:'Price update',body:'Check units',rollback:'Revert the amount'}});
  await change('1','export const cost=3;');
  for(const command of ['Show test evidence','Show monitoring status']){
    const result=await say(command);
    assert.doesNotMatch(JSON.stringify(result),/23415|9831/);
    assert.match(result.summary+' '+result.detail,/stale|missing|unavailable/i);
  }
});

test('spoken and typed goal options explain the current checks without generating or applying actions',async t=>{
  const {rpc,say,create,view,calls}=await fixture(t);
  await create('Create a task named Pottery');
  const goal=await rpc('goal.open',{...view.focus,expectedTaskRevision:'1',outcome:'Compare kiln glazes'});
  const question=await say('What tools can help with this goal?');
  assert.match(question.summary,/Check 1/);
  assert.equal(question.review,undefined);
  assert.doesNotMatch((await say('Repeat that')).summary,/Check 1/);
  const {revision,...typed}=view;
  const answer=await rpc('assistant.command',{...typed,text:'Show goal options'});
  assert.match(answer.summary,/Check 1/);
  assert.equal((await rpc('goal.get',{...view.focus,goalId:goal.goalId})).revision,goal.revision);
  assert.deepEqual(calls,[]);
});

test('delivery voice reviews describe the linked repositories and invalidate when a requirement changes',async t=>{
  const {rpc,create,say,view,calls,confirm}=await fixture(t);
  await create('Create a task named Inventory');
  const root=view.focus;
  const {workItemId}=root;
  const {fileId:ticket}=await rpc('file.import',{...root,kind:'ticket',name:'Default.md',text:'Raise the default count.'});
  const prepare=async(focus:Data,name:string,plan:Data)=>{
    const {fileId}=await rpc('file.import',{...focus,name:name+'.ts',kind:'source',text:'export const n=0;'});
    const {baseDigest}=await rpc('file.open',{...focus,fileId});
    const edit={...focus,expectedTaskRevision:'1'};
    await rpc('file.saveDraft',{...edit,fileId,baseDigest,expectedRevision:'0',text:'export const n=3;'});
    return rpc('delivery.prepare',{...edit,repository:'inventory/'+name,base:'main',head:'update',fileIds:[fileId],
      plan:{summary:'Use three',risks:[],checks:['Check count'],...plan},
      critique:{findings:[],openQuestions:[]},pr:{title:'Default',body:'New count',rollback:'Original count'}});
  };
  const earlier=await prepare(root,'writer',{});
  const reviewed=await rpc('delivery.review',{...root,deliveryId:earlier.deliveryId,expectedTaskRevision:'1',
    expectedRevision:earlier.revision,reviewDigest:earlier.reviewDigest});
  const {taskId}=await rpc('task.create',{workItemId,expectedRevision:'2',target:'checkout',objective:'Review count'});
  const {sessionId}=await rpc('session.open',{workItemId,taskId});
  view.focus={workItemId,taskId,sessionId};
  const child=await prepare(view.focus,'reader',{requirementFileId:ticket,afterDeliveryId:earlier.deliveryId,afterProofId:reviewed.proof.proofId});
  const order=await say('Show delivery order');
  assert.match(order.summary,/inventory\/writer.*inventory\/reader/);
  assert.ok(!JSON.stringify(order).includes(reviewed.proof.proofId));
  assert.match((await say('Show requirement proof')).summary,/Default.md.*revision 1/);
  assert.match((await say('Show pending checks')).summary,/Rig ran no tests.*Check count/);
  assert.match((await say('What is next for this delivery?')).summary,/CI|policy/);
  const proposal=await say('Record private review for delivery one');
  assert.match(proposal.detail,/inventory\/writer/);
  await confirm(proposal);
  const get=()=>rpc('delivery.get',{...view.focus,deliveryId:child.deliveryId});
  assert.equal((await get()).status,'reviewed');
  const file=await rpc('file.open',{...view.focus,fileId:ticket});
  await rpc('file.replace',{...view.focus,fileId:ticket,baseDigest:file.baseDigest,expectedRevision:file.revision,text:'Raise to ten.'});
  assert.deepEqual((await get()).links.order,[]);
  assert.match((await say('Show delivery order')).summary,/stale.*requirement/i);
  assert.equal((await say('Record private review for delivery one')).review,undefined);
  assert.deepEqual(calls,[]);
});
