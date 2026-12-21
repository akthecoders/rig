import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {decodeIntegerRecord,digest,id,only} from '../contracts.ts';
import {inspectSource,instant,requireForge,type ForgeSource} from './basis.ts';
import {atomic,durable,responsePin,validatePublication,verifyReceipt,type Authorization,type History,
  type Offer,type Publication} from './protocol.ts';

export type ForgeConfig={
  db:DatabaseSync;ledger:DatabaseSync;expiresAt:number;
  read:()=>ForgeSource;
  authorized:(kind:'read'|'status'|'submit',operationKey?:string)=>boolean;
  approve:(request:Publication)=>Authorization|undefined;
};
type Pending={offer:Offer;observedAt:number;started:number;until:number};

function bind(db:DatabaseSync,ledger:DatabaseSync){
  requireForge(durable(db)!==durable(ledger));
  db.exec(`CREATE TABLE IF NOT EXISTS forge_host_v1(id TEXT PRIMARY KEY) STRICT;
    CREATE TABLE IF NOT EXISTS forge_pull_v1(
      number INTEGER PRIMARY KEY AUTOINCREMENT,operation TEXT NOT NULL UNIQUE,pair TEXT NOT NULL UNIQUE,
      destination TEXT NOT NULL,publication TEXT NOT NULL,receipt TEXT) STRICT`);
  ledger.exec(`CREATE TABLE IF NOT EXISTS forge_witness_v1(id TEXT PRIMARY KEY) STRICT;
    CREATE TABLE IF NOT EXISTS forge_intent_v1(
      operation TEXT PRIMARY KEY,pair TEXT NOT NULL UNIQUE,approval TEXT NOT NULL UNIQUE,
      review TEXT NOT NULL,request TEXT NOT NULL,recorded INTEGER NOT NULL,receipt TEXT) STRICT`);
  // Losing either side may not silently initialize a new authority for
  // the surviving service, including an interrupted first installation.
  return atomic(db,()=>atomic(ledger,()=>{
    const hosts=db.prepare('SELECT id FROM forge_host_v1').all();
    const witnesses=ledger.prepare('SELECT id FROM forge_witness_v1').all();
    if(!hosts.length&&!witnesses.length){
      requireForge(!db.prepare('SELECT 1 FROM forge_pull_v1 LIMIT 1').get()&&
        !ledger.prepare('SELECT 1 FROM forge_intent_v1 LIMIT 1').get());
      const key=randomUUID();
      db.prepare('INSERT INTO forge_host_v1 VALUES(?)').run(key);
      ledger.prepare('INSERT INTO forge_witness_v1 VALUES(?)').run(key);
      return key;
    }
    requireForge(hosts.length===1&&witnesses.length===1&&hosts[0].id===witnesses[0].id);
    return id(hosts[0].id);
  }));
}

// A local provider record and a separate permanent intent. There are no
// upstream calls, pushes, branches, merges or automatic retries.
export function forgeService(options:ForgeConfig){
  const {db,ledger,authorized,approve,read,expiresAt}=options;
  const start=Date.now(),until=performance.now()+expiresAt-start;
  requireForge(instant(expiresAt)&&expiresAt>start&&expiresAt-start<=900000);
  const providerId=bind(db,ledger);
  const pending=new Map<string,Pending>();
  function check(kind:'read'|'status'|'submit',operation?:string){
    requireForge(authorized(kind,operation)===true&&Date.now()>=start&&Date.now()<expiresAt&&performance.now()<until);
  }
  function observe(){
    const source=structuredClone(read());
    const state=inspectSource(source);
    requireForge(source.observedAt<=Date.now()&&Date.now()<source.observedAt+60000);
    return {source,...state};
  }
  function refs(){
    check('read');
    const {source,stamp}=observe();
    check('read');
    const started=Date.now();
    for(const [key,p] of pending)if(p.offer.expiresAt<=started||performance.now()>=p.until)pending.delete(key);
    requireForge(pending.size<64);
    const offer:Offer={providerId,sourceStamp:stamp,reviewId:randomUUID(),
      expiresAt:Math.min(started+60000,source.observedAt+60000,expiresAt)};
    pending.set(offer.reviewId,{offer,observedAt:source.observedAt,started,until:performance.now()+(offer.expiresAt-started)});
    return {...offer,source};
  }
  function history(operationKey:string):History{
    check('status',operationKey);
    const record=db.prepare('SELECT * FROM forge_pull_v1 WHERE operation=?').get(operationKey);
    const entry=ledger.prepare('SELECT * FROM forge_intent_v1 WHERE operation=?').get(operationKey);
    const result:History={version:1,providerId,operationKey};
    if(record){
      const receipt=verifyReceipt(decodeIntegerRecord(String(record.receipt)));
      const request=decodeIntegerRecord(String(record.publication)) as Publication;
      validatePublication(request);
      requireForge(request.providerId===providerId&&request.operationKey===operationKey&&
        receipt.pullRequestId===String(record.number)&&receipt.requestDigest===request.requestDigest&&
        receipt.reviewDigest===request.reviewDigest&&receipt.targetDigest===digest(decodeIntegerRecord(String(record.destination)))&&
        receipt.targetDigest===request.targetDigest);
      result.provider=receipt;
    }
    if(entry?.receipt){
      const receipt=verifyReceipt(decodeIntegerRecord(String(entry.receipt)));
      requireForge(entry.review===receipt.reviewDigest&&entry.request===receipt.requestDigest&&
        typeof entry.recorded==='number'&&entry.recorded<=receipt.createdAt);
      result.witness=receipt;
    }
    for(const row of [result.provider,result.witness])if(row)
      requireForge(row.providerId===providerId&&row.operationKey===operationKey);
    check('status',operationKey);
    return result;
  }
  function submit(request:Publication){
    validatePublication(request);
    const {operationKey,reviewId,reviewDigest,requestDigest,targetDigest}=request;
    const selected=pending.get(reviewId);
    pending.delete(reviewId);
    requireForge(selected&&request.providerId===providerId&&request.sourceStamp===selected.offer.sourceStamp&&
      request.expiresAt===selected.offer.expiresAt);
    const live=()=>{
      check('submit',operationKey);
      requireForge(Date.now()>=selected.started&&Date.now()<request.expiresAt&&performance.now()<selected.until);
    };
    live();
    const grant=structuredClone(approve(structuredClone(request)));
    requireForge(grant);
    only(grant,'approvalId operationKey reviewDigest expiresAt');
    requireForge(id(grant.approvalId)&&grant.operationKey===operationKey&&grant.reviewDigest===reviewDigest&&
      instant(grant.expiresAt)&&grant.expiresAt<=request.expiresAt);
    let lastObservation=selected.observedAt;
    const eligible=()=>{
      const row=observe();
      live();
      requireForge(grant.expiresAt>Date.now()&&row.passed&&row.stamp===request.sourceStamp&&
        row.source.observedAt>=lastObservation&&digest(row.source.target)===targetDigest);
      lastObservation=row.source.observedAt;
      return row;
    };
    const {pair}=eligible();
    // One approved branch pair, even across aliases or changed local
    // revisions. First persist the hold where restoring an older provider
    // image cannot lose it. No incomplete operation can be retried.
    atomic(ledger,()=>{
      live();
      requireForge(Date.now()<grant.expiresAt);
      ledger.prepare('INSERT INTO forge_intent_v1 VALUES(?,?,?,?,?,?,NULL)')
        .run(operationKey,pair,grant.approvalId,reviewDigest,requestDigest,Date.now());
    });
    const receipt=atomic(db,()=>{
      const {source}=eligible();
      const inserted=db.prepare('INSERT INTO forge_pull_v1(operation,pair,destination,publication) VALUES(?,?,?,?)')
        .run(operationKey,pair,JSON.stringify(source.target),JSON.stringify(request));
      const commit={providerId,operationKey,reviewDigest,requestDigest,targetDigest,receiptId:randomUUID(),
        recordId:randomUUID(),pullRequestId:String(inserted.lastInsertRowid),createdAt:Date.now()};
      const receipt={...commit,responseDigest:responsePin(commit)};
      requireForge(db.prepare('UPDATE forge_pull_v1 SET receipt=? WHERE number=? AND receipt IS NULL')
        .run(JSON.stringify(receipt),inserted.lastInsertRowid).changes===1);
      // No asynchronous gap between the final trusted ref/CI read and
      // commit. The controlled bare fixture must be quiescent here.
      eligible();
      return receipt;
    });
    atomic(ledger,()=>{
      requireForge(ledger.prepare('UPDATE forge_intent_v1 SET receipt=? WHERE operation=? AND review=? AND receipt IS NULL')
        .run(JSON.stringify(receipt),operationKey,reviewDigest).changes===1);
    });
    return history(operationKey);
  }
  return {providerId,refs,submit,history};
}
