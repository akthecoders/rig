// Public verification only. Synthetic keys do not identify an installation.
// The shipped program has no operator trust roots and no runtime override.
import {createPublicKey,verify} from 'node:crypto';
import {canonical,digest,fields,requireThat,validId,type Identity} from './team-access.ts';

export type FailoverRoot={installationId:string;operatorSpki:string;reviewerSpki:string};
export type FailoverAuthorization={installationId:string;operatorSignature:string;reviewerSignature:string;
  current:(requestDigest:string)=>boolean};
export type PendingFailover={version:1;approval:string;incarnation:string;stateDigest:string;status:'absent'|'installed'};
export type Action='install'|PendingFailover;
export type Role='operator'|'reviewer';
const roots:readonly FailoverRoot[]=Object.freeze([]);
const permits=new WeakMap<object,string>();
export function requireDisposableBuild(){
  requireThat(roots.length===0,'UNKNOWN_AUTHORITY',409);
}

export function request(approval:string,action:Action,installationId:string){
  requireThat(validId(installationId)&&/^[a-f0-9]{64}$/.test(approval),'UNKNOWN_AUTHORITY',409);
  if(action!=='install'){
    fields(action,['version','approval','incarnation','stateDigest','status']);
    requireThat(action.version===1&&action.approval===approval&&validId(action.incarnation)&&
      /^[a-f0-9]{64}$/.test(action.stateDigest)&&(action.status==='absent'||action.status==='installed'),
      'UNKNOWN_AUTHORITY',409);
  }
  return digest(['rig.controlled.failover.v1',roots.length?'installed':'disposable',installationId,approval,action]);
}
export function signingBytes(approval:string,action:Action,role:Role,installationId:string){
  requireThat(role==='operator'||role==='reviewer','UNKNOWN_AUTHORITY',409);
  return Buffer.from(canonical(['rig.controlled.sign.v1',role,request(approval,action,installationId)]));
}
function subject(approval:string,actors:Identity[]){
  return digest([approval,actors.map(digest).sort()]);
}
export function provisioned(permit:object,approval:string,actors:Identity[]){
  return permits.get(permit)===subject(approval,actors);
}
export function verifyFailover(approval:string,actors:Identity[],action:Action,authority:FailoverAuthorization,
  fixtureRoot?:FailoverRoot){
  const {installationId,operatorSignature,reviewerSignature,current}=authority;
  if(fixtureRoot)requireDisposableBuild();
  else requireThat(roots.filter(r=>r.installationId===installationId).length===1,'UNKNOWN_AUTHORITY',409);
  const root=fixtureRoot??roots.find(r=>r.installationId===installationId);
  requireThat(root&&root.installationId===installationId&&root.operatorSpki!==root.reviewerSpki&&
    typeof current==='function','UNKNOWN_AUTHORITY',409);
  const pin=request(approval,action,installationId);
  try{
    for(const role of ['operator','reviewer'] as const){
      const spki=role==='operator'?root.operatorSpki:root.reviewerSpki;
      const signature=role==='operator'?operatorSignature:reviewerSignature;
      requireThat(typeof spki==='string'&&spki.length===60&&typeof signature==='string'&&signature.length===88);
      const key=createPublicKey({key:Buffer.from(spki,'base64'),format:'der',type:'spki'});
      const bytes=Buffer.from(signature,'base64');
      requireThat(key.asymmetricKeyType==='ed25519'&&key.export({format:'der',type:'spki'}).toString('base64')===spki&&
        bytes.length===64&&bytes.toString('base64')===signature&&
        verify(null,signingBytes(approval,action,role,installationId),key,bytes));
    }
  }catch{requireThat(false,'UNKNOWN_AUTHORITY',409)}
  const permit=Object.freeze({
    issuer:digest([fixtureRoot?'disposable':'installed',installationId,root.operatorSpki,root.reviewerSpki]),
    live(){requireThat(current(pin)===true,'UNKNOWN_AUTHORITY',409)}
  });
  permit.live();
  if(action==='install')permits.set(permit,subject(approval,actors));
  return permit;
}
