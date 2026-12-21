import assert from 'node:assert/strict'
import {test,type TestContext} from 'node:test'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {spawn,spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {createDiscovery} from '../src/lab/manifest.ts'
import {mcpService,readSchema} from '../fixtures/lab/services.ts'

function local(t:TestContext){
  const dir=mkdtempSync('/tmp/rig-mcp-'),file=join(dir,'authorized.json')
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return {dir,file,save:(...sources:unknown[])=>writeFileSync(file,JSON.stringify({version:1,sources}))}
}

test('Explicit MCP manifest rejects executable directives, credentials, ambiguous and non-loopback sources before connection',async t=>{
  const {save,file}=local(t),discovery=createDiscovery()
  const source={id:'relay',fixture:'relay',protocol:'current'}
  for(const url of ['https://example.invalid/mcp','http://localhost:8080/mcp','http://127.0.0.1:80/mcp',
    'http://name@127.0.0.1:8080/mcp','http://127.0.0.1:8080/mcp?token=redact','http://127.0.0.1:8080/other']){
    save({id:'local',protocol:'current',url})
    await assert.rejects(discovery.discover(file),/manifest/)
  }
  for(const item of [{...source,command:'print'},{...source,headers:{}},{...source,fixture:'unknown'}]){
    save(item)
    await assert.rejects(discovery.discover(file),/manifest/)
  }
  save(source,source)
  await assert.rejects(discovery.discover(file),/manifest/)
  save(source)
  symlinkSync(file,file+'.json')
  await assert.rejects(discovery.discover(file+'.json'),/manifest/)
  await assert.rejects(discovery.discover('authorized.json'),/manifest/)
  writeFileSync(file,'{"version":1,"version":1,"sources":[]}')
  await assert.rejects(discovery.discover(file),/manifest/)
})

test('Explicit loopback MCP endpoint paginates live names, scopes feedback and withholds incomplete results',async t=>{
  const {save,file}=local(t)
  const methods:string[]=[]
  let names=['find_pr','get_build'],fault=false,calls=0,allowed=true,withdraw=false
  const service={names:()=>names,schema:readSchema,read:()=>{calls++;throw Error()}}
  const normal=mcpService(service),broken=mcpService(service,'cursorLoop')
  const server=createServer(async(req,res)=>{
    const chunks:Buffer[]=[]
    for await(const chunk of req)chunks.push(chunk)
    const body=Buffer.concat(chunks)
    methods.push(JSON.parse(body.toString()).method)
    if(withdraw&&methods.at(-1)==='tools/list')allowed=false
    assert.equal(req.url,'/mcp');assert.equal(req.method,'POST')
    assert.equal(req.headers.authorization,undefined);assert.equal(req.headers.cookie,undefined)
    assert.ok(!body.includes('never send this search'))
    const response=await (fault?broken:normal)(new Request(url,{method:'POST',headers:req.headers as Record<string,string>,body}))
    res.writeHead(response.status,Object.fromEntries(response.headers))
    res.end(Buffer.from(await response.arrayBuffer()))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.closeAllConnections();server.close()})
  const address=server.address()
  assert.ok(address&&typeof address==='object')
  const url='http://127.0.0.1:'+address.port+'/mcp'
  save({id:'local',url,protocol:'current'})
  const discovery=createDiscovery(async()=>{if(!allowed)throw Error()})
  const first=await discovery.discover(file)
  assert.deepEqual(first.entries.map(x=>x.name),names)
  assert.equal(methods.filter(x=>x==='tools/list').length,2)
  assert.ok(['server/discover','resources/list','resources/templates/list','prompts/list'].every(m=>methods.includes(m)))
  const voted=await discovery.rate(first.version,2,true)
  assert.equal(voted.entries[0].name,'get_build')
  assert.equal(voted.entries[0].helpful,true)
  await assert.rejects(discovery.rate(first.version,1,false),/latest/)
  const ranked=await discovery.rank('never send this search find_pr')
  assert.equal(ranked.entries[0].name,'find_pr')
  names=['find_pr','new_tool']
  const fresh=await discovery.refresh()
  assert.ok(fresh.entries.some(x=>x.name==='new_tool'))
  assert.ok(!fresh.entries.some(x=>x.name==='get_build'))
  names.push('get_build')
  assert.equal((await discovery.refresh()).entries.find(x=>x.name==='get_build')?.helpful,null)
  names=['setSLOBurnRates','listSLOBurnRates','fetchPullRequest']
  await discovery.refresh()
  const lookup=await discovery.rank('show slo burn rates')
  assert.equal(lookup.entries[0].name,'listSLOBurnRates')
  assert.ok(lookup.entries[0].reasons.includes('Name suggests a lookup'))
  assert.equal((await discovery.rank('set slo burn rates')).entries[0].name,'setSLOBurnRates')
  assert.equal((await discovery.rank('fetchPullRequest')).entries[0].name,'fetchPullRequest')
  fault=true
  await assert.rejects(discovery.refresh(),/incomplete/)
  await assert.rejects(discovery.rank('build'),/manifest/)
  fault=false
  await discovery.discover(file)
  allowed=false
  const before=methods.length
  await assert.rejects(discovery.refresh(),/incomplete/)
  assert.equal(methods.length,before)
  allowed=true;withdraw=true
  await assert.rejects(discovery.discover(file),/incomplete/)
  assert.equal(methods.slice(before).filter(m=>m==='tools/list').length,1)
  assert.equal(methods.at(-1),'tools/list')
  await assert.rejects(discovery.rank('build'),/manifest/)
  assert.equal(calls,0)
})

test('loopback catalogs refuse partial, malformed and duplicate wire fields before SDK selection',async t=>{
  const {save,file}=local(t)
  const serve=mcpService({names:()=>['get_size'],schema:readSchema,read:()=>{throw Error()}})
  let mode='ok',reads=0
  const server=createServer(async(req,res)=>{
    const parts:Buffer[]=[]
    for await(const part of req)parts.push(part)
    const body=Buffer.concat(parts)
    const {method,id}=JSON.parse(body.toString())
    if(method==='tools/call'||method==='resources/read')reads++
    if(method==='notifications/initialized'){res.writeHead(202).end();return}
    if(method!=='tools/list'){
      const normal=await serve(new Request(url,{method:'POST',headers:req.headers as Record<string,string>,body}))
      res.writeHead(normal.status,Object.fromEntries(normal.headers)).end(Buffer.from(await normal.arrayBuffer()))
      return
    }
    const raw=JSON.stringify({jsonrpc:'2.0',id,result:{resultType:'complete',ttlMs:0,cacheScope:'private',tools:[{name:'get_size',
      inputSchema:{type:'object',properties:{size:{type:'number',minimum:0.5}}}}]}})
    const duplicate=raw.replace('"inputSchema":','"input\\u0053chema":{"type":"null"},"inputSchema":')
    if(mode.startsWith('stream')){
      const data=raw.replace(',"result":',',\r\ndata: "result":')
      const next=mode==='stream-duplicate'?'data: '+duplicate+'\r\n\r\n':''
      res.writeHead(200,{'Content-Type':'text/event-stream'}).end(': hello\r\n\r\nevent: message\r\ndata: '+data+'\r\n\r\n'+next)
      return
    }
    res.setHeader('Content-Type','application/json')
    if(mode==='range')res.setHeader('Content-Range','bytes 0-9/20')
    if(mode==='part')res.statusCode=206
    if(mode==='trailer'){
      res.setHeader('Trailer','Content-Range')
      res.write(raw);res.addTrailers({'Content-Range':'bytes 0-9/20'});res.end();return
    }
    if(mode==='utf8'){
      const bytes=Buffer.from(raw);bytes[bytes.indexOf('size')]=0xff;res.end(bytes);return
    }
    res.end(mode==='duplicate'?duplicate:raw)
  })
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(()=>{server.closeAllConnections();server.close()})
  const addr=server.address();assert.ok(addr&&typeof addr!=='string')
  const url='http://127.0.0.1:'+addr.port+'/mcp'
  save({id:'catalog',url,protocol:'current'})
  const discovery=createDiscovery()
  for(const malformed of ['part','range','trailer','utf8','duplicate','stream-duplicate']){
    mode=malformed==='stream-duplicate'?'stream':'ok'
    assert.equal((await discovery.discover(file)).entries[0].name,'get_size')
    mode=malformed
    await assert.rejects(discovery.refresh(),/incomplete/,mode)
    await assert.rejects(discovery.rank('size'),/manifest/)
  }
  mode='ok'
  assert.equal((await discovery.discover(file)).entries[0].name,'get_size')
  assert.equal(reads,0)
})

test('Studio entry point enumerates current and legacy MCP fixtures, ranks and clears the active session',{timeout:30000},async t=>{
  const {dir,file,save}=local(t)
  save({id:'delivery',fixture:'relay',protocol:'current'},{id:'issue',fixture:'work',protocol:'legacy'})
  const rig=fileURLToPath(new URL('../rig',import.meta.url))
  const env={PATH:process.env.PATH,HOME:dir,HARNESS_HOME:join(dir,'profile'),NO_COLOR:'1'}
  const daemon=spawn(rig,['daemon'],{cwd:dir,env,stdio:['ignore','pipe','pipe']})
  try{
    await once(daemon.stdout,'data')
    const input=['/lab','/open 1','/mcp discover '+file,'/mcp rank Argus p95 latency','/mcp rate 1 yes',
      '/mcp refresh','/mcp clear','/quit',''].join('\n')
    const reply=spawnSync(rig,['studio'],{cwd:dir,env,input,encoding:'utf8',timeout:20_000})
    assert.equal(reply.status,0)
    const out=reply.stdout
    assert.doesNotMatch(out,/^  !/m)
    assert.match(out,/delivery current \/ tool read_monitoring/)
    assert.match(out,/issue legacy \/ tool read_forge/)
    assert.doesNotMatch(out,/issue legacy \/ tool read_tracker/)
    assert.match(out,/1 delivery current \/ tool read_monitoring · related · helpful/)
    assert.match(out,/Local MCP session cleared/)
    assert.ok(!out.includes(file))
  }finally{
    if(daemon.exitCode===null&&daemon.signalCode===null){
      const done=once(daemon,'exit');daemon.kill('SIGTERM');await done
    }
  }
})

test('Legacy MCP metadata only · prompts, resources, templates and skills stay separate from callable operations',async t=>{
  const {save,file}=local(t)
  const methods:string[]=[]
  let redirect=false
  const server=createServer(async(req,res)=>{
    const chunks:Buffer[]=[]
    for await(const chunk of req)chunks.push(chunk)
    const {id,method}=JSON.parse(Buffer.concat(chunks).toString())
    methods.push(method)
    if(redirect){
      res.writeHead(307,{location:'/other'})
      res.end();return
    }
    if(method==='notifications/initialized'){res.writeHead(202);res.end();return}
    const result:Record<string,unknown>={
      initialize:{protocolVersion:'2025-11-25',serverInfo:{name:'local-metadata',version:'1'},
        capabilities:{tools:{},resources:{},prompts:{},extensions:{'io.modelcontextprotocol/skills':{}}}},
      'tools/list':{tools:[{name:'get_ticket',inputSchema:{type:'object'}}]},
      'resources/list':{resources:[{name:'Runbook',uri:'fixture://private/runbook'}]},
      'resources/templates/list':{resourceTemplates:[{name:'Ticket',uriTemplate:'fixture://private/issues/{id}'}]},
      'prompts/list':{prompts:[{name:'inspect_changes',description:'prompt text must stay private'}]},
      'skills/list':{skills:[{uri:'fixture://private/incident-handover/SKILL.md',frontmatter:{
        name:'incident-handover',description:'Check current paging rotation'},resources:'dynamic'}],
        ttlMs:0,cacheScope:'private'}
    }
    res.writeHead(200,{'content-type':'application/json'})
    res.end(JSON.stringify({jsonrpc:'2.0',id,result:result[method]}))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.closeAllConnections();server.close()})
  const address=server.address()
  assert.ok(address&&typeof address==='object')
  const source={id:'ops',url:'http://127.0.0.1:'+address.port+'/mcp',protocol:'legacy'}
  save(source)
  const discovery=createDiscovery()
  const listed=await discovery.discover(file)
  assert.deepEqual(listed.entries.map(x=>x.kind).sort(),['prompt','resource','skill','template','tool'])
  assert.doesNotMatch(JSON.stringify(listed),/private|SKILL\.md|fixture:\/\//)
  assert.deepEqual(methods,['initialize','notifications/initialized','tools/list','resources/list',
    'resources/templates/list','prompts/list','skills/list'])
  save({...source,id:'changed'})
  await assert.rejects(discovery.refresh(),/incomplete/)
  assert.equal(methods.length,7)
  redirect=true
  await assert.rejects(discovery.discover(file),/incomplete/)
  assert.equal(methods.length,8)
})

test('MCP changes invalidate earlier pages and credential-shaped metadata never enters ranked choices',async t=>{
  let fault='',hidden='A';
  const methods:string[]=[];
  const server=createServer(async(req,res)=>{
    const parts:Buffer[]=[];
    for await(const chunk of req)parts.push(chunk);
    const {method,id,params}=JSON.parse(Buffer.concat(parts).toString());
    methods.push(method);
    if(method==='notifications/initialized'){res.writeHead(202).end();return}
    const second=params?.cursor==='more';
    const tools=['list_tokens','read_api_keys','lookup_customer_details_with_conflict_resolution',
      ...(hidden?['GhP_' + hidden.repeat(30)]:[])].map(name=>({name,inputSchema:{type:'object'}}));
    const resources=[{name:'Daily volume',uri:'local://internal/report',mimeType:'text/plain'},
      {name:'Bearer '+'Z'.repeat(22),uri:'local://internal/one'},
      {name:'Restricted inventory',uri:'local://internal/glpat-'+'Q'.repeat(23)},
      {name:'Open custom://internal/hidden',uri:'local://internal/two'}];
    const results:Record<string,unknown>={
      initialize:{protocolVersion:'2025-11-25',serverInfo:{name:'lab',version:'1'},
        capabilities:{tools:{},resources:{},prompts:{}}},
      'tools/list':{tools},'resources/list':second?{resources:resources.slice(1)}:{resources:resources.slice(0,1),nextCursor:'more'},
      'resources/templates/list':{resourceTemplates:[]},'prompts/list':{prompts:[]}
    };
    const response={jsonrpc:'2.0',id,result:results[method]};
    if(method==='resources/list'&&second&&fault){
      const notice={jsonrpc:'2.0',method:'notifications/'+fault};
      if(fault==='resources/updated'){
        res.writeHead(200,{'content-type':'text/event-stream'}).end('data: '+JSON.stringify(response)+'\n\ndata: '+
          JSON.stringify(notice).replace(',"method":',',\ndata: "method":')+'\n\n');
        return;
      }
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify([notice,response]));
      return;
    }
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(response));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  const address=server.address();assert.ok(address&&typeof address==='object');
  const sources=[{id:'usage',url:'http://127.0.0.1:'+address.port+'/mcp',protocol:'legacy'}];
  const d=createDiscovery();
  const first=await d.configured(sources);
  assert.equal(first.withheld,4);
  assert.deepEqual(first.entries.map(row=>row.name).sort(),['Daily volume','list_tokens','lookup_customer_details_with_conflict_resolution','read_api_keys']);
  assert.doesNotMatch(JSON.stringify(await d.rank('daily')),/GhP_|Bearer|ZZZZ|QQQQ|Restricted inventory|internal/);
  const voted=await d.refresh();
  hidden='B';
  assert.equal((await d.refresh()).version,voted.version);
  hidden='';
  const changed=await d.refresh();
  assert.notEqual(changed.version,voted.version);
  assert.equal(changed.withheld,3);
  for(const type of ['tools/list_changed','resources/list_changed','prompts/list_changed','resources/updated']){
    fault='';
    const good=await d.configured(sources);
    fault=type;
    methods.length=0;
    await assert.rejects(d.refresh(),/incomplete/,type);
    assert.deepEqual(methods.slice(-2),['resources/list','resources/list']);
    assert.equal(methods.filter(m=>m==='resources/list').length,2);
    const sent=methods.length;
    await assert.rejects(d.rate(good.version,1,true),/manifest/);
    await assert.rejects(d.refresh(),/manifest/);
    assert.equal(methods.length,sent);
  }
});

test('skills require terminal pagination, unique resources and cursors even after a usable earlier page',async t=>{
  let mode='ok',hits=0;
  const server=createServer(async(req,res)=>{
    const chunks:Buffer[]=[];
    for await(const chunk of req)chunks.push(chunk);
    const {id,method,params}=JSON.parse(Buffer.concat(chunks).toString());
    if(method==='notifications/initialized'){res.writeHead(202);res.end();return}
    const send=(result:unknown)=>res.writeHead(200,{'content-type':'application/json'})
      .end(JSON.stringify({jsonrpc:'2.0',id,result}));
    if(method==='initialize'){
      send({protocolVersion:'2025-11-25',serverInfo:{name:'lab',version:'1'},
        capabilities:{extensions:{'io.modelcontextprotocol/skills':{}}}});
      return;
    }
    assert.equal(method,'skills/list');
    hits++;
    const second=params?.cursor==='more';
    if(second&&mode==='incomplete'){res.writeHead(503).end();return}
    if(second&&mode==='limited'){res.writeHead(429,{'Retry-After':'60'}).end();return}
    const name=second&&mode!=='repeat'&&mode!=='duplicate'?'check-notes':'list-alerts';
    send({skills:[{uri:'fixture://private/'+name+'/SKILL.md',frontmatter:{name,description:'Review private signals'},
      resources:'dynamic'}],ttlMs:0,cacheScope:'private',
      ...(!second||mode==='repeat'||mode==='repeat-cursor'?{nextCursor:'more'}:{})});
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  const address=server.address();assert.ok(address&&typeof address==='object');
  const sources=[{id:'pages',url:'http://127.0.0.1:'+address.port+'/mcp',protocol:'legacy'}];
  const discovery=createDiscovery();
  const clean=await discovery.configured(sources);
  assert.equal(hits,2);assert.deepEqual(clean.entries.map(row=>row.name).sort(),['check-notes','list-alerts']);
  assert.doesNotMatch(JSON.stringify(clean),/SKILL\.md|private signals/);
  for(mode of ['repeat','repeat-cursor','duplicate','incomplete','limited']){
    const before:number=hits;
    await assert.rejects(discovery.configured(sources),mode==='limited'?/rate limited/:/incomplete/);
    assert.equal(hits,before+2);
    await assert.rejects(discovery.rate(clean.version,1,true),/manifest/);
  }
  const count=hits;
  await assert.rejects(discovery.configured(sources),/rate limited/);
  assert.equal(hits,count);
});

test('Browser MCP and Studio refuse disabled Relay even while work.get succeeds, and regrant cannot revive old votes',{timeout:20000},async t=>{
  const {dir,file,save}=local(t)
  save({id:'demo',fixture:'relay',protocol:'current'})
  const root=fileURLToPath(new URL('../',import.meta.url)),rig=join(root,'rig')
  const env={PATH:process.env.PATH,HOME:dir,HARNESS_HOME:join(dir,'profile'),NO_COLOR:'1'}
  const app=spawn(process.execPath,['scripts/setup.ts','--local','--no-open','--no-voice','--mcp-manifest',file],
    {cwd:root,env,stdio:['ignore','pipe','ignore']})
  const done=once(app,'close')
  const rpc=(operation:string,input:object={},projectId?:string)=>{
    const r=spawnSync(rig,['rpc'],{cwd:dir,env,input:JSON.stringify({operation,projectId,input}),encoding:'utf8',timeout:5000})
    const reply=JSON.parse(r.stdout)
    assert.equal(reply.ok,true,operation)
    return reply.result
  }
  try{
    let text='',link:RegExpExecArray|null=null
    for await(const chunk of app.stdout.iterator({destroyOnReturn:false})){
      text+=chunk
      link=/(http:\/\/127\.0\.0\.1:\d+)\/#key=([0-9a-f]{64})/.exec(text)
      if(link)break
    }
    assert.ok(link)
    const [,origin,key]=link
    const {contextId}=rpc('project.list')
    const {projectId,items}=rpc('lab.seed',{contextId,route:'mixed'})
    const {workItemId,taskId}=items[0]
    const {sessionId}=rpc('session.open',{contextId,workItemId,taskId},projectId)
    const binding={contextId,workItemId,taskId,sessionId}
    const request=async(operation:string,extra:object={},expected=200)=>{
      const r=await fetch(origin+'/api/mcp',{method:'POST',signal:AbortSignal.timeout(4000),
        headers:{origin,'content-type':'application/json','x-rig-session':key},
        body:JSON.stringify({projectId,...binding,operation,...extra})})
      assert.equal(r.status,expected)
      const value=await r.json() as {code?:string,version:string,entries:{helpful:boolean|null}[]}
      if(expected===403){assert.equal(value.code,'ACCESS_LOST');assert.ok(!value.entries)}
      return value
    }
    const access=(enabled:boolean,expectedRevision:string)=>rpc('lab.access',{contextId,enabled,expectedRevision},projectId)
    const list=await request('discover')
    await request('rate',{version:list.version,index:1,helpful:true})
    access(false,'1')
    assert.equal(rpc('work.get',binding,projectId).taskId,taskId)
    await request('refresh',{},403)
    await request('discover',{},403)
    const studio=spawnSync(rig,['studio'],{cwd:dir,env,encoding:'utf8',timeout:5000,
      input:'/open 1\n/mcp discover '+file+'\n/quit\n'})
    assert.match(studio.stdout,/Workspace access changed/)
    assert.doesNotMatch(studio.stdout,/read_monitoring/)
    access(true,'2')
    const fresh=await request('discover')
    assert.ok(fresh.entries.length>0&&fresh.entries.every(x=>x.helpful===null))
    access(false,'3');access(true,'4')
    await request('rate',{version:fresh.version,index:1,helpful:true},403)
    assert.ok((await request('discover')).entries.every(x=>x.helpful===null))
  }finally{
    if(app.exitCode===null&&app.signalCode===null)app.kill('SIGTERM')
    await done
  }
})
