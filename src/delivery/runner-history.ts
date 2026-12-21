import type {DatabaseSync} from 'node:sqlite';
import {canonical,decode,digest,fail,isRecord,stale,type Data} from '../contracts.ts';
import type {Source} from '../documents/model.ts';
import {snapshotEvidenceId} from '../snapshot-evidence.ts';
import {readCheckReport,retainedCheckReport} from './check-evidence.ts';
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
type Claim={key:string;value:string};
type Provenance={source?:Source;reports:{fileId:string;source?:Source;claims:Claim[]}[]};
type Entry={key:string;fileId:string;hash:string;provenance:Provenance};
type Block='unavailable'|'conflict';
const where='project_id=? AND work_item_id=? AND task_id=? AND session_id=? AND principal_id=? AND delivery_id=? AND revision=?';
const identity=({attemptId,epoch}:Data)=>digest(['delivery.runner-attempt.v1',attemptId,epoch]);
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

function outsideAttempt(deliveryId:string,records:Data[],reports:Report[]){
  let start=0,end=Infinity;
  for(const {attempt,observations} of records){
    start=Math.max(start,attempt.requestedAt);
    for(const row of observations)if(row.kind==='effectCommitted')end=Math.min(end,row.observedAt);
  }
  return end!==Infinity&&reports.some(r=>r.deliveryId===deliveryId&&r.checks.some(check=>check.observedAt<start||check.observedAt>end));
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
  return block==='conflict'?
    'Saved or supplied runner observations conflict. Inspect the receipts for this attempt. Do not retry it.':
    'A saved runner checkpoint or its report changed or lost access. Inspect the original evidence or start a separate comparison. Do not retry this attempt.';
}

export function runnerHistory(db:DatabaseSync,scope:string[],ctx:Data){
  function entries(deliveryId:string,revision:string,key?:string):Entry[]{
    const sql='SELECT attempt_key,file_id,checkpoint_digest,provenance FROM adaptive_runner_history WHERE '+where+
      (key===undefined?'':" AND attempt_key IN ('',?)")+' ORDER BY attempt_key,file_id LIMIT 129';
    const rows=db.prepare(sql).all(...scope,deliveryId,Number(revision),...(key===undefined?[]:[key]));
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
    return {record:saved,reports:records};
  }
  function append(saved:Data,reviewed:Data,resolve:(id:string)=>Source){
    const {deliveryId,revision,attempt,evidenceFileIds}=reviewed;
    if(entries(deliveryId,revision).length>=128)fail(413,'Saved runner history limit reached for this revision.');
    const reports=evidenceFileIds.map((fileId:string)=>{
      const source=resolve(fileId);
      const row=db.prepare('SELECT content FROM source_entries WHERE project_id=? AND principal_id=? AND file_id=? AND kind=?')
        .get(scope[0],scope[4],fileId,'ci');
      if(!row)stale();
      return {fileId,source,claims:claims(readCheckReport(String(row.content)))};
    });
    insert(db,scope,deliveryId,revision,identity(attempt),saved.fileId,saved.checkpointDigest,{source:resolve(saved.fileId),reports});
  }
  function selection(deliveryId:string,revision:string,files:string[],records:()=>Report[],attemptKey?:string):Block|undefined{
    if(!files.length&&!attemptKey)return;
    const all=entries(deliveryId,revision);
    if(!all.length)return;
    const supplied=records().filter(r=>r.deliveryId===deliveryId);
    const selected=supplied.flatMap(claims);
    const hashes=new Set(selected.map(row=>row.key));
    const implicated=new Set(all.filter(({provenance})=>provenance.reports.some(r=>
      files.includes(r.fileId)||r.claims.some(row=>hashes.has(row.key)))).map(entry=>entry.key));
    if(attemptKey)implicated.add(attemptKey);
    const grouped=new Map<string,{records:Data[];reports:Report[]}>();
    const cache=new Map<string,Report>();
    for(const entry of all){
      if(!entry.key)return 'unavailable';
      if(!implicated.has(entry.key))continue;
      const saved=read(deliveryId,revision,entry,cache);
      if(!saved)return 'unavailable';
      const group:{records:Data[];reports:Report[]}=grouped.get(entry.key)??{records:[],reports:[]};
      group.records.push(saved.record);
      group.reports.push(...saved.reports);
      selected.push(...entry.provenance.reports.flatMap(r=>r.claims));
      grouped.set(entry.key,group);
    }
    if(attemptKey)grouped.get(attemptKey)?.reports.push(...supplied);
    if(changedReceipt(selected)||[...grouped.values()].some(group=>contradictions(group.records).length||
      changedResult(group.reports)||outsideAttempt(deliveryId,group.records,group.reports)))return 'conflict';
  }
  function describe(fileId:string,record:Data){
    const {attemptId,epoch,state,requestedAt}=record.attempt;
    return {fileId,version:record.schemaVersion,observations:record.observations.length,
      selectedReports:record.evidenceFileIds.length,attemptId,epoch,state,requestedAt};
  }
  function list(deliveryId:string,revision:string){
    const cache=new Map<string,Report>();
    return entries(deliveryId,revision).flatMap(entry=>{
      const saved=read(deliveryId,revision,entry,cache);
      return saved?[describe(entry.fileId,saved.record)]:[];
    });
  }
  function reconcile(result:Data,supplied:Report[],evidenceBlock?:Block):Data{
    const {deliveryId,revision,attempt,checkpointDigest}=result;
    const related=entries(deliveryId,revision,identity(attempt));
    const cache=new Map<string,Report>();
    const visible=related.flatMap(entry=>{
      const saved=read(deliveryId,revision,entry,cache);
      return saved?[{fileId:entry.fileId,...saved,claims:entry.provenance.reports.flatMap(r=>r.claims)}]:[];
    });
    const checkpoints=visible.map(({fileId,record})=>describe(fileId,record));
    const records=[result,...visible.map(item=>item.record)];
    const reports=[...supplied,...visible.flatMap(item=>item.reports)];
    const reasons=contradictions(records);
    const receipts=[...supplied.flatMap(claims),...visible.flatMap(item=>item.claims)];
    if(evidenceBlock==='conflict'||changedReceipt(receipts)||changedResult(reports))reasons.push('report_conflict');
    if(visible.length!==related.length||evidenceBlock==='unavailable')reasons.push('history_unavailable');
    const status=reasons.includes('history_unavailable')?'unavailable':reasons.length?'conflict':'consistent';
    const attemptHistory={version:1,status,checkpointCount:checkpoints.length,reasons,checkpoints};
    const {expectedResultDigest,next,...facts}=result;
    if(status==='consistent'){
      // Completion is not part of the result digest. A later observer
      // cannot make an earlier, impossible completion time fit the checks.
      if(result.resultStatus==='matched'&&outsideAttempt(deliveryId,records,reports)){
        return {...facts,attemptHistory,resultStatus:'outside_attempt',next:{action:'check_result',
          message:'A saved or selected report falls outside this attempt. Compare the original request and completion times.'}};
      }
      return {...result,attemptHistory};
    }
    const conflict=status==='conflict',message=historyMessage(status);
    return {...facts,attemptHistory,resultStatus:conflict?'conflict':'history_unavailable',
      ...(conflict&&{reportedStatus:'conflict',conflictDigest:digest(['delivery.runner-conflict.v1',scope,
        checkpointDigest,related.map(r=>r.hash),reasons])}),
      gaps:[...result.gaps,message],next:{action:conflict?'resolve_conflict':'inspect_history',message}};
  }
  return {append,selection,list,reconcile,identity};
}
