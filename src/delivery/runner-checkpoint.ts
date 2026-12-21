import {canonical,decode,digest,fail,id,only,stale,type Data} from '../contracts.ts';
import type {sourceWorkspace} from '../source-files.ts';

type Workspace=ReturnType<typeof sourceWorkspace>;
const filename=(hash:string)=>'Checks/Runner-'+hash+'.json';

// A checkpoint is an explicit private file of supplied inputs, never an
// authority or a stored verdict. Leave out diagnostics, raw output, model
// requests, review tokens and suggested actions. The packet binds the scope.
export function runnerCheckpoint(scope:string[],result:Data){
  const {deliveryId,revision,packetDigest,policy,attempt,observations,evidenceFileIds,assessmentDigest}=result;
  const record={schemaVersion:1,kind:'delivery-runner-observations',deliveryId,revision,packetDigest,
    policy,attempt,observations,evidenceFileIds,assessmentDigest};
  const checkpointDigest=digest(['delivery.runner-checkpoint.v1',scope,record]);
  return {checkpointDigest,record};
}

export function saveRunnerCheckpoint(workspace:Workspace,scope:string[],reviewed:Data,expected:unknown){
  const {checkpointDigest,record}=runnerCheckpoint(scope,reviewed);
  if(checkpointDigest!==expected)stale();
  // Checkpoints are create-only. A lost acknowledgment is resolved through
  // the ordinary request receipt, never by replacing a previous checkpoint.
  const saved=workspace.saveRehearsal(filename(checkpointDigest),canonical(record));
  return {version:1,status:'saved',...saved,deliveryId:record.deliveryId,checkpointDigest};
}

export function resumeRunnerCheckpoint(workspace:Workspace,scope:string[],input:Data,reconcile:(a:Data)=>Data):Data{
  const file=workspace.open(id(input.checkpointFileId));
  if(file.kind!=='rehearsal'||file.hasDraft||file.conflict||file.revision!=='1'||file.draftRevision!=='0')
    fail(409,'Choose the unmodified private runner checkpoint.','STALE_REVISION');
  const saved=decode(file.base);
  only(saved,'schemaVersion kind deliveryId revision packetDigest policy attempt observations evidenceFileIds assessmentDigest');
  const {deliveryId,expectedRevision,expectedTaskRevision}=input;
  if(saved.schemaVersion!==1||saved.kind!=='delivery-runner-observations'||saved.deliveryId!==deliveryId||
      saved.revision!==expectedRevision||file.name!==filename(runnerCheckpoint(scope,saved).checkpointDigest))stale();

  // Validate the original selection in isolation before adding a single
  // report. Replacing a withdrawn failure with a new receipt is not recovery.
  const base={deliveryId,expectedRevision,expectedTaskRevision,packetDigest:saved.packetDigest,
    policy:saved.policy,attempt:saved.attempt,observations:saved.observations,evidenceFileIds:saved.evidenceFileIds};
  const original=reconcile(base);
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
  // The manifest normalizes check order and revalidates any supplied
  // policy against the original packet digest.
  const result=reconcile({...base,policy:input.policy===undefined?base.policy:input.policy,observations,
    evidenceFileIds:[...new Set([...base.evidenceFileIds,...extra.map(id)])]});
  // Compare exactly the bytes save would import. Repeated observations and
  // reordered IDs normalize away, but even one new report changes the record.
  return file.base===canonical(runnerCheckpoint(scope,result).record)?{...result,checkpointUnchanged:true}:result;
}
