import {digest,id,isRecord,only,type Data} from './contracts.ts';
import {directEndpoint,directTarget} from './direct/index.ts';
import {prometheusQuery,reviewedWindows,type PrometheusQuery,type PrometheusReading} from './direct/prometheus.ts';
import {lokiQuery,type LokiQuery} from './direct/loki.ts';
import {pagerEndpoint,pagerTarget,type PagerTarget} from './direct/pager.ts';
import {incidentInstant,millisecondsToNs} from './incident-time.ts';
import {actionsEndpoint,type ActionsTarget} from './direct/actions.ts';
import {branchPolicyEndpoint,type BranchPolicyTarget} from './direct/branch-policy.ts';
import {isGitObjectId} from './delivery/git-index.ts';
import {snapshotEvidenceId,snapshotRoute} from './snapshot-evidence.ts';

const metricUsage='/observe metric PORT METRIC SECONDS SERVICE ENVIRONMENT [LABEL=VALUE ...] [--compare]';
const logUsage='/observe log PORT CATEGORY SECONDS SERVICE ENVIRONMENT [LABEL=VALUE ...]';
const pagerUsage='/observe pager PORT SERVICE_ID INCIDENT_ID [INSTANCE]';
const pullUsage='/observe pull PORT DELIVERY_ID POLICY_FILE_ID PIPELINE_FILE_ID';
const branchUsage='/observe branch PORT DELIVERY_ID POLICY_FILE_ID PIPELINE_FILE_ID';
const actionsUsage='/observe actions PORT DELIVERY_ID POLICY_FILE_ID PIPELINE_FILE_ID';
export const observationHelp=[
  'Metrics      '+metricUsage,
  '             --compare compares the final reported values of two equal halves in one read.',
  'Loki count   '+logUsage,
  'PagerDuty    '+pagerUsage,
  'Pull request '+pullUsage,
  'Protection   '+branchUsage,
  'Actions run  '+actionsUsage,
  'One GET      Review the exact local request first. Next use /observe KIND confirm or /observe cancel.'
];

type Scope={projectId:string;contextId:string;workItemId:string;taskId:string;sessionId:string;kind:string};
type Call=(operation:string,input?:Data,signal?:AbortSignal)=>Promise<Data>;
type Say=(...parts:unknown[])=>void;
type DeliverySelection={fields:Data;fingerprint:string;endpoint:string};
type Selection=
  |{kind:'metric';query:PrometheusQuery;basis:string}
  |{kind:'log';query:LokiQuery;basis:string}
  |{kind:'pager';basis:string;fingerprint:string}
  |(DeliverySelection&{kind:'pull'})
  |(DeliverySelection&{kind:'branch';review:ReturnType<typeof reviewedBranch>})
  |(DeliverySelection&{kind:'actions';review:ReturnType<typeof reviewedActions>});
type Offer=Selection&{scope:string;token:string;expiresAt:number;start:number;until:number;deadline:number};
const capable={metric:'incidentMetrics.v1',log:'incidentLogs.v1',pager:'incidentPager.v1',
  pull:'deliveryReadback.v1',branch:'deliveryBranchReadback.v1',actions:'deliveryActionsReadback.v1'};
const hash=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const revision=(s:unknown)=>typeof s==='string'&&/^[1-9]\d{0,18}$/.test(s);
const clock=(n:number)=>Number.isSafeInteger(n)&&n>0&&n<=253402300799999;
const utc=(n:number)=>new Date(n).toISOString();
function valid(review:Offer){
  const now=Date.now();
  return now>=review.start&&now<review.until&&performance.now()<review.deadline;
}

class Guidance extends Error {}
function refuse():never{throw Error('Invalid observation.')}
function portOf(value:string){
  if(!/^[1-9]\d{3,4}$/.test(value)||Number(value)<1024||Number(value)>65535)
    throw new Guidance('Choose a local relay port from 1024 to 65535.');
  return Number(value);
}
function incidentTarget(kind:'metric'|'log',args:string[]){
  const [port,name,range,service,environment,...extra]=args;
  if(args.length<5||args.length>10||!['300','900','1800','3600'].includes(range))
    throw new Guidance(kind==='metric'?metricUsage:logUsage);
  const labels:Data={service,environment};
  for(const field of extra){
    const pair=/^(job|instance|namespace|region|cluster)=([^=]+)$/.exec(field);
    if(!pair||Object.hasOwn(labels,pair[1]))throw new Guidance('Use each optional label once. See /observe help.');
    labels[pair[1]]=pair[2];
  }
  const common={port:portOf(port),rangeSeconds:Number(range),labels};
  return kind==='metric'?prometheusQuery({...common,metric:name}).target:lokiQuery({...common,category:name}).target;
}
function incidentView(task:Data,at:Scope){
  const intake=task.incoming,view=intake?.investigation;
  if(task.taskId!==at.taskId||task.workItemId!==at.workItemId||intake?.sessionId!==at.sessionId||
    intake.kind!=='incident'||view?.version!==1||!hash(view.basis)||
    !['unknown','recent','conflict','historical'].includes(view.status))
    throw new Guidance('Reopen the original private intake and inspect /incident before choosing a reading.');
  return view;
}

// Match the saved file versions that were selected locally, including a
// draft that may have been created and discarded under the same file ID.
function evidence(files:Data[],fileId:string,kind:string,grant:Data,session:string){
  const rows=files.filter(row=>row.fileId===fileId);
  const file=rows[0];
  if(rows.length!==1||file.kind!==kind||file.hasDraft!==false||file.conflict!==false||file.changed!==false||
     !revision(file.revision)||!hash(file.baseDigest)||file.draftRevision!=='0'&&!revision(file.draftRevision))
    throw new Guidance('Select an unchanged policy decision and CI snapshot from /proposal-files.');
  return {fileId,source:{routeId:snapshotRoute,evidenceId:snapshotEvidenceId(file,session),
    revision:file.revision,grantId:grant.grantId,grantRevision:grant.grantRevision}};
}

// Never print arbitrary response fields, provider notices, or transport
// errors. These are the bounded coverage warnings from the daemon.
const coverage=new Set([
  'A single sample cannot establish a trend.',
  'The first sample is over 120 seconds after the start of the range.',
  'One interval between samples exceeds 120 seconds.',
  'No sample in the last 120 seconds of the selected range.',
  'Only the newest 24 samples are shown.'
]);
const unavailable=new Set([
  'The relay reported a query error.',
  'The response included provider notices. Readings are withheld.',
  'No series was reported for this selector.',
  'The selector returned multiple series. Choose a more specific label set.',
  'The metric or labels differ from the approved selector. Check every label, including instance and job.',
  'The series includes histograms. Scalar readings are unavailable.',
  'The selected series contains no samples in this window.',
  'The series includes a nonfinite reading.'
]);
function incidentReading(row:Data,offer:Offer&{kind:'metric'|'log'},started:number){
  only(row,'version basis expiresAt query reading');
  const {query,reading}=row;
  if(row.version!==1||row.basis!==offer.basis||row.expiresAt!==offer.expiresAt||
    !isRecord(query)||digest(query)!==digest(offer.query)||!isRecord(reading))refuse();
  const {version,observedAt,stamp}=reading;
  if(version!==1||!hash(stamp)||!clock(observedAt)||observedAt<started||observedAt>Date.now())refuse();
  return reading;
}
function metricLines(row:Data,offer:Offer&{kind:'metric'},started:number){
  const reading=incidentReading(row,offer,started);
  const {status,observedAt,points,omitted,gaps}=reading;
  if(!Array.isArray(points)||points.length>24||!Number.isInteger(omitted)||omitted<0||points.length+omitted>1024||
    omitted&&points.length!==24||!Array.isArray(gaps)||gaps.length>5||
    gaps.some(s=>typeof s!=='string'||!coverage.has(s)&&!/^[1-9]\d{0,3} intervals between samples exceed 120 seconds\.$/.test(s)))refuse();
  const lines=['Prometheus relay · observed '+utc(observedAt)+' · '+offer.query.expression];
  if(status==='unknown'){
    if(points.length||omitted||gaps.length||reading.windows!==undefined)refuse();
    const reason=unavailable.has(reading.reason)?reading.reason:'Check the exact labels, scalar samples and any relay notices.';
    return [...lines,'Reading unknown. '+reason];
  }
  if(status==='reported'?points.length<2||omitted||gaps.length:status!=='limited'||!points.length||!gaps.length)refuse();
  lines.push('Coverage '+status+' · '+points.length+' samples shown · '+omitted+' earlier samples omitted.',...gaps);
  let previous=offer.query.from;
  for(const point of points){
    if(!isRecord(point)||!clock(point.at)||point.at<=previous||point.at>offer.query.to||
      status==='reported'&&point.at-previous>120_000||typeof point.value!=='string'||point.value.length>64||
      !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(point.value)||!Number.isFinite(Number(point.value)))refuse();
    lines.push(utc(point.at)+' · '+point.value);
    previous=point.at;
  }
  if(status==='reported'&&offer.query.to-previous>120_000)refuse();
  const windows=reviewedWindows(offer.query,reading as PrometheusReading);
  if(windows){
    const {earlier,later,splitAt,direction}=windows;
    const summary=(label:string,from:number,to:number,row:typeof earlier)=>
      label+' ('+utc(from)+', '+utc(to)+'] · '+row.count+' samples · longest gap including edges '+row.maxGapMs+' ms'+
      (row.last?' · last '+row.last.value+' at '+utc(row.last.at):' · no sample');
    lines.push('Equal halves · all returned samples before the display limit',
      summary('Earlier',offer.query.from,splitAt,earlier),summary('Later',splitAt,offer.query.to,later),
      direction?'Later final value · '+direction+'. No rate or trend inferred.':
        windows.status==='unknown'?'Comparison unknown. A half has no samples.':
        'Comparison limited. Each half needs two samples and no gap over 120 seconds, including across the split.');
  }
  return [...lines,'Reported samples only. Units, cause and current service health remain unverified.'];
}

const logUnavailable=new Set([
  'The relay did not supply a successful count query.',
  'The response included provider notices. The count is withheld.',
  'No series was reported. The count is unknown.',
  'Multiple series were reported. Choose more specific labels.',
  'The reported labels differ from the reviewed selector.',
  'The count was evaluated outside the reviewed instant.'
]);
function logLines(row:Data,offer:Offer&{kind:'log'},started:number){
  const reading=incidentReading(row,offer,started);
  const {status,observedAt,stamp,reason,count}=reading;
  const common='version observedAt status reason stamp';
  only(reading,status==='reported'?common+' count':common);
  const lines=['Loki relay · observed '+utc(observedAt)+' · '+offer.query.expression,
    'Selected window · '+utc(offer.query.from)+' through '+utc(offer.query.to)];
  if(status==='unknown'){
    if(!logUnavailable.has(reason)||stamp!==digest(['loki.count.v1',offer.query,status,reason]))refuse();
    return [...lines,'Log count unknown. '+reason];
  }
  if(status!=='reported'||!Number.isSafeInteger(count)||count<0||
    stamp!==digest(['loki.count.v1',offer.query,status,count]))refuse();
  return [...lines,'Reported matching lines · '+count+' · case-sensitive text “'+offer.query.target.category+'”.',
    'Log coverage, event counts and service health remain unverified.'];
}

function pagerTime(value:unknown){
  const at=incidentInstant(value);
  if(at.ns<=0n||at.text!==value)refuse();
  return at.ns;
}
const pagerState=(value:unknown)=>value==='triggered'||value==='acknowledged'||value==='resolved';
function pagerDetails(target:PagerTarget,row:Data){
  return ['PagerDuty · service '+target.serviceId+' · incident '+target.incidentId+
    (target.instance?' · instance '+target.instance:' · unlabeled feed'),
    'First retained trigger '+row.firstReportedAt+' · last receipt '+utc(row.receivedAt),
    'Retained report · '+row.reportedStatus+' at '+row.reportedAt];
}
function pagerPreview(target:PagerTarget,view:Data,history:Data|undefined,reply:Data){
  only(reply,'version basis target endpoint expiresAt firstReportedAt reportedAt reportedStatus receivedAt');
  const {firstReportedAt,reportedAt,reportedStatus,receivedAt}=reply;
  if(reply.version!==1||reply.basis!==view.basis||digest(reply.target)!==digest(target)||
    reply.endpoint!==pagerEndpoint(target)||!pagerState(reportedStatus)||!clock(receivedAt)||receivedAt>Date.now()||
    pagerTime(firstReportedAt)>pagerTime(reportedAt)||pagerTime(reportedAt)>millisecondsToNs(receivedAt)||
    !Array.isArray(view.timeline)||view.timeline.length>128)refuse();
  // The timeline is ordered by provider time. The most recently delivered
  // receipt may describe an earlier state, and the history card is capped.
  const pages=view.timeline.filter((r:Data)=>r.kind==='pager');
  if(!pages.length||pages[0].reportedAt!==reportedAt||pages.at(-1)?.reportedAt!==firstReportedAt||
    pages.some((r:Data,i:number)=>r.state!==(i?'superseded':'latest')||r.conflict!==false||
      !['recent','historical'].includes(r.freshness)||!clock(r.receivedAt)||
      pagerTime(r.reportedAt)>millisecondsToNs(r.receivedAt)||i>0&&pagerTime(r.reportedAt)>=pagerTime(pages[i-1].reportedAt))||
    Math.max(...pages.map((r:Data)=>r.receivedAt))!==receivedAt)refuse();
  if(history&&(!Array.isArray(history.observations)||history.observations.some((r:Data)=>
    r.reportedAt===reportedAt&&r.transition!=='incident.'+reportedStatus||
    r.reportedAt===firstReportedAt&&r.transition!=='incident.triggered')))refuse();
  return ['GET '+reply.endpoint,...pagerDetails(target,reply),
    'Only the incident ID goes to the enrolled local relay. This read cannot acknowledge or resolve the incident.'];
}
function pagerLines(row:Data,offer:Offer&{kind:'pager'}){
  const {observation,...echo}=row;
  if(digest(echo)!==offer.fingerprint||!isRecord(observation))refuse();
  const {status,observedAt,providerStatus,changedAt,updatedAt}=observation;
  const common='version origin status reason firstReportedAt reportedAt reportedStatus receivedAt acknowledgementAllowed resolutionAllowed retryAllowed effects';
  only(observation,status==='unknown'?common:common+' observedAt providerStatus changedAt updatedAt');
  if(observation.version!==1||observation.origin!=='supplied_relay'||observation.acknowledgementAllowed!==false||
    observation.resolutionAllowed!==false||observation.retryAllowed!==false||
    !Array.isArray(observation.effects)||observation.effects.length||
    ['firstReportedAt','reportedAt','reportedStatus','receivedAt'].some(key=>observation[key]!==echo[key]))refuse();
  const lines=['Local relay · '+echo.endpoint,...pagerDetails(echo.target,echo)];
  if(status==='unknown')lines.push('PagerDuty comparison · unknown. Request a fresh observation after the latest receipt.');
  else{
    const now=Date.now(),retained=pagerTime(echo.reportedAt),changed=pagerTime(changedAt);
    if(!pagerState(providerStatus)||!clock(observedAt)||observedAt>now||observedAt<Math.max(now-60_000,echo.receivedAt)||
      changed<pagerTime(echo.firstReportedAt)||changed>millisecondsToNs(observedAt)||
      updatedAt!==undefined&&(pagerTime(updatedAt)<changed||pagerTime(updatedAt)>millisecondsToNs(observedAt)))refuse();
    const expected=changed<retained?'older':changed>retained?'newer':
      providerStatus===echo.reportedStatus?'reported_match':'conflict';
    if(status!==expected)refuse();
    lines.push('PagerDuty comparison · '+status.replaceAll('_',' ')+' · observed '+utc(observedAt),
      'Relay reports '+providerStatus+' · last status change '+changedAt);
    if(updatedAt!==undefined)lines.push('Incident updated '+updatedAt);
    if(status==='conflict')lines.push('States disagree at the same instant. Review both sources.');
    if(status==='newer')lines.push('A later transition is reported. Review the missing events.');
    if(status==='older')lines.push('The retained report describes a later transition.');
  }
  return [...lines,'Service impact and recovery remain unverified. No acknowledgement or resolution was sent.'];
}

function deliveryObservation(row:Data,offer:DeliverySelection){
  const {observation,...echo}=row;
  if(digest(echo)!==offer.fingerprint||!isRecord(observation))refuse();
  if(observation.version!==1||observation.origin!=='supplied_relay'||
    !Array.isArray(observation.effects)||observation.effects.length||
    ['applicationAllowed','executionAllowed','submissionAllowed','retryAllowed'].some(key=>observation[key]!==false)||
    !['reported_pass','reported_fail','needs_review'].includes(observation.ciStatus))refuse();
  return observation;
}
function pullLines(row:Data,offer:Offer&{kind:'pull'}){
  const observation=deliveryObservation(row,offer);
  const {status,ciStatus,observedAt,updatedAt}=observation;
  if(observation.rollback!=='not_observed'||
    !['unknown','merged','closed','retargeted','moved','protection_changed','draft','edited','needs_review','reported_match'].includes(status))refuse();
  const lines=['Local relay · '+offer.endpoint,'PR '+status.replaceAll('_',' ')+' · supplied CI '+ciStatus.replaceAll('_',' ')];
  if(status==='unknown')lines.push('Confirm the pull request, branch tips and protection together after collecting CI evidence.');
  else{
    if(!clock(observedAt)||observedAt>Date.now()||!clock(updatedAt)||updatedAt>observedAt||
      status==='reported_match'&&ciStatus!=='reported_pass')refuse();
    lines.push('Observed '+utc(observedAt)+' · PR updated '+utc(updatedAt));
    const comparisons=[
      ['Branch names','refsMatch',true],['Base commit','baseMoved',false],['Head commit','headMoved',false],
      ['Protection and required checks','protectionMatches',true],['Title','titleMatches',true],['Body','bodyMatches',true]
    ] as const;
    for(const [label,key,expected] of comparisons){
      const agrees=observation[key]===expected;
      if(typeof observation[key]!=='boolean'||status==='reported_match'&&!agrees)refuse();
      lines.push(label+' · '+(agrees?'matches':'differs'));
    }
  }
  return [...lines,'No jobs ran. This comparison cannot establish submission, rollback or recovery.'];
}

// Correlate the selected private files first. The relay preview can confirm
// this target but cannot choose a different branch, workflow or run.
function currentCorrelation(report:Data,delivery:Data,citations:Data){
  const {ci}=report;
  return report.schemaVersion===3&&report.verification==='supplied_snapshots_only'&&
    report.deliveryId===delivery.deliveryId&&report.revision===delivery.revision&&report.bundleDigest===delivery.bundle.bundleDigest&&
    report.applicationAllowed===false&&report.executionAllowed===false&&Array.isArray(report.effects)&&!report.effects.length&&
    digest(report.citations?.policy)===digest(citations.policy)&&digest(report.citations?.pipeline)===digest(citations.pipeline)&&
    ci?.origin==='supplied_snapshot'&&ci.coverageComplete===true&&ci.branchTips?.status==='reported_match'&&
    ci.target?.provider==='github'&&ci.target.repository===delivery.bundle.repository&&
    ['reported_pass','reported_fail','needs_review'].includes(ci.status);
}
function reviewedBranch(report:Data,delivery:Data,citations:Data,port:number){
  if(!currentCorrelation(report,delivery,citations))
    throw new Guidance('Choose a matching v3 GitHub policy and complete CI inventory with current branch tips.');
  const {bundle}=delivery,{target:pin,branchTips,checks,observedAt,status}=report.ci;
  const {baseObservedAt,headObservedAt}=branchTips,now=Date.now();
  if(pin.base!==bundle.base||pin.head!==bundle.head||!hash(bundle.baseDigest)||!hash(bundle.headDigest)||
    pin.baseDigest!==bundle.baseDigest||pin.headDigest!==bundle.headDigest||
    !isGitObjectId(pin.baseCommit)||!isGitObjectId(pin.headCommit)||pin.baseCommit===pin.headCommit||
    pin.baseCommit.length!==pin.headCommit.length||
    ![pin.accountId,pin.repoId,pin.pullRequestId].every(value=>revision(value)&&Number.isSafeInteger(Number(value)))||
    branchTips.source!=='branch_ref'||branchTips.origin!=='supplied_snapshot'||
    !clock(observedAt)||observedAt<now-86_400_000||
    ![baseObservedAt,headObservedAt].every(at=>clock(at)&&at>=observedAt&&at<=now)||
    !Array.isArray(checks)||!checks.length||checks.length>32||checks.some(check=>!isRecord(check)||
      typeof check.name!=='string'||!check.name||check.name!==check.name.trim()||[...check.name].length>120||
      /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(check.name)||
      !['reported_passed','reported_failed','reported_rerun'].includes(check.status))||
    new Set(checks.map(check=>check.name.normalize('NFKC').toLowerCase().replace(/\s+/gu,' '))).size!==checks.length||
    (status==='reported_fail')!==checks.some(check=>check.status==='reported_failed')||
    status==='reported_pass'&&checks.some(check=>check.status!=='reported_passed'))refuse();
  const target:BranchPolicyTarget={provider:'github_branch_protection',port,project:bundle.repository,branch:bundle.base};
  const ciStatus=status==='reported_pass'&&delivery.ci?.status==='reported_fail'?'needs_review':status;
  return {target,endpoint:branchPolicyEndpoint(target),ciStatus,reviewedCount:checks.length,
    evidenceAt:Math.max(baseObservedAt,headObservedAt)};
}
function branchLines(row:Data,offer:Offer&{kind:'branch'}){
  const observation=deliveryObservation(row,offer);
  const {status,ciStatus,observedAt,baseMoved,origins,strict,reviewedCount,reportedCount,missingCount,additionalCount}=observation;
  const common='version origin ciStatus status reason reviewedCount protectionRevisionVerified originsVerified effectiveRulesVerified '+
    'submissionAllowed applicationAllowed executionAllowed retryAllowed effects';
  const observed=common+' observedAt baseMoved';
  if(ciStatus!==offer.review.ciStatus||reviewedCount!==offer.review.reviewedCount||
    observation.protectionRevisionVerified!==false||observation.originsVerified!==false||observation.effectiveRulesVerified!==false)
    refuse();
  const lines=['GitHub branch protection · local relay · '+offer.endpoint,
    'Supplied CI '+ciStatus.replaceAll('_',' ')+' · reviewed check names '+reviewedCount];
  if(status==='unknown'&&observedAt===undefined){
    only(observation,common);
    lines.push('Comparison unknown. Collect a current observation after both reviewed branch tips.');
  }else{
    const now=Date.now();
    if(!clock(observedAt)||observedAt>now||observedAt<Math.max(offer.review.evidenceAt,now-60_000)||
      baseMoved!==(status==='moved'))refuse();
    lines.push('Observed '+utc(observedAt)+' · base commit '+(baseMoved?'differs':'matches'));
    if(status==='moved'||status==='unknown'){
      only(observation,observed);
      lines.push(baseMoved?'Base moved. Refresh the policy and CI together.':
        'Required checks unknown. Missing data cannot establish that the branch is unprotected.');
    }else{
      const rules=observed+' strict origins';
      if(strict!==undefined&&typeof strict!=='boolean')refuse();
      if(origins==='ambiguous'){
        only(observation,rules);
        if(status!=='ambiguous')refuse();
        lines.push('Check inventories are ambiguous or incomplete. Counts withheld.');
      }else{
        only(observation,rules+' reportedCount missingCount additionalCount');
        if(!['reported_apps','unspecified'].includes(origins)||
          ![reportedCount,missingCount,additionalCount].every(n=>Number.isInteger(n)&&n>=0&&n<=128)||
          missingCount>reviewedCount||reportedCount!==reviewedCount-missingCount+additionalCount||
          reportedCount===0&&origins!=='unspecified')refuse();
        const expected=strict===undefined||origins==='unspecified'&&reportedCount>0?'ambiguous':
          missingCount||additionalCount?'changed':'names_match';
        if(status!==expected)refuse();
        lines.push(status==='names_match'?'Required check names match.':
          status==='changed'?'Required check names changed.':'Comparison ambiguous. Check the strict setting and app restrictions.',
          'Reported names '+reportedCount+' · missing '+missingCount+' · additional '+additionalCount,
          origins==='reported_apps'?'App IDs reported by the relay.':'App restrictions unspecified.');
      }
      lines.push('Strict setting · '+(strict===undefined?'unknown':strict?'enabled':'disabled'));
    }
  }
  return [...lines,'App identity, protection revision and effective rules remain unverified.',
    'No approval, submission, execution or retry.'];
}

function reviewedActions(report:Data,delivery:Data,citations:Data,port:number){
  const {ci}=report,run=ci?.githubActions;
  if(!currentCorrelation(report,delivery,citations)||
    run?.source!=='github_actions'||run.schemaVersion!==2||run.origin!=='supplied_snapshot'||
    !Array.isArray(run.history)||run.history.length!==run.attempt)
    throw new Guidance('Choose a complete GitHub Actions v2 history and matching v3 policy with current branch tips.');
  const {runId,workflowId,attempt}=run;
  const target:ActionsTarget={provider:'github_actions',port,project:delivery.bundle.repository,runId,workflowId,attempt};
  const endpoint=actionsEndpoint(target);
  const latest=run.history.at(-1);
  const {baseObservedAt,headObservedAt}=ci.branchTips;
  if(latest?.attempt!==attempt||latest.status!=='completed'||run.status!==latest.status||
    !['success','failure'].includes(latest.conclusion)||latest.conclusion!==run.conclusion||
    !Number.isInteger(latest.totalCount)||latest.totalCount<1||latest.totalCount>96||
    !clock(latest.startedAt)||!clock(latest.updatedAt)||latest.startedAt>latest.updatedAt||
    !clock(ci.observedAt)||latest.updatedAt>ci.observedAt||
    ![baseObservedAt,headObservedAt].every(at=>clock(at)&&at>=ci.observedAt&&at<=Date.now()))refuse();
  const ciStatus=ci.status==='reported_pass'&&delivery.ci?.status==='reported_fail'?'needs_review':ci.status;
  return {target,endpoint,ciStatus,conclusion:latest.conclusion,jobs:latest.totalCount,
    startedAt:latest.startedAt,updatedAt:latest.updatedAt,evidenceAt:Math.max(baseObservedAt,headObservedAt)};
}

const jobCount=(jobs:number)=>jobs===1?'1 job':jobs+' jobs';
function actionsLines(row:Data,offer:Offer&{kind:'actions'}){
  const observation=deliveryObservation(row,offer);
  const {target,ciStatus,conclusion:prior,jobs,startedAt:priorStart,updatedAt:priorUpdate}=offer.review;
  const {status,observedAt,attempt,runStatus,conclusion,startedAt,updatedAt,refsMatch,baseMoved,headMoved}=observation;
  const common='version origin ciStatus status reason reviewedAttempt reviewedStatus reviewedConclusion reviewedUpdatedAt reviewedJobs '+
    'submissionAllowed retryAllowed applicationAllowed executionAllowed effects';
  only(observation,status==='unknown'?common:common+' observedAt attempt runStatus conclusion startedAt updatedAt refsMatch baseMoved headMoved');
  if(observation.ciStatus!==ciStatus||observation.reviewedAttempt!==target.attempt||observation.reviewedStatus!=='completed'||
    observation.reviewedConclusion!==prior||observation.reviewedJobs!==jobs||observation.reviewedUpdatedAt!==priorUpdate)refuse();
  const lines=['GitHub Actions · local relay · '+offer.endpoint,
    'Supplied CI '+ciStatus.replaceAll('_',' ')+' · attempt '+target.attempt+' · '+prior+' · '+jobCount(jobs)+' · updated '+utc(priorUpdate)];
  if(status==='unknown')lines.push('Run comparison unknown. Refresh the complete history and review a current observation.');
  else{
    const now=Date.now();
    if(!clock(observedAt)||observedAt>now||observedAt<Math.max(offer.review.evidenceAt,now-60_000)||!clock(startedAt)||!clock(updatedAt)||
      startedAt>updatedAt||updatedAt>observedAt||!Number.isInteger(attempt)||attempt<1||attempt>32||
      ![refsMatch,baseMoved,headMoved].every(flag=>typeof flag==='boolean')||
      !['queued','in_progress','completed','requested','waiting','pending'].includes(runStatus)||
      (runStatus==='completed'?!['success','failure','cancelled','skipped','neutral','timed_out','action_required',
        'stale','startup_failure'].includes(conclusion):conclusion!==null))refuse();
    const expected=attempt<target.attempt||updatedAt<priorUpdate?'older':attempt>target.attempt?'rerun':
      !refsMatch?'retargeted':baseMoved||headMoved?'moved':
      startedAt!==priorStart||updatedAt!==priorUpdate||prior!==conclusion?'changed':
      ciStatus==='reported_pass'&&prior==='success'?'reported_match':'needs_review';
    if(status!==expected)refuse();
    lines.push('Run comparison · '+status.replaceAll('_',' ')+' · observed '+utc(observedAt),
      'Relay attempt '+attempt+' · '+(conclusion??runStatus).replaceAll('_',' ')+' · started '+utc(startedAt)+' · updated '+utc(updatedAt),
      'Branch names '+(refsMatch?'match':'differ')+' · base commit '+(baseMoved?'differs':'matches')+
      ' · head commit '+(headMoved?'differs':'matches'));
    if(status==='needs_review')lines.push('Prior CI concerns remain open.');
    else if(status!=='reported_match')lines.push('Review a fresh export covering all attempts and jobs.');
  }
  return [...lines,'Jobs, tested bases, builds and deployment remain unverified. No execution, submission, approval or retry.'];
}

export function studioObservations(call:Call,current:()=>Scope|undefined,has:(name:string)=>boolean,say:Say,signal?:AbortSignal){
  let pending:Offer|undefined,active:AbortController|undefined,timer:ReturnType<typeof setTimeout>|undefined;
  function reset(){
    clearTimeout(timer);
    timer=pending=undefined;
    active?.abort();
    active=undefined;
  }
  signal?.addEventListener('abort',reset,{once:true});
  async function command(arg:string){
    // Even an invalid or interrupted confirmation consumes the prior offer.
    const prior=pending;
    reset();
    if(arg==='cancel'){say('Observation review cleared.');return}
    if(!arg||arg==='help'){
      for(const line of observationHelp)say(line);
      say('Seconds · 300, 900, 1800 or 3600. Optional labels · job, instance, namespace, region, cluster.');
      say('Log category · error, timeout, restart or rejected. Count lines containing this exact case-sensitive text in one stream.');
      say('PagerDuty · use the original enrolled feed port, service and incident IDs, plus its instance label if enrolled with one.');
      say('Use /deliveries and /proposal-files for IDs. Select a reviewed patch, v3 policy and complete CI inventory.');
      say('Branch compares required check names on the reviewed base. Effective rules and app identity remain unverified.');
      say('Actions requires GitHub Actions v2 history for the same repository and pull request.');
      say('Only enter nonsecret selectors. Terminal scrollback may retain commands and readings.');
      return;
    }
    const [kind,...args]=arg.split(/\s+/);
    if(arg.length>900||/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(arg)||
      kind!=='metric'&&kind!=='log'&&kind!=='pager'&&kind!=='pull'&&kind!=='branch'&&kind!=='actions')
      throw new Guidance('Choose metric, log, pager, pull, branch or actions. See /observe help.');
    const at=current(),capability=capable[kind];
    const incident=kind==='metric'||kind==='log'||kind==='pager';
    if(!at||!has(capability)||incident&&at.kind!=='incident')throw new Guidance(incident?
      'Open an eligible private incident intake session first.':'Open the private task that owns this reviewed delivery.');
    const scope=digest(at),request=new AbortController();
    active=request;
    function check(){
      const selected=current();
      if(signal?.aborted||request.signal.aborted||request!==active||!selected||digest(selected)!==scope||!has(capability))
        throw new Guidance('The workspace changed. Review the selection again.');
    }
    async function local(op:string,input:Data={}){
      check();
      const result=await call(op,input,request.signal);
      check();
      return result;
    }
    const confirm=arg===kind+' confirm',start=Date.now(),tick=performance.now();
    try{
      if(confirm){
        if(!prior||prior.kind!==kind||prior.scope!==scope||!valid(prior))
          throw new Guidance('Review this exact observation first. Confirm it as the next command before expiry.');
        let lines:string[];
        switch(prior.kind){
          case 'metric':lines=metricLines(await local('incident.metricRead',{basis:prior.basis,metricToken:prior.token}),prior,start);break;
          case 'log':lines=logLines(await local('incident.logRead',{basis:prior.basis,logToken:prior.token}),prior,start);break;
          case 'pager':lines=pagerLines(await local('incident.pagerRead',{basis:prior.basis,pagerToken:prior.token}),prior);break;
          case 'pull':lines=pullLines(await local('delivery.pullRead',{...prior.fields,pullToken:prior.token}),prior);break;
          case 'branch':lines=branchLines(await local('delivery.branchRead',{...prior.fields,branchToken:prior.token}),prior);break;
          case 'actions':lines=actionsLines(await local('delivery.actionsRead',{...prior.fields,actionsToken:prior.token}),prior);break;
        }
        if(!valid(prior))refuse();
        say('One read consumed. No result was attached to work or sent to Chat.');
        for(const line of lines)say(line);
        return;
      }
      let selection:Selection,token:string,expiresAt:number,limit:number,details:string[];
      if(kind==='pager'){
        if(args.length!==3&&args.length!==4)throw new Guidance(pagerUsage);
        const [port,serviceId,incidentId,instance]=args;
        const target=pagerTarget({port:portOf(port),serviceId,incidentId,...(instance&&{instance})});
        const task=await local('work.get'),view=incidentView(task,at),basis=view.basis;
        const {pagerToken,...reply}=await local('incident.pagerReview',{basis,target:{...target}});
        details=pagerPreview(target,view,task.incoming.providerHistory,reply);
        selection={kind,basis,fingerprint:digest(reply)};
        token=id(pagerToken);
        expiresAt=reply.expiresAt;
        limit=view.validUntil??expiresAt;
      }else if(kind==='metric'||kind==='log'){
        const compareWindows=kind==='metric'&&args.at(-1)==='--compare'?true:undefined;
        const target=incidentTarget(kind,compareWindows?args.slice(0,-1):args);
        const view=incidentView(await local('work.get'),at);
        const {basis}=view;
        const {[kind==='metric'?'metricToken':'logToken']:handle,basis:echo,expiresAt:end,...reply}=kind==='metric'?
          await local('incident.metricReview',{basis,target,...(compareWindows&&{compareWindows})}):await local('incident.logReview',{basis,target});
        if(echo!==basis||!clock(reply.to)||reply.to>Date.now()||reply.to<Math.floor(start/1000)*1000)refuse();
        selection=kind==='metric'?{kind,query:prometheusQuery(target,reply.to,compareWindows),basis}:{kind,query:lokiQuery(target,reply.to),basis};
        const {query}=selection;
        if(digest(query)!==digest(reply)||end>query.to+60_000)refuse();
        token=id(handle);
        expiresAt=end;
        limit=view.validUntil??end;
        details=['GET '+query.endpoint,query.expression,
          (kind==='metric'?'Original samples after ':'Matching log lines after ')+utc(query.from)+' through '+utc(query.to)+'.',
          kind==='metric'?'The local relay receives the metric, labels and time window. The incident text stays private.':
            'The relay receives the case-sensitive category, exact labels and window. Count only. No incident text or log lines.'];
        if(compareWindows)details.push('Compare the last sample in each half locally. The first half includes '+
          utc((query.from+query.to)/2)+'. No additional GET.');
      }else{
        if(args.length!==4)throw new Guidance(kind==='pull'?pullUsage:kind==='branch'?branchUsage:actionsUsage);
        const port=portOf(args[0]),deliveryId=id(args[1]),branchPolicyFileId=id(args[2]),pipelineFileId=id(args[3]);
        if(branchPolicyFileId===pipelineFileId)throw new Guidance('Choose distinct policy and CI files.');
        const delivery=await local('delivery.get',{deliveryId});
        const {bundle,proof,revision:expectedRevision}=delivery;
        const grant=bundle?.files?.[0]?.source;
        if(delivery.deliveryId!==deliveryId||delivery.actionMode!=='local_review_only'||delivery.status!=='reviewed'||
          !revision(expectedRevision)||bundle?.format!=='private-text-patch.v1'||!revision(bundle.taskRevision)||
          proof?.current!==true||proof.type!=='private_review'||!hash(bundle.bundleDigest)||proof.bundleDigest!==bundle.bundleDigest||
          !grant?.grantId||!grant.grantRevision)
          throw new Guidance('Inspect /deliveries and choose a delivery with a current private review.');
        const fields={deliveryId,expectedRevision,expectedTaskRevision:bundle.taskRevision,proofId:id(proof.proofId),
          branchPolicyFileId,pipelineFileId};
        const {files}=await local('file.list');
        const citations={policy:evidence(files,branchPolicyFileId,'decision',grant,at.sessionId),
          pipeline:evidence(files,pipelineFileId,'ci',grant,at.sessionId)};
        const correlate=()=>local('delivery.correlate',{
          deliveryId,expectedRevision,expectedTaskRevision:bundle.taskRevision,branchPolicyFileId,pipelineFileId
        });
        const review=kind==='actions'?reviewedActions(await correlate(),delivery,citations,port):undefined;
        const protection=kind==='branch'?reviewedBranch(await correlate(),delivery,citations,port):undefined;
        const {[kind+'Token']:handle,...reply}=kind==='pull'?await local('delivery.pullReview',{...fields,port}):
          kind==='branch'?await local('delivery.branchReview',{...fields,port}):await local('delivery.actionsReview',{...fields,port});
        only(reply,'version deliveryId revision proofId branchPolicyFileId pipelineFileId citations target endpoint expiresAt');
        if(reply.version!==1||reply.deliveryId!==deliveryId||reply.revision!==expectedRevision||
          reply.proofId!==fields.proofId||reply.branchPolicyFileId!==branchPolicyFileId||reply.pipelineFileId!==pipelineFileId||
          digest(reply.citations)!==digest(citations))refuse();
        const saved={fields,fingerprint:digest(reply),endpoint:reply.endpoint};
        if(kind==='pull'){
          const target=directTarget(reply.target);
          if(target.provider!=='github_pull'||target.port!==port||target.project!==bundle.repository||
            reply.endpoint!==directEndpoint(target))refuse();
          selection={kind,...saved};
        }else if(kind==='branch'){
          if(!protection||digest(reply.target)!==digest(protection.target)||reply.endpoint!==protection.endpoint)refuse();
          selection={kind,...saved,review:protection};
        }else{
          if(!review||digest(reply.target)!==digest(review.target)||reply.endpoint!==review.endpoint)refuse();
          selection={kind,...saved,review};
        }
        token=id(handle);
        expiresAt=reply.expiresAt;
        limit=delivery.reviewedChecks?.expiresAt??expiresAt;
        details=['GET '+reply.endpoint,'Reviewed delivery '+deliveryId+' · revision '+expectedRevision,
          'Policy '+branchPolicyFileId+' · revision '+citations.policy.source.revision,
          'CI '+pipelineFileId+' · revision '+citations.pipeline.source.revision];
        if(review)details.push('GitHub Actions · workflow '+review.target.workflowId+' · run '+review.target.runId+
          ' · supplied attempt '+review.target.attempt+' · '+review.conclusion+' · '+jobCount(review.jobs),
          'Supplied CI '+review.ciStatus.replaceAll('_',' ')+' · updated '+utc(review.updatedAt),
          'Only the repository and run ID go to the local relay. Compare the current run. Job results remain unverified.');
        else if(protection)details.push('GitHub branch protection · base '+protection.target.branch+
          ' · reviewed check names '+protection.reviewedCount+' · supplied CI '+protection.ciStatus.replaceAll('_',' '),
          'Only the repository and base branch go to the local relay. Compare required check names.',
          'App identity, protection revision and effective rules remain unverified.');
        else details.push('Only the repository and PR number go to the local relay. It must supply v1 pull, tips and protection observations.');
        details.push('No submission, patch application or test execution.');
      }
      const now=Date.now();
      if(!clock(expiresAt)||expiresAt>now+60_000||!clock(limit))refuse();
      const until=Math.min(limit,expiresAt);
      const offer={...selection,scope,token,start,expiresAt,until,deadline:tick+(until-start)};
      check();
      if(!valid(offer))refuse();
      for(const line of details)say(line);
      say('One local GET · no credentials, cookies or retry. Terminal scrollback may retain the output.');
      say('/observe '+kind+' confirm · next command only · expires '+utc(until)+' · /observe cancel to dismiss.');
      pending=offer;
      timer=setTimeout(reset,until-now).unref();
    }catch(error){
      if(request.signal.aborted||signal?.aborted)return;
      if(error instanceof Guidance)throw error;
      const message=confirm&&kind==='branch'?
        'The read may have reached the relay. Branch protection remains unknown. Review the request again.':
        confirm?'The read could not be verified. It may have reached the relay. A fresh review is required.':
        kind==='metric'?'Check the metric, exact labels and incident evidence. See /observe help.':
        kind==='log'?'Check the log category, exact labels and incident evidence. See /observe help.':
        kind==='pager'?'Check the original PagerDuty trigger, enrolled feed port, service and incident IDs, and any instance label.':
        kind==='actions'?'Check the reviewed patch, v3 branch policy and GitHub Actions v2 history. See /observe help.':
        'Check the private review, v3 branch policy and CI inventory. See /observe help.';
      const code=isRecord(error)&&error.code;
      if(['NOT_AVAILABLE','ACCESS_DENIED','INVALID_CONTEXT'].includes(code))throw Object.assign(Error(message),{code});
      throw Error(message);
    }finally{
      if(active===request)active=undefined;
    }
  }
  return {command,reset};
}
