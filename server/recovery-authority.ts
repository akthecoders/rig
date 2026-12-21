// Local, disposable service only. The independent journal stores commitments
// to the trusted enrollment, never tokens, grants or roster contents.
import {binding,digest,object,requireThat,validId,type Identity} from './team-access.ts';

export type RecoveryPin={version:1;digest:string};
export type RecoveryPolicy={version:1;witness:string;roster:string[];retired:string[]};
export type Withdrawals={members:string[];grants:string[]};
export type Rotation={epoch:string;head:number;recovery?:RecoveryPolicy;priorRoster?:string[]};
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const hashes=(v:unknown):v is string[]=>Array.isArray(v)&&v.length<=65536&&
  v.every((item,i)=>hash(item)&&(!i||item>v[i-1]));

function grantKey(org:string,id:string){
  requireThat(validId(id),'RECOVERY_REQUIRED',409);
  return digest(['fixture-grant.v1',org,id]);
}

export function grantFingerprints(org:string,actors:readonly Identity[]){
  return actors.filter(a=>a.orgId===org).flatMap(actor=>(actor.grants??[]).map(grant=>grantKey(org,grant.id)));
}

function member({grants,...actor}:Identity){
  return digest(['fixture-member.v1',binding(actor),{...actor,active:true}]);
}

// Stable across config ordering and omission of disabled accounts. Include
// roles, memberships, deadlines, policy and credential versions. A fresh
// grant has its own unique ID and still needs ordinary source authorization.
export function rosterFingerprints(org:string,actors:readonly Identity[]){
  const roster=actors.filter(a=>a.orgId===org&&a.active);
  requireThat(new Set(roster.map(a=>a.deviceId)).size===roster.length,'RECOVERY_REQUIRED',409);
  return roster.map(member).sort();
}

export function recoveryPolicy(value:unknown):asserts value is RecoveryPolicy{
  requireThat(object(value)&&value.version===1&&hash(value.witness)&&hashes(value.roster)&&hashes(value.retired),
    'RECOVERY_REQUIRED',409);
}

export function policyPin(org:string,epoch:string,policy:RecoveryPolicy|null){
  return digest(['fixture-recovery-authority.v1',org,epoch,policy]);
}

export function withdrawalPin(pin:string,withdrawn:unknown):string{
  requireThat(object(withdrawn)&&hashes(withdrawn.members)&&hashes(withdrawn.grants),'RECOVERY_REQUIRED',409);
  return digest(['fixture-recovery-withdrawals.v1',pin,withdrawn]);
}

export function remainingRoster(policy:RecoveryPolicy,withdrawn:Withdrawals){
  const removed=new Set(withdrawn.members);
  const remaining=policy.roster.filter(id=>!removed.has(id));
  requireThat(remaining.length+removed.size===policy.roster.length,'RECOVERY_REQUIRED',409);
  return remaining;
}

// Only the trusted issuer configuration can remove access. An unbound
// process must supply explicit disablement, never infer it from a partial
// roster. Once bound, removal from that same roster is also a withdrawal.
export function checkRoster(org:string,policy:RecoveryPolicy,withdrawn:Withdrawals,
  actors:readonly Identity[],bound:boolean,previous:readonly string[]):Withdrawals|undefined{
  const local=actors.filter(a=>a.orgId===org);
  const missing=new Set(remainingRoster(policy,withdrawn));
  for(const id of rosterFingerprints(org,local))requireThat(missing.delete(id),'RECOVERY_REQUIRED',409);
  if(!bound&&missing.size){
    const disabled=new Set(local.filter(a=>a.active===false).map(member));
    for(const id of missing)requireThat(disabled.has(id),'RECOVERY_REQUIRED',409);
  }
  const blocked=new Set([...policy.retired,...withdrawn.grants]);
  const retired=new Set<string>();
  const live=new Set<string>();
  for(const actor of local)for(const g of actor.grants??[]){
    const id=grantKey(org,g.id);
    if(g.active===false||g.upstream===false){
      if(!blocked.has(id))retired.add(id);
    }else if(actor.active)live.add(id);
  }
  // An issuer may drop the grant entirely instead of leaving a tombstone.
  // Only a binding that actually saw that grant may infer its removal.
  for(const id of previous)if(!live.has(id)&&!blocked.has(id))retired.add(id);
  for(const id of live)requireThat(!blocked.has(id)&&!retired.has(id),'RECOVERY_REQUIRED',409);
  if(missing.size||retired.size)return {members:[...withdrawn.members,...missing].sort(),grants:[...withdrawn.grants,...retired].sort()};
}
