import {randomUUID} from 'node:crypto';
import {decodeIntegerRecord,digest} from '../contracts.ts';
import {serviceRecovery,serviceUnavailable} from '../service-recovery.ts';
import {teamProfile,teamSettings,type TeamSettings} from './endpoint.ts';
type Data=Record<string,unknown>;
type Binding={orgId:string;deviceId:string;principalId:string;incarnation:string;policyVersion:string;visibilityVersion:string;offlineView?:string;publicationReview?:1};
type Project={projectId:string;shareLabel:string;revision:string;state:'active'};
const uuid=(id:unknown):id is string=>typeof id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
// Match the service's exact authorized offline set. The marker grants no
// access on its own and never goes into a command or a user-facing result.
export function matchesOfflineView(session:Binding,rows:Pick<Project,'projectId'|'revision'>[]){
  const {orgId,principalId,deviceId,incarnation,policyVersion,visibilityVersion}=session;
  const keys=rows.map(row=>[row.projectId,row.revision]).sort(([x],[y])=>x<y?-1:x===y?0:1);
  return session.offlineView===digest(['team-offline-view.v1',orgId,principalId,deviceId,incarnation,policyVersion,visibilityVersion,keys]);
}
function diagnosticBinding(result:Data){
  // Legacy opens omit serverTime. When supplied it must be the canonical
  // timestamp from sync/open. It never participates in interval arithmetic.
  if(!Object.keys(result).every(key=>['orgId','principalId','deviceId','incarnation',
    'policyVersion','visibilityVersion','serverTime','offlineView','publicationReview'].includes(key)))return false;
  if(!Object.hasOwn(result,'serverTime'))return true;
  const value=result.serverTime;
  return typeof value==='string'&&value.length===24&&Number.isFinite(Date.parse(value))&&
    new Date(value).toISOString()===value;
}
function project(row:unknown):Project{
  const p=row as Data;
  if(!uuid(p?.projectId)||typeof p.shareLabel!=='string'||!p.shareLabel||p.shareLabel!==p.shareLabel.trim()||
      p.shareLabel!==p.shareLabel.normalize('NFC')||[...p.shareLabel].length>120||/[\p{Cc}\p{Cs}\p{Bidi_Control}\\/]/u.test(p.shareLabel)||
      typeof p.revision!=='string'||!/^[1-9]\d{0,18}$/.test(p.revision)||p.state!=='active')
    throw new Error('INVALID_PROJECT');
  return {projectId:p.projectId,shareLabel:p.shareLabel,revision:p.revision,state:p.state};
}
// One origin and authenticated identity per instance. Never retry a write.
export function teamClient(settings:TeamSettings){
  const {origin,token,expectedProfile}=teamSettings(settings);
  const observer=serviceRecovery();
  let current:Binding|undefined,profile=expectedProfile,active=new Map<string,Project>();
  let refreshing:Promise<Project[]>|undefined;
  let generation=0;
  function clear(reason?:unknown){
    generation++;
    current=undefined;
    active.clear();
    observer.clear(reason);
  }
  async function request(path:string,input:Data={},requestId:string=randomUUID(),signal?:AbortSignal):Promise<Data>{
    if(!/^(sync\/[a-zA-Z]+|projects\/[a-f0-9-]+\/(archive|(runs|reviews|actions|work)\/[a-z]+|intake\/(status|enroll|deliver|withdraw)))$/.test(path)||!uuid(requestId))
      throw new Error('INVALID_OPERATION');
    const binding=current,started=generation;
    if(!binding&&path!=='sync/open')throw new Error('OPEN_REQUIRED');
    if(path.endsWith('/work/promote')){
      if(binding?.publicationReview!==1||input.publicationReview!==undefined&&input.publicationReview!==1)
        throw Error('RESYNC_REQUIRED');
      // Keep the version attached even if a different replica accepts the
      // write. A server without exact predecessor checks rejects this field.
      input={...input,publicationReview:1};
    }
    const tuple=binding&&path!=='sync/open'?{incarnation:binding.incarnation,policyVersion:binding.policyVersion,
      visibilityVersion:binding.visibilityVersion}:{};
    const body=JSON.stringify({version:2,requestId,input,...tuple});
    if(Buffer.byteLength(body)>262144)throw new Error('TOO_LARGE');
    // Refuse the process-wide TLS bypass even when the server uses a private CA.
    if(origin.startsWith('https:')&&process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0')throw Error('TLS_VERIFICATION_REQUIRED');
    const url=origin+'/v2/'+path;
    const timeout=AbortSignal.timeout(5000);
    const r=await fetch(url,{method:'POST',body,redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout,
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,
        ...(path==='sync/open'&&{'X-Rig-Offline-View':'1'})}});
    if(r.status===401){
      if(started===generation&&binding===current)clear(Error('UNAUTHENTICATED'));
      await r.body?.cancel();
      throw Error('UNAUTHENTICATED');
    }
    if(r.status===403&&started===generation&&binding===current)observer.clear(Error('ACCESS_DENIED'));
    const reader=r.body?.getReader();
    if(!reader)throw new Error('OUTCOME_UNKNOWN');
    const chunks:Uint8Array[]=[];
    let size=0;
    try{
      for(;;){
        const {done,value}=await reader.read();
        if(done)break;
        size+=value.length;
        if(size>1048576){await reader.cancel();throw new Error('TOO_LARGE');}
        chunks.push(value);
      }
    }catch(error){
      // Once headers arrived, a partial body could be an access failure or
      // an intermediary response. A timeout here cannot establish an outage.
      // Preserve a denial already fenced by the response status above.
      if(path==='sync/open'&&r.status!==403&&started===generation&&binding===current)
        observer.clear(Error('OUTCOME_UNKNOWN'));
      throw error;
    }
    let msg;
    try{
      const raw=new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks));
      // A repeated request ID, version or failure flag is ambiguous even
      // when JSON.parse would leave a plausible last value.
      msg=path==='sync/open'||path==='sync/lifecycle'||path==='sync/pull'||path.endsWith('/work/list')?
        decodeIntegerRecord(raw):JSON.parse(raw);
    }
    catch{throw Error('OUTCOME_UNKNOWN')}
    if(started!==generation||binding!==current)throw new Error('RESYNC_REQUIRED');
    if(msg?.error?.code==='RESYNC_REQUIRED')clear();
    if(msg?.requestId!==requestId||msg.version!==2)throw new Error('OUTCOME_UNKNOWN');
    // Both success and interruption evidence need the same response
    // identity and content checks. Other requests cannot supply samples.
    const canonicalReply=(path==='sync/open'||path==='sync/lifecycle')&&r.url===url&&!r.redirected&&!r.headers.has('content-range')&&
      /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-?8|"utf-?8"))?$/i.test(r.headers.get('content-type')?.trim()??'')&&
      !r.headers.has('www-authenticate')&&!r.headers.has('proxy-authenticate')&&Object.keys(msg).length===4;
    if(!r.ok||msg.ok!==true||!msg.result){
      const code=msg.error?.code;
      // Only this authenticated, request-bound envelope identifies an
      // explicit service failure. Never promote a proxy page or transport
      // exception to one, or use this diagnostic to retry an operation.
      if(path==='sync/open'&&canonicalReply&&[502,503,504].includes(r.status)&&
        msg.ok===false&&code==='SERVICE_UNAVAILABLE'&&
        msg.error.retryable===false&&Object.keys(msg.error).length===2)throw serviceUnavailable();
      const error=Error(typeof code==='string'&&/^[A-Z_]{3,45}$/.test(code)&&!code.includes(token)?code:'OUTCOME_UNKNOWN');
      if(['ACCESS_DENIED','UNAUTHENTICATED','STALE_CREDENTIAL','RECOVERY_REQUIRED','PROFILE_MISMATCH'].includes(error.message))
        observer.clear(error);
      throw error;
    }
    const result=msg.result;
    if(path==='sync/lifecycle'&&(r.status!==200||!canonicalReply))throw Error('OUTCOME_UNKNOWN');
    if(!uuid(result.incarnation)||![result.policyVersion,result.visibilityVersion].every(x=>typeof x==='string'&&/^\d+$/.test(x))){
      observer.clear(Error('INVALID_BINDING'));
      throw new Error('INVALID_BINDING');
    }
    if(binding!==current)throw new Error('RESYNC_REQUIRED');
    if(path==='sync/open'){
      signal?.throwIfAborted();
      if(![result.orgId,result.deviceId,result.principalId].every(uuid))throw new Error('INVALID_BINDING');
      // Do not count a noncanonical success or a contradictory envelope as
      // recovery evidence, even if the ordinary session fields are usable.
      const complete=r.status===200&&canonicalReply&&!Object.hasOwn(msg,'error')&&diagnosticBinding(result);
      if(Object.hasOwn(result,'offlineView')&&(!complete||typeof result.offlineView!=='string'||!/^[a-f0-9]{64}$/.test(result.offlineView)))
        throw Error('INVALID_BINDING');
      if(Object.hasOwn(result,'publicationReview')&&(!complete||result.publicationReview!==1))
        throw Error('INVALID_BINDING');
      if(!complete)observer.clear(Error('INVALID_BINDING'));
      // Check even the first open before publishing a binding or initializing the journal.
      const id=teamProfile(origin,result);
      if(profile!==undefined&&profile!==id){clear();throw new Error('PROFILE_MISMATCH');}
      profile=id;
    }else if(Object.entries(tuple).some(([k,v])=>result[k]!==v)){
      observer.clear();
      current=undefined;
      if(!path.endsWith('/archive'))throw new Error('RESYNC_REQUIRED');
    }
    return result;
  }
  function call(path:string,input?:Data,requestId?:string):Promise<Data>{
    // A raw open does not establish the new session. Do not let it
    // change which session the current recovery assessment describes.
    if(path==='sync/open')observer.clear();
    return request(path,input,requestId);
  }
  async function open(signal?:AbortSignal){
    const started=generation,binding=current;
    const r=await observer.observe(()=>request('sync/open',{},undefined,signal) as Promise<Binding>,signal);
    signal?.throwIfAborted();
    if(started!==generation||binding!==current)throw Error('RESYNC_REQUIRED');
    const {orgId,principalId,deviceId,incarnation,policyVersion,visibilityVersion,offlineView,publicationReview}=r;
    current={orgId,principalId,deviceId,incarnation,policyVersion,visibilityVersion,...(offlineView!==undefined&&{offlineView}),
      ...(publicationReview!==undefined&&{publicationReview})};
    if(binding&&(binding.incarnation!==incarnation||binding.policyVersion!==policyVersion||
       binding.visibilityVersion!==visibilityVersion||binding.offlineView!==offlineView))active.clear();
    return {...current};
  }
  async function reload(){
    const session=await open();
    const next=new Map<string,Project>();
    let cursor:string|undefined;
    const seen=new Set<string>();
    for(const mode of ['snapshot','pull']){
      for(;;){
        const page:Data=await call('sync/'+mode,cursor?{cursor}:{});
        if(typeof page.cursor!=='string'||seen.has(page.cursor)||typeof page.hasMore!=='boolean')throw new Error('INVALID_CURSOR');
        cursor=page.cursor;seen.add(cursor);
        const rows=mode==='snapshot'?page.projects:page.events;
        if(!Array.isArray(rows)||rows.length>50||seen.size>1000)throw new Error('INVALID_PAGE');
        for(const row of rows){
          if(!row||row.offline!==true||!uuid(row.projectId))throw new Error('INVALID_PROJECT');
          const previous=next.get(row.projectId);
          if(mode==='pull'){
            if(row.eventVersion!==1||!uuid(row.eventId)||row.expectedRevision!==(previous?.revision??'0')||
              row.revision!==String(BigInt(row.expectedRevision)+1n))throw new Error('RESYNC_REQUIRED');
            if(previous&&row.state==='archived'&&row.type==='project.archived'){next.delete(row.projectId);continue;}
            if(row.type!==(previous?'project.labelUpdated':'project.registered'))throw new Error('INVALID_PROJECT');
          }
          const p=project(row);
          if(mode==='snapshot'&&next.has(p.projectId))throw new Error('DUPLICATE_PROJECT');
          next.set(p.projectId,p);
        }
        if(!page.hasMore)break;
      }
    }
    if(!current||current.incarnation!==session.incarnation||current.policyVersion!==session.policyVersion||
      current.visibilityVersion!==session.visibilityVersion||current.offlineView!==session.offlineView||
      session.offlineView!==undefined&&!matchesOfflineView(session,[...next.values()]))throw new Error('RESYNC_REQUIRED');
    active=next;
    return [...active.values()].map(p=>({...p}));
  }
  return {open,call,refresh:()=>refreshing??=reload().finally(()=>{refreshing=undefined;}),
    recovery:(session:Binding)=>{
      if(!current||Object.entries(current).some(([key,value])=>session?.[key as keyof Binding]!==value))
        throw Error('RESYNC_REQUIRED');
      return observer.assessment();
    },
    historical:()=>[...active.values()].map(p=>({...p})),clear};
}
