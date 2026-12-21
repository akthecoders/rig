import type {DatabaseSync} from 'node:sqlite';
import {digest,fail,type Data} from '../contracts.ts';
import type {Source} from '../documents/model.ts';

// The reference belongs to the implementation draft. Removing the ticket
// must leave a stale reference, never silently turn it into an unlinked draft.
export const requirementLinksSchema=`
CREATE TABLE draft_requirements (
  project_id TEXT NOT NULL, work_item_id TEXT NOT NULL, task_id TEXT NOT NULL,
  session_id TEXT NOT NULL, file_id TEXT NOT NULL,
  citation TEXT NOT NULL CHECK(json_valid(citation)),
  PRIMARY KEY(project_id,work_item_id,task_id,session_id,file_id),
  FOREIGN KEY(project_id,work_item_id,task_id,session_id,file_id) REFERENCES source_drafts ON DELETE CASCADE
) STRICT;
CREATE TRIGGER discard_draft_requirement AFTER UPDATE OF content ON source_drafts WHEN NEW.content IS NULL
BEGIN
  DELETE FROM draft_requirements WHERE project_id=NEW.project_id AND work_item_id=NEW.work_item_id
    AND task_id=NEW.task_id AND session_id=NEW.session_id AND file_id=NEW.file_id;
END;`;

type Requirement={fileId:string;source:Source};

export function draftRequirements(db:DatabaseSync,p:string,ctx:Data){
  const scope=[p,ctx.workItemId,ctx.taskId,ctx.sessionId];
  function read(fileId:string):Requirement|undefined{
    const row=db.prepare(`SELECT citation FROM draft_requirements
      WHERE project_id=? AND work_item_id=? AND task_id=? AND session_id=? AND file_id=?`).get(...scope,fileId);
    if(row)return JSON.parse(String(row.citation));
  }
  function matches(fileId:string,requirement:Requirement){
    const prior=read(fileId);
    return !!prior&&digest(prior)===digest(requirement);
  }
  function attach(rows:Data[],requirement:Requirement){
    const insert=db.prepare(`INSERT INTO draft_requirements VALUES(?,?,?,?,?,?)
      ON CONFLICT DO UPDATE SET citation=excluded.citation`);
    for(const {fileId} of rows)insert.run(...scope,fileId,JSON.stringify(requirement));
  }
  function forFiles(files:Data[],explicit?:Requirement){
    // A delivery has one requirement. An explicit choice during preparation
    // cannot replace a reviewed selection on any participating draft.
    let requirement=explicit;
    for(const {fileId} of files){
      const prior=read(fileId);
      if(!prior)continue;
      if(!ctx.sourceAllowed(prior.source,true))
        fail(409,'A linked requirement changed or became unavailable. Select a current requirement and preview the affected drafts again.','STALE_REVISION');
      if(requirement&&digest(requirement)!==digest(prior))
        fail(409,'Choose drafts with the same requirement or review their requirement links together first.','STALE_REVISION');
      requirement=prior;
    }
    return requirement;
  }
  return {matches,attach,read,forFiles};
}
