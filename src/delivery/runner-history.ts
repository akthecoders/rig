import type {DatabaseSync} from 'node:sqlite';
import {canonical,decode,digest,fail,isRecord,stale,type Data} from '../contracts.ts';
import type {Source} from '../documents/model.ts';
import {snapshotEvidenceId} from '../snapshot-evidence.ts';
import {runnerAttemptWindow} from '../isolation/preparation.ts';
import {assessRuntimeEvidence,reusedRunnerIdentities,runnerAttemptKey,runnerCheckIdentities,runnerIdentities,
  type RunnerIdentity} from '../isolation/runtime-evidence.ts';
import {readCheckReport,retainedCheckReport} from './check-evidence.ts';
import {portableResultRow,suppliedResultDigest} from './producer-result.ts';
import {checkpoint} from './runner-checkpoint.ts';

// Index explicit private saves, never reads. Only the original file contains
// observations. Its removal must not silently restore a conflicting sibling.
export const runnerHistorySchema=`
-- runner-history.v1: index canonical rehearsal files and missing legacy receipts
CREATE TABLE adaptive_runner_history (
 project_id TEXT NOT NULL, work_item_id TEXT NOT NULL, task_id TEXT NOT NULL,
 session_id TEXT NOT NULL, principal_id TEXT NOT NULL, delivery_id TEXT NOT NULL,
 revision INTEGER NOT NULL, attempt_key TEXT NOT NULL, file_id TEXT NOT NULL,
 checkpoint_digest TEXT NOT NULL, provenance TEXT NOT NULL CHECK(json_valid(provenance)),
 PRIMARY KEY(project_id,work_item_id,task_id,session_id,principal_id,delivery_id,revision,attempt_key,file_id),
 FOREIGN KEY(project_id,work_item_id,task_id,session_id,principal_id,delivery_id,revision)
 REFERENCES adaptive_delivery_events ON DELETE CASCADE
) STRICT;`;

type Report=ReturnType<typeof readCheckReport>;
type Account={record:Data;reports:Report[]};
type Claim={key:string;value:string};
type Bindings={version:1;committed:boolean;identities:RunnerIdentity[];provisional:RunnerIdentity[]};
type Provenance={source?:Source;reports:{fileId:string;source?:Source;claims:Claim[]}[];bindings?:Bindings};
type Entry={key:string;fileId:string;hash:string;provenance:Provenance};
type Block='unavailable'|'conflict'|'runtime';
const where='project_id=? AND work_item_id=? AND task_id=? AND session_id=? AND principal_id=? AND delivery_id=? AND revision=?';
const identity=runnerAttemptKey;
function claims({manifestDigest,stage,observer,checks}:Report):Claim[]{
  // A different file or grouping can carry the same receipt. Compare the
  // complete validated row, including private diagnostics and test coverage.
  return checks.map(check=>({key:digest(['delivery.runner-report.v1',manifestDigest,check.receiptId]),
    value:digest([stage,observer,check])}));
}
function changedReceipt(rows:Claim[]){
  const seen=new Map<string,string>();
  for(const {key,value} of rows){
    if(seen.has(key)&&seen.get(key)!==value)return true;
    seen.set(key,value);
  }
  return false;
}

// A different receipt or observer can corroborate the same result. A new
// name must not hide a changed result, check definition or test population.
// Keep each slot within one attempt. The original and repaired trials may
// legitimately report opposite outcomes for the same check.
function changedResult(reports:Report[]){
  const seen=new Map<string,string>();
  for(const {deliveryId,manifestDigest,contentDigest,stage,checks} of reports){
    for(const {checkId,checkDigest,outcome,testReport,diagnostic} of checks){
      const slot=digest([deliveryId,manifestDigest,stage,checkId]);
      const value=digest([contentDigest,checkDigest,outcome,testReport,diagnostic]);
      if(seen.has(slot)&&seen.get(slot)!==value)return true;
      seen.set(slot,value);
    }
  }
  return false;
}

// Bind a commitment only to the complete selection saved alongside it. A
// partial checkpoint, a sibling's reports or a later corroborating receipt
// cannot establish which result the original observer meant to describe.
function savedMismatch({record,reports}:Account,basis:()=>{createdAt:number;previous?:string}){
  if(record.schemaVersion!==2)return false;
  const committed:Data[]=record.observations.filter((row:Data)=>row.kind==='effectCommitted');
  if(!committed.length)return false;
  const {deliveryId,revision,packetDigest,policy,attempt}=record;
  const current=reports.filter(report=>report.deliveryId===deliveryId);
  if(!current.length)return false;
  const {createdAt,previous}=basis();
  if(attempt.requestedAt<createdAt)return false;
  const {bundleDigest,manifestDigest}=current[0];
  if(current.some(r=>r.revision!==revision||r.bundleDigest!==bundleDigest||r.manifestDigest!==manifestDigest))return false;
  // A repaired trial omits the baseline and repeats each original failure
  // in policy order. Original reports are not themselves producer rows.
  const failed=new Set(reports.filter(r=>r.deliveryId===previous&&(r.stage==='candidate'||r.stage==='withheld'))
    .flatMap(r=>r.checks.filter(c=>c.outcome==='failed').map(c=>c.checkId)));
  const retest=[...policy.checks,...policy.withheld].filter(id=>failed.has(id));
  if(previous&&!retest.length)return false;
  const slots=(stage:string,ids:string[])=>ids.map(checkId=>({stage,checkId}));
  const required=[...slots('baseline',previous?[]:policy.checks),...slots('candidate',policy.checks),
    ...slots('withheld',policy.withheld),...slots('retest',retest)];
  const selected=current.flatMap(({stage,observer,contentDigest,checks})=>
    checks.map(check=>({...check,stage,observer,contentDigest})));
  if(required.length!==selected.length)return false;
  const checks=[];
  for(const {stage,checkId} of required){
    const row=selected.find(check=>check.stage===stage&&check.checkId===checkId);
    if(!row)return false;
    checks.push({stage,checkId,contentDigest:row.contentDigest});
  }
  const completedAt=Math.min(...committed.map(row=>row.observedAt));
  // Keep timing contradictions with checkTiming, including partial sets.
  if(selected.some(row=>row.observedAt<attempt.requestedAt||row.observedAt>completedAt))return false;
  const expected=suppliedResultDigest({schemaVersion:2,packetDigest,deliveryId,revision,manifestDigest,
    bundleDigest,createdAt,toolchain:policy.toolchain,checks},attempt,selected.map(portableResultRow),completedAt);
  return committed.some(row=>row.resultDigest!==expected);
}

function checkTiming(deliveryId:string,records:Data[],reports:Report[]){
  let request=0,start=0,end=Infinity;
  for(const {attempt,observations} of records){
    request=Math.max(request,attempt.requestedAt);
    for(const row of observations){
      if(row.kind==='effectCommitted')end=Math.min(end,row.observedAt);
      // The receipt itself may arrive after the checks. Only the supplied
      // start time narrows the lower bound, never the observation time.
      if(row.kind==='runtime')start=Math.max(start,row.runtime.startedAt);
    }
  }
  // An uncommitted comparison without a runtime has no execution window.
  // runnerDecision can still report stale or premature inputs as outside
  // the attempt without treating those provisional reports as a conflict.
  if(!start&&end===Infinity)return;
  let outside=false;
  for(const report of reports)if(report.deliveryId===deliveryId){
    for(const check of report.checks){
      // Even a partial runtime claim pins the start. Another receipt about
      // cleanup can never resolve a check that predates that start.
      if(check.observedAt<start)return 'check_before_runtime_start';
      if(check.observedAt<request||check.observedAt>end)outside=true;
    }
  }
  if(outside)return 'outside_commit_window';
}

// The manifest budgets one step per stage/check slot, including a separate
// retest. Use only reported final results as a floor. Legacy records and
// earlier trial reports cannot increase the count for this attempt.
function tooFewSteps(deliveryId:string,runtime:ReturnType<typeof assessRuntimeEvidence>,accounts:Account[],linked:Report[]=[]){
  if(runtime.status!=='reported'||runtime.stopReason!=='completed'||!runtime.usage)return false;
  const current=accounts.filter(({record})=>(record.resultVersion??record.schemaVersion)===2);
  if(!current.some(({record})=>record.observations.some((row:Data)=>row.kind==='runtime'&&row.runtime.usage)))return false;
  const slots=new Set<string>();
  for(const {deliveryId:trial,stage,checks} of [...current.flatMap(item=>item.reports),...linked]){
    if(trial!==deliveryId)continue;
    for(const check of checks)if(check.outcome==='passed'||check.outcome==='failed')slots.add(stage+'/'+check.checkId);
  }
  return runtime.usage.steps<slots.size;
}

function insert(db:DatabaseSync,scope:string[],deliveryId:string,revision:string,key:string,fileId:string,
  hash:string,provenance:Provenance){
  db.prepare('INSERT INTO adaptive_runner_history VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(...scope,deliveryId,Number(revision),key,fileId,hash,canonical(provenance));
}

function exactRecord(file:Data,scope:string[],deliveryId:string,revision:string,hash:string){
  if(file.kind!=='rehearsal'||file.revision!==1||file.name!=='Checks/Runner-'+hash+'.json')return;
  const saved=decode(file.content);
  const version=saved.schemaVersion;
  if((version!==1&&version!==2)||saved.deliveryId!==deliveryId||saved.revision!==revision||
     saved.kind!=='delivery-runner-observations'||!isRecord(saved.attempt)||
     !Array.isArray(saved.observations)||!Array.isArray(saved.evidenceFileIds))return;
  const expected=checkpoint(scope,saved,version);
  if(hash===expected.checkpointDigest&&file.content===canonical(expected.record))return saved;
}

// One migration pass over the daemon's own private records. Never assign
// new grants. The original patch establishes the historical grant epoch.
export function backfillRunnerHistory(db:DatabaseSync){
  const deliveries=db.prepare(`SELECT project_id,work_item_id,task_id,session_id,principal_id,body
    FROM adaptive_delivery_events WHERE project_id=? AND principal_id=? AND delivery_id=? AND revision=1`);
  const existing=db.prepare(`SELECT revision FROM adaptive_delivery_events WHERE project_id=? AND work_item_id=?
    AND task_id=? AND session_id=? AND principal_id=? AND delivery_id=? ORDER BY revision`);
  const file=db.prepare('SELECT * FROM source_entries WHERE project_id=? AND principal_id=? AND file_id=?');
  const seen=new Set<string>(),unavailable=new Set<string>();
  function include(project:string,principal:string,deliveryId:string,fileId:string,hash:string,required:boolean){
    const tag=canonical([project,principal,fileId]);
    if(seen.has(tag))return;
    const matches=deliveries.all(project,principal,deliveryId);
    if(matches.length!==1)return;
    const row=matches[0],scope=[project,String(row.work_item_id),String(row.task_id),String(row.session_id),principal];
    const revisions=existing.all(...scope,deliveryId).map(r=>String(r.revision));
    const base=file.get(project,principal,fileId);
    const record=base?.revision===1?decode(String(base.content)):undefined;
    const saved=record&&base&&revisions.includes(record.revision)&&exactRecord(base,scope,deliveryId,record.revision,hash);
    if(!saved){
      // Some legacy receipts predate the attempt index. Without the file
      // their attempt and revision cannot be inferred. Bound uncertainty
      // to the original delivery's existing revisions.
      const loss=canonical([scope,deliveryId]);
      if(required&&!unavailable.has(loss)){
        unavailable.add(loss);
        for(const revision of revisions)insert(db,scope,deliveryId,revision,'',fileId,hash,{reports:[]});
      }
    }else{
      const grant=JSON.parse(String(row.body)).bundle.files[0].source as Source;
      const reference=(key:string,item:Data):Source=>({...grant,revision:'1',
        evidenceId:snapshotEvidenceId({fileId:key,baseDigest:item.base_digest,draftRevision:'0'},scope[3])});
      const reports=saved.evidenceFileIds.map((key:string)=>{
        const report=file.get(project,principal,key);
        // Legacy saves did not retain report versions outside the original
        // assessment. Never backfill a newer revision as the original.
        const record=report?.kind==='ci'&&report.revision===1&&retainedCheckReport(String(report.content));
        if(!record||!report)return {fileId:key,claims:[]};
        return {fileId:key,source:reference(key,report),claims:claims(record)};
      });
      insert(db,scope,deliveryId,saved.revision,identity(saved.attempt),fileId,hash,{source:reference(fileId,base!),reports});
    }
    seen.add(tag);
  }
  for(const row of db.prepare("SELECT project_id,principal,result FROM local_receipts WHERE operation='delivery.runnerSave'").iterate()){
    const {fileId,deliveryId,checkpointDigest}=JSON.parse(String(row.result));
    if(fileId&&deliveryId){
      const prior=checkpointDigest??/^Checks\/Runner-([0-9a-f]{64})\.json$/.exec(
        String(file.get(row.project_id,row.principal,fileId)?.name))?.[1]??'';
      include(String(row.project_id),String(row.principal),deliveryId,fileId,prior,true);
    }
  }
  // Older general-purpose request receipts retained only identifiers.
  for(const row of db.prepare("SELECT * FROM source_entries WHERE kind='rehearsal' AND revision=1").iterate()){
    const key=String(row.file_id),hash=/^Checks\/Runner-([0-9a-f]{64})\.json$/.exec(String(row.name))?.[1];
    if(hash)include(String(row.project_id),String(row.principal_id),decode(String(row.content)).deliveryId,key,hash,false);
  }
}

function contradictions(records:Data[]){
  const receipts=new Map<string,string>(),effects=new Set<string>(),fences=new Set<string>();
  const bindings=new Set<string>(),reasons=new Set<string>();
  let denied=false;
  for(const {attempt,packetDigest,observations} of records){
    bindings.add(digest([packetDigest,attempt.requestedAt]));
    if(attempt.state==='denied')denied=true;
    for(const row of observations){
      const claim=digest(row),prior=receipts.get(row.receiptId);
      if(prior&&prior!==claim)reasons.add('receipt_changed');
      receipts.set(row.receiptId,claim);
      if(row.kind==='effectCommitted')effects.add(row.resultDigest);
      if(row.kind==='noEffectFinal')fences.add(row.fenceDigest);
      if(row.kind==='admissionDenied')denied=true;
    }
  }
  if(bindings.size>1)reasons.add('attempt_changed');
  if(effects.size>1)reasons.add('different_results');
  if(fences.size>1)reasons.add('different_fences');
  if(effects.size&&(fences.size||denied))reasons.add('effect_and_no_effect');
  return [...reasons].sort();
}

export function historyMessage(block:Block){
  if(block==='runtime')
    return 'A linked attempt has unresolved runtime or cleanup evidence. Inspect its checkpoints and save any missing facts for that same attempt before continuing. Do not retry.';
  return block==='conflict'?
    'Saved or supplied runner observations conflict. Inspect the receipts for this attempt. Do not retry it.':
    'A saved runner checkpoint or its report changed or lost access. Inspect the original evidence or start a separate comparison. Do not retry this attempt.';
}

function bindings(record:Data,reports:Report[]):Bindings{
  const committed:boolean=record.observations.some((row:Data)=>row.kind==='effectCommitted');
  return {version:1,committed,identities:runnerIdentities(record,reports),
    provisional:committed?[]:runnerCheckIdentities(record.deliveryId,reports)};
}

function validBindings(pins:Bindings|undefined):pins is Bindings{
  // At most two identities per observation, plus the selected report rows.
  return pins?.version===1&&typeof pins.committed==='boolean'&&Array.isArray(pins.identities)&&
    Array.isArray(pins.provisional)&&pins.identities.length+pins.provisional.length<=2*16+21*6&&
    (!pins.committed||!pins.provisional.length)&&
    pins.provisional.every(row=>row?.reason==='check_receipt_reused')&&
    [...pins.identities,...pins.provisional].every(row=>isRecord(row)&&
      ['runtime_reused','observation_reused','check_receipt_reused'].includes(row.reason)&&
      typeof row.hash==='string'&&/^[a-f0-9]{64}$/.test(row.hash));
}

function runtimeCoverage(records:Data[]):{
  runtimeEvidence:ReturnType<typeof assessRuntimeEvidence>;runtimeBlock?:{issues:string[];message:string}
}{
  const runtimeEvidence=assessRuntimeEvidence(records);
  const {status,issues,stopReason,cancelRequestedAt}=runtimeEvidence;
  // Ordinary legacy receipts made no runtime claim. A claimed cancellation
  // or partial runtime cannot be silently treated as such a legacy receipt.
  if(status==='unreported'&&!issues.length)return {runtimeEvidence};
  if(status!=='reported')return {runtimeEvidence,runtimeBlock:{issues,message:runtimeEvidence.message}};
  if(cancelRequestedAt!==undefined&&stopReason!=='cancelled')
    return {runtimeEvidence,runtimeBlock:{issues:['cancellation_unconfirmed'],
      message:'A cancellation was requested but the stop record does not confirm cancellation. Inspect the original receipts. Do not retry.'}};
  if(stopReason!=='completed')return {runtimeEvidence,runtimeBlock:{issues:['abnormal_stop'],
    message:'The supplied runtime stopped without ordinary completion. Inspect the stop and any reported effects. Do not retry.'}};
  return {runtimeEvidence};
}

export function runnerHistory(db:DatabaseSync,scope:string[],ctx:Data){
  function entries(deliveryId:string,revision:string):Entry[]{
    const sql='SELECT attempt_key,file_id,checkpoint_digest,provenance FROM adaptive_runner_history WHERE '+where+
      ' ORDER BY attempt_key,file_id LIMIT 129';
    const rows=db.prepare(sql).all(...scope,deliveryId,Number(revision));
    if(rows.length>128)fail(409,'Saved runner history exceeds the review limit. Start a separate comparison.','RUNNER_HISTORY');
    return rows.map(row=>({key:String(row.attempt_key),fileId:String(row.file_id),hash:String(row.checkpoint_digest),
      provenance:JSON.parse(String(row.provenance))}));
  }
  function read(deliveryId:string,revision:string,entry:Entry,cache:Map<string,Report>){
    const {source,reports}=entry.provenance;
    if(!source||!ctx.sourceAllowed(source,true)||reports.some(r=>!r.source||!ctx.sourceAllowed(r.source,true)))return;
    const file=db.prepare('SELECT kind,name,revision,content FROM source_entries WHERE project_id=? AND principal_id=? AND file_id=?')
      .get(scope[0],scope[4],entry.fileId);
    const saved=file&&exactRecord(file,scope,deliveryId,revision,entry.hash);
    if(!saved||identity(saved.attempt)!==entry.key||saved.evidenceFileIds.length!==reports.length)return;
    // Historical indexes store receipt hashes only. Reconstruct the slots
    // from the exact, still-authorized files. A cache lasts one synchronous
    // comparison, and each reference above must independently remain current.
    const records:Report[]=[];
    for(const [i,{fileId,claims:pinned}] of reports.entries()){
      if(saved.evidenceFileIds[i]!==fileId)return;
      let report=cache.get(fileId);
      if(!report){
        const row=db.prepare("SELECT content,revision,base_digest FROM source_entries WHERE project_id=? AND principal_id=? AND file_id=? AND kind='ci'")
          .get(scope[0],scope[4],fileId);
        if(!row||digest([fileId,row.revision,row.content])!==row.base_digest)return;
        report=retainedCheckReport(String(row.content));
        if(!report)return;
        cache.set(fileId,report);
      }
      if(digest(claims(report))!==digest(pinned))return;
      records.push(report);
    }
    const pinned=entry.provenance.bindings;
    if(pinned!==undefined&&digest(pinned)!==digest(bindings(saved,records)))return;
    return {record:saved,reports:records};
  }
  // A removed sibling contributes only its original opaque identities. Never
  // open withdrawn files or return another attempt's observations. For old
  // rows without an index, reconstruct only from still-authorized sources.
  function inventory(deliveryId:string,revision:string,current?:{record:Data;reports:Report[]}){
    const all=entries(deliveryId,revision);
    const cache=new Map<string,Report>(),loaded=new Map<Entry,ReturnType<typeof read>>();
    let basis:{createdAt:number;previous?:string}|undefined;
    function resultBasis(){
      if(!basis){
        const row=db.prepare("SELECT created_at,json_extract(body,'$.repair.previousDeliveryId') AS original FROM adaptive_delivery_events WHERE "+where)
          .get(...scope,deliveryId,Number(revision));
        if(!row)stale();
        basis={createdAt:Number(row.created_at),...(typeof row.original==='string'&&{previous:row.original})};
      }
      return basis;
    }
    function authorized(entry:Entry){
      if(!loaded.has(entry))loaded.set(entry,read(deliveryId,revision,entry,cache));
      return loaded.get(entry);
    }
    const indexed:{key:string;pins:Bindings}[]=[];
    let unavailable=false;
    for(const entry of all){
      let pins=entry.provenance.bindings;
      if(pins===undefined){
        const saved=authorized(entry);
        if(saved)pins=bindings(saved.record,saved.reports);
      }
      if(!entry.key||!validBindings(pins)){
        unavailable=true;
        continue;
      }
      indexed.push({key:entry.key,pins});
    }
    if(current)indexed.push({key:identity(current.record.attempt),pins:bindings(current.record,current.reports)});
    const committed=new Set(indexed.filter(row=>row.pins.committed).map(row=>row.key));
    const claims=indexed.map(({key,pins})=>({attemptKey:key,identities:
      committed.has(key)?[...pins.identities,...pins.provisional]:pins.identities}));
    return {all,authorized,unavailable,claims,reused:reusedRunnerIdentities(claims),
      mismatch:(account:Account)=>savedMismatch(account,resultBasis)};
  }
  function append(saved:Data,reviewed:Data,resolve:(id:string)=>Source){
    const {deliveryId,revision,attempt,evidenceFileIds}=reviewed;
    if(entries(deliveryId,revision).length>=128)fail(413,'Saved runner history limit reached for this revision.');
    const records:Report[]=[];
    const reports=evidenceFileIds.map((fileId:string)=>{
      const source=resolve(fileId);
      const row=db.prepare('SELECT content FROM source_entries WHERE project_id=? AND principal_id=? AND file_id=? AND kind=?')
        .get(scope[0],scope[4],fileId,'ci');
      if(!row)stale();
      const report=readCheckReport(String(row.content));
      records.push(report);
      return {fileId,source,claims:claims(report)};
    });
    insert(db,scope,deliveryId,revision,identity(attempt),saved.fileId,saved.checkpointDigest,
      {source:resolve(saved.fileId),reports,bindings:bindings(reviewed,records)});
  }
  function selection(deliveryId:string,revision:string,files:string[],records:()=>Report[],attemptKey?:string):Block|undefined{
    if(!files.length&&!attemptKey)return;
    const {all,authorized,unavailable,claims:identities,reused,mismatch}=inventory(deliveryId,revision);
    if(unavailable)return 'unavailable';
    if(!all.length)return;
    const supplied=records().filter(r=>r.deliveryId===deliveryId);
    const selected=supplied.flatMap(claims);
    const hashes=new Set(selected.map(row=>row.key));
    const implicated=new Set(all.filter(({provenance})=>provenance.reports.some(r=>
      files.includes(r.fileId)||r.claims.some(row=>hashes.has(row.key)))).map(entry=>entry.key));
    // Renaming the file or changing the manifest cannot free a committed
    // check receipt for another attempt on this delivery revision.
    const checks=new Set(runnerCheckIdentities(deliveryId,supplied).map(row=>row.hash));
    for(const group of identities)if(group.identities.some(row=>checks.has(row.hash)))implicated.add(group.attemptKey);
    if(attemptKey)implicated.add(attemptKey);
    const grouped=new Map<string,Account[]>();
    for(const entry of all){
      if(!implicated.has(entry.key))continue;
      const saved=authorized(entry);
      if(!saved)return 'unavailable';
      const group=grouped.get(entry.key)??[];
      group.push(saved);
      selected.push(...entry.provenance.reports.flatMap(r=>r.claims));
      grouped.set(entry.key,group);
    }
    if(changedReceipt(selected))return 'conflict';
    let blocked:Block|undefined;
    for(const [key,group] of grouped){
      const linked=key===attemptKey?supplied:[];
      const records=group.map(item=>item.record),reports=[...group.flatMap(item=>item.reports),...linked];
      const coverage=runtimeCoverage(records);
      if(reused.has(key)||coverage.runtimeEvidence.status==='conflict'||contradictions(records).length||
        changedResult(reports)||checkTiming(deliveryId,records,reports)||
        tooFewSteps(deliveryId,coverage.runtimeEvidence,group,linked)||group.some(mismatch))return 'conflict';
      if(coverage.runtimeBlock)blocked='runtime';
    }
    return blocked;
  }
  // Only summarize a checkpoint after read() has revalidated both the
  // checkpoint and every report. Count the supplied observations without
  // inferring an effect from a saved state or combining sibling accounts.
  function describe(fileId:string,record:Data,checkpointDigest:string,now:number){
    const {attemptId,epoch,state,requestedAt}=record.attempt;
    const reportedReceipts:Record<string,number>={admissionDenied:0,effectCommitted:0,noEffectFinal:0,runtime:0};
    let attemptWindow=runnerAttemptWindow(requestedAt,now);
    for(const row of record.observations){
      if(!isRecord(row)||typeof row.kind!=='string'||!Object.hasOwn(reportedReceipts,row.kind)||!Number.isSafeInteger(row.observedAt)||
          row.observedAt<requestedAt){
        attemptWindow='unavailable';
        break;
      }
      reportedReceipts[row.kind]++;
      if(attemptWindow==='within_window'&&row.observedAt>now)attemptWindow='future';
    }
    return {fileId,checkpointDigest,attemptWindow,...(attemptWindow!=='unavailable'&&{reportedReceipts}),
      version:record.schemaVersion,observations:record.observations.length,
      selectedReports:record.evidenceFileIds.length,attemptId,epoch,state,requestedAt};
  }
  function list(deliveryId:string,revision:string){
    const cache=new Map<string,Report>(),now=Date.now();
    return entries(deliveryId,revision).flatMap(entry=>{
      const saved=read(deliveryId,revision,entry,cache);
      return saved?[describe(entry.fileId,saved.record,entry.hash,now)]:[];
    });
  }
  function reconcile(result:Data,supplied:Report[],evidenceBlock?:Block):Data{
    const {deliveryId,revision,attempt,checkpointDigest}=result;
    const key=identity(attempt);
    const index=inventory(deliveryId,revision,{record:result,reports:supplied});
    const related=index.all.filter(entry=>!entry.key||entry.key===key);
    const visible=related.flatMap(entry=>{
      const saved=index.authorized(entry);
      return saved?[{fileId:entry.fileId,hash:entry.hash,...saved,claims:entry.provenance.reports.flatMap(r=>r.claims)}]:[];
    });
    const now=Date.now();
    const checkpoints=visible.map(({fileId,record,hash})=>describe(fileId,record,hash,now));
    const prior=visible.map(item=>item.record),records=[result,...prior];
    const reports=[...supplied,...visible.flatMap(item=>item.reports)];
    const reasons=contradictions(records);
    const reused=index.reused.get(key)??[];
    reasons.push(...reused);
    const coverage=runtimeCoverage(records);
    const {runtimeEvidence}=coverage;
    if(runtimeEvidence.status==='conflict')reasons.push(...runtimeEvidence.issues);
    const timing=checkTiming(deliveryId,records,reports);
    const mismatch=visible.some(index.mismatch);
    const undercount=tooFewSteps(deliveryId,runtimeEvidence,[{record:result,reports:supplied},...visible]);
    if(timing==='check_before_runtime_start')reasons.push(timing);
    if(undercount)reasons.push('reported_steps_below_completed_checks');
    const receipts=[...supplied.flatMap(claims),...visible.flatMap(item=>item.claims)];
    // A commitment and a check outside its bounds contradict even before
    // the first save. Do not wait for selection() to rediscover this on
    // reopen, or let a partial runtime hide the conflict.
    if(timing==='outside_commit_window'||mismatch||changedReceipt(receipts)||changedResult(reports)||
       evidenceBlock==='conflict'&&timing!=='check_before_runtime_start'&&!undercount)
      reasons.push('report_conflict');
    if(index.unavailable||visible.length!==related.length||evidenceBlock==='unavailable')reasons.push('history_unavailable');
    const status=reasons.includes('history_unavailable')?'unavailable':reasons.length?'conflict':'consistent';
    const attemptHistory={version:1,status,checkpointCount:checkpoints.length,reasons,checkpoints};
    // Never let a transient observation repair an incomplete saved history
    // for just one review. A later review must be able to revalidate it.
    // Supplementing the runtime cannot resolve contradictory or missing
    // history, or move a check into the reported execution window.
    let {runtimeBlock}=coverage;
    if(!runtimeBlock&&status==='consistent'){
      if(prior.length&&runtimeCoverage(prior).runtimeBlock)
        runtimeBlock={issues:['save_required'],message:'Save the supplemental runtime evidence for this same attempt, then reopen the saved checkpoint before continuing. Do not retry.'};
      else if(evidenceBlock==='runtime')runtimeBlock={issues:['linked_runtime'],message:historyMessage('runtime')};
    }
    const {expectedResultDigest,next,...facts}:Data={...result,runtimeEvidence,...(runtimeBlock&&{runtimeBlock})};
    if(status==='consistent'){
      if(runtimeBlock)return {...facts,attemptHistory,resultStatus:'runtime_blocked',
        gaps:[...result.gaps,runtimeBlock.message],next:{action:'inspect_runtime',message:runtimeBlock.message}};
      return {...result,runtimeEvidence,attemptHistory};
    }
    const conflict=status==='conflict',message=conflict&&timing==='check_before_runtime_start'?
      'A check predates the reported runtime start for this attempt. Compare the original timestamps. Do not retry.':
      conflict&&timing==='outside_commit_window'?
      'A check falls before the request or after the reported completion. Compare the original timestamps. Do not retry.':
      conflict&&mismatch?
      'A saved result digest differs from the complete check reports selected with it. Inspect the original receipts. Do not retry.':
      historyMessage(status);
    // Bind an explicit conflict save to the exact overlap. Do not include
    // unrelated attempts or return another attempt's identities to a client.
    const overlap:string[]=[];
    if(reused.length){
      const mine=new Set(index.claims.filter(item=>item.attemptKey===key).flatMap(item=>item.identities.map(row=>row.hash)));
      for(const group of index.claims)if(group.attemptKey!==key){
        const hits=group.identities.filter(row=>mine.has(row.hash));
        if(hits.length)overlap.push(digest([group.attemptKey,hits]));
      }
    }
    return {...facts,attemptHistory,resultStatus:conflict?'conflict':'history_unavailable',
      ...(conflict&&{reportedStatus:'conflict',conflictDigest:digest(['delivery.runner-conflict.v1',scope,
        checkpointDigest,related.map(r=>r.hash),reasons,...overlap])}),
      gaps:[...result.gaps,message],next:{action:conflict?'resolve_conflict':'inspect_history',message}};
  }
  return {append,selection,list,reconcile,identity};
}
