import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {audioReady,voiceReady} from '../scripts/voice.ts';
import type {Data} from '../src/contracts.ts';

// Exercise the daemon's real routes without capturing audio or touching a user profile.
for(const mode of ['--voice','--audio-only'])test(mode+' sends only explicitly authorized Work by voice question text to the connected model',async t=>{
  if(!(mode==='--voice'?voiceReady():audioReady()))return t.skip('Requires the optional pinned Mac voice runtime.');
  const dir=mkdtempSync('/private/tmp/rig-mixed-voice-'),socketPath=join(dir,'local.sock');
  const ledger:Data[]=[];
  let cancellation:ReturnType<typeof Promise.withResolvers<void>>|undefined;
  let received:ReturnType<typeof Promise.withResolvers<void>>|undefined;
  const provider=createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    ledger.push(data);
    if(data.input.text.includes('long response')){
      const cancelled=cancellation!;
      res.once('close',()=>{if(!res.writableEnded)cancelled.resolve()});
      received!.resolve();
      return;
    }
    if(req.url!=='/lab'||req.headers.authorization!=='Bearer synthetic'||data.input.text.includes('fail closed')){
      res.writeHead(503).end();return;
    }
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({
      text:'{"action":"navigate","target":"documents","permit":"fake"}'
    }));
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  const addr=provider.address();assert.ok(addr&&typeof addr!=='string');
  const url='http://127.0.0.1:'+addr.port+'/lab';
  const child=spawn(process.execPath,[fileURLToPath(new URL('../src/daemon.ts',import.meta.url)),mode],
    {cwd:dir,stdio:'ignore',env:{HARNESS_HOME:dir,PATH:process.env.PATH,HOME:process.env.HOME}});
  t.after(async()=>{
    if(child.exitCode===null&&child.signalCode===null){
      const done=once(child,'exit');
      child.kill('SIGTERM');
      const timer=setTimeout(()=>child.kill('SIGKILL'),5000);
      try{await done}finally{clearTimeout(timer)}
    }
    provider.closeAllConnections();provider.close();rmSync(dir,{recursive:true,force:true});
  });
  for(let i=0;i<300&&!existsSync(socketPath)&&child.exitCode===null;i++)await delay(40);
  assert.ok(existsSync(socketPath));
  function post(route:string,input:Data={},signal?:AbortSignal){
    const body=JSON.stringify(input);
    return new Promise<Data>((resolve,reject)=>{
      const req=request({socketPath,method:'POST',path:'/v2/'+route,signal:signal??AbortSignal.timeout(5000),agent:false,
        headers:{'content-type':'application/json','content-length':Buffer.byteLength(body)}},res=>{
        let raw='';
        res.setEncoding('utf8').on('data',part=>raw+=part);
        res.on('error',reject);
        res.on('end',()=>{
          if(res.statusCode!==200)return reject(Error('Rejected '+res.statusCode+' '+(input.operation??route)+' '+JSON.parse(raw).error?.code));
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
  const {projectId}=await rpc('lab.seed',{contextId,route:'mixed'});
  const {config,revision,localRoles}=await post('voice/settings');
  if(mode==='--audio-only'){
    assert.deepEqual(localRoles.sort(),['speak','transcribe']);
    assert.equal(config.controlFallback,false);
    assert.equal(config.routes.code,null);
  }
  const connect=(revision:string,active:boolean,externalAudio=false)=>post('voice/configure',{
    config:{...config,providers:[{id:'lab',url,label:'Test provider',kind:'gateway'}],routes:{...config.routes,
      chat:{provider:'lab',model:'connected-model'},control:null,...(externalAudio?{speak:{provider:'lab',model:'other'}}:{})}},
    revision,active:active?['lab']:[],tokens:active?{lab:'synthetic'}:{}});
  await connect(revision,true);
  const status=await post('voice/status');
  assert.equal(status.talkLocal,false);
  assert.equal(status.audioLocal,true);
  assert.equal(status.speakLocal,true);
  assert.equal(status.workChat.destination,url);
  assert.equal(status.workChat.model,'connected-model');
  const view={contextId,stream:randomUUID(),revision:status.revision,panel:'overview',workspace:true};
  const speak=(text:string,workChatApproval?:string)=>rpc('assistant.drive',{...view,text,workChatApproval},projectId);
  const question='What is the complexity of binary search?';
  await assert.rejects(speak(question));
  await assert.rejects(speak(question,'0'.repeat(64)));
  const ask=(text:string)=>speak(text,status.workChat.approval);
  assert.match((await ask('List tasks')).summary,/webhook|latency/i);
  for(const text of ['What is the repository order for project Orion?', 'Which checks are pending for project Orion?',
    'What is delivery status for project Orion?']){
    const result=await ask(text);
    assert.match(result.summary,/current task|private delivery/i);
    assert.equal(result.workChatAnswer,undefined);
  }
  assert.equal(ledger.length,0);
  const reply=await ask(question);
  assert.equal(reply.workChatAnswer,true);
  assert.match(reply.summary,/navigate/);
  for(const key of ['tab','permit','review','selectProject','selectTask'])assert.equal(reply[key],undefined);
  assert.equal(ledger.length,1);
  assert.equal(ledger[0].model,'connected-model');
  assert.equal(ledger[0].task,'chat');
  assert.deepEqual(Object.keys(ledger[0].input).sort(),['system','text']);
  assert.equal(ledger[0].input.text,question);
  assert.doesNotMatch(JSON.stringify(ledger),/Relay|DEV-284|INC-42|webhook|latency|local\.sock|synthetic/);
  assert.match((await ask('What if providers fail closed?')).summary,/No other model/);
  assert.equal(ledger.length,2);
  for(const reason of ['end','disconnect']){
    cancellation=Promise.withResolvers<void>();
    received=Promise.withResolvers<void>();
    const controller=new AbortController(),stream=randomUUID();
    const pending=post('rpc',{operation:'assistant.drive',version:2,requestId:randomUUID(),projectId,
      input:{...view,stream,text:'What is a long response?',workChatApproval:status.workChat.approval}},controller.signal)
      .then(data=>data.ok,()=>false);
    async function within(p:Promise<void>){
      let timer:ReturnType<typeof setTimeout>|undefined;
      try{await Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('No '+reason+' signal')),2800)})])}
      finally{clearTimeout(timer)}
    }
    try{
      await within(received.promise);
      if(reason==='end')await rpc('assistant.endDrive',{contextId,stream});
      else controller.abort();
      await within(cancellation.promise);
      assert.equal(await pending,false);
    }finally{controller.abort()}
  }
  assert.equal(ledger.length,4);
  await connect(status.revision,false);
  assert.equal((await post('voice/status')).workChat,undefined);
  await assert.rejects(ask(question));
  await connect((await post('voice/status')).revision,true,true);
  const remote=await post('voice/status');
  assert.equal(remote.workChat,undefined);
  assert.equal(remote.audioLocal,false);
  assert.equal(remote.speakLocal,false);
  assert.equal(ledger.length,4);
});

if(process.env.HARNESS_VOICE_TEST==='1')test('local paired coding produces a bounded source proposal and separate advice without human audio',{timeout:90000},async t=>{
  assert.ok(voiceReady(),'Requires the optional pinned on-device runtime.');
  const dir=mkdtempSync('/private/tmp/rig-local-pair-'),socketPath=join(dir,'local.sock');
  const child=spawn(process.execPath,[fileURLToPath(new URL('../src/daemon.ts',import.meta.url)),'--voice'],
    {cwd:dir,stdio:'ignore',env:{HARNESS_HOME:dir,PATH:process.env.PATH,HOME:process.env.HOME}});
  t.after(async()=>{
    if(child.exitCode===null&&child.signalCode===null){
      const done=once(child,'exit');
      child.kill('SIGTERM');
      const timer=setTimeout(()=>child.kill('SIGKILL'),5000);
      try{await done}finally{clearTimeout(timer)}
    }
    rmSync(dir,{recursive:true,force:true});
  });
  for(let i=0;i<300&&!existsSync(socketPath)&&child.exitCode===null;i++)await delay(40);
  assert.ok(existsSync(socketPath));
  function send(route:string,body:Data={}){
    const bytes=Buffer.from(JSON.stringify(body));
    return new Promise<Data>((resolve,reject)=>{
      const req=request({socketPath,agent:false,path:'/v2/voice/'+route,method:'POST',signal:AbortSignal.timeout(65000),
        headers:{'content-type':'application/json','content-length':bytes.length,...(body.revision?{'x-rig-revision':body.revision}:{})}},res=>{
        let data='';
        res.setEncoding('utf8');
        res.on('data',part=>data+=part);
        res.on('error',reject);
        res.on('end',()=>{
          if(res.statusCode!==200)return reject(Error('Failed local model request for '+route+' ('+res.statusCode+')'));
          try{resolve(JSON.parse(data))}catch{reject(Error('Malformed reply'))}
        });
      });
      req.on('error',reject);req.end(bytes);
    });
  }
  const status=await send('status');
  assert.ok(status.code&&status.chat&&status.pairDestination?.includes('Qwen'));
  const result=await send('code',{revision:status.revision,pairVersion:1,context:'export const limit = 4;\n',
    text:'Change the value of limit from 4 to 7. Preserve the export and identifier. Return only the full revised TypeScript file.'});
  assert.ok(typeof result.text==='string'&&/^\s*export const limit\s*=\s*7;?\s*$/.test(result.text),'Unexpected proposed edit.');
  assert.equal(result.review?.mode,'sequential');
  assert.equal(result.review?.version,1);
  assert.ok(result.review.observations?.trim()?.length>10&&result.review.observations.length<=1600);
  assert.equal((await send('status')).revision,status.revision);
});
