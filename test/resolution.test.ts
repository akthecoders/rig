import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync, readdirSync, readFileSync, rmSync} from 'node:fs';
import {createServer, request} from 'node:http';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {FixtureLedger} from '../server/ledger.ts';
import {Denied, type Identity} from '../server/team-access.ts';
import {fresh, versions, type Store} from '../server/team-state.ts';
import {teamFixture} from '../server/teams.ts';
import type {Data} from '../src/contracts.ts';

test('Private resolver pages expire, reauthorize at delivery and stay out of the local journal',async()=>{
  const dir=mkdtempSync('/tmp/rig-resolution-');
  const token=randomUUID(),orgId=randomUUID(),projectId=randomUUID(),hidden=randomUUID();
  let now=Date.now();
  const clock=()=>now;
  const actor:Identity={orgId,principalId:randomUUID(),deviceId:randomUUID(),active:true,
    expiresAt:now+300000,credentialVersion:'1',visibilityVersion:'1',policyVersion:'1',
    roles:{[projectId]:['resolve'],[hidden]:['view']}};
  const ledger=new FixtureLedger(':memory:',clock);
  const state=fresh(orgId,ledger.epoch(orgId));
  // Recovery retained only these intents. No surviving task or project is required.
  const expected=Array.from({length:7},(_,i)=>{
    const actionId=randomUUID(),project=i===6?hidden:projectId;
    state.actions[actionId]={state:'needs_reconciliation',revision:'3',item:{
      orgId,projectId:project,actionId,taskId:randomUUID(),attemptId:randomUUID(),generation:'1',
      brokerInstanceId:randomUUID(),incarnation:state.incarnation,targetKey:'fixture-origin/'+orgId+'/ledger/lab',
      expectedTargetVersion:'0',deadline:now-1,requestDigest:randomUUID(),manifestDigest:randomUUID()}};
    return {projectId:project,actionId,revision:'3',lifecycle:'retained'};
  }).slice(0,6).sort((a,b)=>a.actionId.localeCompare(b.actionId));

  let between:(()=>void)|undefined;
  let materializing=false,authorized=true,calls=0,delay=0;
  let writes=0,dropReply=false;
  const store:Store={async mutate(org,epoch,write){
    assert.equal(org,orgId);
    assert.equal(epoch,state.incarnation);
    const result=write(state);
    if(materializing&&between){
      const change=between;
      between=undefined;
      change(); // The second transaction must notice before delivering the page.
    }
    return result;
  }};
  const service=teamFixture({store,ledger,actors:[actor],clock});
  const failures:string[]=[],snapshots=new Set<string>();
  const server=createServer(async(req,res)=>{
    calls++;
    let requestId:string|undefined;
    try{
      const chunks:Buffer[]=[];
      for await(const chunk of req)chunks.push(chunk);
      const body=JSON.parse(Buffer.concat(chunks).toString());
      requestId=body.requestId;
      if(!authorized||req.headers.authorization!=='Bearer '+token)throw new Denied('UNAUTHENTICATED',401);
      assert.equal(req.method,'POST');
      assert.ok(req.url&&(req.url==='/v2/sync/open'||req.url==='/v2/sync/resolutions'||
        /^\/v2\/projects\/[a-f0-9-]{36}\/actions\/(status|resolve)$/.test(req.url)));
      materializing=req.url==='/v2/sync/resolutions';
      const writing=req.url.endsWith('/actions/resolve');
      if(writing)writes++;
      const result=await service.execute(actor,req.url.slice(4),body);
      if(writing&&dropReply){
        dropReply=false;
        res.destroy(); // The server committed, but the daemon received no receipt.
        return;
      }
      if(materializing){
        snapshots.add(String(result.snapshotId));
        if(delay)await sleep(delay);
      }
      res.end(JSON.stringify({version:2,requestId,ok:true,result}));
    }catch(error){
      const code=error instanceof Denied?error.message:'UNEXPECTED';
      failures.push(code);
      res.statusCode=error instanceof Denied?error.status:500;
      res.end(JSON.stringify({version:2,requestId,ok:false,error:{code,retryable:false}}));
    }finally{materializing=false}
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const address=server.address();
  assert.ok(address&&typeof address==='object');
  const child=spawn(process.execPath,[fileURLToPath(new URL('../src/daemon.ts',import.meta.url))],{
    cwd:dir,env:{HOME:dir,HARNESS_HOME:dir,HARNESS_TEAM_URL:'http://127.0.0.1:'+address.port,
      HARNESS_TEAM_TOKEN:token},stdio:['ignore','pipe','pipe']});
  const exited=once(child,'exit');
  const stop=async()=>{
    if(child.exitCode===null&&child.signalCode===null)child.kill();
    await exited;
  };
  const logs:Buffer[]=[];
  child.stdout.on('data',chunk=>logs.push(chunk));
  child.stderr.on('data',chunk=>logs.push(chunk));

  async function call(path:string,operation:string,input:Data={},status=200,scope?:string){
    const requestId=randomUUID();
    const raw=JSON.stringify({version:2,requestId,operation,input,projectId:scope});
    const response=await new Promise<{status?:number;cache?:string;body:Data}>((resolve,reject)=>{
      const req=request({socketPath:join(dir,'local.sock'),agent:false,path,method:'POST',
        signal:AbortSignal.timeout(6000),headers:{'Content-Type':'application/json'}},res=>{
        const chunks:Buffer[]=[];
        res.on('data',chunk=>chunks.push(chunk));
        res.on('error',reject);
        res.on('end',()=>{
          try{resolve({status:res.statusCode,cache:res.headers['cache-control'],body:JSON.parse(Buffer.concat(chunks).toString())})}
          catch(error){reject(error)}
        });
      });
      req.on('error',reject);
      req.end(raw);
    });
    assert.equal(response.status,status);
    const {body}=response;
    assert.equal(body.requestId,requestId);
    assert.equal(body.ok,status===200);
    if(!body.ok){
      assert.equal(body.result,undefined);
      assert.ok(!JSON.stringify(body).includes(projectId));
      return body.error;
    }
    if(path==='/v2/view'||path==='/v2/resolution')assert.equal(response.cache,'no-store');
    return body.result;
  }

  try{
    await Promise.race([once(child.stdout,'data',{signal:AbortSignal.timeout(10000)}),
      exited.then(()=>{throw Error('Daemon stopped before listening')})]);
    const {contextId}=await call('/v2/rpc','project.list');
    const operation='team.resolutions';
    const view=(input:Data={},status=200)=>call('/v2/view',operation,{contextId,...input},status);
    const inbox=()=>call('/v2/rpc','inbox.list',{contextId});
    assert.deepEqual(await inbox(),{items:[],resolutionView:operation});
    await call('/v2/rpc',operation,{contextId},400);
    assert.equal((await view({contextId:randomUUID()},401)).code,'INVALID_CONTEXT');
    await call('/v2/view',operation,{contextId},404,projectId);
    await view({cursor:'bad'},404);
    await view({check:false},404);
    await view({check:true,cursor:randomUUID()},404);
    assert.equal(calls,0);

    const first=await view();
    const {scopeId}=first.managedView;
    assert.match(scopeId,/^[a-f0-9-]{36}$/);
    const managedView={contextId,scopeId,...versions(state,actor),generation:'1',validForMs:12000};
    assert.equal(typeof first.nextCursor,'string');
    assert.deepEqual(first,{synthetic:true,cases:expected.slice(0,5),nextCursor:first.nextCursor,managedView});
    assert.deepEqual(await view({cursor:first.nextCursor}),{synthetic:true,cases:expected.slice(5),managedView});
    assert.deepEqual(await view({check:true}),{synthetic:true,cases:[],managedView});
    await view({cursor:randomUUID()},404);
    now+=61000;
    await view({cursor:first.nextCursor},404);
    assert.equal(failures.at(-1),'RESYNC_REQUIRED');
    const prior=await view();

    between=()=>{state.actions[expected[0].actionId].revision='4'};
    await view({},404);
    assert.equal(between,undefined);
    assert.equal(failures.at(-1),'RESYNC_REQUIRED');
    await view({cursor:prior.nextCursor},404);
    const refreshed=await view({check:true});
    assert.deepEqual(refreshed,{synthetic:true,cases:[],managedView:{...managedView,generation:'2'}});
    between=()=>{actor.roles![projectId]=[]};
    await view({},404);
    assert.equal(failures.at(-1),'RESYNC_REQUIRED');
    assert.deepEqual(await view(),{synthetic:true,cases:[],managedView:{...managedView,generation:'3'}});
    actor.roles![projectId]=['resolve'];
    authorized=false;
    await view({check:true},404);
    assert.equal(failures.at(-1),'UNAUTHENTICATED');
    const before=calls;
    assert.deepEqual(await inbox(),{items:[],resolutionView:operation});
    assert.equal(calls,before);

    authorized=true;
    const page=await view();
    const {generation}=page.managedView;
    const target=page.cases[0];
    const {actionId,revision}=target;
    const item=state.actions[actionId].item;
    const detailInput={contextId,projectId,actionId,revision,generation};
    const detail=(input:Data=detailInput,status=200)=>call('/v2/view','team.resolutionDetail',input,status);
    const confirm=(decisionId:string,extra:Data={})=>({contextId,decisionId,confirm:true,...extra});
    const decide=(decisionId:string,status=200,extra:Data={})=>
      call('/v2/resolution','team.resolve',confirm(decisionId,extra),status);
    const other=Object.values(state.actions).find(a=>a.item.projectId===hidden)!.item;
    await call('/v2/rpc','team.resolutionDetail',detailInput,400);
    await detail({...detailInput,actionId:randomUUID()},404);
    await detail({...detailInput,projectId:hidden,actionId:other.actionId,revision:'3'},404);
    await detail({...detailInput,revision:'1'},404);
    await detail({...detailInput,generation:first.managedView.generation},404);
    const receipt={projectId,actionId,revision,taskId:item.taskId};
    const noProof=await detail();
    assert.deepEqual(noProof.detail,receipt);
    assert.equal(noProof.decisionId,undefined);
    assert.equal(noProof.managedView.generation,generation);
    const proof=ledger.fence(item);
    assert.equal(proof.outcome,'not_applied');
    assert.equal(proof.revision,'0');
    const decisions:string[]=[];
    async function review(input=detailInput){
      const inspected=await detail(input);
      assert.equal(inspected.synthetic,true);
      assert.equal(inspected.managedView.generation,input.generation);
      assert.equal(inspected.managedView.contextId,contextId);
      assert.ok(inspected.managedView.validForMs>0&&inspected.managedView.validForMs<=12000);
      assert.equal(typeof inspected.decisionId,'string');
      assert.ok(!decisions.includes(inspected.decisionId));
      decisions.push(inspected.decisionId);
      return inspected;
    }
    const reviewed=await review();
    assert.deepEqual(reviewed.detail,{...receipt,proof});
    await call('/v2/rpc','team.resolve',confirm(reviewed.decisionId),400);
    await call('/v2/view','team.resolve',confirm(reviewed.decisionId),404);
    const otherContext=await call('/v2/rpc','project.list');
    await decide(reviewed.decisionId,404,{contextId:otherContext.contextId});
    await decide(randomUUID(),404);
    await decide(reviewed.decisionId,400,{outcome:'applied'});
    await decide(reviewed.decisionId,404,{confirm:false});
    // A failed access check destroys the review, even if a credential
    // works again with exactly the same nominal policy and scope.
    authorized=false;
    await view({check:true},404);
    authorized=true;
    await decide(reviewed.decisionId,404);
    await detail(detailInput,404);
    await view();
    const old=await review();
    const freshDecision=await review();
    await decide(old.decisionId,404);
    assert.equal(writes,0);
    assert.equal(state.actions[actionId].state,'needs_reconciliation');
    assert.deepEqual(await decide(freshDecision.decisionId),{resolved:true});
    await decide(freshDecision.decisionId,404);
    assert.equal(writes,1);
    assert.equal(state.actions[actionId].state,'not_applied');
    assert.deepEqual(state.actions[actionId].proof,proof);

    const remaining=await view();
    assert.notEqual(remaining.managedView.generation,generation);
    assert.equal(remaining.cases.length,5);
    assert.ok(!remaining.cases.some((row:Data)=>row.actionId===actionId));
    const otherCase=remaining.cases[0];
    const second=state.actions[otherCase.actionId].item;
    const secondProof=ledger.fence(second);
    const pending=await review({...detailInput,actionId:second.actionId,revision:otherCase.revision,
      generation:remaining.managedView.generation});
    dropReply=true;
    assert.equal((await decide(pending.decisionId,409)).code,'OUTCOME_UNKNOWN');
    assert.equal(dropReply,false);
    assert.equal(state.actions[second.actionId].state,'not_applied');
    await decide(pending.decisionId,404);
    assert.equal(writes,2);
    const afterLoss=await view();
    assert.equal(afterLoss.cases.length,4);

    now=actor.expiresAt-3000;
    assert.equal((await view()).managedView.validForMs,3000);
    // Keep the synthetic server clock fixed so only the daemon's decision
    // lifetime expires. An old confirmation must never reach the service.
    const last=afterLoss.cases[0],third=state.actions[last.actionId].item;
    const finalProof=ledger.fence(third);
    now=actor.expiresAt-750;
    const expiring=await review({...detailInput,actionId:third.actionId,revision:last.revision,
      generation:afterLoss.managedView.generation});
    assert.equal(expiring.managedView.validForMs,750);
    const beforeExpiry=calls;
    await sleep(760);
    await decide(expiring.decisionId,404);
    assert.equal(calls,beforeExpiry);
    assert.equal(state.actions[third.actionId].state,'needs_reconciliation');
    now=actor.expiresAt-15;
    delay=35;
    assert.equal((await view({},409)).code,'STALE_REVISION');
    now=actor.expiresAt;
    await view({},404);
    assert.equal(failures.at(-1),'UNAUTHENTICATED');
    assert.ok(!failures.includes('UNEXPECTED'));

    const forbidden=[token,orgId,actor.principalId,actor.deviceId,projectId,hidden,state.incarnation,scopeId,
      item.taskId,second.taskId,third.taskId,proof.evidenceId,secondProof.evidenceId,finalProof.evidenceId,...decisions,
      ...Object.keys(state.actions),...Object.keys(state.cursors),...snapshots];
    const inspect=()=>{
      const buffers=[Buffer.concat(logs)];
      for(const file of readdirSync(dir,{recursive:true,withFileTypes:true})){
        if(file.isFile())buffers.push(readFileSync(join(file.parentPath,file.name)));
      }
      for(const bytes of buffers)for(const marker of forbidden){
        assert.ok(!bytes.includes(marker),'Private resolver data leaked into logs or the device store');
      }
    };
    inspect(); // Include active SQLite sidecars before checkpoint and shutdown.
    await stop();
    inspect();
  }finally{
    await stop();
    server.closeAllConnections();
    server.close();
    ledger.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
