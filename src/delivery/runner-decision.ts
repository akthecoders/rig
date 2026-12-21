import {digest,fail,type Data} from '../contracts.ts';
import {runnerPreparation} from '../isolation/preparation.ts';
import {lateOriginalReport,repairEvidenceConflict,repairSteps,type assessCheckEvidence,type CheckTrial} from './check-evidence.ts';
import {handoffObservation,portableResultRow,suppliedResultDigest} from './producer-result.ts';

type Origin={previousDeliveryId:string;previousRevision:string;assessmentDigest:string};
type Report=ReturnType<typeof assessCheckEvidence>;

function withHandoff(input:Data){
  if(input.handoff===undefined)return input;
  const {handoff,observations=[],...rest}=input;
  if(!Array.isArray(observations)||observations.length>16)fail(400,'Provide a bounded set of supplied rehearsal observations.');
  const row=handoffObservation(handoff,input.attempt,input.packetDigest);
  // Reopening a checkpoint with the same receipt must not create a new
  // observation, even when the checkpoint is full. Keep conflicting rows.
  const key=digest(row);
  return {...rest,observations:observations.some(entry=>digest(entry)===key)?observations:[...observations,row]};
}

// The attempt ledger describes only what its observers supplied. A claimed
// result cannot stand in for a baseline, an independent check or a retest.
export function runnerDecision(
  input:Data,reconcile:boolean,scope:string[],current:CheckTrial,report:Report,evidenceFileIds:string[],
  assessmentDigest:string,origin?:Origin,review?:Data,resultVersion:1|2=2
):Data{
  const {deliveryId,revision,policy,manifestDigest}=current.manifest;
  const retest=report.reportTargets.find(target=>target.stage==='retest')?.checks??[];
  const recipe=origin&&{previousDeliveryId:origin.previousDeliveryId,previousRevision:origin.previousRevision,
    assessmentDigest:origin.assessmentDigest,retest};
  const packet=runnerPreparation(reconcile?withHandoff(input):input,current.manifest,current.exact,scope,deliveryId,revision,reconcile,recipe);
  const active=report.observations.filter(row=>row.trial==='current');
  const producerPacket={schemaVersion:2,packetDigest:packet.packetDigest,deliveryId,revision,manifestDigest,
    bundleDigest:packet.bundleDigest,createdAt:current.createdAt,toolchain:policy.toolchain,
    checks:active.map(({stage,checkId})=>({stage,checkId,
      contentDigest:stage==='baseline'?current.exact.baseDigest:current.exact.headDigest}))};
  const shared={...packet,resultVersion,...(resultVersion===2?{producerPacket}:{legacyCheckpoint:true}),
    retryAllowed:false,manifestDigest,reportTargets:report.reportTargets,evidenceFileIds,
    ...(origin&&{previousDeliveryId:origin.previousDeliveryId}),requiredSteps:active.length,
    withinBudget:active.length<=policy.maxSteps};
  const budget={action:'review_budget',message:'These retests exceed the original step limit. Review the policy and prepare a new comparison.'};
  if(!reconcile)return {...shared,next:shared.withinBudget?
    {action:'reconcile_attempt',message:'Compare the supplied attempt and check receipts for this packet. No worker will be started.'}:budget};

  const {attempt,observations,reportedStatus,packetDigest}=packet;
  const {attemptId,epoch,requestedAt}=attempt;
  const selected=active.filter(row=>row.observedAt!==undefined);
  const committed:Data[]=observations.filter((row:Data)=>row.kind==='effectCommitted');
  const latest=Math.max(requestedAt,...selected.map(row=>row.observedAt!));
  const pending=report.observations.filter(row=>!['passed','failed'].includes(row.outcome))
    .map(({trial,stage,checkId,outcome})=>({trial,stage,checkId,outcome}));
  let expectedResultDigest:string|undefined;
  const result=(resultStatus:string,next:Data)=>({...shared,resultStatus,next,assessmentDigest,
    ...(expectedResultDigest&&{expectedResultDigest}),gaps:report.gaps});
  if(reportedStatus==='conflict')return result('conflict',{action:'resolve_conflict',
    message:'Compare the conflicting receipts for this attempt. Keep the original request and do not retry it.'});
  if(requestedAt<current.createdAt)return result('outside_attempt',{action:'check_result',
    message:'The reported attempt predates the reviewed delivery revision. Check the packet and attempt identity.'});
  if(reportedStatus==='reported_no_effect')return result('no_effect',{action:'inspect_no_effect',
    message:'The supplied records report no effect. Inspect the denial or final fence before interpreting other evidence.'});
  if(selected.some(row=>row.observedAt!<requestedAt||row.outcome==='stale')||
     committed.some(row=>row.observedAt<latest)||
     lateOriginalReport(report.observations,current.preparedAt))
    return result('outside_attempt',{action:'check_result',
      message:'Check report times against the delivery revision, attempt start, repair and reported completion.'});
  // Only the explicit, immutable v1 checkpoint path can compare a legacy
  // commitment. A v2 mismatch never triggers a second comparison under v1.
  if(resultVersion===1&&selected.length&&committed.length){
    expectedResultDigest=digest(['delivery.supplied-result.v1',packetDigest,attemptId,epoch,requestedAt,assessmentDigest]);
  }else if(resultVersion===2&&selected.length===active.length){
    expectedResultDigest=suppliedResultDigest(producerPacket,attempt,selected.map(portableResultRow),
      committed.length?Math.min(...committed.map(row=>row.observedAt)):latest);
  }
  if(reportedStatus!=='reported_committed')return result('unreported',{action:'reconcile_attempt',pending,
    message:'Recover the receipt or final fence for this same attempt. Keep its ID, epoch and request time. Do not retry.'});
  if(!expectedResultDigest)return result('evidence_required',{action:'collect_reports',pending,
    message:'Select every saved check report for this attempt before comparing its reported result.'});
  if(committed.some(row=>row.resultDigest!==expectedResultDigest))return result('mismatch',{action:'check_result',
    message:'The reported digest differs from the selected evidence. Compare the attempt, report revisions and delivery before continuing.'});
  if(!shared.withinBudget)return result('matched',budget);
  if(pending.length)return result('matched',{action:'collect_reports',pending,
    message:'Inspect unavailable or incomplete checks. A changed result needs a separate comparison. Do not retry this attempt.'});
  const base={deliveryId,expectedRevision:revision,expectedTaskRevision:current.exact.taskRevision};
  const failures=active.filter(row=>row.stage!=='baseline'&&row.outcome==='failed');
  // Each current failure contributes one assessment gap. Any additional
  // gap concerns the comparison itself, such as a changed test definition.
  if(report.gaps.length!==failures.length)return result('matched',{action:'inspect_evidence',
    message:repairEvidenceConflict(report.observations)??'Resolve the comparison gaps before reviewing a repair or a test result.'});
  if(failures.length){
    if(origin)return result('matched',{action:'repair_exhausted',
      message:'The repaired change still has a reported failure. Inspect the evidence and start a separate comparison.'});
    // Repair retains this exact policy. Check its candidate, independent
    // and repeated failures before recommending an infeasible successor.
    const steps=repairSteps(policy,failures.length);
    if(steps>policy.maxSteps)return result('matched',{...budget,repairSteps:steps});
    const repairs=failures.filter(row=>row.diagnostic).map(({receiptId})=>
      ({...base,policy,evidenceFileIds,assessmentDigest,receiptId}));
    return result('matched',repairs.length?{action:'review_repair',repairs,
      message:'Select one failed receipt and preview a private correction. A saved repair needs fresh candidate, independent and retest reports.'}:
      {action:'inspect_failure',message:'Inspect the reported failure. A private repair needs a diagnostic on the affected file and line.'});
  }
  return result('matched',review?{action:'review_checks',review:{...base,...review},
    message:'Inspect the patch and supplied checks together before recording a private review. No execution was verified.'}:
    {action:'inspect_review',message:'Reopen the delivery to inspect its existing review or refresh outdated attachments.'});
}
