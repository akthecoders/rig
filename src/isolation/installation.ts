// Fixed Node verification in a separately reviewed operator build only.
// There is no runtime trust store, key enrolment or development override.
// Neither the daemon's worker permission nor any caller can issue a root.
import {createPublicKey,verify} from 'node:crypto';
import {z} from 'zod';
import {canonical,decodeIntegerRecord,digest} from '../contracts.ts';
import {gateStatus,GUEST_IMAGE} from '../isolation.ts';
import type {Installation} from './approvals.ts';
import {reviewBuild} from './review-build.ts';
import {ensure,sha,supervisorDigest} from './supervisor-policy.ts';

type Root=Readonly<{installationId:string;epoch:number;ownerSpki:string;independentSpki:string}>;
const roots:readonly Root[]=Object.freeze([]);
// Read-only packaging diagnostics. Matching public pins does not attest a
// declaration, inspect the journal, or prove the current host boundary.
function uniqueRoot(id:string){
  const matches=roots.filter(r=>r.installationId===id);
  return matches.length===1?matches[0]:undefined;
}
export function reviewRoot(id?:string,epoch?:number,signers?:Pick<Root,'ownerSpki'|'independentSpki'>){
  if(!roots.length)return 'no-compiled-roots';
  if(id===undefined)return 'installation-required';
  const root=uniqueRoot(id);
  if(!root)return 'installation-unmatched';
  if(epoch===undefined)return 'installation-listed';
  if(root.epoch!==epoch)return 'epoch-unmatched';
  if(!signers)return 'signatures-required';
  return root.ownerSpki===signers.ownerSpki&&root.independentSpki===signers.independentSpki?
    'public-pins-match':'signers-unmatched';
}
export const fixedEngineApi='/v1.49';

// The two signers attest an external review of this *specific* execution
// profile. Neither the historical gate nor a signature measures isolation.
const profile=digest(['rig.fixed-node.v2',fixedEngineApi,GUEST_IMAGE,
  'private-volume-archive-roundtrip','non-tty-attach-and-output-cap','absolute-watchdog-and-clock',
  'no-host-mounts-network-secrets-or-control-socket','prelaunch-denial','two-concurrent-jobs',
  'cancellation-and-broker-loss','witnessed-cleanup']);
// Leave time for the bounded lookup (10s) and cleanup (15s) after a job
// runs out of time. Never extend the declaration itself.
const cleanupAllowance=30_000;
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const uuid=z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
const instant=z.number().int().positive();
const statement=z.strictObject({
  version:z.literal(2),profile:z.literal(profile),buildDigest:hash,installationId:uuid,projectId:uuid,anchor:hash,
  operatorKeyDigest:hash,reviewerKeyDigest:hash,endpoint:z.enum(['system-socket','docker-desktop-socket']),
  runtimeDigest:hash,supervisorDigest:hash,epoch:instant,reviewEvidenceDigest:hash,issuedAt:instant,expiresAt:instant
}).refine(s=>s.expiresAt-s.issuedAt>cleanupAllowance&&s.expiresAt-s.issuedAt<=900_000);
const signature=z.string().regex(/^[A-Za-z0-9+/]{86}==$/);
const envelope=z.strictObject({statement,ownerSignature:signature,independentSignature:signature});
export type FixedJobStatement=z.infer<typeof statement>;

export type ReviewSubject=Pick<Installation,'installationId'|'projectId'|'operatorKey'|'reviewerKey'|'runtimeDigest'|'endpoint'>;
export function fixedJobSubject(config:ReviewSubject,anchor:string){
  const key=(publicKey:Installation['operatorKey'])=>{
    ensure(publicKey.type==='public'&&publicKey.asymmetricKeyType==='ed25519');
    return sha(publicKey.export({format:'der',type:'spki'}));
  };
  const {installationId,projectId,runtimeDigest,endpoint}=config;
  return {version:2 as const,profile,buildDigest:reviewBuild().buildDigest,installationId,projectId,anchor,runtimeDigest,endpoint,
    operatorKeyDigest:key(config.operatorKey),reviewerKeyDigest:key(config.reviewerKey),supervisorDigest:supervisorDigest()};
}
export function fixedJobSigningBytes(input:FixedJobStatement,role:'owner'|'independent'){
  ensure(role==='owner'||role==='independent');
  return Buffer.from(canonical(['rig.fixed-node.admission.v2',role,statement.parse(input)]));
}

export const reviewControls=Object.freeze([
  'runtime','host_boundaries','guest_inputs','process_limits','prestart_refusal',
  'no_ambient_access','cancellation','cleanup','interruption','concurrent_isolation'
] as const);
const findings=z.strictObject({
  version:z.literal(1),subjectDigest:hash,epoch:instant,observedAt:instant,
  checks:z.array(z.strictObject({control:z.enum(reviewControls),result:z.literal('passed'),reportSha256:hash})).length(reviewControls.length)
});
// An inventory of independent claims, never an isolation measurement.
// The reviewer must independently inspect the bytes behind each digest.
export function reviewCommitment(manifest:unknown,subject:ReturnType<typeof fixedJobSubject>,epoch:number,issuedAt:number){
  const record=findings.parse(manifest);
  ensure(record.epoch===epoch&&record.subjectDigest===digest(subject)&&record.observedAt<=issuedAt&&
    new Set(record.checks.map(row=>row.control)).size===reviewControls.length);
  return digest(['rig.fixed-node.review.v1',record]);
}
export function installationPolicy(config:Installation,anchor:string){
  // A policy is never supplied to the supervisor by a caller. The signed
  // grant store constructs its own against its witnessed identity.
  const {declaration,declarationCurrent}=config;
  const root=uniqueRoot(config.installationId);
  if(!root||typeof declaration!=='string'||typeof declarationCurrent!=='function')return;
  try{
    ensure(declaration.length<=8192);
    const record=envelope.parse(decodeIntegerRecord(declaration));
    ensure(canonical(record)===declaration);
    const {epoch,issuedAt,expiresAt,reviewEvidenceDigest,...subject}=record.statement;
    ensure(epoch===root.epoch&&digest(subject)===digest(fixedJobSubject(config,anchor))&&
      reviewEvidenceDigest===reviewCommitment(config.reviewEvidence,subject,epoch,issuedAt));
    const keys=new Set([subject.operatorKeyDigest,subject.reviewerKeyDigest]);
    for(const role of ['owner','independent'] as const){
      const encoded=role==='owner'?root.ownerSpki:root.independentSpki;
      const key=createPublicKey({format:'der',type:'spki',key:Buffer.from(encoded,'base64')});
      const bytes=key.export({format:'der',type:'spki'});
      const signed=role==='owner'?record.ownerSignature:record.independentSignature;
      const sig=Buffer.from(signed,'base64');
      ensure(key.asymmetricKeyType==='ed25519'&&bytes.toString('base64')===encoded&&sig.toString('base64')===signed&&
        verify(null,fixedJobSigningBytes(record.statement,role),key,sig));
      keys.add(sha(bytes));
    }
    ensure(keys.size===4);
    const declarationDigest=digest(record);
    let wall=Date.now(),withdrawn=false;
    const deadline=performance.now()+expiresAt-wall;
    function current(){
      try{
        if(!withdrawn&&wall>=issuedAt&&Date.now()>=wall&&Date.now()<expiresAt&&performance.now()<deadline&&
          supervisorDigest()===subject.supervisorDigest&&gateStatus().state==='passed'&&
          declarationCurrent!(declarationDigest)===true){
          const now=Date.now();
          if(now>=wall&&now<expiresAt&&performance.now()<deadline){wall=now;return true}
        }
      }catch{/* No automatic reinstatement after loss of trust. */}
      withdrawn=true;
      return false;
    }
    return Object.freeze({declarationDigest,issuedAt,expiresAt:expiresAt-cleanupAllowance,current});
  }catch{return}
}
