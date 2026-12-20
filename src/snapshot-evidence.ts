import type {DatabaseSync} from 'node:sqlite';
import type {Data} from './contracts.ts';
import type {Source} from './documents/model.ts';

export const snapshotRoute='snapshot.v1';
const prefix='snapshot-v1:';
const uuid='[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const decimal='(?:0|[1-9][0-9]{0,18})';
const pattern=new RegExp('^'+prefix+'('+uuid+'):('+uuid+'):([a-f0-9]{64}):('+decimal+')$');
const revision=new RegExp('^'+decimal+'$');
const maximum=9223372036854775807n;
const bounded=(value:string)=>revision.test(value)&&BigInt(value)<=maximum;

export function isSnapshotEvidenceId(value:unknown):value is string {
  return typeof value==='string'&&value.startsWith(prefix);
}

// An evidence ID identifies the source snapshot and the exact draft as read.
// The source reference records the project-specific grant and checkout epoch.
export function snapshotEvidenceId(file:Data,sessionId:string):string {
  return prefix+[file.fileId,sessionId,file.baseDigest,file.draftRevision].join(':');
}

function snapshot(db:DatabaseSync,p:string,evidenceId:unknown,usable:boolean){
  if(!usable||!isSnapshotEvidenceId(evidenceId)||evidenceId.length>180)return;
  const match=pattern.exec(evidenceId);
  if(!match)return;
  const [,fileId,sessionId,basis,draftRevision]=match;
  if(!bounded(draftRevision))return;
  const row=db.prepare(`SELECT CAST(f.revision AS TEXT) AS revision,
    f.base_digest AS baseDigest,CAST(COALESCE(d.revision,0) AS TEXT) AS draftRevision,
    d.content IS NOT NULL AND d.base_digest<>f.base_digest AS conflict,
    f.principal_id AS principal,s.work_item_id AS workItemId,s.task_id AS taskId,
    CAST(f.generation AS TEXT) AS generation,CAST(COALESCE(l.grant_revision,0) AS TEXT) AS labRevision
    FROM source_entries f JOIN projects p ON p.id=f.project_id AND p.archived=0
    JOIN store_identity owner ON owner.principal_id=f.principal_id
    JOIN sessions s ON s.project_id=f.project_id AND s.principal_id=f.principal_id AND s.session_id=?
    LEFT JOIN source_drafts d ON d.project_id=s.project_id AND d.file_id=f.file_id
      AND d.work_item_id=s.work_item_id AND d.task_id=s.task_id AND d.session_id=s.session_id
    LEFT JOIN lab_projects l ON l.project_id=f.project_id
    WHERE f.project_id=? AND f.file_id=? AND (l.project_id IS NULL OR l.enabled=1)
      AND NOT EXISTS(SELECT 1 FROM incoming_inputs i WHERE i.project_id=f.project_id AND i.file_id=f.file_id
        AND (i.work_item_id<>s.work_item_id OR i.task_id<>s.task_id))
      AND f.generation=COALESCE((SELECT generation FROM root_identity WHERE project_id=f.project_id),0)`)
    .get(sessionId,p,fileId) as Data|undefined;
  if(!row)return;
  const link:Source={evidenceId,routeId:snapshotRoute,revision:row.revision,
    grantId:['snapshot',p,row.principal,row.workItemId,row.taskId].join(':'),
    grantRevision:row.generation+':'+row.labRevision};
  return {link,draftRevision:row.draftRevision as string,referencedDraft:draftRevision,
    exact:basis===row.baseDigest&&draftRevision===row.draftRevision&&!row.conflict};
}

// New links can only be acquired for a current source. Ordinary evidence APIs
// should not return file contents. The file operation keeps its task scope.
export function resolveSnapshotEvidence(db:DatabaseSync,p:string,evidenceId:string,usable:boolean):Source|undefined {
  const found=snapshot(db,p,evidenceId,usable);
  return found?.exact?found.link:undefined;
}

// Superseded text remains readable as dated private history while its grant and
// file still exist. A revoked grant, root relink or removed file hides the text.
export function snapshotEvidenceAllowed(db:DatabaseSync,p:string,source:Data,current:boolean,usable:boolean):boolean {
  if(source?.routeId!==snapshotRoute||typeof source.revision!=='string'||!bounded(source.revision))return false;
  const found=snapshot(db,p,source.evidenceId,usable);
  if(!found||found.link.grantId!==source.grantId||found.link.grantRevision!==source.grantRevision)return false;
  if(current)return found.exact&&found.link.revision===source.revision;
  return BigInt(found.link.revision)>=BigInt(source.revision)&&BigInt(found.draftRevision)>=BigInt(found.referencedDraft);
}
