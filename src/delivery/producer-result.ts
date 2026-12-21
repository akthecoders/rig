import {digest,fail,id,isRecord,only,stale,type Data} from '../contracts.ts';
import {reportFormat,validateCheckReport} from './check-evidence.ts';
import {checkCatalog} from './manifest.ts';
import {digestText} from './patch.ts';

// A producer consumes only the reviewed portable fields of the current trial.
// The opaque packet pin binds the private scope and any earlier repair proof.
// No workspace, clock, runtime probe or execution permission is consulted.
type Target={stage:string;checkId:string;contentDigest:string};
function packetFields(packet:unknown):Data&{checks:Target[]}{
  if(!isRecord(packet))fail(400,'Provide the reviewed producer packet.');
  only(packet,'schemaVersion packetDigest deliveryId revision manifestDigest bundleDigest createdAt toolchain checks');
  const {schemaVersion,packetDigest,deliveryId,revision,manifestDigest,bundleDigest,createdAt,toolchain,checks}=packet;
  if(schemaVersion!==2||![packetDigest,manifestDigest,bundleDigest].every(digestText)||
     typeof revision!=='string'||!/^[1-9][0-9]{0,2}$/.test(revision)||!Number.isSafeInteger(createdAt)||createdAt<1||
     !Array.isArray(checks)||checks.length<3||checks.length>12)fail(400,'Provide a version 2 producer packet.');
  const catalog=checkCatalog(toolchain);
  for(const check of checks){
    only(check,'stage checkId contentDigest');
    if(!digestText(check.contentDigest))fail(400,'Provide the content digest for each check target.');
  }
  // Reconstruct the permitted order. A repair repeats only the subset of
  // failures from the visible and independent checks, in that order.
  const selected=(stage:string,allowed:readonly string[])=>allowed.filter(checkId=>
    checks.some(check=>check.stage===stage&&check.checkId===checkId));
  const visible=selected('candidate',catalog.visible).sort();
  const independent=selected('withheld',catalog.withheld).sort();
  const repair=checks[0].stage!=='baseline';
  const retests=selected('retest',[...visible,...independent]);
  const head=checks.find(check=>check.stage==='candidate')?.contentDigest;
  const targets=(stage:string,names:string[])=>names.map(checkId=>({stage,checkId,
    contentDigest:stage==='baseline'?checks[0].contentDigest:head}));
  const expected=[...targets('baseline',repair?[]:visible),...targets('candidate',visible),
    ...targets('withheld',independent),...targets('retest',repair?retests:[])];
  if(!visible.length||!independent.length||repair&&!retests.length||checks.length!==expected.length||
     expected.some(({stage,checkId,contentDigest},i)=>checks[i].stage!==stage||checks[i].checkId!==checkId||
       checks[i].contentDigest!==contentDigest))fail(400,'Use the original ordered check targets for this packet.');
  return {schemaVersion,packetDigest,deliveryId:id(deliveryId),revision,manifestDigest,bundleDigest,createdAt,toolchain,checks:expected};
}

// The local assessment still covers case fingerprints, diagnostics, file
// revisions and citations. None of those belong in a portable receipt.
export function portableResultRow({stage,checkId,checkDigest,observer,receiptId,observedAt,outcome,testReport}:Data){
  const row={stage,checkId,checkDigest,observer,receiptId,observedAt,outcome};
  if(!testReport)return row;
  const {format,total,passed,failed,skipped}=testReport;
  return {...row,testReport:{format,total,passed,failed,skipped}};
}

// Accept ordinary delivery-checks objects for this exact target. Reports
// may group checks differently or arrive in any order.
export function suppliedReportRows(packet:unknown,reports:unknown):Data[]{
  const {deliveryId,revision,bundleDigest,manifestDigest,toolchain,checks}=packetFields(packet);
  if(!Array.isArray(reports)||!reports.length||reports.length>checks.length)fail(400,'Supply the reports for this packet.');
  const rows=new Map<Target,Data>(),receipts=new Set<string>();
  for(const input of reports){
    const report=validateCheckReport(input);
    const {stage,observer,contentDigest}=report;
    if(report.deliveryId!==deliveryId||report.revision!==revision||report.manifestDigest!==manifestDigest||
       report.bundleDigest!==bundleDigest)fail(400,'Select reports for this exact delivery, revision and manifest.');
    for(const check of report.checks){
      const target=checks.find(t=>t.stage===stage&&t.checkId===check.checkId);
      if(!target||target.contentDigest!==contentDigest||rows.has(target)||receipts.has(check.receiptId))
        fail(400,'Supply one distinct receipt per check for the exact stage and content.');
      if(check.testReport)reportFormat(toolchain,check.testReport.format);
      receipts.add(check.receiptId);
      rows.set(target,portableResultRow({...check,stage,observer}));
    }
  }
  if(rows.size!==checks.length)fail(400,'Include every check required by this packet.');
  return checks.map(target=>rows.get(target)!);
}

function attemptWindow(attempt:unknown,completedAt:unknown,createdAt:number){
  if(!isRecord(attempt))fail(400,'Provide the exact attempt for this packet.');
  only(attempt,'attemptId epoch requestedAt state');
  const {epoch,requestedAt,state}=attempt,attemptId=id(attempt.attemptId);
  if(state!==undefined&&!['reserved','unknown','cancelled','denied'].includes(state)||
     !Number.isSafeInteger(epoch)||epoch<1||!Number.isSafeInteger(requestedAt)||requestedAt<createdAt||
     typeof completedAt!=='number'||!Number.isSafeInteger(completedAt)||completedAt<requestedAt||
     completedAt-requestedAt>7*86400000)fail(400,'Provide a valid attempt and completion time for this delivery revision.');
  return {attemptId,epoch,requestedAt,completedAt};
}

export function suppliedResultDigest(packet:unknown,attempt:unknown,rows:unknown,completedAt:unknown):string{
  const pin=packetFields(packet);
  const window=attemptWindow(attempt,completedAt,pin.createdAt);
  const {attemptId,epoch,requestedAt}=window;
  if(!Array.isArray(rows)||rows.length!==pin.checks.length)fail(400,'Supply exactly one row per packet check.');
  // Use the ordinary check validator for normalized rows as well. Reject
  // private fields at this boundary instead of silently hashing a subset.
  const reports=rows.map(row=>{
    only(row,'stage checkId checkDigest observer receiptId observedAt outcome testReport');
    const {stage,observer,...check}=row;
    if(check.testReport!==undefined)only(check.testReport,'format total passed failed skipped');
    const {deliveryId,revision,bundleDigest,manifestDigest}=pin;
    return {schemaVersion:1,kind:'delivery-checks',stage,observer,deliveryId,revision,bundleDigest,manifestDigest,
      contentDigest:pin.checks.find(t=>t.stage===stage)?.contentDigest,checks:[check]};
  });
  const ordered=suppliedReportRows(pin,reports);
  if(ordered.some(row=>row.observedAt<requestedAt||row.observedAt>window.completedAt))
    fail(400,'Check times must fall between the attempt request and reported completion.');
  // State and completion are observer claims. Different observers can
  // attest the same result after cancellation or at different times.
  return digest(['delivery.supplied-result.v2',pin,{attemptId,epoch,requestedAt},ordered]);
}

// The result digest is shared by observers. This separate envelope binds
// one completion time and one pair of opaque receipt labels to that result.
// It detects a torn copy, never establishes who supplied the observation.
function handoff(packetDigest:unknown,window:ReturnType<typeof attemptWindow>,resultDigest:unknown,receipt:unknown){
  if(!digestText(packetDigest)||!digestText(resultDigest)||!isRecord(receipt))
    fail(400,'Include the result, packet and receipt for this handoff.');
  only(receipt,'observerId receiptId');
  const {observerId,receiptId}=receipt;
  if(![observerId,receiptId].every(label=>typeof label==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.:@-]{0,119}$/.test(label)))
    fail(400,'Use opaque observer and receipt identifiers.');
  const fields={schemaVersion:2,kind:'delivery-supplied-handoff',packetDigest,...window,
    resultDigest,receipt:{observerId,receiptId}};
  return {...fields,handoffDigest:digest(['delivery.supplied-handoff.v2',fields])};
}

export function suppliedHandoff(packet:unknown,attempt:unknown,reports:unknown,completedAt:unknown,receipt:unknown){
  const pin=packetFields(packet);
  const rows=suppliedReportRows(pin,reports);
  const resultDigest=suppliedResultDigest(pin,attempt,rows,completedAt);
  return handoff(pin.packetDigest,attemptWindow(attempt,completedAt,pin.createdAt),resultDigest,receipt);
}

// Convert only the reviewed handoff. The ordinary packet, attempt, check
// and history verifiers remain responsible for deciding what it supports.
export function handoffObservation(input:unknown,attempt:unknown,packetDigest:unknown){
  if(!isRecord(input))fail(400,'Provide a supplied result handoff.');
  only(input,'schemaVersion kind packetDigest attemptId epoch requestedAt completedAt resultDigest receipt handoffDigest');
  if(input.schemaVersion!==2||input.kind!=='delivery-supplied-handoff'||!digestText(input.handoffDigest))
    fail(400,'Use an intact version 2 supplied result handoff.');
  const {attemptId,epoch,requestedAt,completedAt}=input;
  const window=attemptWindow({attemptId,epoch,requestedAt},completedAt,1);
  const checked=handoff(input.packetDigest,window,input.resultDigest,input.receipt);
  if(checked.handoffDigest!==input.handoffDigest||checked.packetDigest!==packetDigest||!isRecord(attempt)||
     attemptId!==attempt.attemptId||epoch!==attempt.epoch||requestedAt!==attempt.requestedAt)stale();
  return {kind:'effectCommitted',attemptId,epoch,observedAt:completedAt,packetDigest:checked.packetDigest,
    resultDigest:checked.resultDigest,...checked.receipt};
}
