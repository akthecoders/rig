import assert from 'node:assert/strict';
import {test} from 'node:test';
import {once} from 'node:events';
import {createServer,request} from 'node:http';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import type {Data} from '../src/contracts.ts';

// Exercise actual daemon handoffs. Only the two fixed loopback responses are
// simulated. The caller never supplies a provider token from the environment.
test('a checkpoint and a source fragment stay bound across delayed model handoffs',{timeout:30000},async t=>{
  const ledger:Data[]=[];
  let entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const provider=createServer(async(req,res)=>{
    const bytes:Buffer[]=[];
    for await(const part of req)bytes.push(part);
    const body=JSON.parse(Buffer.concat(bytes).toString('utf8'));
    ledger.push(body);
    if(body.model==='first'){
      entered.resolve();
      await release.promise;
      res.writeHead(503).end();return;
    }
    const text=body.model==='writer'?JSON.stringify({edits:[{slot:1,text:'quota=2\n'}]}):'Reviewed.';
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({text}));
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  const addr=provider.address();assert.ok(addr&&typeof addr!=='string');
  const dir=mkdtempSync(join(tmpdir(),'rig-bound-')),socketPath=join(dir,'local.sock');
  const child=spawn(process.execPath,[fileURLToPath(new URL('../src/daemon.ts',import.meta.url))],
    {cwd:dir,stdio:'ignore',env:{HARNESS_HOME:dir,PATH:process.env.PATH,HOME:dir}});
  t.after(async()=>{
    release.resolve();provider.closeAllConnections();provider.close();
    if(child.exitCode===null&&child.signalCode===null){
      const done=once(child,'exit');
      const timer=setTimeout(()=>child.kill('SIGKILL'),3000);
      child.kill('SIGTERM');
      try{await done}finally{clearTimeout(timer)}
    }
    rmSync(dir,{recursive:true,force:true});
  });
  for(let i=0;i<200&&!existsSync(socketPath)&&child.exitCode===null;i++)await delay(20);
  assert.ok(existsSync(socketPath));
  function post(route:string,input:Data={},revision?:string){
    const body=JSON.stringify(input);
    return new Promise<Data>((resolve,reject)=>{
      const req=request({socketPath,method:'POST',path:'/v2/'+route,signal:AbortSignal.timeout(7000),agent:false,
        headers:{'content-type':'application/json','content-length':Buffer.byteLength(body),...(revision&&{'x-rig-revision':revision})}},res=>{
        let raw='';
        res.setEncoding('utf8').on('data',chunk=>raw+=chunk);
        res.on('error',reject);
        res.on('end',()=>{
          if(res.statusCode!==200)return reject(Error('Rejected '+res.statusCode+' '+(input.operation??route)));
          try{resolve(JSON.parse(raw))}catch{reject(Error('Invalid response'))}
        });
      });
      req.on('error',reject);req.end(body);
    });
  }
  const rpc=async(operation:string,input:Data={},projectId?:string)=>{
    const value=await post('rpc',{operation,version:2,requestId:randomUUID(),input,projectId});
    if(!value.ok)throw Error('Rejected '+operation);
    return value.result;
  };
  const {contextId}=await rpc('project.list');
  const {id}=await rpc('project.add',{contextId,name:'Delivery',root:mkdtempSync(join(dir,'delivery-'))});
  const call=(op:string,fields:Data)=>rpc(op,{contextId,...fields},id);
  const {workItemId}=await call('work.create',{title:'Investigate batch sizing',kind:'feature'});
  const {taskId}=await call('task.create',{workItemId,expectedRevision:'1',target:'checkout',objective:'Explain queue pressure'});
  const {sessionId}=await call('session.open',{workItemId,taskId});
  const focus={workItemId,taskId,sessionId};
  const {config,revision}=await post('voice/settings');
  const gateway={id:'lab',url:'http://127.0.0.1:'+addr.port+'/lab',label:'Test provider',kind:'gateway'};
  await post('voice/configure',{revision,config:{...config,providers:[gateway],routes:{...config.routes,
    chat:{provider:'lab',model:'first'},code:{provider:'lab',model:'writer'}},fallbacks:{chat:{provider:'lab',model:'second'}}},
    active:['lab'],tokens:{lab:'synthetic'}});
  const {revision:routeRevision}=await post('voice/status');
  const text='How do I design a retry loop?';
  const question=async(checkpointRevision:string)=>{
    const result=await call('assistant.route',{focus:{...focus,projectId:id},surface:'web',text});
    assert.equal(result.chat,'question');
    assert.equal(result.status,'unavailable');
    return {text,history:[],context:'',checkpoint:{contextId,turnId:result.turnId,checkpointRevision}};
  };
  const ask=(body:Data)=>post('voice/ask',body,routeRevision);
  const first=await question('0');
  const draft=await call('work.saveDraft',{...focus,expectedRevision:'0',baseRevision:'0',patch:{nextStep:'Collect five samples'}});
  const pending=assert.rejects(ask(first),/Rejected/);
  await Promise.race([entered.promise,delay(2500,undefined,{ref:false})]);
  assert.equal(ledger.length,1);
  assert.match(ledger[0].input.system,/Explain queue pressure/);
  assert.doesNotMatch(JSON.stringify(ledger),/Collect five samples|sessionId|checkpointRevision|turnId/);
  await call('work.save',{...focus,expectedRevision:'0',draftId:draft.draftId,draftRevision:draft.revision});
  release.resolve();
  await pending;
  assert.equal(ledger.length,1);
  await assert.rejects(ask(first),/Rejected/);
  const stable=await question('1');
  await assert.rejects(ask({...stable,context:'other context'}),/Rejected/);
  await assert.rejects(ask({...stable,text:'other question'}),/Rejected/);
  assert.equal(ledger.length,1);
  const answer=await ask(stable);
  assert.equal(answer.usedFallback,true);
  assert.equal(answer.model,'second');
  assert.deepEqual(ledger.map(row=>row.model),['first','first','second']);
  assert.match(ledger[2].input.system,/Collect five samples/);
  await assert.rejects(ask(stable),/Rejected/);
  assert.equal(ledger.length,3);
  const before='privateLabel='+'a'.repeat(7000)+'\r\nquota=1\r\nquota=1\r\nlast=private';
  const {fileId}=await call('file.import',{...focus,name:'unit/limits.py',kind:'source',text:before});
  const key={...focus,expectedTaskRevision:'1',fileIds:[fileId],instruction:'Set the limit to two.'};
  const choose=(line:number)=>({version:1,ranges:[{fileId,startLine:line,endLine:line}]});
  assert.equal((await call('delivery.changeOpen',key)).modelRequest,undefined);
  const selected={...key,focus:choose(3)};
  const {basis,modelRequest,sendKey}=await call('delivery.changeOpen',{...selected,routeRevision});
  assert.equal(modelRequest.format,'regions-v1');
  assert.deepEqual(JSON.parse(modelRequest.context).targets,[{slot:1,kind:'source',language:'python',text:'quota=1\r\n'}]);
  const send={...selected,basis,routeRevision,sendKey};
  await assert.rejects(call('delivery.changeSuggest',{...send,focus:choose(2)}));
  assert.equal(ledger.length,3);
  const preview=await call('delivery.changeSuggest',send);
  assert.equal(ledger.length,4);
  assert.equal(ledger.at(-1)!.model,'writer');
  assert.doesNotMatch(JSON.stringify(ledger.at(-1)),/privateLabel|last=private|limits\.py|startLine|fileId/);
  assert.match(ledger.at(-1)!.input.text,/python/);
  assert.deepEqual(preview.focus,choose(3));
  assert.equal(preview.files[0].text,before.replace('quota=1\r\nlast','quota=2\r\nlast'));
  assert.equal((await call('file.open',{...focus,fileId})).text,before);
  await assert.rejects(call('delivery.changeSuggest',send));
  const save={...selected,basis,previewDigest:preview.previewDigest,edits:[{fileId,text:preview.files[0].text}]};
  await assert.rejects(call('delivery.changeSave',{...save,edits:[{fileId,text:preview.files[0].text+'!'}]}));
  assert.equal((await call('delivery.changeSave',save)).status,'saved');
  assert.equal((await call('file.open',{...focus,fileId})).text,preview.files[0].text);
  assert.equal(ledger.length,4);
});
