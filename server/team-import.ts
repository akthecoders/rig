// Offline migration verifier. The controller supplies a frozen v1 snapshot, a
// separately verified mapping and independent outcomes. No fixture credentials,
// source paths, lease owners or task titles are used as identity evidence.
import {digest,requireThat,validId,validLabel} from './team-access.ts';

export type LegacySnapshot={
  writersStopped:boolean;
  heads:{owner_id:string;position:string}[];
  feed:{owner_id:string;position:string;event_id:string;project_id:string;kind:string;name:string}[];
  jobs:{owner_id:string;id:string;project_id:string;phase:string}[];
};
export type LegacyMap={owner:string;orgId:string;principalId:string;verified:boolean;projects:Record<string,string>};
export type LegacyProof={owner:string;jobId:string;targetKey:string;outcome:'applied'|'not_applied';evidenceId:string;
  verified:boolean;fenced:boolean;pending:boolean};
type ArchivedJob={owner:string;id:string;projectId:string;phase:string;target?:string;caseId:string};
type Audit={caseId:string;operator:string;revision:string;target:string;reason:string;evidenceId:string;outcome:string};
const key=(owner:string,id:string)=>digest([owner,id]);
const natural=(n:string)=>typeof n==='string'&&/^(0|[1-9]\d{0,18})$/.test(n)&&BigInt(n)<=9223372036854775807n;
export function verifyLegacy(snapshot:LegacySnapshot,mappings:LegacyMap[]){
  requireThat(snapshot.writersStopped===true,'WRITERS_ACTIVE',409);
  const map=new Map<string,LegacyMap>(),sequences=new Map<string,bigint>();
  for(const item of mappings){
    requireThat(!map.has(item.owner)&&item.verified===true&&validId(item.orgId)&&validId(item.principalId),'MAPPING_REQUIRED',409);
    map.set(item.owner,item);
  }
  for(const owner of snapshot.heads){
    requireThat(!sequences.has(owner.owner_id)&&natural(owner.position),'INVALID_HEAD',409);
    sequences.set(owner.owner_id,0n);
  }
  const projects=new Map<string,{projectId:string;orgId:string;admin:string;shareLabel:string;
    state:'active'|'archived';revision:'1'|'2';offline:false}>();
  const events=new Set<string>(),states=new Map<string,string>(),quarantined=new Set<string>(),mappedProjects=new Set<string>();
  const feed=[...snapshot.feed];
  requireThat(feed.every(e=>natural(e.position)),'INVALID_POSITION',409);
  feed.sort((x,y)=>x.owner_id.localeCompare(y.owner_id)||Number(BigInt(x.position)-BigInt(y.position)));
  for(const e of feed){
    const owner=e.owner_id,projectId=e.project_id,previous=sequences.get(owner);
    requireThat(previous!==undefined&&BigInt(e.position)===previous+1n,'FEED_GAP',409);
    sequences.set(owner,previous+1n);
    const event=key(owner,e.event_id),source=key(owner,projectId),prior=states.get(source);
    requireThat(validId(projectId)&&validId(e.event_id)&&!events.has(event),'INVALID_EVENT',409);
    requireThat(!prior&&e.kind==='project.registered'||prior==='project.registered'&&e.kind==='project.archived','ILLEGAL_TRANSITION',409);
    states.set(source,e.kind);events.add(event);
    const resolved=map.get(owner);
    if(!resolved||!validLabel(e.name)||quarantined.has(source)){
      quarantined.add(source);projects.delete(source);continue;
    }
    const scoped=key(resolved.orgId,projectId);
    if(!prior){
      requireThat(!mappedProjects.has(scoped),'PROJECT_COLLISION',409);
      mappedProjects.add(scoped);
      projects.set(source,{projectId,orgId:resolved.orgId,admin:resolved.principalId,shareLabel:e.name,
        revision:'1',state:'active',offline:false});
    }else{
      const p=projects.get(source)!;
      p.state='archived';p.revision='2';
    }
  }
  for(const h of snapshot.heads)requireThat(String(sequences.get(h.owner_id))===h.position,'HEAD_MISMATCH',409);
  const jobs=new Map<string,ArchivedJob>(),pending=new Map<string,ArchivedJob>(),audit=new Map<string,Audit>();
  for(const job of snapshot.jobs){
    const owner=job.owner_id,id=job.id,source=key(owner,job.project_id),caseId=key(owner,id);
    requireThat(validId(id)&&states.has(source)&&!jobs.has(caseId)&&
      ['queued','running','needs_reconciliation','complete','cancelled'].includes(job.phase),'INVALID_JOB',409);
    const target=projects.has(source)?map.get(owner)?.projects[job.project_id]:undefined;
    const entry={owner,id,projectId:job.project_id,phase:job.phase==='queued'?'frozen':job.phase,caseId,...target?{target}:{}};
    jobs.set(caseId,entry);
    if(['running','needs_reconciliation'].includes(job.phase))pending.set(caseId,entry);
  }
  const candidate={projects:[...projects.values()],jobs:[...jobs.values()],quarantined:[...quarantined],
    counts:{events:events.size,projects:states.size,jobs:jobs.size,unresolved:pending.size}};
  requireThat(candidate.projects.length+candidate.quarantined.length===states.size&&candidate.jobs.length===snapshot.jobs.length,
    'COUNT_MISMATCH',409);
  return {
    candidate:structuredClone(candidate),checksum:digest(candidate),
    pending:()=>structuredClone([...pending.values()]),
    audit:()=>structuredClone([...audit.values()]),
    canActivate:()=>!pending.size&&quarantined.size===0,
    canDispatch:(target:string)=>!!target&&![...pending.values()].some(j=>!j.target||j.target===target),
    resolve(caseId:string,operator:{principalId:string;legacyRecovery:boolean},reason:string,proof:LegacyProof){
      requireThat(operator.legacyRecovery===true&&validId(operator.principalId),'ACCESS_DENIED',403);
      const job=pending.get(caseId);requireThat(job,'REVISION_CONFLICT',409);
      requireThat(job.target&&job.target===proof.targetKey&&proof.owner===job.owner&&proof.jobId===job.id&&
        proof.verified===true&&proof.pending===false&&validId(proof.evidenceId)&&reason.trim()&&reason.length<=200&&
        (proof.outcome==='applied'||proof.outcome==='not_applied'&&proof.fenced===true),'EVIDENCE_REQUIRED',409);
      audit.set(caseId,{caseId,operator:operator.principalId,revision:'1',target:job.target,reason,
        evidenceId:proof.evidenceId,outcome:proof.outcome});
      pending.delete(caseId);
    }
  };
}
