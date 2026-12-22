import {decodeIntegerRecord,digest,expected,fail,id,isRecord,only,textField,type Data} from '../contracts.ts';
import {Fault} from '../registry.ts';
import {digestText,type PatchTarget} from './patch.ts';
import {summarize,type Summary} from './json-test-reports.ts';

const stages=['baseline','candidate','withheld','retest'] as const;
type Stage=typeof stages[number];
type Finding={fileId:string;line:number;message:string};
type Format='node-tap'|'go-json'|'pytest-json'|'junit-xml';
type TestReport=Omit<Summary,'outcome'>&{format:Format;caseSetDigest?:string};
type Check={checkId:string;checkDigest:string;outcome:Summary['outcome'];receiptId:string;observedAt:number;
  diagnostic?:Finding;testReport?:TestReport};
type Report={stage:Stage;observer:string;checks:Check[];deliveryId:string;revision:string;bundleDigest:string;
  manifestDigest:string;contentDigest:string};
export type CheckTrial={exact:PatchTarget;manifest:Data;createdAt:number;preparedAt:number;sequence:number};
type Input={citation:{fileId:string};record:Report};
type Cell={trial:'original'|'current';stage:Stage;checkId:string;outcome:Check['outcome']|'missing'|'stale';
  fileId?:string;checkDigest?:string;receiptId?:string;observedAt?:number;observer?:string;
  testReport?:TestReport;
  diagnostic?:{fileId:string;name:string;contentDigest:string;line:number;message:string}};

const defaults=new Map<string,Format>([['node','node-tap'],['go','go-json'],['python','pytest-json']]);
export function reportFormat(toolchain:string,requested:unknown):Format{
  const standard=defaults.get(toolchain);
  if(standard&&(requested===undefined||requested===standard))return standard;
  if(requested==='junit-xml'&&(standard||toolchain==='swift'||toolchain==='jvm'))return requested;
  fail(400,'Choose an explicit JUnit XML report or the native test format for a Node, Go or Python plan.');
}
function testReport(input:unknown,checkId:string,outcome:Check['outcome']):TestReport{
  if(!isRecord(input)||checkId==='build'||checkId==='typecheck')fail(400,'Choose a test check for this report.');
  only(input,'format total passed failed skipped caseSetDigest');
  const {format,total,passed,failed,skipped,caseSetDigest}=input;
  if(!['node-tap','go-json','pytest-json','junit-xml'].includes(format)||
    caseSetDigest!==undefined&&!digestText(caseSetDigest)||
    ![total,passed,failed,skipped].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=10000)||
    total!==passed+failed+skipped||outcome!==summarize(passed,failed,skipped).outcome)
    fail(400,'Supply the report format and matching test totals and result.');
  return {format,total,passed,failed,skipped,...(caseSetDigest!==undefined&&{caseSetDigest})};
}

function label(value:unknown){
  if(typeof value!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(value))
    fail(400,'Use a short identifier for each observer, receipt and check.');
  return value;
}
function diagnostic(input:unknown):Finding|undefined{
  if(input===undefined)return;
  if(!isRecord(input))fail(400,'Choose a diagnostic line from the reported patch.');
  only(input,'fileId line message');
  const message=textField(input.message,300);
  if(!Number.isSafeInteger(input.line)||input.line<1||/[\p{Cc}\p{Cf}]/u.test(message)||
    /-----BEGIN .*PRIVATE KEY-----|\b(?:password|secret|access[_-]?token|api[_-]?key|cookie|authorization)\s*[:=]\s*\S+/iu.test(message))
    fail(400,'Provide a single diagnostic line without secret values.');
  return {fileId:id(input.fileId),line:input.line,message};
}
export function readCheckReport(text:string):Report{
  return validateCheckReport(decodeIntegerRecord(text));
}
// A historical receipt may predate strict integer tokens. Never reinterpret
// a rounded value as an exact observation or prevent opening the workspace.
export function retainedCheckReport(text:string):Report|undefined{
  try{return readCheckReport(text)}
  catch(error){
    if(error instanceof Fault&&error.status===400)return;
    throw error;
  }
}
export function validateCheckReport(input:unknown):Report{
  if(!isRecord(input))fail(400,'Choose a version 1 delivery check report.');
  only(input,'schemaVersion kind deliveryId revision bundleDigest manifestDigest contentDigest stage observer checks');
  if(input.schemaVersion!==1||input.kind!=='delivery-checks'||!stages.includes(input.stage)||
    ![input.bundleDigest,input.manifestDigest,input.contentDigest].every(digestText)||
    typeof input.revision!=='string'||!/^[1-9][0-9]{0,2}$/.test(input.revision)||
    !Array.isArray(input.checks)||!input.checks.length||input.checks.length>6)fail(400,'Choose a version 1 delivery check report.');
  const checks=input.checks.map((row:unknown):Check=>{
    if(!isRecord(row))fail(400,'Provide a dated result for each reported check.');
    only(row,'checkId checkDigest outcome receiptId observedAt diagnostic testReport');
    if(!digestText(row.checkDigest)||!['passed','failed','unavailable'].includes(row.outcome)||!Number.isSafeInteger(row.observedAt)||
      row.observedAt<1||row.diagnostic!==undefined&&row.outcome!=='failed')fail(400,'Provide the check definition digest and dated result. Attach diagnostics to failures.');
    return {checkId:label(row.checkId),checkDigest:row.checkDigest,outcome:row.outcome,receiptId:label(row.receiptId),observedAt:row.observedAt,
      ...(row.diagnostic===undefined?{}:{diagnostic:diagnostic(row.diagnostic)}),
      ...(row.testReport===undefined?{}:{testReport:testReport(row.testReport,row.checkId,row.outcome)})};
  });
  return {stage:input.stage,observer:label(input.observer),deliveryId:id(input.deliveryId),revision:input.revision,
    bundleDigest:input.bundleDigest,manifestDigest:input.manifestDigest,contentDigest:input.contentDigest,checks};
}
const baselineIdentity=(trial:CheckTrial)=>digest(trial.exact.files.map(f=>[f.fileId,f.name,f.kind,f.revision,f.beforeDigest]));
// A successor keeps the original baseline, reruns every candidate and
// independent check, then separately retests each failed non-baseline check.
export function repairSteps(policy:Data,failures:number):number{
  return policy.checks.length+policy.withheld.length+failures;
}
export function lateOriginalReport(rows:Cell[],preparedAt:number){
  return rows.some(row=>row.trial==='original'&&row.observedAt!==undefined&&row.observedAt>preparedAt);
}
type CoverageRow=Pick<Cell,'checkId'|'outcome'|'testReport'>;
function changedSuite(rows:CoverageRow[]){
  const suites=new Map<string,TestReport>();
  for(const {checkId,testReport:report} of rows){
    if(!report)continue; // Older receipts carry only the reported check definition.
    const prior=suites.get(checkId);
    if(prior&&(prior.format!==report.format||prior.total!==report.total||
      prior.caseSetDigest&&report.caseSetDigest&&prior.caseSetDigest!==report.caseSetDigest))
      return 'Reported test coverage changed for '+checkId+'. Review the suite and supply all stages with the same test cases and report format.';
    // A count-only receipt must not erase an earlier fingerprint.
    if(!prior||!prior.caseSetDigest)suites.set(checkId,report);
  }
}
// A definition, a count and an identified suite support different claims.
// Compare only completed stages, by check, across both sides of a repair.
// Entirely historical sets keep their supplied-only interpretation.
function incompleteCoverage(rows:CoverageRow[]){
  const levels=new Map<string,'definition'|'counts'|'cases'>();
  for(const {checkId,outcome,testReport} of rows){
    if(outcome!=='passed'&&outcome!=='failed')continue;
    const level=!testReport?'definition':testReport.caseSetDigest?'cases':'counts';
    const prior=levels.get(checkId);
    if(prior&&prior!==level)
      return 'Reported test coverage is incomplete for '+checkId+'. Supply matching test reports and case identities for every completed stage.';
    levels.set(checkId,level);
  }
}
export function changedCoverage(rows:CoverageRow[]){
  return changedSuite(rows)??incompleteCoverage(rows);
}
// Compare the supplied times within each trial. Checks in a stage can run
// concurrently and different stages can share a clock tick. Even with a
// missing middle stage, the other observations must fit the declared order.
function stageOrder(rows:Cell[]){
  const gaps:string[]=[];
  for(const trial of ['original','current']){
    let latest=0,prior:Stage|undefined;
    for(const stage of ['baseline','candidate','withheld'] as const){
      const times=rows.flatMap(row=>row.trial===trial&&row.stage===stage&&row.observedAt!==undefined?[row.observedAt]:[]);
      if(!times.length)continue;
      if(prior&&Math.min(...times)<latest)
        gaps.push('Check the '+trial+' stage times. A '+stage+' observation predates the last '+prior+' observation.');
      const end=Math.max(...times);
      if(end>=latest){latest=end;prior=stage}
    }
  }
  return gaps;
}

// The assessment includes a slot for every check, including missing ones.
// The two catalogs are disjoint. Include retests on both sides so swapping
// roles across the repair cannot confer independence.
function comparisonConflicts(rows:Cell[]){
  const gaps=stageOrder(rows),definitions=new Map<string,string>();
  const withheld=new Set(rows.filter(row=>row.stage==='withheld').map(row=>row.checkId));
  const visible=rows.filter(row=>!withheld.has(row.checkId));
  const authors=new Set(visible.map(row=>row.observer?.toLowerCase()));
  const visibleDefinitions=new Set(visible.map(row=>row.checkDigest));
  const visibleCases=new Set(visible.map(row=>row.testReport?.caseSetDigest).filter(Boolean));
  for(const row of rows){
    const name=row.trial+' '+row.stage+' '+row.checkId;
    if(row.checkDigest){
      const prior=definitions.get(row.checkId);
      if(prior&&prior!==row.checkDigest)gaps.push('Supply the same check definition and fixtures for '+name+'.');
      else definitions.set(row.checkId,row.checkDigest);
    }
    if(!withheld.has(row.checkId))continue;
    const independent=row.stage==='retest'?'the withheld retest '+row.checkId:name;
    if(row.observer&&authors.has(row.observer.toLowerCase()))
      gaps.push('Choose a separate reported observer for '+independent+'.');
    if(row.testReport?.caseSetDigest&&visibleCases.has(row.testReport.caseSetDigest))
      gaps.push('Use a different test suite for '+independent+'. The reported cases duplicate a visible suite.');
    if(row.checkDigest&&visibleDefinitions.has(row.checkDigest))
      gaps.push('Supply an independent case for '+independent+'.');
  }
  return gaps;
}

// A linked repair retains every selected original report. An empty slot
// can still be filled later, but a pinned receipt cannot be replaced.
export function repairEvidenceConflict(rows:Cell[]):string|undefined{
  const conflict=comparisonConflicts(rows)[0]??changedCoverage(rows);
  if(conflict)return conflict;
  const invalid=rows.find(row=>row.outcome==='stale'||row.outcome==='unavailable');
  if(invalid)return 'Replace the '+invalid.outcome+' '+invalid.stage+' receipt for '+invalid.checkId+' before linking a repair.';
  const base=rows.filter(row=>row.stage==='baseline');
  if(base.length&&base.every(row=>row.outcome==='passed'))
    return 'The complete baseline passed. Supply a baseline check that reproduces the defect.';
}

export function assessCheckEvidence(current:CheckTrial,previous:CheckTrial|undefined,inputs:Input[],now:number,scope:string[]){
  const {policy}=current.manifest;
  const trials=previous?[previous,current]:[current];
  if(previous&&(previous.sequence>=current.sequence||previous.exact.repository!==current.exact.repository||
    previous.exact.snapshotRoot!==current.exact.snapshotRoot||
    previous.exact.base!==current.exact.base||previous.exact.head!==current.exact.head||
    previous.exact.taskRevision!==current.exact.taskRevision||baselineIdentity(previous)!==baselineIdentity(current)||
    previous.exact.headDigest===current.exact.headDigest))
    fail(409,'Select an earlier delivery with the same baseline, file revisions and refs, and different proposed bytes.','REPAIR_BASIS');
  const changes=previous?current.exact.files.flatMap((file,index)=>{
    const prior=previous.exact.files[index];
    if(file.afterDigest===prior.afterDigest)return [];
    if(BigInt(file.draftRevision)<=BigInt(prior.draftRevision))fail(409,'The repair requires newer draft revisions.','REPAIR_BASIS');
    return [{fileId:file.fileId,name:file.name,fromRevision:prior.draftRevision,toRevision:file.draftRevision,
      fromDigest:prior.afterDigest,toDigest:file.afterDigest}];
  }):[];
  const cells=new Map<string,Cell>(),receipts=new Set<string>();
  const target=(trial:CheckTrial,stage:Stage)=>({schemaVersion:1,kind:'delivery-checks',deliveryId:trial.manifest.deliveryId,
    revision:trial.manifest.revision,bundleDigest:trial.exact.bundleDigest,manifestDigest:trial.manifest.manifestDigest,
    stage,contentDigest:stage==='baseline'?trial.exact.baseDigest:trial.exact.headDigest});
  const roles=(trial:CheckTrial):Stage[]=>trial===current&&previous?['candidate','withheld','retest']:['baseline','candidate','withheld'];
  for(const {record,citation} of inputs){
    const trial=trials.find(item=>item.manifest.deliveryId===record.deliveryId);
    if(!trial||!roles(trial).includes(record.stage))fail(409,'A selected report belongs to another delivery or verification stage.','CHECK_BASIS');
    expected(record.revision,trial.manifest.revision);
    const pin=target(trial,record.stage);
    if(pin.manifestDigest!==record.manifestDigest||pin.bundleDigest!==record.bundleDigest||pin.contentDigest!==record.contentDigest)
      fail(409,'A selected report describes different patch bytes or checks.','CHECK_BASIS');
    const allowed=record.stage==='withheld'?policy.withheld:record.stage==='retest'?[...policy.checks,...policy.withheld]:policy.checks;
    for(const row of record.checks){
      if(row.testReport)reportFormat(trial.manifest.policy.toolchain,row.testReport.format);
      const key=[record.deliveryId,record.stage,row.checkId].join('/');
      if(!allowed.includes(row.checkId)||cells.has(key)||receipts.has(row.receiptId))
        fail(409,'Supply one distinct receipt for each selected stage and check.','CHECK_CONFLICT');
      receipts.add(row.receiptId);
      let anchor:Cell['diagnostic'];
      if(row.diagnostic){
        const {fileId,line,message}=row.diagnostic,file=trial.exact.files.find(f=>f.fileId===fileId);
        if(!file||line>(record.stage==='baseline'?file.before:file.after).split('\n').length)
          fail(409,'A diagnostic line is outside the exact reported patch.','CHECK_BASIS');
        anchor={fileId,name:file.name,contentDigest:record.stage==='baseline'?file.beforeDigest:file.afterDigest,line,message};
      }
      const stale=row.observedAt<trial.createdAt||row.observedAt<now-7*86400000||row.observedAt>now;
      cells.set(key,{trial:trial===current?'current':'original',stage:record.stage,checkId:row.checkId,
        outcome:stale?'stale':row.outcome,fileId:citation.fileId,checkDigest:row.checkDigest,receiptId:row.receiptId,observer:record.observer,
        observedAt:row.observedAt,...(anchor?{diagnostic:anchor}:{}),...(row.testReport?{testReport:row.testReport}:{})});
    }
  }
  const rows:Cell[]=[],gaps:string[]=[];
  function collect(trial:CheckTrial,stage:Stage,checks:string[]){
    return checks.map(checkId=>{
      const cell:Cell=cells.get([trial.manifest.deliveryId,stage,checkId].join('/'))??
        {trial:trial===current?'current':'original',stage,checkId,outcome:'missing'};
      rows.push(cell);
      const name=cell.trial+' '+stage+' '+checkId;
      if(!['passed','failed'].includes(cell.outcome))gaps.push('Supply a current receipt for '+name+'.');
      else if(cell.outcome==='failed'&&stage!=='baseline'&&trial===current)
        gaps.push('Inspect the reported failure for '+name+'.');
      return cell;
    });
  }
  const base=collect(previous??current,'baseline',policy.checks);
  if(!base.some(r=>r.outcome==='failed'))gaps.push('Supply a baseline check that reproduces the defect.');
  const priorFailures:Cell[]=[];
  for(const trial of trials){
    const candidates=collect(trial,'candidate',policy.checks),withheld=collect(trial,'withheld',policy.withheld);
    if(trial===previous)priorFailures.push(...[...candidates,...withheld].filter(r=>r.outcome==='failed'));
  }
  if(previous){
    if(!priorFailures.length)gaps.push('Supply the failed candidate or withheld check that prompted the repair.');
    if(lateOriginalReport(rows,current.preparedAt))
      gaps.push('Supply original observations recorded no later than the preparation of the repair bundle.');
    if(repairSteps(policy,priorFailures.length)>policy.maxSteps)
      gaps.push('The required retests exceed the original step limit. Review the policy and prepare a new comparison.');
    const currentCheckedAt=Math.max(0,...rows.filter(r=>r.trial==='current').map(r=>r.observedAt??0));
    const retests=collect(current,'retest',priorFailures.map(r=>r.checkId));
    if([...cells.values()].some(r=>r.stage==='retest'&&!priorFailures.some(f=>f.checkId===r.checkId)))
      fail(409,'Choose retest receipts for the reported original failures.','CHECK_BASIS');
    for(const [index,retest] of retests.entries()){
      const failure=priorFailures[index];
      if(retest.observedAt!==undefined&&failure.observedAt!==undefined&&retest.observedAt<=failure.observedAt)
        gaps.push('Supply a retest recorded after the original failure for '+retest.checkId+'.');
      if(retest.observedAt!==undefined&&retest.observedAt<currentCheckedAt)
        gaps.push('The final retest must cover the completed candidate and withheld stages for '+retest.checkId+'.');
    }
  }
  gaps.push(...comparisonConflicts(rows));
  const changed=changedSuite(rows);
  if(changed)gaps.push(changed);
  const report={version:1,mode:'supplied_check_evidence',executionAllowed:false,applicationAllowed:false,effects:[],
    admission:{decision:'denied',reason:'AGENT-1 execution is disabled.'},
    status:gaps.length?'blocked':previous?'reported_repair_for_review':'reported_comparison_for_review',
    observations:rows,gaps,citations:inputs.map(input=>input.citation),
    repair:{attempts:previous?1:0,limit:1,budgetScope:'this_comparison',changedFiles:changes},
    reportTargets:trials.flatMap(trial=>roles(trial).map(stage=>({...target(trial,stage),checks:stage==='retest'?
      priorFailures.map(r=>r.checkId):stage==='withheld'?policy.withheld:policy.checks})))};
  // Existing checkpoints and pinned repairs bind the v1 assessment, including
  // all report bytes in the observations. Keep that identity readable while
  // requiring consistent coverage for any current review or recommendation.
  const assessmentDigest=digest(['delivery.failure.v1',scope,current.manifest.manifestDigest,report]);
  const incomplete=!changed&&incompleteCoverage(rows);
  return {...report,assessmentDigest,...(incomplete&&{status:'blocked',gaps:[...gaps,incomplete]})};
}
