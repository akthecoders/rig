import {randomUUID} from 'node:crypto';
import {digest,fail,id,isRecord,only,type Data} from './contracts.ts';
import {journeyHTML,journeyPath,journeyTarget,journeyTransport} from './journey-transport.ts';

// One session per private daemon. Only an operator can provision it on
// startup. No URL, certificate, account or headers can be supplied by a page,
// a model or a template. The first policy view binds the source revision.
type Scope={projectId:string;workItemId:string;taskId:string;sessionId:string;authority:string};
type Selection=Omit<Scope,'authority'>;
type Wire={origin:string;address:string;certificateSha256:string};
type Read=(target:Wire,path:string,signal:AbortSignal,current:()=>boolean,routes:readonly string[])=>Promise<Buffer>;
const limit=10;
function refused():never{return fail(403,'Review a current approved site session before reading this page.','JOURNEY_UNAVAILABLE')}
export function siteGrant(input:Data,authorized:()=>boolean,read:Read=journeyTransport){
  only(input,'origin address certificateSha256 routes expiresAt projectId workItemId taskId sessionId');
  const {origin,address,certificateSha256,expiresAt}=input;
  const target={origin,address,certificateSha256};
  const started=Date.now(),lifetime=expiresAt-started;
  const project=id(input.projectId),work=id(input.workItemId),task=id(input.taskId),session=id(input.sessionId);
  if(!journeyTarget(target)||!Number.isSafeInteger(expiresAt)||lifetime<1000||lifetime>300000||
     !Array.isArray(input.routes)||!input.routes.length||input.routes.length>32||
     input.routes.some(path=>typeof path!=='string'||!journeyPath(path)||origin.length+path.length>512)||
     new Set(input.routes).size!==input.routes.length||!authorized())refused();
  const until=performance.now()+lifetime,end=new AbortController(),grantId=randomUUID();
  const routes=Object.freeze([...input.routes].sort());
  let reads=0,busy=false,authority:string|undefined;
  const timer=setTimeout(stop,lifetime).unref();
  function stop(){clearTimeout(timer);end.abort()}
  const live=()=>!end.signal.aborted&&Date.now()>=started&&Date.now()<expiresAt&&performance.now()<until;
  function valid(){
    try{if(live()&&authorized()===true&&live())return true}catch{}
    stop();return false;
  }
  const selected=(s:Selection)=>project===s.projectId&&work===s.workItemId&&task===s.taskId&&session===s.sessionId;
  function match(s:Scope){
    if(!selected(s))return false;
    if(authority!==undefined&&authority!==s.authority)stop();
    return valid();
  }
  // The workspace can become unavailable before it returns any revision
  // to compare. An access failure for this selection ends the grant even
  // if the same revision later reappears. Other windows can still probe
  // their own policies without cancelling an unrelated session.
  function checkedScope(scope:()=>Scope,ours:boolean){
    try{return scope()}catch(error){if(ours)stop();throw error}
  }
  const policy={version:1,enabled:true,grantId,origin,routes,expiresAt};
  function view(s:Scope){
    if(!match(s))return {version:1,enabled:false};
    authority=s.authority;
    // Zero permits inspection of the last accepted response until expiry.
    // Closing a window or requesting another policy never replenishes it.
    return {...structuredClone(policy),remainingReads:limit-reads};
  }
  function inspect(scope:()=>Scope,selection:Selection){
    const ours=selected(selection);
    const s=checkedScope(scope,ours);
    return ours?view(s):{version:1,enabled:false};
  }
  async function page(input:Data,scope:()=>Scope,signal?:AbortSignal){
    const {path}=input;
    const ours=input.grantId===grantId&&input.origin===origin&&routes.includes(path);
    const s=checkedScope(scope,ours);
    if(busy||reads>=limit||!authority||!match(s)||!ours)refused();
    signal?.throwIfAborted();
    authority=s.authority;reads++;busy=true;
    const timeout=AbortSignal.timeout(8100);
    const combined=AbortSignal.any([timeout,end.signal,...(signal?[signal]:[])]);
    try{
      const bytes=await read({...target},path,combined,()=>{
        const now=scope();
        return !combined.aborted&&match(now)&&digest(s)===digest(now);
      },routes);
      if(combined.aborted||!Buffer.isBuffer(bytes)||!journeyHTML(bytes,path,policy))refused();
      const current=scope();
      if(combined.aborted||!match(current)||digest(s)!==digest(current))refused();
      return {version:1,grantId,origin,path,expiresAt,htmlBase64:bytes.toString('base64')};
    }catch{stop();refused()}
    finally{busy=false}
  }
  return {view,inspect,page,stop};
}
let session:ReturnType<typeof siteGrant>|undefined;
export function pairJourney(value:unknown,authorized:()=>boolean){
  if(session||!isRecord(value))refused();
  session=siteGrant(value,authorized);
  return session.stop;
}
export function journeyPolicy(scope:()=>Scope,selection:Selection){
  if(!session){
    scope();
    return {version:1,enabled:false};
  }
  return session.inspect(scope,selection);
}
export async function journeyRead(input:Data,scope:()=>Scope,signal?:AbortSignal){
  if(!session)refused();
  return session.page(input,scope,signal);
}
