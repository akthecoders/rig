import {digest,id,isRecord,only,type Data} from './contracts.ts';
import {directEndpoint,directTarget} from './direct/index.ts';
import {prometheusQuery,type PrometheusQuery} from './direct/prometheus.ts';
import {snapshotEvidenceId,snapshotRoute} from './snapshot-evidence.ts';

const metricUsage='/observe metric PORT METRIC SECONDS SERVICE ENVIRONMENT [LABEL=VALUE ...]';
const pullUsage='/observe pull PORT DELIVERY_ID POLICY_FILE_ID PIPELINE_FILE_ID';
export const observationHelp=[
  'Metrics      '+metricUsage,
  'Pull request '+pullUsage,
  'One GET      Review the exact local request first. Next use /observe metric confirm or /observe pull confirm.'
];

type Scope={projectId:string;contextId:string;workItemId:string;taskId:string;sessionId:string;kind:string};
type Call=(operation:string,input?:Data,signal?:AbortSignal)=>Promise<Data>;
type Say=(...parts:unknown[])=>void;
type Selection=
  |{kind:'metric';query:PrometheusQuery;basis:string}
  |{kind:'pull';fields:Data;fingerprint:string;endpoint:string};
type Offer=Selection&{scope:string;token:string;expiresAt:number;start:number;until:number;deadline:number};
const capable={metric:'incidentMetrics.v1',pull:'deliveryReadback.v1'};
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
function metricTarget(args:string[]){
  const [port,metric,range,service,environment,...extra]=args;
  if(args.length<5||args.length>10||!['300','900','1800','3600'].includes(range))throw new Guidance(metricUsage);
  const labels:Data={service,environment};
  for(const field of extra){
    const pair=/^(job|instance|namespace|region|cluster)=([^=]+)$/.exec(field);
    if(!pair||Object.hasOwn(labels,pair[1]))throw new Guidance('Use each optional label once. See /observe help.');
    labels[pair[1]]=pair[2];
  }
  return prometheusQuery({port:portOf(port),metric,rangeSeconds:Number(range),labels}).target;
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
function metricLines(row:Data,offer:Offer&{kind:'metric'},started:number){
  only(row,'version basis expiresAt query reading');
  const {query,reading}=row;
  if(row.version!==1||row.basis!==offer.basis||row.expiresAt!==offer.expiresAt||
    !isRecord(query)||digest(query)!==digest(offer.query)||!isRecord(reading))refuse();
  const {version,status,observedAt,points,omitted,gaps,stamp}=reading;
  if(version!==1||!hash(stamp)||!clock(observedAt)||observedAt<started||observedAt>Date.now()||
    !Array.isArray(points)||points.length>24||!Number.isInteger(omitted)||omitted<0||points.length+omitted>1024||
    omitted&&points.length!==24||!Array.isArray(gaps)||gaps.length>5||
    gaps.some(s=>typeof s!=='string'||!coverage.has(s)&&!/^[1-9]\d{0,3} intervals between samples exceed 120 seconds\.$/.test(s)))refuse();
  const lines=['Prometheus relay · observed '+utc(observedAt)+' · '+query.expression];
  if(status==='unknown'){
    if(points.length||omitted||gaps.length)refuse();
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
  return [...lines,'Reported samples only. Units, cause and current service health remain unverified.'];
}

function pullLines(row:Data,offer:Offer&{kind:'pull'}){
  const {observation,...echo}=row;
  if(digest(echo)!==offer.fingerprint||!isRecord(observation))refuse();
  const {status,ciStatus,observedAt,updatedAt}=observation;
  if(observation.version!==1||observation.origin!=='supplied_relay'||observation.rollback!=='not_observed'||
    !Array.isArray(observation.effects)||observation.effects.length||
    ['applicationAllowed','executionAllowed','submissionAllowed','retryAllowed'].some(key=>observation[key]!==false)||
    !['reported_pass','reported_fail','needs_review'].includes(ciStatus)||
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
      say('Use /deliveries and /proposal-files for IDs. Select a reviewed patch, v3 policy and complete CI inventory.');
      say('Only enter nonsecret selectors. Terminal scrollback may retain commands and readings.');
      return;
    }
    const [kind,...args]=arg.split(/\s+/);
    if(arg.length>900||/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(arg)||kind!=='metric'&&kind!=='pull')
      throw new Guidance('Choose /observe metric or /observe pull. See /observe help.');
    const at=current(),capability=capable[kind];
    if(!at||!has(capability)||kind==='metric'&&at.kind!=='incident')throw new Guidance(kind==='metric'?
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
        const row=prior.kind==='metric'?
          await local('incident.metricRead',{basis:prior.basis,metricToken:prior.token}):
          await local('delivery.pullRead',{...prior.fields,pullToken:prior.token});
        const lines=prior.kind==='metric'?metricLines(row,prior,start):pullLines(row,prior);
        if(!valid(prior))refuse();
        say('One read consumed. No result was attached to work or sent to Chat.');
        for(const line of lines)say(line);
        return;
      }
      let selection:Selection,token:string,expiresAt:number,limit:number,details:string[];
      if(kind==='metric'){
        const target=metricTarget(args);
        const task=await local('work.get'),intake=task.incoming,view=intake?.investigation;
        if(task.taskId!==at.taskId||task.workItemId!==at.workItemId||intake?.sessionId!==at.sessionId||
          intake.kind!=='incident'||view?.version!==1||!hash(view.basis)||
          !['unknown','recent','conflict','historical'].includes(view.status))
          throw new Guidance('Reopen the original private intake and inspect /incident before choosing a metric.');
        const {basis}=view;
        const {metricToken,basis:echo,expiresAt:end,...reply}=await local('incident.metricReview',{basis,target});
        if(echo!==basis||!clock(reply.to)||reply.to>Date.now()||reply.to<Math.floor(start/1000)*1000)refuse();
        const query=prometheusQuery(target,reply.to);
        if(digest(query)!==digest(reply)||end>query.to+60_000)refuse();
        selection={kind,query,basis};
        token=id(metricToken);
        expiresAt=end;
        limit=view.validUntil??end;
        details=['GET '+query.endpoint,query.expression,'Original samples after '+utc(query.from)+' through '+utc(query.to)+'.',
          'The local relay receives the metric, labels and time window. The incident text stays private.'];
      }else{
        if(args.length!==4)throw new Guidance(pullUsage);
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
        const {pullToken,...reply}=await local('delivery.pullReview',{...fields,port});
        only(reply,'version deliveryId revision proofId branchPolicyFileId pipelineFileId citations target endpoint expiresAt');
        const target=directTarget(reply.target);
        if(reply.version!==1||target.provider!=='github_pull'||target.port!==port||target.project!==bundle.repository||
          reply.endpoint!==directEndpoint(target)||reply.deliveryId!==deliveryId||reply.revision!==expectedRevision||
          reply.proofId!==fields.proofId||reply.branchPolicyFileId!==branchPolicyFileId||reply.pipelineFileId!==pipelineFileId||
          digest(reply.citations)!==digest(citations))refuse();
        selection={kind,fields,fingerprint:digest(reply),endpoint:reply.endpoint};
        token=id(pullToken);
        expiresAt=reply.expiresAt;
        limit=delivery.reviewedChecks?.expiresAt??expiresAt;
        details=['GET '+reply.endpoint,'Reviewed delivery '+deliveryId+' · revision '+expectedRevision,
          'Policy '+branchPolicyFileId+' · revision '+citations.policy.source.revision,
          'CI '+pipelineFileId+' · revision '+citations.pipeline.source.revision,
          'Only the repository and PR number go to the local relay. It must supply v1 pull, tips and protection observations.',
          'No submission, patch application or test execution.'];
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
      const message=confirm?'The read could not be verified. It may have reached the relay. A fresh review is required.':
        kind==='metric'?'Check the metric, exact labels and incident evidence. See /observe help.':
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
