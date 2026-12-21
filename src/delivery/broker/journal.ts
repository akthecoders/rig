import {verify,type KeyObject} from 'node:crypto';
import {closeSync,constants,fsyncSync,lstatSync,openSync,realpathSync} from 'node:fs';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {canonical,decode,digest,id,only} from '../../contracts.ts';
import {binding,expectedContent,matchesExchange,reconcileCheckout,requireBroker,reviewCheckout,
  type ApprovedCheckout,type CheckoutAction,type CheckoutCheckpoint,type CheckoutObservation,type Orphan,type SealedStage} from './plan.ts';
import {verifyRecovery,type RecoveryAuthorization} from './recovery.ts';
import {receiptPosition,witnessScope,type ReceiptStore} from './receipt-witness.ts';

export type Provision={
  version:1;boundary:'exclusive-disposable-linux'|'exclusive-qualification-linux';
  root:string;journalPath:string;journalId:string;approvalKey:KeyObject;receiptStore?:ReceiptStore;
  // Trusted operator IPC or embedding only. These are live, synchronous
  // attestations, never fields supplied by the requesting agent.
  current():ApprovedCheckout|undefined;
  exclusive():boolean;
};
type Nonce={requestId:string;issuedAt:number;expiresAt:number};
type Cursor={sequence:number;stamp:string;genesis:string;last?:CheckoutCheckpoint;requestId?:string;
  cleanup?:CheckoutObservation};
export type JournalIdentity=Pick<Provision,'boundary'|'root'|'journalId'|'approvalKey'|'journalPath'|'receiptStore'>;
export function proposal(config:JournalIdentity,value:ApprovedCheckout,cursor:Cursor,observed:CheckoutObservation,
  action:CheckoutAction,nonce:Nonce,recovery?:RecoveryAuthorization){
  const {last,stamp}=cursor;
  if(recovery){
    requireBroker(action!=='apply'&&last&&nonce.issuedAt>=recovery.permit.issuedAt&&
      nonce.expiresAt===recovery.permit.expiresAt);
    verifyRecovery(config,value,cursor.genesis,stamp,action,recovery);
  }
  requireBroker(reconcileCheckout(value,observed,last).actions.includes(action));
  const prior=last&&action!=='apply'?{subject:last.subject,observed}:undefined;
  const {plan,patchText}=reviewCheckout(value,observed,action,prior);
  const {deliveryId,revision,proofId,reviewDigest,testsDigest,target,scope}=value;
  const purpose=config.boundary==='exclusive-disposable-linux'?'rig.disposable-checkout.v1' as const:'rig.checkout-qualification.v1' as const;
  const packet={purpose,...plan,...nonce,previous:stamp,...(value.admission&&{admission:value.admission}),...(recovery&&{recovery}),
    journalId:config.journalId,root:config.root,target,scope,deliveryId,revision,proofId,reviewDigest,testsDigest,
    bundleDigest:value.exact.bundleDigest};
  return {packet,patchText};
}
export type CheckoutPacket=ReturnType<typeof proposal>['packet'];
const hash=(text:string)=>typeof text==='string'&&/^[a-f0-9]{64}$/.test(text);
// Only a journalled sibling can be removed. The two sides of the exchange
// must account for both identities and both contents, in either order.
export function cleanupProposal(config:JournalIdentity,value:ApprovedCheckout,cursor:Cursor,
  observed:CheckoutObservation,orphan:Orphan,recovery:RecoveryAuthorization){
  const {last,stamp,genesis}=cursor;
  verifyRecovery(config,value,genesis,stamp,'cleanup',recovery);
  requireBroker(last?.stage&&last.stagedIdentity&&last.remaining.length&&
    !reconcileCheckout(value,observed,last).manual);
  only(orphan,'identity version contentDigest');
  const index=last.remaining[0],prior=last.observed.files[index],current=observed.files[index];
  const exchanged=current.identity===last.stagedIdentity;
  requireBroker(hash(orphan.version)&&(exchanged?
    orphan.identity===prior.identity&&orphan.contentDigest===prior.contentDigest:
    orphan.identity===last.stagedIdentity&&orphan.version===last.stage.version&&orphan.contentDigest===expectedContent(value,last)));
  return {purpose:'rig.checkout-stage-cleanup.v1' as const,version:1 as const,previous:stamp,
    requestId:recovery.permit.requestId,root:config.root,journalId:config.journalId,subject:binding(value),
    recovery,observed,stage:last.stage,orphan,exchanged,index};
}
export type CleanupPacket=ReturnType<typeof cleanupProposal>;
type Receipt={tag:'review';packet:CheckoutPacket;signature:string}|
  {tag:'stage';identity:string;stage?:SealedStage}|{tag:'observed';observation:CheckoutObservation}|
  {tag:'cleanup';packet:CleanupPacket;signature:string}|{tag:'cleaned'};

function advance(config:JournalIdentity,value:ApprovedCheckout,cursor:Cursor,event:Receipt):Cursor{
  const {genesis}=cursor,sequence=cursor.sequence+1,stamp=digest([sequence,cursor.stamp,event]);
  requireBroker(sequence<=2048);
  if(event.tag==='review'){
    const {packet,signature}=event;
    const {observed,action,requestId,issuedAt,expiresAt}=packet;
    requireBroker(Number.isSafeInteger(issuedAt)&&issuedAt>0&&Number.isSafeInteger(expiresAt)&&expiresAt>issuedAt&&
      expiresAt===Math.min(issuedAt+60000,packet.recovery?.permit.expiresAt??value.admission?.expiresAt??Infinity)&&
      id(requestId)&&typeof signature==='string'&&/^[A-Za-z0-9+/]{86}==$/.test(signature));
    const fresh=proposal(config,value,cursor,observed,action,{requestId,issuedAt,expiresAt},packet.recovery).packet;
    requireBroker(canonical(fresh)===canonical(packet)&&
      verify(null,Buffer.from(canonical(fresh)),config.approvalKey,Buffer.from(signature,'base64')));
    requireBroker(sequence+2*fresh.changes.length<=2048);
    return {genesis,sequence,stamp,requestId,last:{action,subject:fresh.subject,observed:fresh.observed,
      remaining:fresh.changes.map(c=>c.index)}};
  }
  const {last,requestId}=cursor;
  requireBroker(last&&last.remaining.length);
  if(event.tag==='cleanup'){
    const {packet,signature}=event;
    const fresh=cleanupProposal(config,value,cursor,packet.observed,packet.orphan,packet.recovery);
    requireBroker(sequence<2048&&canonical(fresh)===canonical(packet)&&typeof signature==='string'&&
      /^[A-Za-z0-9+/]{86}==$/.test(signature)&&verify(null,Buffer.from(canonical(fresh)),config.approvalKey,Buffer.from(signature,'base64')));
    return {genesis,sequence,stamp,requestId:packet.requestId,last,cleanup:packet.observed};
  }
  if(event.tag==='cleaned'){
    requireBroker(cursor.cleanup&&last.stage&&last.stagedIdentity);
    const observed=cursor.cleanup,exchanged=observed.files[last.remaining[0]].identity===last.stagedIdentity;
    return {genesis,sequence,stamp,requestId,last:{action:last.action,subject:last.subject,observed,
      remaining:exchanged?last.remaining.slice(1):last.remaining}};
  }
  requireBroker(!cursor.cleanup);
  if(event.tag==='stage'){
    requireBroker(!last.stagedIdentity&&typeof event.identity==='string'&&/^[a-f0-9]{64}$/.test(event.identity)&&
      !last.observed.files.some(f=>f.identity===event.identity));
    const {stage}=event;
    if(stage!==undefined){
      only(stage,'leaf parent version');
      requireBroker(stage.leaf==='.rig-broker-'+id(requestId)&&hash(stage.parent)&&hash(stage.version));
    }
    return {genesis,sequence,stamp,requestId,last:{...last,stagedIdentity:event.identity,...(stage&&{stage})}};
  }
  requireBroker(event.tag==='observed'&&last.stagedIdentity&&
    matchesExchange(last.observed,event.observation,last.remaining[0],last.stagedIdentity,expectedContent(value,last)));
  return {genesis,sequence,stamp,requestId,last:{subject:last.subject,action:last.action,
    observed:event.observation,remaining:last.remaining.slice(1)}};
}

const schema='CREATE TABLE receipts(seq INTEGER PRIMARY KEY,body TEXT NOT NULL,stamp TEXT NOT NULL) STRICT';
const fileOptions=constants.O_NOFOLLOW;
export function privateItem(path:string,directory:boolean){
  const stat=lstatSync(path,{bigint:true});
  requireBroker(realpathSync(path)===path&&Number(stat.uid)===process.geteuid!()&&
    (directory?stat.isDirectory()&&(stat.mode&0o7777n)===0o700n:
      stat.isFile()&&stat.nlink===1n&&(stat.mode&0o7777n)===0o600n&&stat.size<128n*1024n*1024n));
  return [stat.dev,stat.ino,stat.birthtimeNs].join(':');
}

export function journalGenesis(config:JournalIdentity,value:ApprovedCheckout,folder:string,file:string){
  const legacy=digest(['rig.checkout-journal.v1',config.boundary,config.journalId,config.root,folder,file,binding(value),
    config.approvalKey.export({type:'spki',format:'pem'})]);
  return config.receiptStore?digest(['rig.checkout-journal.v2',legacy,witnessScope(config)]):legacy;
}

// The same signed predecessor and exchange checks apply to a live broker
// and an expired installation's history. No receipt is a renewal.
export function replayJournal(db:DatabaseSync,config:JournalIdentity,value:ApprovedCheckout,genesis:string){
  const objects=db.prepare('SELECT sql FROM sqlite_schema LIMIT 2').all();
  requireBroker(objects.length===1&&objects[0].sql===schema&&db.prepare('PRAGMA quick_check').get()?.quick_check==='ok');
  const latest=db.prepare('SELECT seq,stamp FROM receipts ORDER BY seq DESC LIMIT 1');
  let cursor:Cursor={genesis,sequence:0,stamp:genesis};
  const requests=new Set<string>();
  requireBroker(db.prepare('SELECT stamp FROM receipts WHERE seq=0 AND body=?').get('{}')?.stamp===genesis);
  const read=db.prepare('SELECT seq,body,stamp FROM receipts WHERE seq<>0 ORDER BY seq LIMIT 2049');
  for(const {seq,body,stamp} of read.iterate()){
    requireBroker(seq===cursor.sequence+1&&typeof body==='string'&&body.length<=50000);
    const event=decode(body) as Receipt;
    requireBroker(canonical(event)===body);
    const next=advance(config,value,cursor,event);
    requireBroker(next.stamp===stamp);
    if(event.tag==='review'||event.tag==='cleanup'){
      requireBroker(!requests.has(event.packet.requestId));
      requests.add(event.packet.requestId);
    }
    cursor=next;
  }
  return {cursor,requests,latest};
}

// An independently provisioned private volume, never in the checkout.
// Missing journals are an error on restart. Initial creation is a separate
// operator action. Do not restore either half from a backup in isolation.
export function journal(config:Provision,value:ApprovedCheckout,create=false){
  const {journalPath:path,journalId}=config,dir=dirname(path);
  requireBroker(config.receiptStore||config.boundary==='exclusive-qualification-linux');
  requireBroker(path.startsWith('/')&&path!==config.root&&!path.startsWith(config.root+'/')&&id(journalId));
  const folder=privateItem(dir,true);
  if(create)closeSync(openSync(path,fileOptions|constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY,0o600));
  const file=privateItem(path,false);
  function guard(){
    requireBroker(privateItem(dir,true)===folder&&privateItem(path,false)===file);
    for(const suffix of ['-shm','-wal','-journal']){
      if(lstatSync(path+suffix,{throwIfNoEntry:false})){
        requireBroker(suffix==='-journal');
        privateItem(path+suffix,false);
      }
    }
  }
  // A pre-existing rollback journal belongs to a separate signed recovery.
  // A normal broker may see only its own in-flight transaction below.
  requireBroker(!lstatSync(path+'-journal',{throwIfNoEntry:false}));
  guard();
  const genesis=journalGenesis(config,value,folder,file);
  const position=config.receiptStore&&receiptPosition(config,genesis);
  const db=new DatabaseSync(path,{enableDoubleQuotedStringLiterals:false,allowExtension:false});
  try{
    db.exec('PRAGMA trusted_schema=OFF;PRAGMA synchronous=EXTRA');
    requireBroker(db.prepare('PRAGMA journal_mode').get()?.journal_mode==='delete');
    if(create){
      db.exec(schema);
      db.prepare('INSERT INTO receipts VALUES(0,?,?)').run('{}',genesis);
      const fd=openSync(dir,fileOptions|constants.O_DIRECTORY|constants.O_RDONLY);
      try{fsyncSync(fd)}finally{closeSync(fd)}
      position?.create();
    }
    const {cursor:initial,requests,latest}=replayJournal(db,config,value,genesis);
    let cursor=initial;
    let pin=position?.match(cursor).witnessDigest;
    function current(){
      guard();
      const head=latest.get();
      requireBroker(head?.seq===cursor.sequence&&head.stamp===cursor.stamp);
      position?.match(cursor,pin);
      return cursor;
    }
    current();
    function append(event:Receipt){
      const next=advance(config,value,current(),event),body=canonical(event);
      requireBroker(body.length<=50000&&(!('packet' in event)||!requests.has(event.packet.requestId)));
      if(position)pin=position.reserve(cursor,next,pin!);
      db.exec('BEGIN IMMEDIATE');
      try{
        current();
        requireBroker(db.prepare('INSERT INTO receipts VALUES(?,?,?)').run(next.sequence,body,next.stamp).changes===1);
        db.exec('COMMIT');
      }catch(error){
        if(db.isTransaction)db.exec('ROLLBACK');
        throw error;
      }
      guard();
      const row=db.prepare('SELECT seq,body,stamp FROM receipts ORDER BY seq DESC LIMIT 1').get();
      requireBroker(row?.seq===next.sequence&&row.body===body&&row.stamp===next.stamp);
      if(position)pin=position.settle(next,pin!);
      cursor=next;
      if('packet' in event)requests.add(event.packet.requestId);
      return current();
    }
    return {current,append,positionPin:()=>pin,close:()=>db.close()};
  }catch(error){db.close();throw error}
}
