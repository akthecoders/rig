import type {DatabaseSync} from 'node:sqlite';
import {fail,type Data} from '../contracts.ts';
import {Fault} from '../registry.ts';
import {designSelection} from './design.ts';

// One explicit selection per private draft. Keep the pin through further
// edits and repairs. Discard ends the association even if the row is reused.
export const designLinksSchema=`
CREATE TABLE draft_designs (
  project_id TEXT NOT NULL, work_item_id TEXT NOT NULL, task_id TEXT NOT NULL,
  session_id TEXT NOT NULL, file_id TEXT NOT NULL, pin TEXT NOT NULL,
  prior_evidence_id TEXT NOT NULL, selection TEXT NOT NULL CHECK(json_valid(selection)),
  PRIMARY KEY(project_id,work_item_id,task_id,session_id,file_id),
  FOREIGN KEY(project_id,work_item_id,task_id,session_id,file_id) REFERENCES source_drafts ON DELETE CASCADE
) STRICT;
CREATE TRIGGER discard_draft_design AFTER UPDATE OF content ON source_drafts WHEN NEW.content IS NULL
BEGIN
  DELETE FROM draft_designs WHERE project_id=NEW.project_id AND work_item_id=NEW.work_item_id
    AND task_id=NEW.task_id AND session_id=NEW.session_id AND file_id=NEW.file_id;
END;`;

export type DesignLink={pin:string;selection:Data};

export function draftDesigns(db:DatabaseSync,p:string,ctx:Data){
  const scope=[p,ctx.workItemId,ctx.taskId,ctx.sessionId];
  function matches(fileId:string,pin:string){
    return !!db.prepare(`SELECT 1 FROM draft_designs WHERE project_id=? AND work_item_id=?
      AND task_id=? AND session_id=? AND file_id=? AND pin=?`).get(...scope,fileId,pin);
  }
  function attach(rows:Data[],design:Data,prior:Map<string,string>){
    const insert=db.prepare(`INSERT INTO draft_designs VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT DO UPDATE SET pin=excluded.pin,prior_evidence_id=excluded.prior_evidence_id,selection=excluded.selection`);
    for(const {fileId} of rows)insert.run(...scope,fileId,design.pin,prior.get(fileId)!,JSON.stringify(design.selection));
  }
  function status(files:Data[],links:DesignLink[]=[],taskId=ctx.taskId,sessionId=ctx.sessionId){
    const findings:string[]=[];
    let current=true;
    for(const link of links){
      try{
        // A coordinated edit may itself supersede a citation. Only this
        // delivery can retain it as pre-edit evidence, with both the old
        // grant and its exact successor in this bundle still accessible.
        let historical=false;
        const live=designSelection(db,p,{...ctx,taskId,sessionId},link.selection,source=>{
          const [,fileId,,base]=source.evidenceId.split(':');
          const current=files.find(f=>f.fileId===fileId)?.source;
          if(!current||current.revision!==source.revision||current.evidenceId.split(':')[3]!==base||
             !ctx.sourceAllowed(current,true))return false;
          const record=db.prepare(`SELECT prior_evidence_id FROM draft_designs WHERE project_id=? AND work_item_id=?
            AND task_id=? AND session_id=? AND file_id=? AND pin=?`).get(p,ctx.workItemId,taskId,sessionId,fileId,link.pin);
          if(record?.prior_evidence_id!==source.evidenceId)return false;
          historical=true;
          return true;
        });
        if(live.pin!==link.pin){current=false;continue}
        if(historical)findings.push('This design cites the pre-edit version of a file in this bundle.');
        findings.push('Saved design · revision '+live.revision+' · sections '+
          live.selection.blockIds.length+' · discussions '+live.selection.threads.length+'.');
      }catch(e){
        if(!(e instanceof Fault)||![400,403,404,409,413].includes(e.status))throw e;
        // A stale link must not mask a later loss of access to another
        // design in the same bundle. In that case hide the entire view.
        if(e.status===403||e.status===404)return {current:false,unavailable:true,findings:[]};
        current=false;
      }
    }
    return {current,unavailable:false,findings:current?findings:[]};
  }
  function links(files:Data[]):DesignLink[]{
    const rows=db.prepare(`SELECT DISTINCT pin,selection FROM draft_designs
      WHERE project_id=? AND work_item_id=? AND task_id=? AND session_id=?
      AND file_id IN (SELECT value FROM json_each(?)) ORDER BY pin`).all(...scope,JSON.stringify(files.map(f=>f.fileId)));
    return rows.map(row=>({pin:String(row.pin),selection:JSON.parse(String(row.selection))}));
  }
  function forFiles(files:Data[]){
    const designs=links(files);
    if(!designs.length)return {};
    if(!status(files,designs).current)fail(409,'A linked design or discussion changed. Select current passages and preview the affected drafts again.','STALE_REVISION');
    return {designs};
  }
  return {matches,attach,status,links,forFiles};
}
