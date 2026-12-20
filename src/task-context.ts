import type {DatabaseSync} from 'node:sqlite';
import {digest,stale,type Data} from './contracts.ts';

// Local-only checkpoint references. Never add these tables to a sync projection.
export const contextSchema=`
CREATE TABLE task_signals(
  project_id TEXT NOT NULL,work_item_id TEXT NOT NULL,task_id TEXT NOT NULL,
  kind TEXT NOT NULL,grant_revision INTEGER NOT NULL,details TEXT NOT NULL CHECK(json_valid(details)),
  PRIMARY KEY(project_id,work_item_id,task_id,kind),
  FOREIGN KEY(project_id,work_item_id,task_id) REFERENCES tasks ON DELETE CASCADE
) STRICT;
CREATE TABLE checkpoint_context(
  project_id TEXT NOT NULL,work_item_id TEXT NOT NULL,task_id TEXT NOT NULL,
  revision INTEGER NOT NULL, checkout TEXT CHECK(json_valid(checkout)), signals TEXT CHECK(json_valid(signals)),
  PRIMARY KEY(project_id,work_item_id,task_id,revision),
  FOREIGN KEY(project_id,work_item_id,task_id,revision) REFERENCES checkpoints ON DELETE CASCADE
) STRICT;
CREATE TABLE task_seen(
  project_id TEXT NOT NULL,work_item_id TEXT NOT NULL,task_id TEXT NOT NULL,
  principal TEXT NOT NULL,token TEXT NOT NULL, PRIMARY KEY(project_id,work_item_id,task_id,principal),
  FOREIGN KEY(project_id,work_item_id,task_id) REFERENCES tasks ON DELETE CASCADE
) STRICT;`;

const clause='project_id=? AND work_item_id=? AND task_id=?';
type Head={branch:string|null;revision:string;generation:string;observedAt:string};
export type ObservedHead=(p:string)=>Head|undefined;
type Keys=[string,string,string];
type Signal={kind:string;grantRevision:string;label:string;refs:string[];reason:string};
function signals(db:DatabaseSync,ids:Keys):Signal[]{
  return db.prepare(`SELECT details FROM task_signals JOIN lab_projects USING(project_id)
    WHERE `+clause+' AND enabled=1 AND task_signals.grant_revision=lab_projects.grant_revision ORDER BY kind')
    .all(...ids).map(row=>JSON.parse(String(row.details)));
}

// A consulted fixture is a reference, never an assertion that the tests ran on
// the user's checkout. No provider text or identity payload is saved here.
export function consulted(db:DatabaseSync,p:string,a:Data,grantRevision:number,report:Data){
  if(report.synthetic!==true||report.dataset!=='work'||!['ci','handover'].includes(report.case))return;
  const ids:Keys=[p,a.workItemId,a.taskId];
  const kind=report.case;
  db.prepare('DELETE FROM task_signals WHERE '+clause+' AND kind=?').run(...ids,kind);
  if(!report.observations?.length||report.answer==='insufficient_evidence')return;
  const refs=report.observations.map((o:Data)=>o.evidenceId).sort();
  let reason:string,label:string;
  if(kind==='ci'){
    reason=report.unstable?.length?'Unstable checks':report.missing?.length?'Missing checks':report.blocked?'Failed checks':'Checks passed';
    label='Consulted North fixture • PR-71 @ '+report.revision+' • '+reason;
    if(report.missing?.length)label+=' · missing '+report.missing.join(', ');
    if(report.unstable?.length)label+=' · mixed outcomes for '+report.unstable.join(', ');
  }else{
    if(report.sent!==false)return;
    reason='Handover preview';label='North fixture • handover preview · unsent';
  }
  // The inbox reauthorizes each reference before it offers a reason. Retain
  // a versioned proof for this read, without copying any provider content.
  const save=db.prepare('INSERT OR IGNORE INTO lab_evidence VALUES(?,?,?,?,?,?,?,?)');
  for(const row of report.observations)save.run(p,row.evidenceId,row.route,'north:'+row.source+':'+row.id,
    String(row.revision),grantRevision,'{"referenceOnly":true}',Date.now());
  const signal:Signal={kind,grantRevision:String(grantRevision),refs,label,reason};
  db.prepare('INSERT INTO task_signals VALUES(?,?,?,?,?,?)').run(...ids,kind,grantRevision,JSON.stringify(signal));
}

export function snapshotContext(db:DatabaseSync,ids:Keys,revision:number,head?:Head){
  const active=signals(db,ids);
  if(head||active.length)db.prepare('INSERT INTO checkpoint_context VALUES(?,?,?,?,?,?)')
    .run(...ids,revision,head?JSON.stringify(head):null,active.length?JSON.stringify(active):null);
}

export function attention(db:DatabaseSync,ids:Keys,revision:number,principal:string){
  const active=signals(db,ids);
  const token=digest([1,ids,principal,revision,active]);
  const last=db.prepare('SELECT token FROM task_seen WHERE '+clause+' AND principal=?').get(...ids,principal);
  const unreviewed=(revision>0||active.length>0)&&last?.token!==token;
  return {active,reviewToken:token,unreviewed};
}
export function markReviewed(db:DatabaseSync,ids:Keys,revision:number,principal:string,token:unknown){
  const current=attention(db,ids,revision,principal);
  if(!current.unreviewed||current.reviewToken!==token)stale();
  db.prepare('INSERT OR REPLACE INTO task_seen VALUES(?,?,?,?,?)').run(...ids,principal,current.reviewToken);
  return {taskId:ids[2],revision:String(revision)};
}

export function taskContext(db:DatabaseSync,ids:Keys,revision:number,principal:string,head?:Head){
  const {active,reviewToken,unreviewed}=attention(db,ids,revision,principal);
  const saved=db.prepare('SELECT checkout,signals FROM checkpoint_context WHERE '+clause+' AND revision=?').get(...ids,revision);
  const lines:string[]=[];
  const describe=(h:Head)=>(h.branch??'Detached HEAD')+' @ '+h.revision.slice(0,12);
  if(head){
    const prior:Head|undefined=saved?.checkout?JSON.parse(String(saved.checkout)):undefined;
    if(prior&&prior.generation!==head.generation)lines.push('Checkout relinked since this checkpoint.');
    else if(prior&&(prior.branch!==head.branch||prior.revision!==head.revision))lines.push('Saved on '+describe(prior));
    lines.push('Last observed '+describe(head)+' · '+head.observedAt);
  }else if(saved?.checkout)lines.push('Saved checkout observation unavailable. Read HEAD again with a current grant.');
  if(active.length){
    const before=saved?.signals?JSON.parse(String(saved.signals)):[];
    if(revision&&digest(before)!==digest(active))lines.push('Fixture references changed since this checkpoint.');
    lines.push(...active.map(s=>s.label));
  }
  return {reviewToken,unreviewed,contextSummary:lines.join('\n'),consulted:active};
}
