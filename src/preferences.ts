import type {DatabaseSync} from 'node:sqlite';
import {clearSteps,dismissStep} from './next-step.ts';
import {intakeAttention} from './task-context.ts';
import {expected,fail,missing,only,type Data} from './contracts.ts';
import {currentWorkflowCounts,type ReviewLookup} from './evidence-interests.ts';
export {evidenceChoiceSchema,patternReviewSchema,rememberAcceptedEvidence,privateEvidenceSuggestion,type ReviewLookup} from './evidence-interests.ts';

export const preferenceSchema=`CREATE TABLE private_preferences(
 project_id TEXT NOT NULL REFERENCES projects(id),principal TEXT NOT NULL,revision INTEGER NOT NULL,
 learning INTEGER NOT NULL,style TEXT,expires INTEGER,dismissed INTEGER,schedule TEXT,
 PRIMARY KEY(project_id,principal)
) STRICT;
CREATE TABLE private_choices(
 project_id TEXT NOT NULL,principal TEXT NOT NULL,task_id TEXT NOT NULL,task_revision TEXT NOT NULL,
 style TEXT NOT NULL,observed INTEGER NOT NULL,
 PRIMARY KEY(project_id,principal,task_id),
 FOREIGN KEY(project_id,principal) REFERENCES private_preferences ON DELETE CASCADE
) STRICT;`;
export const patternSchema=`CREATE TABLE pattern_consent(
 project_id TEXT NOT NULL,principal TEXT NOT NULL,PRIMARY KEY(project_id,principal),
 FOREIGN KEY(project_id,principal) REFERENCES private_preferences ON DELETE CASCADE
) STRICT;
CREATE TABLE private_patterns(
 project_id TEXT NOT NULL,principal TEXT NOT NULL,pattern TEXT NOT NULL,task_id TEXT NOT NULL,observed INTEGER NOT NULL,
 PRIMARY KEY(project_id,principal,pattern,task_id),
 FOREIGN KEY(project_id,principal) REFERENCES pattern_consent ON DELETE CASCADE
) STRICT;`;
const horizon=30*86400000;
const where='project_id=? AND principal=?';
const day=(time:number)=>new Date(time).toDateString();
const hour=(n:number)=>Number.isInteger(n)&&n>=0&&n<24;

// One profile represents one device and principal. No source text, client
// identifiers, inferred defaults or prompts form part of a choice.
export function preference(db:DatabaseSync,p:string,actor:string,op:string,a:Data,ctx?:Data,now=Date.now(),lookup?:ReviewLookup,
  canUseIntake=false):Data{
  const key=[p,actor];
  const current=()=>db.prepare('SELECT * FROM private_preferences WHERE '+where).get(...key);
  function snapshot():Data{
    const row=current();
    const learning=row?.learning===1,expiresAt=Number(row?.expires??0);
    const schedule=row?.schedule?JSON.parse(String(row.schedule)):null;
    const result:Data={revision:String(row?.revision??0),learning,schedule,style:'default'};
    if(db.prepare('SELECT 1 FROM private_step_consent WHERE '+where).get(...key))result.nextStepLearning=true;
    if(db.prepare('SELECT 1 FROM pattern_consent WHERE '+where).get(...key)){
      result.patternLearning=true;
      const guide=db.prepare('SELECT count(*) AS tasks FROM private_patterns WHERE '+where+
        " AND pattern='guide.query-logs' AND observed>? AND observed<=?").get(...key,now-horizon,now);
      const patterns=lookup?currentWorkflowCounts(db,p,actor,now,lookup):[];
      if(guide&&Number(guide.tasks)>=3)patterns.push({patternId:'guide.query-logs',tasks:Number(guide.tasks)});
      result.patterns=patterns.sort((a,b)=>a.patternId.localeCompare(b.patternId));
    }
    if(expiresAt>now&&row?.style){result.style=row.style;result.expiresAt=expiresAt}
    if(learning&&Number(row?.dismissed??0)<=now&&result.style==='default'){
      const rows=db.prepare(`SELECT c.style,c.observed FROM private_choices c JOIN tasks t
        ON t.project_id=c.project_id AND t.task_id=c.task_id AND CAST(t.revision AS TEXT)=c.task_revision
        WHERE c.project_id=? AND c.principal=? AND c.observed>? AND c.observed<=? ORDER BY c.observed`).all(...key,now-horizon,now);
      for(const style of ['compact','expanded']){
        const matching=rows.filter(r=>r.style===style);
        const days=new Set(matching.map(r=>day(Number(r.observed))));
        if(matching.length<3||matching.length*4<rows.length*3||days.size<2)continue;
        result.suggestion={style,expiresAt:Number(rows[0].observed)+horizon,
          reason:'You chose '+style+' evidence in '+matching.length+' of '+rows.length+' tasks over '+days.size+' days in this project.'};
      }
    }
    if(schedule){
      const h=new Date(now).getHours(),{quietStart:start,quietEnd:end}=schedule;
      const quiet=start<=end?h>=start&&h<end:h>=start||h<end;
      if(!quiet){
        const {n}=db.prepare('SELECT count(*) AS n FROM tasks WHERE project_id=?').get(p)!;
        let incidents=0;
        if(schedule.onCall&&canUseIntake){
          const pages=db.prepare(`SELECT DISTINCT r.work_item_id,r.task_id FROM incoming_receipts r
            JOIN work_items w USING(project_id,work_item_id) WHERE r.project_id=? AND w.kind='incident'`).all(p);
          for(const page of pages)if(intakeAttention(db,[p,String(page.work_item_id),String(page.task_id)],actor)?.unreviewed)incidents++;
        }
        const urgent=schedule.onCall&&Number(incidents)>0;
        if(urgent||h===schedule.hour&&Number(n)>0)
          result.reminder={day:day(now),reason:urgent?'On-call review':'Scheduled briefing',count:Number(urgent?incidents:n)};
      }
    }
    return result;
  }
  if(op==='preference.list')return snapshot();
  const row=current();
  expected(a.expectedRevision,Number(row?.revision??0));
  let learning=row?.learning===1,style=row?.style??null,expires=row?.expires??null,
    dismissed=row?.dismissed??null,schedule=row?.schedule??null;
  const erase=()=>{
    db.prepare('DELETE FROM private_choices WHERE '+where).run(...key);
    db.prepare('DELETE FROM private_evidence_reviews WHERE '+where).run(...key);
  };
  db.prepare('DELETE FROM private_choices WHERE '+where+' AND (observed<=? OR observed>?)').run(...key,now-horizon,now);
  db.prepare('DELETE FROM private_evidence_reviews WHERE '+where+' AND (observed<=? OR observed>?)').run(...key,now-horizon,now);
  db.prepare('DELETE FROM private_pattern_reviews WHERE '+where+' AND (observed<=? OR observed>?)').run(...key,now-horizon,now);
  if(op==='preference.configure'){
    if(a.learning!==undefined){
      if(typeof a.learning!=='boolean')fail(400,'Choose whether to learn.');
      learning=a.learning;
      if(!learning){erase();dismissed=null}
    }
    if(a.schedule!==undefined){
      if(a.schedule===null)schedule=null;
      else{
        only(a.schedule,'hour quietStart quietEnd onCall');
        const {hour:h,quietStart,quietEnd,onCall}=a.schedule;
        if(![h,quietStart,quietEnd].every(hour)||typeof onCall!=='boolean')fail(400,'Choose valid local hours.');
        schedule=JSON.stringify({hour:h,quietStart,quietEnd,onCall});
      }
    }
  }else if(op==='preference.forget'){
    if(!['setting','history','all'].includes(a.what))fail(400,'Choose what to forget.');
    if(a.what!=='history'){style=null;expires=null}
    if(a.what==='all'){learning=false;schedule=null}
    erase();dismissed=null;
  }else if(op==='preference.dismiss'){
    if(a.nextStepId!==undefined)dismissStep(db,p,actor,a.nextStepId,now);
    else{
      if(!snapshot().suggestion)missing();
      dismissed=now+horizon;
    }
  }else if(op==='preference.observe'||op==='assistant.keep'){
    if(!ctx||!['compact','expanded'].includes(a.style))fail(400,'Choose a presentation.');
    expected(a.expectedTaskRevision,ctx.taskRevision);
    if(op==='assistant.keep'){
      style=a.style;expires=now+horizon;dismissed=null;
    }else{
      if(!learning)missing();
      db.prepare(`INSERT INTO private_choices VALUES(?,?,?,?,?,?) ON CONFLICT DO UPDATE SET
        style=excluded.style,task_revision=excluded.task_revision,observed=excluded.observed
        WHERE style<>excluded.style OR task_revision<>excluded.task_revision`).run(...key,ctx.taskId,ctx.taskRevision,a.style,now);
    }
  }else missing();
  db.prepare(`INSERT INTO private_preferences VALUES(?,?,1,?,?,?,?,?)
    ON CONFLICT DO UPDATE SET revision=revision+1,learning=excluded.learning,style=excluded.style,
    expires=excluded.expires,dismissed=excluded.dismissed,schedule=excluded.schedule`)
    .run(...key,Number(learning),style,expires,dismissed,schedule);
  if(op==='preference.configure'&&a.nextStepLearning!==undefined){
    if(typeof a.nextStepLearning!=='boolean')fail(400,'Choose whether to learn action order.');
    if(a.nextStepLearning)db.prepare('INSERT OR IGNORE INTO private_step_consent VALUES(?,?)').run(...key);
    else db.prepare('DELETE FROM private_step_consent WHERE '+where).run(...key);
  }
  if(op==='preference.forget'&&a.what==='history')clearSteps(db,p,actor);
  if(op==='preference.forget'&&a.what==='all')db.prepare('DELETE FROM private_step_consent WHERE '+where).run(...key);
  if(op==='preference.configure'&&a.patternLearning!==undefined){
    if(typeof a.patternLearning!=='boolean')fail(400,'Choose whether to remember reviewed workflows.');
    if(a.patternLearning)db.prepare('INSERT OR IGNORE INTO pattern_consent VALUES(?,?)').run(...key);
    else db.prepare('DELETE FROM pattern_consent WHERE '+where).run(...key);
  }
  if(op==='preference.forget'&&a.what==='all')db.prepare('DELETE FROM pattern_consent WHERE '+where).run(...key);
  if(op==='preference.forget'&&a.what==='history')db.prepare('DELETE FROM private_patterns WHERE '+where).run(...key);
  return snapshot();
}

// Only a coarse workflow type is counted, at most once per distinct task.
// No path, note, recording, template name or run output is collected here.
export function rememberPattern(db:DatabaseSync,ctx:Data,pattern:string,remove=false){
  const now=Date.now(),key=[ctx.projectId,ctx.principalId];
  if(!db.prepare('SELECT 1 FROM pattern_consent WHERE '+where).get(...key))return;
  db.prepare('DELETE FROM private_patterns WHERE '+where+' AND (observed<=? OR observed>?)').run(...key,now-horizon,now);
  if(remove)db.prepare('DELETE FROM private_patterns WHERE '+where+' AND task_id=? AND pattern=?').run(...key,ctx.taskId,pattern);
  else db.prepare('INSERT OR IGNORE INTO private_patterns VALUES(?,?,?,?,?)').run(...key,pattern,ctx.taskId,now);
}
