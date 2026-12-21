import {pinCheckout,identity} from './checkout.ts';
import { DatabaseSync } from 'node:sqlite';
import { createHash,randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { join, basename, isAbsolute, relative, sep } from 'node:path';
import type { Project, Resume, Registry } from './config.ts';
import type {FixtureEvent, Incoming} from './sync.ts';
import type {Observation} from './evidence.ts';
export class Fault extends Error {
  status:number;
  code?:string;
  constructor(status:number, message:string, code?:string) { super(message); this.status=status; this.code=code; }
}
function rootOf(path:unknown):string {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Fault(400,'An absolute folder path is required.');
  try { const root=realpathSync(path); if(statSync(root).isDirectory()) return root; } catch {}
  throw new Fault(400,'Folder not found or unavailable.');
}
function available(path:string) { try {return rootOf(path)===path;} catch {return false;} }
function field(x:unknown,max=2000):string {
  if(typeof x!=='string'||x.length>max||x.includes('\0')) throw new Fault(400,'Invalid text field.');
  return x.trim();
}
// Versions of the stored contracts this build understands. A registry written by a newer
// build is refused rather than read with older rules.
const CONTRACTS={claim:1,approval:1} as const;
export function checkRegistryCompatibility(db:DatabaseSync,mode?:{binding?:string}){
  const exists=(table:string)=>db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);
  if(exists('contracts')){
    for(const row of db.prepare('SELECT name,version FROM contracts').all()){
      const name=String(row.name);
      if(!Object.hasOwn(CONTRACTS,name)||row.version!==CONTRACTS[name as keyof typeof CONTRACTS])
        throw Object.assign(Error('This registry uses newer stored contracts. Upgrade Rig.'),{code:'SCHEMA'});
    }
  }
  if(!mode||!exists('sync_meta'))return;
  if(mode.binding&&db.prepare("SELECT 1 FROM sync_meta WHERE key='team.journal.v1'").get())
    throw Object.assign(Error('Use a separate profile for legacy sync.'),{code:'PROFILE_MODE'});
  const saved=db.prepare("SELECT value FROM sync_meta WHERE key='binding'").get()?.value;
  if(saved&&mode.binding!==saved)
    throw Object.assign(Error('Use a separate HARNESS_HOME for a different sync account or endpoint.'),{code:'PROFILE_MODE'});
}
export const CLAIM_FIELDS={mcp_contract:['service','revision','method','path','maxBytes','acceptedTypes'],git_revision:['revision']} as const;
export type ClaimStatus='provisional'|'verified'|'rejected'|'superseded'|'unbacked';
export type Claim={id:string;field:string;value:unknown;version:string;basis:string[];status:ClaimStatus;firstSeen:string;lastSeen:string;
  decision?:{decision:'approved'|'rejected';note:string;decidedAt:string;stale:boolean}};
const digest=(...parts:unknown[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export function newRegistry(dbPath:string,binding?:string) {
  const db=new DatabaseSync(dbPath);
  try{checkRegistryCompatibility(db,{binding})}catch(error){db.close();throw error}
  db.function('rig_writer',()=>2);
  const latest=new WeakMap<ReturnType<typeof pinCheckout>,string>();
  const pins=new Map<string,ReturnType<typeof pinCheckout>>();
  const observed=new Map<string,{branch:string|null;revision:string;generation:string;observedAt:string}>();
  function lastHead(id:string){
    const head=observed.get(id);
    return head&&pins.get(id+'/read_git_revision')?.valid()&&get(id).available?head:undefined;
  }
  function release(id:string){observed.delete(id);for(const [key,pin] of pins)if(key.startsWith(id+'/')){pin.close();pins.delete(key)}}
  // SQLite connection settings precede the transaction. An interrupted
  // first launch must leave either an empty store or the whole base layout.
  try{
    db.exec('PRAGMA journal_mode=WAL;PRAGMA foreign_keys=ON;PRAGMA synchronous=FULL;PRAGMA busy_timeout=250');
    tx(()=>{
      db.exec(`
    CREATE TABLE IF NOT EXISTS git_identity(project_id TEXT PRIMARY KEY,identity TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS root_identity(project_id TEXT PRIMARY KEY,identity TEXT NOT NULL,generation INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS explicit_shares(project_id TEXT PRIMARY KEY,label TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS projects(
      id TEXT PRIMARY KEY,name TEXT NOT NULL,root TEXT UNIQUE NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,objective TEXT NOT NULL DEFAULT '',
      verified TEXT NOT NULL DEFAULT '',blocker TEXT NOT NULL DEFAULT '',
      next TEXT NOT NULL DEFAULT '',archived INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sync_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS authorized_events(id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS sync_outbox(
       ordinal INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, project_id TEXT NOT NULL,
       kind TEXT NOT NULL, name TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sync_projects(
       id TEXT PRIMARY KEY,name TEXT NOT NULL,archived INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sync_links(id TEXT PRIMARY KEY REFERENCES projects(id));
    CREATE TABLE IF NOT EXISTS evidence_policy(
       project_id TEXT NOT NULL REFERENCES projects(id),action TEXT NOT NULL,
       PRIMARY KEY(project_id,action)
    );
    CREATE TABLE IF NOT EXISTS project_knowledge(
       id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),kind TEXT NOT NULL,
       source TEXT NOT NULL,value TEXT NOT NULL,verification TEXT NOT NULL, observed_at TEXT NOT NULL,
       UNIQUE(project_id,kind,source,value)
    );
    CREATE TABLE IF NOT EXISTS contracts(name TEXT PRIMARY KEY,version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS claims(
       id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),field TEXT NOT NULL,
       value TEXT NOT NULL,basis TEXT NOT NULL,version TEXT NOT NULL,first_seen TEXT NOT NULL,last_seen TEXT NOT NULL,
       UNIQUE(project_id,field,value),UNIQUE(project_id,version)
    );
    CREATE TABLE IF NOT EXISTS claim_heads(project_id TEXT,kind TEXT,field TEXT,claim_id TEXT,epoch INTEGER,PRIMARY KEY(project_id,kind,field));
    CREATE TABLE IF NOT EXISTS claim_basis(claim_id TEXT PRIMARY KEY,kind TEXT,epoch INTEGER,binding TEXT);
    CREATE TABLE IF NOT EXISTS approvals(
       seq INTEGER PRIMARY KEY,contract INTEGER NOT NULL,project_id TEXT NOT NULL REFERENCES projects(id),
       claim_id TEXT NOT NULL,version TEXT NOT NULL,
       decision TEXT NOT NULL CHECK(decision IN ('approved','rejected')),
       note TEXT NOT NULL DEFAULT '',decided_at TEXT NOT NULL
    );`);
      for(const [name,version] of Object.entries(CONTRACTS))db.prepare('INSERT OR IGNORE INTO contracts VALUES(?,?)').run(name,version);
      if(binding&&!db.prepare("SELECT value FROM sync_meta WHERE key='binding'").get()?.value)
        db.prepare("INSERT INTO sync_meta VALUES('binding',?)").run(binding);
      checkRegistryCompatibility(db,{binding});
    });
  }catch(error){db.close();throw error}
  function tx<T>(work:()=>T):T {
    db.exec('SAVEPOINT registry_write');
    try{const value=work();db.exec('RELEASE registry_write');return value;}
    catch(e){db.exec('ROLLBACK TO registry_write; RELEASE registry_write');throw e;}
  }
  function stage(id:string,kind:FixtureEvent['kind'],name:string){
    if(!binding)return;
    const eventId=randomUUID();
    db.prepare('INSERT INTO sync_outbox(id,project_id,kind,name) VALUES(?,?,?,?)').run(eventId,id,kind,name);
    db.prepare('INSERT INTO authorized_events VALUES(?)').run(eventId);
  }
  function bindRoot(id:string,path:string){
    release(id);
    db.prepare('DELETE FROM git_identity WHERE project_id=?').run(id);
    let git;
    try{git=identity(join(path,'.git'))}catch{}
    if(git)db.prepare('INSERT INTO git_identity VALUES(?,?)').run(id,git);
    db.prepare('INSERT INTO root_identity VALUES(?,?,1) ON CONFLICT(project_id) DO UPDATE SET identity=excluded.identity,generation=generation+1').run(id,identity(path));
  }
  function sameRoot(id:string,path:string){
    const prior=db.prepare('SELECT identity FROM root_identity WHERE project_id=?').get(id);
    const git=db.prepare('SELECT identity FROM git_identity WHERE project_id=?').get(id);
    try{return !!prior&&prior.identity===identity(path)&&(!git||git.identity===identity(join(path,'.git')))}catch{return false}
  }
  // A daemon restart cannot carry a live directory handle across processes.
  db.exec('DELETE FROM evidence_policy');
  function share(id:string,revision:unknown,label:unknown){
    if(!binding)throw new Fault(409,'Fixture sync is not configured.');
    current(id,revision);
    if(typeof label!=='string'||!label||label!==label.trim()||label!==label.normalize('NFC')||
      [...label].length>120||/[\p{Cc}\p{Cs}\p{Bidi_Control}\\/]/u.test(label))
      throw new Fault(400,'Explicit public project label required.');
    const name=label;
    if(db.prepare('SELECT 1 FROM explicit_shares WHERE project_id=?').get(id)||db.prepare('SELECT 1 FROM sync_links WHERE id=?').get(id))throw new Fault(409,'Project already shared.');
    tx(()=>{
      db.prepare('INSERT INTO explicit_shares VALUES(?,?)').run(id,name);
      stage(id,'project.registered',name);
      db.prepare('UPDATE projects SET revision=revision+1 WHERE id=?').run(id);
    });
    return get(id);
  }
  function pending(count:number){return db.prepare('SELECT id,project_id AS projectId,kind,name FROM sync_outbox WHERE id IN (SELECT id FROM authorized_events) AND project_id IN (SELECT project_id FROM explicit_shares) ORDER BY ordinal LIMIT ?').all(count) as unknown as FixtureEvent[];}
  function dropAccess(id:string){
    release(id);
    db.prepare('DELETE FROM evidence_policy WHERE project_id=?').run(id);
  }
  function applyArchive(id:string){
    if(!db.prepare('SELECT 1 FROM sync_projects WHERE id=? AND archived=1').get(id))return;
    // A matching UUID alone is never proof that this local project was shared.
    const linked=db.prepare('SELECT 1 FROM sync_links WHERE id=?').get(id);
    const registered=db.prepare("SELECT 1 FROM explicit_shares WHERE project_id=? AND NOT EXISTS (SELECT 1 FROM sync_outbox WHERE project_id=? AND kind='project.registered')").get(id,id);
    if(!linked&&!registered)return;
    if(db.prepare('UPDATE projects SET archived=1,revision=revision+1 WHERE id=? AND archived=0').run(id).changes)dropAccess(id);
  }
  function acknowledge(ids:string[]){tx(()=>{
    const remove=db.prepare('DELETE FROM sync_outbox WHERE id=? RETURNING project_id,kind');
    for(const id of ids){
      const event=remove.get(id);
      db.prepare('DELETE FROM authorized_events WHERE id=?').run(id);
      if(event?.kind==='project.registered')applyArchive(String(event.project_id));
    }
  });}
  function position(){return String(db.prepare("SELECT value FROM sync_meta WHERE key='cursor'").get()?.value??'0');}
  function ingest(events:Incoming[],cursor:string){tx(()=>{
    const put=db.prepare('INSERT INTO sync_projects VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,archived=excluded.archived');
    for(const e of events){
      put.run(e.projectId,e.name,e.kind==='project.archived'?1:0);
      if(e.kind==='project.archived')applyArchive(e.projectId);
    }
    db.prepare("INSERT INTO sync_meta VALUES('cursor',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(cursor);
  });}
  function synced(){return db.prepare('SELECT id,name FROM sync_projects WHERE archived=0 ORDER BY name COLLATE NOCASE,id').all();}
  function link(id:string,path:unknown){
    if(!binding)throw new Fault(409,'Fixture sync is not configured.');
    const shared=db.prepare('SELECT name FROM sync_projects WHERE id=? AND archived=0').get(id);
    if(!shared)throw new Fault(404,'No active synced project with that ID.');
    const root=rootOf(path);
    const prior=db.prepare('SELECT id,root,archived FROM projects WHERE id=? OR root=?').all(id,root);
    if(prior.length===1&&prior[0].id===id&&prior[0].root===root&&!prior[0].archived)return get(id);
    if(prior.length)throw new Fault(409,'Project or folder already linked. Use relink for an existing project.');
    tx(()=>{db.prepare('INSERT INTO projects(id,name,root) VALUES(?,?,?)').run(id,String(shared.name),root);
      bindRoot(id,root);db.prepare('INSERT INTO sync_links VALUES(?)').run(id);});
    return get(id);
  }

  // Team links keep the permanent shared ID and private history on this
  // device. A detached entry reserves no folder and cannot grant a read.
  function linkTeam(id:string,path:unknown,name?:unknown){
    if(binding)throw new Fault(409,'Use a separate team profile.');
    const root=rootOf(path);
    if(db.prepare('SELECT 1 FROM projects WHERE root=?').get(root))throw new Fault(409,'Folder already linked.');
    const existing=db.prepare('SELECT root FROM projects WHERE id=?').get(id);
    if(existing){
      if(existing.root!=='detached:'+id||name!==undefined)throw new Fault(409,'Detach this project before choosing a new folder.');
      db.prepare('UPDATE projects SET root=?,revision=revision+1 WHERE id=?').run(root,id);
    }else{
      const title=field(name,120);
      if(!title||/[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(title))throw new Fault(400,'Choose a private project name.');
      db.prepare('INSERT INTO projects(id,name,root) VALUES(?,?,?)').run(id,title,root);
      db.prepare('INSERT INTO sync_links VALUES(?)').run(id);
    }
    dropAccess(id);
    bindRoot(id,root);
  }
  function unlinkTeam(id:string){
    if(binding||get(id).root==='detached:'+id)throw new Fault(409,'No team checkout to detach.');
    dropAccess(id);
    db.prepare('UPDATE projects SET root=?,revision=revision+1 WHERE id=?').run('detached:'+id,id);
    db.prepare("UPDATE root_identity SET identity='',generation=generation+1 WHERE project_id=?").run(id);
    db.prepare('DELETE FROM git_identity WHERE project_id=?').run(id);
  }

  const present=(row:unknown):Project=>{const x=row as Omit<Project,'available'>;return {...x,available:available(x.root)&&sameRoot(x.id,x.root)};};
  const columns='id,name,root,revision,objective,verified,blocker,next';
  function get(id:string):Project {
    const x=db.prepare('SELECT '+columns+' FROM projects WHERE id=? AND archived=0').get(id);
    if(!x)throw new Fault(404,'Project not found.');
    return present(x);
  }
  function list(hint:unknown):Registry {
    const projects=db.prepare('SELECT '+columns+' FROM projects WHERE archived=0 ORDER BY name COLLATE NOCASE,id').all().map(present);
    let cwd:string; try {cwd=rootOf(hint);} catch {return {projects,suggestedId:null,syncEnabled:!!binding};}
    const match=projects.filter(p=>{
      if(!p.available)return false;
      const rel=relative(p.root,cwd);
      return rel==='' || (!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep));
    }).sort((a,b)=>b.root.length-a.root.length)[0];
    return {projects,suggestedId:match?.id??null,syncEnabled:!!binding};
  }
  function add(path:unknown,name:unknown) {
    const root=rootOf(path), id=randomUUID(), title=name===undefined?basename(root)||root:field(name,120);
    if(!title)throw new Fault(400,'Project name is required.');
    const prior=db.prepare('SELECT id,archived FROM projects WHERE root=?').get(root);
    if(prior?.archived)throw new Fault(409,'This folder belongs to an archived project.');
    if(prior)return get(String(prior.id));
    if(/[\x00-\x1f\x7f]/.test(title))throw new Fault(400,'Project name contains unsupported characters.');
    tx(()=>{db.prepare('INSERT INTO projects(id,name,root) VALUES(?,?,?)').run(id,title,root);bindRoot(id,root);});
    return get(id);
  }
  function current(id:string, expected:unknown) {
    const p=get(id);
    if(!Number.isSafeInteger(expected)||p.revision!==expected) throw new Fault(409,'Project changed. Refresh before saving.');
    return p;
  }
  function resume(id:string,expected:unknown,input:Partial<Resume>) {
    const p=current(id,expected);
    const update={objective:field(input.objective??p.objective),verified:field(input.verified??p.verified),
      blocker:field(input.blocker??p.blocker),next:field(input.next??p.next)};
    db.prepare('UPDATE projects SET objective=?,verified=?,blocker=?,next=?,revision=revision+1 WHERE id=?')
      .run(update.objective,update.verified,update.blocker,update.next,id);
    return get(id);
  }
  function relink(id:string,expected:unknown,path:unknown) {
    current(id,expected);
    const root=rootOf(path), existing=db.prepare('SELECT id FROM projects WHERE root=?').get(root);
    if(existing&&existing.id!==id)throw new Fault(409,'Folder already linked to another project.');
    tx(()=>{
      db.prepare('UPDATE projects SET root=?,revision=revision+1 WHERE id=?').run(root,id);
      bindRoot(id,root);db.prepare('DELETE FROM evidence_policy WHERE project_id=?').run(id);
    });
    return get(id);
  }
  function archive(id:string,expected:unknown) {
    const p=current(id,expected);
    if(db.prepare('SELECT 1 FROM sync_links WHERE id=?').get(id))throw new Fault(409,'Archive this fixture project from the device that registered it.');
    tx(()=>{db.prepare('UPDATE projects SET archived=1,revision=revision+1 WHERE id=?').run(id);const alias=db.prepare('SELECT label FROM explicit_shares WHERE project_id=?').get(id);if(alias)stage(id,'project.archived',String(alias.label));dropAccess(id);});
    return {archived:true};
  }
  // A private operator can take a process-lifetime pin after explicit
  // confirmation of the current project. This is deliberately a separate
  // handle. It cannot enable evidence reads by RPC or survive a relink.
  function pinOperatorCheckout(id:string,revision:unknown){
    const p=current(id,revision),key=id+'/operator';
    const git=db.prepare('SELECT identity FROM git_identity WHERE project_id=?').get(id);
    if(!p.available||!git||pins.has(key))throw new Fault(409,'An existing Git checkout is required.');
    const pin=pinCheckout(p.root,true);
    if(!pin.valid()||pin.gitId!==git.identity||!sameRoot(id,p.root)){
      pin.close();throw new Fault(409,'The checkout changed.');
    }
    pins.set(key,pin);
    return ()=>{if(pins.get(key)===pin){pins.delete(key);pin.close()}};
  }
  function operatorCheckoutBound(id:string){
    const pin=pins.get(id+'/operator');
    if(!pin)return evidenceTarget(id,'read_git_revision').gitHandle!==undefined;
    const p=get(id);
    if(p.available&&pin.valid()&&sameRoot(id,p.root)&&
      db.prepare('SELECT identity FROM git_identity WHERE project_id=?').get(id)?.identity===pin.gitId)return true;
    release(id);return false;
  }
  function evidencePolicy(id:string,revision:unknown,action:unknown,enabled:unknown){
    current(id,revision);
    if((action!=='read_upload_contract'&&action!=='read_git_revision')||typeof enabled!=='boolean')throw new Fault(400,'Unknown evidence policy.');
    const p=get(id),key=id+'/'+action;
    if(enabled&&!p.available)throw new Fault(409,'Relink the project folder first.');
    let pin:ReturnType<typeof pinCheckout>|undefined;
    try{if(enabled)pin=pinCheckout(p.root,action==='read_git_revision')}catch{throw new Fault(409,'An ordinary stable checkout is required.')}
    if(pin&&(!sameRoot(id,p.root)||!pin.valid())){
      pin.close();throw new Fault(409,'Relink the project folder first.','RELINK_REQUIRED');
    }
    try{tx(()=>{
      if(pin?.gitId)db.prepare('INSERT OR IGNORE INTO git_identity VALUES(?,?)').run(id,pin.gitId);
      if(enabled)db.prepare('INSERT OR IGNORE INTO evidence_policy VALUES(?,?)').run(id,action);
      else db.prepare('DELETE FROM evidence_policy WHERE project_id=? AND action=?').run(id,action);
      db.prepare('UPDATE projects SET revision=revision+1 WHERE id=?').run(id);
    })}catch(e){pin?.close();throw e}
    if(action==='read_git_revision')observed.delete(id);
    pins.get(key)?.close();pins.delete(key);if(pin)pins.set(key,pin);
    return get(id);
  }
  function evidenceTarget(id:string,action:unknown){
    const p=get(id);
    if((action!=='read_upload_contract'&&action!=='read_git_revision')||
        !db.prepare('SELECT 1 FROM evidence_policy WHERE project_id=? AND action=?').get(id,action))
      throw new Fault(403,'Evidence source is not enabled for this project.');
    const pin=pins.get(id+'/'+action);
    if(!p.available||!pin?.valid()){
      release(id);db.prepare('DELETE FROM evidence_policy WHERE project_id=?').run(id);
      throw new Fault(409,'Relink the project folder first.','RELINK_REQUIRED');
    }
    return {p,action:action as 'read_upload_contract'|'read_git_revision',gitHandle:pin.gitHandle};
  }
  function recordEvidence(id:string,revision:number,action:unknown,item:Observation){
    current(id,revision);
    evidenceTarget(id,action);
    if(action==='read_git_revision'?(item.kind!=='git_revision'||item.verification!=='local_revision'||
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(item.value)||item.source!=='git:'+item.value):
      item.kind!=='mcp_contract'||item.verification!=='fixture_read')throw new Fault(400,'Evidence does not match the enabled source.');
    const evidenceId=tx(()=>{
      db.prepare('INSERT OR IGNORE INTO project_knowledge VALUES(?,?,?,?,?,?,?)')
        .run(randomUUID(),id,item.kind,item.source,item.value,item.verification,new Date().toISOString());
      const row=db.prepare('SELECT * FROM project_knowledge WHERE project_id=? AND kind=? AND source=? AND value=?').get(id,item.kind,item.source,item.value) as EvidenceRow;
      extract(id,row);
      return row.id;
    });
    latest.set(pins.get(id+'/'+action)!,evidenceId);
    if(item.kind==='git_revision')observed.set(id,{branch:item.branch??null,revision:item.value,
      generation:String(bindingGeneration(id)),observedAt:new Date().toISOString()});
    return knowledge(id);
  }
  const bindingGeneration=(id:string)=>db.prepare('SELECT generation FROM root_identity WHERE project_id=?').get(id)?.generation;
  function extract(id:string,row:EvidenceRow){
    if(row.kind!=='mcp_contract'&&row.kind!=='git_revision')throw new Fault(400,'Unsupported evidence.');
    const parsed=row.kind==='mcp_contract'?JSON.parse(row.value):{revision:row.value};
    const now=new Date().toISOString();
    for(const name of CLAIM_FIELDS[row.kind]){
      const value=parsed[name];
      if(value===undefined)continue;
      const field=row.kind==='git_revision'?'git.revision':name,raw=JSON.stringify(value);
      const prior=db.prepare('SELECT id,basis FROM claims WHERE project_id=? AND field=? AND value=?').get(id,field,raw);
      const head=db.prepare('SELECT * FROM claim_heads WHERE project_id=? AND kind=? AND field=?').get(id,row.kind,field);
      const same=!!prior&&prior.id===head?.claim_id;
      const basis:string[]=same?JSON.parse(String(prior!.basis)):[];
      if(!basis.includes(row.id))basis.push(row.id);
      const key=String(prior?.id??randomUUID()),epoch=Number(head?.epoch??0)+(same?0:1);
      const version=digest(CONTRACTS.claim,id,row.kind,field,value,epoch,bindingGeneration(id));
      if(!prior)db.prepare('INSERT INTO claims VALUES(?,?,?,?,?,?,?,?)').run(key,id,field,raw,JSON.stringify(basis),version,now,now);
      else db.prepare('UPDATE claims SET basis=?,version=?,last_seen=? WHERE id=?').run(JSON.stringify(basis),version,now,key);
      db.prepare('INSERT OR REPLACE INTO claim_heads VALUES(?,?,?,?,?)').run(id,row.kind,field,key,epoch);
      db.prepare('INSERT OR REPLACE INTO claim_basis VALUES(?,?,?,?)').run(key,row.kind,epoch,digest(basis));
    }
  }
  type EvidenceRow={id:string;kind:string;source:string;value:string;verification:string;observed_at:string};
  type ClaimRow={id:string;project_id:string;field:string;value:string;basis:string;version:string;first_seen:string;last_seen:string};
  function claimView(row:ClaimRow):Claim{
    const basis=JSON.parse(row.basis) as string[];
    const ref=db.prepare('SELECT * FROM claim_basis WHERE claim_id=?').get(row.id);
    const evidence=basis.map(entry=>db.prepare('SELECT kind,value FROM project_knowledge WHERE id=? AND project_id=?').get(entry,row.project_id));
    const current=digest(CONTRACTS.claim,row.project_id,ref?.kind,row.field,JSON.parse(row.value),ref?.epoch,bindingGeneration(row.project_id));
    const sound=current===row.version&&digest(basis)===ref?.binding&&evidence.length>0&&evidence.every(e=>{
      if(!e||e.kind!==ref?.kind)return false;
      try{return JSON.stringify(e.kind==='git_revision'?e.value:JSON.parse(String(e.value))[row.field])===row.value}catch{return false}
    });
    const newest=db.prepare('SELECT claim_id,epoch FROM claim_heads WHERE project_id=? AND field=?').get(row.project_id,row.field);
    const decision=db.prepare('SELECT decision,note,decided_at FROM approvals WHERE project_id=? AND claim_id=? AND version=? ORDER BY seq DESC LIMIT 1')
      .get(row.project_id,row.id,current) as {decision:'approved'|'rejected';note:string;decided_at:string}|undefined;
    const view:Claim={id:row.id,field:row.field,value:JSON.parse(row.value),version:current,basis,firstSeen:row.first_seen,lastSeen:row.last_seen,
      status:!sound?'unbacked':newest?.claim_id!==row.id||newest.epoch!==ref?.epoch?'superseded':decision?(decision.decision==='approved'?'verified':'rejected'):'provisional'};
    if(decision)view.decision={decision:decision.decision,note:decision.note,decidedAt:decision.decided_at,stale:view.status==='superseded'};
    return view;
  }
  function knowledge(id:string){
    const project=get(id);
    const rows=db.prepare('SELECT * FROM claims WHERE project_id=? ORDER BY rowid DESC').all(id) as ClaimRow[];
    const claims=rows.map(row=>{
      const view=claimView(row);
      // An old decision remains a historical record when the folder changes.
      if(!project.available){
        view.status='unbacked';
        if(view.decision)view.decision.stale=true;
      }
      return view;
    }).sort((a,b)=>a.field.localeCompare(b.field)||b.lastSeen.localeCompare(a.lastSeen));
    return {entries:db.prepare("SELECT id,kind,source,value,verification,observed_at AS observedAt FROM project_knowledge WHERE project_id=? ORDER BY observed_at DESC,id LIMIT 100").all(id),claims};
  }
  function approve(id:string,revision:unknown,claimId:unknown,version:unknown,decision:unknown,note?:unknown){
    const project=current(id,revision);
    if(!project.available)throw new Fault(409,'Stale review. Relink the project folder first.');
    if(typeof claimId!=='string')throw new Fault(400,'Invalid claim.');
    const row=db.prepare('SELECT * FROM claims WHERE id=? AND project_id=?').get(claimId,id) as ClaimRow|undefined;
    if(!row)throw new Fault(404,'Claim not found.');
    if((decision!=='approved'&&decision!=='rejected')||typeof version!=='string'||/[\x00-\x1f\x7f]/.test(field(note??'',200)))throw new Fault(400,'Usage: approve or reject an exact claim version, with an optional one-line note.');
    const view=claimView(row);
    const action=row.field==='git.revision'?'read_git_revision':'read_upload_contract';
    const pin=pins.get(id+'/'+action);
    if(!pin?.valid()||!view.basis.includes(latest.get(pin)??''))throw new Fault(409,'Stale review. Re-enable the evidence source and review the current observation.');
    // The caller must name the version that was reviewed. Anything else is a stale review.
    if(view.version!==version)throw new Fault(409,'Stale review. The claim is at a different version; review the current one.');
    if(view.status==='superseded'||view.status==='unbacked')throw new Fault(409,'Stale review. A newer or missing observation replaced this claim.');
    tx(()=>db.prepare('INSERT INTO approvals(contract,project_id,claim_id,version,decision,note,decided_at) VALUES(?,?,?,?,?,?,?)')
      .run(CONTRACTS.approval,id,row.id,version,decision,field(note??'',200),new Date().toISOString()));
    return knowledge(id);
  }
  return {db,lastHead,linkTeam,unlinkTeam,share,get,list,add,resume,relink,archive,pending,acknowledge,position,ingest,synced,link,evidencePolicy,evidenceTarget,pinOperatorCheckout,operatorCheckoutBound,recordEvidence,knowledge,approve,close:()=>{for(const p of pins.values())p.close();db.close()}};
}
