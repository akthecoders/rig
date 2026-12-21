import {canonical,decode,digest,fail,id,only,stale,type Data} from '../contracts.ts';
import type {sourceWorkspace} from '../source-files.ts';

type Workspace=ReturnType<typeof sourceWorkspace>;
const filename=(hash:string)=>'Checks/Runner-'+hash+'.json';

// A checkpoint is an explicit private file of supplied inputs, never an
// authority or a stored verdict. Leave out diagnostics, raw output, model
// requests, review tokens and suggested actions. The packet binds the scope.
export function checkpoint(scope:string[],result:Data,schemaVersion:1|2){
  const {deliveryId,revision,packetDigest,policy,attempt,observations,evidenceFileIds,assessmentDigest}=result;
  const record={schemaVersion,kind:'delivery-runner-observations',deliveryId,revision,packetDigest,
    policy,attempt,observations,evidenceFileIds,assessmentDigest};
  const checkpointDigest=digest(['delivery.runner-checkpoint.v'+schemaVersion,scope,record]);
  return {checkpointDigest,record};
}

export function runnerCheckpoint(scope:string[],result:Data){
  if(result.resultVersion!==1&&result.resultVersion!==2)stale();
  return checkpoint(scope,result,result.resultVersion);
}

export function saveRunnerCheckpoint(workspace:Workspace,scope:string[],reviewed:Data,expected:unknown,conflict:unknown){
  if(reviewed.resultVersion!==2)fail(409,'This legacy checkpoint is read-only.','LEGACY_CHECKPOINT');
  if(reviewed.resultStatus==='history_unavailable')
    fail(409,'The saved attempt history is unavailable. Start a separate comparison.','RUNNER_HISTORY');
  if(reviewed.conflictDigest!==conflict)stale();
  const {checkpointDigest,record}=runnerCheckpoint(scope,reviewed);
  if(checkpointDigest!==expected)stale();
  // Checkpoints are create-only. A lost acknowledgment is resolved through
  // the ordinary request receipt, never by replacing a previous checkpoint.
  const saved=workspace.saveRehearsal(filename(checkpointDigest),canonical(record));
  return {version:1,status:'saved',...saved,deliveryId:record.deliveryId,checkpointDigest};
}

export function resumeRunnerCheckpoint(workspace:Workspace,scope:string[],input:Data,reconcile:(a:Data,version:1|2)=>Data):Data{
  const file=workspace.open(id(input.checkpointFileId));
  if(file.kind!=='rehearsal'||file.hasDraft||file.conflict||file.revision!=='1'||file.draftRevision!=='0')
    fail(409,'Choose the unmodified private runner checkpoint.','STALE_REVISION');
  const saved=decode(file.base);
  only(saved,'schemaVersion kind deliveryId revision packetDigest policy attempt observations evidenceFileIds assessmentDigest');
  const {deliveryId,expectedRevision,expectedTaskRevision}=input;
  const version=saved.schemaVersion;
  if((version!==1&&version!==2)||saved.kind!=='delivery-runner-observations'||saved.deliveryId!==deliveryId||
      saved.revision!==expectedRevision||file.name!==filename(checkpoint(scope,saved,version).checkpointDigest))stale();

  // Validate the original selection in isolation before adding a single
  // report. Replacing a withdrawn failure with a new receipt is not recovery.
  const base={deliveryId,expectedRevision,expectedTaskRevision,packetDigest:saved.packetDigest,
    policy:saved.policy,attempt:saved.attempt,observations:saved.observations,evidenceFileIds:saved.evidenceFileIds};
  const original=reconcile(base,version);
  if(file.base!==canonical(runnerCheckpoint(scope,original).record))stale();
  if(input.packetDigest!==undefined&&input.packetDigest!==base.packetDigest||
      input.attempt!==undefined&&digest(input.attempt)!==digest(base.attempt))stale();

  const extra=input.evidenceFileIds===undefined?[]:input.evidenceFileIds;
  const added=input.observations===undefined?[]:input.observations;
  if(!Array.isArray(extra)||extra.length>21||new Set(extra).size!==extra.length||
     !Array.isArray(added)||added.length>16)fail(400,'Choose a bounded set of additional reports and observations.');
  // Coalesce only exact repeated observations. Contradictory receipts must
  // still reach the ordinary conflict and attempt checks.
  const observations=[...new Map([...base.observations,...added].map(row=>[digest(row),row])).values()];
  const legacyCommit=version===1&&base.observations.some((row:Data)=>row.kind==='effectCommitted');
  if(legacyCommit&&input.handoff!==undefined)
    fail(409,'A v1 commitment cannot accept a v2 handoff. Start a separate comparison.','LEGACY_CHECKPOINT');
  // The manifest normalizes check order and revalidates any supplied
  // policy against the original packet digest.
  const result=reconcile({...base,policy:input.policy===undefined?base.policy:input.policy,observations,handoff:input.handoff,
    evidenceFileIds:[...new Set([...base.evidenceFileIds,...extra.map(id)])]},2);
  // Compare the exact saved bytes after normalization. Repeated receipts
  // and reordered IDs do not count as additions. Expiry cannot cause a
  // migration or issue a new checkpoint for unchanged inputs.
  const extended=result.observations.length>base.observations.length||
    result.evidenceFileIds.length>base.evidenceFileIds.length;
  if(extended){
    if(legacyCommit)
      fail(409,'A v1 commitment cannot take new evidence or observations. Reopen it unchanged or start a separate comparison.','LEGACY_CHECKPOINT');
    return result;
  }
  if(file.base!==canonical(checkpoint(scope,result,version).record))stale();
  if(version===2)return {...result,checkpointUnchanged:true};
  const message=legacyCommit?'Read-only v1 checkpoint. Additional evidence requires a separate comparison. ':
    'Read-only v1 checkpoint. Additional evidence or observations use the v2 result format. ';
  return {...original,checkpointUnchanged:true,next:{...original.next,message:message+original.next.message}};
}
