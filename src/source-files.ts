// The input is an explicit UTF-8 snapshot. Logical names are never resolved
// against a filesystem. Only a new import can advance the project base.
import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {checkSource} from './source-checks.ts';
import {rebasePreview} from './source-merge.ts';
import {reviewDiff} from './review-diff.ts';
import {type Data,digest,expected,fail,id,missing,stale,textField} from './contracts.ts';

export const fileSchema=`CREATE TABLE source_entries (
 project_id TEXT NOT NULL REFERENCES projects(id),file_id TEXT NOT NULL,principal_id TEXT NOT NULL,
 generation INTEGER NOT NULL,name TEXT NOT NULL,kind TEXT NOT NULL,revision INTEGER NOT NULL,
 content TEXT NOT NULL,base_digest TEXT NOT NULL,PRIMARY KEY(project_id,file_id),
 UNIQUE(project_id,principal_id,generation,name)
) STRICT;
CREATE TABLE source_drafts (
 project_id TEXT NOT NULL,work_item_id TEXT NOT NULL,task_id TEXT NOT NULL,session_id TEXT NOT NULL,
 file_id TEXT NOT NULL,base_digest TEXT NOT NULL,original TEXT NOT NULL,content TEXT,revision INTEGER NOT NULL,
 PRIMARY KEY(project_id,work_item_id,task_id,session_id,file_id),
 FOREIGN KEY(project_id,work_item_id,task_id,session_id) REFERENCES sessions,
 FOREIGN KEY(project_id,file_id) REFERENCES source_entries ON DELETE CASCADE
) STRICT;`;

export {relativeName as sourceName,content as sourceText};
const kinds=new Set(['source','test','contract','ticket','ci','release','metrics','logs','pager','directory','decision']);
const where='project_id=? AND work_item_id=? AND task_id=? AND session_id=?';
function relativeName(v:unknown){
  const name=textField(v,180);
  if(!name.split('/').every(p=>/^[\p{L}\p{N}_@][\p{L}\p{N}_@. -]{0,79}$/u.test(p)&&!/[. ]$/.test(p))||
      name.normalize('NFC')!==name||/(^|\/)(node_modules|credentials?|secrets?|id_rsa|id_ed25519)([./]|$)|\.(pem|p12|key|keystore|env)$/i.test(name))
    fail(400,'Choose a relative source name without hidden or sensitive entries.');
  return name;
}
function content(v:unknown){
  const text=textField(v,64000,true);
  if(Buffer.byteLength(JSON.stringify(text))>96000||/[\x01-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(text))fail(400,'Unsupported source text or size.');
  if(/-----BEGIN [^\n]*PRIVATE KEY-----|(?:^|\s)(?:password|secret|access[_-]?token|api[_-]?key)\s*[:=]\s*["']?[^\s"']{8}/im.test(text))
    fail(400,'Remove sensitive material before adding a snapshot.');
  return text;
}

// Preserve terminators in the comparison. One hunk spans the changed region
// with at most three lines of context on each side. No shell, Git or plugins.
export function unified(name:string,left:string,right:string){
  if(left===right)return '';
  const lines=(s:string):string[]=>s.match(/[^\r\n]*(?:\r\n|[\r\n])|[^\r\n]+$/g)??[];
  const before=lines(left),after=lines(right),min=Math.min(before.length,after.length);
  let start=0,tail=0;
  while(start<min&&before[start]===after[start])start++;
  while(tail<min-start&&before[before.length-tail-1]===after[after.length-tail-1])tail++;
  const head=Math.max(0,start-3),skip=Math.max(0,tail-3);
  const range=(n:number)=>[n?head+1:0,n-head-skip].join(',');
  const show=(rows:string[],prefix:string)=>rows.map(x=>prefix+x+(x.endsWith('\n')?'':x.endsWith('\r')?'\n':'\n\\ No newline at end of file\n')).join('');
  return '--- a/'+name+'\n+++ b/'+name+'\n@@ -'+range(before.length)+' +'+range(after.length)+' @@\n'
    +show(before.slice(head,start),' ')+show(before.slice(start,before.length-tail),'-')
    +show(after.slice(start,after.length-tail),'+')+show(after.slice(after.length-tail,after.length-skip),' ');
}

export function sourceWorkspace(db:DatabaseSync,p:string,ctx:Data){
  const {workItemId,taskId,sessionId,principalId}=ctx;
  const scope=[p,workItemId,taskId,sessionId];
  const generation=db.prepare('SELECT generation FROM root_identity WHERE project_id=?').get(p)?.generation??0;
  const args=[workItemId,taskId,sessionId,p,principalId,generation,p,workItemId,taskId];
  const metadataFields=`f.file_id AS fileId,name,kind,CAST(f.revision AS TEXT) AS revision,
    f.base_digest AS baseDigest,CAST(COALESCE(d.revision,0) AS TEXT) AS draftRevision,
    d.content IS NOT NULL AS hasDraft,CASE WHEN d.content IS NULL THEN 0 ELSE d.base_digest<>f.base_digest END AS conflict`;
  const fields=metadataFields+',CASE WHEN d.content IS NULL THEN 0 ELSE d.content<>f.content END AS changed';
  const visible=`FROM source_entries f LEFT JOIN source_drafts d ON f.project_id=d.project_id AND d.file_id=f.file_id
    AND d.work_item_id=? AND d.task_id=? AND d.session_id=?
    WHERE f.project_id=? AND f.principal_id=? AND f.generation=?
    AND f.generation=COALESCE((SELECT generation FROM root_identity WHERE project_id=?),0) AND NOT EXISTS(
      SELECT 1 FROM incoming_inputs i WHERE i.project_id=f.project_id AND i.file_id=f.file_id
        AND (i.work_item_id<>? OR i.task_id<>?))`;
  const entry=(r:Data):Data=>({...r,hasDraft:!!r.hasDraft,changed:!!r.changed,conflict:!!r.conflict});
  const list=()=>db.prepare('SELECT '+fields+' '+visible+' ORDER BY name').all(...args).map(entry);
  // Private review checks need only the exact selected revisions. Reuse
  // the same grant, task, session and generation boundaries as open().
  function metadata(fileIds:ReadonlySet<string>):Data[]{
    if(!fileIds.size||fileIds.size>128)return [];
    const ids=[...fileIds];
    return db.prepare('SELECT '+metadataFields+' '+visible+' AND f.file_id IN ('+ids.map(()=>'?').join(',')+')')
      .all(...args,...ids).map(r=>({...r,hasDraft:!!r.hasDraft,conflict:!!r.conflict}));
  }
  const manifest=(files=list())=>digest([scope,generation,files]);
  // Draft revisions are local to a session. Two sessions can share both
  // file ID and revision counters while proposing different changes.
  function deliveryDraftPin(file:Data){
    if(!['source','test','contract','ci'].includes(file.kind)||!file.hasDraft||!file.changed||file.conflict)return;
    return digest(['delivery.draft-selection.v1',scope,principalId,ctx.deviceId,ctx.generation,
      String(generation),String(ctx.taskRevision),file.fileId,file.name,file.kind,file.revision,file.baseDigest,file.draftRevision]);
  }
  // Reuse only the statement. Each open reads the metadata, snapshot and
  // scoped draft together, including after a write or asynchronous pause.
  let byId:ReturnType<DatabaseSync['prepare']>|undefined;
  function open(fileId:string):Data{
    byId??=db.prepare('SELECT '+fields+',f.content AS base,d.content AS draft,d.original AS original '+visible+' AND f.file_id=?');
    const file=byId.get(...args,id(fileId));
    if(!file)missing();
    const {base,draft,original,...metadata}=file;
    return {...entry(metadata),base:String(base),text:String(draft??base),originalBase:String(draft!=null?original:base)};
  }
  function createFile(files:Data[],a:Data):Data{
    if(files.length>=128)fail(413,'Snapshot limit reached.','SNAPSHOT_LIMIT');
    const name=relativeName(a.name),text=content(a.text),fileId=randomUUID();
    const k=name.toLowerCase();
    if(!Object.hasOwn(ctx,'inbound')&&(k==='inbox'||k.startsWith('inbox/')))fail(400,'Choose a name outside the incoming folder.');
    if(files.some(f=>{const n=f.name.toLowerCase();return n===k||n.startsWith(k+'/')||k.startsWith(n+'/')}))
      fail(409,'Name already exists. Review the current snapshot.');
    const created=db.prepare(`INSERT INTO source_entries SELECT ?,?,?,?,?,?,1,?,?
      WHERE ?=COALESCE((SELECT generation FROM root_identity WHERE project_id=?),0)`)
      .run(p,fileId,principalId,generation,name,a.kind,text,digest([fileId,1,text]),generation,p);
    if(!created.changes)stale();
    return {fileId,revision:'1'};
  }
  // Only the reconciliation path can create this file kind. A saved
  // checkpoint must never show up as a CI check or test report.
  const saveRehearsal=(name:string,text:string)=>createFile(list(),{kind:'rehearsal',name,text});
  // Compact displays must never change a receipt or the portable patch encoding.
  function handle(op:string,a:Data,display=false):Data{
    if(op==='file.list'){
      const files=list();
      // Keep existing file metadata and manifest identities unchanged.
      const pins=files.flatMap(file=>{
        const pin=deliveryDraftPin(file);
        return pin?[{fileId:file.fileId,pin}]:[];
      });
      return {files,manifestDigest:manifest(files),deliveryDraftPins:{version:1,taskRevision:String(ctx.taskRevision),files:pins}};
    }
    if(op==='file.import'){
      if(!kinds.has(a.kind))fail(400,'Unknown source kind.');
      return createFile(list(),a);
    }
    const fileId=id(a.fileId);
    const row=open(fileId);
    if(op==='file.open')return row;
    if(op==='file.diff'){
      const result={diff:unified(row.name,row.originalBase,row.text),...(display&&{reviewDiff:reviewDiff(row.name,row.originalBase,row.text)}),
        manifestDigest:manifest(),conflict:row.conflict,
        checks:checkSource(row.name,row.originalBase,row.text)};
      if(!row.conflict)return result;
      let proposal=rebasePreview(row.originalBase,row.base,row.text);
      if(proposal.text!==undefined){
        try{content(proposal.text)}
        catch{proposal={version:1,status:'unavailable',reason:'The combined draft did not pass snapshot validation.'}}
      }
      return {...result,rebasePreview:{...proposal,fileId,baseDigest:row.baseDigest,revision:row.revision,draftRevision:row.draftRevision,
        ...(proposal.text!==undefined?{diff:unified(row.name,row.base,proposal.text)}:{})}};
    }
    if(a.baseDigest!==row.baseDigest)stale();
    if(op==='file.previewEdit'){
      expected(a.expectedRevision,row.draftRevision);
      if(row.conflict)stale();
      const candidate=content(a.text);
      return {diff:unified(row.name,row.text,candidate),...(display&&{reviewDiff:reviewDiff(row.name,row.text,candidate)}),
        fileId,baseDigest:row.baseDigest,draftRevision:row.draftRevision,
        checks:checkSource(row.name,row.text,candidate)};
    }
    if(op==='file.replace'||op==='file.remove'){
      if(db.prepare(`SELECT 1 FROM provider_incident_observations WHERE project_id=? AND file_id=?
          UNION ALL SELECT 1 FROM paired_assignment_revisions WHERE project_id=? AND (ticket_file_id=? OR page_file_id=?)`)
        .get(p,fileId,p,fileId,fileId))
        fail(409,'The original provider observation is immutable. Save a private draft to annotate it.');
      expected(a.expectedRevision,row.revision);
      if(op==='file.remove'){
        if(db.prepare('SELECT 1 FROM source_drafts WHERE project_id=? AND file_id=? AND content IS NOT NULL').get(p,fileId))fail(409,'Resolve drafts before removing the snapshot.');
        db.prepare('DELETE FROM source_entries WHERE project_id=? AND file_id=?').run(p,fileId);
        return {fileId,deleted:true};
      }
      const text=content(a.text),revision=Number(row.revision)+1;
      db.prepare('UPDATE source_entries SET content=?,revision=?,base_digest=? WHERE project_id=? AND file_id=?')
        .run(text,revision,digest([fileId,revision,text]),p,fileId);
      return {fileId,revision:String(revision)};
    }
    expected(a.expectedRevision,row.draftRevision);
    if(op==='file.discardDraft'){
      if(!row.hasDraft)missing();
      db.prepare("UPDATE source_drafts SET original='',content=NULL,revision=revision+1 WHERE "+where+' AND file_id=?').run(...scope,fileId);
      return {fileId,discarded:true,revision:String(Number(row.draftRevision)+1)};
    }
    if(op!=='file.saveDraft')missing();
    expected(a.expectedTaskRevision,ctx.taskRevision);
    if(row.conflict?a.rebase!==true:a.rebase!==undefined&&a.rebase!==false)stale();
    const revision=Number(row.draftRevision)+1;
    db.prepare(`INSERT INTO source_drafts VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT DO UPDATE SET content=excluded.content,base_digest=excluded.base_digest,
      original=excluded.original,revision=excluded.revision`)
      .run(...scope,fileId,row.baseDigest,row.base,content(a.text),revision);
    return {fileId,revision:String(revision)};
  }
  return {list,metadata,manifest,open,handle,saveRehearsal,deliveryDraftPin};
}
