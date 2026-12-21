// Controlled service-to-service intake. No worker, host identity, external
// provider or device grant is inherited by an enrolled service principal.
import {randomUUID} from 'node:crypto';
import {authorized,binding,digest,fields,requireThat,role,validId,type Data,type Identity} from './team-access.ts';
import type {Project,State} from './team-state.ts';

type Lease={leaseId:string;sourceId:string;selector:string;issuer:string;recipient:string;issuerProof:string;
  serviceProof:string;expiresAt:number;incarnation:string;investigator?:{identity:string;proof:string}};
export type IntakeReading={artifactId:string;releaseArtifactId:string;metric:'duration_ms'|'error_count'|'queue_depth';
  value:number;limit:number;observedAt:number;releaseObservedAt?:number};
type Citation={kind:'release'|'metric';id:string;revision:string};
type Attempt={id:string;worker:string;startedAt:number;expiresAt:number};
type Investigation={version:1|2;incarnation:string;revision:string;evidencePin?:string;status:'queued'|'running'|'complete'|'blocked';attempts:number;
  attempt?:Attempt;publishedAt?:number;citations?:Citation[];reason?:'evidence_unavailable'|'evidence_stale'|'attempts_exhausted'|'authorization_ended'};
type Event={eventId:string;sourceId:string;sequence:number;hash:string;receivedAt:number;leaseId:string;reading?:IntakeReading;
  investigation?:Investigation;gap:boolean};
export type IntakeRef={version:1;sourceId:string;eventId:string};
type IntakeAssignmentRef=IntakeRef&{leaseId:string};
type ReportReceipts=Record<string,{hash:string;expiresAt:number}>;
// Legacy board readers can return assignment rows directly, so keep restricted references here.
export type IntakeState={subscriptions:Record<string,Lease>;events:Event[];watermarks:Record<string,number>;
  investigationReceipts?:Record<string,string>;reportReceipts?:ReportReceipts;
  assignmentRefs?:Record<string,IntakeAssignmentRef>};
export type InvestigationRef={orgId:string;projectId:string;sourceId:string;eventId:string;evidenceRevision:string};
export type InvestigationClaim=InvestigationRef&{attemptId:string;receivedAt:number;evidencePin:string};
type EvidencePin=(ref:InvestigationRef)=>string|undefined;
type Observed={reading:IntakeReading;citations:Citation[]};

// The delivery knows the revision but cannot supply this pin. Include
// both citation IDs and all projected fields in the commitment.
export function investigationPin({orgId,projectId,sourceId,eventId,evidenceRevision}:InvestigationRef,observed:Observed){
  return digest(['fixture-investigation.v2',orgId,projectId,sourceId,eventId,evidenceRevision,observed]);
}
const fresh=():IntakeState=>({subscriptions:{},events:[],watermarks:{}});
const hour=3_600_000;
const freshnessMs=300_000, attemptMs=15_000, maxAttempts=3, maxInvestigationReceipts=1024;
export const investigationRevision=(value:unknown):value is string=>typeof value==='string'&&/^[1-9]\d{0,17}$/.test(value);
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
export const intakeTime=(v:unknown):v is number=>integer(v,1,8_640_000_000_000_000);
const freshAt=(observed:unknown,at:number):observed is number=>
  intakeTime(at)&&intakeTime(observed)&&observed<=at&&at-observed<=freshnessMs;
const isAdmin=(a:Identity,p:Project)=>!a.serviceKind&&(a.principalId===p.admin||role(a,p.projectId,'admin'));

function validActor(actors:Identity[],org:string,key:string,now:number){
  const roster=actors.filter(a=>a.orgId===org&&binding(a)===key);
  if(roster.length!==1)return;
  try{authorized(roster[0],now);return roster[0]}catch{return}
}
function grant(a:Identity,p:Project,sourceId:string,operation:string,now:number){
  const rows=(a.grants??[]).filter(g=>g.projectId===p.projectId&&g.source==='fixture-event'&&g.resource===sourceId&&
    g.operation===operation&&g.purpose==='synthetic-triage'&&g.destination==='team-board');
  // Unknown/ambiguous upstream state cannot authorize a service job.
  if(rows.length!==1)return;
  const g=rows[0];
  if(validId(g.id)&&g.active===true&&g.upstream===true&&Number.isSafeInteger(g.expiresAt)&&g.expiresAt>now&&
    typeof g.revision==='string'&&/^[1-9]\d{0,17}$/.test(g.revision))return g;
}
function proof(a:Identity,g:NonNullable<ReturnType<typeof grant>>){
  return digest([binding(a),a.credentialVersion,a.policyVersion,a.visibilityVersion,g]);
}
function validLease(s:State,p:Project,l:Lease,actors:Identity[],now:number){
  if(p.state!=='active'||l.incarnation!==s.incarnation||l.expiresAt<=now)return;
  const issuer=validActor(actors,s.orgId,l.issuer,now),service=validActor(actors,s.orgId,l.recipient,now);
  if(!issuer||!isAdmin(issuer,p)||!service||service.serviceKind!=='fixture-intake'||service.principalId===issuer.principalId)return;
  const admission=grant(issuer,p,l.sourceId,'subscription.enroll',now),delivery=grant(service,p,l.sourceId,'event.deliver',now);
  if(!admission||!delivery||proof(issuer,admission)!==l.issuerProof||
    (l.investigator?'queue-v1:':'')+proof(service,delivery)!==l.serviceProof)return;
  let expiresAt=Math.min(l.expiresAt,issuer.expiresAt,service.expiresAt,admission.expiresAt,delivery.expiresAt);
  if(l.investigator){
    const reader=validActor(actors,s.orgId,l.investigator.identity,now);
    if(!reader||reader.serviceKind!=='fixture-intake'||reader.principalId===issuer.principalId||reader.principalId===service.principalId)return;
    const evidence=grant(reader,p,l.sourceId,'investigation.read',now);
    if(!evidence||proof(reader,evidence)!==l.investigator.proof)return;
    expiresAt=Math.min(expiresAt,reader.expiresAt,evidence.expiresAt);
  }
  return expiresAt;
}
function currentProject(s:State,id:string){
  const p=s.projects[id];
  requireThat(p?.state==='active','NOT_AVAILABLE',404);
  return p;
}
function forget(i:IntakeState,sourceId:string){
  delete i.subscriptions[sourceId];
  for(const event of i.events){
    if(event.sourceId!==sourceId)continue;
    delete event.reading;
    if(event.investigation){
      event.investigation.status='blocked';
      event.investigation.reason='authorization_ended';
      delete event.investigation.attempt;
      delete event.investigation.publishedAt;
      delete event.investigation.citations;
      delete event.investigation.evidencePin;
    }
  }
}
function eventKey({sourceId,eventId,leaseId}:Pick<Event,'sourceId'|'eventId'|'leaseId'>){
  return [sourceId,eventId,leaseId].join('/');
}
const receiptKey=(sourceId:string,eventId:string)=>digest([sourceId,eventId]);
function blockInvestigation(e:Event,job:Investigation,reason:NonNullable<Investigation['reason']>){
  job.status='blocked';
  job.reason=reason;
  delete job.attempt;
  delete job.citations;
  delete job.publishedAt;
  delete e.reading;
  return 'blocked' as const;
}
function settlePending(e:Event,job:Investigation,now:number){
  if(job.status!=='queued'&&job.status!=='running')return;
  if(job.status==='running'&&job.attempt&&job.attempt.expiresAt>now)return;
  // An expired attempt loses its fence even when no local worker can take
  // over. Never reconstruct a missing commitment from this replica's input.
  if(job.version!==2||typeof job.evidencePin!=='string'||!/^[a-f0-9]{64}$/.test(job.evidencePin)||
    !integer(job.attempts,job.status==='running'?1:0,maxAttempts)||
    (job.status==='running'?!intakeTime(job.attempt?.expiresAt):job.attempt!==undefined))
    return blockInvestigation(e,job,'evidence_unavailable');
  if(job.attempts>=maxAttempts)return blockInvestigation(e,job,'attempts_exhausted');
  // Both receipt and publication must be fresh against the same metric.
  // Even an observation at the exact receipt time is too old beyond this.
  if(now-e.receivedAt>freshnessMs)return blockInvestigation(e,job,'evidence_stale');
  if(job.status==='running'){
    delete job.attempt;
    job.status='queued';
  }
  return 'queued' as const;
}
export function sweepIntake(s:State,now:number,actors:Identity[]){
  if(!intakeTime(now))return false;
  let blocked=false;
  for(const [key,receipt] of Object.entries(s.receipts)){
    if(receipt.value.sourceClass==='fixture-intake'&&receipt.at<=now-hour)delete s.receipts[key];
  }
  for(const [id,board] of Object.entries(s.boards??{})){
    const intake=board.intake;
    if(!intake)continue;
    const p=s.projects[id];
    for(const l of Object.values(intake.subscriptions))if(!p||!validLease(s,p,l,actors,now))forget(intake,l.sourceId);
    // Direct reports keep a digest for one extra hour after expiring. The
    // rolling 128-event cap bounds this second window too. After that the
    // original reading is far outside the five-minute admission window.
    const reports:ReportReceipts=intake.reportReceipts??{};
    for(const [key,receipt] of Object.entries(reports))if(receipt.expiresAt<=now)delete reports[key];
    for(const e of intake.events){
      if(e.investigation&&settlePending(e,e.investigation,now)==='blocked')blocked=true;
      const expiresAt=e.receivedAt+2*hour;
      if(!e.investigation&&e.receivedAt<=now-hour&&expiresAt>now){
        reports[receiptKey(e.sourceId,e.eventId)]={hash:e.hash,expiresAt};
      }
    }
    if(Object.keys(reports).length)intake.reportReceipts=reports;
    else delete intake.reportReceipts;
    intake.events=intake.events.filter(e=>e.receivedAt>now-hour);
    if(intake.assignmentRefs){
      const current=new Set(intake.events.filter(e=>intake.subscriptions[e.sourceId]?.leaseId===e.leaseId).map(eventKey));
      for(const [taskId,ref] of Object.entries(intake.assignmentRefs)){
        if(ref.version!==1||!current.has(eventKey(ref)))delete intake.assignmentRefs[taskId];
      }
      if(!Object.keys(intake.assignmentRefs).length)delete intake.assignmentRefs;
    }
    for(const source of Object.keys(intake.watermarks)){
      if(!intake.subscriptions[source]&&!intake.events.some(e=>e.sourceId===source))delete intake.watermarks[source];
    }
  }
  return blocked;
}

function canReadIntake(a:Identity,p:Project){
  return !a.serviceKind&&(role(a,p.projectId,'view')||p.admin===a.principalId);
}
function eventAccess(s:State,p:Project,a:Identity,i:IntakeState,e:Event,actors:Identity[],now:number){
  const l=i.subscriptions[e.sourceId];
  if(!l||l.leaseId!==e.leaseId||!intakeTime(now)||!integer(e.receivedAt,1,now)||now>=e.receivedAt+hour||
    (e.investigation?e.investigation.incarnation!==s.incarnation:!e.reading))return;
  const job=e.investigation,published=job?.publishedAt;
  // Historical results are checked against the evidence retained at
  // publication, never a newly configured fixture with the same IDs.
  if(job&&job.version!==1){
    if(job.version!==2)return;
    if(job.status==='complete'){
      if(!e.reading||!job.citations||!job.evidencePin||job.evidencePin!==investigationPin({
        orgId:s.orgId,projectId:p.projectId,sourceId:e.sourceId,eventId:e.eventId,evidenceRevision:job.revision
      },{reading:e.reading,citations:job.citations}))return;
    }
  }
  // A board can show dated reports until the lease ends. Validate the
  // original evidence window, including after a restart or clock rollback.
  if(e.reading){
    const {observedAt,releaseObservedAt}=e.reading;
    if(!freshAt(observedAt,e.receivedAt))return;
    if(published!==undefined||releaseObservedAt!==undefined){
      if(!integer(published,e.receivedAt,now)||!freshAt(observedAt,published)||!integer(releaseObservedAt,1,observedAt))return;
    }
  }
  const leaseExpiry=validLease(s,p,l,actors,now),permission=grant(a,p,e.sourceId,'brief.read',now);
  if(leaseExpiry&&permission)return {permission,expiresAt:Math.min(permission.expiresAt,leaseExpiry,e.receivedAt+hour)};
}

export function linkIntakeAssignment(s:State,p:Project,a:Identity,taskId:string,input:unknown,actors:Identity[],now:number){
  fields(input,['version','sourceId','eventId']);
  const {version,sourceId,eventId}=input;
  requireThat(version===1&&validId(sourceId)&&validId(eventId));
  const i=s.boards?.[p.projectId]?.intake;
  const event=i?.events.find(e=>e.sourceId===sourceId&&e.eventId===eventId);
  requireThat(isAdmin(a,p)&&canReadIntake(a,p)&&i&&event&&eventAccess(s,p,a,i,event,actors,now),'NOT_AVAILABLE',404);
  const refs=i.assignmentRefs??={};
  requireThat(!refs[taskId]&&!Object.values(refs).some(ref=>eventKey(ref)===eventKey(event)),'REVISION_CONFLICT',409);
  refs[taskId]={version,sourceId,eventId,leaseId:event.leaseId};
}

export function intakeProjection(s:State,p:Project,a:Identity,actors:Identity[],now:number){
  const briefs:Data[]=[],investigations:Data[]=[];
  const admission:string[]=[];
  const assignmentRefs=new Map<string,IntakeRef>();
  let expiresAt=a.expiresAt;
  const i=s.boards?.[p.projectId]?.intake;
  if(!i||!canReadIntake(a,p))return {briefs,investigations,assignmentRefs,expiresAt,admission};
  const linkedTasks=new Map<string,string>();
  for(const [taskId,ref] of Object.entries(i.assignmentRefs??{}))if(ref.version===1)linkedTasks.set(eventKey(ref),taskId);
  for(const e of i.events){
    const access=eventAccess(s,p,a,i,e,actors,now);
    if(!access)continue;
    expiresAt=Math.min(expiresAt,access.expiresAt);
    // A replacement attempt can still look "running". Bind review to the
    // actual attempt, enrollment and reader grant without exposing their IDs.
    admission.push(digest([eventKey(e),e.hash,e.investigation?.attempt?.id??null,proof(a,access.permission)]));
    const taskId=linkedTasks.get(eventKey(e));
    if(taskId)assignmentRefs.set(taskId,{version:1,sourceId:e.sourceId,eventId:e.eventId});
    const {reading:r,investigation}=e;
    if(investigation){
      const attemptExpiry=investigation.attempt?.expiresAt;
      const status=investigation.status==='running'&&attemptExpiry!==undefined&&attemptExpiry<=now?
        investigation.attempts<maxAttempts?'queued':'blocked':investigation.status;
      if(status==='running'&&attemptExpiry!==undefined)expiresAt=Math.min(expiresAt,attemptExpiry);
      if(status==='queued')expiresAt=Math.min(expiresAt,e.receivedAt+freshnessMs+1);
      investigations.push({eventId:e.eventId,sourceId:e.sourceId,status,
        ...(status==='blocked'?{reason:investigation.reason??'attempts_exhausted'}:{})});
      if(investigation.status!=='complete'||!investigation.citations)continue;
    }
    if(!r)continue;
    const sameArtifact=r.artifactId===r.releaseArtifactId;
    briefs.push({eventId:e.eventId,sourceId:e.sourceId,sequence:e.sequence,observedAt:r.observedAt,gap:e.gap,
      artifactId:r.artifactId,releaseArtifactId:r.releaseArtifactId,metric:r.metric,value:r.value,limit:r.limit,
      ...(investigation&&r.releaseObservedAt!==undefined&&{releaseObservedAt:r.releaseObservedAt,releaseContext:'historical'}),
      status:!sameArtifact?'unrelated_artifact':r.value>r.limit?'reported_above_limit':'reported_within_limit',
      basis:investigation?'synthetic_investigation':'synthetic_report',effects:[],
      ...(investigation?{citations:investigation.citations}:{})});
  }
  return {briefs:briefs.reverse(),investigations:investigations.reverse(),assignmentRefs,expiresAt,admission};
}
function reading(input:unknown,now:number):IntakeReading{
  fields(input,['artifactId','releaseArtifactId','observedAt','metric','value','limit']);
  const {artifactId,releaseArtifactId,observedAt,metric,value,limit}=input;
  requireThat(validId(artifactId)&&validId(releaseArtifactId)&&freshAt(observedAt,now)&&
    (metric==='duration_ms'||metric==='error_count'||metric==='queue_depth')&&integer(value,0,1_000_000_000)&&integer(limit,0,1_000_000_000));
  return {artifactId,releaseArtifactId,observedAt,metric,value,limit};
}
export function serviceIntake(s:State,a:Identity,projectId:string,op:string,input:Data,now:number,actors:Identity[],
  investigationEnabled=false,pinFor?:EvidencePin):Data{
  requireThat(intakeTime(now),'NOT_AVAILABLE',503);
  const p=currentProject(s,projectId),sourceId=input.sourceId;
  requireThat(validId(sourceId));
  const board=s.boards?.[projectId];
  const i=board?.intake??fresh(),l=i.subscriptions[sourceId];
  const enroll=grant(a,p,sourceId,'subscription.enroll',now);
  const manager=!!enroll&&isAdmin(a,p);
  const service=a.serviceKind==='fixture-intake'&&!!grant(a,p,sourceId,'event.deliver',now);
  requireThat(manager||service,'NOT_AVAILABLE',404);
  if(op==='intake/status'){
    fields(input,['sourceId']);
    requireThat(manager||!!l&&binding(a)===l.recipient,'NOT_AVAILABLE',404);
    return l?{status:'enrolled',sourceId,leaseId:l.leaseId,selector:l.selector,expiresAt:l.expiresAt,
      ...(l.investigator?{investigation:true}:{})}:{status:'inactive',sourceId};
  }
  if(op==='intake/enroll'){
    fields(input,['sourceId','selector','deviceId','expiresAt','previousLeaseId','investigatorDeviceId']);
    requireThat(manager&&enroll,'ACCESS_DENIED',403);
    const {selector,deviceId,expiresAt,previousLeaseId}=input;
    requireThat(validId(selector)&&validId(deviceId)&&integer(expiresAt,now+1,now+hour));
    requireThat((l?.leaseId??null)===previousLeaseId,'REVISION_CONFLICT',409);
    const roster=actors.filter(other=>other.orgId===s.orgId&&other.deviceId===deviceId);
    requireThat(roster.length===1,'NOT_AVAILABLE',404);
    const owner=validActor(actors,s.orgId,binding(roster[0]),now);
    requireThat(owner?.serviceKind==='fixture-intake'&&owner.principalId!==a.principalId,'NOT_AVAILABLE',404);
    const deliver=grant(owner,p,sourceId,'event.deliver',now);
    requireThat(deliver,'ACCESS_DENIED',403);
    let investigator:Lease['investigator'];
    let investigationExpiresAt=expiresAt;
    if(input.investigatorDeviceId!==undefined){
      requireThat(investigationEnabled&&validId(input.investigatorDeviceId),'NOT_AVAILABLE',404);
      const readers=actors.filter(other=>other.orgId===s.orgId&&other.deviceId===input.investigatorDeviceId);
      requireThat(readers.length===1,'NOT_AVAILABLE',404);
      const reader=validActor(actors,s.orgId,binding(readers[0]),now);
      requireThat(reader?.serviceKind==='fixture-intake'&&reader.principalId!==a.principalId&&
        reader.principalId!==owner.principalId,'ACCESS_DENIED',403);
      const evidence=grant(reader,p,sourceId,'investigation.read',now);
      requireThat(evidence,'ACCESS_DENIED',403);
      investigator={identity:binding(reader),proof:proof(reader,evidence)};
      investigationExpiresAt=Math.min(reader.expiresAt,evidence.expiresAt);
    }
    requireThat(l||Object.keys(i.subscriptions).length<32,'TOO_LARGE',413);
    if(l)forget(i,sourceId);
    const newLease:Lease={sourceId,leaseId:randomUUID(),selector,issuer:binding(a),recipient:binding(owner),issuerProof:proof(a,enroll),
      // Older binaries fail closed on a queue-enabled lease.
      serviceProof:(investigator?'queue-v1:':'')+proof(owner,deliver),
      expiresAt:Math.min(expiresAt,a.expiresAt,owner.expiresAt,enroll.expiresAt,deliver.expiresAt,investigationExpiresAt),incarnation:s.incarnation,
      ...(investigator?{investigator}:{})};
    i.subscriptions[sourceId]=newLease;
    const boards=s.boards??={};
    const dest=boards[projectId]??={revision:'0',tasks:{},knowledge:{},audit:[],withdrawn:{},intake:i};
    dest.intake=i;
    return {status:'enrolled',sourceId,leaseId:newLease.leaseId,expiresAt:newLease.expiresAt};
  }
  requireThat(l&&validLease(s,p,l,actors,now)&&input.leaseId===l.leaseId,'NOT_AVAILABLE',404);
  if(op==='intake/withdraw'){
    fields(input,['sourceId','leaseId']);
    requireThat(manager,'ACCESS_DENIED',403);
    forget(i,sourceId);
    return {status:'withdrawn',sourceId};
  }
  requireThat(op==='intake/deliver'&&service&&binding(a)===l.recipient,'NOT_AVAILABLE',404);
  fields(input,['sourceId','leaseId','selector','eventId','sequence',l.investigator?'evidenceRevision':'reading']);
  const {selector,eventId,sequence}=input;
  requireThat(selector===l.selector&&validId(eventId)&&integer(sequence,1,Number.MAX_SAFE_INTEGER));
  let evidenceRevision:string|null=null;
  if(l.investigator){
    const value=input.evidenceRevision;
    requireThat(investigationEnabled&&investigationRevision(value),'NOT_AVAILABLE',404);
    evidenceRevision=value;
  }
  const hash=evidenceRevision!==null?digest(['queue-v1',selector,eventId,sequence,evidenceRevision]):
    digest([selector,eventId,sequence,input.reading]);
  const key=receiptKey(sourceId,eventId);
  const prior=i.investigationReceipts?.[key]??i.reportReceipts?.[key]?.hash??
    i.events.find(e=>e.sourceId===sourceId&&e.eventId===eventId)?.hash;
  if(prior!==undefined){
    requireThat(prior===hash,'DELIVERY_CONFLICT',409);
    return {status:'duplicate',eventId};
  }
  const previous=i.watermarks[sourceId]??0;
  requireThat(sequence>previous,'STALE_SEQUENCE',409);
  requireThat(i.events.length<128&&i.events.filter(e=>e.sourceId===sourceId&&e.receivedAt>now-60000).length<12,'RATE_LIMIT',429);
  const event:Event={sourceId,leaseId:l.leaseId,eventId,hash,sequence,receivedAt:now,gap:sequence!==previous+1};
  if(evidenceRevision!==null){
    // Queue notices have no observation time to bound their replay window.
    const receipts=i.investigationReceipts??={};
    requireThat(Object.keys(receipts).length<maxInvestigationReceipts,'TOO_LARGE',413);
    receipts[key]=hash;
    // No fixture observation is returned to the delivering service. A
    // missing commitment cannot be supplied retroactively on a restart.
    const evidencePin=pinFor?.({orgId:s.orgId,projectId,sourceId,eventId,evidenceRevision});
    event.investigation={version:2,incarnation:s.incarnation,revision:evidenceRevision,status:'queued',attempts:0,
      ...(evidencePin&&{evidencePin})};
  }else event.reading=reading(input.reading,now);
  i.events.push(event);
  i.watermarks[sourceId]=sequence;
  return {status:'received',eventId,...(event.investigation?{investigation:'queued'}:{})};
}

function authorizedJob(s:State,p:Project,i:IntakeState,e:Event,actors:Identity[],now:number){
  const lease=i.subscriptions[e.sourceId],job=e.investigation;
  if(!lease?.investigator||lease.leaseId!==e.leaseId||!job||
    job.incarnation!==s.incarnation||!intakeTime(now)||!integer(e.receivedAt,1,now)||now>=e.receivedAt+hour)return;
  const expiresAt=validLease(s,p,lease,actors,now);
  if(expiresAt)return {job,expiresAt:Math.min(expiresAt,e.receivedAt+hour)};
}

export function claimInvestigation(s:State,worker:string,actors:Identity[],now:number,pinFor:EvidencePin):InvestigationClaim|undefined{
  for(const [projectId,board] of Object.entries(s.boards??{})){
    const p=s.projects[projectId],i=board.intake;
    if(!p||!i)continue;
    for(const event of i.events){
      const candidate=authorizedJob(s,p,i,event,actors,now);
      if(!candidate)continue;
      const {job,expiresAt}=candidate;
      if(settlePending(event,job,now)!=='queued'||!job.evidencePin)continue;
      const ref={orgId:s.orgId,projectId,sourceId:event.sourceId,eventId:event.eventId,evidenceRevision:job.revision};
      // A missing or different local fixture says nothing about peers. Skip
      // this row without taking an attempt or delaying later matching work.
      if(pinFor(ref)!==job.evidencePin)continue;
      const attempt={id:randomUUID(),worker,startedAt:now,expiresAt:Math.min(expiresAt,now+attemptMs)};
      job.attempts++;
      job.status='running';
      job.attempt=attempt;
      return {...ref,evidencePin:job.evidencePin,attemptId:attempt.id,receivedAt:event.receivedAt};
    }
  }
}

function currentAttempt(s:State,claim:InvestigationClaim,worker:string,actors:Identity[],now:number){
  if(s.orgId!==claim.orgId)return;
  const p=s.projects[claim.projectId],i=s.boards?.[claim.projectId]?.intake;
  if(!p||!i)return;
  const event=i.events.find(e=>e.sourceId===claim.sourceId&&e.eventId===claim.eventId);
  if(!event||event.receivedAt!==claim.receivedAt)return;
  const context=authorizedJob(s,p,i,event,actors,now),job=context?.job,attempt=job?.attempt;
  if(!job||!attempt||job.version!==2||!job.evidencePin||job.evidencePin!==claim.evidencePin||
     job.status!=='running'||job.revision!==claim.evidenceRevision||attempt.id!==claim.attemptId||
     attempt.worker!==worker||!integer(attempt.startedAt,event.receivedAt,now)||
     !integer(attempt.expiresAt,now+1,attempt.startedAt+attemptMs))return;
  return {event,job};
}

export function checkInvestigation(s:State,claim:InvestigationClaim,worker:string,actors:Identity[],now:number){
  return !!currentAttempt(s,claim,worker,actors,now);
}

export function finishInvestigation(s:State,claim:InvestigationClaim,worker:string,actors:Identity[],now:number,evidence?:Observed){
  const attempt=currentAttempt(s,claim,worker,actors,now);
  if(!attempt)return 'stale';
  const {event,job}=attempt;
  if(!evidence||investigationPin(claim,evidence)!==claim.evidencePin)return blockInvestigation(event,job,'evidence_unavailable');
  // A queued notice or replacement attempt cannot refresh an old metric.
  // The earlier release is historical context, never a second live signal.
  if(!freshAt(evidence.reading.observedAt,event.receivedAt)||!freshAt(evidence.reading.observedAt,now)||
    !integer(evidence.reading.releaseObservedAt,1,evidence.reading.observedAt)){
    return blockInvestigation(event,job,'evidence_stale');
  }
  delete job.attempt;
  event.reading=evidence.reading;
  job.publishedAt=now;
  job.citations=evidence.citations;
  job.status='complete';
  return 'complete';
}
