// A deliberately small, fictional webhook receiver. Its only effect is a row
// in a private SQLite ledger. The driver supplies an explicit event stream.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {decode} from '../../src/contracts.ts';

type Release='v8'|'v9'|'v10';
type Scan={eventId:string,parcel:string,attempt:number};
const scans:Scan[]=Array.from({length:100},(_,i)=>({
  eventId:'scan-'+String(i+1).padStart(3,'0'),parcel:'parcel-'+(1000+i),attempt:1
}));
// The carrier issues eight second deliveries on every trace. The harness
// never resends an HTTP call after an ambiguous outcome.
const repeats=scans.filter((_,i)=>i%13===0).map(scan=>({...scan,attempt:2}));

function receive(db:DatabaseSync,release:Release,tenant:string,scan:Scan){
  const {eventId,parcel,attempt}=scan;
  // The regression uses a different idempotency key on each retry.
  const key=release==='v9'&&attempt>1?eventId+'#'+attempt:eventId;
  const result=db.prepare('INSERT INTO notifications VALUES(?,?,?,?,?) ON CONFLICT(tenant,event_key) DO NOTHING')
    .run(tenant,key,eventId,parcel,release);
  if(result.changes)return 201;
  const old=db.prepare('SELECT parcel FROM notifications WHERE tenant=? AND event_key=?').get(tenant,key);
  return old?.parcel===parcel?200:409;
}

async function run(file:string,release:Release,input:Scan[],controls=false){
  const db=new DatabaseSync(file);
  const harbor=randomUUID(),neighbor=randomUUID();
  const server=createServer(async(req,res)=>{
    const reply=(status:number)=>{res.writeHead(status,{'cache-control':'no-store'});res.end()};
    const tenant=req.headers.authorization==='Bearer '+harbor?'harbor':
      req.headers.authorization==='Bearer '+neighbor?'neighbor':undefined;
    if(!tenant)return reply(401);
    if(req.method!=='POST'||req.url!=='/webhook')return reply(404);
    if(req.headers['content-type']!=='application/json')return reply(415);
    try{
      const chunks:Buffer[]=[];
      let bytes=0;
      for await(const b of req){
        if((bytes+=b.length)>512)return reply(413);
        chunks.push(b);
      }
      const event=decode(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));
      const {eventId,parcel,attempt}=event;
      if(Object.keys(event).length!==3||typeof eventId!=='string'||!/^scan-\d{3}$/.test(eventId)||
        typeof parcel!=='string'||!/^parcel-\d{4}$/.test(parcel)||![1,2,3].includes(attempt))return reply(400);
      reply(receive(db,release,tenant,{eventId,parcel,attempt}));
    }catch{reply(400)}
  });
  try{
    db.exec(`CREATE TABLE IF NOT EXISTS notifications(
      tenant TEXT, event_key TEXT, event_id TEXT NOT NULL, parcel TEXT NOT NULL, release TEXT NOT NULL,
      PRIMARY KEY(tenant,event_key)) STRICT`);
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const address=server.address();
    assert.ok(address&&typeof address==='object');
    const {port}=address;
    async function post(scan:Scan,credential:string=harbor){
      const response=await fetch('http://127.0.0.1:'+port+'/webhook',{method:'POST',
        body:JSON.stringify(scan),redirect:'error',signal:AbortSignal.timeout(3000),
        headers:{'content-type':'application/json',authorization:'Bearer '+credential}});
      await response.arrayBuffer();
      return response.status;
    }
    const statuses:number[]=[];
    for(const item of input)statuses.push(await post(item));
    if(controls){
      assert.equal(await post(scans[0],'unrecognized'),401);
      assert.equal(await post({...scans[0],parcel:'parcel-9999'}),409);
      assert.equal(await post(scans[0],neighbor),201);
      // Two overlapping deliveries of a new event must have one durable effect.
      const extra={eventId:'scan-101',parcel:'parcel-1100',attempt:1};
      assert.deepEqual((await Promise.all([post(extra,neighbor),post({...extra,attempt:2},neighbor)])).sort(),[200,201]);
    }
    return statuses;
  }finally{
    if(server.listening){
      const closed=once(server,'close');
      server.close();
      server.closeAllConnections();
      await closed;
    }
    db.close();
  }
}

// The source ledger is inspected separately, after the HTTP service has
// released its database. Do not infer duplicate effects from retry counters.
function audit(file:string){
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    const rows=db.prepare("SELECT event_id,count(*) AS n FROM notifications WHERE tenant='harbor' GROUP BY event_id ORDER BY event_id").all();
    const neighbor=db.prepare("SELECT count(*) AS n FROM notifications WHERE tenant='neighbor'").get();
    return {posted:rows.reduce((sum,r)=>sum+Number(r.n),0),distinct:rows.length,neighbor:Number(neighbor?.n),
      duplicateIds:rows.filter(row=>Number(row.n)>1).map(row=>String(row.event_id))};
  }finally{db.close()}
}

export async function replay(file:string,release:Release){
  const input=[...scans,...repeats];
  const statuses=await run(file,release,input);
  const counts=audit(file);
  assert.equal(counts.distinct,scans.length);
  assert.equal(counts.neighbor,0);
  assert.deepEqual(statuses.slice(0,scans.length),scans.map(()=>201));
  assert.deepEqual(statuses.slice(scans.length),repeats.map(()=>release==='v9'?201:200));
  assert.equal(counts.posted,statuses.filter(s=>s===201).length);
  assert.deepEqual(counts.duplicateIds,release==='v9'?repeats.map(s=>s.eventId):[]);
  return {...counts,release,events:scans.length,retries:repeats.length,attempts:input.length,
    suppressed:statuses.filter(s=>s===200).length};
}

export async function verifyRecovery(file:string){
  // Open the regressed database under the repaired handler. Preserve historical
  // duplicates for review. A delayed third delivery must never add another.
  const prior=audit(file);
  assert.deepEqual(prior.duplicateIds,repeats.map(s=>s.eventId));
  const statuses=await run(file,'v10',repeats.map(s=>({...s,attempt:3})),true);
  assert.deepEqual(statuses,repeats.map(()=>200));
  const after=audit(file);
  assert.deepEqual(after,{...prior,neighbor:2});
  return {late:statuses.length,retained:after.duplicateIds.length};
}
