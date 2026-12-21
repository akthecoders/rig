import type {DatabaseSync} from 'node:sqlite';
import {digest,fail,isRecord,missing,stale,type Data} from '../contracts.ts';
import {Fault} from '../registry.ts';
import type {Bundle,Draft} from './index.ts';
import {digestText,verifyPatch,type PatchFile,type PatchTarget} from './patch.ts';

export type PriorReview={
  deliveryId:string; taskId:string; repository:string; revision:string; bundleDigest:string; proofId:string;
  // Root first, ending at this predecessor. The order also lets a reversal
  // find grandchildren if an intermediate draft was discarded separately.
  order:string[];
};
type CurrentReview=(bundle:Bundle,draft:Draft,taskId:string,sessionId:string,deliveryId:string)=>boolean;

// A run of superseded drafts should not hide an earlier, independent
// review. Bound the scan and the returned choices separately. Never fall
// back to a previous proof of the same delivery.
export function reviewedPredecessors(db:DatabaseSync,scope:string[],current:CurrentReview){
  const [project,work,task,,principal]=scope;
  const rows=db.prepare(`SELECT e.delivery_id FROM adaptive_delivery_events e
    WHERE e.project_id=? AND e.work_item_id=? AND e.principal_id=? AND e.task_id<>?
      AND e.action='reviewed' AND e.revision=(SELECT max(h.revision) FROM adaptive_delivery_events h
        WHERE h.project_id=e.project_id AND h.work_item_id=e.work_item_id AND h.task_id=e.task_id
          AND h.session_id=e.session_id AND h.principal_id=e.principal_id AND h.delivery_id=e.delivery_id)
    ORDER BY e.created_at DESC,e.rowid DESC LIMIT 32`).all(project,work,principal,task);
  const choices=[];
  for(const row of rows){
    try{
      // The receiving repository is chosen later and checked at preparation.
      const {deliveryId,repository,proofId,revision}=priorReview(db,scope,undefined,String(row.delivery_id),current);
      choices.push({deliveryId,repository,proofId,revision});
      if(choices.length===8)break;
    }catch(error){
      if(!(error instanceof Fault)||![400,404,409].includes(error.status))throw error;
    }
  }
  return choices;
}

// Resolve only explicit links within the same private work item. The caller
// gets review identifiers, never another task's files, notes or attachments.
export function priorReview(db:DatabaseSync,scope:string[],repository:string|undefined,deliveryId:string,
  current:CurrentReview,onVerified?:(review:PriorReview)=>void):PriorReview {
  const [project,work,task,,principal]=scope;
  const tasks=new Set([task]),repositories=new Set(repository===undefined?[]:[repository.toLowerCase()]);
  const read=db.prepare(`SELECT e.task_id,e.session_id,CAST(t.revision AS TEXT) AS task_revision,
      e.body AS initial,h.body AS latest,h.action,CAST(h.revision AS TEXT) AS revision
    FROM adaptive_delivery_events e JOIN tasks t USING(project_id,work_item_id,task_id)
    JOIN sessions s USING(project_id,work_item_id,task_id,session_id,principal_id)
    JOIN adaptive_delivery_events h USING(project_id,work_item_id,task_id,session_id,principal_id,delivery_id)
    WHERE e.project_id=? AND e.work_item_id=? AND e.principal_id=? AND e.delivery_id=? AND e.revision=1
    ORDER BY h.revision DESC LIMIT 1`);
  function resolve(key:string):PriorReview {
    if(tasks.size>=8)fail(400,'Choose at most eight tasks in one delivery order.');
    const row=read.get(project,work,principal,key);
    if(!row)missing();
    const taskId=String(row.task_id);
    const exact=JSON.parse(String(row.initial)).bundle as Bundle;
    const draft=JSON.parse(String(row.latest)) as Draft;
    const name=exact.repository.toLowerCase();
    if(tasks.has(taskId)||repositories.has(name))
      fail(409,'Use distinct tasks and repositories in a delivery order.');
    tasks.add(taskId);
    repositories.add(name);
    verifyPatch(exact,[project,work,taskId,String(row.session_id),principal]);
    const {proof,revision}=draft;
    if(row.action!=='reviewed'||revision!==row.revision||!proof||proof.reviewedBy!==principal||proof.bundleDigest!==exact.bundleDigest||
       exact.taskRevision!==row.task_revision||!current(exact,draft,taskId,String(row.session_id),key))
      fail(409,'Refresh and review the earlier delivery in its own task.','STALE_REVISION');
    const parent=exact.after&&resolve(exact.after.deliveryId);
    if(parent&&digest(parent)!==digest(exact.after))stale();
    const verified={deliveryId:key,taskId,repository:exact.repository,revision,bundleDigest:exact.bundleDigest,
      proofId:proof.proofId,order:[...parent?.order??[],key]};
    onVerified?.(verified);
    return verified;
  }
  return resolve(deliveryId);
}

export const reversalLifetime=10*60_000;
// Treat a completed reversal as historical evidence only when it records
// the exact selected drafts. Never compare it with subsequent user edits.
export function reversalReceipt(row:Data,files:Pick<PatchFile,'fileId'|'beforeDigest'|'draftRevision'>[]){
  const receipt=JSON.parse(String(row.receipt));
  const invalid=():never=>fail(409,'A saved reversal receipt is incomplete or inconsistent. Inspect the original delivery.','REVERSAL_ORDER');
  if(!isRecord(receipt))invalid();
  const {reviewed_at:start,expires_at:end}=row;
  const {reversedAt,unaffectedDigest,downstream}=receipt;
  if(![start,end,reversedAt].every(Number.isSafeInteger)||start<1||start>reversedAt||reversedAt>=end||
     end-start>reversalLifetime||!digestText(unaffectedDigest)||!digestText(row.preview_digest))invalid();
  if(downstream!==undefined&&(!isRecord(downstream)||!digestText(downstream.orderDigest)||
     ![downstream.reversed,downstream.clearedWithoutReceipt].every(n=>Number.isSafeInteger(n)&&n>=0)||
     Object.keys(downstream).length!==3))invalid();
  if(files.some(file=>!isRecord(file)||!digestText(file.beforeDigest)||!/^\d{1,19}$/.test(file.draftRevision)))invalid();
  const expected={reviewId:row.review_id,previewDigest:row.preview_digest,reversedAt,unaffectedDigest,downstream,
    files:files.map(file=>({fileId:file.fileId,draftRevision:String(BigInt(file.draftRevision)+1n),resultDigest:file.beforeDigest}))};
  if(digest(expected)!==digest(receipt))invalid();
  return receipt;
}

// A draft can belong to several deliveries, even across edits and repairs.
// Follow each downstream link through all bundles sharing that child's drafts.
// UNION visits each delivery once. A completed reversal ends that draft's
// dependency, but its receipt remains part of the parent's recovery evidence.
function dependencyGraph(db:DatabaseSync,scope:string[],exact:PatchTarget){
  const [project,work,task,session,principal]=scope;
  const selected=exact.files.map(file=>file.fileId);
  const query=`WITH RECURSIVE drafts AS MATERIALIZED (
      SELECT e.delivery_id,e.task_id,e.session_id,f.key AS position,f.value->>'fileId' AS file_id,
        e.body->'$.bundle.after.order' AS predecessors,r.review_id,
        r.reviewed_at,r.expires_at,r.preview_digest,r.receipt,
        f.value->>'beforeDigest' AS original,f.value->>'draftRevision' AS draft_revision
      FROM adaptive_delivery_events e
      LEFT JOIN (SELECT * FROM adaptive_delivery_reversals WHERE receipt IS NOT NULL) r
        USING(project_id,work_item_id,task_id,session_id,principal_id,delivery_id)
      CROSS JOIN json_each(e.body,'$.bundle.files') f
      WHERE e.project_id=? AND e.work_item_id=? AND e.principal_id=? AND e.revision=1
    ), links AS MATERIALIZED (
      SELECT d.delivery_id,a.value AS predecessor FROM drafts d,json_each(d.predecessors) a WHERE d.position=0
    ), targets(delivery_id) AS (
      SELECT d.delivery_id FROM drafts d,json_each(?) s
        WHERE d.task_id=? AND d.session_id=? AND d.file_id=s.value
      UNION
      SELECT sibling.delivery_id FROM targets t
        JOIN links l ON l.predecessor=t.delivery_id
        JOIN drafts child ON child.delivery_id=l.delivery_id AND child.review_id IS NULL
        JOIN drafts sibling ON sibling.task_id=child.task_id AND sibling.session_id=child.session_id
          AND sibling.file_id=child.file_id
    )`;
  return {prepare:(sql:string)=>db.prepare(query+' '+sql),args:[project,work,principal,JSON.stringify(selected),task,session]};
}

export function checkDeliveryOrder(db:DatabaseSync,scope:string[],exact:Bundle){
  if(!exact.after)return;
  const {prepare,args}=dependencyGraph(db,scope,exact);
  if(prepare('SELECT 1 FROM targets t JOIN json_each(?) a ON a.value=t.delivery_id LIMIT 1')
    .get(...args,JSON.stringify(exact.after.order)))
    fail(409,'These drafts already precede a selected review. Choose a different delivery order.','REVERSAL_ORDER');
}

export function reversalOrder(db:DatabaseSync,scope:string[],exact:PatchTarget){
  // A task cannot depend on itself. Avoid walking the patch JSON on every
  // delivery read when there is no other task with a prepared delivery.
  if(!db.prepare(`SELECT 1 FROM adaptive_delivery_events WHERE project_id=? AND work_item_id=?
    AND task_id<>? AND principal_id=? AND revision=1 LIMIT 1`).get(scope[0],scope[1],scope[2],scope[4]))return;
  const {prepare,args}=dependencyGraph(db,scope,exact);
  const rows=prepare(`SELECT child.delivery_id,child.review_id,child.reviewed_at,child.expires_at,child.preview_digest,child.receipt,
      CASE WHEN child.review_id IS NOT NULL THEN json_group_array(json_object(
        'fileId',child.file_id,'beforeDigest',child.original,'draftRevision',child.draft_revision) ORDER BY child.position) END AS restored,
      max(child.review_id IS NULL AND d.content IS NOT NULL) AS pending,
      CASE WHEN child.review_id IS NULL THEN json_group_array(CAST(d.revision AS TEXT) ORDER BY child.position) END AS heads
    FROM drafts child
    LEFT JOIN source_drafts d ON d.project_id=? AND d.work_item_id=?
      AND d.task_id=child.task_id AND d.session_id=child.session_id AND d.file_id=child.file_id
    WHERE child.delivery_id IN (SELECT l.delivery_id FROM links l JOIN targets t ON t.delivery_id=l.predecessor)
    GROUP BY child.delivery_id,child.review_id
    ORDER BY child.delivery_id`).all(...args,scope[0],scope[1]).map(row=>{
      if(row.review_id)reversalReceipt(row,JSON.parse(String(row.restored)));
      const {delivery_id,review_id,pending,heads}=row;
      return {delivery_id,review_id,pending,heads};
    });
  if(!rows.length)return;
  if(rows.some(row=>row.pending))
    fail(409,'Resolve the linked downstream drafts first. Start with the last task in the delivery order.','REVERSAL_ORDER');
  const reversed=rows.filter(row=>row.review_id).length;
  // A manual discard leaves a revision behind. Pin it so saving and clearing
  // a downstream draft again cannot make an old upstream review current.
  return {reversed,clearedWithoutReceipt:rows.length-reversed,orderDigest:digest(rows)};
}
