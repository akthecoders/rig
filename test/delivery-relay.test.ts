import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {digest,type Data} from '../src/contracts.ts';
import {comparePullObservation,type PullBasis} from '../src/delivery/pull-observation.ts';
import {readPullObservation,readDirect} from '../src/direct/index.ts';
import {readBranchPolicyObservation,branchPolicyTarget} from '../src/direct/branch-policy.ts';
import {readActionsObservation,actionsTarget,type ActionsBasis} from '../src/direct/actions.ts';
import {pairProviderRelay,relayBytes} from '../src/direct/relay.ts';
import {startProviderRelay} from '../src/provider-relay/index.ts';
import {policy,ProviderRateLimit} from '../src/provider-relay/service.ts';
import {githubProtectionRevision} from '../src/provider-relay/github-delivery.ts';
import {previewEnrollment} from '../src/provider-relay/enrollment.ts';

test('one paired delivery compares GitHub PR, branch and workflow evidence with disjoint narrative consent',async t=>{
  const context={organization:'sample',subject:'engineer',revision:'1',session:'test',expiresAt:Date.now()+120000};
  const bearer=randomBytes(32).toString('hex'),projectId=randomUUID();
  const delivery={repository:'acme/demo',accountId:'7',repoId:'11',base:'main',head:'expand',
    pullRequestId:'15',recordId:'44',run:{runId:'21',workflowId:'9'}};
  const {repository,base,head}=delivery;
  const title='Extend due dates',body='Selected private review text.';
  const checks={strict:true,contexts:['size'],checks:[{context:'size',app_id:12}]};
  const target={provider:'github',repository,accountId:'7',repoId:'11',base,head,pullRequestId:'15',
    baseDigest:digest('base'),headDigest:digest('head'),baseCommit:'a'.repeat(40),headCommit:'b'.repeat(40),
    protectionRevision:githubProtectionRevision(checks)};
  const source=()=>({fileId:randomUUID(),source:{evidenceId:randomUUID(),routeId:randomUUID(),revision:'1',grantId:randomUUID(),grantRevision:'1'}});
  const now=Date.now(),when=(ms:number)=>new Date(now-ms).toISOString();
  const basis:PullBasis={citations:{policy:source(),pipeline:source()},target,pin:digest(target),
    titleDigest:digest(title),bodyDigest:digest(body),evidenceAt:now-100,ciStatus:'reported_pass',recordId:'44',requiredChecks:['size']};
  const tasks:ActionsBasis={...basis,snapshot:{runId:'21',workflowId:'9',attempt:1,created:now-9000,start:now-8000,updated:now-2000,
    status:'completed',conclusion:'success',jobs:1,observedAt:now-500,pathPin:undefined,runNumber:undefined}};
  const root='/repos/'+repository,api='https://api.github.com'+root;
  const repo={id:11,full_name:repository,name:'demo',owner:{id:7,login:'acme'},url:api,private:false,permissions:{pull:true}};
  const side=(ref:string,sha:string)=>({ref,sha,repo});
  const pr={id:44,number:15,base:side(base,target.baseCommit),head:side(head,target.headCommit)};
  const pull={...pr,url:api+'/pulls/15',title,body,draft:false,merged:false,state:'open',closed_at:null,merged_at:null,
    created_at:when(30000),updated_at:when(1000)};
  const run={id:21,workflow_id:9,url:api+'/actions/runs/21',event:'pull_request',run_attempt:1,status:'completed',conclusion:'success',
    head_branch:head,head_sha:target.headCommit,created_at:when(9000),run_started_at:when(8000),updated_at:when(2000),
    repository:repo,head_repository:repo,pull_requests:[pr]};
  const tip=(ref:string,sha:string)=>({ref:'refs/heads/'+ref,url:api+'/git/refs/heads/'+ref,object:{type:'commit',sha,url:api+'/git/commits/'+sha}});
  const rows:Record<string,Data>={
    '':repo,'/pulls/15':pull,'/actions/runs/21':run,
    '/git/ref/heads/main':tip(base,target.baseCommit),'/git/ref/heads/expand':tip(head,target.headCommit),
    '/branches/main/protection':{url:api+'/branches/main/protection',required_status_checks:checks}};
  // Capacity must be shared by the individual requests in a single pull
  // comparison, including both concurrent ref reads.
  let attempts=0,rateLimit=false;
  const start=()=>startProviderRelay({context:()=>context,bearer,policy:{version:1,delivery},
    service:async({path})=>{
      attempts++;
      if(rateLimit&&path.includes('/git/ref/heads/main'))throw new ProviderRateLimit(20);
      return Buffer.from(JSON.stringify(rows[path.slice(root.length)]));
    }});
  const pullComparison=(server:Awaited<ReturnType<typeof start>>)=>fetch(server.url+root+'/pulls/15',
    {headers:{authorization:'Bearer '+bearer,'Rig-Observation':'pull'}});
  const bounded=await start();
  t.after(()=>bounded.close());
  for(let i=0;i<12;i++){
    const response=await pullComparison(bounded);
    assert.equal(response.status,200);
    await response.text();
  }
  assert.equal(attempts,120);
  const exhausted=await pullComparison(bounded);
  assert.equal(exhausted.status,429);
  assert.ok(Number(exhausted.headers.get('retry-after'))>0);
  assert.equal(attempts,120);
  const paused=await start();t.after(()=>paused.close());
  rateLimit=true;
  const limited=await pullComparison(paused);
  assert.equal(limited.status,429);
  assert.ok(Number(limited.headers.get('retry-after'))>=19);
  const charged=attempts;
  rateLimit=false;
  const waiting=await pullComparison(paused);
  assert.equal(waiting.status,429);
  assert.equal(attempts,charged);
  const visits:string[]=[];
  let drifting=false,revoked=false;
  assert.throws(()=>policy({version:1,delivery,records:[{key:'title',provider:'github_pull',project:repository,number:15}]}));
  const preview=previewEnrollment({version:2,action:'preview',context,policy:{version:1,delivery},
    destinations:[{provider:'github_delivery',serverName:'api.github.com',address:'192.0.2.3'}]});
  assert.equal(preview.destinations[0].selections,6);
  const relay=await startProviderRelay({context:()=>context,bearer,policy:{version:1,delivery},
    service:async({provider,path})=>{
      assert.equal(provider,'github_delivery');
      assert.ok(path.startsWith(root));
      visits.push(path);
      const suffix=path.slice(root.length),row=rows[suffix];
      assert.ok(row);
      if(drifting&&suffix==='/git/ref/heads/expand'&&visits.filter(v=>v===path).length>1)
        return Buffer.from(JSON.stringify(tip(head,'c'.repeat(40))));
      return Buffer.from(JSON.stringify(revoked&&!suffix?{...repo,permissions:{pull:false}}:row));
    }});
  t.after(()=>relay.close());
  const {port}=relay;
  t.after(pairProviderRelay({port,projectId,expiresAt:context.expiresAt,bearer},()=>true));
  const signal=new AbortController().signal;
  const row={provider:'github_pull' as const,project:repository,port,number:15};
  await assert.rejects(readPullObservation(row,basis,signal,randomUUID()));
  await assert.rejects(readDirect(row,signal,projectId));
  assert.equal(visits.length,0);
  const read=()=>readPullObservation(row,basis,signal,projectId);
  const match=await read();
  assert.equal(match.status,'reported_match');assert.equal(match.submissionAllowed,false);
  assert.equal(visits.length,10);visits.length=0;
  const bytes=await relayBytes(port,root+'/pulls/15',signal,projectId,'pull');
  assert.ok(!bytes.includes(title)&&!bytes.includes(body));
  const safe=JSON.parse(bytes.toString());
  assert.equal(safe.version,2);
  assert.throws(()=>comparePullObservation(basis,{...safe,pull:{...safe.pull,body}}));
  assert.throws(()=>comparePullObservation(basis,{...safe,pull:{...safe.pull,bodyDigest:'not-a-pin'}}));
  assert.throws(()=>comparePullObservation(basis,{...safe,version:1}));
  assert.equal(comparePullObservation({...basis,titleDigest:digest('other')},safe).status,'edited');
  const impossible=comparePullObservation({...basis,workflowCreatedAt:now-31000},safe);
  assert.equal(impossible.status,'unknown');
  assert.equal(impossible.submissionAllowed,false);
  assert.equal(impossible.retryAllowed,false);
  assert.equal(comparePullObservation({...basis,workflowCreatedAt:now-9000},safe).status,'reported_match');
  assert.equal(comparePullObservation({...basis,target:{...target,protectionRevision:'policy-3'}},safe).status,'protection_changed');
  visits.length=0;
  const branch=await readBranchPolicyObservation(branchPolicyTarget(basis,port),basis,signal,
    (port,path,signal)=>relayBytes(port,path,signal,projectId));
  assert.equal(branch.status,'names_match');assert.equal(branch.effectiveRulesVerified,false);
  assert.equal(visits.length,6);visits.length=0;
  const actions=()=>readActionsObservation(actionsTarget(tasks,port),tasks,signal,projectId);
  assert.equal((await actions()).status,'reported_match');assert.equal(visits.length,4);
  run.workflow_id=10;
  await assert.rejects(actions());
  visits.length=0;drifting=true;
  await assert.rejects(read());
  assert.ok(visits.length<=10);
  drifting=false;revoked=true;visits.length=0;
  await assert.rejects(read());
  assert.deepEqual(visits,[root]);
  revoked=false;
  await assert.rejects(read());
  assert.equal(visits.length,1);
});
