import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {digest, expected, fail, id, isRecord, missing, only, stale, textField, type Data} from '../contracts.ts';
import type {Source} from '../documents/model.ts';
import {runnerPreparation} from '../isolation/preparation.ts';
import {snapshotEvidenceId} from '../snapshot-evidence.ts';
import {sourceWorkspace, unified} from '../source-files.ts';
import {checkSource} from '../source-checks.ts';
import {checkoutPreview} from './checkout-preview.ts';
import {correlateDelivery, readBranchPolicy, readPipeline} from './correlation.ts';
import {assessCI, assessRelease, readCI, readMetrics, readPolicy, readRelease, type Target} from './evidence.ts';
import {forgeIntent, readForgeSnapshot, reconcileForge} from './forge.ts';
import {deliveryManifest} from './manifest.ts';
import {assessCheckEvidence,readCheckReport} from './check-evidence.ts';
import {snapshotReversal} from './reversal.ts';

export const deliverySchema = `
CREATE TABLE adaptive_delivery_events (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  work_item_id TEXT NOT NULL, task_id TEXT NOT NULL, session_id TEXT NOT NULL, principal_id TEXT NOT NULL,
  delivery_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
  action TEXT NOT NULL CHECK(action IN ('prepared','edited','reviewed')),
  created_at INTEGER NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),
  PRIMARY KEY(project_id,work_item_id,task_id,session_id,principal_id,delivery_id,revision),
  FOREIGN KEY(project_id,work_item_id,task_id,session_id) REFERENCES sessions ON DELETE CASCADE
) STRICT;`;

export {reversalSchema} from './reversal.ts';

type Patch = {
  fileId:string; name:string; kind:string; revision:string; draftRevision:string; source:Source;
  beforeDigest:string; afterDigest:string; before:string; after:string; diff:string;
};
type Bundle = Target & {
  format:'private-text-patch.v1'; files:Patch[]; bundleDigest:string; taskRevision:string;
};
type Citation = {fileId:string; source:Source};
type Attachment<T> = {citation:Citation; record:T};
type Attachments = {
  policy?:Attachment<ReturnType<typeof readPolicy>>;
  ci?:Attachment<ReturnType<typeof readCI>>;
  release?:Attachment<ReturnType<typeof readRelease>>;
  metrics:Attachment<ReturnType<typeof readMetrics>>[];
};
type Proof = {
  proofId:string; type:'private_review'; reviewedAt:number; reviewedRevision:string; bundleDigest:string;
  reviewDigest:string; assessmentDigest:string; reviewedBy:string; effects:never[];
};
type Draft = {
  revision:string; plan:{summary:string; risks:string[]; checks:string[]};
  critique:{findings:string[]; openQuestions:string[]}; pr:{title:string; body:string; rollback:string};
  attachments:Attachments; proof?:Proof;
};

function bodyText(value:unknown,limit:number) {
  const text=textField(value,limit);
  if(/[\x01-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(text)||
    /-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:password|secret|access[_-]?token|api[_-]?key|cookie|authorization)\s*[:=]\s*\S+/im.test(text))
    fail(400,'Remove sensitive material before preparing a review.');
  return text;
}

function textList(value:unknown) {
  if(!Array.isArray(value)||value.length>16)fail(400,'Provide a bounded list of review notes.');
  return value.map(entry=>bodyText(entry,500));
}

function plan(value:unknown):Draft['plan'] {
  if(!isRecord(value))fail(400,'Describe the approach and its checks.');
  only(value,'summary risks checks');
  return {summary:bodyText(value.summary,2000),risks:textList(value.risks),checks:textList(value.checks)};
}

function critique(value:unknown):Draft['critique'] {
  if(!isRecord(value))fail(400,'Record critique findings and unresolved questions.');
  only(value,'findings openQuestions');
  return {findings:textList(value.findings),openQuestions:textList(value.openQuestions)};
}

function pr(value:unknown):Draft['pr'] {
  if(!isRecord(value))fail(400,'Provide editable pull request text.');
  only(value,'title body rollback');
  return {title:bodyText(value.title,160),body:bodyText(value.body,10000),rollback:bodyText(value.rollback,2000)};
}

function ref(value:unknown) {
  const name=textField(value,120);
  if(!name.split('/').every(part=>/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part)&&
    !part.endsWith('.')&&!part.endsWith('.lock')&&!part.includes('..')))fail(400,'Use a well-formed ref label.');
  return name;
}

function fileIds(value:unknown,min:number,max:number) {
  if(!Array.isArray(value)||value.length<min||value.length>max)fail(400,'Choose a bounded set of private snapshot IDs.');
  const ids=value.map(id);
  if(new Set(ids).size!==ids.length)fail(400,'Select each snapshot once.');
  return ids;
}

export function delivery(db:DatabaseSync,p:string,ctx:Data) {
  const scope=[p,ctx.workItemId,ctx.taskId,ctx.sessionId,ctx.principalId];
  const where='project_id=? AND work_item_id=? AND task_id=? AND session_id=? AND principal_id=?';
  const workspace=sourceWorkspace(db,p,ctx);
  function source(file:Data):Source {
    const link=ctx.resolveSource(snapshotEvidenceId(file,ctx.sessionId));
    if(!isRecord(link)||!ctx.sourceAllowed(link,true))stale();
    return link as Source;
  }
  function bundle(a:Data):Bundle {
    const repository=ref(a.repository),base=ref(a.base),head=ref(a.head);
    if(!repository.includes('/')||base===head)fail(400,'Choose a repository label and distinct base and head labels.');
    const files=fileIds(a.fileIds,1,10).map(fileId=>{
      const file=workspace.open(fileId);
      if(!['source','test','contract','ci'].includes(file.kind)||!file.hasDraft||!file.changed||file.conflict)
        fail(409,'Select current changed implementation drafts.','PATCH_DRAFT');
      const {name,kind,revision,draftRevision}=file;
      const before=String(file.base),after=String(file.text);
      return {fileId,name,kind,revision,draftRevision,source:source(file),
        beforeDigest:digest(before),afterDigest:digest(after),before,after,diff:unified(name,before,after)};
    }).sort((left,right)=>left.name<right.name?-1:left.name===right.name?0:1);
    const baseDigest=digest(files.map(file=>[file.name,file.beforeDigest]));
    const headDigest=digest(files.map(file=>[file.name,file.afterDigest]));
    const exact={format:'private-text-patch.v1' as const,repository,base,head,baseDigest,headDigest,files,taskRevision:String(ctx.taskRevision)};
    if(Buffer.byteLength(JSON.stringify(exact))>240_000)fail(413,'Choose a smaller patch bundle.');
    return {...exact,bundleDigest:digest(['delivery.patch.v1',scope,exact])};
  }
  function attachment<T>(fileId:unknown,kind:string,read:(text:string)=>T):Attachment<T> {
    const file=workspace.open(id(fileId));
    if(file.kind!==kind||file.hasDraft||file.conflict)fail(400,'Choose an unchanged snapshot of the required evidence type.');
    return {citation:{fileId:file.fileId,source:source(file)},record:read(file.base)};
  }
  function replace<T>(fileId:unknown,prior:Attachment<T>|undefined,kind:string,read:(text:string)=>T) {
    if(fileId===null)return undefined;
    return fileId===undefined?prior:attachment(fileId,kind,read);
  }
  function latest(deliveryId:string) {
    const row=db.prepare('SELECT body FROM adaptive_delivery_events WHERE '+where+' AND delivery_id=? ORDER BY revision DESC LIMIT 1')
      .get(...scope,deliveryId);
    if(!row)missing();
    return JSON.parse(String(row.body)) as Draft & {bundle?:Bundle};
  }
  function patch(deliveryId:string,draft:Draft & {bundle?:Bundle}) {
    if(draft.bundle)return draft.bundle;
    const row=db.prepare('SELECT body FROM adaptive_delivery_events WHERE '+where+' AND delivery_id=? AND revision=1')
      .get(...scope,deliveryId);
    if(!row)missing();
    return (JSON.parse(String(row.body)) as {bundle:Bundle}).bundle;
  }
  function assessment(exact:Bundle,attachments:Attachments) {
    const now=Date.now();
    const {policy,ci,release,metrics}=attachments;
    const hasStale=[policy,ci,release,...metrics].some(entry=>entry&&!ctx.sourceAllowed(entry.citation.source,true));
    const current=<T>(entry:Attachment<T>|undefined)=>entry&&ctx.sourceAllowed(entry.citation.source,true)?entry:undefined;
    const accepted={policy:current(policy),ci:current(ci),release:current(release),metrics:metrics.filter(entry=>current(entry))};
    const ciReport=assessCI(exact,accepted.policy?.record,accepted.ci?.record,now);
    const releaseReport=assessRelease(exact,accepted.release?.record,accepted.metrics.map(entry=>entry.record),now);
    return {
      current:!hasStale,
      sourceChecks:exact.files.map(file=>({fileId:file.fileId,name:file.name,...checkSource(file.name,file.before,file.after)})),
      ci:{...ciReport,policy:accepted.policy?.citation,source:accepted.ci?.citation},
      release:{...releaseReport,source:accepted.release?.citation,metrics:accepted.metrics.map(entry=>entry.citation)},
    };
  }
  function view(deliveryId:string,draft:Draft,exact:Bundle,observed?:ReturnType<typeof assessment>):Data {
    const {revision,proof}=draft;
    const common={schemaVersion:1,deliveryId,revision,actionMode:'local_review_only'};
    if(exact.files.some(file=>!ctx.sourceAllowed(file.source,false)))return {...common,status:'unavailable'};
    const current=String(ctx.taskRevision)===exact.taskRevision&&exact.files.every(file=>ctx.sourceAllowed(file.source,true));
    const evidence=observed??assessment(exact,draft.attachments);
    const assessmentDigest=digest(evidence);
    const reviewDigest=digest(['delivery.review.v1',scope,deliveryId,revision,exact.bundleDigest,ctx.taskRevision,
      draft.plan,draft.critique,draft.pr,assessmentDigest]);
    const findings=[
      ...evidence.sourceChecks.map(row=>row.name+' · '+row.summary+(row.issues.length?' '+row.issues.join(' '):'')+' No code or tests ran.'),
      ...(draft.plan.checks.length===0?['No verification checks are proposed in the plan.']:[]),
      ...(exact.files.every(file=>file.kind!=='test')?['The bundle contains no changed test snapshot.']:[]),
      ...(evidence.ci.status!=='reported_pass'?['Complete passing CI observations for the required checks are unavailable.']:[]),
      ...(evidence.release.status==='reported_degraded'?['The supplied release readings include a breached objective or regression.']:[]),
      ...(draft.critique.openQuestions.length?['The author recorded unresolved review questions.']:[]),
      ...(!evidence.current?['One or more attached evidence snapshots changed or became unavailable.']:[]),
    ];
    const isCurrent=current&&evidence.current;
    return {
      ...common,
      status:!isCurrent?'stale':proof?proof.assessmentDigest===assessmentDigest?'reviewed':'stale':'draft',
      bundle:exact,plan:draft.plan,critique:{...draft.critique,assessment:findings},pr:draft.pr,
      sourceChecks:evidence.sourceChecks,ci:evidence.ci,release:evidence.release,verification:'supplied_snapshots_only',
      ...(proof?{proof:{...proof,current:isCurrent&&proof.assessmentDigest===assessmentDigest}}:isCurrent?{reviewDigest}:{}),
    };
  }
  function save(deliveryId:string,draft:Draft,exact:Bundle,action:string) {
    const revision=Number(draft.revision);
    if(revision>32)fail(413,'Delivery history limit reached.');
    const body=JSON.stringify(revision===1?{...draft,bundle:exact}:draft);
    if(Buffer.byteLength(body)>350_000)fail(413,'Choose a smaller delivery record.');
    db.prepare('INSERT INTO adaptive_delivery_events VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(...scope,deliveryId,revision,action,Date.now(),body);
    return view(deliveryId,draft,exact);
  }
  function handle(op:string,a:Data):Data {
    if(op==='delivery.list'){
      const rows=db.prepare(`SELECT e.delivery_id,e.revision,e.action FROM adaptive_delivery_events e WHERE ${where}
        AND e.revision=(SELECT max(s.revision) FROM adaptive_delivery_events s WHERE s.project_id=e.project_id
          AND s.work_item_id=e.work_item_id AND s.task_id=e.task_id AND s.session_id=e.session_id
          AND s.principal_id=e.principal_id AND s.delivery_id=e.delivery_id)
        ORDER BY e.created_at DESC,e.delivery_id`).all(...scope);
      return {schemaVersion:1,items:rows.map(row=>({deliveryId:row.delivery_id,revision:String(row.revision),lastAction:row.action}))};
    }
    if(op==='delivery.prepare'){
      expected(a.expectedTaskRevision,ctx.taskRevision);
      const count=db.prepare('SELECT count(*) AS n FROM adaptive_delivery_events WHERE '+where+' AND revision=1').get(...scope)?.n;
      if(Number(count)>=32)fail(413,'Delivery bundle limit reached for this session.');
      const exact=bundle(a);
      return save(randomUUID(),{revision:'1',plan:plan(a.plan),critique:critique(a.critique),pr:pr(a.pr),attachments:{metrics:[]}},
        exact,'prepared');
    }
    const deliveryId=id(a.deliveryId);
    const prior=latest(deliveryId),exact=patch(deliveryId,prior);
    if(op==='delivery.get')return view(deliveryId,prior,exact);
    const reversal=op==='delivery.reversalPreview'||op==='delivery.reversalReview'||
      op==='delivery.reversalApply'||op==='delivery.reversalStatus';
    if(reversal&&exact.files.some(file=>!ctx.sourceAllowed(file.source,false)))missing();
    function currentPatch(){
      if(String(ctx.taskRevision)!==exact.taskRevision||exact.files.some(file=>!ctx.sourceAllowed(file.source,true)))stale();
      if(exact.files.some(pinned=>{
        const current=workspace.open(pinned.fileId);
        return current.conflict||!current.hasDraft||current.name!==pinned.name||current.revision!==pinned.revision||
          current.draftRevision!==pinned.draftRevision||digest(current.base)!==pinned.beforeDigest||digest(current.text)!==pinned.afterDigest;
      }))stale();
    }
    if(op==='delivery.reversalStatus')return snapshotReversal(db,op,a,exact,ctx,scope,deliveryId,prior.revision,workspace,currentPatch);
    expected(a.expectedTaskRevision,ctx.taskRevision);
    expected(a.expectedRevision,prior.revision);
    if(reversal)return snapshotReversal(db,op,a,exact,ctx,scope,deliveryId,prior.revision,workspace,currentPatch);
    if(String(ctx.taskRevision)!==exact.taskRevision||exact.files.some(file=>!ctx.sourceAllowed(file.source,true)))stale();
    if(op==='delivery.assessChecks'){
      currentPatch();
      const trial=(key:string,file:Bundle,revision:string)=>{
        const created=db.prepare('SELECT revision,created_at,rowid FROM adaptive_delivery_events WHERE '+where+
          ' AND delivery_id=? AND revision IN (1,?) ORDER BY revision').all(...scope,key,Number(revision));
        if(!created.length)missing();
        return {exact:file,manifest:deliveryManifest(a,file,scope,key,revision,false),
          createdAt:Number(created.at(-1)!.created_at),preparedAt:Number(created[0].created_at),sequence:Number(created[0].rowid)};
      };
      let previous;
      if(a.previousDeliveryId!==undefined){
        const key=id(a.previousDeliveryId),draft=latest(key),file=patch(key,draft);
        if(file.files.some(row=>!ctx.sourceAllowed(row.source,false)))missing();
        previous=trial(key,file,draft.revision);
      }
      const reports=fileIds(a.evidenceFileIds,0,12).map(fileId=>attachment(fileId,'ci',readCheckReport));
      return assessCheckEvidence(trial(deliveryId,exact,prior.revision),previous,reports,Date.now());
    }
    if(op==='delivery.checkoutPreview'||op==='delivery.checkoutVerify'){
      currentPatch();
      return checkoutPreview(a,exact,scope,deliveryId,prior.revision,op==='delivery.checkoutVerify',ctx.checkoutBasis);
    }
    if(op==='delivery.runnerPacket'||op==='delivery.runnerReconcile'){
      currentPatch();
      const manifest=deliveryManifest(a,exact,scope,deliveryId,prior.revision,false);
      return runnerPreparation(a,manifest,exact,scope,deliveryId,prior.revision,op==='delivery.runnerReconcile');
    }
    if(op==='delivery.correlate'){
      currentPatch();
      const policy=attachment(a.branchPolicyFileId,'decision',readBranchPolicy);
      const pipeline=attachment(a.pipelineFileId,'ci',readPipeline);
      const release=a.releaseFileId===undefined?undefined:attachment(a.releaseFileId,'release',readRelease);
      const metrics=a.metricFileIds===undefined?[]:fileIds(a.metricFileIds,0,3).map(fileId=>attachment(fileId,'metrics',readMetrics));
      const provider=a.forgeFileId===undefined?undefined:attachment(a.forgeFileId,'decision',readForgeSnapshot);
      const ledger=a.forgeLedgerFileId===undefined?undefined:attachment(a.forgeLedgerFileId,'decision',readForgeSnapshot);
      if(provider&&ledger&&provider.citation.fileId===ledger.citation.fileId)
        fail(400,'Choose separate snapshots for provider and independent ledger observations.');
      const now=Date.now(),intended=forgeIntent(scope,deliveryId,prior.revision,exact.bundleDigest,policy.record.target,prior.pr);
      const correlated=correlateDelivery(exact,policy.record,pipeline.record,release?.record,metrics.map(entry=>entry.record),now);
      const forge=correlated.ci.status==='mismatch'?
        {status:'mismatch',reason:'A review request requires an exact matching branch and patch.',submissionAllowed:false}:
        reconcileForge(intended,policy.record.target.pullRequestId,now,provider?.record,ledger?.record);
      return {...correlated,deliveryId,revision:prior.revision,forge,citations:{policy:policy.citation,pipeline:pipeline.citation,
        release:release?.citation,metrics:metrics.map(entry=>entry.citation),provider:provider?.citation,ledger:ledger?.citation}};
    }
    if(op==='delivery.manifest'||op==='delivery.simulate'){
      currentPatch();
      return deliveryManifest(a,exact,scope,deliveryId,prior.revision,op==='delivery.simulate');
    }
    const revision=String(Number(prior.revision)+1);
    if(op==='delivery.update'){
      const attachments={
        policy:replace(a.policyFileId,prior.attachments.policy,'decision',readPolicy),
        ci:replace(a.ciFileId,prior.attachments.ci,'ci',readCI),
        release:replace(a.releaseFileId,prior.attachments.release,'release',readRelease),
        metrics:a.metricFileIds===undefined?prior.attachments.metrics:fileIds(a.metricFileIds,0,3).map(fileId=>
          attachment(fileId,'metrics',readMetrics)),
      };
      return save(deliveryId,{revision,plan:a.plan===undefined?prior.plan:plan(a.plan),
        critique:a.critique===undefined?prior.critique:critique(a.critique),pr:a.pr===undefined?prior.pr:pr(a.pr),attachments},exact,'edited');
    }
    if(op==='delivery.review'){
      const observed=assessment(exact,prior.attachments);
      const current=view(deliveryId,prior,exact,observed);
      if(typeof current.reviewDigest!=='string'||a.reviewDigest!==current.reviewDigest)stale();
      const {plan,critique,pr,attachments}=prior;
      const proof:Proof={proofId:randomUUID(),type:'private_review',reviewedAt:Date.now(),reviewedRevision:prior.revision,
        bundleDigest:exact.bundleDigest,reviewDigest:current.reviewDigest,assessmentDigest:digest(observed),
        reviewedBy:ctx.principalId,effects:[]};
      return save(deliveryId,{revision,plan,critique,pr,attachments,proof},exact,'reviewed');
    }
    return missing();
  }
  return {handle};
}
