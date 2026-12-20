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
