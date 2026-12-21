import type {DatabaseSync} from 'node:sqlite';
import {digest,fail,id,stale,type Data} from './contracts.ts';
import {priorSkillSteps} from './skills/index.ts';

// New consent, independent of presentation settings and shared patterns.
// Never mine the historical receipt log, draft contents, prompts or task text.
export const nextStepSchema=`CREATE TABLE private_step_consent(
 project_id TEXT NOT NULL,principal TEXT NOT NULL,
 PRIMARY KEY(project_id,principal),
 FOREIGN KEY(project_id,principal) REFERENCES private_preferences ON DELETE CASCADE
) STRICT;
CREATE TABLE private_step_events(
 project_id TEXT NOT NULL,principal TEXT NOT NULL,work_item_id TEXT NOT NULL,task_id TEXT NOT NULL,session_id TEXT NOT NULL,
 generation INTEGER NOT NULL,action TEXT NOT NULL,observed INTEGER NOT NULL,
 FOREIGN KEY(project_id,principal) REFERENCES private_step_consent ON DELETE CASCADE,
 FOREIGN KEY(project_id,work_item_id,task_id,session_id) REFERENCES sessions ON DELETE CASCADE
) STRICT;
CREATE INDEX private_step_owner ON private_step_events(project_id,principal);
CREATE TABLE private_step_hidden(
 project_id TEXT NOT NULL,principal TEXT NOT NULL,pattern TEXT NOT NULL,observed INTEGER NOT NULL,
 PRIMARY KEY(project_id,principal,pattern),
 FOREIGN KEY(project_id,principal) REFERENCES private_step_consent ON DELETE CASCADE
) STRICT;`;

const horizon=30*86400000;
const owner='project_id=? AND principal=?';
const actions=new Map([
  ['goal.open','set a goal'],['goal.start','check the goal against current sources'],['goal.decide','review the goal criteria'],
  ['file.import','add a source'],['folder.import','add a source'],['file.saveDraft','draft a file change'],
  ['delivery.changeSave','draft a file change'],
  ['document.create','create a document'],['document.save','revise a document'],
  ['thread.create','open a discussion'],['thread.reply','respond to a discussion'],
  ['work.save','save a checkpoint'],
  ['skill.teach','draft a reusable skill'],['skill.review','review the skill'],
  ['delivery.prepare','prepare a change for review'],['delivery.review','review a proposed change'],
  ['guide.template.save','save a navigation template']
]);
// Corrections interrupt the sequence. Do not learn a shortcut from work the
// engineer withdrew, or join actions on opposite sides of a correction.
const corrections=new Set(['goal.stop','goal.revise','file.remove','file.discardDraft','file.replace',
  'skill.withdraw','skill.correct','delivery.repairSave','delivery.reversalApply','guide.template.remove','work.discardDraft','document.discardDraft']);
export function clearSteps(db:DatabaseSync,p:string,actor:string){
  db.prepare('DELETE FROM private_step_events WHERE '+owner).run(p,actor);
  db.prepare('DELETE FROM private_step_hidden WHERE '+owner).run(p,actor);
}
export function expireSteps(db:DatabaseSync,now=Date.now()){
  for(const table of ['private_step_events','private_step_hidden'])
    db.prepare('DELETE FROM '+table+' WHERE observed<=? OR observed>?').run(now-horizon,now);
}
export function rememberStep(db:DatabaseSync,p:string,actor:string,a:Data,op:string,eligible:()=>boolean,now=Date.now()){
  const reset=corrections.has(op)||op==='folder.import'&&a.fileId!==undefined||
    op==='suggestion.decide'&&a.decision==='reject';
  const action=reset?undefined:actions.get(op),key=[p,actor];
  if((!action&&!reset)||!a.sessionId||!a.taskId||!a.workItemId||
      !db.prepare('SELECT 1 FROM private_step_consent WHERE '+owner).get(...key)||!eligible())return;
  const session=[...key,a.workItemId,a.taskId,a.sessionId];
  const scope=owner+' AND work_item_id=? AND task_id=? AND session_id=?';
  if(!action){
    let changed=db.prepare('DELETE FROM private_step_events WHERE '+scope).run(...session).changes!==0;
    if(op==='skill.correct'||op==='skill.withdraw'){
      // Skills may be corrected from another task. Interrupt the original
      // streams only when the corresponding opt-in observation still exists.
      const origin=owner+' AND task_id=? AND session_id=?';
      for(const step of priorSkillSteps(db,p,actor,a.skillId)){
        const from=[...key,step.taskId,step.sessionId];
        if(!db.prepare('SELECT 1 FROM private_step_events WHERE '+origin+' AND action=?')
          .get(...from,actions.get(step.op)!))continue;
        db.prepare('DELETE FROM private_step_events WHERE '+origin).run(...from);
        changed=true;
      }
    }
    return changed;
  }
  const root=db.prepare('SELECT generation FROM root_identity WHERE project_id=?').get(p);
  if(!root)return;
  db.prepare('DELETE FROM private_step_events WHERE '+owner+' AND (observed<=? OR observed>? OR generation<>?)')
    .run(...key,now-horizon,now,root.generation);
  const last=db.prepare('SELECT action FROM private_step_events WHERE '+scope+' ORDER BY rowid DESC LIMIT 1').get(...session);
  if(last?.action===action)return;
  db.prepare('INSERT INTO private_step_events VALUES(?,?,?,?,?,?,?,?)').run(...session,root.generation,action,now);
  db.prepare('DELETE FROM private_step_events WHERE rowid IN (SELECT rowid FROM private_step_events WHERE '+owner+
    ' ORDER BY rowid DESC LIMIT -1 OFFSET 768)').run(...key);
  return true;
}

type Step={action:string;observed:number;work_item_id:string;task_id:string;session_id:string};
function recommend(db:DatabaseSync,p:string,actor:string,a:Data,now:number){
  if(!a.sessionId)return;
  const key=[p,actor];
  const setting=db.prepare('SELECT revision FROM private_step_consent JOIN private_preferences USING(project_id,principal) WHERE '+owner).get(...key);
  if(!setting)return;
  const task=db.prepare('SELECT revision FROM tasks WHERE project_id=? AND work_item_id=? AND task_id=?').get(p,a.workItemId,a.taskId);
  if(!task)return;
  const events=db.prepare(`SELECT e.work_item_id,e.task_id,e.session_id,e.action,e.observed FROM private_step_events e
    JOIN root_identity r ON r.project_id=e.project_id AND r.generation=e.generation
    JOIN sessions s USING(project_id,work_item_id,task_id,session_id)
    WHERE e.project_id=? AND e.principal=? AND s.principal_id=e.principal AND e.observed>? AND e.observed<=?
    ORDER BY e.rowid`).all(...key,now-horizon,now) as Step[];
  const streams=Map.groupBy(events,e=>e.session_id);
  const current=streams.get(a.sessionId);
  if(!current?.length||current.some(e=>e.task_id!==a.taskId||e.work_item_id!==a.workItemId))return;
  // Longest supported suffix first. Every independent work item gets one
  // vote. Disagreement across its sessions counts against confidence.
  const exceptions=new Set<string>();
  for(let length=Math.min(3,current.length);length>0;length--){
    const prefix=current.slice(-length).map(e=>e.action);
    const votes=new Map<string,Set<string>>();
    let oldest=current.at(-length)!.observed;
    for(const stream of streams.values()){
      if(stream[0].work_item_id===a.workItemId)continue;
      for(let i=length;i<=stream.length;i++){
        if(!prefix.every((step,j)=>stream[i-length+j].action===step))continue;
        // Work that stopped here is part of the denominator. Counting only
        // the occasions with a follow-up would overstate the pattern.
        const next=stream[i],item=stream[i-1].work_item_id;
        if(!votes.has(item))votes.set(item,new Set());
        if(next)votes.get(item)!.add(next.action);
        oldest=Math.min(oldest,stream[i-length].observed);
      }
    }
    if(votes.size<3){
      for(const set of votes.values())for(const action of set)exceptions.add(action);
      continue;
    }
    const counts=new Map<string,number>();
    for(const set of votes.values())if(set.size===1)for(const step of set)counts.set(step,1+(counts.get(step)??0));
    const winner=[...counts].find(([,n])=>n>=3&&n*4>=votes.size*3);
    if(!winner)return;
    const [action,support]=winner;
    if([...exceptions].some(s=>s!==action)||current.some(e=>e.action===action))return;
    const pattern=digest([1,prefix.at(-1),action]);
    if(db.prepare('SELECT 1 FROM private_step_hidden WHERE '+owner+' AND pattern=? AND observed>? AND observed<=?')
      .get(...key,pattern,now-horizon,now))return;
    const token=digest([pattern,setting.revision,task.revision,current,prefix,support,votes.size,oldest]);
    const nextStepId=[a.workItemId,a.taskId,a.sessionId,token].join('.');
    return {pattern,hint:{version:1,nextStepId,sessionId:a.sessionId,preferenceRevision:String(setting.revision),
      taskRevision:String(task.revision),expiresAt:oldest+horizon,support,compared:votes.size,
      suggestion:'You could '+action+' next.',
      reason:'After “'+prefix.join('” → “')+'”, you did this in '+support+' of '+votes.size+' other work items in this project.'}};
  }
}
export function nextStepSuggestion(db:DatabaseSync,p:string,actor:string,a:Data,now=Date.now()){
  return recommend(db,p,actor,a,now)?.hint;
}
export function dismissStep(db:DatabaseSync,p:string,actor:string,value:unknown,now:number){
  if(typeof value!=='string'||value.length>180)fail(400,'Choose a current suggestion.');
  const [work,task,session]=value.split('.');
  const result=recommend(db,p,actor,{workItemId:id(work),taskId:id(task),sessionId:id(session)},now);
  if(!result||result.hint.nextStepId!==value)stale();
  db.prepare('INSERT OR REPLACE INTO private_step_hidden VALUES(?,?,?,?)').run(p,actor,result.pattern,now);
}
