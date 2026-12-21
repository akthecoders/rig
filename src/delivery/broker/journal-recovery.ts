// A distinct signature allows SQLite to roll back ONE interrupted private
// receipt transaction. No volume acquisition, checkout operation, new
// receipt, grant renewal or inference about the state of the working tree.
import {createHash,KeyObject,randomUUID,verify} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,mkdtempSync,openSync,readSync,rmdirSync,unlinkSync,writeSync} from 'node:fs';
import {dirname,join,normalize} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {isMainThread} from 'node:worker_threads';
import {identity} from '../../checkout.ts';
import {canonical,digest,id} from '../../contracts.ts';
import {journalGenesis,privateItem,replayJournal} from './journal.ts';
import {binding,blocked,requireBroker} from './plan.ts';
import {recoveryAccess,recoveryKey,type RecoveryInput} from './recovery.ts';
import {receiptPosition} from './receipt-witness.ts';

type Access=Awaited<ReturnType<typeof recoveryAccess>>;
const absent=(path:string)=>!lstatSync(path,{throwIfNoEntry:false});
const magic=Buffer.from('d9d505f920a163d7','hex');
function inspect(path:string,rollback:boolean,copy?:string){
  const file=privateItem(path,false);
  const fd=openSync(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
  let out:number|undefined;
  try{
    function stamp(){
      const s=fstatSync(fd,{bigint:true});
      requireBroker([s.dev,s.ino,s.birthtimeNs].join(':')===file&&privateItem(path,false)===file);
      return [file,s.size,s.ctimeNs,s.mtimeNs].join(':');
    }
    const before=stamp(),size=fstatSync(fd).size,hash=createHash('sha256');
    const bytes=Buffer.alloc(64*1024);
    requireBroker(size>512&&size<128*1024*1024&&readSync(fd,bytes,0,28,0)===28);
    if(rollback){
      // Standalone rollback journals only. Refuse a super-journal pointer:
      // recovery must never consult a path embedded in the journal.
      const pages=bytes.readUInt32BE(16),sector=bytes.readUInt32BE(20),pageSize=bytes.readUInt32BE(24);
      const block=(n:number)=>n>=512&&n<=65536&&!(n&(n-1));
      requireBroker(block(pageSize)&&block(sector)&&pages>0&&pages*pageSize<128*1024*1024&&size>=sector+pageSize+8&&
        bytes.subarray(0,8).equals(magic)&&readSync(fd,bytes,0,8,size-8)===8&&
        !bytes.subarray(0,8).equals(magic));
    }else requireBroker(bytes.subarray(0,16).equals(Buffer.from('SQLite format 3\0'))&&bytes[18]===1&&bytes[19]===1);
    if(copy)out=openSync(copy,constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_WRONLY,0o600);
    for(let offset=0;offset<size;){
      const n=readSync(fd,bytes,0,Math.min(bytes.length,size-offset),offset);
      requireBroker(n>0);
      hash.update(bytes.subarray(0,n));
      if(out!==undefined)requireBroker(writeSync(out,bytes,0,n)===n);
      offset+=n;
    }
    requireBroker(stamp()===before);
    return digest([before,hash.digest('hex')]);
  }finally{closeSync(fd);if(out!==undefined)closeSync(out)}
}

function snapshot(input:RecoveryInput,access:Access,copy?:string){
  const {config,value,authority}=access;
  const {journalPath:path,root,journalId,approvalKey}=config;
  requireBroker(isMainThread&&process.platform==='linux'&&process.geteuid?.()&&id(journalId)&&
    approvalKey instanceof KeyObject&&approvalKey.type==='public'&&approvalKey.asymmetricKeyType==='ed25519'&&
    path.startsWith('/')&&normalize(path)===path&&path!==root&&!path.startsWith(root+'/')&&
    absent(path+'-wal')&&absent(path+'-shm')&&config.exclusive()===true&&
    identity(root)===value.target.rootIdentity&&identity(join(root,'.git'))===value.target.gitIdentity);
  const folder=privateItem(dirname(path),true),file=privateItem(path,false);
  requireBroker(journalGenesis(config,value,folder,file)===input.genesis);
  const position=config.receiptStore&&receiptPosition(config,input.genesis);
  const head=position?.read();
  requireBroker(!head||head.stamp===input.expectedStamp);
  const databasePin=inspect(path,false,copy),rollbackPin=inspect(path+'-journal',true,copy&&copy+'-journal');
  requireBroker(privateItem(dirname(path),true)===folder&&privateItem(path,false)===file&&
    position?.read().witnessDigest===head?.witnessDigest&&
    config.exclusive()===true&&binding(config.current()!)===binding(value));
  return {version:1 as const,purpose:config.boundary==='exclusive-qualification-linux'?
    'rig.qualification-journal.v1' as const:'rig.checkout-journal.v1' as const,action:'journal' as const,
    journalId,genesis:input.genesis,expectedStamp:input.expectedStamp,subject:binding(value),authority,databasePin,rollbackPin,
    ...(head&&{witnessDigest:head.witnessDigest,epoch:head.epoch})};
}

export async function checkoutJournalPermit(input:RecoveryInput){
  try{
    const access=await recoveryAccess(input,'journal');
    const subject=snapshot(input,access),issuedAt=Date.now();
    recoveryKey(access.config,access.value,'journal',issuedAt);
    return {...subject,requestId:randomUUID(),issuedAt,expiresAt:issuedAt+60000};
  }catch{return blocked()}
}

// Let SQLite perform crash recovery on a private copy first. Rebuild the
// signed receipt chain with the ORIGINAL genesis and exact expected head.
function recover(path:string,access:Access,input:RecoveryInput,guard:()=>void,subject:ReturnType<typeof snapshot>,
  verified?:{sequence:number;stamp:string}){
  guard();
  const file=privateItem(path,false),folder=privateItem(dirname(path),true);
  const pair=()=>[path,path+'-journal'].map(item=>{
    const stat=lstatSync(item,{bigint:true});
    return [privateItem(item,false),stat.size,stat.ctimeNs,stat.mtimeNs].join(':');
  }).join('/');
  const before=pair();
  if(verified)requireBroker(inspect(path,false)===subject.databasePin&&inspect(path+'-journal',true)===subject.rollbackPin);
  guard();
  requireBroker(pair()===before&&privateItem(dirname(path),true)===folder);
  requireBroker(absent(path+'-wal')&&absent(path+'-shm'));
  const db=new DatabaseSync(path,{allowExtension:false,enableDoubleQuotedStringLiterals:false});
  let result:{sequence:number;stamp:string};
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA synchronous=EXTRA; BEGIN EXCLUSIVE');
    requireBroker(db.prepare('PRAGMA journal_mode').get()?.journal_mode==='delete');
    const {cursor,latest}=replayJournal(db,access.config,access.value,input.genesis);
    const head=latest.get();
    requireBroker(head?.seq===cursor.sequence&&head.stamp===cursor.stamp);
    if(access.config.receiptStore){
      const witness=receiptPosition(access.config,input.genesis).match(cursor,subject.witnessDigest);
      requireBroker(witness.stamp===input.expectedStamp);
    }else requireBroker(cursor.stamp===input.expectedStamp);
    result={sequence:cursor.sequence,stamp:cursor.stamp};
    requireBroker(!verified||verified.sequence===result.sequence&&verified.stamp===result.stamp);
    guard();
    db.exec('COMMIT');
  }finally{db.close()}
  requireBroker(privateItem(path,false)===file&&privateItem(dirname(path),true)===folder&&
    ['-wal','-shm','-journal'].every(s=>absent(path+s)));
  return result;
}

type Permit=Awaited<ReturnType<typeof checkoutJournalPermit>>;
export async function recoverCheckoutJournal(request:RecoveryInput&{permit:Permit;signature:Buffer}){
  try{
    const {permit:raw,signature,...input}=request;
    const permit=structuredClone(raw),{issuedAt,expiresAt,requestId,...subject}=permit;
    requireBroker(id(requestId)&&Number.isSafeInteger(issuedAt)&&issuedAt>0&&Number.isSafeInteger(expiresAt)&&
      expiresAt===issuedAt+60000&&Buffer.isBuffer(signature)&&signature.length===64);
    const access=await recoveryAccess(input,'journal'),{config,value}=access;
    const key=recoveryKey(config,value,'journal',issuedAt);
    requireBroker(verify(null,Buffer.from(canonical(permit)),key,signature));
    const pin=digest(permit),end=performance.now()+expiresAt-Date.now();
    const position=config.receiptStore&&receiptPosition(config,input.genesis);
    let witness=subject.witnessDigest;
    const guard=()=>requireBroker(Date.now()>=issuedAt&&Date.now()<expiresAt&&performance.now()<end&&
      access.current(pin)===true&&identity(config.root)===value.target.rootIdentity&&
      position?.read().witnessDigest===witness&&
      identity(join(config.root,'.git'))===value.target.gitIdentity&&
      Date.now()>=issuedAt&&Date.now()<expiresAt&&performance.now()<end);
    guard();
    const path=config.journalPath;
    requireBroker(digest(snapshot(input,access))===digest(subject));
    guard();
    const dir=mkdtempSync(join(dirname(path),'.rig-journal-')),identityPin=privateItem(dir,true);
    const copy=join(dir,'copy.sqlite');
    let verified:ReturnType<typeof recover>;
    try{
      requireBroker(digest(snapshot(input,access,copy))===digest(subject)&&privateItem(dir,true)===identityPin);
      verified=recover(copy,access,input,guard,subject);
    }finally{
      requireBroker(privateItem(dir,true)===identityPin);
      for(const item of [copy,copy+'-journal'])if(!absent(item)){
        privateItem(item,false);
        unlinkSync(item);
      }
      rmdirSync(dir);
    }
    recover(path,access,input,guard,subject,verified);
    const {inspectCheckoutHistory}=await import('./history.ts');
    const {version,genesis}=input,expectedStamp=verified.stamp;
    const {root,journalPath,journalId,approvalKey,receiptStore}=config;
    const result=await inspectCheckoutHistory('qualification' in input?{version,qualification:config,expectedStamp,genesis}:
      {version,expectedStamp,genesis,root,journalPath,journalId,approvalKey,receiptStore,recoveryScope:input.recoveryScope,original:value});
    guard();
    if(position)witness=position.settle(result,witness!);
    guard();
    return {...result,journalRecovered:true as const};
  }catch{return blocked()}
}
