import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
export type FixtureEvent = {id:string;projectId:string;kind:'project.registered'|'project.archived';name:string};
export type Incoming = FixtureEvent & {position:string};
type Receipt = {id:string;position:string;status:'accepted'|'duplicate'};
export function fixtureConfig() {
  const raw=process.env.HARNESS_SYNC_URL, token=process.env.HARNESS_SYNC_TOKEN;
  if(!raw&&!token)return null;
  if(!raw||!token||token.length<24)throw new Error('Set both fixture sync URL and token.');
  const u=new URL(raw);
  if(u.protocol!=='http:'||u.hostname!=='127.0.0.1'||u.pathname!=='/'||u.search||u.hash||u.username||u.password||!u.port)
    throw new Error('Fixture sync accepts only an explicit HTTP port on 127.0.0.1.');
  const binding=createHash('sha256').update(JSON.stringify([u.origin,token])).digest('hex');
  return {origin:u.origin,token,binding};
}
type Config=NonNullable<ReturnType<typeof fixtureConfig>>;
type Store={
  db:DatabaseSync;
  pending:(count:number)=>FixtureEvent[];
  acknowledge:(ids:string[])=>void;
  position:()=>string;
  ingest:(events:Incoming[],position:string)=>void;
};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const position=(v:unknown):v is string=>typeof v==='string'&&/^[1-9]\d{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
function validEnvelope(v:FixtureEvent){
  return v&&uuid(v.projectId)&&uuid(v.id)&&['project.registered','project.archived'].includes(v.kind)&&typeof v.name==='string';
}
function validEvent(v:FixtureEvent){
  return validEnvelope(v)&&v.name===v.name.normalize('NFC')&&v.name===v.name.trim()&&!!v.name&&
    [...v.name].length<=120&&!/[\p{Cc}\p{Cs}\p{Bidi_Control}\\/]/u.test(v.name);
}
export function syncWorker(config:Config,db:Store) {
  let inflight:Promise<{pushed:number;pulled:number}>|undefined;
  const marker=db.db.prepare('SELECT value FROM sync_meta WHERE key=?');
  const mark=db.db.prepare('INSERT OR REPLACE INTO sync_meta(key,value) VALUES(?,?)');
  function settle(id:string,key:string){
    db.db.exec('SAVEPOINT settle_sync');
    try{
      db.acknowledge([id]);
      db.db.prepare('DELETE FROM sync_meta WHERE key=?').run(key);
      db.db.exec('RELEASE settle_sync');
    }catch(e){
      db.db.exec('ROLLBACK TO settle_sync; RELEASE settle_sync');
      throw e;
    }
  }
  async function call(path:string,body?:object){
    const r=await fetch(config.origin+path,{method:body?'POST':'GET',redirect:'error',
      headers:{Authorization:'Bearer '+config.token,...(body?{'Content-Type':'application/json'}:{})},
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(5000)});
    if(!r.ok){
      if(r.status===400||r.status===403||r.status===409)return {rejected:true};
      throw new Error('Sync failed (HTTP '+r.status+'). Pending work was not discarded.');
    }
    return await r.json();
  }
  async function run() {
    let pushed=0,pulled=0;
    async function pull(){
      for(let i=0;i<100;i++){
        const previous=db.position(),r=await call('/v1/sync/pull?after='+encodeURIComponent(previous));
        if(!Array.isArray(r.events)||r.events.length>50||typeof r.hasMore!=='boolean'||typeof r.cursor!=='string')throw new Error('Invalid sync page.');
        let expected=BigInt(previous);
        const safe:Incoming[]=[],invalid:Incoming[]=[];
        for(const e of r.events){
          expected+=1n;
          if(!validEnvelope(e)||e.position!==expected.toString())throw new Error('Unexpected sync event or cursor gap.');
          if(validEvent(e))safe.push(e);
          else{
            // Older fixtures accepted unsafe labels. Quarantine the event
            // reference without installing that text or losing an archive.
            invalid.push(e);
            if(e.kind==='project.archived')safe.push({...e,name:'Archived project'});
          }
        }
        if(r.cursor!==expected.toString()||db.position()!==previous||(r.hasMore&&!r.events.length))throw new Error('Invalid sync cursor.');
        db.db.exec('SAVEPOINT sync_page');
        try{
          for(const e of invalid)mark.run('quarantine.v1/'+e.id,JSON.stringify([e.position,e.projectId,e.kind]));
          db.ingest(safe,r.cursor);
          db.db.exec('RELEASE sync_page');
        }catch(error){
          db.db.exec('ROLLBACK TO sync_page; RELEASE sync_page');
          throw error;
        }
        pulled+=r.events.length;if(!r.hasMore)return;
      }
      throw new Error('Refresh incomplete. Retry the read before pushing.');
    }
    // A bad legacy label or a stale transition must not starve other projects or incoming archives.
    await pull();
    const blocked=new Set<string>();
    let sent=0;
    for(const event of db.pending(-1)){
      if(blocked.has(event.projectId))continue;
      if(!validEvent(event)){blocked.add(event.projectId);continue;}
      const key='attempt.v1/'+event.id;
      const stamp=createHash('sha256').update(JSON.stringify([event.id,event.projectId,event.kind,event.name])).digest('hex');
      const prior=marker.get(key);
      if(prior){
        if(prior.value!==stamp){blocked.add(event.projectId);continue;}
        const {receipt}=await call('/v1/sync/receipt?id='+event.id);
        if(!receipt||!position(receipt.position)||receipt.id!==event.id||receipt.projectId!==event.projectId||
          receipt.kind!==event.kind||receipt.name!==event.name){
          blocked.add(event.projectId);continue;
        }
        settle(event.id,key);
        continue;
      }
      const share=db.db.prepare('SELECT label FROM explicit_shares WHERE project_id=?').get(event.projectId);
      const remote=db.db.prepare('SELECT archived FROM sync_projects WHERE id=?').get(event.projectId);
      if(share?.label!==event.name||remote?.archived||remote&&event.kind==='project.registered'){
        blocked.add(event.projectId);continue;
      }
      if(sent>=160)break;
      // Commit the attempt before bytes can leave the device. Once present,
      // even after a restart the only automatic action is a receipt lookup.
      mark.run(key,stamp);
      sent++;
      const r=await call('/v1/sync/push',{events:[event]});
      if(r.rejected){mark.run(key,'rejected');blocked.add(event.projectId);continue;}
      const receipts=r.receipts as Receipt[]|undefined;
      if(!Array.isArray(receipts)||receipts.length!==1||event.id!==receipts[0]?.id||
        !position(receipts[0]?.position)||!['accepted','duplicate'].includes(receipts[0]?.status))throw new Error('Invalid sync receipt.');
      settle(event.id,key);pushed++;
    }
    if(pushed)await pull();
    if(blocked.size)throw new Error('Some project updates were rejected or remain unresolved. Pending work was preserved.');
    return {pushed,pulled};
  }
  return ()=>inflight??=(run().finally(()=>{inflight=undefined;}));
}
