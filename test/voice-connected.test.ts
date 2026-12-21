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
  const reader='import {stock} from "./count";export const total:number=stock;';
  let delayCode=false;
  const held=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const chatHeld=Promise.withResolvers<void>(),chatRelease=Promise.withResolvers<void>();
  let cancellation:ReturnType<typeof Promise.withResolvers<void>>|undefined;
  let received:ReturnType<typeof Promise.withResolvers<void>>|undefined;
  const provider=createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    ledger.push(data);
    if(data.model==='waiting'){
      chatHeld.resolve();await chatRelease.promise;
      res.writeHead(503,{'Rig-Model':'canonical','Rig-Deployment-Revision':'blue-1'}).end();return;
    }
    if(data.input.text.includes('long response')){
      const cancelled=cancellation!;
      res.once('close',()=>{if(!res.writableEnded)cancelled.resolve()});
      received!.resolve();
      return;
    }
    if(req.url!=='/lab'||req.headers.authorization!=='Bearer synthetic'||data.input.text.includes('fail closed')){
      res.writeHead(503).end();return;
    }
    if(data.task==='code'){
      if(data.model==='writer'){
        if(delayCode){held.resolve();await release.promise}
        res.writeHead(503).end();return;
      }
      assert.equal(data.model,'backup');
      if(data.input.text.includes('Update one selected stock value.')){
        const edits=[{slot:1,text:'export const stock=9;'}];
        res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({text:JSON.stringify({edits})}));return;
      }
      const fixed=data.input.text.includes('TS2322');
      const edits=[{slot:1,text:fixed?'export const stock=6;':'export const stock="6";'},{slot:2,text:reader}];
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({text:JSON.stringify({edits})}));return;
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
  assert.equal(status.transcribeLocal,true);
  assert.equal(status.workChat.destination,url);
  assert.equal(status.workChat.model,'connected-model');
  const view={contextId,stream:randomUUID(),revision:status.revision,panel:'overview',workspace:true};
  const speak=(text:string,workChatApproval?:string)=>rpc('assistant.drive',{...view,text,workChatApproval},projectId);
  const question='What is the complexity of binary search?';
  assert.ok(status.workCommandsLocal);
  assert.match((await speak('List tasks')).summary,/webhook|latency/i);
  const offline=await speak(question);
  assert.match(offline.summary,/Connected questions are off/);
  assert.equal(offline.workChatAnswer,undefined);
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
  assert.equal(remote.workCommandsLocal,false);
  await assert.rejects(rpc('assistant.drive',{...view,revision:remote.revision,text:'List projects'},projectId));
  assert.equal(remote.speakLocal,false);
  assert.equal(remote.transcribeLocal,true);
  assert.equal(remote.workCode,undefined);
  assert.equal(ledger.length,4);

  await t.test('Code has independent consent, two scoped sources, one reviewed repair and a separately approved save',async()=>{
    const {id}=await rpc('project.add',{contextId,name:'Supplies',root:mkdtempSync(join(dir,'supplies-'))});
    const call=(op:string,fields:Data)=>rpc(op,{contextId,...fields},id);
    const {workItemId}=await call('work.create',{title:'Replenish stock',kind:'feature'});
    const {taskId}=await call('task.create',{workItemId,expectedRevision:'1',target:'checkout',objective:'Update stock'});
    const {sessionId}=await call('session.open',{workItemId,taskId});
    const focus={workItemId,taskId,sessionId};
    const add=(name:string,text:string)=>call('file.import',{...focus,name,text,kind:'source'});
    const {fileId}=await add('count.ts','export const stock=1;');
    await add('reader.ts',reader);
    await add('unselected.ts','export const privateSibling=99;');
    const open=()=>call('file.open',{...focus,fileId});
    const provider={id:'lab',url,label:'Test provider',kind:'gateway'};
    const settings={...config,providers:[provider],routes:{...config.routes,control:null,
      chat:mode==='--audio-only'?{provider:'lab',model:'connected-model'}:config.routes.chat,
      code:{provider:'lab',model:'writer'}}};
    const configure=async(revision:string,fallback:boolean)=>{
      await post('voice/configure',{revision,config:{...settings,fallbacks:fallback?{code:{provider:'lab',model:'backup'}}:{}},
        active:['lab'],tokens:{lab:'synthetic'}});
      const state=await post('voice/status');
      assert.equal(state.workCode.model,'writer');
      assert.equal(state.workCode.destination,url);
      assert.equal(state.workCode.fallback?.model,fallback?'backup':undefined);
      assert.notEqual(state.workChat?.approval,state.workCode.approval);
      return {...view,stream:randomUUID(),focus,revision:state.revision,workChatApproval:state.workChat?.approval,
        workCodeApproval:state.workCode.approval};
    };
    let scope=await configure(remote.revision,false);
    const say=(text:string,extra:Data={})=>call('assistant.drive',{...scope,...extra,text});
    const phrase=async(r:Data)=>{
      while(r.review==='Next part')r=await say('Next part');
      assert.match(r.review??'',/^Confirm /,r.summary);
      return r.review as string;
    };
    const draft='Draft code for files one and two saying Raise stock to six.';
    const consent={workCodeApproval:undefined};
    await say('List files',consent);
    assert.equal((await say(draft,consent)).review,undefined);
    await assert.rejects(say('List files',{workCodeApproval:'0'.repeat(64)}));
    if(scope.workChatApproval){
      await assert.rejects(say('List files',{workCodeApproval:scope.workChatApproval}));
      await say('List files',{workChatApproval:undefined});
      const codeOnly=await say(draft,{workChatApproval:undefined});
      assert.match(codeOnly.summary,/connected Code/);
      await say('Dismiss review',{workChatApproval:undefined});
    }
    await say('List files');
    const review=await say(draft);
    assert.match(review.summary,/connected Code/);
    assert.ok(review.detail.includes(url));
    assert.match(review.detail,/No fallback/);
    const declined=await phrase(review);
    await say("Don't send it");
    assert.match((await say(declined)).summary,/No approval/);
    assert.equal(ledger.length,4);
    const only=await say(await phrase(await say(draft)));
    assert.match(only.summary,/could not propose/);
    assert.deepEqual(ledger.slice(4).map(r=>r.model),['writer']);
    const old=scope;
    scope=await configure(old.revision,true);
    await assert.rejects(say('List files',{workCodeApproval:old.workCodeApproval}));
    await say('List files');
    const both=await say(draft);
    assert.match(both.detail,/backup/);
    const codeWords=await phrase(both);
    const broken=await say(codeWords);
    assert.equal(broken.workCodeAnswer,true);
    assert.equal(broken.permit,undefined);
    assert.match(broken.summary,/fallback.*TS2322/);
    assert.match((await say(codeWords)).summary,/No approval/);
    assert.equal((await say('Show type errors')).workCodeAnswer,true);
    assert.equal((await say('Save coordinated draft')).workCodeAnswer,true);
    const repair=await say('Fix type errors');
    assert.match(repair.detail,/TS2322/);
    assert.equal(ledger.length,7);
    const fixed=await say(await phrase(repair));
    assert.equal(fixed.workCodeAnswer,true);
    assert.match(fixed.summary,/No TypeScript errors/);
    const heldPhrase=await phrase(await say('Save coordinated draft'));
    await say('Hold off on saving');
    assert.match((await say(heldPhrase)).summary,/No approval/);
    assert.equal((await say('Resume my coordinated draft')).workCodeAnswer,true);
    assert.deepEqual(ledger.slice(5).map(r=>r.model),['writer','backup','writer','backup']);
    assert.deepEqual(ledger[5].input,ledger[6].input);
    assert.deepEqual(ledger[7].input,ledger[8].input);
    for(const row of ledger.slice(4)){
      assert.equal(row.task,'code');
      assert.deepEqual(Object.keys(row.input).sort(),['system','text']);
      assert.ok(row.input.text.includes(reader));
      assert.match(row.input.text,/Raise stock to six/);
      assert.doesNotMatch(JSON.stringify(row),/count\.ts|reader\.ts|privateSibling|Supplies|unselected|repairKey|fileId|Replenish/);
      for(const field of [id,fileId,sessionId,taskId,workItemId,scope.workCodeApproval])assert.ok(!JSON.stringify(row).includes(field));
    }
    assert.match(ledger[7].input.text,/TS2322/);
    assert.equal((await open()).hasDraft,false);
    const {permit}=await say(await phrase(await say('Save coordinated draft')));
    assert.ok(permit);
    await call('assistant.voiceConfirm',{...scope,permit});
    assert.equal((await open()).text,'export const stock=6;');
    assert.equal(ledger.length,9);

    // Hold the primary, edit the current snapshot, then release a 503. The
    // approved alternate must never receive the now-obsolete selection.
    await say('List files');
    delayCode=true;
    const pending=say(await phrase(await say(draft))).then(()=>false,()=>true);
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      await Promise.race([held.promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Code request missing')),3000)})]);
      const row=await open();
      await call('file.saveDraft',{...focus,fileId,expectedRevision:row.draftRevision,baseDigest:row.baseDigest,
        expectedTaskRevision:'1',text:'export const stock=8;'});
    }finally{release.resolve();if(timer)clearTimeout(timer)}
    assert.ok(await pending);
    assert.deepEqual(ledger.slice(9).map(r=>r.model),['writer']);
    assert.equal((await open()).text,'export const stock=8;');
    delayCode=false;
    await say('List files');
    const one=await say('Draft code for file one saying Update one selected stock value.');
    assert.match(one.detail,/1 selected file/);
    const proposal=await say(await phrase(one));
    assert.equal(proposal.workCodeAnswer,true);
    assert.equal(proposal.codeProposal.source,'fallback');
    assert.doesNotMatch(JSON.stringify(proposal.codeProposal),/privateSibling|repairKey|sendKey|approval/);
    assert.match(proposal.detail,/stock=9/);
    assert.deepEqual(ledger.slice(10).map(r=>r.model),['writer','backup']);
    assert.doesNotMatch(ledger[10].input.text,/total|privateSibling|File 2/);
    await say('Discard coordinated draft');
    assert.equal((await open()).text,'export const stock=8;');
    for(const n of ['a','b','c','d'])await add('z'+n+'.ts','export const '+n+'=1;');
    await say('List files');
    assert.equal((await say('Edit files one, two, three, four, five, six and seven saying Increase values.')).review,undefined);
    const six=await say('Draft code for files one, two, four, five, six and seven saying Increase values.');
    assert.match(six.detail,/6 selected files/);
    assert.doesNotMatch(six.detail,/privateSibling/);
    await say('Dismiss review');
    assert.equal(ledger.length,12);

    // Even an explicitly approved, correctly identified fallback cannot
    // receive the original question once the focused work has changed.
    const pin={reportedModel:'canonical',deploymentRevision:'blue-1'};
    const backup={reportedModel:'spare'};
    await post('voice/configure',{revision:(await post('voice/status')).revision,
      config:{...settings,routes:{...settings.routes,chat:{provider:'lab',model:'waiting',pin}},
        fallbacks:{chat:{provider:'lab',model:'alternate',pin:backup}}},
      active:['lab'],tokens:{lab:'synthetic'}});
    const pinned=await post('voice/status');
    assert.deepEqual(pinned.workChat.pin,pin);
    assert.deepEqual(pinned.workChat.fallback.pin,backup);
    const asked=call('assistant.drive',{...view,stream:randomUUID(),focus,revision:pinned.revision,
      workChatApproval:pinned.workChat.approval,text:'What is a mutex?'}).then(()=>false,()=>true);
    try{
      await Promise.race([chatHeld.promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Question missing')),3000)})]);
      const next=await call('work.saveDraft',{...focus,expectedRevision:'0',baseRevision:'0',patch:{nextStep:'Check synthetic observations'}});
      await call('work.save',{...focus,expectedRevision:'0',draftId:next.draftId,draftRevision:next.revision});
    }finally{chatRelease.resolve();if(timer)clearTimeout(timer)}
    assert.ok(await asked);
    assert.deepEqual(ledger.slice(12).map(r=>r.model),['waiting']);
  });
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
