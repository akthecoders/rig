import {test} from 'node:test';
import {once} from 'node:events';
import {spawn,spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import type {Data} from '../src/contracts.ts';

test('studio figure, Unicode range and selection survive a crash, unresolved markers fence only the affected task',{timeout:30000},async t=>{
  const home=mkdtempSync('/tmp/rig-input-'),env={PATH:process.env.PATH,HOME:home,HARNESS_HOME:home,NO_COLOR:'1'};
  function run(args:string[],input:string){
    const res=spawnSync('./rig',args,{input,env,encoding:'utf8',timeout:10000});
    assert.equal(res.status,0,res.stderr);return res.stdout;
  }
  function start(){
    const child=spawn('./rig',['daemon'],{env,stdio:['ignore','pipe','pipe']});
    let stderr='';child.stderr.on('data',x=>stderr+=x);
    const ready=new Promise<void>((ok,bad)=>{child.stdout.once('data',()=>ok());child.once('exit',()=>bad(Error(stderr)))});
    return {child,ready};
  }
  let server=start();
  async function stop(signal:NodeJS.Signals){
    if(server.child.exitCode!==null||server.child.signalCode!==null)return;
    const finished=once(server.child,'exit');server.child.kill(signal);await finished;
  }
  t.after(async()=>{await stop('SIGTERM');rmSync(home,{recursive:true,force:true})});
  await server.ready;
  const competing=spawnSync('./rig',['daemon'],{env,encoding:'utf8',timeout:4000});
  assert.notEqual(competing.status,0);assert.match(competing.stderr,/already owns/);
  const studio=run(['studio'],['/lab','/open 1','/read','/rank gus','/rate tracker.read yes','/sources work ci','/refresh','/reviewed','/design','/confirm','/figure 5 fixed 4','/publish-local',
    '/append Café 🟢','/publish-local','/comment 4:0:5 What changes?','/reattach 4:0:5 confirm','/quit',''].join('\n'));
  assert.doesNotMatch(studio,/^  !/m);
  assert.match(studio,/\bhelpful\b/);
  assert.match(studio,/Consulted North fixture/);
  assert.match(studio,/Café 🟢/);
  const send=(operation:string,input:Data={},projectId?:string)=>JSON.parse(run(['rpc'],JSON.stringify({operation,input,projectId})));
  let profile=send('project.list').result;
  const p=profile.projects[0].id;
  function call(op:string,input:Data={}){
    const result=send(op,{contextId:profile.contextId,...input},p);
    assert.ok(result.ok,JSON.stringify(result.error));return result.result as Data;
  }
  const {workItemId,taskId}=call('work.list').items[0];
  const {sessionId}=call('session.open',{workItemId,taskId});
  const scope={workItemId,taskId,sessionId};
  const {documentId}=call('document.list',scope).documents[0];
  const doc=call('document.get',{...scope,documentId});
  assert.equal(doc.revision,'3');
  assert.equal(doc.blocks[4].delay,4);assert.equal(doc.blocks[4].mode,'fixed');
  const selection={blockId:doc.blocks.at(-1).id,from:5,to:6};
  const draft=call('document.saveDraft',{...scope,documentId,blocks:doc.blocks,title:doc.title,expectedRevision:'0',baseRevision:'3',selection});
  const requestId=randomUUID();
  const {deviceId,generation,profileId,principalId}=profile;
  writeFileSync(join(home,'pending-'+requestId+'.json'),JSON.stringify({deviceId,generation,profileId,principalId,projectId:p,
    taskId,workItemId,documentId,requestId,operation:'document.save'}),{mode:0o600});
  await stop('SIGKILL');server=start();await server.ready;
  profile=send('project.list').result;
  assert.equal(profile.pending[0].requestId,requestId);
  const restored=call('document.getDraft',{...scope,documentId,draftId:draft.draftId});
  assert.deepEqual(restored.selection,selection);
  const commit={...scope,contextId:profile.contextId,documentId,draftId:draft.draftId,draftRevision:draft.revision,expectedRevision:'3'};
  assert.equal(send('document.save',commit,p).error.code,'UNRESOLVED');
  const second=call('work.list').items[1];
  assert.ok(call('session.open',{taskId:second.taskId,workItemId:second.workItemId}).sessionId);
  assert.equal(call('request.fenceLocal',{originalRequestId:requestId,originalOperation:'document.save',deviceId,generation}).status,'cancelled');
  assert.equal(send('project.list').result.pending.length,0);
  assert.equal(send('document.save',commit,p).result.revision,'4');
});
