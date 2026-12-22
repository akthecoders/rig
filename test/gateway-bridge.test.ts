import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createMcpHandler,Server} from '@modelcontextprotocol/server';
import {type Data} from '../src/contracts.ts';
import {bridgePins,bridgeService,demoService,GatewayRateLimit,startGateway} from '../src/gateway/index.ts';
import {readTool,toolResult} from '../src/gateway/wire.ts';
import {discoverGoalNames,readGoalResource,pairGateway} from '../src/lab/manifest.ts';

const token=()=>randomBytes(32).toString('hex');
test('MCP callers cannot extend a provider pause by polling the gateway early',async t=>{
  const bearer=token(),actor={organization:'sample',subject:'engineer',session:'fixture',revision:'1',expiresAt:Date.now()+60000};
  const sample=demoService({version:1,revision:'1',records:[{id:'manual',revision:'1',kind:'resource',name:'Notes',text:'Guide'}]});
  let now=performance.now(),calls=0;
  t.mock.method(performance,'now',()=>now);
  const gateway=await startGateway({bearer,context:()=>actor,service:{...sample,
    async list(){calls++;throw new GatewayRateLimit(calls===1?5:12)}}});
  t.after(()=>gateway.close());
  const ask=async(seconds:number)=>{
    const response=await fetch(gateway.url,{method:'POST',headers:{authorization:'Bearer '+bearer,'content-type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'resources/list',params:{}})});
    await response.text();
    assert.equal(response.status,429);
    assert.equal(response.headers.get('retry-after'),String(seconds));
  };
  await ask(5);
  now+=4550;await ask(1);assert.equal(calls,1);
  now+=451;await ask(12);assert.equal(calls,2);
});

async function upstream(t:TestContext,protocol:'current'|'legacy',full=false){
  const actor={organization:'sample',subject:'operator',session:'private',revision:'1',expiresAt:Date.now()+180000};
  const body='The Returns team owns Catalog.',handle=token(),catalog=token(),bearer=token();
  const name={name:'fixture',version:'1.0.0'};
  const guide={uri:'manual://docs/guide',name:'Guide',mimeType:'text/plain'};
  const extra={uri:'manual://docs/extra',name:'Second',mimeType:'text/plain'};
  const guides=Array.from({length:120},(_,i)=>({...guide,uri:guide.uri+i,name:'Guide '+i}));
  const served={requests:0,pages:0,reads:0,tools:0,catalog,body,paused:false,drift:false,double:false,change:0};

  const handler=createMcpHandler(()=>{
    const server=new Server(name,{capabilities:{resources:{},tools:{}}});
    server.setRequestHandler('resources/list',({params})=>{
      served.pages++;
      if(full){
        const start=Number(params?.cursor??0);
        const resources=guides.slice(start,start+4);
        if(served.change&&served.pages>=served.change&&start===0)resources[0]={...resources[0],name:'Replaced'};
        return {resources,...(start<116&&{nextCursor:String(start+4)})};
      }
      if(!params?.cursor)return {resources:[extra],nextCursor:'second'};
      assert.equal(params.cursor,'second');
      return {resources:[served.drift?{...guide,name:'Changed'}:guide]};
    });
    server.setRequestHandler('resources/read',({params})=>{
      assert.equal(params.uri,full?guides[0].uri:guide.uri);served.reads++;
      return {contents:[{uri:params.uri,mimeType:guide.mimeType,text:served.body}]};
    });
    server.setRequestHandler('tools/list',()=>({tools:[readTool]}));
    server.setRequestHandler('tools/call',({params})=>{
      assert.equal(params.name,readTool.name);assert.equal(params.arguments?.handle,handle);
      served.tools++;return toolResult(handle,served.body);
    });
    return server;
  },{responseMode:'json',logger:{}});
  const host=createServer(async(req,res)=>{
    served.requests++;
    if(req.method!=='POST'||req.url!=='/mcp'||req.headers.authorization!=='Bearer '+bearer)return res.writeHead(403).end();
    if(served.paused)return res.writeHead(429,{'retry-after':'5'}).end();
    const parts:Buffer[]=[];
    for await(const piece of req)parts.push(piece);
    const headers=new Headers();
    for(const key of ['content-type','accept','mcp-name','mcp-method','mcp-protocol-version']){
      const value=req.headers[key];if(typeof value==='string')headers.set(key,value);
    }
    const response=await handler.fetch(new Request('http://127.0.0.1:'+req.socket.localPort+'/mcp',{
      headers,method:'POST',body:Buffer.concat(parts)}));
    const part=Buffer.from(await response.arrayBuffer());
    const result=served.double?Buffer.concat([part,part]):part;
    res.writeHead(response.status,{'content-type':response.headers.get('content-type')??'application/json','rig-mcp-catalog':served.catalog,'content-length':result.length}).end(result);
  });
  host.listen(0,'127.0.0.1');await once(host,'listening');
  t.after(()=>host.close());
  const socket=host.address();assert.ok(socket&&typeof socket!=='string');
  const approved={port:socket.port,protocol,server:name,catalog,revision:'1',records:full?
    guides.map((descriptor,i)=>({id:'g'+i,kind:'resource',revision:'1',name:descriptor.name,uri:descriptor.uri,descriptor,text:body})):[
    {id:'guide',kind:'resource',revision:'1',name:'Support manual',uri:guide.uri,descriptor:guide,text:body},
    {id:'lookup',kind:'tool',revision:'1',name:'Catalog owner',handle,descriptor:readTool,text:body}]};
  const pins=bridgePins(actor,approved);
  return {approved,actor,served,body,pins,upstreamKey:bearer,bridge:{...pins,bearer}};
}

async function launch(t:TestContext,config:Data){
  const proc=spawn(process.execPath,['scripts/mcp-gateway.ts'],{stdio:'pipe',env:{},timeout:30000});
  const finished=once(proc,'close');
  t.after(async()=>{if(proc.exitCode===null&&!proc.killed)proc.kill('SIGTERM');await finished});
  proc.stdin.end(JSON.stringify(config));
  const rows=createInterface({input:proc.stdout});
  const first=await rows[Symbol.asyncIterator]().next();
  assert.ok(!first.done,'Gateway did not produce its private startup receipt.');
  return JSON.parse(first.value) as Data;
}

for(const protocol of ['current','legacy'] as const)test('installed '+protocol+' gateway bridges only approved reads and checks the current session',async t=>{
  const {actor,served,body,approved,bridge,pins,upstreamKey}=await upstream(t,protocol);
  const receipt=await launch(t,{version:2,action:'pins',context:actor,bridge:approved});
  assert.deepEqual(receipt,{version:2,binding:pins.binding,records:pins.records.map(({descriptor,digest})=>({descriptor,digest}))});
  assert.equal(served.requests,0);
  const bearer=token(),info=await launch(t,{version:2,context:actor,bearer,bridge});
  assert.equal(info.expiresAt,actor.expiresAt);
  assert.equal(served.requests,0);
  const source={id:'enterprise',protocol:'current' as const,url:info.url};
  t.after(pairGateway({version:1,source,bearer,expiresAt:actor.expiresAt}));
  const discover=()=>discoverGoalNames([source],async()=>{});
  const listing=await discover(),resources=listing.entries.filter(row=>row.kind==='resource');
  const out=JSON.stringify({info,receipt,listing});
  for(const hidden of [body,'manual://docs',upstreamKey,bearer,'Second'])assert.equal(out.includes(hidden),false);
  assert.ok(served.pages>=2);
  assert.equal(served.reads+served.tools,0);
  assert.equal(resources.length,2);
  for(const kind of ['resource','tool']){
    const row=resources.find(r=>r.name.includes('Tool read')===(kind==='tool'));
    assert.ok(row);
    assert.equal(row.readMethod,kind==='tool'?'tools/call':undefined);
    const wrong=row.readMethod===undefined?'tools/call':undefined;
    const prior=served.reads+served.tools;
    await assert.rejects(readGoalResource(source,row.stamp,()=>{},undefined,wrong));
    assert.equal(served.reads+served.tools,prior);
    assert.equal(await readGoalResource(source,row.stamp,()=>{},undefined,row.readMethod),body);
  }
  assert.equal(served.reads,1);assert.equal(served.tools,1);
  served.catalog=token();
  await assert.rejects(discover());
  const calls=served.requests;
  await assert.rejects(discover());
  assert.equal(served.requests,calls);
});

test('bridge access is scoped to the authority and immutable approved descriptors',async t=>{
  const {actor,served,bridge}=await upstream(t,'current');
  assert.throws(()=>bridgeService({...actor,subject:'other'},bridge));
  assert.throws(()=>bridgeService(actor,{...bridge,port:bridge.port+1}));
  const service=bridgeService(actor,bridge);
  t.after(service.close);
  const list=()=>service.list(actor,new AbortController().signal);
  served.paused=true;
  await assert.rejects(list(),GatewayRateLimit);
  served.paused=false;
  const count=served.requests;
  await assert.rejects(list(),GatewayRateLimit);
  assert.equal(served.requests,count);
  assert.equal(service.active(),true);
  const fresh=bridgeService(actor,bridge);
  t.after(fresh.close);
  served.drift=true;
  await assert.rejects(fresh.list(actor,new AbortController().signal));
  assert.equal(fresh.active(),false);
  assert.equal(served.tools+served.reads,0);
});


test('legacy bridge rejects a second event before accepting a catalog',async t=>{
  const {actor,served,bridge}=await upstream(t,'legacy');
  served.double=true;
  const service=bridgeService(actor,bridge);
  t.after(service.close);
  await assert.rejects(service.list(actor,new AbortController().signal));
  assert.equal(served.requests,1);
  assert.equal(served.reads+served.tools+served.pages,0);
});


for(const protocol of ['current','legacy'] as const)test('large '+protocol+' MCP catalog validates both ends without a full walk on each inner page',async t=>{
  const {actor,served,bridge,body}=await upstream(t,protocol,true);
  const bearer=token(),info=await launch(t,{version:2,context:actor,bearer,bridge,pageSize:4});
  const source={id:'manuals',protocol:'current' as const,url:info.url};
  t.after(pairGateway({version:1,source,bearer,expiresAt:actor.expiresAt}));
  const list=()=>discoverGoalNames([source],async()=>{});
  const {entries}=await list();
  const rows=entries.filter(r=>r.kind==='resource');
  assert.equal(rows.length,120);
  assert.ok(served.pages>=60&&served.pages<=120,served.pages+' pages');
  assert.ok(served.requests>served.pages+25);
  assert.equal(served.reads,0);
  const first=rows.find(row=>row.name==='Guide 0')!;
  assert.ok(first);
  assert.equal(await readGoalResource(source,first.stamp,()=>{}),body);
  assert.equal(served.reads,1);
  served.change=served.pages+31;
  await assert.rejects(list());
  assert.equal(served.reads,1);
  assert.ok(served.requests<600);
});
