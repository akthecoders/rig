import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {interactiveComparison,interactivePlan} from '../scripts/compare-interactive.ts';
import type {Data} from '../src/contracts.ts';

const profile={version:1,endpoint:'http://127.0.0.1:5555/measure',timeoutSeconds:5,maxCostPerRequestMicroUsd:3,
  baseline:{model:'reference',deploymentRevision:'left-v1'},candidate:{model:'alternate',deploymentRevision:'right-v2'}};

test('interactive comparison requires a reviewed, explicit loopback destination and two deployment revisions',async()=>{
  for(const endpoint of ['https://example.invalid/','http://localhost:4000/','http://127.0.0.1:1/',
    'http://127.0.0.1:4444/?token=none','http://127.0.0.1:99999/']){
    assert.throws(()=>interactivePlan({...profile,endpoint}));
  }
  assert.throws(()=>interactivePlan({...profile,token:'fictional'}));
  assert.throws(()=>interactivePlan({...profile,candidate:profile.baseline}));
  assert.throws(()=>interactivePlan({...profile,candidate:{...profile.candidate,model:profile.baseline.model}}));
  assert.throws(()=>interactivePlan({...profile,candidate:{...profile.candidate,deploymentRevision:'_invalid'}}));
  const plan=interactivePlan(profile);
  assert.equal(plan.requests,660);
  assert.equal(plan.maximumDeclaredCostMicroUsd,1980);
  await assert.rejects(interactiveComparison({...profile,timeoutSeconds:9},plan.review),/Inspect/);
});

test('sequential model trial checks the receiving ledger, malformed answers, billing and in-place reference restoration',async t=>{
  const seen=new Set<string>(),tasks:string[]=[];
  let fault='',cost=0,active=0,maxActive=0;
  const server=createServer(async(req,res)=>{
    active++;maxActive=Math.max(active,maxActive);
    res.once('close',()=>active--);
    assert.equal(req.method,'POST');assert.equal(req.url,'/measure');
    assert.equal(req.headers.authorization,undefined);
    const requestId=req.headers['rig-request-id'];assert.equal(typeof requestId,'string');
    assert.ok(typeof requestId==='string'&&!seen.has(requestId));seen.add(requestId);
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const {model,input,task,version}=JSON.parse(Buffer.concat(chunks).toString());
    assert.equal(version,1);
    assert.deepEqual(Object.keys(input).sort(),['system','text']);
    const prompt=JSON.parse(input.text),evidence=!!prompt.passages;
    if(evidence){
      assert.equal(task,'chat');
      assert.deepEqual(Object.keys(prompt).sort(),['passages','question']);
      for(const [i,row] of prompt.passages.entries()){
        assert.deepEqual(Object.keys(row).sort(),['id','text']);assert.equal(row.id,'p'+(i+1));
      }
    }else assert.deepEqual(Object.keys(prompt).sort(),['A','B','C','D','question']);
    tasks.push(task);
    const reference=model==='reference';
    assert.equal(reference,tasks.length<=220||tasks.length>440);
    const micro=reference?2:3;
    cost+=micro;
    res.setHeader('Rig-Request-Id',fault==='replay'?'old':requestId);
    res.setHeader('Rig-Deployment-Revision',reference?'left-v1':'right-v2');
    if(fault!=='missing')res.setHeader('Rig-Cost-Micro-USD',fault==='expensive'?'4':String(micro));
    // Never consult the label files. The receiver deliberately abstains except for
    // two malformed candidate replies. Neither should count as a correct abstention.
    const text=tasks.length===221||tasks.length===341?'invalid':evidence?'{"version":1,"ids":[]}':'D';
    const extra=fault==='refusal'?{refusal:'Declined'}:fault==='action'?{tool_calls:[{name:'not_allowed'}]}:{};
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({model,text,...extra}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');
  const options={...profile,endpoint:'http://127.0.0.1:'+addr.port+'/measure'};
  async function cli(...args:string[]){
    const child=spawn(process.execPath,['scripts/compare-interactive.ts',...args],{
      cwd:new URL('../',import.meta.url),env:{LANG:'C'},timeout:40000});
    let buffer='',err='';
    child.stdout.on('data',b=>buffer+=b);child.stderr.on('data',b=>err+=b);
    child.stdin.end(JSON.stringify(options));
    const [code]=await once(child,'close');
    assert.equal(code,0,err);
    return JSON.parse(buffer) as Data;
  }
  const plan=await cli('--plan');
  assert.equal(seen.size,0);
  const report=await cli('--run',plan.review);
  assert.equal(maxActive,1);
  assert.equal(seen.size,660);
  assert.equal(cost,1540);
  assert.equal(report.totalReportedCostMicroUsd,cost);
  assert.equal(report.settingsTrial,'single_disposable_profile_cold_readback');
  assert.equal(report.coldReadbacks,3);
  assert.equal(report.restoredConfigMatched,true);
  assert.equal(report.rollbackMatched,220);
  assert.equal(report.promoted,false);
  assert.equal(report.regressionOnly,true);
  assert.equal(report.effectChannel,false);
  const [baseline,candidate,restored]=report.reports;
  assert.equal(baseline.outputDigest,restored.outputDigest);
  assert.equal(baseline.evidence.total.correct,34);
  assert.equal(baseline.decisions.total.correct,25);
  assert.equal(candidate.evidence.total.invalid,1);
  assert.equal(candidate.decisions.total.invalid,1);
  assert.equal(Object.keys(candidate.evidence.teams).length,6);
  assert.equal(Object.keys(candidate.decisions.roles).length,3);
  assert.doesNotMatch(JSON.stringify(report),/127\.0\.0\.1|\/measure|passages|fixture-token/);
  for(fault of ['missing','expensive','replay','refusal','action']){
    const before:number=seen.size;
    await assert.rejects(interactiveComparison(options,plan.review),/stopped at request 1/);
    assert.equal(seen.size,before+1);
  }
});
