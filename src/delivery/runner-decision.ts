import {digest,type Data} from '../contracts.ts';
import {runnerPreparation} from '../isolation/preparation.ts';
import type {assessCheckEvidence,CheckTrial} from './check-evidence.ts';

type Origin={previousDeliveryId:string;previousRevision:string;assessmentDigest:string};
type Report=ReturnType<typeof assessCheckEvidence>;

// The attempt ledger describes only what its observers supplied. A claimed
// result cannot stand in for a baseline, an independent check or a retest.
export function runnerDecision(
  input:Data,reconcile:boolean,scope:string[],current:CheckTrial,report:Report,evidenceFileIds:string[],
  assessmentDigest:string,origin?:Origin,review?:Data
):Data{
  const {deliveryId,revision,policy,manifestDigest}=current.manifest;
  const retest=report.reportTargets.find(target=>target.stage==='retest')?.checks??[];
  const recipe=origin&&{previousDeliveryId:origin.previousDeliveryId,previousRevision:origin.previousRevision,
    assessmentDigest:origin.assessmentDigest,retest};
  const packet=runnerPreparation(input,current.manifest,current.exact,scope,deliveryId,revision,reconcile,recipe);
  const active=report.observations.filter(row=>row.trial==='current');
  const shared={...packet,retryAllowed:false,manifestDigest,reportTargets:report.reportTargets,evidenceFileIds,
    ...(origin&&{previousDeliveryId:origin.previousDeliveryId}),requiredSteps:active.length,
    withinBudget:active.length<=policy.maxSteps};
  const budget={action:'review_budget',message:'These retests exceed the original step limit. Review the policy and prepare a new comparison.'};
  if(!reconcile)return {...shared,next:shared.withinBudget?
    {action:'reconcile_attempt',message:'Compare the supplied attempt and check receipts for this packet. No worker will be started.'}:budget};

  const {attempt,observations,reportedStatus,packetDigest}=packet;
  const {attemptId,epoch,requestedAt}=attempt;
  const selected=active.filter(row=>row.observedAt!==undefined);
  const committed:Data[]=observations.filter((row:Data)=>row.kind==='effectCommitted');
  // Transitioning from reserved to unknown or cancelled does not change the
  // identity of the attempt. A changed epoch or request time does.
  const expectedResultDigest=selected.length?digest(['delivery.supplied-result.v1',packetDigest,
    attemptId,epoch,requestedAt,assessmentDigest]):undefined;
  const result=(resultStatus:string,next:Data)=>({...shared,resultStatus,next,assessmentDigest,
    ...(expectedResultDigest&&{expectedResultDigest}),gaps:report.gaps});
  if(reportedStatus==='conflict')return result('conflict',{action:'resolve_conflict',
    message:'Compare the conflicting receipts for this attempt. Keep the original request and do not retry it.'});
  if(reportedStatus==='reported_no_effect')return result('no_effect',{action:'inspect_no_effect',
    message:'The supplied records report no effect. Inspect the denial or final fence before interpreting other evidence.'});
  if(reportedStatus!=='reported_committed')return result('unreported',{action:'reconcile_attempt',
    message:'Recover the receipt or final fence for this same attempt. Keep its ID, epoch and request time. Do not retry.'});
  if(!expectedResultDigest)return result('evidence_required',{action:'collect_reports',
    message:'Select the saved check reports for this attempt before comparing its reported result.'});
  if(committed.some(row=>row.resultDigest!==expectedResultDigest))return result('mismatch',{action:'check_result',
    message:'The reported digest differs from the selected evidence. Compare the attempt, report revisions and delivery before continuing.'});
  const latest=Math.max(...selected.map(row=>row.observedAt!));
  if(requestedAt<current.createdAt||selected.some(row=>row.observedAt!<requestedAt)||
     committed.some(row=>row.observedAt<latest)||
     report.observations.some(row=>row.trial==='original'&&row.observedAt!==undefined&&row.observedAt>current.preparedAt))
    return result('outside_attempt',{action:'check_result',
      message:'Check report times against the delivery revision, attempt start, repair and reported completion.'});
  if(!shared.withinBudget)return result('matched',budget);
  const pending=report.observations.filter(row=>!['passed','failed'].includes(row.outcome))
    .map(({trial,stage,checkId,outcome})=>({trial,stage,checkId,outcome}));
  if(pending.length)return result('matched',{action:'collect_reports',pending,
    message:'Complete the missing, stale or unavailable reports and compare the result again.'});
  const base={deliveryId,expectedRevision:revision,expectedTaskRevision:current.exact.taskRevision};
  const failures=active.filter(row=>row.stage!=='baseline'&&row.outcome==='failed');
  // Each current failure contributes one assessment gap. Any additional
  // gap concerns the comparison itself, such as a changed test definition.
  if(report.gaps.length!==failures.length)return result('matched',{action:'inspect_evidence',
    message:'Resolve the comparison gaps before reviewing a repair or a test result.'});
  if(failures.length){
    if(origin)return result('matched',{action:'repair_exhausted',
      message:'The repaired change still has a reported failure. Inspect the evidence and start a separate comparison.'});
    // Repair retains this exact policy. Check its candidate, independent
    // and repeated failures before recommending an infeasible successor.
    const repairSteps=policy.checks.length+policy.withheld.length+failures.length;
    if(repairSteps>policy.maxSteps)return result('matched',{...budget,repairSteps});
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
