import {randomUUID} from 'node:crypto';
import {digest,isRecord,only} from '../contracts.ts';
import {hex,lifetime} from '../gateway/wire.ts';

type Source={id:string;url:string;protocol:'current'|'legacy'};
type Authority={current:()=>boolean;binding:string;bearer:Buffer;expiresAt:number;start:number;until:number;id:string;
  end:AbortController;state:'paired'|'revoked'|'expired';timer?:NodeJS.Timeout};
// Exact destination reservations last for this process. Revocation must
// never silently turn a paired connector into an anonymous one.
const pairs=new Map<string,Authority>();
function stop(a:Authority,state:'expired'|'revoked'){
  if(a.state!=='paired')return;
  a.state=state;
  a.bearer.fill(0);
  clearTimeout(a.timer);
  a.end.abort();
}
function active(a:Authority){
  function checkTime(){
    const now=Date.now();
    if(now<a.start||now>=a.expiresAt||performance.now()>=a.until)stop(a,'expired');
  }
  checkTime();
  if(a.state==='paired'){
    try{if(a.current()!==true)stop(a,'revoked')}catch{stop(a,'revoked')}
    checkTime();
  }
  return a.state==='paired';
}
function invalid():never{throw Error('The local gateway needs a new private pairing.')}
export function bindGateway(value:unknown,source:Source,current:()=>boolean){
  if(!isRecord(value))invalid();
  only(value,'version source bearer expiresAt');
  const start=Date.now(),duration=value.expiresAt-start;
  const previous=pairs.get(source.url);
  if(typeof current!=='function'||current()!==true||value.version!==1||typeof value.bearer!=='string'||!hex.test(value.bearer)||
     !Number.isSafeInteger(value.expiresAt)||duration<=0||duration>lifetime||!previous&&pairs.size>=32)invalid();
  if(previous)stop(previous,'revoked');
  const a:Authority={current,binding:digest(source),bearer:Buffer.from(value.bearer,'hex'),id:randomUUID(),
    start,until:performance.now()+duration,expiresAt:value.expiresAt,state:'paired',end:new AbortController()};
  a.timer=setTimeout(()=>stop(a,'expired'),duration).unref();
  pairs.set(source.url,a);
  return ()=>stop(a,'revoked');
}
export function gatewayStatus(source:unknown){
  const a=isRecord(source)&&pairs.get(source.url);
  if(!a)return {state:'unpaired' as const};
  if(a.binding!==digest(source))return {state:'revoked' as const};
  active(a);
  return {state:a.state,expiresAt:a.expiresAt};
}
// A new pairing can have the same destination and expiry. Pin its generation
// without disclosing either the local authority identifier or its bearer.
export function gatewayBinding(source:unknown){
  const status=gatewayStatus(source);
  const authority=isRecord(source)?pairs.get(source.url):undefined;
  return {status,stamp:authority?digest(['gateway.binding.v1',authority.id,status]):undefined};
}
// Discovery is all-or-nothing. Keep that same set of sessions pinned
// through presentation and confirmation, even when the selected resource
// comes from an unpaired sibling. This check contacts no server.
export function gatewayLease(sources:readonly unknown[]){
  let expiresAt=Infinity;
  const pins:string[]=[];
  for(const source of sources){
    const {status,stamp}=gatewayBinding(source);
    if(status.state==='unpaired')continue;
    if(status.state!=='paired'||!stamp||status.expiresAt===undefined)return;
    expiresAt=Math.min(expiresAt,status.expiresAt);
    pins.push(stamp);
  }
  if(expiresAt<=Date.now())return;
  return {expiresAt,pins};
}
export function gatewaySession(source:Source){
  const authority=pairs.get(source.url);
  let invalidated=false;
  function check(){
    if(invalidated||pairs.get(source.url)!==authority||authority&&(!active(authority)||digest(source)!==authority.binding))invalid();
  }
  check();
  let catalog:string|undefined;
  function response(status:number|undefined,versions:string[]|undefined){
    if(!authority)return;
    if(status===401||status===403)stop(authority,'revoked');
    check();
    if(!versions||versions.length!==1||!hex.test(versions[0])||catalog&&versions[0]!==catalog){
      invalidated=true;invalid();
    }
    catalog=versions[0];
  }
  return {check,response,paired:!!authority,signal:authority?.end.signal,
    stamp:()=>{check();if(authority&&!catalog)invalid();return authority?[authority.id,catalog]:undefined},
    authorize(headers:Record<string,string>){
      check();
      if(authority)headers.authorization='Bearer '+authority.bearer.toString('hex');
    }};
}
