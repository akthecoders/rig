// The host is separate from the daemon. Only the owner of the private
// workspace may start it, with the ordinary writer stopped. Keep job history,
// the independent grant witness and the selected checkout disjoint.
import {createPublicKey} from 'node:crypto';
import {closeSync,constants,fstatSync,fsyncSync,lstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {join,normalize} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {digest} from '../contracts.ts';
import {privateItem} from '../delivery/broker/journal.ts';
import {initialApprovalAnchor,initialDatabase,installAuthority,provisionApprovals,type Installation} from '../isolation/approvals.ts';
import {ensure} from '../isolation/supervisor-policy.ts';

export const hash=z.string().regex(/^[a-f0-9]{64}$/);
const directory=z.string().max(380).refine(p=>p.startsWith('/')&&p!=='/'&&!p.endsWith('/')&&
  normalize(p)===p&&!/[\p{Cc}\p{Cf}?#]/u.test(p));
export function publicKey(value:unknown){
  const spki=z.string().regex(/^[A-Za-z0-9+/]{59}=$/).parse(value);
  const key=createPublicKey({key:Buffer.from(spki,'base64'),type:'spki',format:'der'});
  ensure(key.asymmetricKeyType==='ed25519'&&key.export({format:'der',type:'spki'}).toString('base64')===spki);
  return key;
}
export function signature(value:unknown){
  const encoded=z.string().regex(/^[A-Za-z0-9+/]{86}==$/).parse(value);
  const bytes=Buffer.from(encoded,'base64');
  ensure(bytes.length===64&&bytes.toString('base64')===encoded);
  return bytes;
}
const registration=z.strictObject({
  installationId:z.uuidv4(),runtimeDigest:hash,endpoint:z.enum(['system-socket','docker-desktop-socket']),
  operatorSpki:z.string(),reviewerSpki:z.string(),journalDirectory:directory,witnessDirectory:directory
});
export const enrollment=registration.extend({anchor:hash,declaration:z.string().max(8192).optional(),
  reviewEvidence:z.unknown().optional()});
const pending=['-wal','-shm','-journal'];
function separate(locations:string[]){
  for(const [i,a] of locations.entries()){
    ensure(realpathSync(a)===a&&a!=='/'&&locations.every((b,j)=>j===i||a!==b&&!a.startsWith(b+'/')));
  }
}
function file(path:string,rollback=false){
  const identity=privateItem(path,false);
  for(const suffix of pending)if(lstatSync(path+suffix,{throwIfNoEntry:false})){
    // Only the writable jobs store uses SQLite crash rollback. Never
    // remove the journal ourselves or accept a link, shared file or WAL.
    ensure(rollback&&suffix==='-journal');
    privateItem(path+suffix,false);
  }
  return identity;
}
function sync(dir:string){
  const fd=openSync(dir,constants.O_DIRECTORY|constants.O_RDONLY|constants.O_NOFOLLOW);
  try{fsyncSync(fd)}finally{closeSync(fd)}
}
// An administrator can revoke a lease during a phase by removing its
// independent witness. Reaching the same pathname again never reinstates it.
export function witness(directory:string,kind:'activation'|'exchange'|'publication'|'recovery',pin:string){
  const path=join(directory,kind+'.sha256'),dir=privateItem(directory,true);
  let retained:string|undefined,ended=false;
  return ()=>{
    if(ended)return false;
    try{
      ensure(dir===privateItem(directory,true)&&file(path));
      const fd=openSync(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
      try{
        const stamp=()=>{
          const s=fstatSync(fd,{bigint:true});
          ensure(s.isFile()&&s.size===64n&&s.nlink===1n&&s.uid===BigInt(process.geteuid!())&&(s.mode&0o7777n)===0o600n);
          return [s.ino,s.dev,s.ctimeNs,s.mtimeNs].join(':');
        };
        const before=stamp(),bytes=Buffer.alloc(65);
        ensure((retained===undefined||retained===before)&&readSync(fd,bytes)===64&&
          bytes.subarray(0,64).equals(Buffer.from(hash.parse(pin)))&&stamp()===before);
        retained=before;
        return true;
      }finally{closeSync(fd)}
    }catch{ended=true;return false}
  };
}

type Bound={profile:string;projectId:string;checkoutRoot:string;home:string};
const initialSchema='CREATE TABLE operator_store_v1(id INTEGER PRIMARY KEY CHECK(id=1),binding TEXT NOT NULL) STRICT';
export function operatorStore(input:unknown,scope:Bound,action:'provision'|'provision.receipt'|'identify'|'open',live:()=>boolean){
  const create=action==='provision',receipt=action==='provision.receipt';
  const config=create||receipt?registration.parse(input):enrollment.parse(input);
  const {installationId,runtimeDigest,endpoint,journalDirectory:local,witnessDirectory:remote,operatorSpki,reviewerSpki}=config;
  const {profile,projectId,checkoutRoot,home}=scope;
  separate([home,checkoutRoot,local,remote]);
  const folders=[local,remote].map(dir=>privateItem(dir,true));
  ensure(folders[0]!==folders[1]&&live());
  const path=join(local,'jobs.sqlite'),journalPath=join(local,'grants.sqlite'),witnessPath=join(remote,'witness.sqlite');
  const installation:Installation={installationId,runtimeDigest,endpoint,projectId,
    operatorKey:publicKey(operatorSpki),reviewerKey:publicKey(reviewerSpki),
    journalPath,witnessPath,authorized:()=>false};
  ensure(operatorSpki!==reviewerSpki);
  if(create){
    ensure(![path,journalPath,witnessPath].some(f=>[f,...pending.map(s=>f+s)].some(p=>lstatSync(p,{throwIfNoEntry:false}))));
    // Partial initialization is retained for inspection. Never repair or
    // truncate an existing ledger as a side effect of starting the host.
    closeSync(openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600));
  }
  const identity=file(path,!create&&!receipt);
  if(receipt)initialDatabase(path,identity);
  function current(){
    try{
      return live()&&file(path,!receipt)===identity&&folders[0]===privateItem(local,true)&&
        folders[1]===privateItem(remote,true);
    }catch{return false}
  }
  const db=new DatabaseSync(path,{readOnly:receipt,allowExtension:false,enableDoubleQuotedStringLiterals:false});
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=EXTRA; PRAGMA temp_store=MEMORY');
    ensure(current()&&db.prepare('PRAGMA journal_mode').get()?.journal_mode==='delete'&&
      db.prepare('PRAGMA synchronous').get()?.synchronous===3&&db.prepare('PRAGMA quick_check').get()?.quick_check==='ok');
    let anchor:string;
    if(receipt){
      db.exec('PRAGMA query_only=ON; BEGIN');
      const tables=db.prepare('SELECT sql FROM sqlite_schema LIMIT 2').all();
      ensure(tables.length===1&&tables[0].sql===initialSchema);
      anchor=initialApprovalAnchor(installation);
    }else if('anchor' in config){
      const reviewed=enrollment.parse(config);
      const source=installAuthority(installation);
      try{anchor=source.anchor;ensure(anchor===config.anchor)}finally{source.close()}
      ensure((reviewed.declaration===undefined)===(reviewed.reviewEvidence===undefined));
      if(reviewed.declaration!==undefined){
        ensure(reviewed.declaration.length>0);
        Object.assign(installation,{declaration:reviewed.declaration,reviewEvidence:reviewed.reviewEvidence});
      }
    }else{
      anchor=provisionApprovals(installation,'operator').anchor;
    }
    const binding=digest(['rig.operator.store.v1',installationId,anchor,projectId,profile,folders,identity]);
    if(create){
      db.exec(initialSchema);
      db.prepare('INSERT INTO operator_store_v1 VALUES(1,?)').run(binding);
      sync(local);sync(remote);
    }
    ensure(current()&&db.prepare('SELECT binding FROM operator_store_v1 WHERE id=1').get()?.binding===binding);
    const receiptStore=Object.freeze({directory:remote,binding});
    return {db,binding,anchor,local,remote,receiptStore,installation,current,close(){db.close()}};
  }catch(error){db.close();throw error}
}
export type OperatorStore=ReturnType<typeof operatorStore>;
