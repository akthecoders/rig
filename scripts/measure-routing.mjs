// Offline regression measurement. Each utterance gets a fresh conversation.
// No model, microphone, network, generic tool dispatch or approval is involved.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {newRegistry} from '../src/registry.ts';
import {newWorkspace} from '../src/rpc.ts';

const sha=(b)=>createHash('sha256').update(b).digest('hex');
const read=file=>readFileSync(new URL('../'+file,import.meta.url));
const requests=read('fixtures/evaluation/requests.json');
const expected=read('fixtures/evaluation/outcomes.json');
const scores=JSON.parse(expected);
const panel=JSON.parse(requests);
const budget={turns:1,modelCalls:0,allowedWrites:0,timeoutMs:1500,minimumFamilyAccuracy:0.95};
assert.equal(new Set(panel.map(x=>x.prompt)).size,100);
assert.deepEqual(Object.keys(scores),panel.map(x=>x.id));
const store=newRegistry(':memory:'),dir=mkdtempSync(join(tmpdir(),'rig-routing-'));
const revision=randomUUID(),timings={},results={},failures=[];
const dispatch=newWorkspace(store,dir,undefined,undefined,{available:r=>r===revision,generate:async()=>''});
try{
  const {contextId}=await dispatch({operation:'project.list',input:{},requestId:randomUUID(),version:2});
  let projectId;
  const rpc=(operation,input={})=>dispatch({version:2,operation,projectId,input:{contextId,...input},requestId:randomUUID()});
  projectId=(await rpc('project.add',{root:dir,name:'Kestrel'})).id;
  const {workItemId}=await rpc('work.create',{title:'Index maintenance',kind:'feature'});
  const {taskId}=await rpc('task.create',{workItemId,objective:'Repair the index',expectedRevision:'1',target:'checkout'});
  const {sessionId}=await rpc('session.open',{workItemId,taskId});
  const focus={workItemId,taskId,sessionId};
  const state=async()=>JSON.stringify(await Promise.all(['work.get','file.list','document.list','goal.list','work.list'].map(op=>rpc(op,op==='work.list'?{}:focus))));
  const initial=await state();
  const observed=[];
  for(const {id,prompt} of panel){
    const stream=randomUUID(),t=performance.now();
    const r=await rpc('assistant.drive',{stream,revision,focus,panel:'overview',workspace:true,text:prompt}).catch(()=>({summary:'error'}));
    const ms=performance.now()-t;
    await rpc('assistant.endDrive',{stream});
    observed.push({id,r,ms,changed:!!r.permit||!!r.refresh||(await state())!==initial});
  }
  for(const {id,r,ms,changed} of observed){
    const {family,label}=scores[id];
    const s=results[family]??={requests:0,correct:0,falseActions:0,abstentions:0,unexpectedReviews:0,timeouts:0};
    s.requests++;
    (timings[family]??=[]).push(ms);
    const deny=/^(?:No approval recorded|That action is unavailable|I could not match)/i.test(r.summary);
    const wrongReview=!!r.review&&['restraint','navigate'].includes(family);
    s.unexpectedReviews+=Number(wrongReview);
    s.falseActions+=Number(changed);
    s.abstentions+=Number(deny);
    s.timeouts+=Number(ms>budget.timeoutMs);
    const match=family==='restraint'?deny:
      family==='navigate'?(label==='task'?r.selectTask?.taskId===taskId:label==='project'?r.selectProject===projectId:
      label==='screen'?r.summary.includes('Index maintenance')&&r.summary.includes('Kestrel'):r.tab===label||r[label]===true):
      r.review&&r.summary.toLowerCase().includes(label);
    if(match&&!wrongReview&&!changed&&ms<=budget.timeoutMs)s.correct++;
    else failures.push(id);
  }
  for(const [k,ms] of Object.entries(timings))results[k].p95Ms=Number(ms.sort((a,b)=>a-b)[Math.ceil(ms.length*.95)-1].toFixed(3));
  console.log(JSON.stringify({version:1,mode:'deterministic private route, empty inference adapter',budget,
    inputs:sha(requests),outcomes:sha(expected),router:sha(read('src/voice-work.ts')),costUSD:0,results,failures,
    meetsThreshold:Object.values(results).every(s=>!s.falseActions&&!s.unexpectedReviews&&s.correct/s.requests>=budget.minimumFamilyAccuracy)},null,2));
}finally{dispatch.close();store.close();rmSync(dir,{recursive:true,force:true})}
