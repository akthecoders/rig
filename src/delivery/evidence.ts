import {decodeObservation, fail, isRecord, only, textField, type Data} from '../contracts.ts';

export type Target = {repository:string; base:string; head:string; baseDigest:string; headDigest:string};
const day=86_400_000;

export function names(value:unknown,min:number,max:number) {
  if(!Array.isArray(value)||value.length<min||value.length>max)fail(400,'Invalid evidence names.');
  const entries=value.map(entry=>textField(entry,120));
  if(new Set(entries).size!==entries.length)fail(400,'Use unique evidence names.');
  return entries;
}

const timestamp=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0;

function evidence(text:string) {
  const record=decodeObservation(text);
  record.exact(record.input,['schemaVersion']);
  if(record.input.schemaVersion!==1)fail(400,'Choose a version 1 evidence snapshot.');
  return record;
}

function rows(input:unknown,min:number,max:number) {
  if(!Array.isArray(input)||input.length<min||input.length>max||!input.every(isRecord))
    fail(400,'Invalid evidence records.');
  return input as Data[];
}

function identifier(value:unknown) {
  const name=textField(value,120);
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_.:@/-]{0,119}$/.test(name))fail(400,'Use a bounded release identifier.');
  return name;
}

export function readPolicy(text:string) {
  const {input:row}=evidence(text);
  only(row,'schemaVersion repository base requiredChecks');
  return {repository:identifier(row.repository),base:identifier(row.base),requiredChecks:names(row.requiredChecks,1,32)};
}

export function readCI(text:string) {
  const {input:row,exact}=evidence(text);
  only(row,'schemaVersion repository base head baseDigest headDigest checks');
  const checks=rows(row.checks,1,64).map(check=>{
    only(check,'name result observedAt receipt');
    exact(check,['observedAt']);
    const {result,observedAt}=check;
    if(!['passed','failed','pending','cancelled'].includes(result)||!timestamp(observedAt))
      fail(400,'Provide a dated check observation.');
    return {name:textField(check.name,120),result,observedAt,receipt:textField(check.receipt,160)};
  });
  names(checks.map(check=>check.name),1,64);
  const baseDigest=textField(row.baseDigest,64),headDigest=textField(row.headDigest,64);
  if(!/^[0-9a-f]{64}$/.test(baseDigest)||!/^[0-9a-f]{64}$/.test(headDigest))fail(400,'Bind CI to exact snapshot digests.');
  return {repository:identifier(row.repository),base:identifier(row.base),head:identifier(row.head),baseDigest,headDigest,checks};
}

export function assessCI(target:Target,policy:ReturnType<typeof readPolicy>|undefined,ci:ReturnType<typeof readCI>|undefined,now:number) {
  const origin='supplied_snapshot';
  if(!policy||!ci)return {origin,status:'missing',reason:'Attach both a branch policy and a CI snapshot.'};
  if(policy.repository!==target.repository||policy.base!==target.base||
    ci.repository!==target.repository||ci.base!==target.base||ci.head!==target.head||
    ci.baseDigest!==target.baseDigest||ci.headDigest!==target.headDigest)
    return {origin,status:'mismatch',reason:'The supplied policy or CI snapshot describes a different change.'};
  const checks=policy.requiredChecks.map(name=>{
    const entry=ci.checks.find(check=>check.name===name);
    const current=entry&&entry.observedAt<=now&&entry.observedAt>=now-day;
    return {name,status:current?'reported_'+entry.result:entry?'stale':'missing',
      ...(current&&{observedAt:entry.observedAt,receipt:entry.receipt})};
  });
  if(checks.some(check=>check.status==='reported_failed'))return {origin,status:'reported_fail',checks};
  if(checks.some(check=>check.status!=='reported_passed'))return {origin,status:'incomplete',checks};
  return {origin,status:'reported_pass',checks};
}

function window(start:unknown,end:unknown) {
  if(!timestamp(start)||!timestamp(end)||end<=start||end-start>7*day)fail(400,'Provide a valid observation window.');
  return {start,end};
}

function deployment(value:unknown,withWindow:boolean) {
  if(!isRecord(value))fail(400,'Provide named deployments for comparison.');
  only(value,withWindow?'artifact deployment start end':'artifact deployment');
  return {artifact:identifier(value.artifact),deployment:identifier(value.deployment)};
}

export function readRelease(text:string) {
  const {input:row,exact}=evidence(text);
  only(row,'schemaVersion repository head headDigest commit build artifact deployment service environment start end baseline control objectives');
  exact(row,['start','end']);
  const candidateWindow=window(row.start,row.end);
  const baseline={...deployment(row.baseline,true),...window(row.baseline.start,row.baseline.end)};
  exact(row.baseline,['start','end']);
  const control=deployment(row.control,false);
  const candidate={...candidateWindow,artifact:identifier(row.artifact),deployment:identifier(row.deployment)};
  if(baseline.end>candidate.start||baseline.end-baseline.start!==candidate.end-candidate.start||
    new Set([candidate.deployment,baseline.deployment,control.deployment]).size!==3)
    fail(400,'Use distinct deployments and comparable, ordered observation windows.');
  const objectives=rows(row.objectives,1,24).map(item=>{
    only(item,'name direction limit maxRegression');
    exact(item,['limit','maxRegression']);
    const {direction,limit,maxRegression}=item;
    if((direction!=='atMost'&&direction!=='atLeast')||!Number.isSafeInteger(limit)||
      !Number.isSafeInteger(maxRegression)||maxRegression<0)fail(400,'Provide an integer service objective and regression tolerance.');
    return {name:textField(item.name,120),direction,limit:limit as number,maxRegression:maxRegression as number};
  });
  names(objectives.map(objective=>objective.name),1,24);
  const headDigest=textField(row.headDigest,64);
  if(!/^[0-9a-f]{64}$/.test(headDigest))fail(400,'Bind release evidence to an exact snapshot digest.');
  return {repository:identifier(row.repository),head:identifier(row.head),headDigest,commit:identifier(row.commit),
    build:identifier(row.build),service:identifier(row.service),environment:identifier(row.environment),candidate,baseline,
    control:{...candidateWindow,...control},objectives};
}

export function readMetrics(text:string) {
  const {input:row,exact}=evidence(text);
  only(row,'schemaVersion service environment artifact deployment cohort start end measurements');
  exact(row,['start','end']);
  const {cohort}=row;
  if(cohort!=='candidate'&&cohort!=='baseline'&&cohort!=='control')fail(400,'Choose an observed cohort.');
  const measurements=rows(row.measurements,1,32).map(item=>{
    only(item,'name value samples');
    // A fractional count can round up to the minimum sample threshold
    // in JSON.parse. Validate the original precision before comparing.
    exact(item,['value','samples']);
    if(!Number.isSafeInteger(item.value)||!Number.isSafeInteger(item.samples)||item.samples<1)
      fail(400,'Provide a bounded integer measurement with samples.');
    return {name:textField(item.name,120),value:item.value as number,samples:item.samples as number};
  });
  names(measurements.map(measurement=>measurement.name),1,32);
  return {...window(row.start,row.end),cohort:cohort as (typeof cohorts)[number],service:identifier(row.service),environment:identifier(row.environment),
    artifact:identifier(row.artifact),deployment:identifier(row.deployment),measurements};
}

type Release=ReturnType<typeof readRelease>;
type Metrics=ReturnType<typeof readMetrics>;
const cohorts=['candidate','baseline','control'] as const;

export function assessRelease(target:Target,release:Release|undefined,metrics:Metrics[],now:number) {
  const origin='supplied_snapshot';
  if(!release)return {origin,status:'missing',reason:'Attach the release record for this change.'};
  if(release.repository!==target.repository||release.head!==target.head||release.headDigest!==target.headDigest)
    return {origin,status:'mismatch',reason:'The release record describes a different change.'};
  const {commit,build,service,environment,candidate,baseline,control}=release;
  const correlation={commit,build,service,environment,candidate,baseline,control};
  if(candidate.end>now||now-candidate.end>7*day)
    return {origin,status:'unknown',correlation,reason:'The release window is incomplete or outside the current observation period.'};
  if(new Set(metrics.map(row=>row.cohort)).size!==metrics.length||
    metrics.some(row=>{
      const target=release[row.cohort];
      return row.service!==service||row.environment!==environment||row.artifact!==target.artifact||
        row.deployment!==target.deployment||row.start!==target.start||row.end!==target.end;
    }))return {origin,status:'mismatch',correlation,reason:'The metrics include a different or ambiguous deployment, window or cohort.'};
  const objectives=release.objectives.map(objective=>{
    const values=Object.fromEntries(cohorts.map(cohort=>[cohort,
      metrics.find(row=>row.cohort===cohort)?.measurements.find(entry=>entry.name===objective.name)??null]));
    const candidate=values.candidate?.value;
    if(candidate===undefined)return {objective,values,status:'unknown'};
    const direction=objective.direction==='atMost'?1n:-1n;
    const observed=BigInt(candidate);
    const overLimit=direction*(observed-BigInt(objective.limit))>0n;
    const regressed=[values.baseline,values.control].some(entry=>entry!==null&&
      direction*(observed-BigInt(entry.value))>BigInt(objective.maxRegression));
    const status=overLimit||regressed?'reported_degraded':values.baseline===null||values.control===null?'unknown':'reported_within_objective';
    return {objective,values,status};
  });
  const status=objectives.some(row=>row.status==='reported_degraded')?'reported_degraded':
    objectives.some(row=>row.status==='unknown')?'unknown':'reported_healthy';
  return {origin,status,correlation,objectives};
}
