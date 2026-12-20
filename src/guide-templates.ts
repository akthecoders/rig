import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {expected,fail,id,isRecord,missing,only,textField,type Data} from './contracts.ts';

export const templateSchema=`CREATE TABLE guide_templates(
  template_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  work_item_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision>0),
  name TEXT NOT NULL,
  steps TEXT NOT NULL,
  FOREIGN KEY(project_id,work_item_id,task_id,session_id) REFERENCES sessions ON DELETE CASCADE
) STRICT;
CREATE INDEX guide_templates_session ON guide_templates(project_id,work_item_id,task_id,session_id,principal_id);
CREATE TABLE guide_template_history(
  template_id TEXT NOT NULL REFERENCES guide_templates ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  name TEXT NOT NULL,
  steps TEXT NOT NULL,
  PRIMARY KEY(template_id,revision)
) STRICT;`;

const filter='project_id=? AND work_item_id=? AND task_id=? AND session_id=? AND principal_id=?';
const services=new Set(['routing','media','identity']);
const levels=new Set(['error','warning','info']);
const outcomes=new Set(['logs.matches.v1','logs.empty.v1','logs.matches.v2','logs.empty.v2']);
const invalid=()=>fail(400,'Invalid fixture navigation template.');
const supportedName=(value:unknown)=>{
  const name=textField(value,80);
  if(name!==name.trim()||name!==name.normalize('NFC')||!/^[\p{L}\p{N}][\p{L}\p{N}\p{M} _.-]*$/u.test(name))invalid();
  return name;
};

function validatedSteps(value:unknown){
  if(!Array.isArray(value)||value.length<1||value.length>4)return invalid();
  return value.map((step:unknown)=>{
    if(!isRecord(step))return invalid();
    const {target,expectedOutcome,service,level,parameter}=step;
    if(target==='attached.logs'){
      only(step,'target expectedOutcome service level parameter');
      if(!services.has(service)||!levels.has(level)||parameter!=='service'||!outcomes.has(expectedOutcome))return invalid();
      return {target,expectedOutcome,service,level,parameter};
    }
    only(step,'target expectedOutcome');
    if(target==='attached.overview'&&expectedOutcome==='overview.v1'||
       target==='attached.history'&&expectedOutcome==='history.v1')return {target,expectedOutcome};
    return invalid();
  });
}

function version(row:Data){
  return {revision:String(row.revision),name:supportedName(row.name),
    steps:validatedSteps(JSON.parse(String(row.steps)))};
}

export function authorizeReplay(db:DatabaseSync,ctx:Data,replay:unknown,target:string){
  if(!isRecord(replay))return invalid();
  only(replay,'templateId revision position');
  const {templateId,revision,position}=replay;
  if(!Number.isSafeInteger(position)||position<0||position>=4)return invalid();
  const row=db.prepare('SELECT revision,steps FROM guide_templates WHERE '+filter+' AND template_id=?')
    .get(ctx.projectId,ctx.workItemId,ctx.taskId,ctx.sessionId,ctx.principalId,id(templateId));
  if(!row)return missing();
  expected(revision,String(row.revision));
  if(validatedSteps(JSON.parse(String(row.steps)))[position]?.target!==target)return missing();
}

function projectTemplate(db:DatabaseSync,row:Data){
  const templateId=id(row.template_id);
  const history=db.prepare('SELECT revision,name,steps FROM guide_template_history WHERE template_id=? ORDER BY revision DESC')
    .all(templateId).map(version);
  return {templateId,...version(row),history};
}

// The caller has already verified the local actor, current project access
// and the exact task session. Templates contain only approved fixture controls.
export function guideTemplate(db:DatabaseSync,op:string,ctx:Data,a:Data):Data {
  const scope=[id(ctx.projectId),id(ctx.workItemId),id(ctx.taskId),id(ctx.sessionId),id(ctx.principalId)];
  if(op==='guide.template.list'){
    const rows=db.prepare(`SELECT template_id,revision,name,steps FROM guide_templates WHERE ${filter}
      ORDER BY name,template_id LIMIT 20`).all(...scope);
    return {templates:rows.map(row=>projectTemplate(db,row))};
  }
  if(!['guide.template.save','guide.template.remove'].includes(op))return missing();
  expected(a.expectedTaskRevision,ctx.taskRevision);
  if(op==='guide.template.remove'){
    const templateId=id(a.templateId);
    const row=db.prepare(`SELECT revision FROM guide_templates WHERE ${filter} AND template_id=?`).get(...scope,templateId);
    if(!row)return missing();
    expected(a.expectedRevision,String(row.revision));
    db.prepare(`DELETE FROM guide_templates WHERE ${filter} AND template_id=?`).run(...scope,templateId);
    return {templateId,removed:true};
  }
  const name=supportedName(a.name);
  const steps=JSON.stringify(validatedSteps(a.steps));
  if(a.templateId===undefined){
    if(a.expectedRevision!==undefined)return invalid();
    const count=Number(db.prepare(`SELECT count(*) AS count FROM guide_templates WHERE ${filter}`).get(...scope)?.count);
    if(count>=20)fail(413,'This session already has 20 fixture navigation templates.');
    const templateId=randomUUID();
    db.prepare('INSERT INTO guide_templates VALUES(?,?,?,?,?,?,1,?,?)').run(templateId,...scope,name,steps);
    return {templateId,revision:'1',name,steps:JSON.parse(steps),history:[]};
  }

  const templateId=id(a.templateId);
  const row=db.prepare(`SELECT template_id,revision,name,steps FROM guide_templates WHERE ${filter} AND template_id=?`)
    .get(...scope,templateId);
  if(!row)return missing();
  expected(a.expectedRevision,String(row.revision));
  if(Number(row.revision)>=20)fail(413,'This template already has 20 reviewed versions.');
  const revision=Number(row.revision)+1;
  const changed=db.prepare(`UPDATE guide_templates SET revision=?,name=?,steps=? WHERE ${filter} AND template_id=? AND revision=?`)
    .run(revision,name,steps,...scope,templateId,Number(row.revision));
  if(changed.changes!==1)fail(409,'Template changed. Reload before saving.','STALE_REVISION');
  db.prepare('INSERT INTO guide_template_history VALUES(?,?,?,?)').run(templateId,Number(row.revision),String(row.name),String(row.steps));
  return projectTemplate(db,{template_id:templateId,revision,name,steps});
}
