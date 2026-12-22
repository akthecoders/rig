import assert from 'node:assert/strict';
import {test} from 'node:test';
import {once} from 'node:events';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {requireCompletion} from '../src/model/transport.ts';
import {modelRoutes} from '../src/model/routes.ts';

test('model wrappers reject mixed action channels while preserving literal examples and ordinary telemetry',()=>{
  const content='{"action":"open","tool_calls":[{"name":"example"}]}';
  const normal={role:'assistant',content,refusal:null,tool_calls:[]};
  assert.equal(requireCompletion({done:true,message:normal,total_duration:20},'ollama')?.content,content);
  assert.equal(requireCompletion({usage:{prompt_tokens:12},choices:[{finish_reason:'stop',message:normal,
    logprobs:{refusal:[]}}]},'compatible')?.content,content);
  requireCompletion({text:content,usage:{cost:0.05}},'plain');
  requireCompletion({data:'sample'},'plain');
  for(const side of [{choices:[{message:{tool_calls:[{name:'send'}]}}]},{message:{refusal:'no'}},{data:'second'},
    {role:'tool'},{metadata:[{action:{kind:'edit'}}]},{output_text:'other'},{details:{required_action:'respond'}}]){
    assert.throws(()=>requireCompletion({text:'first',...side},'plain'));
  }
  assert.throws(()=>requireCompletion({choices:[{message:normal,finish_reason:'stop',delta:{function_call:{name:'send'}}}]},'compatible'));
  assert.throws(()=>requireCompletion({done:true,message:normal,choices:[{message:normal}]},'ollama'));
});

test('Ollama and compatible APIs pin their assignments, discard credentials, refuse redirects and reject stale control',async t=>{
  const dir=mkdtempSync('/tmp/rig-providers-');
  const calls:string[]=[];
  const server=createServer(async(req,res)=>{
    const path=req.url!;
    calls.push(path);
    if(path.startsWith('/v1/'))assert.equal(req.headers.authorization,'Bearer sample-only');
    else assert.equal(req.headers.authorization,undefined);
    const json=(value:unknown)=>res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(value));
    if(path==='/api/tags')return json({models:[{name:'device'}]});
    if(path==='/v1/models')return json({data:[{id:'company'}]});
    if(path==='/redirect')return res.writeHead(307,{location:'/blocked'}).end();
    const bytes:Buffer[]=[];for await(const b of req)bytes.push(b);
    const body=JSON.parse(Buffer.concat(bytes).toString());
    assert.equal(body.stream,false);
    if(path==='/api/chat'){
      assert.equal(body.model,'device');
      return json({done:true,message:{content:'device reply'}});
    }
    assert.equal(path,'/v1/chat/completions');
    assert.equal(body.model,'company');
    return json({choices:[{message:{content:'company reply'},finish_reason:'stop'}],timing:0.375});
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const s=server.address();assert.ok(s&&typeof s!=='string');
  const url='http://127.0.0.1:'+s.port;
  const router=modelRoutes(false,dir);
  t.after(()=>{router.close();server.close();rmSync(dir,{recursive:true,force:true})});
  const {config,revision}=router.settings();
  const local={provider:'one',model:'device'},company={provider:'two',model:'company'};
  const routes={...config.routes,chat:local,code:company};
  const providers=[{id:'one',kind:'ollama',label:'Loopback',url},{id:'two',kind:'compatible',label:'Bridge',url:url+'/v1/'}];
  const input={config:{...config,routes,providers},revision,active:['one','two'],tokens:{two:'sample-only'}};
  for(const bad of ['http://example.invalid','file:///tmp','https://example.invalid/?token=secret','http://user@localhost:1234']){
    assert.throws(()=>router.configure({...input,config:{...input.config,providers:[{...providers[0],url:bad},providers[1]]}}));
  }
  const applied=router.configure(input);
  assert.throws(()=>router.configure(input));
  assert.equal(calls.length,0);
  const forbid=async()=>{throw Error('No fallback')};
  for(const provider of ['one','two'])await router.probe({provider,revision:applied.revision});
  assert.deepEqual(await router.run('chat',{text:'Test'},forbid),{text:'device reply'});
  assert.deepEqual(await router.run('code',{text:'Test'},forbid),{text:'company reply'});
  assert.equal(router.result('{"action":"navigate","target":"attached.logs"}').action,'navigate');
  for(const unsafe of ['{"action":"commit"}','{"action":"connect","url":"file:///tmp"}','{"action":"navigate","target":"approve"}'])
    assert.equal(router.result(unsafe).action,'answer');
  const restarted=modelRoutes(false,dir);
  assert.equal(restarted.enabled('chat'),false);
  assert.equal(restarted.enabled('code'),false);
  assert.ok(!readFileSync(join(dir,'model-settings.v1.json'),'utf-8').includes('sample-only'));
  restarted.close();
  router.configure({...input,revision:applied.revision,tokens:{},config:{...input.config,
    providers:[providers[0],{...providers[1],kind:'gateway',url:url+'/redirect'}]}});
  await assert.rejects(router.run('code',{text:'Test'},forbid));
  assert.deepEqual(calls,['/api/tags','/v1/models','/api/chat','/v1/chat/completions','/redirect']);
});

test('one-click conversation requires all three built-in routes and an available voice',t=>{
  const dir=mkdtempSync('/tmp/rig-speech-routes-');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const model=modelRoutes(true,dir,true);
  const initial=model.settings();
  assert.equal(model.status().talkLocal,true);
  assert.equal(model.status().talkDestinations[2],'On device · Kokoro Heart');
  const save=(speak:object,providers:object[]=[],active:string[]=[])=>model.configure({
    config:{...initial.config,providers,routes:{...initial.config.routes,speak}},active,revision:model.settings().revision});
  assert.throws(()=>save({provider:'builtin',model:'Kokoro',voice:'../../other'}));
  save({provider:'builtin',model:'Kokoro',voice:'am_michael'});
  assert.equal(modelRoutes(true,dir,true).status().talkDestinations[2],'On device · Kokoro Michael');
  assert.equal(modelRoutes(true,dir,false).status().speak,false);
  save({provider:'speech',model:'custom'},[{id:'speech',label:'Local HTTP',kind:'compatible',url:'http://127.0.0.1:9012/v1'}],['speech']);
  assert.equal(model.status().talkLocal,false);
  assert.equal(model.status().talkDestinations[2],'http://127.0.0.1:9012/v1 · custom');
  save({provider:'builtin',model:'macOS'});
  assert.equal(modelRoutes(true,dir,true).status().talkDestinations[2],'On device · macOS');
  model.close();
});

test('cancel, revision change and timeout disconnect the selected provider without local fallback',{timeout:15000},async t=>{
  const dir=mkdtempSync('/tmp/rig-cancel-route-');
  const router=modelRoutes(true,dir);
  const server=createServer((req,res)=>{req.resume();res.writeHead(200,{'content-type':'application/json'});res.write('{"partial":')});
  t.after(()=>{router.close();server.closeAllConnections();server.close();rmSync(dir,{recursive:true,force:true})});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');
  const route={provider:'company',model:'sample'};
  const {config}=router.settings();
  const setup=(active:string[])=>router.configure({revision:router.settings().revision,active,
    config:{...config,timeout:5,providers:[{id:'company',label:'Private bridge',kind:'gateway',url:'http://127.0.0.1:'+addr.port}],
      routes:{...config.routes,chat:route}}});
  assert.equal(router.workSettings.status().activeMode,'local-only');
  setup(['company']);
  assert.equal(router.workSettings.status().activeMode,'mixed');
  assert.deepEqual(await router.run('code',{text:'sample'},async()=>({text:'device result'})),{text:'device result'});
  let fallback=0;
  const local=async()=>{fallback++;return {text:'unexpected local answer'}};
  for(const stop of ['cancel','reconfigure','timeout']){
    const ac=new AbortController();
    const seen=once(server,'request');
    const failed=assert.rejects(router.run('chat',{text:'controlled sample'},local,ac.signal));
    const [,response]=await seen;
    const closed=once(response,'close');
    if(stop==='cancel')ac.abort();
    if(stop==='reconfigure')setup(['company']);
    await failed;
    await closed;
  }
  setup([]);
  await assert.rejects(router.run('chat',{text:'inactive'},local));
  assert.equal(fallback,0);
});

test('controlled route receipts bind an explicit local model to its same-response deployment',async t=>{
  const dir=mkdtempSync('/tmp/rig-deployment-receipt-');
  const router=modelRoutes(false,dir);
  let deployment:string|undefined='build-42',alias:string|undefined='version-one',header:string|undefined;
  let requestId:string|string[]|undefined;
  let echo='current',cost:string|undefined,partial='';
  let metadata:Record<string,unknown>={};
  const wav=Buffer.alloc(46);
  wav.write('RIFF');wav.writeUInt32LE(38,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);
  wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(2,40);
  const server=createServer((req,res)=>{
    req.resume();
    requestId=req.headers['rig-request-id'];
    if(echo&&requestId)res.setHeader('Rig-Request-Id',echo==='current'?requestId:echo);
    if(cost!==undefined)res.setHeader('Rig-Cost-Micro-USD',cost);
    if(partial==='range')res.setHeader('Content-Range','bytes 0-25/100');
    if(deployment)res.setHeader('Rig-Deployment-Revision',deployment);
    if(header)res.setHeader('Rig-Model',header);
    if(req.url==='/v1/audio/speech')res.writeHead(200,{'content-type':'audio/wav'}).end(wav);
    else res.writeHead(partial==='206'?206:200,{'content-type':'application/json'}).end(JSON.stringify({
      model:alias,choices:[{finish_reason:'stop',message:{content:'private output'}}],...metadata}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{router.close();server.closeAllConnections();server.close();rmSync(dir,{recursive:true,force:true})});
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');
  const {config,revision}=router.settings(),route={provider:'lab',model:'pinned'};
  const {revision:routeRevision}=router.configure({revision,active:['lab'],tokens:{lab:'token-only'},
    config:{...config,providers:[{id:'lab',label:'Test provider',kind:'compatible',url:'http://127.0.0.1:'+addr.port+'/v1'}],
      routes:{...config.routes,chat:route,speak:route}}});
  const input={text:'private input'},pin={routeRevision,deploymentRevision:'build-42',reportedModel:'version-one'};
  const run=()=>router.runVerified('chat',input,pin);
  const {output,receipt}=await run();
  assert.deepEqual(output,{text:'private output'});
  assert.equal(receipt.reportedModel,'version-one');
  assert.equal(receipt.requestId,requestId);
  assert.equal(receipt.deploymentRevision,'build-42');
  assert.equal(receipt.schemaVersion,2);
  assert.equal(receipt.costMicroUsd,null);
  assert.ok(receipt.elapsedMs>=0);
  for(partial of ['206','range'])await assert.rejects(run(),/Incomplete provider/);
  partial='';
  echo='';await assert.rejects(run(),/request ID/);
  echo=receipt.requestId;await assert.rejects(run(),/request ID/);
  echo='current';cost='157';assert.equal((await run()).receipt.costMicroUsd,157);
  cost='0';assert.equal((await run()).receipt.costMicroUsd,0);
  for(cost of ['-9','1.3','9007199254740992','2, 3'])await assert.rejects(run(),/cost/);
  cost=undefined;
  for(metadata of [
    {refusal:'No'},{function_call:{name:'send'}},{tool_calls:[{name:'run'}]},
    {choices:[{finish_reason:'stop',message:{content:'answer',refusal:'No'}}]},
    {choices:[{message:{content:'missing finish'}}]},
    {choices:[{finish_reason:'stop',message:{role:'system',content:'unexpected'}}]},
    {status:'failed'},{truncated:'true'},
    {choices:[{message:{content:'partial'},finish_reason:'length'}]},
    {choices:[{finish_reason:'stop',message:{content:'partial'},truncated:true}]},{status:'incomplete'},
    {choices:[{finish_reason:'stop',message:{content:'a'}},{finish_reason:'stop',message:{content:'b'}}]}
  ])await assert.rejects(run());
  metadata={};
  assert.doesNotMatch(JSON.stringify(receipt),/private|127\.0\.0\.1|token-only/);
  await assert.rejects(router.runVerified('chat',input,{...pin,routeRevision:revision}));
  await assert.rejects(router.runVerified('control',input,pin));
  await assert.rejects(router.runVerified('chat',input,pin,AbortSignal.abort()));
  deployment=undefined;await assert.rejects(run(),/deployment/);
  deployment='build-43';await assert.rejects(run(),/deployment/);
  deployment='build-42';alias='mismatch';await assert.rejects(run(),/model/);
  header='version-one';await assert.rejects(run(),/model/);
  let fallbacks=0;
  const ordinary=()=>router.run('chat',input,async()=>{fallbacks++;return {text:'unrequested local response'}});
  await assert.rejects(ordinary());
  assert.equal(fallbacks,0);
  alias=header;
  assert.deepEqual(await ordinary(),{text:'private output'});
  header=undefined;alias=undefined;await assert.rejects(run(),/model/);
  await assert.rejects(router.runVerified('chat',input,{routeRevision,deploymentRevision:'build-42'}),/model/);
  await assert.rejects(router.runVerified('speak',input,pin),/model/);
  header='version-one';
  const audio=await router.runVerified('speak',input,pin);
  assert.deepEqual(audio.output,wav);
  assert.equal(audio.receipt.reportedModel,header);
});

test('audio-only starts with speech and keeps control separate from connected chat',t=>{
  const dir=mkdtempSync('/tmp/rig-audio-only-');
  const router=modelRoutes(false,dir,false,true);
  t.after(()=>{router.close();rmSync(dir,{recursive:true,force:true})});
  assert.throws(()=>modelRoutes(true,dir,false,true));
  const {localRoles,config,revision}=router.settings();
  assert.deepEqual(localRoles,['transcribe','speak']);
  assert.deepEqual(router.status().talkDestinations,['On device · Whisper','Disabled','On device · macOS']);
  assert.equal(router.status().talkLocal,false);
  assert.match(router.control('Use local audio'),/transcribe=Whisper, speak=macOS/);
  const suggest=(role:string,model:string)=>router.result(JSON.stringify({action:'route',role,provider:'builtin',model}));
  assert.equal(suggest('chat','Qwen').action,'answer');
  assert.equal(suggest('speak','Kokoro').action,'answer');
  assert.equal(suggest('transcribe','Whisper').action,'route');
  const builtin={provider:'builtin',model:'Qwen'};
  for(const role of ['chat','code','control'] as const){
    assert.equal(router.enabled(role),false);
    assert.throws(()=>router.configure({revision,active:[],config:{...config,routes:{...config.routes,[role]:builtin}}}),/unavailable/);
    assert.throws(()=>router.workSettings.preview({revision,role,...builtin}),/unavailable/);
  }
  router.configure({revision,active:['lab'],config:{...config,
    providers:[{id:'lab',kind:'gateway',label:'Lab',url:'http://127.0.0.1:9002'}],
    routes:{...config.routes,chat:{provider:'lab',model:'answer'}}}});
  assert.equal(router.workSettings.status().activeMode,'mixed');
  assert.equal(router.enabled('chat'),true);
  assert.equal(router.enabled('control'),false);
});

test('saved text assignments stay dormant across unrelated audio-only settings edits',async t=>{
  const dir=mkdtempSync('/tmp/rig-audio-restore-');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const full=modelRoutes(true,dir);
  const {config,revision}=full.settings();
  full.configure({config,revision,active:[]});full.close();
  const audio=modelRoutes(false,dir,false,true);
  const saved=audio.configure({revision:audio.settings().revision,active:[],config:{...config,timeout:15}});
  let calls=0;
  for(const role of ['chat','code','control'] as const){
    assert.deepEqual(saved.config.routes[role],config.routes[role]);
    assert.equal(saved.routing.roles.find(r=>r.role===role)?.state,'unavailable');
    await assert.rejects(audio.run(role,{text:'sample'},async()=>{calls++;return {text:'unexpected'}}));
  }
  assert.equal(calls,0);audio.close();
  const restored=modelRoutes(true,dir);
  assert.equal(restored.settings().config.timeout,15);
  assert.equal(restored.enabled('code'),true);restored.close();
});

test('settings samples verify control and embedding replies without applying suggestions or exposing vectors',{timeout:10000},async t=>{
  const dir=mkdtempSync('/tmp/rig-sample-'),router=modelRoutes(false,dir);
  const requests:string[]=[];
  let mode='ready';
  const wait=Promise.withResolvers<void>();
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const c of req)chunks.push(c);
    const {task,model,input}=JSON.parse(Buffer.concat(chunks).toString());
    requests.push(model);
    assert.doesNotMatch(JSON.stringify(input),/test-operator|alias-name/);
    if(mode==='hold'){wait.resolve();return}
    if(mode==='unknown'&&model==='primary'){res.writeHead(503).end();return}
    if(mode==='down'&&model==='primary'){
      res.writeHead(503,{'Rig-Model':'alias-name','Rig-Deployment-Revision':'v1'}).end();return;
    }
    res.writeHead(200,{'content-type':'application/json','Rig-Model':'alias-name','Rig-Deployment-Revision':mode==='drift'?'v2':'v1'});
    const message=mode==='change'?{action:'disable',role:'chat'}:{action:'navigate',target:'files'};
    res.end(JSON.stringify(task==='embed'?{version:1,embeddings:mode==='empty'?[[0,0]]:[[.25,1]]}:{text:JSON.stringify(message)}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{router.close();server.closeAllConnections();server.close();rmSync(dir,{recursive:true,force:true})});
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');
  const {config,revision}=router.settings();
  const provider='test-operator',pin={reportedModel:'alias-name',deploymentRevision:'v1'};
  config.providers.push({id:provider,label:'Gateway',kind:'gateway',url:'http://127.0.0.1:'+addr.port});
  config.routes.control={provider,model:'primary',pin};
  config.routes.embed={provider,model:'embed',pin};
  config.fallbacks={control:{provider,model:'secondary',pin}};
  const saved=router.configure({revision,config,active:[provider]});
  const local=async():Promise<string>=>assert.fail('unexpected local inference');
  const input={version:1,revision:saved.revision,role:'control',text:'Show files'};
  for(const change of [{revision},{version:2},{role:'code'},{provider},{text:' '},{text:'x'.repeat(551)}])
    await assert.rejects(router.sample({...input,...change},local));
  assert.deepEqual(requests,[]);
  const vector=await router.sample({...input,role:'embed'},local);
  assert.deepEqual(vector,{version:1,role:'embed',model:'embed',usedFallback:false,identity:pin,dimensions:2});
  mode='empty';await assert.rejects(router.sample({...input,role:'embed'},local));
  mode='change';await assert.rejects(router.sample(input,local));
  mode='drift';await assert.rejects(router.sample(input,local));
  mode='unknown';await assert.rejects(router.sample(input,local));
  assert.deepEqual(requests,['embed','embed','primary','primary','primary']);
  mode='down';
  assert.deepEqual(await router.sample(input,local),{version:1,role:'control',model:'secondary',identity:pin,usedFallback:true,target:'files'});
  mode='hold';
  const controller=new AbortController();
  const pending=router.sample(input,local,controller.signal);
  await wait.promise;controller.abort();await assert.rejects(pending);
  assert.deepEqual(requests.slice(5),['primary','secondary','primary']);
  assert.equal(router.settings().revision,saved.revision);
  assert.deepEqual(router.settings().config,saved.config);
});

test('only explicit fallbacks receive eligible requests, once, within the original authorization',async t=>{
  const dir=mkdtempSync('/tmp/rig-fallback-');
  const router=modelRoutes(false,dir);
  const calls:string[]=[];
  let code=200,invalid=false,body:string|undefined,echo:'identity'|'text'|undefined;
  const server=createServer(async(req,res)=>{
    const parts=[];for await(const part of req)parts.push(part);
    const {model,task}=JSON.parse(Buffer.concat(parts).toString());
    calls.push(model);
    assert.equal(req.headers.authorization,model==='first'?'Bearer primary-only':'Bearer alternate-only');
    assert.equal(task,'chat');
    const main=model==='first';
    if(echo){
      res.writeHead(200,{'content-type':'application/json',...(echo==='identity'&&{'Rig-Model':'primary-only'})});
      res.end(JSON.stringify({text:echo==='text'?'Unexpected primary-only':'response'}));
      return;
    }
    res.writeHead(main?code:200,{'content-type':'application/json'}).end(main&&code!==200?
      body??'{"error":"busy"}':JSON.stringify({text:'response',model,...(invalid&&main&&{refusal:'do not proceed'})}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{router.close();server.closeAllConnections();server.close();rmSync(dir,{recursive:true,force:true})});
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');
  const url='http://127.0.0.1:'+addr.port;
  const providers=['first','second'].map(id=>({id,label:id,kind:'gateway',url:url+'/'+id}));
  const primary={provider:'first',model:'first'},alternate={provider:'second',model:'second'};
  const {config}=router.settings();
  const configure=(backup?:typeof primary,active=['first','second'])=>router.configure({revision:router.settings().revision,
    config:{...config,providers,routes:{...config.routes,chat:primary},fallbacks:{chat:backup??null}},
    active,tokens:{first:active.includes('first')?'primary-only':'',second:active.includes('second')?'alternate-only':''}});
  const run=(recheck?:()=>void)=>router.runTracked('chat',{text:'synthetic'},async()=>assert.fail(),undefined,recheck);
  configure();
  assert.equal(router.enabled('control'),false);
  assert.throws(()=>configure(primary));
  assert.throws(()=>configure({provider:'builtin',model:'Qwen'}));
  code=503;
  await assert.rejects(run());
  assert.deepEqual(calls.splice(0),['first']);
  configure(alternate);
  assert.deepEqual(router.providerPlan('chat'),{destination:url+'/first',model:'first',fallback:{destination:url+'/second',model:'second'}});
  const unsafe='password='+'synthetic-value';
  for(const fields of [{system:unsafe},{text:'The second key is alternate-only'},
    {history:[{role:'user',content:unsafe},{role:'assistant',content:'done'}]}]){
    await assert.rejects(router.runTracked('chat',{text:'hello',...fields},async()=>assert.fail()),/Remove credentials/);
    assert.deepEqual(calls,[]);
  }
  for(echo of ['identity','text'] as const){
    await assert.rejects(run(),/Invalid provider response/);
    assert.deepEqual(calls.splice(0),['first']);
    assert.doesNotMatch(JSON.stringify(router.settings()),/primary-only|alternate-only/);
  }
  echo=undefined;
  for(code of [429,502,503,504]){
    const result=await run();
    assert.equal(result.usedFallback,true);
    assert.equal(result.model,'second');
    assert.deepEqual(calls.splice(0),['first','second']);
  }
  await assert.rejects(run(()=>{throw Error('superseded grant')}),/superseded grant/);
  assert.deepEqual(calls.splice(0),['first']);
  for(code of [400,401,403,404,500]){
    await assert.rejects(run());
    assert.deepEqual(calls.splice(0),['first']);
  }
  code=503;
  for(body of ['{"error":{"code":"rate_limit_exceeded","refusal":"stop"}}','{"error":"unauthorized"}',
    '{"error":"busy","tool_calls":[]}', '{"error":','{"text":"response"}','{"error":"busy"}'+' '.repeat(16384)]){
    await assert.rejects(run());
    assert.deepEqual(calls.splice(0),['first']);
  }
  body=undefined;
  code=200;invalid=true;
  await assert.rejects(run());
  assert.deepEqual(calls.splice(0),['first']);
  invalid=false;
  assert.equal((await run()).usedFallback,false);
  assert.deepEqual(calls.splice(0),['first']);
  configure(alternate,['second']);
  assert.equal(router.settings().routing.roles.find(r=>r.role==='chat')?.state,'inactive');
  assert.equal(router.enabled('chat'),true);
  assert.equal((await run()).model,'second');
  assert.deepEqual(calls.splice(0),['second']);
  const cold=modelRoutes(false,dir);
  assert.deepEqual(cold.settings().config.fallbacks?.chat,alternate);
  assert.equal(cold.enabled('chat'),false);
  cold.close();
  configure(alternate,[]);
  await assert.rejects(run());
  assert.equal(calls.length,0);
});

test('model pins fail closed and only validated replies influence alternatives and request timing',async t=>{
  const dir=mkdtempSync('/tmp/rig-reported-'),router=modelRoutes(false,dir);
  const calls:string[]=[];
  let status=200,reportedModel:string|undefined='chat-canonical',deploymentRevision:string|undefined='blue-1';
  const server=createServer(async(req,res)=>{
    const parts=[];for await(const part of req)parts.push(part);
    const primary=JSON.parse(Buffer.concat(parts).toString()).model==='alias';
    calls.push(primary?'writer':'spare');
    if(!primary)return res.writeHead(200,{'content-type':'application/json','Rig-Model':'spare-v1'})
      .end(JSON.stringify({text:'checked'}));
    const headers={'content-type':'application/json',...(reportedModel&&{'Rig-Model':reportedModel}),
      ...(deploymentRevision&&{'Rig-Deployment-Revision':deploymentRevision})};
    res.writeHead(status,headers).end(status===200?JSON.stringify({text:'fixture only'}):undefined);
  });
  t.after(()=>{router.close();server.closeAllConnections();server.close();rmSync(dir,{recursive:true,force:true})});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');
  const providers=['writer','spare'].map(id=>({id,kind:'gateway',label:id,url:'http://127.0.0.1:'+addr.port+'/'+id}));
  const {config}=router.settings();
  const pin={reportedModel:'chat-canonical',deploymentRevision:'blue-1'};
  const configure=(strict=true)=>router.configure({revision:router.settings().revision,
    config:{...config,providers,routes:{...config.routes,chat:{provider:'writer',model:'alias',...(strict&&{pin})}},
      fallbacks:{chat:{provider:'spare',model:'second',pin:{reportedModel:'spare-v1'}}}},
    active:['writer','spare'],tokens:{}});
  configure();
  const validate=(accepted=true,signal?:AbortSignal)=>router.runTracked('chat',{text:'fixture input'},async()=>assert.fail(),
    signal,undefined,(output,receipt)=>{
      assert.equal(receipt.model,receipt.usedFallback?'second':'alias');
      assert.equal(receipt.identity.reportedModel,receipt.usedFallback?'spare-v1':'chat-canonical');
      return !Buffer.isBuffer(output)&&!!output.text&&accepted;
    });
  const history=()=>router.settings().routeHistory;
  const observe=(provider:string)=>history().observations.find(row=>row.assignment.provider===provider)!;
  assert.deepEqual(router.providerPlan('chat')?.pin,pin);
  assert.deepEqual((await validate()).identity,pin);
  await assert.rejects(validate(false));
  assert.equal(observe('writer').rejected,1);
  assert.equal(observe('writer').validated,1);
  assert.equal(observe('writer').lastValidated,false);
  assert.deepEqual(calls.splice(0),['writer','writer']);
  deploymentRevision='blue-2';
  await assert.rejects(validate());
  status=503;
  deploymentRevision=undefined;reportedModel=undefined;
  await assert.rejects(validate());
  assert.deepEqual(calls.splice(0),['writer','writer']);
  assert.equal(observe('writer').pinFailures,2);
  reportedModel='chat-canonical';deploymentRevision='blue-1';
  const spare=await router.runTracked('chat',{text:'fixture input'},async()=>assert.fail());
  assert.equal(spare.usedFallback,true);
  assert.deepEqual(history().recommendations,[]);
  assert.equal(observe('spare').p95ValidatedMs,null);
  assert.equal((await validate()).usedFallback,true);
  assert.equal(observe('spare').fallbackAttempts,2);
  assert.equal(observe('spare').validated,1);
  assert.equal(typeof observe('spare').p50ValidatedMs,'number');
  assert.deepEqual(history().recommendations,[],'never recommend replacing a pinned primary');
  configure(false);
  assert.equal((await validate()).usedFallback,true);
  assert.equal(history().recommendations.at(0)?.assignment.provider,'spare');
  assert.doesNotMatch(JSON.stringify(history()),/fixture input|fixture only|127\.0\.0\.1/);
  status=200;reportedModel=undefined;deploymentRevision=undefined;
  const unknown=await router.runTracked('chat',{text:'fixture input'},async()=>assert.fail());
  assert.deepEqual(unknown.identity,{reportedModel:null,deploymentRevision:null});
  const stop=new AbortController(),started=Promise.withResolvers<void>(),later=Promise.withResolvers<boolean>();
  const pending=router.runTracked('chat',{text:'fixture input'},async()=>assert.fail(),stop.signal,undefined,()=>{
    started.resolve();return later.promise;
  });
  await started.promise;stop.abort();await assert.rejects(pending);later.resolve(true);
  assert.deepEqual(history().observations.filter(o=>!o.assignment.pin).map(o=>o.count),[2]);
});

test('a contradictory header stops a stalled body without fallback, and valid body identity measures all three phases',async t=>{
  const dir=mkdtempSync('/tmp/rig-transport-'),router=modelRoutes(false,dir);
  const calls:string[]=[];
  const server=createServer(async(req,res)=>{
    for await(const _ of req){}
    calls.push(req.url!);
    res.setHeader('Content-Type','application/json');
    res.setHeader('Rig-Deployment-Revision','blue-1');
    if(calls.length===1){
      res.setHeader('Rig-Model','wrong');
      res.flushHeaders();
      return;
    }
    if(calls.length===3)res.setHeader('Rig-Model','correct');
    res.end(JSON.stringify({text:'fixture',model:calls.length===3?'wrong':'correct'}));
  });
  t.after(()=>{router.close();server.closeAllConnections();server.close();rmSync(dir,{recursive:true,force:true})});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');
  const providers=['writer','spare'].map(id=>({id,kind:'gateway',label:id,url:'http://127.0.0.1:'+addr.port+'/'+id}));
  const {config,revision}=router.settings();
  const pin={reportedModel:'correct',deploymentRevision:'blue-1'};
  router.configure({revision,config:{...config,providers,routes:{...config.routes,chat:{provider:'writer',model:'alias',pin}},
    fallbacks:{chat:{provider:'spare',model:'second'}}},active:['writer','spare'],tokens:{}});
  const run=()=>router.runTracked('chat',{text:'fixture'},async()=>assert.fail(),AbortSignal.timeout(3000),undefined,
    async()=>{await new Promise(r=>setTimeout(r,8));return true});
  const observation=()=>router.settings().routeHistory.observations.find(row=>row.assignment.provider==='writer')!;
  await assert.rejects(run());
  const failed=observation();
  assert.equal(failed.pinFailures,1);
  assert.equal(typeof failed.lastHeaderWaitMs,'number');
  assert.equal(failed.lastBodyMs,null);
  assert.equal(failed.lastValidationMs,null);
  assert.equal(failed.p95HeaderWaitMs,null);
  assert.deepEqual((await run()).identity,pin);
  const passed=observation();
  const {p95HeaderWaitMs:headers,p95BodyMs:body,p95ValidationMs:validation}=passed;
  assert.ok(headers!==null&&headers>=0&&body!==null&&body>=0&&validation!==null&&validation>0);
  assert.ok(headers+body+validation<=passed.lastElapsedMs);
  await assert.rejects(run());
  assert.equal(observation().pinFailures,2);
  assert.equal(observation().validated,1);
  assert.equal(observation().p95ValidationMs,validation);
  assert.equal(calls.length,3);
  assert.ok(calls.every(call=>call.startsWith('/writer')));
});

test('direct record aliases persist locally, clear explicitly and rank only unambiguous references',async t=>{
  const {directSources,rankDirectSources,directSourceTarget}=await import('../src/direct/catalog.ts');
  const dir=mkdtempSync('/tmp/rig-records-');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const api=modelRoutes(false,dir);
  t.after(()=>api.close());
  const settings=api.settings(),config=settings.config;
  const issue={id:'tickets',provider:'github_issue',port:4722,project:'grove/daylist'};
  const pr={...issue,id:'reviews',provider:'github_pull'};
  const jira={id:'ops',port:4722,provider:'jira_issue',project:'OPS',tenant:'blue'};
  const other={...jira,id:'help',port:4723,tenant:'gold'};
  const raw=[issue,pr,jira,other,{id:'lab',provider:'gitlab_issue',port:4722,project:'7'}];
  const list=directSources(raw);
  for(const extra of [{...issue,id:'copy',project:'Grove/Daylist'},{...jira,id:'repeat',tenant:'green'},
    {...issue,id:'invalid',port:443},{...issue,id:'credentials',port:4727,token:'not-accepted'},
    {...pr,id:'pinned',port:4726,number:1}]){
    assert.throws(()=>api.configure({revision:settings.revision,config:{...config,directSources:[...raw,extra]},active:[]}));
  }
  assert.throws(()=>directSources(raw,[{id:'tickets'}]));
  const next=api.configure({revision:settings.revision,config:{...config,directSources:list},active:[]});
  const legacy=api.configure({revision:next.revision,config:{...config,timeout:31},active:[]});
  assert.deepEqual(legacy.config.directSources,list);
  const loaded=modelRoutes(false,dir);
  assert.deepEqual(loaded.settings().config.directSources,list);
  loaded.close();
  assert.deepEqual(api.configure({revision:legacy.revision,config:{...config,directSources:[]},active:[]}).config.directSources,[]);
  assert.deepEqual(directSourceTarget(list[0],7),{provider:issue.provider,port:4722,project:'grove/daylist',number:7});
  for(const q of ['OPS-42','tenant blue-ish OPS-42','grove/daylist#7','reviews#7 and tickets#7','tickets#0',
    'tickets#07','tickets#7 plus #8','Jira tickets#7','GitHub reviews#9007199254740992']){
    assert.ok(rankDirectSources(list,q).every(row=>row.number===undefined),q);
  }
  for(const [q,id] of [['reviews#42','reviews'],['7#42','lab'],['tenant blue OPS-42','ops'],['gold:OPS-42','help']]){
    const ranked=rankDirectSources(list,q);
    assert.equal(ranked[0].id,id);
    assert.equal(ranked[0].number,42,q);
    assert.ok(ranked.slice(1).every(row=>row.number===undefined));
  }
});
