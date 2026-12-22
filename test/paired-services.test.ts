import {test,type TestContext} from 'node:test';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {setTimeout as pause} from 'node:timers/promises';
import {enrollRelay,incidentFeed,pairedFeeds} from '../src/incident-feed.ts';
import {providerRelayState} from '../src/direct/relay.ts';
import {lokiQuery,readLoki} from '../src/direct/loki.ts';
import {prometheusQuery,readPrometheus} from '../src/direct/prometheus.ts';
import {readDirect} from '../src/direct/index.ts';
import {startProviderRelay,type ProviderContext} from '../src/provider-relay/index.ts';
import {siteGrant} from '../src/journey-grant.ts';
import {journeyHeaders,journeyHTML,journeyPath,journeyTarget} from '../src/journey-transport.ts';
import {digest,type Data} from '../src/contracts.ts';

function credentials(){
  const user:ProviderContext={organization:'northwind',subject:'engineer',session:'session-A',revision:'1',expiresAt:Date.now()+90000};
  return {user,projectId:String(randomUUID()),contextId:randomUUID(),
    bearer:randomBytes(32).toString('hex'),ingress:randomBytes(32).toString('hex')};
}
function enrollment(relay:Awaited<ReturnType<typeof startProviderRelay>>,access:ReturnType<typeof credentials>){
  const {projectId,bearer,user}=access;
  const cancel=enrollRelay({projectId,bearer,port:relay.port,expiresAt:user.expiresAt,
    subscription:relay.subscription,format:relay.format,...(relay.assignmentScope&&{assignmentScope:relay.assignmentScope}),
    ...(relay.issuerScope&&{issuerScope:relay.issuerScope})},()=>true);
  const pairing=pairedFeeds(p=>p===projectId).find(row=>row.config.url===relay.url+'/rig/v1/events');
  assert.ok(pairing);assert.ok(!JSON.stringify(pairing).includes(bearer));
  return {...pairing,cancel};
}
const encode=(data:Data)=>Buffer.from(JSON.stringify(data));
async function waitFor(ready:()=>boolean,ms=6500){
  const until=performance.now()+ms;
  while(!ready()&&performance.now()<until)await pause(40);
  assert.ok(ready());
}
const labels={service:'shop',environment:'prod'};
test('a paired assignment imports both reviewed source versions once and stops on reassignment',async t=>{
  const access=credentials(),{projectId,contextId,user,bearer}=access;
  const repo='https://api.github.com/repos/acme/demo';
  let active=true;
  const visits:string[]=[];
  const relay=await startProviderRelay({context:()=>user,bearer,policy:{version:1,records:[
    {key:'task',provider:'github_issue',project:'acme/demo',number:7},
    {key:'spec',provider:'confluence_page',project:'42',tenant:'example',number:8}],
    feed:{kind:'assignment',instance:'ops',task:'task',requirement:'spec',assignee:'17'}},
    service:async({provider,path,context})=>{
      assert.deepEqual(context,user);
      visits.push(path);
      if(provider==='github_issue')return encode({id:701,number:7,url:repo+'/issues/7',repository_url:repo,state:'open',
        assignees:[{id:active?17:18}],title:'Keep overdue items visible',body:'List incomplete tasks first.',
        created_at:'2026-01-01T04:00:00Z',updated_at:'2026-01-02T12:00:00Z'});
      assert.equal(provider,'confluence_page');
      return encode({visibility:'public',id:'8',spaceId:'42',title:'Sorting rules',status:'current',createdAt:'2026-01-01T12:00:00Z',
        version:{number:3,createdAt:'2026-01-03T12:00:00Z'},_links:{base:'https://example.atlassian.net/wiki'},
        body:{atlas_doc_format:{representation:'atlas_doc_format',value:JSON.stringify({type:'doc',version:1,
          content:[{type:'paragraph',content:[{type:'text',text:'Use due date as the second key.'}]}]})}}});
    }});
  t.after(()=>relay.close());
  const {config,cancel}=enrollment(relay,access);t.after(cancel);
  const events:Data[]=[];
  const feed=incidentFeed((p,c,e,_o,admission)=>{
    admission!.check();assert.equal(p,projectId);assert.equal(c,contextId);events.push(e);return true;
  });
  t.after(feed.stop);
  assert.throws(()=>feed.start(randomUUID(),contextId,config));
  assert.throws(()=>feed.start(projectId,contextId,{...config,token:'replacement'}));
  assert.throws(()=>feed.start(projectId,contextId,{...config,subscription:{...config.subscription,purpose:'goal'}}));
  assert.equal(visits.length,0);
  const response=await fetch(config.url);
  assert.equal(response.status,401);await response.text();
  feed.start(projectId,contextId,config);
  await waitFor(()=>events.length===1||!!feed.status().lastError);
  assert.equal(feed.status().lastError,undefined);
  assert.equal(events[0].type,'task.assigned');
  assert.match(events[0].data.inputs[0].text,/List incomplete tasks first/);
  assert.match(events[0].data.inputs[1].text,/Requirement version 3.*2026-01-03/);
  assert.deepEqual(visits,['/repos/acme/demo/issues/7','/wiki/api/v2/pages/8?body-format=atlas_doc_format','/repos/acme/demo/issues/7']);
  const target={port:relay.port,project:'acme/demo',number:7,provider:'github_issue' as const};
  await assert.rejects(readDirect(target));
  await assert.rejects(readDirect(target,undefined,randomUUID()));
  assert.equal(visits.length,3);
  const selected=await readDirect(target,undefined,projectId);
  assert.match(JSON.stringify(selected),/incomplete tasks/);
  active=false;
  await waitFor(()=>!feed.status().running);
  assert.match(feed.status().lastError??'',/reassigned/);
  assert.equal(providerRelayState(relay.port),'ended');assert.equal(events.length,1);
  assert.throws(()=>feed.start(projectId,contextId,config));
});
test('page ingress authenticates, deduplicates, relates signals to the reviewed incident, and withdraws',async t=>{
  const access=credentials(),{bearer,ingress,user,projectId,contextId}=access;
  const relay=await startProviderRelay({context:()=>user,bearer,ingress,
    policy:{version:1,feed:{kind:'pagerduty',instance:'ops',serviceId:'P1',incidentId:'I1',assignee:'U1',labels,
      evidence:['metrics','logs','release'],release:{repository:'acme/demo',repositoryId:9,deploymentId:12,commit:'a'.repeat(40)}},
      metrics:[{metric:'queue_depth',rangeSeconds:300,labels}],logs:[{category:'error',rangeSeconds:300,labels}]},
    service:async()=>{throw Error('No external read expected.')}});
  t.after(()=>relay.close());
  const {config,cancel}=enrollment(relay,access);t.after(cancel);
  const now=Date.now()-5000,at=new Date(now).toISOString();
  const page={event:{id:'x',resource_type:'incident',event_type:'incident.triggered',occurred_at:at,
    data:{id:'I1',type:'incident',status:'triggered',service:{id:'P1',type:'service_reference'},
      assignments:[{assignee:{id:'U1',type:'user_reference'}}]}}};
  async function post(path:string,value:Data,badge=ingress){
    const res=await fetch(relay.url+'/rig/v1/'+path,{method:'POST',headers:{'Content-Type':'application/json',
      'Authorization':'Bearer '+badge},body:JSON.stringify(value)});
    await res.text();return res.status;
  }
  assert.equal(await post('pagerduty',page,bearer),401);
  assert.equal(await post('pagerduty',page),202);
  assert.equal(await post('pagerduty',page),204);
  const envelope={version:1,serviceId:'P1',instance:'ops',incidentId:'I1',parentId:'x',labels};
  const metric={...envelope,signal:{kind:'metrics',id:'m1',at,metric:'queue_depth',value:3,samples:8,windowSeconds:300,
    baseline:{at:new Date(now-300000).toISOString(),value:1,samples:8,windowSeconds:300}}};
  assert.equal(await post('evidence',metric),202);
  assert.equal(await post('evidence',metric),204);
  assert.equal(await post('evidence',{...envelope,signal:{kind:'logs',id:'l1',at,pattern:'error',count:1,windowSeconds:300}}),202);
  const repo='https://api.github.com/repos/acme/demo',deployment=repo+'/deployments/12';
  assert.equal(await post('evidence',{...envelope,deployment:{action:'created',repository:{full_name:'acme/demo',id:9,url:repo},
    deployment:{id:12,url:deployment,sha:'a'.repeat(40),created_at:at,environment:'prod'},
    deployment_status:{state:'success',id:55,created_at:at,environment:'prod',deployment_url:deployment,url:deployment+'/statuses/55'}}}),202);
  const get=(cursor?:string)=>fetch(config.url,{headers:{authorization:'Bearer '+bearer,...(cursor?{'rig-feed-after':cursor}:{})}});
  const first=await get(),again=await get();
  assert.equal(first.status,200);assert.equal(first.headers.get('rig-feed-cursor'),again.headers.get('rig-feed-cursor'));
  assert.equal(await first.text(),await again.text());
  const ids=new Set<string>(),seen:string[]=[];
  const feed=incidentFeed((_p,_c,e,_o,admission)=>{
    admission!.check();
    if(ids.has(e.id))return false;
    ids.add(e.id);seen.push(admission!.provider?.signal?.kind??'page');return true;
  });
  t.after(feed.stop);feed.start(projectId,contextId,config);
  await waitFor(()=>seen.length===4||!!feed.status().lastError,18000);
  assert.deepEqual(seen,['page','metrics','logs','release']);
  assert.equal(feed.status().processed,4);assert.equal(feed.status().enrollment?.duplicates,3);
  assert.equal(await post('withdraw',{version:1,serviceId:'P1',instance:'ops',incidentId:'I1'}),410);
  await waitFor(()=>!feed.status().running);
  assert.match(feed.status().lastError??'',/withdrew/);
  assert.deepEqual(pairedFeeds(p=>p===projectId),[]);
});
test('narrow monitoring reads withhold conflicting or unauthorized aggregates and check the current user',async t=>{
  const {user,bearer}=credentials();
  let access=true,count=4;
  const target={metric:'queue_depth',rangeSeconds:300 as const,labels};
  const search={category:'error' as const,rangeSeconds:300 as const,labels};
  let upstream=0,full=false;
  const relay=await startProviderRelay({context:()=>access?user:undefined,bearer,
    policy:{version:1,metrics:[target],logs:[search]},
    service:async({path,provider})=>{
      upstream++;
      const stamp=Number(new URL('http://127.0.0.1'+path).searchParams.get('time'));
      if(provider==='loki')return encode({status:'success',data:{resultType:'vector',stats:{ignored:true},
        result:[{metric:labels,value:[stamp/1e9,String(count)]}]}});
      return encode({status:'success',data:{resultType:'matrix',
        result:[{metric:{...labels,__name__:target.metric},values:[[stamp-180,'1'],...(full?[[stamp-100,'2']]:[]),[stamp-30,'3']]}]}});
    }});
  t.after(()=>relay.close());
  const port=relay.port;
  const stop=enrollRelay({port,bearer,expiresAt:user.expiresAt},()=>true);t.after(stop);
  const prom=prometheusQuery({...target,port}),log=lokiQuery({...search,port});
  const observed=await readPrometheus(prom);
  assert.equal(observed.status,'limited');
  full=true;
  assert.equal((await readPrometheus(prom)).status,'reported');
  assert.equal((await readLoki(log)).status,'reported');
  const denied=prometheusQuery({...target,port,labels:{...labels,service:'other'}});
  await assert.rejects(readPrometheus(denied));
  assert.equal(upstream,3);
  count++;
  await assert.rejects(readLoki(log));
  assert.equal(relay.status().state,'conflict');
  access=false;
  await assert.rejects(readPrometheus(prom));assert.equal(upstream,4);
});
test('monitoring overlap compares exact decimal values but keeps the original reviewed samples',async t=>{
  const {user,bearer}=credentials(),target={metric:'retries',rangeSeconds:300 as const,labels};
  let first='-0',second='0.10',last='9007199254740992';
  const relay=await startProviderRelay({context:()=>user,bearer,policy:{version:1,metrics:[target]},
    service:async({path})=>{
      const at=Number(new URL('http://127.0.0.1'+path).searchParams.get('time'));
      return encode({status:'success',data:{resultType:'matrix',result:[{metric:{...labels,__name__:target.metric},
        values:[[at-180,first],[at-100,second],[at-30,last]]}]}});
    }});
  t.after(()=>relay.close());
  const port=relay.port;
  t.after(enrollRelay({port,bearer,expiresAt:user.expiresAt},()=>true));
  const query=prometheusQuery({...target,port});
  const before=await readPrometheus(query);
  first='0e+9';second='1e-1';
  const after=await readPrometheus(query);
  assert.equal(after.status,'reported');
  assert.notEqual(before.stamp,after.stamp);
  last='9007199254740993';
  await assert.rejects(readPrometheus(query));
  assert.equal(relay.status().state,'conflict');
});
test('approved site grant rechecks identity before GET, validates result and refuses ambiguous HTML',async()=>{
  const target={origin:'https://docs.example.com',address:'93.184.216.34',certificateSha256:'a'.repeat(64)};
  assert.ok(journeyTarget(target));
  for(const address of ['127.0.0.1','169.254.169.254','10.1.1.1','::1'])assert.equal(journeyTarget({...target,address}),false);
  for(const path of ['https://example.com','/login','/x?k=2','/../outside','///','/go%2felse'])assert.equal(journeyPath(path),false);
  for(const body of ['<script>go()</script>','<a href="//cdn.example.com/">Leave</a>','<p>Sign <span>in</span></p>',
    '<p>Next<br/>sign <em>in</em></p>','<meta charset="utf-8"/>','<a href="/a<meta charset=utf-8>b">Join</a>',
    '<p>Log&#32;in</p>','<p>one-time pin</p>','<p>Enter your PIN</p>','<p>Session expired</p>','<p>Use your passkey</p>','<img src="/shadow"/>','<form></form>']){
    assert.equal(journeyHTML(Buffer.from('<html><body><h1>Start</h1>'+body+'</body></html>'),'/'),false);
  }
  assert.ok(journeyHTML(Buffer.from('<html><head><meta charset="utf-8"/></head><body><h1>Batch 1<br/>2</h1></body></html>'),'/'));
  const headers=['Content-Type','text/html; charset=utf-8','Content-Length','92'];
  assert.ok(journeyHeaders(headers));
  assert.ok(journeyHeaders([...headers,'X-Document-Revision','5']));
  for(const name of ['Location','Content-Length','Set-Cookie','Link','WWW-Authenticate','Trailer','Alt-Svc',
    'X-Session-Expired','X-aUTH-Required','X-Token','X-Access-Denied','X-SSO-Required'])
    assert.equal(journeyHeaders([...headers,name,'x']),false);
  const site={origin:target.origin,routes:['/','/guide/']};
  const linked=(href:string)=>Buffer.from('<html><body><h1>Help</h1><a href="'+href+'">Guide</a></body></html>');
  assert.ok(journeyHTML(linked(target.origin+'/guide/'),'/',site));
  assert.equal(journeyHTML(linked(target.origin+'/guide/'),'/'),false);
  assert.ok(journeyHTML(linked('guide/'),'/',site));
  for(const href of ['/guide','/not-listed','unlisted/','/guide/?key=a','/guide/#x','/guide%2f','https://other.example.com/guide/',
    'https://docs.example.com:443/guide/','https://user@docs.example.com/guide/','https://docs.example.com/guide']){
    assert.equal(journeyHTML(linked(href),'/',site),false,href);
  }
  const markup=Buffer.from('<html><body><h1>Help</h1><a href="/guide/">Guide</a></body></html>');
  const base={projectId:randomUUID(),workItemId:randomUUID(),taskId:randomUUID(),sessionId:randomUUID()};
  let scope={...base,authority:digest('fresh')},calls=0,drift=false;
  const session=siteGrant({...target,...base,routes:['/','/guide/'],expiresAt:Date.now()+120000},
    ()=>true,async(_target,_path,_signal,current)=>{
      if(drift)scope={...base,authority:digest('changed')};
      if(!current())throw Error();
      calls++;return markup;
    });
  const view=session.view(scope);
  assert.ok('grantId' in view);
  const request={grantId:view.grantId,origin:target.origin,path:'/'};
  await assert.rejects(session.page({...request,path:'/missing'},()=>scope));
  assert.equal(calls,0);
  const approved=await session.page(request,()=>scope);
  assert.equal(approved?.htmlBase64,markup.toString('base64'));
  drift=true;
  await assert.rejects(session.page(request,()=>scope));
  assert.equal(calls,1);assert.equal(session.view(scope).enabled,false);
  session.stop();
  let reads=0;
  const shared=siteGrant({...target,...base,routes:site.routes,expiresAt:Date.now()+120000},
    ()=>true,async()=>{reads++;return linked(target.origin+'/guide/')});
  try{
    const policy=shared.view(scope);
    assert.ok('grantId' in policy);
    const input={...request,grantId:policy.grantId};
    for(let i=10;i>0;i--){
      const observed=shared.view(scope);
      assert.ok('remainingReads' in observed&&observed.remainingReads===i);
      assert.equal((await shared.page(input,()=>scope))?.htmlBase64,linked(target.origin+'/guide/').toString('base64'));
    }
    const final=shared.view(scope);
    assert.ok('remainingReads' in final&&final.remainingReads===0);
    await assert.rejects(shared.page(input,()=>scope));
    assert.equal(shared.view(scope).enabled,true);
    assert.equal(reads,10);
  }finally{shared.stop()}
  const options={...target,...base,routes:site.routes,expiresAt:Date.now()+120000};
  // The target and heading can survive sign-out. The former successful
  // projection must never keep a subsequent denied page eligible.
  for(const warning of ['Your session <strong>has</strong> expired.','Access&#160;denied',
    'You are no longer logged in','You are no longer signed in','Your session is no longer active',
    'You’re signed out','Please sign back in','You don’t have permission']){
    const page=(note:string)=>Buffer.from(markup.toString().replace('</body>','<p>'+note+'</p></body>'));
    let n=0;
    const grant=siteGrant(options,()=>true,async()=>page(++n===1?'Session metrics updated':warning));
    const policy=grant.inspect(()=>scope,base);
    assert.ok('grantId' in policy);
    const input={...request,grantId:policy.grantId};
    await grant.page(input,()=>scope);
    await assert.rejects(grant.page(input,()=>scope));
    assert.equal(grant.view(scope).enabled,false);
    await assert.rejects(grant.page(input,()=>scope));
    assert.equal(n,2);
  }
  const unavailable=():never=>{throw Error('unavailable')};
  const denied=siteGrant(options,()=>true,async()=>assert.fail('read after scope loss'));
  const initial=denied.inspect(()=>scope,base);
  assert.ok('grantId' in initial);
  await assert.rejects(denied.page({...request,grantId:initial.grantId},unavailable));
  assert.equal(denied.view(scope).enabled,false);
  let pending:AbortSignal|undefined;
  const inflight=siteGrant(options,()=>true,async(_target,_path,signal)=>{
    pending=signal;
    return new Promise<Buffer>((_,reject)=>signal.addEventListener('abort',()=>reject(Error()),{once:true}));
  });
  const policy=inflight.inspect(()=>scope,base);
  assert.ok('grantId' in policy);
  const read=inflight.page({...request,grantId:policy.grantId},()=>scope);
  assert.throws(()=>inflight.inspect(unavailable,{...base,sessionId:randomUUID()}));
  assert.equal(pending?.aborted,false);
  assert.equal(inflight.view(scope).enabled,true);
  assert.throws(()=>inflight.inspect(unavailable,base));
  assert.equal(pending?.aborted,true);
  assert.equal(inflight.view(scope).enabled,false);
  await assert.rejects(read);
});

test('the reviewed service is checked on socket connect and again before releasing a response',async t=>{
  const {createServer}=await import('node:http');
  const {loopbackProvider,AccessLost}=await import('../src/provider-relay/index.ts');
  let sent=0,current=true,checks=0;
  const server=createServer((_req,res)=>{
    sent++;current=false;
    res.writeHead(200,{'content-type':'application/json','content-length':'2'}).end('{}');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());
  const addr=server.address();
  assert.ok(addr&&typeof addr!=='string');
  const read=loopbackProvider(addr.port);
  const fetchPage=(valid:()=>boolean)=>read({context:credentials().user,provider:'github_issue',
    path:'/repos/acme/demo/issues/7'},new AbortController().signal,valid);
  await assert.rejects(fetchPage(()=>++checks===1),AccessLost);
  assert.equal(sent,0);
  await assert.rejects(fetchPage(()=>current),AccessLost);
  assert.equal(sent,1);
});

async function pairedMonitoring(t:TestContext){
  const {ingress,user,bearer}=credentials(),scope={...labels,region:'eu',instance:'app:7001'};
  const relay=await startProviderRelay({context:()=>user,bearer,ingress,
    policy:{version:1,feed:{kind:'pagerduty',instance:'ops',serviceId:'P1',incidentId:'I1',assignee:'U1',
      labels:scope,evidence:['metrics']},metrics:[300,900].map(rangeSeconds=>({metric:'queue_depth',labels:scope,rangeSeconds:rangeSeconds as 300|900}))},
    service:async()=>{throw Error()}});
  t.after(()=>relay.close());
  const now=Date.now()-5000,at=new Date(now).toISOString();
  const page=(id:string,incident:string,service:string)=>({event:{id,resource_type:'incident',
    event_type:id==='root'?'incident.triggered':'incident.reassigned',occurred_at:at,
    data:{id:incident,type:'incident',status:'triggered',service:{id:service,type:'service_reference'},
      assignments:[{assignee:{id:'U1',type:'user_reference'}}]}}});
  const post=async(path:string,value:Data)=>{
    const response=await fetch(relay.url+'/rig/v1/'+path,{method:'POST',headers:{authorization:'Bearer '+ingress,
      'content-type':'application/json'},body:JSON.stringify(value)});
    await response.text();return response.status;
  };
  assert.equal(await post('pagerduty',page('root','I1','P1')),202);
  const signal=(windowSeconds:number,id:string,baseline=true)=>({version:1,serviceId:'P1',instance:'ops',incidentId:'I1',
    parentId:'root',labels:scope,signal:{kind:'metrics',id,at,metric:'queue_depth',value:3,samples:8,windowSeconds,
     ...(baseline&&{baseline:{at:new Date(now-windowSeconds*1000).toISOString(),value:1,samples:8,windowSeconds}})}});
  assert.ok((await post('evidence',{...signal(300,'wrong'),labels}))>=400);
  assert.equal(await post('evidence',signal(300,'current')),202);
  assert.equal(relay.status().coverage,'incomplete');
  assert.equal(await post('evidence',signal(900,'missing',false)),202);
  assert.equal(relay.status().coverage,'incomplete');
  assert.equal(await post('evidence',signal(900,'complete')),202);
  assert.equal(relay.status().coverage,'reported');
  return {relay,post,page,signal,now};
}

test('a supplied baseline can complete a paired metric but cannot change its comparison window',async t=>{
  const {signal,now,post,relay}=await pairedMonitoring(t);
  const changed=signal(900,'changed');
  changed.signal.baseline!.at=new Date(now-1800000).toISOString();
  assert.equal(await post('evidence',changed),409);
  assert.equal(relay.status().state,'conflict');
  assert.equal(relay.status().coverage,'unavailable');
});

test('monitoring requires every approved series and baseline, and a transferred incident loses its old service',async t=>{
  const {relay,page,post}=await pairedMonitoring(t);
  assert.ok((await post('pagerduty',page('another','I2','P2')))>=400);
  assert.equal(relay.status().state,'paired');
  assert.equal(await post('pagerduty',page('transfer','I1','P2')),410);
  assert.equal(relay.status().coverage,'unavailable');
});


test('a service subscription admits new assigned pages, deduplicates them and rechecks before delivery',async t=>{
  const access=credentials(),{user,projectId,contextId,bearer,ingress}=access;
  const lookups:string[]=[];
  let assignee='U1',at:string;
  const options={version:1 as const,feed:{kind:'pagerduty' as const,instance:'ops',serviceId:'P1',maxIncidents:2,assignee}};
  const relay=await startProviderRelay({context:()=>user,bearer,ingress,policy:options,service:async({path,provider})=>{
    assert.equal(provider,'pagerduty');
    assert.match(path,/^\/incidents\/I[12]$/);
    lookups.push(path);
    return encode({incident:{id:path.split('/').at(-1),type:'incident',self:'https://api.pagerduty.com'+path,
      service:{id:'P1',type:'service_reference',self:'https://api.pagerduty.com/services/P1'},
      status:'triggered',created_at:at,last_status_change_at:at,assignments:[{assignee:{id:assignee,type:'user_reference'}}]}});
  }});
  t.after(()=>relay.close());
  const {config,cancel}=enrollment(relay,access);t.after(cancel);
  assert.equal(config.subscription.maxIncidents,2);
  at=new Date().toISOString();
  function page(id:string,service='P1',owner='U1',when=at){
    return {event:{resource_type:'incident',event_type:'incident.triggered',occurred_at:when,id:'trigger-'+id,
      data:{id,type:'incident',status:'triggered',created_at:when,service:{id:service,type:'service_reference'},
        assignments:[{assignee:{id:owner,type:'user_reference'}}]}}};
  }
  const post=async(value:Data)=>{
    const result=await fetch(relay.url+'/rig/v1/pagerduty',{method:'POST',
      headers:{'content-type':'application/json',authorization:'Bearer '+ingress},body:JSON.stringify(value)});
    await result.text();return result.status;
  };
  const get=(cap?:string,cursor?:string)=>fetch(config.url,{headers:{authorization:'Bearer '+bearer,
    ...(cap&&{'rig-feed-max-incidents':cap}),...(cursor&&{'rig-feed-after':cursor})}});
  assert.equal(await post(page('I0','P2')),409);
  assert.equal(await post(page('I0','P1','U2')),409);
  assert.equal(await post(page('I0','P1','U1',new Date(Date.now()-30000).toISOString())),409);
  assert.equal(await post(page('I1')),202);
  assert.equal(await post(page('I1')),204);
  assert.equal(await post(page('I2')),202);
  assert.equal(await post(page('I3')),409);
  for(const cap of [undefined,'1','02','8'])assert.equal((await get(cap)).status,409);
  assert.equal((await fetch(relay.url+'/incidents/I3',{headers:{authorization:'Bearer '+bearer}})).status,409);
  assert.deepEqual(lookups,[]);
  const first=await get('2'),cursor=first.headers.get('rig-feed-cursor');
  assert.equal(first.status,200);assert.ok(cursor);
  assert.doesNotMatch(await first.text(),/U1|assignments/);
  const second=await get('2',cursor);
  assert.equal(second.status,200);assert.notEqual(second.headers.get('rig-feed-cursor'),cursor);
  assert.deepEqual(lookups,['/incidents/I1','/incidents/I2']);
  const received:Data[]=[];
  const feed=incidentFeed((p,c,e,_o,admission)=>{
    admission!.check();assert.equal(p,projectId);assert.equal(c,contextId);received.push(e);return true;
  });
  t.after(feed.stop);
  assert.throws(()=>feed.start(projectId,contextId,{...config,subscription:{...config.subscription,maxIncidents:1}}));
  feed.start(projectId,contextId,config);
  await waitFor(()=>received.length>=2||!!feed.status().lastError,14000);
  assert.equal(feed.status().lastError,undefined);
  assert.equal(received.length,2);assert.notEqual(received[0].id,received[1].id);
  feed.stop();
  assignee='U2';
  assert.equal((await get('2')).status,410);
  const reads=lookups.length;
  assert.equal((await get('2',cursor)).status,410);
  assert.equal(lookups.length,reads);
});


test('already-resolved service pages arrive as history before a pending older trigger and cursor retries are stable',async t=>{
  const access=credentials(),{user,projectId,contextId,bearer,ingress}=access;
  let start:string,final:string;
  const assigned={service:{id:'P1',type:'service_reference',self:'https://api.pagerduty.com/services/P1'},
    assignments:[{assignee:{type:'user_reference',id:'U1'}}]};
  const relay=await startProviderRelay({context:()=>user,bearer,ingress,
    policy:{version:1,feed:{kind:'pagerduty',instance:'ops',serviceId:'P1',maxIncidents:2,assignee:'U1'}},
    service:async({path})=>encode({incident:{id:'I1',type:'incident',self:'https://api.pagerduty.com'+path,...assigned,
      status:'resolved',created_at:start,last_status_change_at:final,resolved_at:final}})});
  t.after(()=>relay.close());
  const {config,cancel}=enrollment(relay,access);t.after(cancel);
  start=new Date().toISOString();
  for(const status of ['triggered','acknowledged','resolved']){
    await pause(5);
    final=status==='triggered'?start:new Date().toISOString();
    const event={resource_type:'incident',event_type:'incident.'+status,occurred_at:final,id:status+'1',
      data:{id:'I1',type:'incident',status,created_at:start,...assigned}};
    const response=await fetch(relay.url+'/rig/v1/pagerduty',{method:'POST',headers:{authorization:'Bearer '+ingress,
      'content-type':'application/json'},body:JSON.stringify({event})});
    await response.text();assert.equal(response.status,202,status);
  }
  const get=async(cursor?:string)=>{
    const r=await fetch(config.url,{headers:{authorization:'Bearer '+bearer,'Rig-Feed-Max-Incidents':'2',
      ...(cursor&&{'Rig-Feed-After':cursor})}});
    return {code:r.status,body:await r.text(),cursor:r.headers.get('rig-feed-cursor')};
  };
  let cursor:string|undefined;
  for(const status of ['resolved','triggered','acknowledged']){
    const first=await get(cursor);
    assert.equal(first.code,200);
    assert.equal(JSON.parse(first.body).webhook.event.data.status,status);
    assert.deepEqual(await get(cursor),first);
    assert.ok(first.cursor&&first.cursor!==cursor);
    cursor=first.cursor;
  }
  assert.equal((await get(cursor)).code,204);
  const rows:{type:string;historical?:boolean}[]=[];
  const feed=incidentFeed((_p,_c,e,_o,admission)=>{
    admission!.check();
    rows.push({type:e.type,historical:admission!.historyOnly});return true;
  });
  t.after(feed.stop);
  feed.start(projectId,contextId,config);
  await waitFor(()=>rows.length===3||!!feed.status().lastError,18000);
  assert.equal(feed.status().lastError,undefined);
  assert.deepEqual(rows,['resolved','triggered','acknowledged'].map(state=>({type:'incident.'+state,historical:true})));
});

test('opt-in paired pager identity survives port and session rotation without joining other principals',async t=>{
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {join}=await import('node:path');
  const {tmpdir}=await import('node:os');
  const {newWorkspace}=await import('../src/rpc.ts');
  const {newRegistry}=await import('../src/registry.ts');
  const {issuerCondition,confirmsIssuer}=await import('../src/provider-relay/issuer.ts');
  const home=mkdtempSync(join(tmpdir(),'rig-relay-')),db=newRegistry(join(home,'profile.sqlite'));
  const dispatch=newWorkspace(db,home),projectId=db.add(home,'Reading room').id;
  t.after(()=>{dispatch.close();db.close();rmSync(home,{recursive:true,force:true})});
  const send=(operation:string,input:Data={},p?:string)=>dispatch({version:2,operation,input,projectId:p,requestId:randomUUID()});
  const {contextId}=await send('project.list');
  const call=(op:string,body:Data={})=>send(op,{contextId,...body},projectId);
  const instance='ops',serviceId='P1',incidentId='I1',source='urn:rig:pagerduty:P1';
  const policy={version:1 as const,feed:{kind:'pagerduty' as const,instance,serviceId,incidentId,assignee:'U1'}};
  const at=new Date(Date.now()-2000).toISOString();
  const start=async(session:string,organization='northwind',environment='prod')=>{
    const watch={...labels,environment};
    const access=credentials();
    Object.assign(access.user,{organization,session,revision:session==='old'?'1':'2'});
    const {bearer,ingress}=access;
    const relay=await startProviderRelay({context:()=>access.user,policy:{...policy,
      feed:{...policy.feed,evidence:['metrics'],labels:watch},metrics:[{metric:'queue_depth',rangeSeconds:300,labels:watch}]},
      bearer,ingress,issuerScope:true,service:async()=>{throw Error('Unexpected REST call')}});
    t.after(()=>relay.close());
    const enrolled=enrollment(relay,{...access,projectId});
    t.after(enrolled.cancel);
    const stamp=relay.issuerScope!;
    assert.match(stamp,/^[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(enrolled.config).includes(stamp));
    const post=async(status:string)=>{
      const event={id:'event-'+status,resource_type:'incident',event_type:'incident.'+status,
        occurred_at:status==='triggered'?at:new Date(Date.now()-1000).toISOString(),
        data:{id:incidentId,type:'incident',status,created_at:at,service:{id:serviceId,type:'service_reference'},
          assignments:[{assignee:{type:'user_reference',id:'U1'}}]}};
      const r=await fetch(relay.url+'/rig/v1/pagerduty',{method:'POST',headers:{authorization:'Bearer '+ingress,
        'content-type':'application/json'},body:JSON.stringify({event})});
      assert.equal(r.headers.get('rig-issuer-scope'),null);
      await r.text();assert.equal(r.status,202);
    };
    const get=async(pin?:string)=>{
      const r=await fetch(enrolled.config.url,{headers:{authorization:'Bearer '+bearer,
        ...(pin&&{'Rig-If-Issuer':issuerCondition({stamp:pin,instance,source})})}});
      await r.text();
      return {status:r.status,pin:r.headers.get('rig-issuer-scope')};
    };
    const signal=async(id:string,when:string,value:number,baseline?:Data)=>{
      const r=await fetch(relay.url+'/rig/v1/evidence',{method:'POST',headers:{authorization:'Bearer '+ingress,
        'content-type':'application/json'},body:JSON.stringify({version:1,instance,serviceId,incidentId,
          parentId:'event-triggered',labels:watch,
          signal:{kind:'metrics',id,at:when,metric:'queue_depth',value,samples:8,windowSeconds:300,baseline}})});
      await r.text();assert.equal(r.status,202);
    };
    return {...enrolled,stamp,post,get,signal,port:relay.port};
  };
  async function accept(config:Data,n:number){
    await call('feed.start',{config});
    try{
      for(let i=0;i<260;i++){
        const result=await send('feed.status',{contextId});
        assert.equal(result.lastError,undefined);
        if(result.processed+result.enrollment.duplicates>=n)return result;
        await pause(40);
      }
      assert.fail('Timed out waiting for the controlled feed');
    }finally{await send('feed.stop',{contextId})}
  }
  const original=await start('old');
  const identity={stamp:original.stamp,instance,source};
  assert.equal(confirmsIssuer([original.stamp,original.stamp],identity),false);
  assert.equal(confirmsIssuer([original.stamp],undefined),false);
  assert.equal(confirmsIssuer(undefined,identity),false);
  assert.equal((await original.get()).status,403);
  await original.post('triggered');
  assert.deepEqual(await original.get(original.stamp),{status:200,pin:original.stamp});
  const failed=incidentFeed((_p,_c,_e,_o,a)=>{
    a!.check();assert.equal(a!.historyOnly,undefined);
    throw Error('No room in this disposable intake');
  });
  t.after(failed.stop);
  failed.start(projectId,contextId,original.config);
  await waitFor(()=>!failed.status().running,6500);assert.ok(failed.status().lastError);
  assert.equal(failed.status().processed,0);
  const prior=new Date(Date.parse(at)-300000).toISOString();
  await original.signal('counter-A',prior,91);
  assert.equal((await accept(original.config,2)).processed,2);
  const [{workItemId,taskId}]=(await call('work.list')).items;
  original.cancel();
  const next=await start('new','northwind','canary');
  assert.notEqual(next.port,original.port);
  assert.equal(next.stamp,original.stamp);
  await next.post('triggered');await next.post('acknowledged');
  await next.signal('counter-B',at,9,{at:prior,value:2,samples:8,windowSeconds:300});
  const renewed=await accept(next.config,4);
  assert.equal(renewed.processed,2);
  // Trigger replayed once on renewal and once as the parent of the metric.
  assert.equal(renewed.enrollment.duplicates,2);
  assert.equal((await call('work.list')).items.length,1);
  const {incoming}=await call('work.get',{workItemId,taskId});
  assert.equal(incoming.providerHistory.total,2);
  assert.ok(incoming.goalId,'An interrupted first admission must not consume the only trigger');
  const scope={workItemId,taskId,sessionId:incoming.sessionId};
  const {intakePlan}=await call('goal.list',scope);
  assert.ok(intakePlan);
  assert.deepEqual(intakePlan.inputs.filter((row:Data)=>row.kind==='metrics').map((row:Data)=>Date.parse(row.reportedAt)),[Date.parse(at)]);
  assert.match(intakePlan.gaps.join(' '),/monitoring selection/);
  const {telemetry}=incoming.providerHistory.assessment;
  assert.equal(telemetry.status,'reported');
  assert.equal(telemetry.trends[0].points.length,1);
  assert.ok(telemetry.timeline.some((row:Data)=>/Outside the most recently/.test(row.summary)));
  assert.doesNotMatch(JSON.stringify(incoming),/canary|environment/);
  const review=(port:number)=>call('incident.pagerReview',{workItemId,taskId,sessionId:incoming.sessionId,
    basis:incoming.investigation.basis,target:{port,instance,serviceId,incidentId}});
  assert.ok((await review(next.port)).pagerToken);
  const foreign=await start('new','southwind');
  assert.notEqual(foreign.stamp,next.stamp);
  assert.equal((await foreign.get(original.stamp)).status,403);
  await assert.rejects(review(foreign.port));
  assert.equal((await call('work.list')).items.length,1);
});

for(const issuer of [false,true])for(const workspace of [false,true])
test('an exact paired incident already resolved before first poll cannot start a new trigger investigation '+
  (workspace?'in a workspace':'on the feed')+(issuer?' with an issuer stamp':' with default pairing'),async t=>{
  const access=credentials(),{user,projectId,contextId,bearer,ingress}=access;
  const relay=await startProviderRelay({context:()=>user,bearer,ingress,...(issuer&&{issuerScope:true as const}),
    policy:{version:1,feed:{kind:'pagerduty',instance:'ops',serviceId:'P1',incidentId:'I1',assignee:'U1'}},
    service:async()=>assert.fail('No additional provider read was authorized')});
  t.after(()=>relay.close());
  const time=Date.now()-4000,created_at=new Date(time).toISOString();
  for(const [n,status] of ['triggered','resolved'].entries()){
    const event={resource_type:'incident',event_type:'incident.'+status,occurred_at:new Date(time+n*1000).toISOString(),
      id:status+'1',data:{id:'I1',type:'incident',status,created_at,service:{id:'P1',type:'service_reference'},
        assignments:[{assignee:{id:'U1',type:'user_reference'}}]}};
    const r=await fetch(relay.url+'/rig/v1/pagerduty',{method:'POST',headers:{authorization:'Bearer '+ingress,
      'content-type':'application/json'},body:JSON.stringify({event})});
    await r.text();assert.equal(r.status,202);
  }
  if(!workspace){
    const {config,cancel}=enrollment(relay,access);t.after(cancel);
    const rows:Data[]=[];
    const feed=incidentFeed((_p,_c,e,_o,admission)=>{
      admission!.check();rows.push({type:e.type,historical:admission!.historyOnly});return true;
    });
    t.after(feed.stop);
    feed.start(projectId,contextId,config);
    await waitFor(()=>rows.length>=2||!!feed.status().lastError,14000);
    assert.equal(feed.status().lastError,undefined);
    assert.deepEqual(rows,[{type:'incident.resolved',historical:true},{type:'incident.triggered',historical:true}]);
    return;
  }
  const {mkdtempSync,rmSync}=await import('node:fs'),{join}=await import('node:path'),{tmpdir}=await import('node:os');
  const {newWorkspace}=await import('../src/rpc.ts'),{newRegistry}=await import('../src/registry.ts');
  const home=mkdtempSync(join(tmpdir(),'rig-history-')),store=newRegistry(join(home,'state.sqlite'));
  const handler=newWorkspace(store,home),localId=store.add(home,'Bridge repairs').id;
  t.after(()=>{handler.close();store.close();rmSync(home,{recursive:true,force:true})});
  const local=enrollment(relay,{...access,projectId:localId});t.after(local.cancel);
  const ctx=await handler({version:2,operation:'project.list',requestId:randomUUID(),input:{}});
  const call=(operation:string,input:Data={},p=true)=>handler({operation,requestId:randomUUID(),version:2,
    input:{contextId:ctx.contextId,...input},projectId:p?localId:undefined});
  await call('feed.start',{config:local.config});
  for(let i=0;i<160;i++){
    const current=await call('feed.status',{},false);
    assert.equal(current.lastError,undefined);
    if(current.processed===2)break;
    await pause(60);
  }
  assert.equal((await call('feed.status',{},false)).processed,2);
  await call('feed.stop',{},false);
  const [item]=(await call('work.list')).items;
  const ref={workItemId:item.workItemId,taskId:item.taskId};
  const view=async()=>(await call('work.get',ref)).incoming;
  const scope={...ref,sessionId:(await view()).sessionId};
  assert.equal((await call('goal.list',scope)).goals.length,0);
  const manual=await call('goal.open',{...scope,expectedTaskRevision:'1',outcome:'Collect user feedback',
    criteria:[{type:'human',query:'Was delivery confirmed?'}]});
  assert.equal((await view()).goalId,undefined);
  const revised=await call('goal.revise',{...scope,expectedRevision:manual.revision,goalId:manual.goalId,
    outcome:'Review feedback after delivery'});
  assert.equal(revised.outcome,'Review feedback after delivery');
  assert.equal((await view()).goalId,undefined);
});

test('pinned ticket and requirement renew across aliases as separate evidence without rewriting a plan',async t=>{
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {join}=await import('node:path');
  const {tmpdir}=await import('node:os');
  const {newWorkspace}=await import('../src/rpc.ts');
  const {newRegistry}=await import('../src/registry.ts');
  const folder=mkdtempSync(join(tmpdir(),'rig-revisions-')),db=newRegistry(join(folder,'profile.sqlite'));
  const dispatch=newWorkspace(db,folder),projectId=db.add(folder,'Reading room').id;
  t.after(()=>{dispatch.close();db.close();rmSync(folder,{recursive:true,force:true})});
  const send=(operation:string,input:Data={},p?:string)=>dispatch({version:2,operation,input,projectId:p,requestId:randomUUID()});
  const {contextId}=await send('project.list');
  const call=(op:string,body:Data={})=>send(op,{contextId,...body},projectId);
  const repo='https://api.github.com/repos/acme/demo';
  const start=async(version:number,alias:string,body:string,organization='northwind')=>{
    const access=credentials(),{user,bearer}=access;
    Object.assign(user,{organization,session:randomUUID()});
    let visits=0;
    const pin={version:2 as const,taskId:'701',taskProjectId:null,taskUpdatedAt:'2026-01-02T12:00:00Z',
      pageCreatedAt:'2026-01-01T12:00:00Z',pageVersion:version,pageUpdatedAt:'2026-01-0'+version+'T12:00:00Z'};
    const relay=await startProviderRelay({context:()=>user,bearer,assignmentScope:pin,policy:{version:1,records:[
      {key:alias,provider:'github_issue',project:'acme/demo',number:7},
      {key:'spec',provider:'confluence_page',project:'42',tenant:'example',number:8}],
      feed:{kind:'assignment',instance:'ops',task:alias,requirement:'spec',assignee:'17'}},
      service:async({provider})=>{
        visits++;
        if(provider==='github_issue')return encode({id:701,number:7,url:repo+'/issues/7',repository_url:repo,state:'open',
          assignees:[{id:17}],title:'Keep overdue items visible',body:'List incomplete tasks first.',
          created_at:'2026-01-01T04:00:00Z',updated_at:pin.taskUpdatedAt});
        return encode({visibility:'public',id:'8',spaceId:'42',title:'Sorting rules',status:'current',createdAt:pin.pageCreatedAt,
          version:{number:version,createdAt:pin.pageUpdatedAt},_links:{base:'https://example.atlassian.net/wiki'},
          body:{atlas_doc_format:{representation:'atlas_doc_format',value:JSON.stringify({type:'doc',version:1,
            content:[{type:'paragraph',content:[{type:'text',text:body}]}]})}}});
      }});
    t.after(()=>relay.close());
    const pair=enrollment(relay,{...access,projectId});
    t.after(pair.cancel);
    assert.equal(pair.assignmentScope?.pageVersion,version);
    const r=await fetch(pair.config.url,{headers:{authorization:'Bearer '+bearer}});
    await r.text();assert.equal(r.status,403);assert.equal(visits,0);
    return pair;
  };
  async function accept(version:number,alias:string,body:string,organization?:string){
    const pair=await start(version,alias,body,organization);
    await call('feed.start',{config:pair.config});
    try{
      for(let n=0;n<100;n++){
        const state=await send('feed.status',{contextId});
        if(state.lastError||state.processed||state.enrollment?.duplicates)return state;
        await pause(40);
      }
      throw Error('Timed out waiting for the reviewed assignment.');
    }finally{await send('feed.stop',{contextId});pair.cancel()}
  }
  const initial='Use due date as the second key.',later='Use account name as the second key.';
  assert.equal((await accept(3,'task',initial)).processed,1);
  const [{workItemId,taskId}]=(await call('work.list')).items;
  const before=(await call('work.get',{workItemId,taskId})).incoming;
  const scope={workItemId,taskId,sessionId:before.sessionId};
  const original=await call('file.list',scope);
  assert.equal(original.files.length,2);
  assert.equal((await accept(3,'renamed',initial)).enrollment.duplicates,1);
  assert.ok((await accept(3,'revised',later)).lastError);
  assert.equal((await accept(4,'renamed',later)).processed,1);
  assert.equal((await call('work.list')).items.length,1);
  const now=(await call('work.get',{workItemId,taskId})).incoming;
  assert.equal(now.sessionId,before.sessionId);
  assert.equal(now.requirementGoalId,before.requirementGoalId);
  assert.match(now.summary,/version 4/);
  assert.match(now.gaps.join(' '),/not been updated/);
  const current=await call('file.list',scope);
  assert.equal(current.files.length,4);
  for(const prior of original.files)assert.deepEqual(current.files.find((file:Data)=>file.fileId===prior.fileId),prior);
  assert.ok((await accept(3,'task',initial)).lastError);
  assert.equal((await accept(3,'task',initial,'other')).processed,1);
  assert.equal((await call('work.list')).items.length,2);
  assert.deepEqual(await call('file.list',scope),current);
  const {fileId}=current.files[0],base=await call('file.open',{...scope,fileId});
  const input={...scope,fileId,expectedRevision:base.revision,baseDigest:base.baseDigest};
  await assert.rejects(call('file.remove',input),{status:409});
  await assert.rejects(call('file.replace',{...input,text:'Replace revision'}),{status:409});
  assert.deepEqual(await call('file.list',scope),current);
});
