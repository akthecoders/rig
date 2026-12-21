// Trusted enrollment and authorization for the disposable loopback lab only.
import {createHash,randomUUID} from 'node:crypto';
export type Data=Record<string,unknown>;
export class Denied extends Error {
  status:number;
  constructor(code:string,status=409){super(code);this.status=status;}
}
export function requireThat(condition:unknown,code='INVALID_REQUEST',status=400):asserts condition{
  if(!condition)throw new Denied(code,status);
}
export const object=(v:unknown):v is Data=>!!v&&typeof v==='object'&&!Array.isArray(v);
export function fields(v:unknown,names:string[]):asserts v is Data{
  requireThat(object(v)&&Object.keys(v).every(k=>names.includes(k)));
}
export const validId=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
export const validLabel=(s:unknown):s is string=>typeof s==='string'&&s===s.trim()&&s===s.normalize('NFC')&&
  [...s].length>0&&[...s].length<=120&&!/[\p{Cc}\p{Cs}\p{Bidi_Control}\\/]/u.test(s);
export function canonical(v:unknown):string{
  if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';
  if(object(v))return '{'+Object.keys(v).sort().map(k=>canonical(k)+':'+canonical(v[k])).join(',')+'}';
  requireThat(v===null||typeof v==='boolean'||typeof v==='string'&&!/\p{Cs}/u.test(v)||Number.isSafeInteger(v));
  return JSON.stringify(v);
}
export const digest=(v:unknown)=>createHash('sha256').update(canonical(v)).digest('hex');
export const bytesDigest=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
export type Role='view'|'admin'|'prepare'|'review'|'dispatch'|'resolve';
export type Grant={id:string;revision:string;projectId:string;source:string;resource:string;operation:string;purpose:string;
  destination:string;expiresAt:number;active:boolean;upstream:boolean};
export type Identity={serviceKind?:'fixture-intake';orgId:string;principalId:string;deviceId:string;credentialVersion:string;visibilityVersion:string;
  policyVersion:string;active:boolean;expiresAt:number;canCreateProject?:boolean;roles?:Record<string,Role[]>;
  teams?:{id:string;active:boolean;roles:Record<string,Role[]>}[];grants?:Grant[]};
export const binding=(a:Identity)=>[a.orgId,a.principalId,a.deviceId].join('/');
const version=(s:unknown)=>typeof s==='string'&&/^[1-9]\d{0,18}$/.test(s)&&BigInt(s)<=9223372036854775807n;
export function authorized(a:Identity,now:number){
  requireThat(validId(a.orgId)&&validId(a.principalId)&&validId(a.deviceId)&&a.active===true&&Number.isSafeInteger(a.expiresAt)&&a.expiresAt>now&&
    [a.credentialVersion,a.policyVersion,a.visibilityVersion].every(version),'UNAUTHENTICATED',401);
}

// Trusted startup configuration only. Keep explicit withdrawals in the
// recovery roster, including all fields contributing to the member pin.
// Never infer a withdrawal from an absent or malformed account.
export function fixtureIdentity(value:unknown,now:number):Identity{
  fields(value,['orgId','principalId','deviceId','active','expiresAt','credentialVersion','visibilityVersion',
    'policyVersion','roles','teams','serviceKind','canCreateProject','grants']);
  const timestamp=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
  const roles=(v:unknown)=>object(v)&&Object.entries(v).every(([project,list])=>validId(project)&&
    Array.isArray(list)&&list.every(role=>['view','admin','prepare','review','dispatch','resolve'].includes(role)));
  requireThat(timestamp(now)&&now>0&&validId(value.orgId)&&validId(value.principalId)&&validId(value.deviceId)&&
    typeof value.active==='boolean'&&timestamp(value.expiresAt)&&
    [value.credentialVersion,value.policyVersion,value.visibilityVersion].every(version)&&
    (value.serviceKind===undefined||value.serviceKind==='fixture-intake')&&
    (value.canCreateProject===undefined||typeof value.canCreateProject==='boolean')&&
    (value.roles===undefined||roles(value.roles)));
  if(value.teams!==undefined){
    requireThat(Array.isArray(value.teams));
    for(const team of value.teams){
      fields(team,['id','active','roles']);
      requireThat(validId(team.id)&&typeof team.active==='boolean'&&roles(team.roles));
    }
  }
  if(value.grants!==undefined){
    requireThat(Array.isArray(value.grants));
    for(const g of value.grants){
      fields(g,['id','revision','projectId','source','resource','operation','purpose','destination','expiresAt','active','upstream']);
      requireThat(validId(g.id)&&version(g.revision)&&validId(g.projectId)&&timestamp(g.expiresAt)&&
        typeof g.active==='boolean'&&typeof g.upstream==='boolean'&&
        [g.source,g.resource,g.operation,g.purpose,g.destination].every(s=>typeof s==='string'&&s.length>0&&s.isWellFormed()));
    }
  }
  // A device already expired when this process starts stays disabled even
  // if the service or database clock subsequently moves backwards.
  const actor=structuredClone(value) as Identity;
  if(actor.expiresAt<=now)actor.active=false;
  return actor;
}
export function role(a:Identity,projectId:string,r:Role){
  const granted=(roles:Role[]|undefined)=>Array.isArray(roles)&&roles.includes(r);
  return granted(a.roles?.[projectId])||Array.isArray(a.teams)&&a.teams.some(t=>
    t?.active===true&&validId(t.id)&&granted(t.roles?.[projectId]));
}
export function authorizeSource(actor:Identity,now:number,query:Pick<Grant,'projectId'|'source'|'resource'|'operation'|'purpose'|'destination'>){
  authorized(actor,now);
  const grant=actor.grants?.find(g=>g.active===true&&g.upstream===true&&validId(g.id)&&typeof g.revision==='string'&&
    /^[1-9]\d{0,18}$/.test(g.revision)&&Number.isSafeInteger(g.expiresAt)&&g.expiresAt>now&&g.projectId===query.projectId&&
    g.source===query.source&&g.resource===query.resource&&g.operation===query.operation&&g.purpose===query.purpose&&g.destination===query.destination);
  requireThat(role(actor,query.projectId,'view')&&grant,'ACCESS_DENIED',403);
  return grant;
}
// Configuration is trusted issuer input, never an HTTP body. A replacement must
// prove that it is the next credential for exactly the enrolled device.
export class Enrollment{
  private challenges=new Map<string,{subject:Identity;origin:string;key:string;until:number}>();
  private active=new Map<string,Identity>();
  begin(subject:Identity,origin:string,key:string,now=Date.now()){
    authorized(subject,now);
    requireThat(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&key.length>=24);
    const challenge=randomUUID();
    this.challenges.set(challenge,{subject:structuredClone(subject),origin,key:bytesDigest(key),until:now+300000});
    return challenge;
  }
  consume(challenge:string,origin:string,key:string,now=Date.now()){
    const item=this.challenges.get(challenge);this.challenges.delete(challenge);
    requireThat(item&&item.until>now&&item.origin===origin&&item.key===bytesDigest(key),'UNAUTHENTICATED',401);
    const a=item.subject,old=this.active.get(a.deviceId);
    authorized(a,now);
    requireThat(!old||binding(old)===binding(a)&&BigInt(old.credentialVersion)<BigInt(a.credentialVersion),'STALE_CREDENTIAL',409);
    this.active.set(a.deviceId,a);
    return structuredClone(a);
  }
  revoke(deviceId:string){
    const actor=this.active.get(deviceId);if(actor)actor.active=false;
    for(const [id,item] of this.challenges)if(item.subject.deviceId===deviceId)this.challenges.delete(id);
  }
  verify(subject:Identity,now=Date.now()){
    const actor=this.active.get(subject.deviceId);
    requireThat(actor&&binding(actor)===binding(subject)&&actor.credentialVersion===subject.credentialVersion,'UNAUTHENTICATED',401);
    authorized(actor,now);return structuredClone(actor);
  }
}
