import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';

test('terminal compares all five checkpoint fields and explicitly rebases only divergent edits', {timeout:30000},async t=>{
  const home=mkdtempSync('/tmp/rig-checkpoint-'),env={PATH:process.env.PATH,HOME:home,HARNESS_HOME:home,NO_COLOR:'1'};
  const daemon=spawn('./rig',['daemon'],{env,stdio:['ignore','pipe','pipe']});
  t.after(async()=>{
    if(daemon.exitCode===null&&daemon.signalCode===null){
      const done=once(daemon,'exit');daemon.kill('SIGTERM');await done;
    }
    rmSync(home,{recursive:true,force:true});
  });
  await Promise.race([once(daemon.stdout,'data'),once(daemon,'exit').then(()=>{throw Error('Cannot start daemon')})]);
  const run=(mode:string,input:string)=>{
    const r=spawnSync('./rig',[mode],{input,env,encoding:'utf8',timeout:8000});
    assert.equal(r.status,0,r.stderr);return r.stdout;
  };
  const studio=(...lines:string[])=>run('studio',[...lines,'/quit',''].join('\n'));
  const path=studio('/lab','/open 1','/note Compare latency','/tried Doubling timeouts','/unresolved Safe retry budget',
    '/open 1','/note Check deploy','/blocker Signoff pending','/objective Reduce webhook errors','/save',
    '/drafts','/resume 2','/compare','/rebase latest','/save');
  assert.doesNotMatch(path,/^  !/m);
  assert.match(path,/nextStep · choose a side/);
  assert.match(path,/Draft rebased/);
  const account=JSON.parse(run('rpc',JSON.stringify({operation:'project.list',input:{}}))).result;
  const {contextId,projects:[{id:projectId}]}=account;
  const invoke=(operation:string,fields:object,requestId:string=randomUUID())=>
    JSON.parse(run('rpc',JSON.stringify({operation,input:{...fields,contextId},projectId,requestId})));
  const {taskId,workItemId}=invoke('work.list',{}).result.items[0];
  const task={taskId,workItemId};
  const snapshot=()=>invoke('work.get',task).result;
  const v2=snapshot();
  assert.equal(v2.checkpointRevision,'2');
  assert.deepEqual(v2.checkpoint,{nextStep:'Check deploy',failedApproaches:'Doubling timeouts',blocker:'Signoff pending',
    unresolved:'Safe retry budget',objective:'Reduce webhook errors'});
  assert.equal(v2.drafts.length,0);

  // A new client can deliberately keep the older text of a conflicting field,
  // but neither an outdated preview nor a replay can alter the saved head.
  const scope={...task,sessionId:v2.sessions[0].sessionId};
  const draft=invoke('work.saveDraft',{...scope,baseRevision:'1',expectedRevision:'0',
    patch:{failedApproaches:'Cache bypass',blocker:''}}).result;
  const args={...scope,draftId:draft.draftId,draftRevision:'1',expectedRevision:'2',prefer:'draft'};
  assert.equal(invoke('work.rebaseDraft',{...args,expectedRevision:'1'}).error.code,'STALE_REVISION');
  assert.equal(invoke('work.rebaseDraft',{...args,draftRevision:'2'}).error.code,'STALE_REVISION');
  const id=randomUUID();
  assert.equal(invoke('work.rebaseDraft',args,id).result.revision,'2');
  assert.equal(invoke('work.rebaseDraft',args,id).result.recovered,true);
  assert.equal(invoke('work.rebaseDraft',{...args,prefer:'latest'},id).error.code,'REQUEST_CONFLICT');
  const after=snapshot();
  assert.deepEqual(after.checkpoint,v2.checkpoint);
  assert.equal(after.drafts.length,1);
  assert.deepEqual(after.drafts[0].body,{...v2.checkpoint,blocker:'',failedApproaches:'Cache bypass'});
});
