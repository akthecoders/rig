import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {channel} from 'node:diagnostics_channel';
import {mkdtempSync,rmSync,readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {newRegistry} from '../src/registry.ts';
import {newWorkspace} from '../src/rpc.ts';
import type {Data} from '../src/contracts.ts';

test('V10 · online-only queue delay stays off RPC, receipts, saved evidence and searches even after regrant',async t=>{
  const dir=mkdtempSync('/tmp/rig-view-'),registry=newRegistry(join(dir,'registry.sqlite'));
  const dispatch=newWorkspace(registry,dir);
  t.after(()=>{dispatch.close();registry.close();rmSync(dir,{recursive:true,force:true})});
  const envelope=(operation:string,input:Data,projectId?:string)=>({version:2,operation,input,projectId,requestId:randomUUID()});
  const {contextId}=await dispatch(envelope('project.list',{}));
  const {projectId,items}=await dispatch(envelope('lab.seed',{contextId,route:'direct'}));
  const request=(op:string,a:Data)=>envelope(op,{contextId,...a},projectId);
  async function open({workItemId,taskId}:Data){
    const {sessionId}=await dispatch(request('session.open',{workItemId,taskId}));
    return {workItemId,taskId,sessionId};
  }
  const feature=await open(items[0]),incident=await open(items[1]);
  const read=(revision='1',session=incident)=>request('lab.transientMetric',{...session,expectedRevision:revision});
  const count=()=>registry.db.prepare('SELECT count(*) AS n FROM local_receipts').get()?.n;
  const before=count();
  await assert.rejects(dispatch(read()),{status:400});
  await assert.rejects(dispatch.transient(read('1',feature)),{status:404});
  await assert.rejects(dispatch.transient(request('lab.read',{...incident,case:'incident'})),{status:404});
  const v=await dispatch.transient(read());
  assert.equal(v.metricMs,1387);
  assert.deepEqual(v.managedView,{contextId,scopeId:projectId,incarnation:projectId,visibilityVersion:'1',
    generation:'1',policyVersion:'1',validForMs:1200});
  assert.equal(count(),before);
  const access=(revision:number,enabled:boolean)=>dispatch(request('lab.access',{enabled,expectedRevision:String(revision)}));
  await access(1,false);
  await assert.rejects(dispatch.transient(read()),{code:'ACCESS_DENIED'});
  await access(2,true);
  await assert.rejects(dispatch.transient(read()),{code:'STALE_REVISION'});

  // Withdraw on a real, paginated HTTP read. Even an immediate regrant
  // must invalidate the suspended request before any data is displayed.
  const http=channel('http.server.request.start');
  let revoked:Promise<Data>|undefined;
  const interrupt=()=>{revoked??=access(3,false).then(()=>access(4,true))};
  http.subscribe(interrupt);
  try{
    await assert.rejects(dispatch.transient(read('3')),{code:'STALE_REVISION'});
    assert.ok(revoked);
    await revoked;
  }finally{http.unsubscribe(interrupt)}
  const ordinary=await dispatch(request('lab.read',{...incident,case:'incident'}));
  const search=await dispatch(request('knowledge.search',{dataset:'relay',query:'private-queue'}));
  const hidden=/private-queue|queue\.delay|"metricMs"\s*:\s*1387/;
  assert.doesNotMatch(JSON.stringify([ordinary,search]),hidden);
  for(const name of readdirSync(dir).filter(p=>p.startsWith('registry.sqlite'))){
    assert.doesNotMatch(readFileSync(join(dir,name),'latin1'),hidden);
  }
});
