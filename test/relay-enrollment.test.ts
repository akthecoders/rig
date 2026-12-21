import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {createServer} from 'node:http';
import {authorizedEnrollment,previewEnrollment} from '../src/provider-relay/enrollment.ts';
import {AccessLost} from '../src/provider-relay/service.ts';
import type {Data} from '../src/contracts.ts';

const secret=()=>randomBytes(32).toString('hex');
function settings(){
  const context={organization:'example',subject:'ari',revision:'1',session:'foreground',expiresAt:Date.now()+90000};
  const destinations=[
    {provider:'github_issue',serverName:'api.github.com',address:'192.0.2.2'},
    {provider:'confluence_page',serverName:'example.atlassian.net',address:'192.0.2.3',publicPage:true},
    {provider:'prometheus',serverName:'metrics.example.org',address:'192.0.2.4'},
    {provider:'loki',serverName:'logs.example.org',address:'192.0.2.5'}];
  const window={labels:{service:'store',environment:'prod'},rangeSeconds:300};
  const policy={version:1,records:[
    {key:'story',provider:'github_issue',project:'acme/demo',number:7},
    {key:'prd',provider:'confluence_page',tenant:'example',project:'42',number:8}],
    metrics:[{...window,metric:'latency_p95_ms'}],logs:[{...window,category:'error'}],
    feed:{kind:'assignment',instance:'requests',task:'story',requirement:'prd',assignee:'17'}};
  const review={version:2,action:'preview',context,policy,destinations};
  const {binding}=previewEnrollment(review);
  const credentials=destinations.map(({provider})=>({provider,authorization:'Bearer '+secret()}));
  const input={...review,action:'start',binding,confirmed:true,bearer:secret(),credentials};
  return {review,input};
}

async function launch(t:TestContext,value:Data){
  const child=spawn(process.execPath,['scripts/provider-relay.ts'],{env:{},stdio:'pipe',timeout:10000});
  const closed=once(child,'close');
  let stderr='';
  child.stderr.on('data',chunk=>stderr+=chunk.toString());
  t.after(async()=>{
    if(child.exitCode===null&&!child.killed)child.kill('SIGTERM');
    await closed;
    assert.equal(stderr,'');
  });
  const rows=createInterface({input:child.stdout});
  child.stdin.end(JSON.stringify(value));
  const first=await rows[Symbol.asyncIterator]().next();
  assert.ok(!first.done,'No startup receipt.');
  const info=JSON.parse(first.value) as Data;
  for(const hidden of [value.bearer,value.ingress,value.context.subject,...(value.credentials??[]).map((c:Data)=>c.authorization)])
    if(hidden)assert.ok(!JSON.stringify(info).includes(hidden));
  return info;
}

test('operator preview binds selectors, subject, site, credentials and time before any network operation',async t=>{
  const {input,review}=settings();
  const {policy,destinations,context,credentials,bearer}=input;
  const [git,wiki,...others]=destinations;
  const preview=await launch(t,review);
  assert.equal(preview.binding,input.binding);
  assert.equal(preview.destinations.length,4);
  assert.equal(preview.feed,'assignment');
  assert.throws(()=>previewEnrollment({...review,bearer}));
  assert.throws(()=>previewEnrollment({...review,destinations:[git,{...wiki,serverName:'other.atlassian.net'},...others]}));
  assert.throws(()=>previewEnrollment({...review,destinations:[git,{...wiki,publicPage:false},...others]}));
  assert.throws(()=>previewEnrollment({...review,destinations:[{...git,address:'127.0.0.1'},wiki,...others]}));
  assert.throws(()=>previewEnrollment({...review,destinations:[git,git,...others]}));
  assert.throws(()=>authorizedEnrollment({...input,confirmed:false}));
  assert.throws(()=>authorizedEnrollment({...input,credentials:credentials.slice(1)}));
  assert.throws(()=>authorizedEnrollment({...input,credentials:credentials.map(c=>({...c,authorization:'Bearer '+bearer}))}));
  assert.throws(()=>authorizedEnrollment({...input,context:{...context,revision:'2'}}));
  assert.throws(()=>authorizedEnrollment({...input,policy:{...policy,records:[{...policy.records[0],number:9},policy.records[1]]}}));
  assert.throws(()=>authorizedEnrollment({...input,policy:{...policy,metrics:[{...policy.metrics[0],rangeSeconds:600}]}}));
  const {service}=authorizedEnrollment(input);
  const signal=new AbortController().signal;
  await assert.rejects(service({context,provider:'github_issue',path:'/repos/acme/demo/issues/9'},signal),AccessLost);
  await assert.rejects(service({context:{...context,subject:'other'},provider:'github_issue',path:'/repos/acme/demo/issues/7'},signal),AccessLost);
  await assert.rejects(service({context,provider:'prometheus',path:'/api/v1/query?query=free&time='+Date.now()},signal),AccessLost);
  const startup=await launch(t,input);
  assert.equal(startup.expiresAt,input.context.expiresAt);
  assert.match(startup.url,/^http:\/\/127\.0\.0\.1:\d+$/);
  const denied=await fetch(startup.url+'/not-selected',{headers:{authorization:'Bearer '+bearer}});
  assert.equal(denied.status,409);
});

test('controlled relay command serves a selected record and keeps the private reader credential on loopback',async t=>{
  const {input}=settings();
  let reads=0;
  const server=createServer((req,res)=>{
    reads++;
    assert.equal(req.method,'GET');
    assert.equal(req.url,'/repos/acme/demo/issues/7');
    assert.equal(req.headers.authorization,undefined);
    const repo='https://api.github.com/repos/acme/demo';
    const record=JSON.stringify({id:12,number:7,url:repo+'/issues/7',repository_url:repo,state:'open',
      title:'Stay on the same list',body:'Remember the current view.',
      created_at:'2026-01-01T04:00:00Z',updated_at:'2026-01-02T12:00:00Z'});
    res.writeHead(200,{'content-type':'application/json','content-length':Buffer.byteLength(record)}).end(record);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  const socket=server.address();assert.ok(socket&&typeof socket!=='string');
  const {url}=await launch(t,{version:1,context:input.context,bearer:input.bearer,upstreamPort:socket.port,
    policy:{version:1,records:[input.policy.records[0]]}});
  const issue=url+'/repos/acme/demo/issues/7';
  assert.equal((await fetch(issue)).status,401);
  assert.equal(reads,0);
  const response=await fetch(issue,{headers:{authorization:'Bearer '+input.bearer}});
  assert.equal(response.status,200);
  assert.match(await response.text(),/Remember the current view/);
  assert.equal(reads,1);
});


test('a reviewed service subscription restricts new incident lookups to the enrolled relay',async t=>{
  const context=settings().input.context;
  const feed={kind:'pagerduty',serviceId:'P1',instance:'ops',assignee:'U1',maxIncidents:2};
  const input={version:2,action:'preview',context,policy:{version:1,feed},issuerScope:true,
    destinations:[{provider:'pagerduty',serverName:'api.pagerduty.com',address:'192.0.2.3'}]};
  const reviewed=previewEnrollment(input);
  assert.deepEqual(reviewed.pages,{mode:'service',maxIncidents:2});
  assert.match(reviewed.issuerScope!,/^[0-9a-f]{64}$/);
  for(const patch of [{maxIncidents:9},{maxIncidents:0},{incidentId:'I1'}])
    assert.throws(()=>previewEnrollment({...input,policy:{version:1,feed:{...feed,...patch}}}));
  const start={...input,action:'start',confirmed:true,binding:reviewed.binding,bearer:secret(),ingress:secret(),
    credentials:[{provider:'pagerduty',authorization:'Token token='+secret()}]};
  for(const patch of [{issuerScope:undefined},{context:{...context,subject:'other'}},
    {policy:{version:1,feed:{...feed,maxIncidents:3}}}])assert.throws(()=>authorizedEnrollment({...start,...patch}));
  const approved=authorizedEnrollment(start);
  const r={context,provider:'pagerduty' as const,path:'/incidents/I1'};
  await assert.rejects(approved.service(r,new AbortController().signal),AccessLost);
  await assert.rejects(approved.service({...r},new AbortController().signal),AccessLost);
  const receipt=await launch(t,start);
  assert.equal(receipt.issuerScope,reviewed.issuerScope);
  assert.equal(receipt.subscription.maxIncidents,2);
});
