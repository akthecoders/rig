import type {DatabaseSync} from 'node:sqlite';
import {expected,fail,id,type Data} from './contracts.ts';

// One row per private principal. No labels, prompts, paths or content are stored.
export const homeSchema=`CREATE TABLE local_home(
 principal TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
 revision INTEGER NOT NULL, mode TEXT NOT NULL, panels TEXT NOT NULL
) STRICT`;

export function layout(db:DatabaseSync,actor:string){
  const row=db.prepare(`SELECT h.revision,h.mode,h.panels,p.id FROM local_home h
    LEFT JOIN projects p ON p.id=h.project_id AND p.archived=0 WHERE h.principal=?`).get(actor);
  return {revision:String(row?.revision??0),mode:row?.mode??'adaptive',panels:row?JSON.parse(String(row.panels)):[],
    ...(row?.id?{projectId:String(row.id)}:{})};
}

export function saveLayout(db:DatabaseSync,p:string,actor:string,a:Data){
  const {mode,panels,preferred}=a;
  if(!['adaptive','ambient','command'].includes(mode)||typeof preferred!=='boolean'||!Array.isArray(panels)
      ||panels.length>8||new Set(panels).size!==panels.length
      ||!panels.every(k=>typeof k==='string'&&/^[a-z0-9-]{1,24}$/i.test(k)))
    fail(400,'Invalid home settings.');
  expected(a.expectedRevision,layout(db,actor).revision);
  db.prepare(`INSERT INTO local_home VALUES(?,?,1,?,?) ON CONFLICT(principal) DO UPDATE SET
    revision=revision+1,project_id=excluded.project_id,mode=excluded.mode,panels=excluded.panels`)
    .run(actor,preferred?id(p):null,mode,JSON.stringify(panels));
  return layout(db,actor);
}

// Only advertise drafts visible to this principal. Hidden sources must never
// produce even a draft badge in the session picker.
export function sessionHints(db:DatabaseSync,project:string,a:Data,work:Data,allowed:(source:Data)=>boolean,files=false){
  const keys=[project,id(a.workItemId),id(a.taskId)];
  const has=new Set(work.drafts.map((d:Data)=>d.sessionId));
  const task='project_id=? AND work_item_id=? AND task_id=?';
  for(const row of db.prepare("SELECT session_id,basis FROM flow_draft WHERE "+task+" AND state='open'").all(...keys)){
    if(JSON.parse(String(row.basis)).every((s:Data)=>allowed(s)))has.add(row.session_id);
  }
  const attached=db.prepare('SELECT source_json FROM document_sources WHERE '+task+' AND document_id=? AND revision IN (?,?)');
  const links=db.prepare('SELECT source_json FROM document_draft_sources WHERE '+task+' AND document_id=? AND session_id=? AND draft_id=?');
  for(const d of db.prepare(`SELECT b.session_id,b.draft_id,b.document_id,b.base_revision,d.head
    FROM document_drafts b JOIN documents d USING(project_id,work_item_id,task_id,document_id)
    WHERE ${task} AND d.owner=(SELECT principal_id FROM store_identity) AND d.audience='private'
    AND b.state='open' AND d.state='active'`).all(...keys)){
    const refs=[...attached.all(...keys,d.document_id,d.base_revision,d.head),
      ...links.all(...keys,d.document_id,d.session_id,d.draft_id)];
    if(refs.every(r=>allowed(JSON.parse(String(r.source_json)))))has.add(d.session_id);
  }
  if(files)for(const f of db.prepare(`SELECT d.session_id FROM source_drafts d JOIN source_entries f USING(project_id,file_id)
    JOIN sessions s USING(project_id,work_item_id,task_id,session_id)
    JOIN store_identity owner ON owner.principal_id=s.principal_id
    WHERE d.project_id=? AND d.work_item_id=? AND d.task_id=? AND d.content IS NOT NULL
      AND f.principal_id=s.principal_id AND f.generation=COALESCE((SELECT generation FROM root_identity WHERE project_id=?),0)
      AND NOT EXISTS(SELECT 1 FROM incoming_inputs i WHERE i.project_id=f.project_id AND i.file_id=f.file_id
        AND (i.work_item_id<>d.work_item_id OR i.task_id<>d.task_id))`).all(...keys,project))has.add(f.session_id);
  for(const s of work.sessions)s.hasDraft=has.has(s.sessionId);
  return work;
}
