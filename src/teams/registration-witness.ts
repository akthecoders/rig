import {DatabaseSync} from 'node:sqlite';
import {digest} from '../contracts.ts';

export const journalSchema=`
    CREATE TABLE IF NOT EXISTS journal_identity(id INTEGER PRIMARY KEY CHECK(id=1),ref TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS device(id INTEGER PRIMARY KEY CHECK(id=1),localRef TEXT NOT NULL,destinationRef TEXT,
      generation TEXT,cursor TEXT,scope TEXT) STRICT;
    CREATE TABLE IF NOT EXISTS journal(eventId TEXT PRIMARY KEY,requestId TEXT NOT NULL UNIQUE,projectId TEXT NOT NULL,
      sourceRevision TEXT NOT NULL,epoch TEXT NOT NULL,phase TEXT NOT NULL CHECK(phase IN ('pending','unresolved','accepted','installed','fenced')),
      revision TEXT,updated INTEGER NOT NULL) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_destination ON journal(projectId) WHERE phase<>'fenced';
    CREATE TABLE IF NOT EXISTS projection(generation TEXT NOT NULL,projectId TEXT NOT NULL,revision TEXT NOT NULL,shareLabel TEXT NOT NULL,
      PRIMARY KEY(generation,projectId)) STRICT;
    CREATE TABLE IF NOT EXISTS companion(projectId TEXT PRIMARY KEY,eventId TEXT NOT NULL UNIQUE REFERENCES journal(eventId),
      sourceRevision TEXT NOT NULL,sharedRevision TEXT NOT NULL) STRICT;`;

const principal='internal.team.registration';
const uuid=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const fingerprint=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function incomplete():never{
  throw Object.assign(Error('Team registration history is incomplete. Keep the profile offline.'),{code:'CONTINUITY'});
}
function catalog(db:DatabaseSync){
  return digest(db.prepare(`SELECT type,name,tbl_name,sql FROM sqlite_schema
    WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name`).all());
}
let expected:string|undefined;
export function checkJournalSchema(db:DatabaseSync){
  if(!expected){
    const template=new DatabaseSync(':memory:');
    try{template.exec(journalSchema);expected=catalog(template)}finally{template.close()}
  }
  if(catalog(db)!==expected)incomplete();
}

export function hasRegistrationWitness(db:DatabaseSync){
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='local_receipts'").get()&&
    !!db.prepare('SELECT 1 FROM local_receipts WHERE principal=? LIMIT 1').get(principal);
}
const pin=(db:DatabaseSync)=>db.prepare("SELECT value FROM sync_meta WHERE key='team.journal.v1'").get();
const transitions:Record<string,string[]>={
  pending:['unresolved','accepted','fence-confirmed'],
  unresolved:['accepted','fence-confirmed'],
  accepted:['installed'],
  installed:[],
  'fence-confirmed':['fenced'],
  fenced:[]
};

// A registration and its receipts live in different SQLite files. Every
// change except releasing a binding is journal-first. Persist the positive
// fence result *before* releasing a project, then witness the terminal state
// as well. A crash in between still requires explicit recovery while bound.
function reconcile(db:DatabaseSync,journal:DatabaseSync,journalId:string,append:boolean,eventId?:string,confirmFence=false){
  const identity=journal.prepare('SELECT ref FROM journal_identity WHERE id=1').get();
  const device=journal.prepare('SELECT localRef,destinationRef FROM device WHERE id=1').get();
  if(!uuid(journalId)||pin(db)?.value!==journalId||identity?.ref!==journalId||!device||
    !fingerprint(device.localRef)||device.destinationRef!==null&&!fingerprint(device.destinationRef))incomplete();
  const all=eventId===undefined;
  const count=all?Number(db.prepare('SELECT count(*) n FROM local_receipts WHERE principal=?').get(principal)!.n):undefined;
  const select=db.prepare(`SELECT request_id,project_id,operation,hash,result FROM local_receipts
    WHERE principal=? AND request_id GLOB ? ORDER BY rowid`);
  const insert=append?db.prepare('INSERT INTO local_receipts VALUES(?,?,NULL,?,?,?,?)'):undefined;
  const entries=journal.prepare(`SELECT j.*,c.projectId AS companion,c.sourceRevision AS source,c.sharedRevision AS shared
    FROM journal j LEFT JOIN companion c ON c.eventId=j.eventId`+(all?'':' WHERE j.eventId=?'));
  let matched=0,found=false;
  for(const row of entries.iterate(...(eventId===undefined?[]:[eventId]))){
    found=true;
    const phase=String(row.phase);
    if(!device.destinationRef||![row.eventId,row.requestId,row.projectId,row.epoch].every(uuid)||
       typeof row.sourceRevision!=='string'||!/^[1-9]\d{0,18}$/.test(row.sourceRevision)||BigInt(row.sourceRevision)>9223372036854775807n||
       !Object.hasOwn(transitions,phase)||phase==='fence-confirmed'||
       row.revision!==(phase==='accepted'||phase==='installed'?'1':null)||
       (phase==='installed'?(row.companion!==row.projectId||row.source!==row.sourceRevision||row.shared!==row.revision):row.companion!==null))
      incomplete();
    // No IDs, alias, token, projection, or private project data in the seal.
    const key='team:v1:'+digest([journalId,device.localRef,device.destinationRef,
      row.eventId,row.requestId,row.projectId,row.sourceRevision,row.epoch])+':';
    const stamp=(state:string)=>digest([principal,key,state]);
    let previous:string|undefined;
    for(const receipt of select.iterate(principal,key+'*')){
      const state=String(receipt.request_id).slice(key.length);
      if(!Object.hasOwn(transitions,state)||receipt.project_id!==null||receipt.operation!=='team.registration.'+state||
         receipt.hash!==stamp(state)||receipt.result!=='{}'||
         (previous?!transitions[previous].includes(state):state==='fence-confirmed'))incomplete();
      previous=state;
      matched++;
    }
    const bound=phase==='pending'||phase==='unresolved';
    if(previous==='fence-confirmed'&&bound)continue;
    if(confirmFence&&(!bound||previous!==phase))incomplete();
    const next=confirmFence?'fence-confirmed':phase;
    if(previous===next)continue;
    // A legacy journal is adopted in one transaction. After adoption only a
    // newly committed pending registration can appear without any receipts.
    if(previous?!transitions[previous].includes(next):next!=='pending'&&count!==0)incomplete();
    insert?.run(principal,key+next,'team.registration.'+next,stamp(next),'{}',Date.now());
  }
  // Every previously sealed marker must be accounted for by a current
  // registration. A pre-share copy has the same journal ID but fewer rows.
  if(all?matched!==count:!found)incomplete();
}

export function verifyTeamRegistrations(db:DatabaseSync,journal:DatabaseSync,journalId:string,backfill=false){
  if(backfill&&!db.isTransaction)incomplete();
  checkJournalSchema(journal);
  if(journal.prepare('PRAGMA foreign_key_check').get())incomplete();
  reconcile(db,journal,journalId,backfill);
}

export function teamRegistrationWitness(db:DatabaseSync,advance?:()=>void){
  function commit(write:()=>void){
    if(db.isTransaction)incomplete();
    try{
      db.exec('BEGIN IMMEDIATE');
      write();
      db.exec('COMMIT');
      advance?.();
    }catch{
      if(db.isTransaction)db.exec('ROLLBACK');
      incomplete();
    }
  }
  return {
    pinned:()=>!!pin(db),
    verify(journal:DatabaseSync,id:string){
      commit(()=>verifyTeamRegistrations(db,journal,id,true));
    },
    record(journal:DatabaseSync,id:string,eventId:string,confirmFence=false){
      commit(()=>reconcile(db,journal,id,true,eventId,confirmFence));
    }
  };
}
export type RegistrationWitness=ReturnType<typeof teamRegistrationWitness>;
