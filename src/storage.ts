import {closeSync,openSync,lstatSync,existsSync,linkSync,unlinkSync,fsyncSync,readdirSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync,backup} from 'node:sqlite';
import {socketPath,stateDir} from './config.ts';
import {digest} from './contracts.ts';
import {validateSchema,workspaceSchemaVersion} from './workspace.ts';
import {checkRegistryCompatibility} from './registry.ts';

type StartupCode='SCHEMA'|'BACKUP_EXISTS'|'BACKUP_FAILED'|'PROFILE_MODE'|'CONTINUITY'|'STORE_INVALID'|'STORE_BUSY';
const recovery=(code:StartupCode,message:string)=>Object.assign(Error(message),{code});
export function storeStartupCode(error:unknown):string|undefined{
  if(!error||typeof error!=='object'||!('code' in error))return;
  const code=error.code;
  if(typeof code==='string'&&['SCHEMA','BACKUP_EXISTS','BACKUP_FAILED','PROFILE_MODE','CONTINUITY','STORE_INVALID','STORE_BUSY'].includes(code))return code;
}

function checkFile(path:string){
  const s=lstatSync(path,{throwIfNoEntry:false});
  if(!s)return false;
  if(s.uid!==process.getuid?.()||!s.isFile()||s.nlink!==1||(s.mode&0o077))throw recovery('STORE_INVALID','Private regular store file required.');
  return true;
}
export function exclusive(){
  // The OS releases this separate database lock even on SIGKILL.
  const lockPath=join(stateDir,'writer.sqlite');
  checkFile(lockPath);
  const lock=new DatabaseSync(lockPath);
  try{lock.exec('BEGIN EXCLUSIVE')}
  catch{lock.close();throw recovery('STORE_BUSY','A daemon already owns this store.')}
  process.once('exit',()=>lock.close());
  if(existsSync(socketPath)){
    const socket=lstatSync(socketPath);
    if(!socket.isSocket()||socket.uid!==process.getuid?.())throw Error('Refusing unknown socket file.');
    return true;
  }
  return false;
}

const sidecars=['-wal','-shm','-journal'];
function syncPath(path:string){
  const fd=openSync(path,'r');
  try{fsyncSync(fd)}finally{closeSync(fd)}
}
async function saveUpgradeCopy(db:DatabaseSync,snapshot:string,tables:string[]){
  if([snapshot,...sidecars.map(s=>snapshot+s)].some(checkFile))
    throw recovery('BACKUP_EXISTS','An earlier migration backup needs offline reconciliation. Retain the profile and backup.');
  const tmp=snapshot+'.partial-'+randomUUID();
  try{
    closeSync(openSync(tmp,'wx',0o600));
    await backup(db,tmp);
    if(!checkFile(tmp))throw Error();
    const copy=new DatabaseSync(tmp);
    try{
      // Prepare a standalone copy, including any committed WAL pages.
      if(copy.prepare('PRAGMA journal_mode=DELETE').get()?.journal_mode!=='delete')throw Error();
      const catalog="SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name";
      if(copy.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok'||copy.prepare('PRAGMA foreign_key_check').get()||
         digest(copy.prepare(catalog).all())!==digest(db.prepare(catalog).all()))throw Error();
      for(const name of tables){
        const count='SELECT count(*) n FROM "'+name.replaceAll('"','""')+'"';
        if(copy.prepare(count).get()?.n!==db.prepare(count).get()?.n)throw Error();
      }
      if(tables.includes('schema_migrations')&&validateSchema(copy).length!==validateSchema(db).length)throw Error();
    }finally{copy.close()}
    syncPath(tmp);
    // Publish without replacing a file that appeared during verification.
    linkSync(tmp,snapshot);
    unlinkSync(tmp);
    syncPath(dirname(snapshot));
  }catch(error){
    if((error as NodeJS.ErrnoException).code==='EEXIST')
      throw recovery('BACKUP_EXISTS','An earlier migration backup needs offline reconciliation. Retain the profile and backup.');
    throw recovery('BACKUP_FAILED','Pre-upgrade backup verification or publication failed. Keep the profile offline.');
  }
}

function hasRecoveryFiles(dir:string){
  return readdirSync(dir).some(name=>/^(?:(?:continuity|team)\.sqlite(?:-wal|-shm|-journal)?|before-(?:v2|schema-\d+-to-\d+)\.sqlite(?:[.-].*)?|pending-[\da-f-]+\.json)$/.test(name));
}
export async function inspectStore(path:string,mode?:{binding?:string;team?:boolean}){
  const companions=sidecars.map(s=>checkFile(path+s));
  if(!checkFile(path)){
    if(companions.includes(true)||mode&&hasRecoveryFiles(dirname(path)))
      throw recovery('CONTINUITY','Missing registry beside existing profile history. Keep the profile offline.');
    return;
  }
  const db=new DatabaseSync(path,{readOnly:true});
  try{
    db.exec('BEGIN');
    if(db.prepare('PRAGMA quick_check').get()?.quick_check!=='ok'||db.prepare('PRAGMA foreign_key_check').get())throw recovery('STORE_INVALID','Corrupt store.');
    const tables=db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r=>String(r.name));
    const version=tables.includes('schema_migrations')?validateSchema(db).length:undefined;
    if(version===undefined&&(tables.includes('store_identity')||tables.includes('documents')))throw recovery('SCHEMA','Incomplete store.');
    if(!tables.includes('projects')){
      if(tables.length)throw recovery('SCHEMA','Unknown registry layout.');
      if(mode&&hasRecoveryFiles(dirname(path)))throw recovery('CONTINUITY','Empty registry beside existing profile history. Keep the profile offline.');
      return;
    }
    const layout:Record<string,string>={
      projects:'id name root revision objective verified blocker next archived',sync_meta:'key value',
      sync_outbox:'ordinal id project_id kind name',sync_projects:'id name archived',sync_links:'id',
      evidence_policy:'project_id action',project_knowledge:'id project_id kind source value verification observed_at'
    };
    for(const [name,cols] of Object.entries(layout)){
      if(db.prepare('PRAGMA table_info('+name+')').all().map(c=>c.name).join(' ')!==cols)throw recovery('SCHEMA','Unknown registry layout.');
    }
    checkRegistryCompatibility(db,mode);
    if(mode){
      inspectReceiptWitness(db,dirname(path),version);
      const pinned=db.prepare("SELECT 1 FROM sync_meta WHERE key='team.journal.v1'").get();
      const team=checkFile(join(dirname(path),'team.sqlite'));
      if(pinned&&!team)throw recovery('CONTINUITY','Team journal missing. Keep the profile offline.');
      if(team&&!mode.team)throw recovery('PROFILE_MODE','Use the team configuration for this profile.');
    }
    if(version!==undefined){
      if(version<workspaceSchemaVersion)await saveUpgradeCopy(db,join(dirname(path),'before-schema-'+version+'-to-'+workspaceSchemaVersion+'.sqlite'),tables);
      return;
    }
    const known=new Set([...Object.keys(layout),'sqlite_sequence','root_identity','git_identity','contracts','approvals','claims','explicit_shares','claim_heads','claim_basis','authorized_events']);
    if(tables.some(t=>!known.has(t))||db.prepare("SELECT 1 FROM sqlite_schema WHERE type IN ('view','trigger')").get())throw recovery('SCHEMA','Unsupported legacy tables.');
    await saveUpgradeCopy(db,join(dirname(path),'before-v2.sqlite'),tables);
  }catch(error){
    if(storeStartupCode(error))throw error;
    throw recovery('STORE_INVALID','Cannot validate the private registry layout. Keep the profile offline.');
  }finally{db.close()}
}

const incomplete=()=>recovery('CONTINUITY','The receipt history is incomplete. Keep the profile offline for reconciliation.');
function receiptPrefix(db:DatabaseSync,prior:Record<string,unknown>|undefined,exists:boolean){
  const store=db.prepare('SELECT * FROM store_identity').get();
  const rows=db.prepare('SELECT rowid,* FROM local_receipts WHERE rowid>? ORDER BY rowid');
  if(!store)throw incomplete();
  const binding=digest(store);
  if(!prior&&(exists||rows.get(0))||prior&&binding!==prior.binding)throw incomplete();
  let high=0,stamp=digest(['receipt-chain',1]);
  function absorb(row:Record<string,unknown>){
    if(row.rowid!==high+1)throw incomplete();
    high++;
    stamp=digest([stamp,row]);
  }
  if(prior){
    const end=Number(prior.high);
    if(!Number.isSafeInteger(end)||end<0)throw incomplete();
    for(const row of rows.iterate(0)){
      if(high===end)break;
      absorb(row);
    }
    if(high!==end||stamp!==prior.stamp)throw incomplete();
  }
  return {binding,verified:high,advance(){
    for(const row of rows.iterate(high))absorb(row);
    return {high,stamp};
  }};
}

// Validate the independent receipt witness before any startup write. In
// particular, a legacy backup copied over an acknowledged v2 registry must
// not be imported and issued a new identity before reconciliation.
function inspectReceiptWitness(db:DatabaseSync,dir:string,version:number|undefined){
  const path=join(dir,'continuity.sqlite');
  const exists=checkFile(path),companions=sidecars.map(s=>checkFile(path+s));
  if(!exists&&companions.includes(true)||exists&&!version)throw incomplete();
  if(!version)return;
  const journal=exists?new DatabaseSync(path,{readOnly:true}):undefined;
  try{
    const prior=journal?.prepare('SELECT * FROM seal WHERE id=1').get();
    receiptPrefix(db,prior,exists).advance();
  }catch{throw incomplete()}finally{journal?.close()}
}

// Independent from the workspace snapshot. A restored store may be newer
// after a process crash, but cannot omit an acknowledged receipt or fence.
// For an incomplete profile prefer refusing startup to resurrecting old text.
export function continuity(db:DatabaseSync,dir:string){
  const path=join(dir,'continuity.sqlite');
  const exists=checkFile(path);
  if(!exists)closeSync(openSync(path,'wx',0o600));
  const journal=new DatabaseSync(path);
  let closed=false;
  function close(){if(!closed){journal.close();closed=true}}
  try{
    journal.exec('PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS seal(id INTEGER PRIMARY KEY,binding TEXT,high INTEGER,stamp TEXT) STRICT');
    const prior=journal.prepare('SELECT * FROM seal WHERE id=1').get();
    const history=receiptPrefix(db,prior,exists);
    const seal=journal.prepare('INSERT OR REPLACE INTO seal VALUES(1,?,?,?)');
    let saved=prior?history.verified:-1;
    function advance(){
      if(closed)throw incomplete();
      try{
        const {high,stamp}=history.advance();
        if(saved===high)return;
        seal.run(history.binding,high,stamp);saved=high;
      }catch(error){close();throw error}
    }
    advance();
    return {advance,close};
  }catch(error){
    close();throw error;
  }
}

// Offline maintenance for a verified candidate copy only. Require the
// independent journal, retain receipt history, rotate the confirmation
// generation. An interruption between stores leaves an unusable candidate.
// Do not replace the source or its journal during a restoration rehearsal.
export function rotateRestoredStore(db:DatabaseSync,dir:string){
  const file=join(dir,'continuity.sqlite');
  if(!checkFile(file))throw Error('An independent seal is required.');
  validateSchema(db);
  if(db.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok'||db.prepare('PRAGMA foreign_key_check').get())throw Error('Corrupt restore candidate.');
  const proof=continuity(db,dir);proof.close();
  const journal=new DatabaseSync(file),next=randomUUID();
  try{
    const before=digest(db.prepare('SELECT * FROM store_identity').get());
    if(journal.prepare('SELECT binding FROM seal WHERE id=1').get()?.binding!==before)throw Error('Unverified candidate.');
    db.exec('BEGIN EXCLUSIVE');
    try{
      db.exec('DELETE FROM evidence_policy');
      // A restored copy has no ongoing permission to read folders or poll a bridge.
      for(const table of ['adaptive_map_tracking','private_monitoring_lease','private_evidence_reviews','private_step_events','private_step_hidden','private_step_consent'])
        if(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))db.exec('DELETE FROM '+table);
      if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='private_preferences'").get()){
        if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='pattern_consent'").get())
          db.exec('DELETE FROM private_patterns; DELETE FROM pattern_consent;');
        db.exec('DELETE FROM private_choices; DELETE FROM private_preferences;');
      }
      if(db.prepare('UPDATE store_identity SET generation=?').run(next).changes!==1)throw Error('Profile mismatch.');
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e}
    const binding=digest(db.prepare('SELECT * FROM store_identity').get());
    if(journal.prepare('UPDATE seal SET binding=? WHERE id=1 AND binding=?').run(binding,before).changes!==1)throw Error('Refuse cutover.');
    return next;
  }finally{journal.close()}
}
