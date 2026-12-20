import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,readdirSync,readFileSync,realpathSync,renameSync,rmSync} from 'node:fs';
import {request} from 'node:http';
import {dirname,join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';
import type {Data} from '../src/contracts.ts';

const unseen='UnstoredQueryMarker';
const hidden={code:'NOT_AVAILABLE'};
async function profile(t:TestContext){
  const home=mkdtempSync(join(realpathSync('/tmp'),'rig-find-'));
  const socketPath=join(home,'local.sock');
  const child=spawn(process.execPath,[fileURLToPath(new URL('../src/daemon.ts',import.meta.url))],{
    cwd:home,stdio:['ignore','pipe','ignore'],env:{HOME:home,TMPDIR:home,HARNESS_HOME:home,
      PATH:dirname(process.execPath)+':/usr/bin:/bin',
      // Allows a synthetic local share declaration. No sync or network request.
      HARNESS_SYNC_URL:'http://127.0.0.1:1',HARNESS_SYNC_TOKEN:randomUUID()}});
  const closed=once(child,'exit');
  t.after(async()=>{
    try{
      child.kill('SIGTERM');await closed;
      for(const entry of readdirSync(home,{withFileTypes:true}))if(entry.isFile())
        assert.ok(!readFileSync(join(home,entry.name)).includes(unseen));
    }finally{rmSync(home,{recursive:true,force:true})}
  });
  const [ready]=await Promise.race([once(child.stdout,'data'),closed]);
  assert.ok(String(ready).includes('registry ready'));
  function send(path:string,payload:Data):Promise<Data>{
    return new Promise((resolve,reject)=>{
      const req=request({path,method:'POST',socketPath,agent:false,headers:{'Content-Type':'application/json'},
        signal:AbortSignal.timeout(5000)},res=>{
        const chunks:Buffer[]=[];
        res.on('data',chunk=>chunks.push(chunk)).on('error',reject).on('end',()=>{
          try{
            const result=JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if(path==='/v1/registry'){assert.equal(res.statusCode,200);resolve(result);return}
            assert.equal(result.requestId,payload.requestId);
            if(!result.ok)reject(Object.assign(Error('RPC rejected'),{code:result.error.code}));
            else resolve(result.result);
          }catch(e){reject(e)}
        });
      });
      req.on('error',reject);req.end(JSON.stringify(payload));
    });
  }
  const rpc=(operation:string,input:Data,projectId?:string)=>
    send('/v2/rpc',{version:2,operation,input,projectId,requestId:randomUUID()});
  const {contextId}=await rpc('project.list',{});
  const project=(p?:string)=>(op:string,input:Data={})=>rpc(op,{contextId,...input},p);
  return {home,send,project,contextId};
}

test('knowledge.local ranks current heads only, keeps private boundaries and never records queries',async t=>{
  const first=await profile(t),second=await profile(t);
  const base=first.project();
  const {projectId,items:[work]}=await base('lab.seed',{route:'direct'});
  const call=first.project(projectId);
  const search=(query:string)=>call('knowledge.local',{query});
  const task={workItemId:work.workItemId,taskId:work.taskId};
  const {sessionId}=await call('session.open',task);
  const ctx={...task,sessionId};
  async function save(nextStep:string,expectedRevision:string){
    const draft=await call('work.saveDraft',{...ctx,expectedRevision:'0',baseRevision:expectedRevision,patch:{nextStep}});
    await call('work.save',{...ctx,expectedRevision,draftId:draft.draftId,draftRevision:draft.revision});
  }
  const create=(title:string)=>call('document.create',{...ctx,title,expectedRevision:'0'});
  async function edit(documentId:string,title:string,expectedRevision:string,text:string,evidenceIds?:string[]){
    const draft=await call('document.saveDraft',{...ctx,documentId,title,expectedRevision:'0',baseRevision:expectedRevision,
      blocks:[{type:'paragraph',text},{type:'code',text:'CodeSentinel'}],evidenceIds});
    await call('document.save',{...ctx,documentId,expectedRevision,draftId:draft.draftId,draftRevision:draft.revision});
  }
  await save('Guard duplicate parcel scans.','0');
  const {documentId}=await create('Delivery design');
  await edit(documentId,'Delivery design','1','Avoid duplicate delivery, even after a retry.');
  const prefix=await create('Duplicate deliveries');
  const events=await call('events.read');
  const result=await search('duplicate delivery');
  assert.equal(result.projectId,projectId);
  assert.deepEqual(result.results.map((r:Data)=>[r.kind,r.match,r.revision,r.documentId]),
    [['document','phrase','2',documentId]]);
  assert.equal((await search('delivery duplicate')).results[0].match,'terms');
  assert.equal((await search('DUPLICATE deliv')).results[0].documentId,prefix.documentId);
  assert.equal((await search('DUPLICATE deliv')).results[0].match,'prefix');
  assert.equal((await search('parcel scans')).results[0].taskId,task.taskId);
  assert.deepEqual((await search('CodeSentinel')).results,[]);
  assert.deepEqual((await search(unseen)).results,[]);
  assert.deepEqual(await call('events.read'),events);
  const empty=async(query:string)=>assert.deepEqual((await search(query)).results,[]);
  for(const query of ['', '*', 'x'.repeat(121), 'a b c d e f g h i'])
    await assert.rejects(search(query),{code:'INVALID_REQUEST'});
  await assert.rejects(call('knowledge.local',{query:'delivery',limit:100}),{code:'INVALID_REQUEST'});
  await assert.rejects(base('knowledge.local',{query:'delivery'}),hidden);
  const other=await base('lab.seed',{route:'current'});
  assert.deepEqual((await first.project(other.projectId)('knowledge.local',{query:'delivery'})).results,[]);
  await assert.rejects(second.project(projectId)('knowledge.local',{query:'delivery'}),hidden);
  await assert.rejects(call('knowledge.local',{query:'delivery',contextId:second.contextId}),{code:'INVALID_CONTEXT'});

  await save('Use a stable event ID.','1');
  await empty('parcel scans');
  await edit(documentId,'Updated design','2','Replay after expiry. Café 東京.');
  await empty('Avoid duplicate');
  const hit=(await search('CAFE\u0301 東京')).results[0];
  assert.equal(hit.revision,'3');
  assert.equal(hit.title,'Updated design');
  await call('work.saveDraft',{...ctx,expectedRevision:'0',baseRevision:'2',patch:{nextStep:'UnsentSentinel'}});
  await call('document.saveDraft',{...ctx,documentId,title:'UnsentSentinel',expectedRevision:'0',baseRevision:'3',blocks:[]});
  await call('thread.create',{...ctx,documentId,expectedRevision:'3',expectedThreadRevision:'0',anchor:{},message:'ThreadSentinel'});
  await empty('UnsentSentinel');await empty('ThreadSentinel');
  const risky=await create('SensitiveSentinel');
  await edit(risky.documentId,'SensitiveSentinel','1','Internal API_KEY=ImaginaryValue');
  await empty('SensitiveSentinel');await empty('ImaginaryValue');
  const {observations}=await call('lab.read',{...ctx,case:'feature'});
  const linked=await create('RestrictedSentinel');
  await edit(linked.documentId,'RestrictedSentinel','1','BoundSentinel',[observations[0].evidenceId]);
  await empty('RestrictedSentinel');await empty('BoundSentinel');
  await call('lab.access',{expectedRevision:'1',enabled:false});
  await assert.rejects(search('Replay'),{code:'ACCESS_DENIED'});
  await call('lab.access',{expectedRevision:'2',enabled:true});
  await empty('RestrictedSentinel');
  assert.equal((await search('Replay')).results[0].documentId,documentId);
  for(let i=0;i<9;i++)await create('Batch verification '+i);
  const limited=await search('Batch verification');
  assert.equal(limited.results.length,8);
  assert.equal(limited.truncated,true);
  assert.deepEqual(await search('Batch verification'),limited);
  const info=await call('project.get');
  await call('project.archive',{expectedRevision:info.localRevision,authority:'local'});
  await assert.rejects(search('Replay'),hidden);

  const root=mkdtempSync(join(first.home,'checkout-'));
  const local=await base('project.add',{root,name:'Owner only'});
  const owned=first.project(local.id);
  const find=()=>owned('knowledge.local',{query:'Parcel'});
  const item=await owned('work.create',{title:'Parcel service',kind:'feature'});
  const {taskId}=await owned('task.create',{workItemId:item.workItemId,expectedRevision:'1',objective:'Shipment',target:'checkout'});
  const session=await owned('session.open',{workItemId:item.workItemId,taskId});
  await owned('document.create',{workItemId:item.workItemId,taskId,sessionId:session.sessionId,title:'Parcel handoff',expectedRevision:'0'});
  assert.equal((await find()).results[0].taskId,taskId);
  renameSync(root,root+'-moved');
  await assert.rejects(find(),hidden);
  renameSync(root+'-moved',root);
  await first.send('/v1/registry',{op:'share',id:local.id,revision:Number(local.localRevision),name:'Fictional alias'});
  await assert.rejects(find(),hidden);
});
