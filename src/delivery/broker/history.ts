// Private operator history, including after the original admission expires.
// The original pins come from the operator's separate provisioning record.
// Only the dispatcher's live scope can authorize a non-fixture read.
import {KeyObject} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,openSync,readSync} from 'node:fs';
import {dirname,normalize} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {isMainThread} from 'node:worker_threads';
import {digest,id,only} from '../../contracts.ts';
import {journalGenesis,privateItem,replayJournal,type JournalIdentity,type Provision} from './journal.ts';
import {approved,binding,blocked,classifyCheckout,requireBroker,type ApprovedCheckout} from './plan.ts';
import {isQualification} from './qualification.ts';
import {receiptPosition,type ReceiptStore} from './receipt-witness.ts';

type RecoveryScope={
  scope:readonly string[];deliveryId:string;authority:string;
  checkoutGeneration:string;checkoutIdentity:string;gitIdentity:string;checkoutRoot:string;
};
export type CheckoutHistoryInput={version:1;expectedStamp?:string}&(
  {qualification:Provision;genesis?:string}|
  {root:string;journalPath:string;journalId:string;genesis:string;approvalKey:KeyObject;
    original:ApprovedCheckout;recoveryScope:()=>RecoveryScope;receiptStore?:ReceiptStore}
);
type ProvisionRead={version:1;genesis?:never;expectedStamp?:never}&(
  {qualification:Provision}|Omit<Extract<CheckoutHistoryInput,{root:string}>,'expectedStamp'|'genesis'>
);
const hash=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const absolute=(path:string)=>typeof path==='string'&&path.isWellFormed()&&path.startsWith('/')&&
  !path.endsWith('/')&&normalize(path)===path&&!/[\p{Cc}\p{Cf}]/u.test(path);

function identify(config:JournalIdentity,value:ApprovedCheckout,pin?:string){
  const {root,journalPath:path,journalId,approvalKey}=config,dir=dirname(path);
  requireBroker(absolute(root)&&absolute(path)&&path!==root&&!path.startsWith(root+'/')&&id(journalId)&&
    approvalKey instanceof KeyObject&&approvalKey.type==='public'&&approvalKey.asymmetricKeyType==='ed25519');
  const folder=privateItem(dir,true),file=privateItem(path,false);
  // Pre-witness receipts remain readable only at the exact historical
  // genesis. This never enables new appends or grants recovery authority.
  if(pin&&config.receiptStore&&journalGenesis({...config,receiptStore:undefined},value,folder,file)===pin)
    return {folder,file,genesis:pin,position:undefined};
  const genesis=journalGenesis(config,value,folder,file);
  requireBroker(pin===undefined||genesis===pin);
  return {folder,file,genesis,position:config.receiptStore&&receiptPosition(config,genesis)};
}
function inspect(config:JournalIdentity,value:ApprovedCheckout,expectedStamp?:string,pin?:string){
  const {journalPath:path}=config,dir=dirname(path);
  const {folder,file,genesis,position}=identify(config,value,pin);
  const witness=position?.read().witnessDigest;
  // An inspection cannot repair a hot journal or create WAL sidecars.
  // Check the file format before SQLite sees the file and reject movement.
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    function guard(){
      const stat=fstatSync(fd,{bigint:true});
      requireBroker([stat.dev,stat.ino,stat.birthtimeNs].join(':')===file&&
        privateItem(dir,true)===folder&&privateItem(path,false)===file);
      for(const suffix of ['-journal','-shm','-wal']){
        requireBroker(!lstatSync(path+suffix,{throwIfNoEntry:false}));
      }
      return [stat.size,stat.ctimeNs,stat.mtimeNs].join(':');
    }
    const before=guard(),header=Buffer.alloc(20);
    requireBroker(readSync(fd,header,0,20,0)===20&&header.subarray(0,16).equals(Buffer.from('SQLite format 3\0'))&&
      header[18]===1&&header[19]===1&&guard()===before);
    const db=new DatabaseSync(path,{readOnly:true,allowExtension:false,enableDoubleQuotedStringLiterals:false});
    try{
      db.exec('PRAGMA query_only=ON;PRAGMA trusted_schema=OFF;PRAGMA temp_store=MEMORY;BEGIN');
      requireBroker(db.prepare('PRAGMA journal_mode').get()?.journal_mode==='delete');
      const {cursor,latest}=replayJournal(db,config,value,genesis);
      const {sequence,stamp,requestId,last}=cursor,head=latest.get();
      requireBroker(head?.seq===sequence&&head.stamp===stamp&&(expectedStamp===undefined||stamp===expectedStamp));
      position?.match(cursor,witness);
      const recordedState=last&&classifyCheckout(value,last.observed).state;
      requireBroker(recordedState!=='conflict');
      return {sequence,stamp,...(last&&{requestId,action:last.action,recordedState}),
        remaining:last?.remaining.length??0,staged:!!last?.stagedIdentity};
    }finally{
      db.close();
      requireBroker(guard()===before);
    }
  }finally{closeSync(fd)}
}

// A signed intent authenticates the predecessor and the proposed changes.
// Later observations still need a separate head witness to detect rollback.
async function authorizedRead<T>(input:CheckoutHistoryInput|ProvisionRead,
  inspect:(config:JournalIdentity,value:ApprovedCheckout,expectedStamp?:string,genesis?:string)=>T,initial=false){
  try{
    requireBroker(isMainThread&&process.platform==='linux'&&process.geteuid?.()&&input?.version===1);
    const {expectedStamp}=input;
    requireBroker(initial?expectedStamp===undefined&&input.genesis===undefined:expectedStamp===undefined||hash(expectedStamp));
    let history:T,evidence:'qualification'|'admitted';
    if('qualification' in input){
      only(input,'version expectedStamp qualification genesis');
      const config=input.qualification;
      requireBroker(isQualification(config)&&config.version===1&&config.boundary==='exclusive-qualification-linux'&&
        config.exclusive()===true);
      const value=approved(structuredClone(config.current()));
      requireBroker(value.admission===undefined);
      history=inspect(config,value,expectedStamp,input.genesis);
      requireBroker(config.exclusive()===true&&binding(approved(structuredClone(config.current())))===binding(value));
      evidence='qualification';
    }else{
      only(input,'version expectedStamp root journalPath journalId approvalKey genesis original recoveryScope receiptStore');
      const {root,journalPath,journalId,approvalKey,genesis,recoveryScope,receiptStore}=input;
      const value=approved(structuredClone(input.original));
      requireBroker(value.admission&&(initial||hash(genesis)));
      const {isOperatorRecovery}=await import('../../rpc.ts');
      requireBroker(isOperatorRecovery(recoveryScope));
      function authorize(){
        const current=recoveryScope(),{target}=value;
        requireBroker(hash(current.authority)&&current.deliveryId===value.deliveryId&&
          digest(current.scope)===digest(value.scope)&&current.checkoutRoot===root&&
          current.checkoutGeneration===target.checkoutGeneration&&current.checkoutIdentity===target.rootIdentity&&
          current.gitIdentity===target.gitIdentity);
        return current.authority;
      }
      const authority=authorize();
      history=inspect({root,journalPath,journalId,approvalKey,receiptStore,boundary:'exclusive-disposable-linux'},value,expectedStamp,genesis);
      requireBroker(authorize()===authority);
      evidence='admitted';
    }
    return {version:1 as const,evidence,...history,actions:[] as never[],applicationAllowed:false as const,executionAllowed:false as const};
  }catch{return blocked()}
}

// A caller who retained the original approval before provisioning may
// lose the reply containing its genesis. Recompute it only on an untouched,
// independently witnessed pair. Any reserved or attempted step needs the
// usual receipt chain and signed recovery instead.
export function inspectCheckoutProvision(input:ProvisionRead){
  return authorizedRead(input,(config,value)=>{
    const {position,genesis}=identify(config,value);
    requireBroker(position);
    const prior=position.read();
    requireBroker(prior.epoch===0&&prior.sequence===0&&!prior.proposed&&prior.stamp===genesis);
    const result=inspect(config,value,genesis,genesis);
    requireBroker(result.sequence===0&&result.stamp===genesis&&
      position.read().witnessDigest===prior.witnessDigest);
    return {journalId:config.journalId,genesis,sequence:0 as const,status:'provision_receipt' as const};
  },true);
}

export async function inspectCheckoutHistory(input:CheckoutHistoryInput){
  const witnessed=input?.expectedStamp!==undefined;
  const result=await authorizedRead(input,inspect);
  return {...result,status:'history_only' as const,
    witness:witnessed?'matched' as const:'unwitnessed' as const};
}

// Does not open SQLite or a checkout volume. Even if a rollback sidecar
// exists, the operator can obtain the last independently committed pin.
// The proposed stamp is deliberately not returned as a second choice.
export function inspectCheckoutPosition(input:CheckoutHistoryInput){
  return authorizedRead(input,(config,value,expectedStamp,genesis)=>{
    requireBroker(expectedStamp===undefined&&hash(genesis));
    const {position,folder,file}=identify(config,value,genesis);
    requireBroker(position);
    const {sequence,stamp,epoch,witnessDigest,proposed}=position.read();
    requireBroker(privateItem(dirname(config.journalPath),true)===folder&&privateItem(config.journalPath,false)===file&&
      position.read().witnessDigest===witnessDigest);
    return {status:'receipt_position' as const,sequence,stamp,epoch,witnessDigest,
      phase:proposed?'pending' as const:'stable' as const};
  });
}
