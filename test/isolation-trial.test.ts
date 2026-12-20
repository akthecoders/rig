// Pure supervisor transcripts. No launcher, guest program, Docker or gate.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {exerciseTrial,trialFiles,type TrialTask} from '../src/isolation-trial.ts';

const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
const binding=sha('synthetic gate'),checkpoint=(bytes:string)=>()=>bytes;
function receipt(t:TrialTask){
  const files=trialFiles(t);
  const value=t.job==='retry-delay'?t.samples.reduce((a,b)=>a+b,0):Math.max(...t.samples);
  const handoff=JSON.stringify({schema:1,projectId:t.projectId,taskId:t.taskId,attemptId:t.attemptId,
    generation:t.generation,inputDigest:sha(files['task.json']),markerDigest:sha(files['marker-'+t.marker]),value});
  return {containerId:sha(t.attemptId),handoff};
}

test('synthetic tasks • simulated supervisor restart retains one handoff and requires a new attempt for the other',async()=>{
  const seen:TrialTask[]=[];
  const result=await exerciseTrial(binding,async task=>{
    assert.equal(task.binding,binding);
    const files=trialFiles(task);
    assert.equal(Object.keys(files).length,2);
    assert.ok(Buffer.byteLength(files['task.json'])<=512);
    for(const previous of seen)assert.ok(!JSON.stringify(files).includes(previous.marker));
    seen.push(task);
    return receipt(task);
  },bytes=>{
    assert.equal(seen.length,1);
    const [published,pending]=JSON.parse(bytes);
    assert.equal(published.accepted,sha(receipt(seen[0]).handoff));
    assert.equal(pending.accepted,undefined);
    return ()=>{assert.equal(seen.length,2);return bytes;};
  });
  assert.deepEqual(seen.map(t=>[t.job,t.generation]),[['retry-delay',1],['queue-peak',1],['queue-peak',2]]);
  assert.notEqual(seen[0].projectId,seen[1].projectId);
  assert.notEqual(seen[0].taskId,seen[1].taskId);
  assert.equal(seen[1].projectId,seen[2].projectId);
  assert.equal(seen[1].taskId,seen[2].taskId);
  assert.equal(new Set(seen.map(t=>t.attemptId)).size,3);
  assert.equal(new Set(result.containers).size,3);
  assert.deepEqual(result.handoffs,[sha(receipt(seen[0]).handoff),sha(receipt(seen[2]).handoff)]);
  assert.ok(result.duplicateRejected&&result.staleRejected);
  for(const task of seen)assert.ok(!JSON.stringify(result).includes(task.marker));
});

test('synthetic tasks • oversized, mismatched, malformed and extra handoff data stop the sequence',async()=>{
  for(const alter of [
    (s:string)=>s+' ',()=>'{',()=>'x'.repeat(513),
    ...[{value:0},{projectId:'wrong'},{taskId:'wrong'},{generation:2},{attemptId:'wrong'},
      {inputDigest:sha('other')},{markerDigest:sha('foreign')},{extra:true}].map(change=>
      (s:string)=>JSON.stringify({...JSON.parse(s),...change}))
  ]){
    let calls=0;
    await assert.rejects(exerciseTrial(binding,async task=>{
      calls++;
      const r=receipt(task);
      return {...r,handoff:alter(r.handoff)};
    },checkpoint));
    assert.equal(calls,1);
  }
});

test('synthetic tasks • loss of a guest, duplicate container ID or a changed checkpoint never triggers retry',async()=>{
  for(const failure of ['lost','reused','changed']){
    let calls=0;
    await assert.rejects(exerciseTrial(binding,async task=>{
      calls++;
      if(calls===2&&failure==='lost')throw Error('no reply');
      const r=receipt(task);
      return failure==='reused'?{...r,containerId:sha('same')}:r;
    },bytes=>()=>failure==='changed'?bytes+' ':bytes));
    assert.equal(calls,2);
  }
});
