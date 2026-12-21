import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {closeSync,constants,fstatSync,lstatSync,openSync,realpathSync} from 'node:fs';
import {dirname,isAbsolute} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {matchesOfflineView,type teamClient} from './client.ts';
import {teamOrigin} from './endpoint.ts';
import {checkJournalSchema,journalSchema,type RegistrationWitness} from './registration-witness.ts';
import {audienceIndex} from '../onboarding/sections.ts';

type TeamClient=ReturnType<typeof teamClient>;
type Client=Pick<TeamClient,'open'|'call'>&Partial<Pick<TeamClient,'recovery'|'clear'>>;
type Session=Awaited<ReturnType<Client['open']>>;
type Settings={
  path:string;client:Client;origin:string;central?:boolean;localProfileId:string;installationId:string;
  project:(projectId:string)=>{revision:string;archived:boolean}|undefined;
  activeContext?:(contextId:string)=>boolean;
  clock?:()=>number;
  registrationWitness?:RegistrationWitness;
};
type Share={projectId:string;expectedRevision:string;shareLabel:string;offline?:boolean;contextId:string};
type ResolutionKey={projectId:string;actionId:string;revision:string};
type ResolutionProof={outcome:'applied'|'not_applied';evidenceId:string;revision:string};
export type ResolutionDetail=ResolutionKey & {taskId:string;proof?:ResolutionProof};
type Journal={eventId:string;projectId:string;requestId:string;sourceRevision:string;
  epoch:string;phase:'pending'|'unresolved'|'accepted'|'installed'|'fenced';revision:string|null};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const counter=(v:unknown):v is string=>typeof v==='string'&&/^[1-9]\d{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
const label=(v:unknown):v is string=>typeof v==='string'&&v===v.trim()&&!!v&&v===v.normalize('NFC')&&
  [...v].length<=120&&!/[\p{Cc}\p{Cs}\p{Bidi_Control}\\/]/u.test(v);
function must(ok:unknown,reason='INVALID_SYNC_DATA'):asserts ok{
  if(!ok)throw new Error(reason);
}
const hash=(...values:string[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
type Scope=Pick<Session,'incarnation'|'policyVersion'|'visibilityVersion'>;
const sameScope=(a:Scope,b:Scope)=>a.incarnation===b.incarnation&&a.policyVersion===b.policyVersion&&a.visibilityVersion===b.visibilityVersion;
const scope=(a:Session)=>[a.incarnation,a.policyVersion,a.visibilityVersion].join(':');
// Do not let a legacy open downgrade a snapshot verified by a newer
// service. Ordinary command and managed board scopes remain unchanged.
const projectionScope=(a:Session)=>scope(a)+(a.offlineView===undefined?'':':offline-v1');
function resolutionProof(value:unknown):ResolutionProof{
  must(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===3);
  const {outcome,evidenceId,revision}=value as Record<string,unknown>;
  must((outcome==='applied'||outcome==='not_applied')&&uuid(evidenceId)&&(revision==='0'||counter(revision)));
  return {outcome,evidenceId,revision};
}
function resolutionStatus(r:Record<string,unknown>,view:Scope,key:ResolutionKey,state:'needs_reconciliation'|ResolutionProof['outcome']){
  must(sameScope(view,r as Session)&&r.actionId===key.actionId&&uuid(r.taskId)&&r.state===state&&
    counter(r.revision)&&r.revision===key.revision&&Object.keys(r).every(k=>
      ['actionId','taskId','state','revision','proof','incarnation','visibilityVersion','policyVersion'].includes(k)));
  return {taskId:r.taskId,...(r.proof===undefined?{}:{proof:resolutionProof(r.proof)})};
}
function privateStore(path:string,witness?:RegistrationWitness){
  if(path!==':memory:'){
    const home=dirname(path),d=lstatSync(home);
    must(isAbsolute(path)&&realpathSync(home)===home&&d.isDirectory()&&d.uid===process.getuid?.()&&!(d.mode&0o077),'UNSAFE_DEVICE_PATH');
    const fd=openSync(path,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o600);
    try{
      const file=fstatSync(fd);
      must(file.isFile()&&file.nlink===1&&file.uid===process.getuid?.()&&!(file.mode&0o077),'UNSAFE_DEVICE_PATH');
    }finally{closeSync(fd);}
  }
  const db=new DatabaseSync(path);
  try{
    if(witness?.pinned())checkJournalSchema(db);
    db.exec('PRAGMA foreign_keys=ON;PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA busy_timeout=250;');
    db.exec(journalSchema);
    return db;
  }catch(error){db.close();throw error}
}

/** Dedicated private metadata store. The parent daemon must use isBound() as a
 * fence on local archive, deletion and relink. No token, path, draft or preview is stored. */
export function openTeamDevice(settings:Settings){
  const {path,client,localProfileId,installationId,project}=settings;
  const origin=teamOrigin(settings.origin,settings.central);
  must(localProfileId&&installationId);
  const witness=settings.registrationWitness,now=settings.clock??Date.now,db=privateStore(path,witness);
  const localRef=hash(origin,localProfileId,installationId);
  const meta=()=>db.prepare('SELECT * FROM device WHERE id=1').get()!;
  db.prepare('INSERT OR IGNORE INTO device(id,localRef) VALUES(1,?)').run(localRef);
  if(meta().localRef!==localRef){db.close();throw new Error('PROFILE_MISMATCH');}
  db.prepare('INSERT OR IGNORE INTO journal_identity VALUES(1,?)').run(randomUUID());
  const journalId=String(db.prepare('SELECT ref FROM journal_identity WHERE id=1').get()!.ref);
  const installed=(projectId:string)=>!!db.prepare('SELECT 1 FROM companion WHERE projectId=?').get(projectId);
  function tx<T>(fn:()=>T):T{
    db.exec('BEGIN IMMEDIATE');
    try{const result=fn();db.exec('COMMIT');return result;}
    catch(error){db.exec('ROLLBACK');throw error;}
  }
  let closed=false,wrongProfile=false,tail=Promise.resolve(),refreshing:Promise<ReturnType<typeof historical>>|undefined;
  // If a write or its independent seal fails, keep all projects fenced
  // until the complete journal is reconciled again. Never retry a push.
  let ready=!witness;
  // Only this connection may write the device store. A different writer
  // invalidates the startup check, including during a remote round trip.
  const version=witness?db.prepare('PRAGMA data_version'):undefined;
  const generationAtOpen=version?.get()?.data_version;
  function current(){
    if(witness&&(!generationAtOpen||version?.get()?.data_version!==generationAtOpen))ready=false;
    return ready;
  }
  function verifyRegistrations(){
    must(!closed,'DEVICE_CLOSED');
    ready=false;
    witness?.verify(db,journalId);
    ready=true;
    must(current(),'CONTINUITY');
  }
  function record(id:string,confirmFence=false){
    must(current(),'CONTINUITY');
    ready=false;
    witness?.record(db,journalId,id,confirmFence);
    ready=true;
    must(current(),'CONTINUITY');
  }
  function serial<T>(fn:()=>Promise<T>){
    const result=tail.then(()=>{must(!closed,'DEVICE_CLOSED');must(current(),'CONTINUITY');return fn();}).catch(error=>{
      // Journal and scope checks can fail after an otherwise valid open.
      // Never carry observations across a change of device authority.
      if(error instanceof Error&&['CONTINUITY','PROFILE_MISMATCH','INVALID_BINDING','RESYNC_REQUIRED'].includes(error.message))
        client.clear?.(error);
      throw error;
    });
    tail=result.then(()=>{},()=>{});
    return result;
  }
  async function open(signal?:AbortSignal){
    let a:Session;
    try{a=await client.open(signal);}
    catch(error){
      if(error instanceof Error&&error.message==='PROFILE_MISMATCH'){
        wrongProfile=true;
        previews.clear();
      }
      throw error;
    }
    signal?.throwIfAborted();
    must(!closed,'DEVICE_CLOSED');
    must(current(),'CONTINUITY');
    must([a.orgId,a.principalId,a.deviceId,a.incarnation].every(uuid)&&counter(a.visibilityVersion)&&counter(a.policyVersion)&&
      (a.publicationReview===undefined||a.publicationReview===1)&&
      (a.offlineView===undefined||typeof a.offlineView==='string'&&/^[a-f0-9]{64}$/.test(a.offlineView)),'INVALID_BINDING');
    const destination=hash(origin,a.orgId,a.principalId,a.deviceId);
    db.prepare('UPDATE device SET destinationRef=? WHERE id=1 AND destinationRef IS NULL').run(destination);
    wrongProfile=meta().destinationRef!==destination;
    if(wrongProfile)previews.clear();
    must(!wrongProfile,'PROFILE_MISMATCH');
    return a;
  }
  const previews=new Map<string,{input:Share;session:Session;until:number}>();
  const isBound=(id:string)=>!ready||!!db.prepare("SELECT 1 FROM journal WHERE projectId=? AND phase<>'fenced'").get(id)||!current();
  function verify(input:Share){
    must(uuid(input.projectId)&&counter(input.expectedRevision)&&label(input.shareLabel)&&
      (input.offline===undefined||typeof input.offline==='boolean')&&input.contextId);
    must(!settings.activeContext||settings.activeContext(input.contextId),'INVALID_CONTEXT');
    const p=project(input.projectId);
    must(p&&!p.archived&&p.revision===input.expectedRevision,'STALE_REVISION');
    must(!isBound(input.projectId),'SHARE_BLOCKED');
  }
  function preview(value:Share){
    const input={...value};
    return serial(async()=>{
      verify(input);const session=await open();verify(input);
      for(const [id,p] of previews)if(p.until<=now())previews.delete(id);
      must(previews.size<16,'PREVIEW_LIMIT');
      const previewId=randomUUID(),until=now()+60000;
      previews.set(previewId,{input,session,until});
      return {previewId,expiresAt:until,projectId:input.projectId,shareLabel:input.shareLabel,offline:input.offline===true,
        orgId:session.orgId,principalId:session.principalId,audience:'authorized project members',
        fields:['projectId','shareLabel','offline']};
    });
  }
  const row=(id:string)=>db.prepare('SELECT * FROM journal WHERE eventId=?').get(id) as Journal|undefined;
  const pending=()=>{
    must(!wrongProfile,'PROFILE_MISMATCH');
    return db.prepare("SELECT eventId,requestId,projectId,phase FROM journal WHERE phase NOT IN ('installed','fenced') ORDER BY updated").all();
  };
  function unresolved(id:string,error:unknown):never{
    if(!closed&&!current())throw error;
    if(!closed&&db.prepare("UPDATE journal SET phase='unresolved',updated=? WHERE eventId=? AND phase='pending'").run(now(),id).changes)
      record(id);
    throw new Error('OUTCOME_UNKNOWN');
  }
  function settle(id:string,result:unknown){
    must(!closed,'DEVICE_CLOSED');
    const outcome=result as {eventId:string;status:string;revision?:string},j=row(id);
    must(j&&outcome?.eventId===id,'OUTCOME_UNKNOWN');
    if(outcome.status==='fenced'&&['pending','unresolved'].includes(j.phase)){
      record(id,true);
      db.prepare("UPDATE journal SET phase='fenced',updated=? WHERE eventId=? AND phase IN ('pending','unresolved')").run(now(),id);
      record(id);
      return {eventId:id,status:'fenced'};
    }
    must(outcome.status==='accepted'&&outcome.revision==='1'&&(!j.revision||j.revision===outcome.revision),'OUTCOME_UNKNOWN');
    const revision=outcome.revision;
    db.prepare("UPDATE journal SET phase='accepted',revision=?,updated=? WHERE eventId=? AND phase IN ('pending','unresolved')").run(revision,now(),id);
    record(id);
    tx(()=>{
      const p=project(j.projectId);
      must(p&&!p.archived&&p.revision===j.sourceRevision&&row(id)?.phase==='accepted','COMPANION_CONFLICT');
      db.prepare('INSERT INTO companion VALUES(?,?,?,?)').run(j.projectId,id,j.sourceRevision,revision);
      db.prepare("UPDATE journal SET phase='installed',updated=? WHERE eventId=?").run(now(),id);
    });
    record(id);
    return {eventId:id,status:'installed',revision};
  }
  function confirm(previewId:string,contextId:string,expectedProject?:string){
    return serial(async()=>{
      const p=previews.get(previewId);previews.delete(previewId);
      must(p&&(!expectedProject||expectedProject===p.input.projectId)&&p.input.contextId===contextId&&p.until>now(),'STALE_PREVIEW');
      const session=await open();
      const {projectId,expectedRevision,shareLabel,offline}=p.input;
      const eventId=randomUUID(),requestId=randomUUID();
      tx(()=>{
        verify(p.input);must(sameScope(p.session,session)&&p.until>now(),'STALE_PREVIEW');
        db.prepare("INSERT INTO journal VALUES(?,?,?,?,?,'pending',NULL,?)")
          .run(eventId,requestId,projectId,expectedRevision,session.incarnation,now());
      });
      record(eventId);
      const event={eventVersion:1,eventId,projectId,expectedRevision:'0',type:'project.registered',
        sourceTime:new Date(now()).toISOString(),payload:{shareLabel,offline:offline===true}};
      try{
        const result=await client.call('sync/push',{events:[event]},requestId);
        must(Array.isArray(result.receipts)&&result.receipts.length===1&&sameScope(result as Session,session),'OUTCOME_UNKNOWN');
        must(sameScope(await open(),session)&&(!settings.activeContext||settings.activeContext(contextId)),'OUTCOME_UNKNOWN');
        return settle(eventId,result.receipts[0]);
      }catch(error){return unresolved(eventId,error);}
    });
  }
  function recover(eventId:string,cancel=false){
    return serial(async()=>{
      const a=await open();
      const j=row(eventId);must(j,'NOT_AVAILABLE');
      must(j.epoch===a.incarnation,'OUTCOME_UNKNOWN');
      if(j.phase==='installed'||j.phase==='fenced')return {eventId,status:j.phase,...j.revision?{revision:j.revision}:{}};
      try{
        const outcome=await client.call(cancel?'sync/fenceRegistration':'sync/receipt',{eventId,projectId:j.projectId});
        must(sameScope(outcome as Session,a)&&sameScope(await open(),a),'OUTCOME_UNKNOWN');
        return settle(eventId,outcome);
      }catch(error){return unresolved(eventId,error);}
    });
  }
  const historical=()=>{
    must(!wrongProfile,'PROFILE_MISMATCH');
    return db.prepare(`SELECT projectId,revision,shareLabel FROM projection WHERE generation=(
    SELECT generation FROM device WHERE id=1) ORDER BY projectId`).all() as {projectId:string;revision:string;shareLabel:string}[];
  };
  async function stage(session:Session,useSnapshot:boolean){
    const stamp=meta(),generation=randomUUID(),seen=new Set<string>();
    let cursor=useSnapshot?undefined:String(stamp.cursor);
    if(!useSnapshot)db.prepare('INSERT INTO projection SELECT ?,projectId,revision,shareLabel FROM projection WHERE generation=?').run(generation,stamp.generation);
    try{
      if(cursor)seen.add(cursor);
      for(const mode of useSnapshot?['snapshot','pull']:['pull']){
        for(;;){
          const page=await client.call('sync/'+mode,cursor?{cursor}:{});
          must(!closed,'DEVICE_CLOSED');
          must(sameScope(page as Session,session),'RESYNC_REQUIRED');
          const rows=mode==='snapshot'?page.projects:page.events;
          must(Array.isArray(rows)&&rows.length<=50&&typeof page.hasMore==='boolean'&&typeof page.cursor==='string'&&
            page.cursor.length>0&&page.cursor.length<=256&&!seen.has(page.cursor)&&seen.size<1000);
          cursor=page.cursor;seen.add(cursor);
          tx(()=>{
            const query=db.prepare('SELECT revision FROM projection WHERE generation=? AND projectId=?');
            const put=db.prepare('INSERT OR REPLACE INTO projection VALUES(?,?,?,?)');
            for(const data of rows){
              must(data&&uuid(data.projectId)&&counter(data.revision)&&data.offline===true);
              const previous=query.get(generation,data.projectId);
              if(mode==='snapshot')must(!previous,'DUPLICATE_PROJECT');
              else{
                must(data.eventVersion===1&&uuid(data.eventId)&&
                  (previous?.revision??'0')===data.expectedRevision&&counter(data.revision)&&
                  String(BigInt(data.expectedRevision)+1n)===data.revision,'RESYNC_REQUIRED');
                if(data.state==='archived'&&data.type==='project.archived'){
                  db.prepare('DELETE FROM projection WHERE generation=? AND projectId=?').run(generation,data.projectId);
                  continue;
                }
                must(data.type===(previous?'project.labelUpdated':'project.registered'));
              }
              must(data.state==='active'&&label(data.shareLabel));put.run(generation,data.projectId,data.revision,data.shareLabel);
            }
          });
          if(!page.hasMore)break;
        }
      }
      const renewed=await open();
      must(projectionScope(renewed)===projectionScope(session)&&cursor,'RESYNC_REQUIRED');
      if(renewed.offlineView===undefined){
        // Legacy open does not attest the visible set. The last pull cursor
        // binds the entire snapshot to the issuer's full actor stamp. Audit
        // that stamp after open and require an unchanged event boundary.
        const proof=await client.call('sync/pull',{cursor});
        must(!closed&&current(),'CONTINUITY');
        must(sameScope(renewed,proof as Session)&&proof.hasMore===false&&
          Array.isArray(proof.events)&&proof.events.length===0&&typeof proof.cursor==='string'&&
          proof.cursor.length>0&&proof.cursor.length<=256&&!seen.has(proof.cursor),'RESYNC_REQUIRED');
        cursor=proof.cursor;
      }
      tx(()=>{
        const original=meta();
        must(original.generation===stamp.generation&&original.cursor===stamp.cursor,'CONCURRENT_REFRESH');
        must(cursor);
        db.prepare('UPDATE device SET generation=?,cursor=?,scope=? WHERE id=1').run(generation,cursor,projectionScope(renewed));
        if(renewed.offlineView!==undefined)must(matchesOfflineView(renewed,historical()),'RESYNC_REQUIRED');
        db.prepare('DELETE FROM projection WHERE generation<>?').run(generation);
      });
      return historical();
    }catch(error){
      if(!closed)db.prepare('DELETE FROM projection WHERE generation=?').run(generation);
      throw error;
    }
  }
  async function refreshAll(){
    const session=await open();
    const delta=meta().scope===projectionScope(session)&&!!meta().cursor;
    try{return await stage(session,!delta);}
    catch(error){
      if(!delta||!(error instanceof Error)||error.message!=='RESYNC_REQUIRED')throw error;
      return stage(await open(),true);
    }
  }
  const refresh=()=>refreshing??=serial(refreshAll).finally(()=>{refreshing=undefined;});
  // Check only project references, never send a stored label or use this
  // lookup as permission to populate, extend or replay the projection.
  async function lifecyclePage(session:Session,page:string[],signal?:AbortSignal){
    must(page.length<=40&&page.every(uuid));
    signal?.throwIfAborted();
    const result=await client.call('sync/lifecycle',{projectIds:page});
    signal?.throwIfAborted();
    must(!closed&&current(),'CONTINUITY');
    must(sameScope(session,result as Session)&&Array.isArray(result.projects)&&result.projects.length===page.length);
    const rows=result.projects;
    return page.map((projectId,index):{projectId:string;state:string;revision?:string}=>{
      const row=rows[index];
      must(row?.projectId===projectId&&Object.keys(row).every(k=>['projectId','state','revision'].includes(k)));
      if(row.state==='NOT_AVAILABLE')return {projectId,state:row.state};
      must(['active','archived'].includes(row.state)&&counter(row.revision));
      return {projectId,state:row.state,revision:row.revision};
    });
  }
  async function readLifecycle(session:Session,ids:string[],signal?:AbortSignal){
    must(ids.every(uuid));
    const statuses:{projectId:string;state:string;revision?:string}[]=[];
    for(let i=0;i<ids.length;i+=40)statuses.push(...await lifecyclePage(session,ids.slice(i,i+40),signal));
    const after=await open(signal);
    must(sameScope(after,session)&&after.offlineView===session.offlineView,'RESYNC_REQUIRED');
    return statuses;
  }
  function lifecycle(links:string[]=[],single=false){
    return serial(async()=>{
      const session=await open();
      const local=single?[]:db.prepare("SELECT projectId FROM journal WHERE phase='installed' ORDER BY projectId").all().map(row=>String(row.projectId));
      const ids=[...new Set([...local,...links])];
      const statuses=await readLifecycle(session,ids);
      // A lifecycle lookup cannot be used to populate a projection. On loss
      // of visibility remove historical labels and require a fresh snapshot.
      if(statuses.some(r=>r.state!=='active'))tx(()=>{
        const drop=db.prepare('DELETE FROM projection WHERE projectId=?');
        for(const r of statuses)if(r.state!=='active')drop.run(r.projectId);
        db.exec('UPDATE device SET cursor=NULL WHERE id=1');
      });
      return statuses;
    });
  }
  const resolutionScope=randomUUID();
  let snapshotId='',generation=0n;
  async function readResolutions(cursor?:string,check?:boolean,member?:ResolutionKey){
    must((cursor===undefined||uuid(cursor))&&(check===undefined||check===true&&cursor===undefined));
    const session=await open();
    const r=await client.call('sync/resolutions',cursor?{cursor}:check?{check:true,...member}:{});
    must(!closed&&sameScope(session,r as Session)&&Array.isArray(r.cases)&&r.cases.length<=5&&
      (!check||r.cases.length===0)&&typeof r.snapshotId==='string'&&/^[a-f0-9]{64}$/.test(r.snapshotId)&&
      (r.nextCursor===undefined||uuid(r.nextCursor)&&r.nextCursor!==cursor&&r.cases.length===5)&&
      typeof r.validForMs==='number'&&Number.isSafeInteger(r.validForMs)&&r.validForMs>0&&r.validForMs<=12000);
    const seen=new Set<string>();
    const cases=r.cases.map(row=>{
      must(uuid(row?.projectId)&&uuid(row.actionId)&&counter(row.revision)&&!seen.has(row.actionId)&&
        ['active','archived','retained'].includes(row.lifecycle)&&Object.keys(row).length===4);
      seen.add(row.actionId);
      return {projectId:row.projectId,actionId:row.actionId,revision:row.revision,lifecycle:row.lifecycle};
    });
    const current=hash(scope(session),r.snapshotId);
    if(snapshotId!==current){snapshotId=current;generation++;}
    const {incarnation,visibilityVersion,policyVersion}=session;
    return {cases,nextCursor:r.nextCursor,managedView:{scopeId:resolutionScope,incarnation,visibilityVersion,policyVersion,
      generation:String(generation),validForMs:r.validForMs}};
  }
  const resolutions=(cursor?:string,check?:boolean)=>serial(()=>readResolutions(cursor,check));
  async function memberView(key:ResolutionKey,expected:string){
    must(uuid(key.projectId)&&uuid(key.actionId)&&counter(key.revision)&&counter(expected)&&
      snapshotId&&expected===String(generation),'RESYNC_REQUIRED');
    const {managedView}=await readResolutions(undefined,true,key);
    must(managedView.generation===expected,'RESYNC_REQUIRED');
    return managedView;
  }
  const resolutionDetail=(projectId:string,actionId:string,revision:string,expected:string)=>serial(async()=>{
    const key={projectId,actionId,revision};
    const before=await memberView(key,expected);
    const status=await client.call('projects/'+projectId+'/actions/status',{actionId});
    const detail:ResolutionDetail={...key,...resolutionStatus(status,before,key,'needs_reconciliation')};
    const after=await memberView(key,expected);
    return {detail,managedView:{...after,validForMs:Math.min(before.validForMs,after.validForMs)}};
  });
  function resolveCase(detail:ResolutionDetail,expected:string,requestId:string,active:()=>boolean):Promise<void>{
    // Freeze the reviewed case before joining the queue. No proof or case
    // reference belongs in the device journal or a retry queue.
    const {projectId,actionId,revision,taskId,proof}=structuredClone(detail);
    return serial(async()=>{
      must(uuid(requestId)&&uuid(taskId)&&active()===true,'INVALID_CONTEXT');
      const reviewed=resolutionProof(proof);
      const start=performance.now();
      const view=await memberView({projectId,actionId,revision},expected);
      const input={actionId,expectedRevision:revision,evidenceIds:[reviewed.evidenceId],outcome:reviewed.outcome,
        reason:'Resolver reviewed the independent fixture receipt'};
      must(!closed&&performance.now()-start<view.validForMs&&active()===true,'INVALID_CONTEXT');
      try{
        const response=await client.call('projects/'+projectId+'/actions/resolve',input,requestId);
        const result=resolutionStatus(response,view,{projectId,actionId,revision:String(BigInt(revision)+1n)},reviewed.outcome);
        must(!closed&&result.taskId===taskId&&result.proof?.outcome===reviewed.outcome&&
          result.proof.evidenceId===reviewed.evidenceId&&result.proof.revision===reviewed.revision);
      }catch{throw new Error('OUTCOME_UNKNOWN');}
      finally{snapshotId='';}
    });
  }
  // An explicit connection report observes exactly one open. It must not
  // read the journal, query project visibility or load retained labels.
  const connection=(signal?:AbortSignal)=>serial(async()=>{
    // A dismissed check may still have been waiting behind another team
    // request. Do not start an open or disturb valid history in that case.
    signal?.throwIfAborted();
    const session=await open(signal);
    signal?.throwIfAborted();
    return {recovery:client.recovery?.(session)};
  });
  const status=(signal?:AbortSignal)=>serial(async()=>{
    signal?.throwIfAborted();
    const session=await open(signal);
    signal?.throwIfAborted();
    // The same device can rejoin with changed project membership and
    // unchanged issuer counters. Revalidate each exact historical revision
    // before returning any labels. Leave the durable snapshot untouched.
    const saved=meta().scope;
    const retained=saved===projectionScope(session)||saved===scope(session)?historical():[];
    must(retained.every(row=>uuid(row.projectId)&&counter(row.revision)&&label(row.shareLabel)));
    let visible:typeof retained=[];
    if(session.offlineView!==undefined){
      if(matchesOfflineView(session,retained))visible=retained;
    }else if(retained.length&&retained.length<=40){
      // A legacy open can miss a membership change. Only reveal rows
      // confirmed on both sides of that open, each in one atomic page.
      const live=await readLifecycle(session,retained.map(row=>row.projectId),signal);
      visible=retained.filter((row,index)=>live[index].state==='active'&&live[index].revision===row.revision);
      if(visible.length){
        const verified=await lifecyclePage(session,visible.map(row=>row.projectId),signal);
        visible=visible.filter((row,index)=>verified[index].state==='active'&&verified[index].revision===row.revision);
      }
      signal?.throwIfAborted();
    }
    return {pending:pending(),historical:visible,
      ...(client.recovery&&{recovery:client.recovery(session)})};
  });
  // An explicit shared command is never queued, replayed or projected locally.
  function directory(contextId:string){
    return serial(async()=>{
      const active=()=>!closed&&(!settings.activeContext||settings.activeContext(contextId));
      must(active(),'INVALID_CONTEXT');
      const session=await open(),start=performance.now();
      const projects:{projectId:string;revision:string;shareLabel:string}[]=[];
      let after='',revision='',expires=start+5000,size=0;
      do{
        const page=await client.call('sync/browse',after?{after,revision}:{});
        must(active()&&sameScope(session,page as Session)&&typeof page.revision==='string'&&/^[a-f0-9]{64}$/.test(page.revision)&&
          (!after||revision===page.revision),'RESYNC_REQUIRED');
        must(Array.isArray(page.projects)&&page.projects.length<=50&&typeof page.hasMore==='boolean'&&
          (!page.hasMore||page.projects.length===50)&&typeof page.validForMs==='number'&&
          Number.isSafeInteger(page.validForMs)&&page.validForMs>0&&page.validForMs<=5000);
        revision=page.revision;
        expires=Math.min(expires,start+page.validForMs);
        for(const row of page.projects){
          must(row&&uuid(row.projectId)&&row.projectId>after&&counter(row.revision)&&label(row.shareLabel));
          const entry={projectId:row.projectId,revision:row.revision,shareLabel:row.shareLabel};
          size+=Buffer.byteLength(JSON.stringify(entry))+1;
          must(size<1000000,'TOO_LARGE');
          projects.push(entry);
          after=row.projectId;
        }
        if(!page.hasMore)break;
        must(performance.now()<expires,'RESYNC_REQUIRED');
      }while(true);
      // Access or labels could change while a page is in flight. The first
      // page's revision covers every visible row, including subsequent pages.
      const sent=performance.now();
      must(active()&&sent<expires,'RESYNC_REQUIRED');
      const check=await client.call('sync/browse',{});
      must(sameScope(session,check as Session)&&check.revision===revision&&
        isDeepStrictEqual(check.projects,projects.slice(0,50))&&check.hasMore===(projects.length>50)&&
        typeof check.validForMs==='number'&&Number.isSafeInteger(check.validForMs)&&
        check.validForMs>0&&check.validForMs<=5000,'RESYNC_REQUIRED');
      const validForMs=Math.floor(Math.min(expires,sent+check.validForMs)-performance.now());
      must(active()&&validForMs>0,'RESYNC_REQUIRED');
      const {incarnation,policyVersion,visibilityVersion}=session;
      return {projects,revision,validForMs,incarnation,policyVersion,visibilityVersion};
    });
  }
  // Keep only authority coordinates. Queue time and the identity check count
  // against the original lease. A later refresh cannot renew an enqueued write.
  const boardViews=new Map<string,{revision:string;view:string;until:number;publicationReview:boolean;
    blocked:Set<string>}>();
  function board(projectId:string,action:string,input:Record<string,unknown>,requestId:string,contextId:string,publishReview=true,checkRead?:()=>void){
    must(publishReview||action==='list');
    const key=JSON.stringify([contextId,projectId]);
    const review=action==='list'?undefined:boardViews.get(key);
    const submitted=performance.now();
    const {expectedView,...command}=input;
    return serial(async()=>{
      must(uuid(projectId)&&uuid(requestId)&&['list','assign','handoff','propose','promote','withdraw','pattern'].includes(action));
      must(!Object.hasOwn(command,'publicationReview'));
      if(action!=='list'){
        must(review&&review===boardViews.get(key)&&review.view===expectedView&&
          review.revision===command.expectedRevision&&performance.now()<review.until,'RESYNC_REQUIRED');
        if(action==='propose'&&command.audience!==undefined)
          must(audienceIndex(command.title,command.text),'ONBOARDING_FORMAT');
        if(action==='promote'&&typeof command.knowledgeId==='string')
          must(!review.blocked.has(hash(command.knowledgeId)),'ONBOARDING_FORMAT');
      }
      checkRead?.();
      if(publishReview)boardViews.delete(key);
      const before=await open(),start=performance.now();
      const active=()=>!closed&&(!settings.activeContext||settings.activeContext(contextId));
      must(active(),'INVALID_CONTEXT');
      if(action!=='list')must(review&&expectedView===scope(before)&&start<review.until,'RESYNC_REQUIRED');
      // A capability acquired after review cannot upgrade the old view.
      // Pin the protocol on each request too, in case replicas differ.
      const publicationReview=before.publicationReview===1;
      if(action==='promote')must(review?.publicationReview&&publicationReview,'RESYNC_REQUIRED');
      if(publicationReview&&(action==='promote'||action==='list'))command.publicationReview=1;
      checkRead?.();
      const path='projects/'+projectId+'/work/'+action;
      const value=await client.call(path,command,requestId);
      checkRead?.();
      const after=await open();
      must(active()&&sameScope(before,after)&&sameScope(after,value as Session),'RESYNC_REQUIRED');
      const {incarnation,policyVersion,visibilityVersion,validForMs,publicationReview:advertised,...body}=value;
      if(action!=='list')return body;
      must(advertised===before.publicationReview&&advertised===after.publicationReview,'RESYNC_REQUIRED');
      must(typeof body.revision==='string'&&['tasks','knowledge','audit','memberIds','teamIds','sources','roles'].every(k=>Array.isArray(body[k])));
      must(typeof validForMs==='number'&&Number.isSafeInteger(validForMs)&&validForMs>0&&validForMs<=12000);
      const recheckedAt=performance.now(),expires=start+Math.min(validForMs,5000);
      must(recheckedAt<expires,'RESYNC_REQUIRED');
      // Actor versions alone do not cover a board correction or source withdrawal.
      checkRead?.();
      const latest=await client.call(path,publicationReview?{publicationReview:1}:{});
      checkRead?.();
      must(active()&&sameScope(after,latest as Session),'RESYNC_REQUIRED');
      const {incarnation:checkedIncarnation,policyVersion:checkedPolicyVersion,visibilityVersion:checkedVisibilityVersion,
        validForMs:checkedLifetime,publicationReview:verified,...checked}=latest;
      must(typeof checkedLifetime==='number'&&Number.isSafeInteger(checkedLifetime)&&checkedLifetime>0&&checkedLifetime<=12000&&
        verified===advertised&&isDeepStrictEqual(body,checked),'RESYNC_REQUIRED');
      if(!publicationReview){
        // An older service can make a correction look like a new proposal
        // by omitting its hidden predecessor. Only keep the viewer's own
        // proposals and authorized publications. Never infer the missing ID.
        must(Array.isArray(checked.knowledge)&&Array.isArray(checked.audit)&&Array.isArray(checked.roles));
        const visible=checked.knowledge.filter(row=>row.status==='published'||row.authorId===after.principalId);
        const identifiers=new Set(visible.map(row=>row.knowledgeId));
        checked.knowledge=visible;
        checked.audit=checked.audit.filter(row=>row.action!=='propose'||identifiers.has(row.knowledgeId)||row.actorId===after.principalId);
        if(checked.roles.includes('review'))checked.publicationReviewUnavailable=true;
      }
      // Derive review details only after confirming the same permitted view.
      // A service predating the format gate can still have older proposals.
      const blocked=new Set<string>();
      if(publishReview){
        must(Array.isArray(checked.knowledge)&&checked.knowledge.length<=160);
        checked.knowledge=checked.knowledge.map(row=>{
          const {onboardingLines:_,onboardingBlocked:__,...entry}=row;
          if(entry.audience===undefined)return entry;
          must(uuid(entry.knowledgeId));
          const index=audienceIndex(entry.title,entry.text,entry.knowledgeId);
          if(index)return entry.status==='proposed'
            ?{...entry,onboardingLines:index.sections.flatMap(s=>s.facts.map(f=>f.line))}:entry;
          if(entry.status==='proposed')blocked.add(hash(entry.knowledgeId));
          return {...entry,onboardingBlocked:true};
        });
      }
      const until=Math.min(submitted+5000,expires,recheckedAt+Math.min(checkedLifetime,5000));
      const remaining=Math.floor(until-performance.now());
      must(remaining>0,'RESYNC_REQUIRED');
      for(const [k,v] of boardViews)if(v.until<=performance.now())boardViews.delete(k);
      if(publishReview){
        if(boardViews.size>=64)boardViews.delete(boardViews.keys().next().value!);
        boardViews.set(key,{view:scope(after),revision:body.revision,until,publicationReview,blocked});
      }
      return {...checked,principalId:after.principalId,validForMs:remaining,incarnation,policyVersion,visibilityVersion};
    });
  }
  return {board,directory,preview,confirm,recover,pending,isBound,refresh,historical,lifecycle,journalId,verifyRegistrations,installed,status,connection,resolutions,resolutionDetail,resolveCase,
    close(){if(!closed){closed=true;previews.clear();boardViews.clear();client.clear?.();db.close();}}};
}
