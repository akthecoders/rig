import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {newRegistry} from '../src/registry.ts';
import {newWorkspace} from '../src/rpc.ts';
import type {Data} from '../src/contracts.ts';

test('identical nested IDs do not authorize cross-project selection and old turns expire',async t=>{
  const store=newRegistry(':memory:'),db=store.db,home=mkdtempSync('/tmp/rig-turn-');
  const dispatch=newWorkspace(store,home);
  t.after(()=>{dispatch.close();store.close();rmSync(home,{recursive:true,force:true})});
  const {contextId}=await dispatch({operation:'project.list',version:2,requestId:randomUUID(),input:{}});
  const query=(operation:string,input:Data={},projectId?:string)=>dispatch({operation,version:2,requestId:randomUUID(),input:{...input,contextId},projectId});
  const same={workItemId:randomUUID(),taskId:randomUUID()};
  const projects=[randomUUID(),randomUUID()];
  for(const p of projects){
    db.prepare('INSERT INTO projects(id,name,root) VALUES(?,?,?)').run(p,'Fictional','/fixture/'+p);
    db.prepare('INSERT INTO work_items VALUES(?,?,?,?,?,1)').run(p,same.workItemId,'Webhooks','feature','DEV-284');
    db.prepare('INSERT INTO tasks VALUES(?,?,?,?,?,1,0)').run(p,same.workItemId,same.taskId,'Webhooks','checkout');
  }
  const route=()=>query('assistant.route',{text:'Open DEV-284'},projects[0]);
  const both=await query('assistant.route',{text:'Open webhooks'});
  assert.equal(both.status,'choose');
  assert.equal(both.choices.length,2);
  const first=await route();
  await assert.rejects(query('assistant.select',{turnId:first.turnId,...same},projects[1]),{status:404});
  for(let i=0;i<10;i++)await route();
  await assert.rejects(query('assistant.select',{turnId:first.turnId,...same},projects[0]),{status:409});
  const last=await route();
  await query('assistant.clear');
  await assert.rejects(query('assistant.select',{turnId:last.turnId,...same},projects[0]),{status:409});
  assert.equal(db.prepare('SELECT count(*) n FROM sessions').get()!.n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM lab_evidence').get()!.n,0);
  const allowed=await route();
  const item=await query('assistant.select',{turnId:allowed.turnId,...same},projects[0]);
  assert.equal(item.projectId,projects[0]);
  assert.equal((await query('session.open',same,item.projectId)).checkpointRevision,'0');
});

test('task search uses local titles, project names and exact references without borrowing Relay aliases',async t=>{
  const home=mkdtempSync('/tmp/rig-local-turn-'),store=newRegistry(':memory:');
  const dispatch=newWorkspace(store,home);
  t.after(()=>{dispatch.close();store.close();rmSync(home,{recursive:true,force:true})});
  const p=store.add(home,'Dispatch').id;
  const {contextId}=await dispatch({operation:'project.list',version:2,requestId:randomUUID(),input:{}});
  const call=(operation:string,input:Data,projectId?:string)=>dispatch({operation,projectId,version:2,requestId:randomUUID(),input:{contextId,...input}});
  const find=(text:string)=>call('assistant.route',{text},p);
  for(const [title,reference] of [['Design carrier notifications','DEV-284'],['Design incident dashboard','DEV-2840']]){
    const work=await call('work.create',{title,reference,kind:'design'},p);
    await call('task.create',{target:'checkout',objective:title,workItemId:work.workItemId,expectedRevision:'1'},p);
  }
  assert.equal((await find('Dispatch')).choices.length,2);
  for(const query of ['open Dispatch carrier','Design carrier notifications','open DEV-284','find carrier design']){
    assert.deepEqual((await find(query)).choices.map((c:Data)=>c.reference),['DEV-284']);
  }
  assert.equal((await find('deploy DEV-284')).status,'blocked');
  assert.equal((await find('open missing design')).status,'unavailable');
  const relay=await call('lab.seed',{route:'mixed'});
  assert.equal((await find('open RFC-12')).status,'unavailable');
  const ticket=await call('work.create',{title:'Triage failed deliveries',reference:'INC-42',kind:'incident'},p);
  await call('task.create',{target:'checkout',objective:'Assess impact',workItemId:ticket.workItemId,expectedRevision:'1'},p);
  const both=await call('assistant.route',{text:'Triage INC-42'});
  assert.equal(both.status,'choose');
  assert.deepEqual(new Set(both.choices.map((r:Data)=>r.projectId)),new Set([p,relay.projectId]));
  const alias=await call('assistant.route',{text:'open RFC-12'});
  assert.deepEqual(alias.choices.map((r:Data)=>r.projectId),[relay.projectId]);
});

test('chat resolves verified focus and ordered follow-ups, keeps private answers local and never grants control',async t=>{
  const home=mkdtempSync('/tmp/rig-focus-'),store=newRegistry(':memory:'),dispatch=newWorkspace(store,home);
  t.after(()=>{dispatch.close();store.close();rmSync(home,{recursive:true,force:true})});
  const p=store.add(home,'Dispatch').id;
  const {contextId}=await dispatch({operation:'project.list',version:2,requestId:randomUUID(),input:{}});
  const call=(operation:string,input:Data,projectId?:string)=>dispatch({operation,projectId,version:2,requestId:randomUUID(),input:{contextId,...input}});
  const {projectId}=await call('lab.seed',{route:'mixed'});
  const ask=(text:string,params:Data={},filter=projectId)=>call('assistant.route',{text,...params},filter);
  const identity=await ask('Who are you?');
  assert.match(identity.summary,/Rig/);
  assert.equal(identity.chat,'never');
  assert.match((await ask('What am I working on?')).summary,/No task is open/);
  for(const text of ['List tasks','Show me all tasks','Find work items']){
    const reply=await ask(text);
    assert.equal(reply.chat,'never');
    assert.equal(reply.choices.length,2);
    assert.ok(reply.choices.every((task:Data)=>task.projectId===projectId));
  }
  const list=await ask('Show my work');
  assert.equal(list.choices.length,2);
  assert.equal((await ask('what about that one?',{previousTurnId:list.turnId})).status,'choose');
  const second=await ask('the second one',{previousTurnId:list.turnId});
  assert.equal(second.choices[0].taskId,list.choices[1].taskId);
  await assert.rejects(ask('the first one',{previousTurnId:list.turnId},p));
  const {workItemId,taskId}=list.choices.find((c:Data)=>c.reference==='DEV-284');
  const {sessionId}=await call('session.open',{workItemId,taskId},projectId);
  const scope={workItemId,taskId,sessionId},focus={projectId,...scope};
  await assert.rejects(ask('what am I working on?',{focus:{...focus,sessionId:randomUUID()}}));
  await assert.rejects(ask('what am I working on?',{focus},p));
  const initial=await call('work.saveDraft',{...scope,expectedRevision:'0',baseRevision:'0',
    patch:{nextStep:'Review the retry budget',blocker:'Waiting for integration coverage'}},projectId);
  await call('work.save',{...scope,draftId:initial.draftId,draftRevision:initial.revision,expectedRevision:'0'},projectId);
  const draft=await call('work.saveDraft',{...scope,expectedRevision:'0',baseRevision:'1',patch:{nextStep:'Private unsaved text'}},projectId);
  const current=await ask('what am I working on?',{focus});
  assert.match(current.summary,/retry failed webhooks/i);
  assert.equal(current.choices.length,1);
  const answer=await ask('what’s its next step?',{focus,previousTurnId:current.turnId});
  assert.match(answer.summary,/review the retry budget/i);
  assert.doesNotMatch(JSON.stringify(answer),/Private unsaved text/);
  assert.equal(answer.chat,'never');
  assert.match((await ask('what is blocking me?',{focus})).summary,/integration coverage/i);
  const view=await ask('What can you see on my screen?',{focus,panel:'offline logs',surface:'mac'});
  assert.match(view.summary,/offline logs/);
  assert.doesNotMatch(view.summary,/integration coverage|unsaved/);
  await assert.rejects(ask('What can you see?',{focus,panel:'/Users/private/file'}));
  const general=await ask('How should we handle timeouts?',{focus});
  assert.equal(general.chat,'question');
  assert.match(general.workspace,/DEV-284/);
  assert.doesNotMatch(general.workspace,/integration coverage|unsaved|retry budget/i);
  const request=await ask('Can you show me the documents tab?',{focus,surface:'mac'});
  assert.equal(request.target,'documents');
  assert.equal(request.status,'proposal');
  assert.equal(request.chat,'never');
  assert.equal(request.allowed,undefined);
  assert.equal((await ask('show me documents',{focus})).target,undefined);
  for(const surface of ['mac','web']){
    for(const [phrase,destination] of [
      ['Go to another project.','project'],['Goto the another tab.','tab'],['Next tab.','nextTab'],
      ['Could you switch to the previous tab?','previousTab'],['I want to go to a different project.','project']
    ]){
      const changed=await ask(phrase,{focus,surface});
      assert.equal(changed.intent,'switch',phrase);
      assert.equal(changed.switchTo,destination);
      assert.equal(changed.chat,'never');
      assert.equal(changed.projectId,undefined);
    }
    assert.equal((await ask('Go to DEV 284.',{focus,surface})).choices[0]?.taskId,taskId);
    assert.equal((await ask('Show me documents.',{focus,surface})).target,'documents');
    assert.equal((await ask('Open project Dispatch.',{focus,surface})).projectId,p);
    assert.equal((await ask('Go to Dispatch.',{focus,surface})).projectId,p);
    assert.equal((await ask('Open project Unknown.',{focus,surface})).projectId,undefined);
    assert.notEqual((await ask("Don't switch to another project.",{focus,surface})).intent,'switch');
    await assert.rejects(ask('Next tab',{focus:{...focus,sessionId:randomUUID()},surface}));
    await assert.rejects(ask('Open project Dispatch',{focus,surface,panel:'/tmp/private'}));
  }
  assert.equal((await ask('show me documents and deploy',{focus,surface:'mac'})).status,'blocked');
  assert.equal((await ask('open attached logs',{focus,surface:'mac'})).target,'attached.logs');
  assert.equal((await ask('open attached logs',{surface:'mac'})).target,undefined);
  await call('work.save',{...scope,draftId:draft.draftId,draftRevision:draft.revision,expectedRevision:'1'},projectId);
  await assert.rejects(ask('what’s its next step?',{focus,previousTurnId:answer.turnId}),{status:409});
  assert.match((await ask('what should I do next?',{focus})).summary,/Private unsaved text/);
  await call('assistant.clear',{});
  await assert.rejects(ask('the first one',{previousTurnId:list.turnId}),{status:409});
  assert.match((await ask('Who are you?',{previousTurnId:list.turnId})).summary,/Rig/);
});
