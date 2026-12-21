import {migratePostgres} from './migrations.ts';
import {createServer} from 'node:http';
import {mkdirSync,lstatSync,realpathSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FixtureLedger} from './ledger.ts';
import {witnessedService} from './failover.ts';
import {journalPath,serviceIdentity,serviceSession} from './failover-session.ts';
import {Denied,fixtureIdentity,object,validLabel,type Identity} from './team-access.ts';
import {postgresStore,TeamConnectionUnavailable} from './team-state.ts';
import {fixtureReadiness,initializeFixtureOrganizations} from './readiness.ts';
import {sweepFixture,teamFixture} from './teams.ts';
import {InvestigationFixture} from './team-investigation.ts';
import {timingSafeEqual,createHash} from 'node:crypto';
import pg from 'pg';
import {fixtureTask,TaskFault,sweepJobs} from './tasks.ts';

const must=(k:string)=>{const value=process.env[k];if(!value)throw new Error(k+' is required');return value;};
function identityEntries(){
  const raw=must('HARNESS_FIXTURE_IDENTITIES');
  try{
    // Reject duplicate keys before an active entry can mask a withdrawal.
    const data:unknown=parseEnvelope(Buffer.from(raw));
    if(object(data))return Object.entries(data);
  }catch{/* Never include credential text in a configuration error. */}
  throw Error('Invalid fixture identity config.');
}
const entries=identityEntries();
const evidenceSpec=process.env.HARNESS_FIXTURE_INVESTIGATION_EVIDENCE;
let investigationEvidence:InvestigationFixture|undefined;
if(evidenceSpec!==undefined){
  try{
    if(Buffer.byteLength(evidenceSpec)>262144)throw Error();
    const supplied:unknown=JSON.parse(evidenceSpec);
    if(!Array.isArray(supplied)||supplied.length)investigationEvidence=new InvestigationFixture(supplied);
  }catch{throw Error('Invalid synthetic investigation fixture.');}
}
const hash=(x:string)=>createHash('sha256').update(x).digest();
const identities:{hash:Buffer;owner:string;device:string}[]=[];
const enrolled:{hash:Buffer;actor:Identity}[]=[];
const actors:Identity[]=[];
const startupTime=Date.now();
if(!entries.length)throw new Error('Missing fixture identities');
for(const [token,owner] of entries){
  if(token.length<24||!token.isWellFormed())throw new Error('Invalid fixture identity config.');
  if(typeof owner==='string'){
    if(!/^[a-z0-9-]{1,64}$/.test(owner))throw new Error('Invalid fixture owner.');
    identities.push({hash:hash(token),owner,device:hash(token).toString('hex')});
  }else{
    const actor=fixtureIdentity(owner,startupTime);
    if(actors.some(a=>a.orgId===actor.orgId&&a.deviceId===actor.deviceId))throw new Error('Duplicate device enrollment.');
    actors.push(actor);
    if(actor.active)enrolled.push({hash:hash(token),actor});
  }
}
process.umask(0o077);
const witnessed=process.env.RIG_WITNESSED_SERVICE===undefined?undefined:serviceSession('service');
if(witnessed&&!enrolled.length)throw Error('Invalid controlled witness profile.');
const folder=process.env.HARNESS_FIXTURE_STATE||mkdtempSync(join(realpathSync(tmpdir()),'rig-team-'));
mkdirSync(folder,{recursive:true,mode:0o700});
if(realpathSync(folder)!==folder||lstatSync(folder).uid!==process.getuid?.())throw new Error('Unsafe fixture state folder.');
const ledger=new FixtureLedger(join(folder,'independent.sqlite'),Date.now,{requireExisting:true});
const retained=witnessed&&serviceIdentity(journalPath);
function stillServing(){
  if(!witnessed)return;
  witnessed.current();
  if(serviceIdentity(journalPath)!==retained)throw Error('Lost service journal.');
}
const pool=new pg.Pool({host:must('PGHOST'),database:must('PGDATABASE'),user:must('PGUSER'),password:must('PGPASSWORD'),
  ...(witnessed?{port:5432}:{}),
  max:8,statement_timeout:5000,connectionTimeoutMillis:5000});
// pg removes failed idle clients. Keep the listener up to report readiness
// during an outage, without logging connection details or retrying writes.
let lastConnectionWarning=-Infinity;
function connectionLost(){
  const now=performance.now();
  if(now-lastConnectionWarning<30000)return;
  lastConnectionWarning=now;
  console.error('Fixture database connection lost.');
}
// An in-use client can lose its connection before it is returned to the
// idle pool. Its current query rejects. Do not replay the caller's request.
pool.on('connect',client=>client.on('error',connectionLost));
pool.on('error',connectionLost);
await migratePostgres(pool);
const orgs=enrolled.map(e=>e.actor.orgId);
// A disabled account can fence an existing enrollment. It cannot create
// a new organization or authenticate to the service.
if(!witnessed||pool.options.database==='harness')
  await initializeFixtureOrganizations(pool,ledger,orgs);
const store=witnessed?(await witnessedService({run:witnessed.run,root:folder,pool,ledger,actors,current:stillServing})).store:
  postgresStore(pool,{requireExisting:true});
const teams=teamFixture({store,ledger,actors,investigationEvidence});
const ready=fixtureReadiness(pool,orgs,(org,state)=>{stillServing();teams.inspectAuthority(org,state)});
let sweeping:Promise<void>|undefined;
const timer=setInterval(()=>{
  if(sweeping)return;
  sweeping=sweepFixture(orgs,()=>sweepJobs(pool),teams.expire)
    .then(failures=>{if(failures)console.error('Fixture sweep incomplete. Failed steps',failures)})
    .catch(()=>console.error('Fixture sweep unavailable.'))
    .finally(()=>{sweeping=undefined});
},5000);
timer.unref();
class Fail extends Error { constructor(readonlyStatus:number,message:string){super(message);this.status=readonlyStatus;} status:number; }
const id=(x:unknown): x is string=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x);
type Event={id:string;projectId:string;kind:'project.registered'|'project.archived';name:string};
function event(input:unknown):Event {
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Fail(400,'invalid_event');
  const x=input as Record<string,unknown>;
  if(Object.keys(x).length!==4||!id(x.id)||!id(x.projectId)||(x.kind!=='project.registered'&&x.kind!=='project.archived')||
    !validLabel(x.name))throw new Fail(400,'invalid_event');
  return {id:x.id,projectId:x.projectId,kind:x.kind,name:x.name};
}
async function push(owner:string,device:string,batch:Event[]){
  const c=await pool.connect();
  try{
    await c.query('BEGIN');
    await c.query('INSERT INTO owner_feed(owner_id) VALUES($1) ON CONFLICT DO NOTHING',[owner]);
    const head=await c.query('SELECT position FROM owner_feed WHERE owner_id=$1 FOR UPDATE',[owner]);
    let cursor=BigInt(head.rows[0].position);
    const receipts=[];
    for(const x of batch){
      const old=await c.query('SELECT project_id,kind,name,position,actor_device FROM project_feed WHERE owner_id=$1 AND event_id=$2',[owner,x.id]);
      const r=old.rows[0];
      if(r){ if(r.actor_device!==device||r.project_id!==x.projectId||r.kind!==x.kind||r.name!==x.name)throw new Fail(409,'event_id_conflict');
        receipts.push({id:x.id,position:r.position,status:'duplicate'});continue;}
      const states=await c.query('SELECT kind,actor_device,name FROM project_feed WHERE owner_id=$1 AND project_id=$2',[owner,x.projectId]);
      if((x.kind==='project.registered'&&states.rowCount!==0)||
        (x.kind==='project.archived'&&(states.rowCount!==1||states.rows[0].kind!=='project.registered')))throw new Fail(409,'invalid_project_transition');
      if(x.kind==='project.archived'&&states.rows[0].actor_device!==device)throw new Fail(403,'archive_forbidden');
      if(x.kind==='project.archived'&&states.rows[0].name!==x.name)throw new Fail(409,'archive_label_mismatch');
      cursor+=1n;
      await c.query('INSERT INTO project_feed(owner_id,position,event_id,project_id,kind,name,actor_device) VALUES($1,$2,$3,$4,$5,$6,$7)',[owner,cursor.toString(),x.id,x.projectId,x.kind,x.name,device]);
      if(x.kind==='project.archived'){
        await c.query("UPDATE fixture_job SET phase=CASE WHEN phase='running' THEN 'needs_reconciliation' ELSE 'cancelled' END, lease_until=NULL WHERE owner_id=$1 AND project_id=$2 AND phase IN ('running','queued')",[owner,x.projectId]);
      }
      receipts.push({id:x.id,position:cursor.toString(),status:'accepted'});
    }
    await c.query('UPDATE owner_feed SET position=$2 WHERE owner_id=$1',[owner,cursor.toString()]);
    await c.query('COMMIT');
    return receipts;
  }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
// JSON.parse validates syntax. Inspect the original keys too, before duplicate
// names (including escape-equivalent names) disappear from the parsed object.
function parseEnvelope(bytes:Buffer){
  const raw=new TextDecoder('utf8',{fatal:true}).decode(bytes),value=JSON.parse(raw);
  const keys:Set<string>[]=[];
  for(const [token] of raw.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}\[\]]/gu)){
    if(token==='{'||token==='['){
      if(keys.length>=32)throw new Error('depth');
      keys.push(new Set());
    }else if(token==='}'||token===']')keys.pop();
    else if(token.endsWith(':')){
      const key=JSON.parse(token.slice(0,-1)),current=keys.at(-1)!;
      if(current.has(key))throw new Error('duplicate');
      current.add(key);
    }
  }
  return value;
}
const server=createServer(async(req,res)=>{
  const reply=(status:number,value:unknown)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
  try {
    const path=new URL(req.url??'/','http://internal');
    if(req.method==='GET'&&path.pathname==='/ready'){
      const ok=await ready();
      return reply(ok?200:503,{ok,mode:'fixture'});
    }
    const auth=req.headers.authorization??'';
    const provided=hash(auth.startsWith('Bearer ')?auth.slice(7):'');
    if(path.pathname.startsWith('/v2/')&&req.method==='POST'){
      const enrollment=enrolled.find(x=>timingSafeEqual(x.hash,provided));
      if(!enrollment)throw new Fail(401,'UNAUTHENTICATED');
      if(req.headers['content-type']!=='application/json')throw new Fail(415,'UNSUPPORTED_CONTENT_TYPE');
      const chunks:Buffer[]=[];let length=0;
      for await(const chunk of req){
        length+=chunk.length;if(length>262144)throw new Fail(413,'TOO_LARGE');chunks.push(Buffer.from(chunk));
      }
      let body;
      try{body=parseEnvelope(Buffer.concat(chunks));}
      catch{throw new Fail(400,'INVALID_JSON');}
      try{
        const result=await teams.execute(enrollment.actor,path.pathname.slice(4),body,req.headers['x-rig-offline-view']==='1');
        return reply(200,{version:2,requestId:body.requestId,ok:true,result});
      }catch(err){
        if(path.pathname==='/v2/sync/open'&&err instanceof TeamConnectionUnavailable&&id(body?.requestId))
          return reply(503,{version:2,requestId:body.requestId,ok:false,error:{code:'SERVICE_UNAVAILABLE',retryable:false}});
        if(!(err instanceof Denied))throw err;
        return reply(err.status,{version:2,requestId:id(body?.requestId)?body.requestId:undefined,ok:false,
          error:{code:err.message,retryable:false}});
      }
    }
    const identity=identities.find(x=>timingSafeEqual(x.hash,provided));
    if(!identity)throw new Fail(401,'unauthorized');
    if(req.method==='POST'&&(path.pathname==='/v1/sync/push'||path.pathname.startsWith('/v1/tasks/'))){
      if(req.headers['content-type']!=='application/json')throw new Fail(415,'unsupported_content_type');
      const chunks:Buffer[]=[];let used=0;
      for await(const chunk of req){const bytes=Buffer.from(chunk);used+=bytes.length;if(used>32768)throw new Fail(413,'body_too_large');chunks.push(bytes);}
      let body;try{body=parseEnvelope(Buffer.concat(chunks));}catch{throw new Fail(400,'invalid_json');}
      if(path.pathname.startsWith('/v1/tasks/'))return reply(200,await fixtureTask(pool,identity.owner,identity.device,path.pathname.slice('/v1/tasks/'.length),body));
      if(!Array.isArray(body?.events)||body.events.length===0||body.events.length>50)throw new Fail(400,'invalid_batch');
      return reply(200,{receipts:await push(identity.owner,identity.device,body.events.map(event))});
    }
    if(req.method==='GET'&&path.pathname==='/v1/sync/receipt'){
      const eventId=path.searchParams.get('id');
      if(!id(eventId))throw new Fail(400,'invalid_event');
      // The shared feed alone cannot establish which device performed the
      // write. Missing evidence is never permission to post the event again.
      const row=await pool.query('SELECT position,event_id AS id,project_id AS "projectId",kind,name FROM project_feed WHERE owner_id=$1 AND actor_device=$2 AND event_id=$3',
        [identity.owner,identity.device,eventId]);
      return reply(200,{receipt:row.rows[0]??null});
    }
    if(req.method==='GET'&&path.pathname==='/v1/sync/pull'){
      const after=path.searchParams.get('after')??'0';
      if(!/^\d{1,19}$/.test(after)||BigInt(after)>9223372036854775807n)throw new Fail(400,'invalid_cursor');
      const r=await pool.query('SELECT position,event_id AS id,project_id AS "projectId",kind,name FROM project_feed WHERE owner_id=$1 AND position>$2 ORDER BY position LIMIT 51',[identity.owner,after]);
      // Never forward a path-like or otherwise unsafe alias from a legacy
      // feed. Keep its identity and position for client quarantine.
      const events=r.rows.slice(0,50).map(row=>validLabel(row.name)?row:{...row,name:''});
      return reply(200,{events,cursor:events.at(-1)?.position??after,hasMore:r.rows.length>50});
    }
    throw new Fail(404,'not_found');
  }catch(e){if(!res.destroyed){const known=e instanceof Fail||e instanceof TaskFault;reply(known?e.status:500,{error:known?e.message:'server_error'});}}
});
server.requestTimeout=10000;
server.listen(8080,process.env.PGHOST==='db'?'0.0.0.0':'127.0.0.1');
process.once('SIGTERM',()=>{
  clearInterval(timer);
  server.close(()=>{
    void Promise.resolve(sweeping).then(()=>teams.closeInvestigations()).finally(async()=>{
      ledger.close();
      try{await pool.end()}finally{witnessed?.close()}
    });
  });
});
