import {closeSync,openSync,fstatSync,lstatSync,existsSync,linkSync,unlinkSync,fsyncSync,readdirSync,realpathSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync,backup} from 'node:sqlite';
import {socketPath,stateDir} from './config.ts';
import {digest} from './contracts.ts';
import {validateSchema,workspaceSchemaVersion} from './workspace.ts';
import {checkRegistryCompatibility} from './registry.ts';
import {checkWorkspaceObjects,storeIdentity} from './store-schema.ts';
import {withdrawTrackedProject} from './context/index.ts';
import {hasRegistrationWitness,verifyTeamRegistrations} from './teams/registration-witness.ts';

type StartupCode='SCHEMA'|'BACKUP_EXISTS'|'BACKUP_FAILED'|'PROFILE_MODE'|'PROFILE_SETTINGS'|'CONTINUITY'|'STORE_INVALID'|'STORE_BUSY';
const recovery=(code:StartupCode,message:string)=>Object.assign(Error(message),{code});
export function storeStartupCode(error:unknown):string|undefined{
  if(!error||typeof error!=='object'||!('code' in error))return;
  const code=error.code;
  if(typeof code==='string'&&['SCHEMA','BACKUP_EXISTS','BACKUP_FAILED','PROFILE_MODE','PROFILE_SETTINGS','CONTINUITY','STORE_INVALID','STORE_BUSY'].includes(code))return code;
}

function checkFile(path:string){
  const s=lstatSync(path,{throwIfNoEntry:false});
  if(!s)return false;
  if(s.uid!==process.getuid?.()||!s.isFile()||s.nlink!==1||(s.mode&0o077))throw recovery('STORE_INVALID','Private regular store file required.');
  return true;
}
// The daemon and an offline restore must compete for the same lock even
// on the first opening of a copied profile. Keep the new lock private
// even when the caller's umask would ordinarily allow group access.
function acquireWriter(dir:string){
  const lockPath=join(dir,'writer.sqlite');
  if(!checkFile(lockPath)){
    try{closeSync(openSync(lockPath,'wx',0o600))}
    catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error}
    if(!checkFile(lockPath))throw recovery('STORE_INVALID','Private writer lock required.');
  }
  const lock=new DatabaseSync(lockPath);
  try{lock.exec('BEGIN EXCLUSIVE')}
  catch{lock.close();throw recovery('STORE_BUSY','A daemon already owns this store.')}
  return lock;
}
export function exclusive(){
  // The OS releases this separate database lock even on SIGKILL.
  const lock=acquireWriter(stateDir);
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
const settingsName='model-settings.v1.json';
async function saveUpgradeCopy(db:DatabaseSync,snapshot:string,tables:string[]){
  if([snapshot,...sidecars.map(s=>snapshot+s)].some(checkFile))
    throw recovery('BACKUP_EXISTS','An earlier migration backup needs offline reconciliation. Retain the profile and backup.');
  // Validate the saved assignments before publishing a one-use backup.
  // A failed settings read must allow a retry after offline repair. Use the
  // same reader as startup, with all providers and local inference inactive.
  const dir=dirname(snapshot);
  try{
    if(checkFile(join(dir,settingsName))){
      const {modelRoutes}=await import('./model/routes.ts');
      modelRoutes(false,dir).close();
    }
  }catch{throw recovery('PROFILE_SETTINGS','Cannot validate the saved settings. Keep the profile offline.')}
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
  return readdirSync(dir).some(name=>name===settingsName||/^(?:(?:continuity|team)\.sqlite(?:-wal|-shm|-journal)?|before-(?:v2|schema-\d+-to-\d+)\.sqlite(?:[.-].*)?|pending-[\da-f-]+\.json)$/.test(name));
}
function checkTeamJournal(db:DatabaseSync,dir:string,teamMode?:boolean){
  const pin=db.prepare("SELECT value FROM sync_meta WHERE key='team.journal.v1'").get();
  if(!pin&&hasRegistrationWitness(db))throw incomplete();
  const path=join(dir,'team.sqlite'),exists=checkFile(path),companions=sidecars.map(s=>checkFile(path+s));
  if(!exists){
    if(pin||companions.includes(true))throw recovery('CONTINUITY','Team journal missing. Keep the profile offline.');
    return;
  }
  if(teamMode===false)throw recovery('PROFILE_MODE','Use the team configuration for this profile.');
  // On initial startup, creation of the device journal can precede the
  // first pin. Restoration must never pair an unbound journal with a copy.
  if(!pin&&teamMode===true)return;
  const journal=new DatabaseSync(path,{readOnly:true});
  try{
    journal.exec('BEGIN');
    if(!pin||journal.prepare('PRAGMA quick_check').get()?.quick_check!=='ok')throw incomplete();
    // Only a restore candidate under the exclusive registry transaction
    // may backfill receipts here. Ordinary startup preflight is read-only.
    verifyTeamRegistrations(db,journal,String(pin.value),teamMode===undefined);
  }catch{throw recovery('CONTINUITY','Team journal changed. Keep the profile offline.')}
  finally{journal.close()}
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
    if(version!==undefined)checkWorkspaceObjects(db,version);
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
      checkTeamJournal(db,dirname(path),!!mode.team);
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
const sealSchema='CREATE TABLE seal(id INTEGER PRIMARY KEY,binding TEXT,high INTEGER,stamp TEXT) STRICT';
function readSeal(journal:DatabaseSync){
  const schema=journal.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' LIMIT 2").all();
  if(schema.length!==1||schema[0].type!=='table'||schema[0].name!=='seal'||schema[0].sql!==sealSchema)throw incomplete();
  const rows=journal.prepare('SELECT * FROM seal LIMIT 2').all();
  if(rows.length!==1||rows[0].id!==1||!Number.isSafeInteger(rows[0].high)||Number(rows[0].high)<0)throw incomplete();
  return rows[0];
}
function receiptPrefix(db:DatabaseSync,prior:Record<string,unknown>|undefined,exists:boolean){
  const store=storeIdentity(db);
  const rows=db.prepare('SELECT rowid,* FROM local_receipts WHERE rowid>? ORDER BY rowid');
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
  return {binding,advance(){
    for(const row of rows.iterate(high))absorb(row);
    return {high,stamp};
  }};
}

// link() publishes a complete SQLite image without overwriting a witness.
// A crash between link and unlink leaves exactly two names in this private
// directory. Only that specific empty, registry-bound pair may be finished.
// Ordinary inspection must not change either name.
function sealFile(db:DatabaseSync,path:string,finish=false){
  const file=lstatSync(path,{bigint:true,throwIfNoEntry:false});
  if(!file||file.nlink!==2n)return checkFile(path);
  const dir=dirname(path),home=lstatSync(dir);
  if(!home.isDirectory()||home.uid!==process.getuid?.()||(home.mode&0o077)||
     !file.isFile()||file.uid!==BigInt(home.uid)||(file.mode&0o7777n)!==0o600n)throw incomplete();
  const same=(name:string)=>{
    const info=lstatSync(name,{bigint:true,throwIfNoEntry:false});
    return info?.isFile()&&info.dev===file.dev&&info.ino===file.ino&&info.nlink===2n&&
      info.uid===file.uid&&info.mode===file.mode;
  };
  const alias=readdirSync(dir).find(name=>
    /^continuity\.sqlite\.bootstrap-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(name)&&
    same(join(dir,name)));
  if(!alias)throw incomplete();
  const tmp=join(dir,alias);
  if(sidecars.some(s=>checkFile(path+s)||checkFile(tmp+s)))throw incomplete();
  const journal=new DatabaseSync(path,{readOnly:true});
  try{
    const prior=readSeal(journal);
    if(prior.high!==0||db.prepare('SELECT 1 FROM local_receipts LIMIT 1').get()||receiptPrefix(db,prior,true).advance().high!==0||
       journal.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok')throw incomplete();
  }finally{journal.close()}
  if(!same(path)||!same(tmp))throw incomplete();
  if(finish){
    unlinkSync(tmp);
    syncPath(dir);
    if(!checkFile(path))throw incomplete();
  }
  return true;
}

function createSeal(db:DatabaseSync,path:string){
  const history=receiptPrefix(db,undefined,false);
  const {high,stamp}=history.advance();
  if(db.isTransaction||high!==0||db.prepare('SELECT 1 FROM local_receipts LIMIT 1').get())throw incomplete();
  const tmp=path+'.bootstrap-'+randomUUID();
  const fd=openSync(tmp,'wx',0o600);
  function staged(){
    const file=lstatSync(tmp,{bigint:true}),original=fstatSync(fd,{bigint:true});
    if(!checkFile(tmp)||file.dev!==original.dev||file.ino!==original.ino||
       (file.mode&0o7777n)!==0o600n||sidecars.some(s=>checkFile(tmp+s)||checkFile(path+s)))
      throw incomplete();
  }
  try{
    staged();
    const copy=new DatabaseSync(tmp);
    try{
      copy.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; BEGIN IMMEDIATE; '+sealSchema);
      copy.prepare('INSERT INTO seal VALUES(1,?,?,?)').run(history.binding,high,stamp);
      copy.exec('COMMIT');
      const prior=readSeal(copy);
      if(prior.binding!==history.binding||prior.high!==high||prior.stamp!==stamp)throw incomplete();
    }finally{copy.close()}
    fsyncSync(fd);
    staged();
    linkSync(tmp,path);
    syncPath(dirname(path));
  }finally{closeSync(fd)}
}

// Validate the independent receipt witness before any startup write. In
// particular, a legacy backup copied over an acknowledged v2 registry must
// not be imported and issued a new identity before reconciliation.
function inspectReceiptWitness(db:DatabaseSync,dir:string,version:number|undefined){
  const path=join(dir,'continuity.sqlite');
  const exists=sealFile(db,path),companions=sidecars.map(s=>checkFile(path+s));
  if(!exists&&companions.includes(true)||exists&&!version)throw incomplete();
  if(!version)return;
  const journal=exists?new DatabaseSync(path,{readOnly:true}):undefined;
  try{
    const prior=journal?readSeal(journal):undefined;
    receiptPrefix(db,prior,exists).advance();
  }catch{throw incomplete()}finally{journal?.close()}
}

// Independent from the workspace snapshot. A restored store may be newer
// after a process crash, but cannot omit an acknowledged receipt or fence.
// For an incomplete profile prefer refusing startup to resurrecting old text.
export function continuity(db:DatabaseSync,dir:string){
  const path=join(dir,'continuity.sqlite');
  const home=lstatSync(dir);
  if(!home.isDirectory()||home.uid!==process.getuid?.()||(home.mode&0o077)||db.isTransaction)throw incomplete();
  const exists=sealFile(db,path);
  const companions=sidecars.map(s=>checkFile(path+s));
  if(!exists&&companions.includes(true))throw incomplete();
  if(!exists)createSeal(db,path);
  if(!sealFile(db,path,true))throw incomplete();
  const journal=new DatabaseSync(path);
  let closed=false;
  function close(){if(!closed){journal.close();closed=true}}
  try{
    journal.exec('PRAGMA synchronous=FULL');
    const prior=readSeal(journal);
    const history=receiptPrefix(db,prior,true);
    const seal=journal.prepare('UPDATE seal SET high=?,stamp=? WHERE id=1 AND binding=? AND high=? AND stamp=?');
    let saved=prior;
    function advance(){
      if(closed)throw incomplete();
      try{
        if(db.isTransaction||digest(storeIdentity(db))!==history.binding)throw incomplete();
        const {high,stamp}=history.advance();
        if(saved.high===high)return;
        if(seal.run(high,stamp,history.binding,saved.high,saved.stamp).changes!==1)throw incomplete();
        saved={high,stamp};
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
  for(const suffix of sidecars)checkFile(file+suffix);
  // A surviving witness can be in a separate directory during ordinary
  // operation. Cutover may only change the pair in the offline candidate.
  const registry=join(dir,'registry.sqlite'),home=lstatSync(dir);
  const location=db.prepare('PRAGMA database_list').all().find(row=>row.name==='main')?.file;
  if(db.isTransaction||!home.isDirectory()||home.uid!==process.getuid?.()||(home.mode&0o077)||
    typeof location!=='string'||!location||realpathSync(location)!==realpathSync(registry))throw incomplete();
  const candidate=lstatSync(registry);
  if(!candidate.isFile()||candidate.nlink!==1||candidate.uid!==home.uid)throw incomplete();
  const lock=acquireWriter(dir);
  let journal:DatabaseSync|undefined;
  try{
    db.exec('PRAGMA foreign_keys=ON; BEGIN EXCLUSIVE');
    if(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys!==1)throw incomplete();
    const version=validateSchema(db).length;
    if(!version)throw incomplete();
    checkWorkspaceObjects(db,version);
    if(db.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok'||db.prepare('PRAGMA foreign_key_check').get())
      throw Error('Corrupt restore candidate.');
    journal=new DatabaseSync(file);
    journal.exec('PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
    const prior=readSeal(journal),history=receiptPrefix(db,prior,true);
    history.advance();
    checkTeamJournal(db,dir);
    const tables=new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row=>row.name));
    // These selections depended on a continuing read grant. Invalidate
    // their citations before dropping the grants, without opening a folder
    // or touching independent snapshots, drafts or manual selections.
    if(tables.has('adaptive_map_tracking')){
      const grants=db.prepare('SELECT DISTINCT project_id,owner FROM adaptive_map_tracking').all();
      for(const grant of grants)withdrawTrackedProject(db,String(grant.project_id),String(grant.owner));
    }
    const reset=['evidence_policy','adaptive_map_tracking','adaptive_map_previews','adaptive_map_impacts',
      'private_monitoring_lease','lab_catalog','private_evidence_reviews','private_step_events',
      'private_step_hidden','private_step_consent','private_pattern_reviews','private_patterns',
      'pattern_consent','private_choices','private_preferences'];
    for(const table of reset)if(tables.has(table))db.exec('DELETE FROM '+table);
    for(const table of reset)if(tables.has(table)&&db.prepare('SELECT 1 FROM '+table+' LIMIT 1').get())throw incomplete();
    const next=randomUUID();
    if(db.prepare('UPDATE store_identity SET generation=?').run(next).changes!==1||db.prepare('PRAGMA foreign_key_check').get())
      throw incomplete();
    // Lease revocation can append a receipt. Bind the complete resulting
    // prefix in the same witness update as the new confirmation generation.
    const binding=digest(storeIdentity(db)),{high,stamp}=history.advance();
    if(journal.prepare('UPDATE seal SET binding=?,high=?,stamp=? WHERE id=1 AND binding=? AND high=? AND stamp=?')
      .run(binding,high,stamp,history.binding,prior.high,prior.stamp).changes!==1)throw incomplete();
    db.exec('COMMIT');
    journal.exec('COMMIT');
    return next;
  }finally{
    try{if(db.isTransaction)db.exec('ROLLBACK')}
    finally{try{journal?.close()}finally{lock.close()}}
  }
}
