import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {incidentEnvelope,incidentEnvelopeLimit} from '../src/incident-envelope.ts';
import {assessSignals} from '../src/incident-signals.ts';
import {investigateReports} from '../src/investigation-timeline.ts';
import {incidentInstant} from '../src/incident-time.ts';
import {newRegistry} from '../src/registry.ts';
import {newWorkspace} from '../src/rpc.ts';
import type {Data} from '../src/contracts.ts';

const raw=readFileSync(new URL('../fixtures/monitoring/relay.json',import.meta.url),'utf8');
const parse=(edit:(bundle:Data)=>void)=>{
  const value=JSON.parse(raw);
  edit(value);
  return incidentEnvelope(JSON.stringify(value));
};
const cli=(input:string)=>spawnSync(fileURLToPath(new URL('../rig',import.meta.url)),['incident-envelope'],{
  input,encoding:'utf8',timeout:10000,env:{PATH:process.env.PATH}
});

test('a supplied incident baseline cannot override a retained window or another baseline at the same instant',()=>{
  const now=Date.parse('2026-12-21T00:10:00Z');
  const at='2026-12-21T00:08:00.000000001Z',end='2026-12-21T00:09:00.000000001Z';
  const claim={at,value:20,samples:30,windowSeconds:60};
  const sample={kind:'metrics',metric:'queue_depth',at:end,windowSeconds:60,value:80,samples:30,baseline:claim};
  const report=(fileId:string,data:Data,receivedAt=now)=>({fileId,transition:'evidence.metrics',reportedAt:data.at,receivedAt,body:JSON.stringify(data)});
  const primary=report('new',sample);
  const partial=report('partial',{...sample,baseline:undefined});
  const competing=report('alternate',{...sample,baseline:{...claim,at:'2026-12-21T00:07:00Z'}});
  const history=(rows:ReturnType<typeof report>[])=>investigateReports(rows.map(r=>({
    fileId:r.fileId,kind:'metrics',receivedAt:r.receivedAt,reportedAt:r.reportedAt,
    time:incidentInstant(r.reportedAt).ns,reading:JSON.parse(r.body)
  })),now);
  for(const evidence of [[partial,primary],[primary,partial]]){
    const joined=assessSignals(evidence,now)!;
    assert.equal(joined.status,'reported');
    assert.match(joined.summary,/difference was \+60/);
    const [point]=joined.trends[0].points;
    assert.deepEqual([point.freshness,point.value,point.fileIds],['recent',80,['new','partial']]);
    assert.equal(point.baseline?.value,20);
    const retained=history(evidence);
    assert.equal(retained.timeline.length,1);
    assert.equal(retained.timeline[0].conflict,false);
    assert.deepEqual(retained.timeline[0].fileIds.slice().sort(),['new','partial']);
    assert.ok(retained.changes.some(c=>/Supplied baseline 20/.test(c.summary)));
    const disputed=[...evidence,competing];
    const compared=assessSignals(disputed,now)!;
    assert.equal(compared.status,'conflict');
    assert.ok(['new','alternate'].every(id=>compared.evidenceFileIds.includes(id)));
    assert.equal(compared.trends[0].points[0].value,undefined);
    assert.equal(history(disputed).status,'conflict');
  }
  const assess=(other:Data,receivedAt=now)=>assessSignals([primary,report('old',other,receivedAt)],now)!;
  const retained={...claim,metric:sample.metric,kind:'metrics'};
  const a='a'.repeat(64),b='b'.repeat(64);
  const scoped=report('fresh',{...sample,version:2,selector:a});
  const first=report('previous',{...retained,version:2,selector:b,value:200});
  const prior=report('old',{...retained,version:1,value:100});
  const isolated=assessSignals([scoped,prior,first],now)!;
  assert.equal(isolated.status,'reported');
  assert.equal(isolated.trends[0].points.length,1);
  assert.match(isolated.gaps.join(' '),/monitoring selection/);
  assert.equal(assessSignals([scoped,report('same',{...retained,version:2,selector:a,value:200})],now)!.status,'conflict');
  const logs=report('logs',{kind:'logs',pattern:'error',count:1,windowSeconds:60,at,version:2,selector:b});
  assert.equal(assessSignals([logs,scoped],now)!.trends.length,0);
  assert.throws(()=>assessSignals([report('bad',{...sample,version:2,selector:'raw'})],now));
  const unchallenged=assess(retained);
  assert.equal(unchallenged.status,'reported');
  assert.match(unchallenged.summary,/difference was \+60/);
  for(const dispute of [{...retained,value:100},{...retained,samples:31}]){
    const result=assess(dispute);
    assert.equal(result.status,'conflict');
    assert.match(result.gaps.join(' '),/baseline disagrees/);
    assert.doesNotMatch(result.summary+result.handoff+result.timeline[0].summary+result.trends[0].summary,/increase|difference was/i);
    assert.deepEqual(new Set(result.evidenceFileIds),new Set(['old','new']));
    const chart=result.trends[0].points.at(-1)!;
    assert.equal(chart.freshness,'conflict');
    assert.deepEqual(chart.fileIds,['new','old']);
    assert.notEqual(chart.readingId,unchallenged.trends[0].points.at(-1)!.readingId);
    assert.equal(chart.baseline,undefined);assert.equal(chart.value,undefined);
  }
  const alternate={...sample,at:'2026-12-21T00:09:30Z',baseline:{...claim,value:100}};
  assert.equal(assess(alternate).status,'conflict');
  assert.equal(assess({...retained,value:100,windowSeconds:30}).status,'reported');
  assert.equal(assess({...retained,value:100,metric:'latency_p95_ms'}).status,'reported');
  assert.equal(assess({...retained,value:100,at:'2026-12-21T00:08:00.000000002Z'}).status,'reported');
  assert.equal(assess({...retained,value:100},now-180_000).status,'reported');
  for(const value of [999,sample.value]){
    const result=assess({...sample,value},now-180_000);
    assert.equal(result.status,'reported');
    const [point]=result.trends[0].points;
    assert.deepEqual([point.freshness,point.value,point.fileIds],['recent',80,['new']]);
    const early=result.timeline.find(row=>row.fileId==='old')!;
    assert.equal(early.freshness,'future');
    assert.match(early.summary,/Comparison withheld/);
  }
  const old={...retained,at:'2026-12-21T00:05:00.000000001Z'};
  const head=assessSignals([report('first',old),report('second',{...old,value:55}),primary],now)!;
  assert.equal(head.status,'reported');
  assert.deepEqual(head.trends[0].points.map(point=>[point.freshness,point.value]),
    [['conflict',undefined],['recent',80]]);
  assert.equal(head.timeline.length,3);
  for(const row of head.timeline.slice(1))assert.match(row.summary,/Values withheld/);
});

test('monitoring import selects one observation, strips private fields and fails closed on bad metadata',()=>{
  const result=incidentEnvelope(raw);
  assert.doesNotMatch(JSON.stringify(result),/0123456789abcdef|private annotation|delivery_p95|webhook-worker|relay-01/);
  assert.match(result.data.inputs[1].text,/2400 milliseconds/);
  assert.equal(result.id,parse(b=>{b.asOf='2026-12-20T10:43:02Z'}).id);
  const resolved=parse(b=>{
    const w=b.alertmanager.webhook;
    w.status=w.alerts[0].status='resolved';w.alerts[0].endsAt=b.alertmanager.capturedAt;
  });
  assert.notEqual(result.id,resolved.id);
  assert.equal(result.data.reference,resolved.data.reference);
  assert.throws(()=>parse(b=>{b.alertmanager.webhook.truncatedAlerts=1}));
  assert.throws(()=>parse(b=>{b.alertmanager.webhook.alerts.push(b.alertmanager.webhook.alerts[0])}));
  assert.throws(()=>parse(b=>{b.alertmanager.capturedAt='2026-02-30T10:41:00Z'}));
  assert.throws(()=>parse(b=>{b.prometheus.response.data.result[0].value[0]+=3}));
  for(const [edit,label] of [
    [(r:Data)=>{r.data.result.length=0},/missing/],
    [(r:Data)=>{r.data.result.push(r.data.result[0])},/ambiguous/],
    [(r:Data)=>{r.data.result[0].value[0]-=310},/stale/],
    [(r:Data)=>{r.data.result[0].value[1]='NaN'},/nonfinite/],
    [(r:Data)=>{r.warnings=['private warning']},/warnings/],
    [(r:Data)=>{r.status='error';r.error='private error'},/query error/]
  ] as const){
    const text=parse(b=>edit(b.prometheus.response)).data.inputs[1].text;
    assert.match(text,label);assert.doesNotMatch(text,/2400|private/);
  }
  for(const input of ['private trace',raw+' '.repeat(incidentEnvelopeLimit)]){
    const run=cli(input);
    assert.equal(run.status,1);assert.equal(run.stdout,'');assert.doesNotMatch(run.stderr,/private/);
  }
});

test('sample projection never rounds a timestamp, duration or version into eligibility',()=>{
  const original=JSON.parse(raw),row=original.prometheus.response.data.result[0];
  const token=String(row.value[0]);
  const input=JSON.stringify(original);
  assert.equal(input.split(token).length,2);
  const positive=input.replace(token,token+'.0010');
  const projected=incidentEnvelope(positive);
  assert.match(projected.data.inputs[1].text,/\.001Z/);
  assert.deepEqual(incidentEnvelope(input.replace(token,token+'001e-3')),projected);
  for(const other of [input.replace(token,token+'.00100000001'),input.replace('"version":1','"version":1.0000000000000001'),
    input.replace('"maxAgeSeconds":300','"maxAgeSeconds":300.00000000000001')])
    assert.throws(()=>incidentEnvelope(other),/precision/);
  for(const key of ['values','histogram','histograms'])assert.throws(()=>parse(b=>{
    b.prometheus.response.data.result[0][key]=[];
  }));
});

test('labeled incident evidence requires consistent event references and exact selected numbers',async()=>{
  const {enrolledProviderObservations}=await import('../src/provider-intake.ts');
  const {decodeObservation}=await import('../src/contracts.ts');
  const at='2026-12-20T08:00:00.123Z',source='urn:rig:pagerduty:PSVC001',occurrence='QINC001';
  const event={id:'EV01',event_type:'incident.triggered',resource_type:'incident',occurred_at:at,
    data:{id:occurrence,type:'incident',status:'triggered',service:{id:'PSVC001',type:'service_reference'}}};
  const common={at,source,occurrence,windowSeconds:60};
  const metric={...common,kind:'metrics',metric:'queue_depth',id:'depth',value:6,samples:10,
    baseline:{at:'2026-12-20T07:55:00Z',windowSeconds:60,value:0,samples:4}};
  const log={...common,kind:'logs',id:'errors',count:0,pattern:'error'};
  const value={version:2,instance:'west',webhook:{event},evidence:[metric,log]};
  const text=JSON.stringify(value);
  const read=(raw:string)=>{
    const {input,exact}=decodeObservation(raw);
    return enrolledProviderObservations('pagerduty-v3',input,{purpose:'incident',source,instance:'west',
      type:'incident.triggered',evidence:['metrics','logs']},exact);
  };
  assert.equal(read(text).observations.length,3);
  const linked=structuredClone<Data>(value);
  linked.webhook.event.data.self='https://api.pagerduty.com/incidents/'+occurrence;
  assert.deepEqual(read(JSON.stringify(linked)),read(text));
  for(const [valid,bad] of [['"version":2','"version":2.00000000000000001'],['"samples":10','"samples":10.00000000000000001'],
    ['"value":0','"value":1e-500'],['"count":0','"count":1e-500'],['"windowSeconds":60','"windowSeconds":60.000000000000001']]){
    assert.throws(()=>read(text.replace(valid,bad)),/precision/);
  }
  for(const field of ['service_id','incident_id','resource_id']){
    const copy=structuredClone<Data>(value);
    copy.webhook.event[field]='OTHER';
    assert.throws(()=>read(JSON.stringify(copy)));
  }
  assert.throws(()=>read(JSON.stringify(linked).replace('api.pagerduty.com','api.eu.pagerduty.com')));
});

test('real CLI output reaches only an enrolled loopback incident, with one diagnosis for duplicate delivery',async t=>{
  const run=cli(raw);
  assert.equal(run.status,0,run.stderr);
  const event=JSON.parse(run.stdout);
  const dir=mkdtempSync(join(tmpdir(),'rig-monitoring-')),store=newRegistry(join(dir,'workspace.sqlite'),'fixture');
  const dispatch=newWorkspace(store,dir);
  const server=createServer((req,res)=>{
    if(req.headers.authorization!=='Bearer synthetic'||req.url!=='/rig/v1/events'){res.writeHead(403).end();return}
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({version:1,events:[
      {...event,source:'urn:other'},event,event]}));
  });
  t.after(()=>{dispatch.close();store.close();server.close();rmSync(dir,{recursive:true,force:true})});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');
  const send=(operation:string,input:Data,projectId?:string)=>dispatch({version:2,operation,input,projectId,requestId:randomUUID()});
  const {contextId}=await send('project.list',{});
  const projectId=store.add(dir,'Relay').id;
  const call=(op:string,args:Data)=>send(op,{contextId,...args},projectId);
  const config={url:'http://127.0.0.1:'+addr.port+'/rig/v1/events',token:'synthetic',interval:5,
    subscription:{source:event.source,type:event.type,purpose:'incident',events:4,seconds:15}};
  await call('feed.start',{config});
  let status:Data={};
  for(let i=0;i<150;i++){
    status=await send('feed.status',{contextId});
    if(status.enrollment?.duplicates||!status.running)break;
    await new Promise(resolve=>setTimeout(resolve,15));
  }
  await send('feed.stop',{contextId});
  assert.equal(status.processed,1);
  assert.equal(status.enrollment.filtered,1);
  assert.equal(status.enrollment.duplicates,1);
  const rows=(await call('work.list',{})).items.filter((row:Data)=>row.reference===event.data.reference);
  assert.equal(rows.length,1);
  const {workItemId,taskId}=rows[0];
  const work=await call('work.get',{workItemId,taskId});
  const journey=await call('journey.get',{workItemId,taskId,sessionId:work.incoming.sessionId});
  assert.match(journey.stages[1].analysis.text,/2400 milliseconds/);
  assert.ok(!journey.stages[1].reviewToken);
});

test('PagerDuty v3 and Alertmanager v4 scope projections and real CLI exclude unreviewed content',async()=>{
  const {providerEvents,providerFeedFormat}=await import('../src/provider-intake.ts');
  const event={id:'EV01',event_type:'incident.triggered',resource_type:'incident',occurred_at:'2026-12-20T08:00:00.123Z',
    data:{id:'QINC001',type:'incident',status:'triggered',urgency:'high',service:{id:'PSVC001',type:'service_reference'},
      title:'private annotation',description:'unshared note',html_url:'https://private.invalid/detail'}};
  const projected=providerEvents('pagerduty-v3',{event})[0];
  assert.equal(projected.source,'urn:rig:pagerduty:PSVC001');
  assert.doesNotMatch(JSON.stringify(projected),/annotation|unshared|private\.invalid|QINC001|EV01/);
  assert.deepEqual(providerEvents('pagerduty-v3',{event:{...event,data:{...event.data,title:'edited'}}})[0],projected);
  const run=cli(JSON.stringify({version:1,pagerduty:{serviceId:'PSVC001',webhook:{event}}}));
  assert.equal(run.status,0,run.stderr);
  assert.deepEqual(JSON.parse(run.stdout),projected);
  const resolved=providerEvents('pagerduty-v3',{event:{...event,id:'EV02',event_type:'incident.resolved',data:{...event.data,status:'resolved'}}})[0];
  assert.notEqual(resolved.id,projected.id);
  assert.equal(resolved.data.reference,projected.data.reference);
  assert.throws(()=>providerEvents('pagerduty-v3',{event:{...event,event_type:'incident.resolved'}}));
  assert.throws(()=>providerFeedFormat('pagerduty-v3'));
  assert.throws(()=>providerFeedFormat('pagerduty-v3',{purpose:'feature',source:projected.source,type:projected.type}));
  const group=JSON.parse(raw).alertmanager.webhook;
  const other={...group.alerts[0],fingerprint:'aaaaaaaaaaaaaaaa'};
  const projectedAlerts=providerEvents('alertmanager-v4',{...group,alerts:[...group.alerts,other]});
  assert.equal(projectedAlerts.length,2);
  assert.doesNotMatch(JSON.stringify(projectedAlerts),/private annotation|delivery_p95|webhook-worker|relay-01/);
  assert.notEqual(projectedAlerts[0].source,projectedAlerts[1].source);
  assert.throws(()=>providerEvents('alertmanager-v4',{...group,alerts:[other,other]}));
  assert.throws(()=>providerEvents('alertmanager-v4',{...group,truncatedAlerts:2}));
});

test('native provider selection filters unrelated traffic before examining private evidence',async()=>{
  const {enrolledProviderObservations:select,providerFeedFormat:validate}=await import('../src/provider-intake.ts');
  const scope={purpose:'incident',source:'urn:rig:pagerduty:PSVC001',type:'incident.triggered'};
  const lifecycle={source:scope.source,purpose:'incident',types:['incident.acknowledged','incident.resolved','incident.triggered']};
  assert.equal(validate('pagerduty-v3',lifecycle),'pagerduty-v3');
  for(const bad of [{...lifecycle,type:scope.type},{...lifecycle,types:['incident.*']},{...lifecycle,types:lifecycle.types.slice(0,2)},
    {...lifecycle,types:[scope.type,scope.type,scope.type]},{...lifecycle,instance:'not valid'}])assert.throws(()=>validate('pagerduty-v3',bad));
  assert.throws(()=>validate(undefined,lifecycle));
  const labeled={...lifecycle,instance:'east'};
  assert.throws(()=>select('pagerduty-v3',{event:{}},labeled));
  assert.equal(select('pagerduty-v3',{version:1,instance:'west',webhook:{}},labeled).filtered,1);
  const selected=(event:Data)=>select('pagerduty-v3',{event},scope);
  const unrelated={observations:[],filtered:1};
  assert.deepEqual(selected({resource_type:'pagey',event_type:'pagey.ping'}),unrelated);
  assert.deepEqual(selected({resource_type:'incident',event_type:'incident.escalated'}),unrelated);
  const event={resource_type:'incident',event_type:'incident.triggered',occurred_at:'unreadable',
    data:{type:'incident',service:{type:'service_reference',id:'PSVC002'}}};
  assert.deepEqual(selected(event),unrelated);
  event.data.service.id='PSVC001';
  assert.throws(()=>selected(event));
  assert.throws(()=>selected({...event,resource_type:'other'}));
  const webhook=JSON.parse(raw).alertmanager.webhook;
  const row=webhook.alerts[0];
  const alerts=()=>select('alertmanager-v4',webhook,{...scope,source:'urn:rig:alertmanager:'+row.fingerprint,type:'alert.firing'});
  webhook.alerts.push({...row,fingerprint:'aaaa0000bbbb0000',startsAt:'malformed'});
  assert.equal(alerts().observations.length,1);assert.equal(alerts().filtered,1);
  webhook.alerts.push({...row,status:'resolved'});
  assert.throws(alerts);
});

test('first native resolutions and acknowledgments retain history without starting investigations',async t=>{
  const {providerEvents}=await import('../src/provider-intake.ts');
  const at='2026-12-20T11:00:00Z',alert=JSON.parse(raw).alertmanager.webhook;
  const cases=[
    ...['resolved','acknowledged','triggered'].map(status=>({
      format:'pagerduty-v3' as const,body:{event:{id:'EV1',event_type:'incident.'+status,resource_type:'incident',occurred_at:at,
        data:{id:'INC1',type:'incident',status,service:{id:'PS1',type:'service_reference'}}}},investigate:status==='triggered'})),
    ...['resolved','firing'].map(status=>({
      format:'alertmanager-v4' as const,body:{...alert,status,alerts:[{...alert.alerts[0],status,endsAt:at}]},investigate:status==='firing'}))
  ];
  let payload:unknown;
  const server=createServer((_req,res)=>res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(payload)));
  t.after(()=>{server.closeAllConnections();server.close()});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');
  for(const {format,body,investigate} of cases){
    const home=mkdtempSync(join(tmpdir(),'rig-history-only-'));
    const store=newRegistry(join(home,'private.sqlite'),'fixture'),dispatch=newWorkspace(store,home);
    try{
      const projectId=store.add(home,'Initial reading').id;
      const send=(operation:string,input:Data={},id?:string)=>dispatch({version:2,operation,input,projectId:id,requestId:randomUUID()});
      const {contextId}=await send('project.list');
      const call=(op:string,input:Data={})=>send(op,{contextId,...input},projectId);
      const [event]=providerEvents(format,body);
      payload=body;
      await call('feed.start',{config:{url:'http://127.0.0.1:'+addr.port+'/rig/v1/events',format,interval:5,
        subscription:{source:event.source,type:event.type,purpose:'incident',events:1,seconds:8}}});
      let status:Data={};
      for(let i=0;i<200;i++){
        status=await send('feed.status',{contextId});
        if(!status.running||status.processed||status.lastError)break;
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      await send('feed.stop',{contextId});
      assert.equal(status.lastError,'The event subscription reached its admission limit.',event.type);
      assert.equal(status.processed,1,event.type);
      const {items}=await call('work.list');
      assert.equal(items.length,1);
      const {workItemId,taskId}=items[0];
      const {incoming}=await call('work.get',{workItemId,taskId});
      const {goals}=await call('goal.list',{workItemId,taskId,sessionId:incoming.sessionId});
      assert.equal(goals.length,Number(investigate),event.type);
    }finally{dispatch.close();store.close();rmSync(home,{recursive:true,force:true})}
  }
});

test('provider receipts survive restart, isolate generic copies and preserve the engineer’s annotations on late reports',async t=>{
  const {providerEvents}=await import('../src/provider-intake.ts');
  const dir=mkdtempSync(join(tmpdir(),'rig-incident-history-')),db=join(dir,'private.sqlite');
  let store=newRegistry(db,'fixture'),dispatch=newWorkspace(store,dir);
  const projectId=store.add(dir,'Lantern').id;
  const record=(id:string,status:string,minute:string)=>({event:{id,event_type:'incident.'+status,
    resource_type:'incident',occurred_at:'2026-12-20T08:'+minute+':00Z',data:{id:'TESTINC',type:'incident',status,
      service:{id:'PSVC001',type:'service_reference'},description:'never include this'}}});
  const trigger=record('event01','triggered','05');
  let body:Data=trigger;
  const server=createServer((req,res)=>res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(body)));
  t.after(()=>{dispatch.close();store.close();server.close();rmSync(dir,{recursive:true,force:true})});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');
  const send=(operation:string,input:Data,projectId?:string)=>dispatch({version:2,operation,input,projectId,requestId:randomUUID()});
  let {contextId}=await send('project.list',{});
  const call=(operation:string,input:Data={})=>send(operation,{contextId,...input},projectId);
  const {port}=addr;
  const types=['incident.triggered','incident.acknowledged','incident.resolved'];
  async function deliver(payload:typeof trigger,generic=false,instance?:string,metric?:Data){
    const event=providerEvents('pagerduty-v3',payload)[0];
    body=generic?{version:1,events:[event]}:instance?{version:1,instance,webhook:payload}:payload;
    if(metric)body={version:2,instance,webhook:payload,evidence:[{...metric,kind:'metrics',source:event.source,occurrence:payload.event.data.id}]};
    const config={url:'http://127.0.0.1:'+port+'/rig/v1/events',interval:5,...(generic?{}:{format:'pagerduty-v3'}),
      subscription:{source:event.source,...(instance?{types,instance}:{type:event.type}),purpose:'incident',
        ...(metric?{evidence:['metrics']}:{}),events:metric?2:1,seconds:8}};
    await call('feed.start',{config});
    let status:Data={};
    for(let i=0;i<150;i++){
      status=await send('feed.status',{contextId});
      if(status.enrollment?.duplicates||status.lastError||!status.running)break;
      await new Promise(resolve=>setTimeout(resolve,15));
    }
    await send('feed.stop',{contextId});
    return status;
  }
  assert.equal((await deliver(trigger)).processed,1);
  const tasks=async()=>(await call('work.list')).items;
  const [{workItemId,taskId}]=await tasks();
  const work=()=>call('work.get',{workItemId,taskId});
  const initial=await work();
  const {sessionId,providerHistory,investigation}=initial.incoming;
  const pending=()=>call('incident.updates');
  const inventory=await pending();
  assert.equal(inventory.unavailable,0);assert.equal(inventory.omitted,0);
  assert.equal(inventory.updates.length,1);
  assert.equal(inventory.updates[0].sessionId,sessionId);
  assert.equal(inventory.updates[0].unread,1);
  assert.deepEqual(inventory.updates[0].changes[0].fileIds,[providerHistory.observations[0].fileId]);
  assert.equal((await pending()).basis,inventory.basis);
  assert.doesNotMatch(JSON.stringify(inventory),/never include|reviewToken|caseKey/);
  await assert.rejects(call('incident.updates',{sessionId}),{status:400});
  await assert.rejects(send('incident.updates',{contextId}));
  const otherProject=store.add(mkdtempSync(join(dir,'other-')),'Other private customer').id;
  assert.deepEqual((await send('incident.updates',{contextId},otherProject)).updates,[]);
  assert.equal(investigation.total,1);
  assert.equal(investigation.timeline[0].state,'latest');
  assert.ok(investigation.nextChecks.length);
  assert.doesNotMatch(JSON.stringify(investigation),/never include/);
  const unseen=async()=>(await call('inbox.list',{state:'unreviewed'})).items.some((item:Data)=>item.taskId===taskId);
  const seen=(reviewToken:string)=>call('work.review',{workItemId,taskId,sessionId,reviewToken});
  assert.equal(initial.checkpointRevision,'0');
  assert.ok(initial.unreviewed&&await unseen());
  const alternate=await call('session.open',{workItemId,taskId});
  const alternateKey={workItemId,taskId,sessionId:alternate.sessionId};
  const other=await call('work.get',alternateKey);
  assert.equal(other.incoming.sessionId,sessionId);
  assert.equal(other.incoming.providerHistory,undefined);
  assert.equal(other.incoming.investigation,undefined);
  assert.equal(other.incoming.goalId,undefined);
  assert.equal(other.unreviewed,false);
  assert.notEqual(other.reviewToken,initial.reviewToken);
  await assert.rejects(call('work.review',{...alternateKey,reviewToken:initial.reviewToken}),{status:409});
  assert.ok(await unseen());
  await seen(initial.reviewToken);
  assert.deepEqual((await pending()).updates,[]);
  assert.equal(await unseen(),false);
  const {fileId}=providerHistory.observations[0];
  const key={workItemId,taskId,sessionId,fileId};
  assert.equal((await call('goal.list',{workItemId,taskId,sessionId})).intakePlan,undefined);
  const base=await call('file.open',key);
  assert.doesNotMatch(base.base,/never include/);
  await call('file.saveDraft',{...key,baseDigest:base.baseDigest,expectedRevision:'0',expectedTaskRevision:initial.taskRevision,text:'private note'});
  const write={...key,baseDigest:base.baseDigest,expectedRevision:base.revision};
  await assert.rejects(call('file.replace',{...write,text:'changed'}),{status:409});
  await assert.rejects(call('file.remove',write),{status:409});
  dispatch.close();store.close();
  store=newRegistry(db,'fixture');dispatch=newWorkspace(store,dir);
  contextId=(await send('project.list',{})).contextId;
  assert.equal((await deliver(trigger)).enrollment.duplicates,1);
  assert.equal((await work()).incoming.investigation.basis,investigation.basis);
  assert.equal(await unseen(),false);
  assert.equal((await deliver(record('event02','resolved','10'))).processed,1);
  const resolution=await pending();
  assert.equal(resolution.updates[0].unread,1);
  assert.equal(resolution.updates[0].changes[0].change,'compared');
  assert.match(resolution.updates[0].changes[0].summary,/triggered.+resolved/);
  assert.equal(resolution.updates[0].changes[0].fileIds.length,2);
  assert.doesNotMatch(JSON.stringify(resolution),/private note/);
  const resolved=await work();
  assert.ok(resolved.unreviewed&&await unseen());
  assert.notEqual(resolved.reviewToken,initial.reviewToken);
  await assert.rejects(seen(initial.reviewToken),{status:409});
  assert.equal((await deliver(record('event03','acknowledged','07'))).processed,1);
  const late=(await pending()).updates[0];
  assert.equal(late.unread,2);
  assert.equal(late.changes[0].change,'late');
  const withdraw=store.db.prepare('UPDATE source_entries SET generation=generation+? WHERE file_id=?');
  withdraw.run(1,fileId);
  const withheldUpdate=await pending();
  assert.equal(withheldUpdate.unavailable,1);
  assert.deepEqual(withheldUpdate.updates,[]);
  withdraw.run(-1,fileId);
  assert.deepEqual((await pending()).updates[0],late);
  await assert.rejects(seen(resolved.reviewToken),{status:409});
  assert.equal(await unseen(),true);
  assert.equal((await tasks()).length,1);
  assert.equal((await deliver(record('event03','acknowledged','09'))).processed,0);
  const updated=await work();
  assert.equal(updated.taskRevision,initial.taskRevision);
  assert.equal(updated.incoming.sessionId,sessionId);
  await seen(updated.reviewToken);
  assert.deepEqual((await pending()).updates,[]);
  assert.equal(await unseen(),false);
  assert.equal((await work()).unreviewed,false);
  const history=updated.incoming.providerHistory;
  const changes=updated.incoming.investigation;
  assert.notEqual(changes.basis,investigation.basis);
  assert.equal(changes.total,3);
  assert.match(changes.timeline[0].summary,/resolved/);
  assert.equal(changes.timeline[1].late,true);
  assert.equal(changes.timeline[1].state,'superseded');
  assert.doesNotMatch(JSON.stringify(changes),/private note/);
  assert.equal(history.total,3);
  // A temporary withdrawal of one already reviewed source cannot make its
  // visible siblings new or be acknowledged via a different session.
  const fileKey=history.observations[1].fileId;
  const original=store.db.prepare('SELECT generation FROM source_entries WHERE file_id=?').get(fileKey)!;
  const setGeneration=store.db.prepare('UPDATE source_entries SET generation=? WHERE file_id=?');
  assert.equal(setGeneration.run(Number(original.generation)+1,fileKey).changes,1);
  const lost=(await work()).incoming;
  assert.equal(lost.investigation.status,'unavailable');
  assert.equal(lost.providerHistory,undefined);
  assert.deepEqual(lost.investigation.timeline,[]);
  assert.equal((await work()).unreviewed,false);
  assert.equal(await unseen(),false);
  assert.equal(setGeneration.run(original.generation,fileKey).changes,1);
  assert.equal(await unseen(),false);
  assert.deepEqual(history.observations.map((o:Data)=>o.transition),['incident.acknowledged','incident.resolved','incident.triggered']);
  assert.ok(history.observations[0].reportedAt<history.observations[1].reportedAt);
  assert.equal((await call('file.open',key)).text,'private note');
  assert.equal((await call('file.open',key)).base,base.base);
  assert.equal((await deliver(trigger,true)).processed,1);
  assert.equal((await tasks()).length,2);
  assert.equal((await work()).incoming.providerHistory.total,3);
  assert.equal((await deliver(trigger,false,'east')).processed,1);
  assert.equal((await deliver(trigger,false,'west')).processed,1);
  assert.equal((await deliver(record('event02','resolved','10'),false,'east')).processed,1);
  assert.equal((await tasks()).length,4);
  const histories=await Promise.all((await tasks()).map(async ({workItemId,taskId}:Data)=>
    (await call('work.get',{workItemId,taskId})).incoming.providerHistory?.total??0));
  assert.deepEqual(histories.sort(),[0,1,2,3]);

  const priorIds=new Set((await tasks()).map((row:Data)=>row.workItemId));
  const now=Date.now(),ago=(minutes:number)=>new Date(now-minutes*60000).toISOString();
  const page=record('event04','resolved','00');
  page.event.occurred_at=ago(2);
  const metric=(id:string,minutes:number,value=12)=>({id,at:ago(minutes),metric:'queue_depth',value,samples:10,windowSeconds:60,
    baseline:{at:ago(5),value:4,samples:10,windowSeconds:60}});
  const observe=(row:Data)=>deliver(page,false,'south',row);
  assert.equal((await observe(metric('before',3))).processed,2);
  const south=(await tasks()).find((row:Data)=>!priorIds.has(row.workItemId));
  const inspect=async()=>(await call('work.get',{workItemId:south.workItemId,taskId:south.taskId})).incoming;
  const first=await inspect();
  const intake={workItemId:south.workItemId,taskId:south.taskId,sessionId:first.sessionId};
  const openIntake=(plan:Data,extra:Data={})=>call('goal.open',{...intake,expectedTaskRevision:'1',intakeBasis:plan.basis,...extra});
  const initialGoals=await call('goal.list',intake);
  assert.deepEqual(initialGoals.intakePlan.inputs.map((i:Data)=>i.kind),['pager','metrics']);
  // A resolution arriving first is history. Comparing it with the
  // metric is still available, without automatic investigation.
  assert.deepEqual(initialGoals.goals,[]);
  const needsMetric=(assessment:Data)=>{
    assert.match(assessment.handoff,/before closing the incident\. Request a metric window after/);
    assert.match(assessment.gaps.join(' '),/covers time after the latest provider transition/);
  };
  needsMetric(first.providerHistory.assessment);
  assert.equal((await observe(metric('before',3))).enrollment.duplicates,2);
  assert.equal((await observe(metric('equal',2))).processed,1);
  await assert.rejects(openIntake(initialGoals.intakePlan),{status:409});
  needsMetric((await inspect()).providerHistory.assessment);
  assert.equal((await observe(metric('overlap',1.5))).processed,1);
  const overlap=(await inspect()).providerHistory.assessment;
  assert.match(overlap.gaps.join(' '),/overlaps the latest provider transition/);
  assert.match(overlap.handoff,/Request a metric window after/);
  assert.equal((await observe(metric('overlap',1.5))).enrollment.duplicates,2);
  assert.equal((await observe(metric('after',1))).processed,1);
  const latest=await inspect();
  assert.equal(latest.sessionId,first.sessionId);
  assert.equal(latest.providerHistory.total,1);
  const {assessment}=latest.providerHistory;
  assert.equal(assessment.telemetry.timeline.length,4);
  assert.match(assessment.handoff,/before closing the incident\. Check whether the reported increase/);
  assert.doesNotMatch(assessment.gaps.join(' '),/covers time after/);
  const next=(await call('goal.list',intake)).intakePlan;
  assert.notEqual(next.basis,initialGoals.intakePlan.basis);
  await assert.rejects(openIntake(next,{outcome:'custom'}),{status:400});
  assert.deepEqual((await call('goal.list',intake)).goals,[]);
  const follow=await openIntake(next);
  assert.equal(follow.budget.spentCalls,0);
  assert.equal((await call('goal.list',intake)).intakePlan,undefined);
  await assert.rejects(openIntake(next),{status:409});
  const ref={...intake,goalId:follow.goalId};
  const preview=await call('goal.preview',{...ref,expectedRevision:follow.revision});
  const read=await call('goal.start',{...ref,expectedRevision:preview.revision,previewId:preview.previewId});
  assert.equal(read.budget.spentCalls,next.inputs.length);
  assert.deepEqual(read.results.map((row:Data)=>row.evidence.some((e:Data)=>e.line)),[true,true]);
  const wide=metric('wide',0.5);
  wide.windowSeconds=wide.baseline.windowSeconds=180;
  assert.equal((await observe(wide)).processed,1);
  assert.equal((await call('goal.get',ref)).status,'stale');
  const afterChange=await call('goal.list',intake);
  assert.ok(afterChange.intakePlan);
  assert.deepEqual(afterChange.goals.map((goal:Data)=>[goal.goalId,goal.status]),[[follow.goalId,'stale']]);
  const combined=(await inspect()).providerHistory.assessment;
  assert.doesNotMatch(combined.gaps.join(' '),/overlaps the latest provider transition/);
  assert.match(combined.handoff,/Check whether the reported increase/);
  const {trends}=combined.telemetry;
  assert.equal(trends.length,2);
  const narrow=trends.find((row:Data)=>row.windowSeconds===60);
  assert.equal(narrow.points.length,4);
  assert.equal(narrow.points.at(-1).value,12);
  assert.equal(narrow.points.at(-1).baseline.value,4);
  const speech={focus:intake,stream:randomUUID(),workspace:true,panel:'overview'};
  const readWindow=(readingId:string)=>call('assistant.command',{...speech,text:'Read this chart',
    screen:{version:1,surface:'task',focus:'workspace',controls:['incidentChart'],chart:{kind:'reported',readingId}}});
  const old=narrow.points.at(-1).readingId;
  assert.match(old,/^[a-f0-9]{64}$/);
  const narrated=await readWindow(old);
  assert.equal(narrated.observedTrend,true);
  assert.match(narrated.summary,/Reported 12 from 10 samples/);
  assert.match(narrated.summary,/baseline 4/);
  const compare=(text:string)=>call('assistant.command',{...speech,text});
  assert.match((await compare('show queue trend')).summary,/Choose the metric and window/);
  assert.match((await compare('show 60 second queue trend')).summary,/Newest reading was 12/);
  assert.match((await compare('show latency trend')).summary,/No match/);
  assert.equal((await observe(metric('conflict',1,2))).processed,1);
  const disagreement=(await inspect()).investigation;
  assert.equal(disagreement.status,'conflict');
  const update=(await pending()).updates.find((item:Data)=>item.taskId===south.taskId);
  assert.equal(update.status,'conflict');
  assert.equal(update.changes[0].change,'conflict');
  assert.equal(update.changes[0].fileIds.length,2);
  assert.match(update.nextChecks[0].summary,/conflicting originals/);
  assert.ok(disagreement.timeline.some((row:Data)=>row.conflict&&row.fileIds.length===2&&!/12 from/.test(row.summary)));
  const spoken=await compare('what changed in this incident');
  assert.match(spoken.detail,/Private incident review/);
  const disputed=(await inspect()).providerHistory.assessment.telemetry;
  assert.equal(disputed.status,'conflict');
  const withheld=disputed.trends.find((row:Data)=>row.windowSeconds===60).points.at(-1);
  assert.equal(withheld.freshness,'conflict');
  assert.equal(withheld.fileIds.length,2);
  for(const key of ['value','baseline','samples'])assert.ok(!Object.hasOwn(withheld,key));
  await assert.rejects(readWindow(old),{status:409});
  assert.match((await readWindow(withheld.readingId)).summary,/Reports disagree. Value withheld/);
  assert.equal((await tasks()).length,5);
  const known=new Set((await tasks()).map((row:Data)=>row.workItemId));
  const skew=record('event05','resolved','10');
  skew.event.occurred_at=ago(-60);
  assert.equal((await deliver(skew,false,'north',metric('newer',1))).processed,2);
  const north=(await tasks()).find((row:Data)=>!known.has(row.workItemId));
  const readNorth=async()=>(await call('work.get',{workItemId:north.workItemId,taskId:north.taskId})).incoming.providerHistory;
  const future=await readNorth();
  const northSession=(await call('work.get',{workItemId:north.workItemId,taskId:north.taskId})).incoming.sessionId;
  assert.equal((await call('goal.list',{workItemId:north.workItemId,taskId:north.taskId,sessionId:northSession})).intakePlan,undefined);
  assert.equal(future.assessment.latestReportedAt,undefined);
  assert.ok((await pending()).updates.find((row:Data)=>row.taskId===north.taskId).changes
    .some((item:Data)=>item.change==='excluded'&&item.freshness==='future'));
  assert.match(future.assessment.handoff,/clock/);
  assert.doesNotMatch(JSON.stringify(future.assessment),/latest provider transition|before closing/);
  assert.equal(future.assessment.telemetry.timeline.length,1);
  const reopen=record('event06','triggered','12');
  reopen.event.occurred_at=ago(2);
  assert.equal((await deliver(reopen,false,'north')).processed,1);
  const current=await readNorth();
  assert.equal(current.total,2);
  assert.equal(Date.parse(current.assessment.latestReportedAt),Date.parse(reopen.event.occurred_at));
  assert.equal(current.assessment.lateArrival,false);
  assert.match(current.assessment.summary,/after the latest provider transition/);
  assert.ok(current.assessment.evidenceFileIds.includes(future.observations[0].fileId));
  assert.equal((await deliver(skew,false,'north',metric('newer',1))).enrollment.duplicates,2);
  assert.equal((await readNorth()).total,2);

  // A late original can contradict the embedded baseline in an already
  // reviewed head. Keep both citations, never advance on the old chart ID.
  const reviewedNorth=await call('work.get',{workItemId:north.workItemId,taskId:north.taskId,sessionId:northSession});
  await call('work.review',{workItemId:north.workItemId,taskId:north.taskId,sessionId:northSession,reviewToken:reviewedNorth.reviewToken});
  const {baseline,...originalWindow}=metric('retained',5,90);
  assert.equal((await deliver(reopen,false,'north',originalWindow)).processed,1);
  const changedNorth=(await call('work.get',{workItemId:north.workItemId,taskId:north.taskId})).incoming;
  assert.equal(changedNorth.investigation.status,'conflict');
  assert.equal(changedNorth.providerHistory.assessment.telemetry.status,'conflict');
  const clash=changedNorth.investigation.changes.find((row:Data)=>/baseline conflicts/.test(row.summary));
  assert.equal(clash.fileIds.length,2);
  assert.equal(new Set(changedNorth.investigation.timeline.flatMap((row:Data)=>row.fileIds)).size,changedNorth.investigation.total);
  const lateNotice=(await pending()).updates.find((row:Data)=>row.taskId===north.taskId);
  assert.equal(lateNotice.status,'conflict');
  const alert=lateNotice.changes.find((row:Data)=>row.change==='conflict');
  assert.deepEqual(new Set(alert.fileIds),new Set(clash.fileIds));

  // An unread overflow must remain discoverable. Explicitly reviewing the top
  // session brings the prior ninth candidate back, never a different project.
  const before=await pending();
  const count=before.updates.length+before.unavailable+before.omitted;
  for(let i=1;i<=9;i++)assert.equal((await deliver(record('extra0'+i,'triggered','12'),false,'relay'+i)).processed,1);
  const full=await pending();
  assert.equal(full.updates.length,8);
  assert.equal(full.unavailable,0);
  assert.equal(full.omitted,count+1);
  assert.equal(new Set(full.updates.map((row:Data)=>row.taskId)).size,8);
  const [top]=full.updates;
  const detail=await call('work.get',{workItemId:top.workItemId,taskId:top.taskId,sessionId:top.sessionId});
  await call('work.review',{workItemId:top.workItemId,taskId:top.taskId,sessionId:top.sessionId,reviewToken:detail.reviewToken});
  const filled=await pending();
  assert.equal(filled.omitted,count);
  assert.equal(filled.updates.length,8);
  assert.deepEqual(filled.updates.slice(0,7).map((row:Data)=>row.taskId),full.updates.slice(1).map((row:Data)=>row.taskId));
  assert.ok(!full.updates.some((row:Data)=>row.taskId===filled.updates[7].taskId));
  assert.deepEqual((await send('incident.updates',{contextId},otherProject)).updates,[]);
});

test('a single bounded lifecycle lease receives all reviewed types and stops automatically',{timeout:24000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'rig-lifecycle-'));
  const store=newRegistry(join(dir,'intake.sqlite'),'fixture'),dispatch=newWorkspace(store,dir);
  const projectId=store.add(dir,'Quay').id;
  const transitions=['triggered','acknowledged','resolved'];
  let requests=0;
  const server=createServer((_req,res)=>{
    const status=transitions[requests++];
    const event={id:'example-'+requests,event_type:'incident.'+status,resource_type:'incident',
      occurred_at:'2026-12-20T09:0'+requests+':00Z',data:{type:'incident',id:'OCC1',status,service:{id:'PSVC001',type:'service_reference'}}};
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({version:1,instance:'internal',webhook:{event}}));
  });
  t.after(()=>{dispatch.close();store.close();server.close();rmSync(dir,{recursive:true,force:true})});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');
  const send=(operation:string,input:Data,projectId?:string)=>dispatch({version:2,operation,input,projectId,requestId:randomUUID()});
  const {contextId}=await send('project.list',{});
  const types=transitions.map(s=>'incident.'+s);
  await send('feed.start',{contextId,config:{url:'http://127.0.0.1:'+addr.port+'/rig/v1/events',interval:5,format:'pagerduty-v3',
    subscription:{source:'urn:rig:pagerduty:PSVC001',types,purpose:'incident',instance:'internal',events:3,seconds:18}}},projectId);
  let state:Data;
  do{
    await new Promise(resolve=>setTimeout(resolve,100));
    state=await send('feed.status',{contextId});
  }while(state.running);
  assert.equal(requests,3);
  assert.equal(state.enrollment.admitted,3);
  const {items}=await send('work.list',{contextId},projectId);
  assert.equal(items.length,1);
  const {workItemId,taskId}=items[0];
  const {incoming}=await send('work.get',{contextId,workItemId,taskId},projectId);
  assert.deepEqual(incoming.providerHistory.observations.map((v:Data)=>v.transition),types.toReversed());
});

test('resumable monitoring binds the remaining budget, rejects altered schedules and respects long Retry-After',{timeout:9500},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'rig-monitor-'));
  const store=newRegistry(join(dir,'intake.sqlite'),'fixture');
  const projectId=store.add(dir,'South').id;
  let dispatch=newWorkspace(store,dir),requests=0;
  const server=createServer((_req,res)=>{
    requests++;
    if(requests>1){res.writeHead(429,{'Retry-After':'999'}).end();return}
    const event={id:'example-01',event_type:'incident.triggered',resource_type:'incident',
      occurred_at:'2026-12-20T09:01:00Z',data:{type:'incident',id:'OCC1',status:'triggered',service:{id:'PSVC001',type:'service_reference'}}};
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({version:1,instance:'internal',webhook:{event}}));
  });
  t.after(()=>{dispatch.close();store.close();server.close();rmSync(dir,{recursive:true,force:true})});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');
  const send=(operation:string,input:Data,projectId?:string)=>dispatch({version:2,operation,input,projectId,requestId:randomUUID()});
  let {contextId}=await send('project.list',{});
  const start=()=>send('feed.start',{contextId,config:{url:'http://127.0.0.1:'+addr.port+'/rig/v1/events',interval:5,
    format:'pagerduty-v3',resume:true,subscription:{source:'urn:rig:pagerduty:PSVC001',type:'incident.triggered',
      purpose:'incident',instance:'internal',events:3,seconds:60}}},projectId);
  const status=()=>send('feed.status',{contextId});
  const reopen=async()=>{
    dispatch=newWorkspace(store,dir);
    ({contextId}=await send('project.list',{}));
    return status();
  };
  await start();
  for(let i=0;i<100&&!(await status()).processed;i++)await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal((await status()).recovery.remainingEvents,2);
  const items=async()=>(await send('work.list',{contextId},projectId)).items.map((row:Data)=>[row.workItemId,row.taskId,row.reference]);
  const admitted=await items();
  assert.equal(admitted.filter((row:Data)=>row[2]?.startsWith('PD-')).length,1);
  dispatch.close();
  const recovered=await reopen();
  assert.equal(recovered.recovery.recovered,true);
  assert.equal(recovered.recovery.remainingEvents,2);
  await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal(requests,1);
  dispatch.close();
  store.db.prepare('UPDATE private_monitoring_lease SET next_poll=next_poll+1').run();
  assert.equal((await reopen()).running,false);
  assert.equal(requests,1);
  await start();
  for(let i=0;i<100&&(await status()).running;i++)await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal((await status()).running,false);
  dispatch.close();
  assert.equal((await reopen()).running,false);
  assert.equal(requests,2);
  assert.deepEqual(await items(),admitted);
});
