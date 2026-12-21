import {decode, decodeIntegerRecord, digest, fail, isRecord, only, type Data} from '../contracts.ts';
import type {Source} from '../documents/model.ts';
import {correlateDelivery} from './correlation.ts';
import {assessRelease, readMetrics} from './evidence.ts';
import {isGitObjectId} from './git-index.ts';
import {digestText} from './patch.ts';

type Metric = ReturnType<typeof readMetrics>;
type Release = NonNullable<Parameters<typeof correlateDelivery>[3]>;
type Attachment<T> = {citation:{fileId:string; source:Source}; record:T};
type Report = ReturnType<typeof readRolloutObservation>;
const cohorts = ['candidate','baseline','control'] as const;
const requiredObservers = 2;

// The stamp covers the supplied envelope, including the observer, receipt,
// observation time and all three sets of measurements in their original order.
// It detects mismatched inputs. It does not authenticate a producer.
export function rolloutSourceDigest({sourceDigest:ignored,...unsigned}:Data) {
  return digest(['delivery.rollout-observation.v2',unsigned]);
}

function label(value:unknown) {
  if(typeof value!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(value))
    fail(400,'Supply a short observer and receipt identifier.');
  return value;
}

function identifier(value:unknown) {
  if(typeof value!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,119}$/.test(value))
    fail(400,'Identify the rollout repository, build and deployment.');
  return value;
}

export function readRolloutObservation(text:string) {
  if(Buffer.byteLength(text)>96_000)fail(413,'Choose a smaller rollout observation.');
  const {sourceDigest,...row}=decodeIntegerRecord(text);
  only(row,'schemaVersion source stage observer receiptId observedAt repository headDigest commit build artifact deployment cohorts');
  const {headDigest,commit,artifact,observedAt}=row;
  if(row.schemaVersion!==2||row.source!=='rollout_observation'||row.stage!=='staging'||
    !digestText(headDigest)||!isGitObjectId(commit)||typeof artifact!=='string'||!/^sha256:[a-f0-9]{64}$/.test(artifact)||
    !Number.isSafeInteger(observedAt)||observedAt<1||observedAt>253402300799999||
    !Array.isArray(row.cohorts)||row.cohorts.length>3)
    fail(400,'Choose one dated version 2 staging observation bound to the release artifact and commit.');
  if(!digestText(sourceDigest)||rolloutSourceDigest(row)!==sourceDigest)
    fail(400,'The rollout stamp does not match the receipt, observation time and supplied evidence.');
  const readings:Metric[]=row.cohorts.map((entry:unknown)=>{
    if(!isRecord(entry)||!cohorts.some(role=>role===entry.cohort))
      fail(400,'Choose candidate, baseline or control. Omit unavailable cohorts instead of supplying a zero.');
    return {schemaVersion:1,...readMetrics(JSON.stringify(entry))};
  });
  return {schemaVersion:2 as const,source:'rollout_observation' as const,stage:'staging' as const,
    observer:label(row.observer),receiptId:label(row.receiptId),sourceDigest,
    observedAt:observedAt as number,repository:identifier(row.repository),headDigest,commit,
    build:identifier(row.build),artifact,deployment:identifier(row.deployment),cohorts:readings};
}

// Keep legacy metric files on their existing parser. A version 2 report is
// one observer's complete selection, never a spare cohort for another report.
export function readMetricEvidence(text:string):Metric|Report {
  return decode(text).schemaVersion===2?readRolloutObservation(text):readMetrics(text);
}

type Signal = {
  name:string; status:string;
  values:Record<string,Metric['measurements'][number]|null>;
  sampleCounts:Partial<Record<Metric['cohort'],number>>;
  missing:Metric['cohort'][]; insufficient:Metric['cohort'][];
};
type Assessment = {
  fileId:string; observer:string; receiptId:string; sourceDigest:string; observedAt:number;
  status:string; reason:string; complete:boolean; signals:Signal[];
};

function evaluate(exact:Parameters<typeof correlateDelivery>[0],release:Release,base:Data,
  {citation,record}:Attachment<Report>,now:number):Assessment {
  const {observer,receiptId,sourceDigest,observedAt}=record;
  const identity={fileId:citation.fileId,observer,receiptId,sourceDigest,observedAt};
  const unavailable=(status:string,reason:string):Assessment=>({...identity,status,reason,complete:false,signals:[]});
  if(!base.lineage||!Number.isSafeInteger(base.minimumSamples))
    return unavailable('unbound','No matching build and deployment lineage is available.');
  if(record.repository!==release.repository||record.headDigest!==release.headDigest||record.commit!==release.commit||
    record.build!==release.build||record.artifact!==release.candidate.artifact||record.deployment!==release.candidate.deployment)
    return unavailable('mismatch','The report names a different change, build, artifact or deployment.');
  if(observedAt>now||release.candidate.end>now)
    return unavailable('future','The report or candidate window is in the future.');
  if(observedAt<release.candidate.end)
    return unavailable('stale','The report predates the end of the candidate window.');
  const byCohort=new Map(record.cohorts.map(row=>[row.cohort,row]));
  if(byCohort.size!==record.cohorts.length)
    return unavailable('conflict','The same observer supplied multiple readings for one cohort.');

  // The original release evaluator owns direction, limits, regression,
  // deployment matching and window validity. Preserve the exact sample floor
  // selected by the build correlation. No values are pooled across observers.
  const eligible=record.cohorts.map(row=>({...row,
    measurements:row.measurements.filter(m=>m.samples>=base.minimumSamples)}));
  const result=assessRelease(exact,release,eligible,now);
  if(!result.objectives)return unavailable(result.status==='mismatch'?'mismatch':'stale',
    result.reason??'The release window could not be assessed.');
  const signals:Signal[]=result.objectives.map(({objective,status,values})=>{
    const missing:Metric['cohort'][]=[],insufficient:Metric['cohort'][]=[];
    const sampleCounts:Signal['sampleCounts']={};
    for(const cohort of cohorts){
      const measurement=byCohort.get(cohort)?.measurements.find(m=>m.name===objective.name);
      if(!measurement){missing.push(cohort);continue}
      sampleCounts[cohort]=measurement.samples;
      if(measurement.samples<base.minimumSamples)insufficient.push(cohort);
    }
    return {name:objective.name,status,values,sampleCounts,missing,insufficient};
  });
  const complete=signals.every(s=>!s.missing.length&&!s.insufficient.length);
  const status=result.status==='unknown'?'partial':result.status;
  const reason=status==='reported_degraded'?'At least one supplied objective or regression tolerance was breached.':
    complete?'All supplied measurements are within the selected objectives.':'Required cohort readings are missing or undersampled.';
  return {...identity,status,reason,complete,signals};
}

// Relabeling a receipt or rearranging rows cannot produce a second signal.
// Equal readings at different observation times may agree, but they still
// cannot establish independent collection, identity or execution.
function reused(entries:Attachment<Report>[],reports:Assessment[]) {
  const duplicate=(keys:string[])=>new Set(keys).size!==keys.length;
  const repeated:string[]=[];
  if(duplicate(entries.map(e=>e.citation.fileId))||duplicate(entries.map(e=>e.citation.source.evidenceId)))
    repeated.push('snapshot');
  if(duplicate(reports.map(r=>r.observer.toLowerCase())))repeated.push('observer');
  if(duplicate(reports.map(r=>r.receiptId.toLowerCase())))repeated.push('receipt');
  if(duplicate(reports.map(r=>r.sourceDigest)))repeated.push('stamp');
  if(duplicate(reports.filter(r=>r.signals.length).map(r=>digest([r.observedAt,r.signals]))))repeated.push('readings');
  return repeated;
}

function assessRollout(exact:Parameters<typeof correlateDelivery>[0],release:Release,
  correlated:ReturnType<typeof correlateDelivery>,entries:Attachment<Report>[],now:number) {
  const {ci,release:base}=correlated;
  const reports=entries.map(entry=>evaluate(exact,release,base,entry,now));
  const repeated=reused(entries,reports);
  const distinct=reports.length>=requiredObservers&&!repeated.length;
  const objectives=release.objectives.map((objective,index)=>{
    const readings=reports.map(report=>report.signals[index]);
    const degraded=readings.some(r=>r?.status==='reported_degraded');
    const within=readings.filter(r=>r?.status==='reported_within_objective').length;
    const status=degraded&&within?'conflict':degraded?'reported_degraded':
      distinct&&within===reports.length?'reported_within_objective':'unknown';
    return {...objective,status};
  });
  const coverageComplete=distinct&&reports.every(row=>row.complete);
  const conflict=reports.some(row=>row.status==='conflict')||objectives.some(o=>o.status==='conflict');
  const breached=reports.some(row=>row.status==='reported_degraded');
  const signalStatus=conflict?'conflict':breached?'reported_degraded':coverageComplete?'reported_healthy':'unknown';
  const status=!base.lineage?'unbound':conflict?'conflict':repeated.length?'repeated':
    reports.some(r=>r.status==='mismatch')?'mismatch':reports.some(r=>r.status==='future'||r.status==='stale')?'stale':
    !coverageComplete?'partial':breached?'reported_degraded':'reported_agreement';
  const reason=[
    !base.lineage&&base.reason,
    conflict&&'Cohort observations conflict. Review each report separately.',
    repeated.length&&'Repeated evidence ('+repeated.join(', ')+') cannot corroborate a rollout.',
    status==='mismatch'&&'Some reports point to another release or cohort.',
    status==='stale'&&'Some reports are stale or future-dated.',
    reports.length<requiredObservers&&'Select separate reports from at least two observers.',
    reports.some(r=>r.signals.length&&!r.complete)&&'Some required measurements are missing or undersampled.',
    breached&&'At least one report shows a breached objective or regression.',
    status==='reported_agreement'&&'The supplied reports agree on all release objectives.',
    ci.status!=='reported_pass'&&base.lineage&&'CI still needs review.',
    'Staging, source independence and execution are unverified.'
  ].filter(Boolean).join(' ');
  const rollout={version:1,declaredStage:'staging',status,reason,coverageComplete,requiredObservers,repeated,reports,
    objectives,independentVerification:false,deploymentAllowed:false,rollbackAllowed:false,effects:[]};
  // Discard the empty legacy metric comparison, never manufacture a single
  // set of objective values from several observers.
  const {objectives:unused,...lineage}=base;
  const releaseStatus=!base.lineage?base.status:conflict?'needs_review':
    signalStatus==='reported_healthy'&&ci.status!=='reported_pass'?'needs_review':signalStatus;
  return {...lineage,status:releaseStatus,reason,signalStatus,ciStatus:ci.status,rollout};
}

export function correlateRollout(exact:Parameters<typeof correlateDelivery>[0],policy:Parameters<typeof correlateDelivery>[1],
  pipeline:Parameters<typeof correlateDelivery>[2],release:Release|undefined,selected:Attachment<Metric|Report>[],now:number):Data {
  const metrics:Metric[]=[],reports:Attachment<Report>[]=[];
  for(const {citation,record} of selected){
    if('schemaVersion' in record){
      if(record.sourceDigest!==rolloutSourceDigest(record))
        fail(400,'The rollout observation changed after the selected snapshot was read.');
      reports.push({citation,record});
    }
    else metrics.push(record);
  }
  if(!reports.length)return correlateDelivery(exact,policy,pipeline,release,metrics,now);
  if(metrics.length||reports.length>3||!release)
    fail(400,'Select a release and up to three version 2 rollout reports without mixing plain cohort files.');
  const result=correlateDelivery(exact,policy,pipeline,release,[],now);
  return {...result,release:assessRollout(exact,release,result,reports,now)};
}
