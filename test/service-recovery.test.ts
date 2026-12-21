import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {recoveryReport,serviceRecovery,serviceUnavailable} from '../src/service-recovery.ts';
import {teamClient} from '../src/teams/client.ts';
import {cancellableTimeout} from '../src/operations.ts';

const identity=()=>({orgId:randomUUID(),principalId:randomUUID(),deviceId:randomUUID(),
  incarnation:randomUUID(),policyVersion:'1',visibilityVersion:'1'});

test('the recovery interval needs a prior baseline, two consecutive opens and one stable identity',async()=>{
  let ticks=0,wall=10000;
  const observer=serviceRecovery({clock:()=>wall,monotonic:()=>ticks,limitMs:20});
  const actor=identity();
  const sample=async(t:number,ok=true)=>{
    ticks=t;wall=Math.ceil(t)+10000+(t>=20?400:0);
    if(ok)await observer.observe(async()=>actor);
    else await assert.rejects(observer.observe(async()=>{throw serviceUnavailable()}));
    return observer.assessment();
  };
  assert.equal((await sample(0)).status,'available');
  assert.equal((await sample(10,false)).status,'interrupted');
  assert.equal((await sample(20)).status,'confirming');
  const confirmed=await sample(30.2);
  assert.equal(confirmed.status,'recovered');
  assert.equal(confirmed.comparison,'exceeded');
  assert.equal(confirmed.interruption?.firstSuccessAfterMs,10);
  assert.equal(confirmed.interruption?.confirmedAfterMs,21);
  const report=recoveryReport(confirmed,21);
  assert.match(report.lines.join(' '),/fits this limit/);
  for(const id of Object.values(actor).filter(v=>v.includes('-')))assert(!JSON.stringify(report).includes(id));
  await sample(35,false);await sample(40);await sample(42,false);
  assert.equal((await sample(43)).status,'confirming');
  assert.equal((await sample(46)).interruption?.firstSuccessAfterMs,8);
  actor.visibilityVersion='2';
  const change=await sample(47);
  assert.equal(change.samples,1);
  assert.equal(change.reason,'authority_changed');
  assert.equal(change.interruption,undefined);
  await sample(50,false);
  actor.incarnation=randomUUID();
  assert.equal((await sample(52)).comparison,'unconfirmed');
  assert.equal((await sample(53)).status,'available');
  ticks+=60000;wall+=60000;
  assert.equal(observer.assessment().status,'stale');
  assert.equal(observer.assessment().samples,0);
  await sample(ticks+1);
  wall+=600;assert.equal(observer.assessment().status,'available');
  wall+=600;assert.equal(observer.assessment().reason,'clock');
  assert.equal(observer.assessment().samples,0);
  await sample(ticks+1300);
  ticks--;
  assert.equal(observer.assessment().reason,'clock');
});

test('a late or cancelled diagnostic cannot override a denial or add a sample',async()=>{
  assert.equal(cancellableTimeout('sync.status'),undefined);
  assert.equal(cancellableTimeout('sync.share',{report:'recovery'}),undefined);
  assert.ok(cancellableTimeout('sync.status',{report:'recovery'}));
  const observer=serviceRecovery(),actor=identity();
  await observer.observe(async()=>actor);
  const deferred=Promise.withResolvers<typeof actor>(),exit=new AbortController();
  const pending=observer.observe(()=>deferred.promise,exit.signal);
  observer.clear(Error('ACCESS_DENIED'));
  exit.abort();
  deferred.resolve(actor);await pending;
  assert.equal(observer.assessment().reason,'access_denied');
  assert.equal(observer.assessment().samples,0);
  await observer.observe(async()=>actor);
  await assert.rejects(observer.observe(async()=>{assert.fail('An aborted request entered the transport.')},exit.signal),{name:'AbortError'});
  assert.equal(observer.assessment().samples,1);
  const both=Promise.withResolvers<typeof actor>();
  const first=observer.observe(()=>both.promise);
  await observer.observe(async()=>actor);
  both.resolve(actor);await first;
  assert.equal(observer.assessment().reason,'overlap');
  assert.equal(observer.assessment().samples,0);
});

test('only a complete bound service response counts and dismissing a request never retries or certifies it',async t=>{
  const actor=identity(),token=randomUUID();
  const arrived=Promise.withResolvers<void>(),closed=Promise.withResolvers<void>();
  let mode='ok',calls=0;
  const server=createServer(async(req,res)=>{
    calls++;
    assert.equal(req.url,'/v2/sync/open');
    assert.equal(req.headers.authorization,'Bearer '+token);
    const chunks=[];for await(const part of req)chunks.push(part);
    const record=JSON.parse(Buffer.concat(chunks).toString());
    assert.deepEqual(record.input,{});
    const {requestId}=record;
    const reply={version:2,requestId:mode==='wrong-id'?randomUUID():requestId};
    const result={...actor,serverTime:mode==='invalid-time'?'2025-02-30':new Date().toISOString(),
      ...(mode==='extra-field'&&{internal:'unrelated field'})};
    const failed=mode==='denied'||mode==='busy';
    const status=failed?(mode==='denied'?403:503):200;
    const error={code:mode==='denied'?'ACCESS_DENIED':'SERVICE_UNAVAILABLE',retryable:false};
    const mime=mode==='proxy'?'application/json; charset=utf-8, text/html':'application/json; charset=utf-8';
    res.writeHead(status,{'Content-Type':mime});
    if(mode==='hang'){
      res.once('close',closed.resolve);
      res.write('{"version":');arrived.resolve();return;
    }
    const body=JSON.stringify(failed?{...reply,ok:false,error}:{...reply,ok:true,result});
    res.end(mode==='duplicate'?body.replace('"version":2','"version":2,"version":2'):body);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  const addr=server.address();assert.ok(addr&&typeof addr==='object');
  const client=teamClient({origin:'http://127.0.0.1:'+addr.port,token});
  let active=await client.open();
  const view=()=>client.recovery(active);
  assert.equal(view().samples,1);
  mode='busy';await assert.rejects(client.open(),/SERVICE_UNAVAILABLE/);
  assert.equal(view().status,'interrupted');
  mode='ok';active=await client.open();
  assert.equal(view().status,'confirming');
  active=await client.open();
  assert.equal(view().status,'recovered');
  for(mode of ['extra-field','invalid-time','proxy','wrong-id','duplicate','denied']){
    if(['extra-field','invalid-time','proxy'].includes(mode))active=await client.open();
    else await assert.rejects(client.open());
    assert.equal(view().samples,0,mode);
    assert.equal(view().status,'blocked',mode);
    if(mode==='denied')assert.equal(view().reason,'access_denied');
    mode='ok';active=await client.open();
    assert.equal(view().status,'available');assert.equal(view().samples,1);
  }
  mode='hang';const exit=new AbortController(),count=calls;
  const pending=client.open(exit.signal);
  await arrived.promise;
  exit.abort(new DOMException('Dismissed','TimeoutError'));
  await assert.rejects(pending);
  await closed.promise;
  assert.equal(calls,count+1);
  assert.equal(view().status,'blocked');
  assert.equal(view().samples,0);
  assert.equal(view().interruption,undefined);
  mode='ok';active=await client.open();
  assert.equal(view().samples,1);
  assert.throws(()=>client.recovery({...active,incarnation:randomUUID()}),/RESYNC_REQUIRED/);
});
