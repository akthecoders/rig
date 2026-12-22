import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {newRegistry} from '../src/registry.ts';
import {newWorkspace} from '../src/rpc.ts';
import type {Data} from '../src/contracts.ts';
import type {LocalCode} from '../src/voice-work.ts';
import {createVoice} from '../scripts/voice.ts';
import {studioPlaybooks} from '../src/studio-playbooks.ts';

async function fixture(t:TestContext,localCode?:LocalCode,commandsOnly=false,holdChat?:(signal:AbortSignal)=>Promise<string>){
  const store=newRegistry(':memory:'),dir=mkdtempSync('/tmp/rig-voice-work-');
  const revision=randomUUID(),stream=randomUUID();
  const calls:string[]=[];
  const dispatch=newWorkspace(store,dir,undefined,undefined,{available:r=>r===revision,localCode:()=>localCode,commandsOnly:()=>commandsOnly,generate:async(_,role,_text,_context,_approval,signal)=>{
    calls.push(role);
    if(holdChat&&role==='chat'){assert.ok(signal);return holdChat(signal)}
    return role==='code'?'const latency = 320;':'approve';
  }});
  t.after(()=>{dispatch.close();store.close();rmSync(dir,{recursive:true,force:true})});
  const {contextId}=await dispatch({operation:'project.list',input:{},requestId:randomUUID(),version:2});
  const view:Data={stream,revision,panel:'overview',workspace:true};
  let projectId:string|undefined;
  const rpc=(operation:string,input:Data={},rid=randomUUID())=>dispatch({version:2,requestId:rid,operation,projectId,input:{contextId,...input}});
  const say=(text:string)=>rpc('assistant.drive',{...view,text});
  const challenge=async(r:Data)=>{
    while(r.review==='Next part')r=await say('Next part.');
    assert.match(r.review??'',/^Confirm /,r.summary);
    return r.review as string;
  };
  const confirm=async(r:Data)=>{
    const decision=await say(await challenge(r));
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
  return {calls,challenge,confirm,create,view,rpc,say,dir};
}

function procedure(){
  const note=(id:string,after:string[]=[],required=true)=>({id,label:'Review '+id,
    after,required,evidence:'note',prompt:'What supports this decision?'});
  return {version:1,name:'Warehouse handoff',steps:[
    note('dispatch',['stock','route']),note('packaging',[],false),note('route'),note('stock')]};
}

test('project playbooks follow dependencies across unrelated work and preserve stopped evidence after template removal',async t=>{
  const {rpc,view,create,calls}=await fixture(t);
  await create();
  const first={...view.focus,expectedTaskRevision:'1'};
  const {workItemId}=await rpc('work.create',{kind:'local',title:'Book a venue'});
  const {taskId}=await rpc('task.create',{workItemId,objective:'Compare venues',target:'checkout',expectedRevision:'1'});
  const {sessionId}=await rpc('session.open',{workItemId,taskId});
  const second={workItemId,taskId,sessionId,expectedTaskRevision:'1'};
  const {definition}=await rpc('playbook.preview',{...view.focus,definition:JSON.stringify(procedure())});
  const {templateId,revision}=await rpc('playbook.save',{...first,definition});
  const template={templateId,expectedRevision:revision};
  const decide=(task:Data,run:Data,stepId:string,decision='record')=>rpc('playbook.decide',{...task,
    runId:run.runId,expectedRevision:run.revision,reviewToken:run.reviewToken,stepId,decision,reason:'An independent local observation'});
  const states=(run:Data)=>run.progress.map((s:Data)=>s.state);
  const a=await rpc('playbook.start',{...first,...template});
  const b=await rpc('playbook.start',{...second,...template});
  assert.notEqual(a.runId,b.runId);
  await assert.rejects(rpc('playbook.get',{...view.focus,runId:b.runId}),{status:404});
  assert.deepEqual(states(a),['blocked','ready','ready','ready']);
  await assert.rejects(decide(first,a,'dispatch'),{status:409});
  await assert.rejects(decide(first,a,'stock','skip'),{status:409});
  const a1=await decide(first,a,'stock');
  const b1=await decide(second,b,'route');
  assert.deepEqual(states(a1),['blocked','ready','ready','recorded']);
  assert.deepEqual(states(b1),['blocked','ready','recorded','ready']);
  const a2=await decide(first,await decide(first,a1,'packaging','skip'),'route');
  const b2=await decide(second,b1,'stock');
  const a3=await decide(first,a2,'dispatch'),b3=await decide(second,b2,'dispatch');
  assert.equal(a3.status,'complete');assert.equal(b3.status,'complete');
  assert.deepEqual(states(a3),['recorded','skipped','recorded','recorded']);
  const b4=await decide(second,b3,'route','reopen');
  assert.deepEqual(states(b4),['blocked','ready','ready','recorded']);
  await assert.rejects(decide(second,b3,'packaging','skip'),{code:'STALE_REVISION'});
  const draft=await rpc('work.saveDraft',{...view.focus,expectedRevision:'0',baseRevision:'0',patch:{nextStep:'Review updated order'}});
  await rpc('work.save',{...view.focus,expectedRevision:'0',draftId:draft.draftId,draftRevision:draft.revision});
  const changed=(await rpc('playbook.list',view.focus)).run;
  // A checkpoint alone does not invalidate private decisions based on the same task.
  assert.equal(changed.reviewToken,a3.reviewToken);
  assert.equal(changed.status,'complete');
  await rpc('playbook.remove',{...second,...template});
  await assert.rejects(rpc('playbook.save',{...second,...template,definition}),{code:'STALE_REVISION'});
  const stop=await rpc('playbook.stop',{...second,runId:b4.runId,expectedRevision:b4.revision,reviewToken:b4.reviewToken});
  assert.equal(stop.status,'stopped');
  const target={workItemId,taskId,sessionId};
  const listing=await rpc('playbook.list',target);
  assert.equal(listing.templates.length,0);assert.equal(listing.history.length,1);assert.equal(listing.run,null);
  assert.deepEqual((await rpc('playbook.get',{...target,runId:b4.runId})).definition,definition);
  await assert.rejects(decide(second,stop,'route'),{status:409});
  await assert.rejects(rpc('playbook.start',{...second,...template}),{code:'STALE_REVISION'});
  assert.deepEqual(calls,[]);
});

test('spoken playbook numbers and reviews expire in the original view, including after a return',async t=>{
  const {rpc,view,say,challenge,confirm,create,calls}=await fixture(t);
  await create();
  let now=performance.now();
  t.mock.method(performance,'now',()=>now);
  await rpc('playbook.save',{...view.focus,expectedTaskRevision:'1',definition:procedure()});
  const list=async()=>assert.match((await say('List playbooks')).summary,/Warehouse handoff/);
  const start=()=>say('Start playbook one');
  await list();
  view.panel='documents';await say('What is on my screen?');view.panel='overview';
  assert.equal((await start()).review,undefined);
  await list();
  now+=299000;
  const review=await start();
  assert.ok(review.review,review.summary);
  assert.equal(review.action.remainingMs,1000);
  const words=await challenge(review);
  now+=1001;
  assert.equal((await say(words)).permit,undefined);
  assert.equal((await rpc('playbook.list',view.focus)).run,null);
  await list();
  const approval=await say(await challenge(await start()));
  assert.ok(approval.permit);
  await rpc('work.saveDraft',{...view.focus,expectedRevision:'0',baseRevision:'0',patch:{nextStep:'Changed context'}});
  await assert.rejects(rpc('assistant.voiceConfirm',{...view,permit:approval.permit}));
  assert.equal((await rpc('playbook.list',view.focus)).run,null);
  await list();await confirm(await start());
  const stopped=await say('Stop the playbook');
  await confirm(stopped);
  assert.equal((await rpc('playbook.list',view.focus)).history.length,1);
  assert.deepEqual(calls,[]);
});

test('Studio cannot restore a private playbook approval after an interrupted preview',async()=>{
  const started=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
  const sent:string[]=[],shown:string[]=[];
  const studio=studioPlaybooks(async op=>{
    sent.push(op);started.resolve();await resume.promise;return {definition:procedure()};
  },(...parts)=>shown.push(parts.join(' ')),()=>'same-project',async()=>'1');
  const pending=studio.command('/playbook','import '+JSON.stringify(procedure()));
  await started.promise;studio.reset();resume.resolve();
  await assert.rejects(pending,/review this task/);
  await assert.rejects(studio.command('/playbook','confirm'),/immediately/);
  assert.deepEqual(shown,[]);assert.deepEqual(sent,['playbook.preview']);
});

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

test('explicit work targets cannot be shadowed by project names or unknown connector requests',async t=>{
  const {rpc,create,say,view,confirm,calls}=await fixture(t);
  await create('Create feature named Migration project.');
  const createTask=async(title:string,kind:string)=>{
    const {workItemId}=await rpc('work.create',{kind,title});
    return (await rpc('task.create',{workItemId,objective:title,target:'checkout',expectedRevision:'1'})).taskId;
  };
  const incident=await createTask('Queue','incident'),design=await createTask('Review criteria','design');
  for(const name of ['task named Migration','incident Queue','Queue','tool named Papertrail'])
    await confirm(await say('Create project named '+name));
  assert.equal((await say('Resume task named Migration project')).selectTask.taskId,view.focus.taskId);
  assert.equal((await say('Open incident Queue')).selectTask.taskId,incident);
  for(const [text,reason] of [['Open Queue',/both a task and a project/],['Open feature named Queue',/No feature matches/],
    ['Use the MCP tool named Papertrail',/No tool was called/],['Open tool named Papertrail',/No tool was called/],
    ['Open assignment follow-up',/original intake session/]] as const){
    const answer=await say(text);
    assert.match(answer.summary,reason,text);
    for(const key of ['selectProject','selectTask','permit','review'])assert.equal(answer[key],undefined,text);
  }
  await say('List designs');
  assert.equal((await say('Open design one')).selectTask.taskId,design);
  await say('List designs');
  await createTask('Alternative design','design');
  assert.equal((await say('Open design one')).selectTask,undefined);
  assert.deepEqual(calls,[]);
});

test('voice draft choices stay with their target until explicit save or discard and survive a denied switch',async t=>{
  const {calls,rpc,say,view,confirm,create,challenge}=await fixture(t);
  await create('Create feature named Retry policy.');
  await confirm(await say('Set next step to inspect the queue'));
  const document=async(title:string,text:string)=>{
    const {documentId}=await rpc('document.create',{...view.focus,title,expectedRevision:'0'});
    await rpc('document.saveDraft',{...view.focus,documentId,title,expectedRevision:'0',baseRevision:'1',
      blocks:[{type:'paragraph',text}]});
    return documentId;
  };
  const first=await document('Review','Original draft');
  const other=await document('Draft','Another subject');
  assert.match((await say('Read document draft')).summary,/Open the intended document/);
  assert.equal((await say('Open document Review')).display.documentId,first);
  for(const read of ['Read document draft','Show the document draft']){
    const result=await say(read);
    assert.equal(result.display.documentId,first);
    assert.match(result.detail,/Original draft/);
    assert.doesNotMatch(result.detail,/Another subject/);
  }
  await say('Append paragraph saying Keep the playbook current.');
  const old=await challenge(await say('Save document draft'));
  const interrupt=async(text:string)=>{
    const reply=await say(text);
    assert.match(reply.summary,/unsaved.*save document draft/i,text);
    for(const key of ['permit','review','selectProject','selectTask','home','display'])assert.equal(reply[key],undefined,text);
  };
  await interrupt('Create an incident named Page late');
  assert.equal((await say(old)).permit,undefined);
  await say('List assignments');
  await say('List projects');
  for(const text of ['Open project Cedar','Create project named Fir','Open goals panel','Save checkpoint'])await interrupt(text);
  assert.equal((await say('Read document named Draft')).display.documentId,other);
  assert.match((await say('Append paragraph saying Do not replace it')).summary,/before editing another/);
  assert.match((await say('Resume my document draft')).detail,/Keep the playbook current/);
  await say('Open document Review');
  await say('Append paragraph saying And keep the source.');
  await confirm(await say('Save document draft'));
  assert.match((await say('Read document draft')).detail,/Keep the playbook current[\s\S]*keep the source/);
  await say('Append paragraph saying Temporary detail');
  assert.match((await say('Discard proposed document draft')).summary,/Discarded.*unchanged/);
  assert.doesNotMatch((await say('Read document draft')).detail,/Temporary detail/);
  assert.equal((await say('Save document draft')).review,undefined);
  for(const name of ['a.ts','b.ts'])await rpc('file.import',{...view.focus,name,kind:'source',text:'export const count=0;'});
  await say('List files');
  await say('Replace file one saying export const count=3;');
  assert.match((await say('Replace file two saying export const count=9;')).summary,/before editing another file/);
  assert.match((await say('Create project named Fir')).summary,/unsaved.*save file draft/i);
  assert.match((await say('Resume my file draft')).detail,/count=3/);
  await say('Discard proposed file draft');
  assert.ok((await say('Create project named Fir')).review);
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

test('voice comments quote the exact saved paragraph and refuse mismatched editor text',async t=>{
  const {rpc,say,view,confirm,create,calls}=await fixture(t);
  await create('Create feature named Retry policy.');
  const title='Review policy';
  const {documentId}=await rpc('document.create',{...view.focus,title,expectedRevision:'0'});
  const doc={...view.focus,documentId};
  const draft=await rpc('document.saveDraft',{...doc,title,baseRevision:'1',expectedRevision:'0',
    blocks:[{type:'paragraph',text:'Original policy'}]});
  await rpc('document.save',{...doc,expectedRevision:'1',draftId:draft.draftId,draftRevision:draft.revision});
  const saved=await rpc('document.get',doc);
  const revision=await rpc('document.saveDraft',{...doc,title,baseRevision:'2',expectedRevision:'0',
    blocks:[{...saved.blocks[0],text:'Revised policy'}]});
  view.panel='documents';
  const original={id:documentId,revision:'2'};
  view.screen={version:1,surface:'document',focus:'editor',controls:['documentEditor','threads'],
    document:{...original,draftId:revision.draftId,draftRevision:revision.revision}};
  const comment=()=>say('Comment on paragraph one saying Confirm the policy');
  const mismatch=await comment();
  assert.equal(mismatch.review,undefined);
  assert.match(mismatch.summary,/differs from the saved revision/i);
  view.screen.document=original;
  const hidden=await say('Replace paragraph one with New policy');
  assert.match(hidden.summary,/read document draft/i);
  assert.equal(hidden.review,undefined);
  assert.equal((await rpc('thread.list',doc)).threads.length,0);
  const review=await comment();
  assert.match(review.detail,/Saved revision 2\nOriginal policy/);
  assert.doesNotMatch(review.detail,/Revised policy/);
  await confirm(review);
  assert.equal((await rpc('thread.list',doc)).threads[0].anchor.quote,'Original policy');
  assert.deepEqual(calls,[]);
});

test('voice document corrections preserve the cursor, review only net edits and safely restore removed paragraphs',async t=>{
  const {rpc,say,view,confirm,create}=await fixture(t);
  await create('Create feature named Retry policy.');
  const title='Private policy';
  const {documentId}=await rpc('document.create',{...view.focus,title,expectedRevision:'0'});
  const doc={...view.focus,documentId};
  const draft=await rpc('document.saveDraft',{...doc,title,baseRevision:'1',expectedRevision:'0',
    blocks:[{type:'paragraph',text:'A 🚀 policy'}],selection:{blockIndex:0,from:2,to:3}});
  view.panel='documents';
  view.screen={version:1,surface:'document',focus:'editor',controls:['documentEditor','threads'],
    document:{id:documentId,revision:'1',draftId:draft.draftId,draftRevision:draft.revision}};
  async function save(){
    const review=await say('Save document draft');
    const result=await confirm(review);
    view.screen.document.draftRevision=result.display.draftRevision;
    return rpc('document.getDraft',{...doc,draftId:draft.draftId});
  }
  await say('Append paragraph saying First suggestion');
  await say('Replace paragraph two with Second suggestion');
  await say('Replace paragraph two with Final wording');
  const review=await say('Save document draft');
  assert.match(review.detail,/Final wording/);
  assert.doesNotMatch(review.detail,/First suggestion|Second suggestion/);
  const first=await save();
  assert.deepEqual(first.selection,{blockId:draft.blocks[0].id,from:2,to:3});
  assert.equal(first.blocks[1].text,'Final wording');
  await say('Replace paragraph two with Alternative');
  assert.match((await say('Undo last voice document change')).summary,/save or discard/i);
  assert.match((await say('Replace paragraph two with Final wording')).summary,/No document change remains/);
  assert.equal((await say('Save document draft')).review,undefined);
  await say('Undo last voice document change');
  assert.equal((await save()).blocks.length,1);
  await say('Undo last voice document change');
  const restored=await save();
  assert.equal(restored.blocks[1].text,'Final wording');
  assert.notEqual(restored.blocks[1].id,first.blocks[1].id);
  await say('Replace paragraph one with 📄🚀');
  assert.deepEqual((await save()).selection,{blockId:draft.blocks[0].id,from:2,to:2});
});

test('a numbered voice edit can be checked and repaired from Files while another editor blocks inference',async t=>{
  const {rpc,say,view,create,calls}=await fixture(t);
  await create('Create feature named Retry policy.');
  for(const name of ['a.ts','b.ts'])await rpc('file.import',{...view.focus,name,kind:'source',text:'const latency = 100;'});
  const viewList={version:1,surface:'task',focus:'workspace',controls:['files']};
  view.panel='files';
  view.screen=viewList;
  const list=await say('List files');
  const {files}=await rpc('file.list',view.focus);
  const other=files.find((item:Data)=>list.detail.includes('2. '+item.name));
  assert.ok(other);
  await say('Replace file one saying const latency = ;');
  assert.match((await say('Show the diff')).detail,/\+const latency = ;/);
  assert.match((await say('Check the proposed file draft')).summary,/rejected/);
  view.screen={version:1,surface:'task',focus:'sourceEditor',controls:['files','sourceEditor'],
    file:{id:other.fileId,revision:other.revision,draftRevision:other.draftRevision,start:0,length:1,view:'editor'}};
  assert.match((await say('Fix syntax errors')).summary,/Open that file/i);
  assert.deepEqual(calls,[]);
  view.screen=viewList;
  assert.match((await say('Fix syntax errors')).detail,/\+const latency = 320/);
  assert.deepEqual(calls,['code']);
  assert.match((await say('Check the proposed file draft')).summary,/Checked TypeScript/);
  assert.equal((await rpc('file.open',{...view.focus,fileId:other.fileId})).text,'const latency = 100;');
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
  const proposalTask=await say('Add a related task named Review count.');
  assert.match(proposalTask.detail,/Inventory.*Review count/);
  assert.equal((await rpc('work.list')).items.length,1);
  const assigned=await confirm(proposalTask);
  assert.equal(assigned.selectTask.workItemId,workItemId);
  const {taskId}=assigned.selectTask;
  assert.notEqual(taskId,root.taskId);
  const choice=await say('Show related tasks.');
  assert.match(choice.summary,/Task 1.*Task 2/);
  assert.doesNotMatch(choice.summary,/Review count/);
  const {sessionId}=await rpc('session.open',{workItemId,taskId});
  view.focus={workItemId,taskId,sessionId};
  const child=await prepare(view.focus,'reader',{requirementFileId:ticket,afterDeliveryId:earlier.deliveryId,afterProofId:reviewed.proof.proofId});
  const order=await say('Show delivery order');
  assert.match(order.summary,/inventory\/writer.*inventory\/reader/);
  assert.ok(!JSON.stringify(order).includes(reviewed.proof.proofId));
  assert.match((await say('Show requirement proof')).summary,/Default.md.*revision 1/);
  assert.match((await say('Show pending checks')).summary,/Rig ran no tests.*Check count/);
  assert.match((await say('What is next for this delivery?')).summary,/CI|policy/);
  assert.match((await say('What needs retesting for delivery one?')).summary,/no linked repair/i);
  assert.match((await say('What are the risks for delivery one?')).summary,/CI evidence/i);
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

const pairRequest='Draft code for files one and two saying Raise the Inventory count to 3.';
const inventory='export const count=0;';
const reader='import {count} from "./inventory";export const total:number=count;';
async function pairFixture(t:TestContext,generate?:LocalCode['generate'],commandsOnly=false){
  const f=await fixture(t,generate?{model:'Synthetic',generate}:undefined,commandsOnly);
  await f.create('Create feature named Inventory.');
  const add=async(name:string,text:string)=>(await f.rpc('file.import',{...f.view.focus,name,kind:'source',text})).fileId;
  const first=await add('inventory.ts',inventory),second=await add('reader.ts',reader);
  await add('unselected.ts','export const privateSibling=9;');
  const open=(fileId:string)=>f.rpc('file.open',{...f.view.focus,fileId});
  const replace=async(fileId:string)=>{
    const row=await open(fileId);
    await f.rpc('file.replace',{...f.view.focus,fileId,baseDigest:row.baseDigest,expectedRevision:row.revision,text:row.text+'\n'});
  };
  const decide=async(command:string)=>f.say(await f.challenge(await f.say(command)));
  return {...f,first,second,open,replace,decide};
}

test('a separate local Code review remains available with general questions off',async t=>{
  let generated=0;
  const {say,first,open,decide,calls}=await pairFixture(t,async()=>{
    generated++;
    return JSON.stringify({edits:[{slot:1,text:'export const count=3;'},{slot:2,text:reader}]});
  },true);
  await say('List files');
  const result=await decide(pairRequest);
  assert.equal(generated,1);
  assert.equal(result.codeProposal.source,'local');
  assert.equal((await open(first)).text,inventory);
  assert.match((await say('What is a mutex?')).summary,/Connected questions are off/);
  assert.deepEqual(calls,[]);
  const other=await pairFixture(t,undefined,true);
  await other.say('List files');
  assert.equal((await other.say(pairRequest)).review,undefined);
  assert.deepEqual(other.calls,[]);
});

test('spoken coordinated work reviews selected sources, an eligible correction and the private save separately',async t=>{
  const requests:Data[]=[];
  const corrected='export const count=3;';
  const {first,second,open,say,calls,challenge,decide,confirm}=await pairFixture(t,async request=>{
    requests.push(request);
    return JSON.stringify({edits:[{slot:1,text:requests.length===1?'export const count="3";':corrected},
      {slot:2,text:requests.length===1?reader:reader+'\n'}]});
  });
  assert.match((await say(pairRequest)).summary,/list the current/i);
  await say('List files');
  assert.match((await say('Edit files one and one saying duplicate')).summary,/distinct/);
  const initial=await say(pairRequest);
  assert.match(initial.summary,/on-device Code/);
  assert.match(initial.detail,/Raise the Inventory count to 3\./);
  assert.ok(initial.detail.includes(inventory)&&initial.detail.includes(reader));
  assert.doesNotMatch(initial.detail,/privateSibling/);
  const declined=await challenge(initial);
  await say('Dismiss review');
  assert.match((await say(declined)).summary,/No approval/);
  assert.equal(requests.length,0);
  const preview=await decide(pairRequest);
  assert.equal(preview.permit,undefined);
  assert.match(preview.summary,/TS2322 in reader.ts line 1/);
  assert.equal(preview.codeProposal.source,'local');
  assert.deepEqual(preview.codeProposal.selection.fileIds,[first,second]);
  assert.doesNotMatch(JSON.stringify(preview.codeProposal),/privateSibling|repairKey|sendKey|approval|reader\.ts/);
  assert.match(preview.detail,/\+export const count="3"/);
  assert.match((await say('Show type errors')).detail,/TS2322/);
  assert.equal((await say('Save coordinated draft')).review,undefined);
  assert.equal(requests.length,1);
  assert.equal(requests[0].text,'Raise the Inventory count to 3.');
  assert.deepEqual(JSON.parse(requests[0].context),{targets:[{kind:'source',slot:1,text:inventory},{kind:'source',slot:2,text:reader}]});
  const repair=await say('Fix type errors');
  assert.match(repair.detail,/TS2322/);
  assert.match(repair.detail,/count="3"/);
  assert.equal(requests.length,1);
  const phrase=await challenge(repair);
  const fixed=await say(phrase);
  assert.match(fixed.summary,/No TypeScript errors/);
  assert.equal(fixed.codeProposal.basis,preview.codeProposal.basis);
  assert.notEqual(fixed.codeProposal.previewDigest,preview.codeProposal.previewDigest);
  assert.equal(fixed.codeProposal.edits[0].text,corrected);
  assert.deepEqual((await say('Show coordinated diff')).codeProposal,fixed.codeProposal);
  assert.match((await say(phrase)).summary,/No approval/);
  assert.equal((await say('Fix type errors')).review,undefined);
  assert.match((await say('Show coordinated diff')).detail,/\+export const count=3/);
  assert.match(requests[1].text,/slot 2 .*TS2322.*Raise the Inventory count to 3\./);
  assert.doesNotMatch(JSON.stringify(requests),/reader\.ts|inventory\.ts|privateSibling|unselected|fileId|repairKey/);
  const save=await say('Save coordinated draft');
  assert.match(save.detail,/inventory\.ts[\s\S]*reader\.ts/);
  assert.equal((await open(first)).hasDraft,false);
  assert.equal((await open(second)).hasDraft,false);
  const result=await confirm(save);
  assert.equal(result.action.operation,'delivery.changeSave');
  assert.equal((await open(first)).text,corrected);
  assert.equal((await open(first)).base,inventory);
  assert.equal((await open(second)).text,reader+'\n');
  assert.equal((await open(second)).base,reader);
  assert.equal((await say('Save coordinated draft')).review,undefined);
  assert.equal(requests.length,2);
  assert.deepEqual(calls,[]);
});

test('spoken coordinated drafts refuse unavailable Code and reject stale read and save approvals',async t=>{
  const unavailable=await pairFixture(t);
  await unavailable.say('List files');
  assert.match((await unavailable.say(pairRequest)).summary,/built-in Code.*manually in Files/);
  assert.deepEqual(unavailable.calls,[]);
  let attempts=0;
  const {first,second,say,open,rpc,replace,challenge,decide,view}=await pairFixture(t,async()=>{
    attempts++;
    return JSON.stringify({edits:[{slot:1,text:'export const count=3;'},{slot:2,text:reader}]});
  });
  await say('List files');
  const old=await challenge(await say(pairRequest));
  await replace(first);
  assert.match((await say(old)).summary,/No approval/);
  assert.equal(attempts,0);
  await say('List files');
  assert.equal((await say('Draft code for files one and two saying Use bearer abcdefghijklmnopqrst')).review,undefined);
  assert.equal(attempts,0);
  assert.match((await decide(pairRequest)).summary,/No TypeScript errors/);
  const {permit}=await decide('Save coordinated draft');
  assert.ok(permit);
  await replace(second);
  await assert.rejects(rpc('assistant.voiceConfirm',{...view,permit}), (error:Data)=>error.status===409);
  assert.equal((await open(first)).hasDraft,false);
  assert.equal(attempts,1);
});

test('voice discard and undo follow the current coordinated draft instead of an older single file',async t=>{
  const {say,decide,confirm,open,first}=await pairFixture(t,async()=>JSON.stringify({
    edits:[{slot:1,text:'export const count=3;'},{slot:2,text:reader}]
  }));
  await say('List files');
  await say('Replace file three saying export const privateSibling=10;');
  await confirm(await say('Save file draft'));
  await say('List files');
  await decide(pairRequest);
  assert.ok((await say('Save file draft')).review);
  assert.match((await say('Discard proposed file draft')).summary,/Discarded.*coordinated/);
  assert.equal((await say('Save file draft')).review,undefined);
  assert.equal((await say('Save coordinated draft')).review,undefined);
  assert.equal((await open(first)).hasDraft,false);
  await decide(pairRequest);
  await confirm(await say('Save file draft'));
  assert.match((await say('Undo last voice file change')).summary,/no recent voice draft change/i);
  assert.equal((await say('Save file draft')).review,undefined);
});

test('expired voice corrections retain the failed proposal without a late call or save',async t=>{
  let now=Date.now(),calls=0;
  t.mock.method(Date,'now',()=>now);
  const {say,decide,open,first}=await pairFixture(t,async request=>{
    calls++;
    if(request.text.includes('TS2322'))now+=180_001;
    return JSON.stringify({edits:[{slot:1,text:calls===3?'export const count=3;':'export const count="3";'},{slot:2,text:reader}]});
  });
  await say('List files');
  await decide(pairRequest);
  const review=await say('Fix type errors');
  assert.ok(review.review);
  now+=180_001;
  const expired=await say('Next part');
  assert.match(expired.summary,/expired.*fresh coordinated draft/);
  assert.equal(expired.review,undefined);
  assert.equal(calls,1);
  assert.match((await say('Show type errors')).detail,/TS2322/);
  await decide(pairRequest);
  assert.match((await decide('Fix type errors')).summary,/expired.*fresh coordinated draft/);
  assert.equal(calls,3);
  assert.equal((await say('Fix type errors')).review,undefined);
  assert.match((await say('Show type errors')).detail,/TS2322/);
  assert.equal((await open(first)).hasDraft,false);
});

test('an aborted coordinated prompt is rejected inside the exclusive local engine before startup',async t=>{
  const voice=createVoice({audioOnly:true});
  t.after(()=>voice.close());
  const signal=AbortSignal.abort(Error('cancelled'));
  const cancelled=voice.ask('Draft',[],'{}',false,'','coordinated',signal);
  await assert.rejects(voice.ask('Other',[],''),/busy/);
  await assert.rejects(cancelled,/cancelled/);
  await assert.rejects(voice.ask('Other',[],''),/audio-only/);
});

test('ending the foreground conversation cancels a reviewed local Code request and retires its proposal',async t=>{
  const started=Promise.withResolvers<void>();
  const {first,say,open,rpc,decide,view}=await pairFixture(t,async(_,signal)=>{
    started.resolve();
    return new Promise<string>((_,reject)=>signal!.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));
  });
  await say('List files');
  const pending=decide(pairRequest);
  await started.promise;
  await rpc('assistant.endDrive',{stream:view.stream});
  await assert.rejects(pending);
  assert.equal((await open(first)).hasDraft,false);
  assert.equal((await say('Save coordinated draft')).review,undefined);
});

test('typed and spoken assignment selection resumes the original intake and never picks an unrelated goal',async t=>{
  const {create,say,view,calls,rpc,confirm}=await fixture(t);
  await create('Create a task named Other work');
  const {revision,...typed}=view;
  const command=(text:string)=>rpc('assistant.command',{...typed,text});
  const {sampleEvents}=await import('../fixtures/events.ts');
  await rpc('trigger.import',{event:{...sampleEvents[0],inputs:[sampleEvents[0].inputs[0]]}});
  const item=(await rpc('inbox.list')).items.find((row:Data)=>row.reference==='RCPT-216');
  const task={taskId:item.taskId,workItemId:item.workItemId};
  const {incoming}=await rpc('work.get',task);
  const another=await rpc('session.open',task);
  assert.notEqual(incoming.sessionId,another.sessionId);
  for(const run of [command,say]){
    assert.match((await run('List assignments')).summary,/receipt upload/i);
    const answer=await run('Open assignment one');
    assert.equal(answer.selectTask.taskId,item.taskId);
    assert.equal(answer.selectTask.sessionId,incoming.sessionId);
  }
  view.focus={...task,sessionId:another.sessionId};
  assert.match((await say('Review my assignment')).summary,/original intake session/);
  view.focus={...task,sessionId:incoming.sessionId};
  const key={...view.focus,goalId:incoming.goalId};
  const decoy=await rpc('goal.open',{...view.focus,expectedTaskRevision:'1',outcome:'Unrelated deadline'});
  await rpc('file.import',{...view.focus,kind:'contract',name:'limit.md',text:'Accept receipt uploads up to 8 MiB and reject larger requests.'});
  assert.match((await say('Review my assignment')).summary,/show assignment plan/i);
  const plan=await say('Show assignment plan');
  assert.match(plan.summary,/receipt upload/i);
  assert.doesNotMatch(plan.summary,/deadline/);
  const shown=await confirm(await say('Preview assignment reads'));
  assert.match(shown.summary,/run assignment investigation/i);
  assert.equal((await rpc('goal.get',key)).budget.spentCalls,0);
  await confirm(await say('Run assignment investigation'));
  assert.ok((await rpc('goal.get',key)).budget.spentCalls>0);
  assert.equal((await rpc('goal.get',{...view.focus,goalId:decoy.goalId})).budget.spentCalls,0);
  const first=await rpc('journey.get',view.focus);
  const ticket=first.stages.find((row:Data)=>row.stage==='ticket');
  assert.equal(first.revision,'1');
  await rpc('journey.review',{...view.focus,expectedRevision:first.revision,stage:'ticket',decision:'revise',
    reviewToken:ticket.reviewToken,note:'Check updated requirements.'});
  const revised=await rpc('work.get',task);
  assert.equal(revised.incoming.sessionId,incoming.sessionId);
  assert.equal(revised.incoming.goalId,incoming.goalId);
  assert.equal(revised.incoming.summary,incoming.summary);
  const fileId=ticket.files[0].fileId;
  const {baseDigest,revision:sourceRevision}=await rpc('file.open',{...view.focus,fileId});
  await rpc('file.remove',{...view.focus,fileId,baseDigest,expectedRevision:sourceRevision});
  const after=await rpc('work.get',task);
  assert.equal(after.incoming.sessionId,incoming.sessionId);
  assert.equal(after.incoming.goalId,incoming.goalId);
  assert.match(after.incoming.summary,/Review the available assignment inputs/);
  assert.ok(!after.sessions.find((s:Data)=>s.sessionId===incoming.sessionId).hasResearch);
  assert.deepEqual(calls,[]);
});

test('coordinated JavaScript by voice requires separate preview and save, and rejects mixed sources before Code',async t=>{
  const requests:Data[]=[];
  const {create,view,rpc,say,challenge,confirm}=await fixture(t,{model:'Synthetic',generate:async request=>{
    requests.push(request);
    return JSON.stringify({edits:[{slot:1,text:requests.length===1?'const stock=;':'const stock=9;'},
      {slot:2,text:'const total=stock + 1;'}]});
  }});
  await create('Create a task named Inventory');
  const add=async(name:string,text:string)=>(await rpc('file.import',{...view.focus,name,kind:'source',text})).fileId;
  const id=await add('a-stock.js','const stock=1;');
  await add('b-total.js','const total=stock;');
  await add('other.py','total=4');
  await add('settings.js','const privateExample=2;');
  const open=()=>rpc('file.open',{...view.focus,fileId:id});
  await say('List files');
  assert.match((await say('Check files one and two')).summary,/No combined type checking/);
  for(const n of ['three','four']){
    const result=await say('Draft code for files one and '+n+' saying Raise the count.');
    assert.equal(result.review,undefined);
    assert.match(result.summary,/one language/);
  }
  const draft=async()=>say(await challenge(await say('Draft code for files one and two saying Raise the count.')));
  assert.equal(requests.length,0);
  const bad=await draft();
  assert.match(bad.summary+' '+bad.detail,/rejected|syntax/i);
  assert.equal((await say('Save coordinated draft')).review,undefined);
  assert.equal((await open()).draftRevision,'0');
  const ok=await draft();
  assert.match(ok.summary,/save coordinated draft/i);
  assert.equal((await open()).draftRevision,'0');
  await confirm(await say('Save coordinated draft'));
  assert.equal((await open()).text,'const stock=9;');
  assert.equal(requests.length,2);
  assert.doesNotMatch(JSON.stringify(requests),/privateExample|total=4/);
});

test('multi-language proposals describe absent compiler coverage and never auto-save those sources',async t=>{
  const {create,view,rpc,say,challenge}=await fixture(t,{model:'Synthetic',generate:async()=>
    JSON.stringify({edits:[{slot:1,text:'changed one'},{slot:2,text:'changed two'}]})});
  await create('Create a task named Review');
  for(const [i,suffix] of ['go','py','swift','rs','java'].entries()){
    for(const name of ['first','second'])await rpc('file.import',{...view.focus,name:i+'-'+name+'.'+suffix,kind:'source',text:'original'});
    await say('List files');
    const request=await say('Draft code for files '+(2*i+1)+' and '+(2*i+2)+' saying Add a limit.');
    const answer=await say(await challenge(request));
    assert.match(answer.summary+' '+answer.detail,/proposal only|manually in Files/i,suffix);
    assert.equal((await say('Save coordinated draft')).review,undefined);
    await say('Discard coordinated draft');
    assert.ok((await rpc('file.list',view.focus)).files.every((r:Data)=>!r.hasDraft));
  }
});


test('private command pages pin visible items and exact names can address files beyond the first page',async t=>{
  const {rpc,say,create,view,calls}=await fixture(t);
  await create('Create a task named Catalog');
  const stage=(name:string)=>rpc('file.import',{...view.focus,name,kind:'source',text:'export const n=4;'});
  for(let n=1;n<=16;n++)await stage('row/'+String(n).padStart(2,'0')+'.ts');
  await stage('store/count.ts');
  await stage('view/count.ts');
  const first=await say('List files');
  assert.match(first.summary,/1 to 16 of 18/);
  assert.match((await say('Next files')).detail,/1\. store\/count.ts/);
  const checked=await say('Check files one and two');
  assert.ok(checked.detail.includes('store/count.ts')&&checked.detail.includes('view/count.ts'));
  assert.match((await say('Previous files')).detail,/16\. row\/16.ts/);
  assert.match((await say('Check files fifteen and sixteen')).detail,/row\/16.ts/);
  assert.match((await say('List files matching count')).detail,/2\. view\/count.ts/);
  assert.match((await say('Check files count dot ts and row slash 01 dot ts')).summary,/More than one/);
  assert.match((await say('Check files store slash count dot ts and view slash count dot ts')).detail,/view\/count.ts/);
  await say('List files');
  await stage('a.ts');
  assert.match((await say('Next files')).summary,/list changed/);
  assert.match((await say('Check files one and two')).summary,/List the current/);
  assert.deepEqual(calls,[]);
});

test('literal numbers cannot capture a filtered, missing or stale list selection',async t=>{
  const {create,say,confirm,view,rpc,calls}=await fixture(t);
  await create('Create a task named Review.');
  const project=await confirm(await say('Create project named One.'));
  assert.ok(project.selectProject);
  assert.equal((await say('Open project one')).selectProject,undefined);
  assert.equal((await say('Open project named One')).selectProject,project.selectProject);
  const add=(name:string)=>rpc('file.import',{...view.focus,name,kind:'source',text:'export const n=1;'});
  const one=await add('One'),report=await add('report.ts');
  assert.match((await say('Open file one')).summary,/List the current/);
  await say('List files matching report');
  assert.equal((await say('Open file one')).display.fileId,report.fileId);
  assert.equal((await say('Open file named One')).display.fileId,one.fileId);
  await say('List files matching report');
  await add('report-header.ts');
  assert.match((await say('Open file one')).summary,/list changed/);
  assert.equal((await say('Open file called One')).display.fileId,one.fileId);
  const doc=(title:string)=>rpc('document.create',{...view.focus,title,expectedRevision:'0'});
  const number=await doc('One'),specific=await doc('Report');
  assert.match((await say('Read document one')).summary,/List the current/);
  await say('List documents matching report');
  assert.equal((await say('Read document one')).display.documentId,specific.documentId);
  assert.equal((await say('Read document titled One')).display.documentId,number.documentId);
  await say('List documents matching report');
  await doc('New report');
  assert.match((await say('Open document one')).summary,/list changed/);
  assert.equal((await say('Open document named One')).display.documentId,number.documentId);
  assert.deepEqual(calls,[]);
});

test('an explicit project named Files cannot intercept an open files command inside a task',async t=>{
  const {create,say,confirm}=await fixture(t);
  await create('Create a feature named Inventory.');
  const project=await confirm(await say('Create project named Files.'));
  assert.ok(project.selectProject);
  assert.equal((await say('Open files')).tab,'files');
  assert.equal((await say('Open project Files')).selectProject,project.selectProject);
});

test('ending Work by voice cancels a non-writing question before it can return a late answer',async t=>{
  const started=Promise.withResolvers<AbortSignal>();
  const {say,rpc,view,create,calls}=await fixture(t,undefined,false,async signal=>{
    started.resolve(signal);
    return new Promise<string>((_,reject)=>signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));
  });
  await create('Create a task named Attendance.');
  const pending=say('What is a mutex?');
  const signal=await started.promise;
  await rpc('assistant.endDrive',{stream:view.stream});
  assert.ok(signal.aborted);
  await assert.rejects(pending);
  assert.deepEqual(calls,['chat']);
  assert.match((await say('Repeat')).summary,/No earlier answer/);
});

test('voice and typed lists page, read aloud and revalidate numbered project, task and intake choices',async t=>{
  const {rpc,view,say,create,calls,dir}=await fixture(t);
  const projects=new Map<string,string>();
  for(let i=1;i<=22;i++){
    const name='Cypress '+i;
    projects.set(name,(await rpc('project.add',{name,root:mkdtempSync(dir+'/project-')})).id);
  }
  await create('Create a feature named Audit export.');
  const {sampleEvents}=await import('../fixtures/events.ts');
  const add=async(n:number)=>rpc('trigger.import',{event:{...sampleEvents[1],title:'Meter '+n+' backlog',
    id:'assignment-'+n,reference:'MTR-'+n,inputs:[sampleEvents[1].inputs[0],sampleEvents[1].inputs[1]]}});
  for(let n=1;n<=22;n++)await add(n);
  const tasks=(await rpc('work.list')).items;
  const {revision,...typed}=view;
  const command=(text:string)=>rpc('assistant.command',{...typed,text});
  for(const run of [say,command]){
    const first=await run('List projects');
    assert.match(first.summary,/1–20 of 23/);
    assert.equal((await run('Repeat')).summary,first.summary);
    assert.match((await run('Read more projects')).summary,/5\. /);
    const others=await run('Next projects');
    assert.match(others.summary,/21–23 of 23/);
    const name=others.detail.split('\n').slice(1).find((s:string)=>s.includes('Cypress '));
    assert.ok(name);
    const open=await run('Open project '+name.split('.')[0]);
    assert.equal(open.selectProject,projects.get(name.slice(3)));
    assert.equal((await run('Previous projects')).detail,first.detail);
    const all=await run('List tasks');
    assert.match(all.summary,/1–20 of 23/);
    assert.match((await run('Read more tasks')).summary,/5\. /);
    assert.ok((await run('Read task eleven')).summary.includes(all.detail.split('\n')[11]));
    const tail=await run('Next tasks');
    const task=tasks.find((r:Data)=>tail.detail.split('\n')[1].includes(r.title));
    assert.ok(task);
    assert.equal((await run('Open task one')).selectTask.taskId,task.taskId);
    assert.equal((await run('Previous tasks')).detail,all.detail);
    const filtered=await run('List incidents');
    assert.match(filtered.summary,/1–20 of 22/);
    assert.doesNotMatch((await run('Next tasks')).detail,/Audit export/);
    const assignments=await run('List assignments');
    assert.match(assignments.summary,/1–20 of 22/);
    assert.match((await run('Read more assignments')).summary,/4\. /);
    const last=await run('Next assignments');
    assert.match(last.summary,/21–22 of 22/);
    assert.equal((await run('Previous assignments')).detail,assignments.detail);
    await run('Next assignments');
    const selected=await run('Open assignment one');
    const original=await rpc('work.get',{workItemId:selected.selectTask.workItemId,taskId:selected.selectTask.taskId});
    assert.equal(selected.selectTask.sessionId,original.incoming.sessionId);
    assert.equal((await run('Open assignment one')).selectTask,undefined);
  }
  await say('List tasks');
  await add(23);
  const stale=await say('Open task one');
  assert.equal(stale.selectTask,undefined);
  assert.match(stale.summary,/unavailable or changed/);
  assert.deepEqual(calls,[]);
});

test('voice cites a reviewed library source, follows its subject, and retires the old conversation on withdrawal',async t=>{
  const {rpc,say,create,calls}=await fixture(t);
  await create('Create a feature named Catalog access.');
  const entry={title:'Support manual',origin:'Manual note',scope:'team',group:'Platform',purpose:'practice',
    projectOnly:true,text:'# Catalog\nOwner: Release team\nDepends on: Inventory'};
  const {review,index}=await rpc('onboarding.preview',{entry});
  const reviewedFactIds=index.sections.flatMap((s:Data)=>s.facts.map((f:Data)=>f.factId));
  const added=await rpc('onboarding.save',{entry,review,reviewedFactIds});
  const first=await say('Search my library for who owns Catalog?');
  assert.match(first.summary,/Support manual/);assert.match(first.summary,/Release team/);
  assert.match(first.summary,/line 2/);assert.match(first.summary,/reviewed/);
  for(const request of ['Which source?','Read passage one.']){
    const found=await say(request);
    assert.match(found.summary,/Cited source.*Support manual/);
    assert.doesNotMatch(JSON.stringify(found),/Release team|Inventory/);
  }
  const next=await say('What does it depend on?');
  assert.match(next.detail,/Inventory/);
  assert.match((await say('Which connector has the migration notes?')).summary,/review.*connector|Open research panel/i);
  assert.doesNotMatch((await say('Read passage one.')).summary,/Support manual/);
  assert.match((await say('Research who owns Catalog?')).summary,/Release team/);
  assert.match((await say('Research '+('large '.repeat(53)))).summary,/short research question/);
  assert.match((await say('Who owns it?')).summary,/Name the service|Begin a local search/);
  await say('Research who owns Catalog?');
  await rpc('onboarding.withdraw',{sourceId:added.sourceId,expectedRevision:added.revision});
  await assert.rejects(say('Which source?'),(err:Data)=>err.status===409);
  assert.match((await say('Who owns it?')).summary,/Name the service|Begin a local search/);
  assert.deepEqual(calls,[]);
});
