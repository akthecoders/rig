import {randomUUID} from 'node:crypto';
import {authorized,authorizeSource,binding,bytesDigest,canonical,Denied,digest,fields,requireThat,role,validId,type Data,type Identity} from './team-access.ts';
import {bump,cursor,stamped,versions,type Action,type State} from './team-state.ts';
import type {FixtureLedger,Intent,Proof} from './ledger.ts';
import type {Rotation} from './recovery-authority.ts';

type Phase='queued'|'preparing'|'failed'|'waiting_review'|'approved'|'rejected'|'stale'|'dispatching'|'needs_reconciliation'|'cancelled'|'complete';
type Lease={attemptId:string;generation:string;leaseUntil:number;deadline:number;stamp:string};
type Proposal={id:string;attemptId:string;manifest:Data;digest:string;delivery:Record<string,number>;pages:string[]};
type Approval={id:string;reviewer:string;stamp:string;expires:number;consumed:boolean};
type PrepareRecovery={version:1;maxAttempts:2|3;attempts:number;expiresAt:number;originStamp:string;
  state:'enrolled'|'awaiting_recovery'|'requeued'|'preparing'|'closed';worker?:string;workerStamp?:string};
export type Job={taskId:string;projectId:string;workItemId:string;assignee:string;principal:string;targetId:string;inputDigest:string;
  requires:string[];phase:Phase;revision:string;generation:string;created:number;updated:number;lease?:Lease;
  prepareRecovery?:PrepareRecovery;staged?:{proposalId:string;count:number;chunks:Record<string,string>};proposal?:Proposal;approval?:Approval;actionId?:string};
export type Mapping={tenant:string;accountId:string;baseRef:string;checkoutGeneration:string;bindingRevision:string;
  revision:string;checksPass:boolean;evidenceRevision:string};
export type RunContext={ledger:FixtureLedger;lookup:(key:string)=>Identity|undefined;mapping:Mapping;brokerInstanceId:string};
const status=(j:Job)=>({projectId:j.projectId,taskId:j.taskId,revision:j.revision,phase:j.phase,
  ...(j.prepareRecovery?{prepareRecovery:{version:1,state:j.prepareRecovery.state,attempts:j.prepareRecovery.attempts,
    maxAttempts:j.prepareRecovery.maxAttempts,expiresAt:j.prepareRecovery.expiresAt}}:{}),
  updatedAt:new Date(j.updated).toISOString(),...(j.proposal?{proposalId:j.proposal.id}:{}),...(j.actionId?{actionId:j.actionId}:{})});
const preparer=(j:Job)=>j.prepareRecovery?.worker??j.assignee;
function livePreparer(s:State,j:Job,actor:Identity|undefined,stamp:string|undefined,now:number){
  return !!actor&&!actor.serviceKind&&actor.active&&actor.expiresAt>now&&actor.orgId===s.orgId&&
    actor.principalId===j.principal&&role(actor,j.projectId,'view')&&role(actor,j.projectId,'prepare')&&stamp===digest(stamped(s,actor));
}
function move(s:State,j:Job,phase:Phase,now:number){
  j.phase=phase;j.revision=bump(j.revision);j.updated=now;
  if(phase!=='preparing')delete j.staged;
  if(phase!=='preparing'&&phase!=='dispatching')delete j.lease;
  s.runEvents.push({eventVersion:1,...status(j)});
}
function interrupt(s:State,j:Job,now:number){
  if(j.prepareRecovery?.state==='awaiting_recovery'){
    j.prepareRecovery.state='closed';move(s,j,'cancelled',now);return;
  }
  if(j.prepareRecovery)j.prepareRecovery.state='closed';
  if(j.phase==='dispatching'&&j.actionId){
    const action=s.actions[j.actionId];
    action.state='needs_reconciliation';action.revision=bump(action.revision);
    move(s,j,'needs_reconciliation',now);
  }else if(!['complete','failed','cancelled','needs_reconciliation'].includes(j.phase))move(s,j,'cancelled',now);
}
export function cancelProject(s:State,projectId:string,now:number){
  for(const job of Object.values(s.jobs))if(job.projectId===projectId)interrupt(s,job,now);
}
function approvalValid(s:State,j:Job,c:RunContext,now:number){
  const approval=j.approval,reviewer=approval&&c.lookup(approval.reviewer);
  return approval&&reviewer?.active&&reviewer.expiresAt>now&&approval.expires>now&&role(reviewer,j.projectId,'review')&&
    role(reviewer,j.projectId,'view')&&approval.stamp===digest(stamped(s,reviewer));
}
export function sweep(s:State,now:number,c:RunContext){
  for(const [key,v] of Object.entries(s.cursors))if(v.expires<=now)delete s.cursors[key];
  for(const j of Object.values(s.jobs)){
    const a=c.lookup(j.assignee);
    const policy=j.prepareRecovery,worker=policy?.worker?c.lookup(policy.worker):a;
    const originValid=!!policy&&livePreparer(s,j,a,policy.originStamp,now);
    const workerValid=!policy?.worker||livePreparer(s,j,worker,policy.workerStamp,now);
    const leaseActor=j.phase==='preparing'?worker:a;
    const lost=!a?.active||a.expiresAt<=now||!role(a,j.projectId,'view')||
      !!j.lease&&(!leaseActor||j.lease.stamp!==digest(stamped(s,leaseActor))||j.lease.leaseUntil<=now||j.lease.deadline<=now);
    if(policy&&!policy.worker&&policy.state==='enrolled'&&(!originValid||now>=policy.expiresAt)){
      policy.state='closed';move(s,j,j.phase,now);
    }
    if(policy&&(policy.state==='requeued'||policy.state==='awaiting_recovery')&&
      (!originValid||!workerValid||now>=policy.expiresAt)){
      policy.state='closed';move(s,j,'failed',now);
    }
    if(j.phase==='preparing'&&(lost||!worker||!role(worker,j.projectId,'prepare')||!workerValid||policy?.worker&&!originValid)){
      if(policy)policy.state=policy.state!=='closed'&&originValid&&workerValid&&j.lease&&leaseActor&&j.lease.stamp===digest(stamped(s,leaseActor))&&
        now>=j.lease.leaseUntil&&now<policy.expiresAt&&policy.attempts<policy.maxAttempts?'awaiting_recovery':'closed';
      move(s,j,'failed',now);
    }
    // Keep observed source, grant, target or mapping drift sticky. Merely
    // returning to a previous value cannot revive an inspected proposal.
    if(j.phase==='waiting_review'||j.phase==='approved'){
      if(lost||!a||!role(a,j.projectId,'prepare')||j.phase==='approved'&&!approvalValid(s,j,c,now)){
        move(s,j,'stale',now);
      }else{
        try{currentManifest(s,j,c,now);}
        catch(error){if(!(error instanceof Denied))throw error;move(s,j,'stale',now);}
      }
    }
    if(j.phase==='dispatching'&&(lost||policy?.worker&&(!originValid||!workerValid)||!j.actionId||s.actions[j.actionId].item.brokerInstanceId!==c.brokerInstanceId||
       !approvalValid(s,j,c,now)||!a||!role(a,j.projectId,'dispatch')))interrupt(s,j,now);
  }
}
function lease(s:State,j:Job,a:Identity,now:number,deadline:number):Lease{
  j.generation=bump(j.generation);
  const limit=Math.min(deadline,a.expiresAt);
  return j.lease={attemptId:randomUUID(),generation:j.generation,stamp:digest(stamped(s,a)),leaseUntil:Math.min(now+30000,limit),deadline:limit};
}
function exactLease(j:Job,input:Data,now:number){
  const l=j.lease;
  requireThat(l&&l.attemptId===input.attemptId&&l.generation===input.generation&&now<l.deadline&&now<l.leaseUntil,'STALE_LEASE',409);
  return l;
}
function authority(s:State,j:Job,c:RunContext,now:number){
  const actor=c.lookup(j.assignee);
  requireThat(actor&&actor.orgId===s.orgId&&role(actor,j.projectId,'dispatch'),'ACCESS_DENIED',403);
  authorized(actor,now);
  const grant=authorizeSource(actor,now,{projectId:j.projectId,source:'ledger',resource:j.targetId,operation:'fixture.record',
    purpose:'synthetic-review',destination:'fixture-ledger'});
  return {actor,grant};
}
function manifest(s:State,j:Job,c:RunContext,now:number,proposalId:string,attemptId:string,pages:string[]){
  const {actor,grant}=authority(s,j,c,now),m=c.mapping;
  const policy=j.prepareRecovery,worker=policy?.worker?c.lookup(policy.worker):undefined;
  let recoveredPreparation:Data|undefined;
  if(policy?.worker){
    requireThat(worker&&livePreparer(s,j,actor,policy.originStamp,now)&&
      livePreparer(s,j,worker,policy.workerStamp,now)&&role(worker,j.projectId,'dispatch'),'STALE_APPROVAL',409);
    const permission=authorizeSource(worker,now,{projectId:j.projectId,source:'ledger',resource:j.targetId,
      operation:'fixture.record',purpose:'synthetic-review',destination:'fixture-ledger'});
    recoveredPreparation={version:1,deviceId:worker.deviceId,principalId:worker.principalId,...stamped(s,worker),
      grantId:permission.id,grantRevision:permission.revision};
  }
  requireThat(m.checksPass===true&&[m.tenant,m.accountId,m.baseRef,m.evidenceRevision,m.checkoutGeneration,m.bindingRevision,m.revision]
    .every(value=>typeof value==='string'&&value.trim()),'CHECKS_INCOMPLETE',409);
  const targetKey='fixture-origin/'+m.tenant+'/ledger/lab';
  const request={manifestVersion:2,accountId:m.accountId,targetKey,expectedTargetVersion:c.ledger.version(targetKey),
    operation:'fixture.record',argumentsDigest:digest({entry:'reviewed',ledger:'fixture-ledger'}),
    artifactDigest:bytesDigest(Buffer.concat(pages.map(p=>Buffer.from(p,'base64'))))};
  return {...request,requestDigest:digest(request),orgId:s.orgId,projectId:j.projectId,taskId:j.taskId,proposalId,
    prepareAttemptId:attemptId,deviceId:actor.deviceId,principalId:actor.principalId,...stamped(s,actor),
    ...(recoveredPreparation?{recoveredPreparation}:{}),
    targetId:j.targetId,inputDigest:j.inputDigest,checkoutGeneration:m.checkoutGeneration,baseRef:m.baseRef,
    bindingId:'ledger-binding',bindingRevision:m.bindingRevision,grants:[{grantId:grant.id,grantRevision:grant.revision}],
    capabilityId:'ledger.record',mappingVersion:m.revision,environment:'lab',allowedPaths:[],
    evidence:[{id:'synthetic-complete-checks',revision:m.evidenceRevision}]};
}
function currentManifest(s:State,j:Job,c:RunContext,now:number){
  const p=j.proposal;
  requireThat(p,'STALE_APPROVAL',409);
  const value=manifest(s,j,c,now,p.id,p.attemptId,p.pages);
  requireThat(digest(value)===p.digest,'STALE_APPROVAL',409);
  return value;
}
export function recheckDispatch(s:State,item:Intent,c:RunContext,now:number){
  const live=s.actions[item.actionId],job=s.jobs[item.taskId];
  if(!job||job.phase!=='dispatching'||live?.state!=='sending'||digest(live.item)!==digest(item))return false;
  try{
    const current=currentManifest(s,job,c,now);
    if(current.requestDigest===item.requestDigest&&approvalValid(s,job,c,now)&&now<item.deadline&&
      s.holds[item.targetKey]===item.actionId&&job.approval?.consumed)return true;
  }catch(e){if(!(e instanceof Denied))throw e;}
  interrupt(s,job,now);return false;
}
function actionStatus(action:Action){
  // A stored receipt remains restricted to a resolver after the hold closes.
  return {actionId:action.item.actionId,taskId:action.item.taskId,state:action.state,revision:action.revision};
}
function complete(s:State,action:Action,proof:Proof,now:number){
  const item=action.item,j=s.jobs[item.taskId];
  action.proof=proof;action.state=proof.outcome;action.revision=bump(action.revision);
  if(j?.actionId===item.actionId)move(s,j,proof.outcome==='applied'?'complete':'failed',now);
  if(s.holds[item.targetKey]===item.actionId){
    const pending=Object.values(s.actions).find(x=>x.item.targetKey===item.targetKey&&
      ['reserved','sending','needs_reconciliation'].includes(x.state));
    if(pending)s.holds[item.targetKey]=pending.item.actionId;
    else delete s.holds[item.targetKey];
  }
  return actionStatus(action);
}
export function reconcileRestored(s:State,ledger:FixtureLedger,watermark:number,now:number,expected?:Rotation){
  const {epoch,items,recoveryAuthority}=ledger.rotate(s.orgId,watermark,expected);
  s.incarnation=epoch;s.cursors={};s.receipts={};
  if(recoveryAuthority)s.recoveryAuthority=recoveryAuthority;
  for(const job of Object.values(s.jobs)){
    // A transfer was authorized in the previous incarnation. Require the
    // original assignee to resume it explicitly after the authority reset.
    const recovery=job.prepareRecovery?.state;
    const pendingTransfer=job.phase==='queued'&&recovery==='requeued'||
      job.phase==='failed'&&recovery==='awaiting_recovery';
    delete job.prepareRecovery;
    if(job.phase==='dispatching')interrupt(s,job,now);
    else if(pendingTransfer||['approved','preparing','waiting_review'].includes(job.phase))move(s,job,'stale',now);
  }
  for(const item of items){
    if(s.actions[item.actionId])continue;
    // Recovery can discover more than one unresolved action on the same target.
    // complete() transfers the hold until the last case is independently resolved.
    s.holds[item.targetKey]??=item.actionId;
    s.actions[item.actionId]={item,revision:'1',state:'needs_reconciliation'};
    const task=s.jobs[item.taskId];
    if(task){task.actionId=item.actionId;move(s,task,'needs_reconciliation',now);}
  }
}
function access(a:Identity,projectId:string,permission:'prepare'|'review'|'dispatch'|'resolve'){
  requireThat(role(a,projectId,permission),'ACCESS_DENIED',403);
}
export function runOperation(s:State,a:Identity,projectId:string,op:string,input:Data,now:number,c:RunContext):Data{
  const project=s.projects[projectId];
  const resolver=role(a,projectId,'resolve')&&['actions/resolve','actions/status','runs/list'].includes(op);
  requireThat((role(a,projectId,'view')&&project?.state==='active')||resolver,'NOT_AVAILABLE',404);
  const {taskId}=input;
  const group=Object.values(s.jobs).filter(j=>j.projectId===projectId);
  if(op==='runs/list'){
    fields(input,['phase','cursor','limit']);
    const limit=Number(input.limit??25);
    requireThat(Number.isInteger(limit)&&limit>=1&&limit<=100);
    const scope=digest({...stamped(s,a),projectId,phase:input.phase??'',limit});
    const prior=validId(input.cursor)?s.cursors[input.cursor]:undefined;
    requireThat(input.cursor===undefined||prior&&prior.principal===binding(a)&&prior.mode===op&&prior.scope===scope&&prior.expires>now,'RESYNC_REQUIRED',409);
    const rows=prior?.rows??(input.phase==='needs_reconciliation'&&resolver?
      Object.values(s.actions).filter(t=>t.item.projectId===projectId&&t.state==='needs_reconciliation').map(actionStatus):
      group.filter(j=>project?.state==='active'&&role(a,projectId,'view')&&(!input.phase||j.phase===input.phase))
        .sort((x,y)=>y.updated-x.updated||x.taskId.localeCompare(y.taskId)).map(status));
    const offset=prior?.offset??0,jobs=rows.slice(offset,offset+limit);
    return offset+limit>=rows.length?{jobs}:{jobs,nextCursor:cursor(s,{principal:binding(a),scope,mode:op,rows,
      offset:offset+limit,watermark:0,expires:prior?.expires??now+300000})};
  }
  if(op==='actions/status'||op==='actions/resolve'){
    const action=validId(input.actionId)?s.actions[input.actionId]:undefined;
    requireThat(action?.item.projectId===projectId,'NOT_AVAILABLE',404);
    const item=action.item;
    if(op==='actions/status'){
      fields(input,['actionId']);
      const proof=c.ledger.lookup(item);
      return {...actionStatus(action),...(resolver&&proof?{proof}:{})};
    }
    access(a,projectId,'resolve');
    fields(input,['actionId','expectedRevision','outcome','evidenceIds','reason']);
    requireThat(action.state==='needs_reconciliation'&&action.revision===input.expectedRevision,'REVISION_CONFLICT',409);
    const proof=c.ledger.lookup(item);
    requireThat(proof&&proof.outcome===input.outcome&&canonical([proof.evidenceId])===canonical(input.evidenceIds)&&
      typeof input.reason==='string'&&input.reason.trim()&&input.reason.length<=200,'EVIDENCE_REQUIRED',409);
    action.resolution={principal:a.principalId,reason:input.reason,at:now,priorRevision:action.revision};
    return {...complete(s,action,proof,now),proof};
  }
  if(op==='runs/submit'){
    access(a,projectId,'prepare');
    fields(input,['taskId','workItemId','targetId','inputDigest','requiresTaskIds','prepareRecovery']);
    requireThat(validId(taskId)&&validId(input.workItemId)&&input.targetId==='fixture-ledger'&&typeof input.inputDigest==='string'&&
      /^[a-f0-9]{64}$/.test(input.inputDigest)&&Array.isArray(input.requiresTaskIds)&&input.requiresTaskIds.length<=20);
    requireThat(!s.jobs[taskId]&&input.requiresTaskIds.every(id=>validId(id)&&s.jobs[id]?.projectId===projectId),'REVISION_CONFLICT',409);
    const j:Job={taskId,projectId,workItemId:input.workItemId,targetId:input.targetId,assignee:binding(a),principal:a.principalId,inputDigest:input.inputDigest,
      requires:input.requiresTaskIds,phase:'queued',revision:'0',generation:'0',created:now,updated:now};
    if(input.prepareRecovery!==undefined){
      const recovery=input.prepareRecovery;
      fields(recovery,['version','maxAttempts','seconds']);
      requireThat(recovery.version===1&&(recovery.maxAttempts===2||recovery.maxAttempts===3)&&
        typeof recovery.seconds==='number'&&Number.isInteger(recovery.seconds)&&recovery.seconds>=30&&recovery.seconds<=300);
      j.prepareRecovery={version:1,maxAttempts:recovery.maxAttempts,attempts:0,state:'enrolled',
        expiresAt:Math.min(a.expiresAt,now+recovery.seconds*1000),originStamp:digest(stamped(s,a))};
    }
    s.jobs[taskId]=j;move(s,j,'queued',now);
    return status(j);
  }
  if(op==='runs/claim'){
    access(a,projectId,'prepare');fields(input,[]);
    const busy=Object.values(s.jobs).filter(j=>j.phase==='preparing'&&j.principal===a.principalId);
    if(busy.length>=2||busy.some(j=>preparer(j)===binding(a)))return {job:null};
    const j=group.filter(j=>j.phase==='queued'&&preparer(j)===binding(a)&&j.requires.every(id=>s.jobs[id]?.phase==='complete'))
      .sort((x,y)=>x.created-y.created||x.taskId.localeCompare(y.taskId))[0];
    if(!j)return {job:null};
    const policy=j.prepareRecovery;
    if(policy){policy.attempts++;if(policy.worker)policy.state='preparing';}
    const deadline=policy?.worker?Math.min(now+300000,policy.expiresAt):now+300000;
    const l=lease(s,j,a,now,deadline);move(s,j,'preparing',now);
    return {...status(j),attemptId:l.attemptId,generation:l.generation,leaseUntil:l.leaseUntil,deadline:l.deadline};
  }
  const j=validId(taskId)?s.jobs[taskId]:undefined;
  requireThat(j?.projectId===projectId,'NOT_AVAILABLE',404);
  if(op==='runs/status'){fields(input,['taskId']);return status(j);}
  if(op==='runs/recover'){
    fields(input,['taskId','expectedRevision']);access(a,projectId,'prepare');
    const policy=j.prepareRecovery;
    requireThat(j.principal===a.principalId&&!a.serviceKind,'ACCESS_DENIED',403);
    requireThat(policy?.state==='awaiting_recovery'&&j.phase==='failed'&&j.revision===input.expectedRevision&&
      now<policy.expiresAt&&policy.attempts<policy.maxAttempts&&!j.proposal&&!j.approval&&!j.actionId&&
      livePreparer(s,j,c.lookup(j.assignee),policy.originStamp,now),'RECOVERY_UNAVAILABLE',409);
    // Only preparation transfers. The original device remains the assignee
    // and retains exclusive responsibility for reserve, send and manual resume.
    policy.worker=binding(a);policy.workerStamp=digest(stamped(s,a));policy.state='requeued';
    move(s,j,'queued',now);return status(j);
  }
  if(op==='runs/cancel'){
    fields(input,['taskId','expectedRevision']);
    requireThat(a.principalId===j.principal||role(a,projectId,'admin')||project.admin===a.principalId,'ACCESS_DENIED',403);
    requireThat(j.revision===input.expectedRevision,'REVISION_CONFLICT',409);interrupt(s,j,now);return status(j);
  }
  if(op==='reviews/get'||op==='reviews/decide'){
    access(a,projectId,'review');
    const p=j.proposal;
    requireThat(p&&p.id===input.proposalId&&j.phase==='waiting_review'&&j.principal!==a.principalId,'STALE_APPROVAL',409);
    const reviewKey=digest([binding(a),stamped(s,a)]);
    currentManifest(s,j,c,now);
    if(op==='reviews/get'){
      fields(input,['taskId','proposalId','index']);
      const index=input.index===undefined?0:input.index;
      requireThat(typeof index==='number'&&Number.isInteger(index)&&index>=0&&index<p.pages.length&&
        index<=(p.delivery[reviewKey]??0),'INVALID_PAGE',409);
      p.delivery[reviewKey]=Math.max(index+1,p.delivery[reviewKey]??0);
      return {manifest:p.manifest,manifestDigest:p.digest,arguments:{entry:'reviewed',ledger:'fixture-ledger'},
        index,count:p.pages.length,bytes:p.pages[index],checks:'complete',coverage:'synthetic-target-only'};
    }
    fields(input,['taskId','proposalId','expectedRevision','manifestDigest','decision','confirmed']);
    requireThat(j.revision===input.expectedRevision&&p.digest===input.manifestDigest&&input.confirmed===true&&
      p.delivery[reviewKey]===p.pages.length,'STALE_APPROVAL',409);
    requireThat(input.decision==='approve'||input.decision==='reject');
    if(input.decision==='reject'){move(s,j,'rejected',now);return status(j);}
    j.approval={id:randomUUID(),reviewer:binding(a),stamp:digest(stamped(s,a)),expires:Math.min(a.expiresAt,now+900000),consumed:false};
    move(s,j,'approved',now);return {...status(j),approvalId:j.approval.id};
  }
  if(op==='runs/resume'){
    requireThat(j.assignee===binding(a),'STALE_LEASE',409);
    access(a,projectId,'prepare');fields(input,['taskId','expectedRevision','inputDigest']);
    requireThat(['failed','stale','rejected'].includes(j.phase)&&j.revision===input.expectedRevision,'REVISION_CONFLICT',409);
    requireThat(typeof input.inputDigest==='string'&&/^[0-9a-f]{64}$/.test(input.inputDigest));
    j.inputDigest=input.inputDigest;delete j.approval;delete j.proposal;delete j.actionId;delete j.prepareRecovery;
    move(s,j,'queued',now);return status(j);
  }
  const attempt=['taskId','attemptId','generation'];
  if(op.startsWith('runs/')){
    requireThat(preparer(j)===binding(a),'STALE_LEASE',409);
    access(a,projectId,'prepare');
    requireThat(j.phase==='preparing','STALE_LEASE',409);
    const l=exactLease(j,input,now);
    if(op==='runs/heartbeat'){
      fields(input,attempt);l.leaseUntil=Math.min(l.deadline,now+30000);return {leaseUntil:l.leaseUntil};
    }
    if(op==='runs/fail'){fields(input,attempt);if(j.prepareRecovery)j.prepareRecovery.state='closed';move(s,j,'failed',now);return status(j);}
    const {proposalId}=input;
    requireThat(validId(proposalId));
    if(op==='runs/chunk'){
      fields(input,[...attempt,'proposalId','index','count','bytes','digest']);
      const {bytes,index,count}=input;
      requireThat(typeof bytes==='string'&&typeof index==='number'&&typeof count==='number'&&Number.isInteger(index)&&
        Number.isInteger(count)&&count>0&&count<=64&&index>=0&&index<count);
      const data=Buffer.from(bytes,'base64');
      requireThat(data.length>0&&data.length<=131072&&data.toString('base64')===bytes&&bytesDigest(data)===input.digest);
      j.staged??={proposalId,count,chunks:{}};
      requireThat(j.staged.proposalId===proposalId&&j.staged.count===count&&
        (!j.staged.chunks[index]||j.staged.chunks[index]===bytes),'REVISION_CONFLICT',409);
      j.staged.chunks[index]=bytes;return {index};
    }
    requireThat(op==='runs/publish','NOT_AVAILABLE',404);
    fields(input,[...attempt,'proposalId','artifactDigest']);
    const stage=j.staged;
    requireThat(stage&&stage.proposalId===proposalId&&Object.keys(stage.chunks).length===stage.count,'INCOMPLETE_ARTIFACT',409);
    const pages=Array.from({length:stage.count},(_,i)=>stage.chunks[i]);
    const data=manifest(s,j,c,now,proposalId,l.attemptId,pages);
    requireThat(data.artifactDigest===input.artifactDigest,'INCOMPLETE_ARTIFACT',409);
    j.proposal={id:proposalId,attemptId:l.attemptId,manifest:data,digest:digest(data),pages,delivery:{}};
    if(j.prepareRecovery)j.prepareRecovery.state='closed';
    move(s,j,'waiting_review',now);return {...status(j),manifestDigest:j.proposal.digest};
  }
  requireThat(j.assignee===binding(a),'STALE_LEASE',409);
  access(a,projectId,'dispatch');
  if(op==='actions/reserve'){
    fields(input,['taskId','expectedRevision','approvalId','proposalId','manifestDigest','actionId']);
    const approval=j.approval;
    requireThat(approval&&approvalValid(s,j,c,now)&&!approval.consumed&&j.phase==='approved'&&j.proposal&&
      j.revision===input.expectedRevision&&approval.id===input.approvalId&&input.proposalId===j.proposal.id&&
      input.manifestDigest===j.proposal.digest,'STALE_APPROVAL',409);
    const m=currentManifest(s,j,c,now),grant=authority(s,j,c,now).grant;
    requireThat(!s.holds[m.targetKey],'TARGET_BUSY',409);
    const {actionId}=input;requireThat(validId(actionId)&&!s.actions[actionId]);
    const l=lease(s,j,a,now,Math.min(now+30000,approval.expires,grant.expiresAt));
    const item:Intent={orgId:s.orgId,projectId,taskId:j.taskId,attemptId:l.attemptId,generation:l.generation,actionId,
      brokerInstanceId:c.brokerInstanceId,incarnation:s.incarnation,targetKey:m.targetKey,expectedTargetVersion:m.expectedTargetVersion,
      deadline:l.deadline,requestDigest:m.requestDigest,manifestDigest:j.proposal.digest};
    s.actions[actionId]={item,state:'reserved',revision:'1'};approval.consumed=true;j.actionId=actionId;
    s.holds[m.targetKey]=actionId;move(s,j,'dispatching',now);
    return {...actionStatus(s.actions[actionId]),attemptId:l.attemptId,generation:l.generation,brokerInstanceId:c.brokerInstanceId};
  }
  fields(input,[...attempt,'actionId','brokerInstanceId','expectedRevision']);
  const action=j.actionId?s.actions[j.actionId]:undefined;
  requireThat(action&&j.phase==='dispatching'&&action.item.actionId===input.actionId&&action.revision===input.expectedRevision&&
    input.brokerInstanceId===c.brokerInstanceId&&action.item.brokerInstanceId===c.brokerInstanceId,'STALE_LEASE',409);
  exactLease(j,input,now);
  if(op==='actions/uncertain'){interrupt(s,j,now);return actionStatus(action);}
  if(op==='actions/receipt'){
    const proof=c.ledger.lookup(action.item);requireThat(proof&&action.state==='sending','OUTCOME_UNKNOWN',409);
    return complete(s,action,proof,now);
  }
  requireThat(op==='actions/begin'&&action.state==='reserved'&&approvalValid(s,j,c,now),'STALE_APPROVAL',409);
  currentManifest(s,j,c,now);
  action.state='sending';action.revision=bump(action.revision);
  return actionStatus(action);
}
