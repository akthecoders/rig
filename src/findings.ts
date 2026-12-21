import type {DatabaseSync} from 'node:sqlite';
import {digest,id,type Data} from './contracts.ts';
import type {Source} from './documents/model.ts';
import {documentGoals} from './documents/goal.ts';
import {snapshotEvidenceAllowed,snapshotRoute} from './snapshot-evidence.ts';

export const findingRoute='finding.v1';
const prefix='finding-v1:';
const uuid='[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const decimal='(?:0|[1-9][0-9]{0,18})';
const evidencePattern=new RegExp('^'+prefix+'('+uuid+'):('+decimal+'):([a-f0-9]{64}):('+decimal+'):('+decimal+')$');
const maximum=9223372036854775807n;

type Finding={
  findingId:string;
  title:string;
  revision:string;
  bodyDigest:string;
  workItemId:string;
  taskId:string;
  taskTitle:string;
  taskRevision:string;
  checkpointRevision:string;
  principalId:string;
  sources:Source[];
};

export function isFindingEvidenceId(value:unknown):value is string {
  return typeof value==='string'&&value.startsWith(prefix);
}

const query=`SELECT d.document_id AS findingId,r.title,CAST(r.revision AS TEXT) AS revision,
  r.digest AS bodyDigest,d.work_item_id AS workItemId,d.task_id AS taskId,w.title AS taskTitle,
  CAST(t.revision AS TEXT) AS taskRevision,CAST(t.head AS TEXT) AS checkpointRevision,
  d.owner AS principalId
  FROM documents d
  JOIN document_revisions r USING(project_id,work_item_id,task_id,document_id)
  JOIN tasks t USING(project_id,work_item_id,task_id)
  JOIN work_items w USING(project_id,work_item_id)
  JOIN projects p ON p.id=d.project_id AND p.archived=0
  JOIN store_identity owner ON owner.principal_id=d.owner
  WHERE d.project_id=? AND d.owner=? AND d.state='active' AND d.audience='private'
    AND r.kind='assistant' AND NOT EXISTS(SELECT 1 FROM lab_projects l WHERE l.project_id=d.project_id)`;

function withSources(db:DatabaseSync,p:string,row:Data|undefined,usable:boolean,current:boolean):Finding|undefined {
  if(!row||!usable)return;
  const sources=db.prepare(`SELECT source_json FROM document_sources WHERE project_id=? AND work_item_id=?
    AND task_id=? AND document_id=? AND revision=? ORDER BY evidence_id,route_id LIMIT 11`)
    .all(p,row.workItemId,row.taskId,row.findingId,row.revision)
    .map(r=>JSON.parse(String(r.source_json)) as Source);
  const grant=['snapshot',p,row.principalId,row.workItemId,row.taskId].join(':');
  if(!sources.length||sources.length>10||!sources.every(s=>s.routeId===snapshotRoute&&s.grantId===grant&&
    snapshotEvidenceAllowed(db,p,s,current,usable)))return;
  // A saved report can lose its evidentiary basis even while its quoted
  // snapshots match. Check the originating task, not the task consulting it.
  if(current&&documentGoals(db,{...row,projectId:p,sessionId:sources[0].evidenceId.split(':')[2]})
    .status(row.findingId)?.current===false)return;
  return {...row,sources} as Finding;
}

export function listFindings(db:DatabaseSync,p:string,ctx:Data,usable:boolean){
  if(!usable||ctx.target!=='checkout')return [];
  const rows=db.prepare(query+` AND r.revision=d.head AND d.task_id<>? AND t.target='checkout'
    ORDER BY d.updated_at DESC,d.document_id LIMIT 48`).iterate(p,ctx.principalId,ctx.taskId);
  const matches:{findingId:string,title:string}[]=[];
  for(const row of rows){
    const finding=withSources(db,p,row,usable,true);
    if(!finding)continue;
    matches.push({findingId:finding.findingId,title:finding.title});
    if(matches.length===12)break;
  }
  return matches;
}

export function currentFinding(db:DatabaseSync,p:string,ctx:Data,value:unknown,usable:boolean):Finding|undefined {
  if(!usable||ctx.target!=='checkout')return;
  const findingId=id(value);
  const row=db.prepare(query+` AND r.revision=d.head AND d.task_id<>? AND d.document_id=? AND t.target='checkout'`)
    .get(p,ctx.principalId,ctx.taskId,findingId);
  return withSources(db,p,row,usable,true);
}

export function findingEvidenceRef(p:string,finding:Finding):Source {
  const {findingId,revision,bodyDigest,taskRevision,checkpointRevision,principalId,workItemId,taskId}=finding;
  return {evidenceId:prefix+[findingId,revision,bodyDigest,taskRevision,checkpointRevision].join(':'),
    routeId:findingRoute,revision,grantId:['finding',p,principalId,workItemId,taskId].join(':'),
    grantRevision:taskRevision+':'+checkpointRevision};
}

function referencedFinding(db:DatabaseSync,p:string,evidenceId:unknown,usable:boolean,current:boolean){
  if(!usable||!isFindingEvidenceId(evidenceId)||evidenceId.length>180)return;
  const match=evidencePattern.exec(evidenceId);
  if(!match)return;
  const [,findingId,revision,bodyDigest,taskRevision,checkpointRevision]=match;
  if([revision,taskRevision,checkpointRevision].some(v=>BigInt(v)>maximum))return;
  const owner=db.prepare('SELECT principal_id FROM store_identity').get()?.principal_id;
  if(typeof owner!=='string')return;
  const row=db.prepare(query+` AND d.document_id=? AND r.revision=? AND t.target='checkout'`+
    (current?' AND r.revision=d.head':''))
    .get(p,owner,findingId,revision);
  if(!row||row.bodyDigest!==bodyDigest)return;
  if(current?row.taskRevision!==taskRevision||row.checkpointRevision!==checkpointRevision:
    BigInt(String(row.taskRevision))<BigInt(taskRevision)||BigInt(String(row.checkpointRevision))<BigInt(checkpointRevision))return;
  const finding=withSources(db,p,row,usable,current);
  if(!finding)return;
  const reference=findingEvidenceRef(p,{...finding,taskRevision,checkpointRevision});
  return {finding,reference};
}

export function resolveFindingEvidence(db:DatabaseSync,p:string,evidenceId:string,usable:boolean):Source|undefined {
  return referencedFinding(db,p,evidenceId,usable,true)?.reference;
}

export function findingEvidenceAllowed(db:DatabaseSync,p:string,source:Data,current:boolean,usable:boolean):boolean {
  if(source?.routeId!==findingRoute)return false;
  const ref=referencedFinding(db,p,source.evidenceId,usable,current)?.reference;
  return !!ref&&source.revision===ref.revision&&source.grantId===ref.grantId&&source.grantRevision===ref.grantRevision;
}

// Only the approved proposal is consulted after the read starts. Retain a
// brief excerpt of findings, without forwarding source files or task notes.
const findingLine=/^(Requested capacity|Documented capacity|The requested |Candidate caller |Recorded (?!blocker |next step )|Ownership record )/;
export function readFindingExcerpt(db:DatabaseSync,p:string,reference:Source,usable:boolean):string|undefined {
  const current=referencedFinding(db,p,reference.evidenceId,usable,true);
  if(!current||digest(current.reference)!==digest(reference))return;
  const f=current.finding;
  const row=db.prepare(`SELECT blocks FROM document_revisions WHERE project_id=? AND work_item_id=?
    AND task_id=? AND document_id=? AND revision=? AND digest=?`).get(p,f.workItemId,f.taskId,f.findingId,f.revision,f.bodyDigest);
  if(!row)return;
  const blocks=JSON.parse(String(row.blocks)) as Data[];
  return blocks.filter(b=>b.type==='paragraph'&&typeof b.text==='string'&&findingLine.test(b.text))
    .slice(0,3).map(b=>Array.from(String(b.text).replace(/[\x00-\x1f\x7f-\x9f]|\p{Bidi_Control}/gu,' ')).slice(0,180).join(''))
    .join('\n');
}
