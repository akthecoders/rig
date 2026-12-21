import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {digest,fail,id,missing,stale,type Data} from '../contracts.ts';
import type {Source} from './planner.ts';

// A reviewed private copy, never a live grant. There is no network target,
// raw URI, tool argument, authentication material or restorable permission.
export const goalResourceSchema=`
CREATE TABLE adaptive_goal_resources (
  project_id TEXT NOT NULL, goal_id TEXT NOT NULL, binding TEXT NOT NULL,
  resource_id TEXT NOT NULL, identity TEXT NOT NULL, revision TEXT NOT NULL,
  source TEXT NOT NULL, label TEXT NOT NULL, mime_type TEXT NOT NULL,
  observed_at INTEGER NOT NULL, body TEXT NOT NULL CHECK(length(CAST(body AS BLOB)) BETWEEN 1 AND 8192),
  PRIMARY KEY(project_id,goal_id,resource_id),
  UNIQUE(project_id,goal_id,binding,identity),
  FOREIGN KEY(project_id,goal_id) REFERENCES adaptive_goal_heads ON DELETE CASCADE
) STRICT;`;

export type ResourceCopy={
  identity:string; stamp:string; source:string; name:string; mimeType:string; observedAt:number; text:string;
};

const limit=8;
const where='project_id=? AND goal_id=? AND binding=?';
export function privateGoalResources(db:DatabaseSync,p:string,ctx:Data){
  function key(goalId:string){
    const epoch=db.prepare('SELECT generation FROM root_identity WHERE project_id=?').get(p);
    // A device relink, session or principal change cannot surface prior copies.
    if(!epoch)return;
    return [p,goalId,digest(['goal-resource.v1',p,ctx.principalId,ctx.workItemId,ctx.taskId,ctx.sessionId,epoch.generation])] as const;
  }
  function metadata(goalId:string):Data[]{
    const k=key(goalId);
    if(!k)return [];
    return db.prepare(`SELECT resource_id AS resourceId,revision,source,label AS name,mime_type AS mimeType,observed_at AS observedAt,
      length(CAST(body AS BLOB)) AS bytes FROM adaptive_goal_resources WHERE `+where+' ORDER BY rowid').all(...k);
  }
  function sources(goalId:string):Source[]{
    return metadata(goalId).map(({resourceId,revision,name,source,bytes})=>({
      id:resourceId,revision,name:source+' / '+name,kind:'mcp',complete:false,bytes,
      read(){
        const k=key(goalId);
        const row=k&&db.prepare('SELECT body FROM adaptive_goal_resources WHERE '+where+
          ' AND resource_id=? AND revision=?').get(...k,resourceId,revision);
        if(!row||typeof row.body!=='string')stale();
        return row.body;
      }
    }));
  }
  function keep(goalId:string,copy:ResourceCopy){
    const k=key(goalId);
    if(!k)missing();
    const {identity,source,name,mimeType,text,observedAt,stamp}=copy;
    const revision=digest(['goal-resource-copy.v1',k,identity,stamp,observedAt,text]);
    const prior=db.prepare('SELECT resource_id,observed_at FROM adaptive_goal_resources WHERE '+where+' AND identity=?').get(...k,identity);
    if(prior){
      if(observedAt<=Number(prior.observed_at))stale();
      db.prepare('UPDATE adaptive_goal_resources SET revision=?,source=?,label=?,mime_type=?,observed_at=?,body=? WHERE '+where+' AND identity=?')
        .run(revision,source,name,mimeType,observedAt,text,...k,identity);
      return {resourceId:String(prior.resource_id),revision};
    }
    if(metadata(goalId).length>=limit)fail(413,'Remove a saved resource before adding another to this goal.');
    const resourceId=randomUUID();
    db.prepare('INSERT INTO adaptive_goal_resources VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(...k,resourceId,identity,revision,source,name,mimeType,observedAt,text);
    return {resourceId,revision};
  }
  function remove(goalId:string,a:Data){
    const k=key(goalId),resourceId=id(a.resourceId);
    if(!k||typeof a.resourceRevision!=='string'||db.prepare('DELETE FROM adaptive_goal_resources WHERE '+where+
        ' AND resource_id=? AND revision=?').run(...k,resourceId,a.resourceRevision).changes!==1)stale();
    return {resourceId,revision:a.resourceRevision as string};
  }
  return {metadata,sources,keep,remove};
}
