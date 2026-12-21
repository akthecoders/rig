import type {DatabaseSync} from 'node:sqlite';
import {lstatSync} from 'node:fs';
import {dirname} from 'node:path';
import {decodeIntegerRecord,digest,id} from '../contracts.ts';
import {ensure,hash,integer,validateLease,type Admission,type Diagnostic,type Review} from './supervisor-policy.ts';

export type Resources={volume?:string;stageId?:string;guestId?:string};
export type Resource=keyof Resources;
export type Outcome='denied'|'completed'|'cancelled'|'timed_out'|'blocked';
export type Exit={startedAt:number;stoppedAt:number;exitCode:number;outputBytes:number;
  outputDigest?:string;diagnostic?:Diagnostic};
export type Receipt={
  version:1;evidence:'synthetic'|'admitted'|'unadmitted';status:Outcome|'needs_reconciliation';
  runId:string;jobDigest:string;requestedAt:number;retryAllowed:false;
  launchRequestedAt?:number;cancelRequestedAt?:number;cleanedAt?:number;
}&Partial<Exit>;
export type Entry={
  review:Review;lease?:Admission;receipt:Receipt;resources:Resources;pending?:Resource;
  inspected?:boolean;decision?:Outcome;pendingExit?:Exit;deadline?:number;
};

export function journal(db:DatabaseSync,synthetic:boolean,inspectOnly=false){
  const table=synthetic?'supervisor_simulation_v1':'supervisor_admitted_v1';
  function durable(){
    ensure(!db.isTransaction);
    if(synthetic)return;
    const file=db.location();
    ensure(file);
    const folder=lstatSync(dirname(file)),stat=lstatSync(file);
    ensure(folder.isDirectory()&&stat.isFile()&&stat.nlink===1&&folder.uid===process.getuid?.()&&
      stat.uid===folder.uid&&(folder.mode&0o077)===0&&(stat.mode&0o077)===0&&
      integer(db.prepare('PRAGMA synchronous').get()?.synchronous,2,3)&&
      ['delete','truncate','persist','wal'].includes(String(db.prepare('PRAGMA journal_mode').get()?.journal_mode)));
  }
  durable();
  if(!inspectOnly)db.exec(`CREATE TABLE IF NOT EXISTS ${table}(
    slot TEXT PRIMARY KEY,run_id TEXT NOT NULL UNIQUE,approval_id TEXT UNIQUE,
    record TEXT NOT NULL,seal TEXT NOT NULL) STRICT`);
  function load(slot:string,jobDigest:string){
    durable();
    const row=db.prepare(`SELECT * FROM ${table} WHERE slot=?`).get(slot);
    if(!row)return;
    ensure(typeof row.record==='string'&&row.record.length<=8192&&digest([table,slot,row.record])===row.seal);
    const entry=decodeIntegerRecord(row.record) as Entry;
    const {receipt,review,lease,resources}=entry;
    ensure(receipt.version===1&&receipt.evidence===(synthetic?'synthetic':lease?'admitted':'unadmitted')&&
      review.slot===slot&&review.jobDigest===jobDigest&&
      receipt.jobDigest===jobDigest&&id(review.runId)===row.run_id&&receipt.runId===review.runId&&
      row.approval_id===(lease?.approvalId??null)&&(!resources.guestId||hash(resources.guestId))&&
      (!resources.stageId||hash(resources.stageId))&&(!resources.volume||resources.volume==='rig-node-'+receipt.runId));
    if(lease)validateLease(lease,review);
    if(entry.deadline!==undefined)ensure(lease&&integer(entry.deadline,review.requestedAt+1,
      Math.min(lease.expiresAt,review.requestedAt+review.maxSeconds*1000)));
    return {entry,seal:row.seal};
  }
  function reserve(review:Review){
    durable();
    const receipt:Receipt={version:1,evidence:synthetic?'synthetic':'unadmitted',status:'needs_reconciliation',runId:review.runId,
      jobDigest:review.jobDigest,requestedAt:review.requestedAt,retryAllowed:false};
    const record=JSON.stringify({review,receipt,resources:{}});
    return db.prepare(`INSERT INTO ${table}(slot,run_id,record,seal) VALUES(?,?,?,?) ON CONFLICT(slot) DO NOTHING`)
      .run(review.slot,review.runId,record,digest([table,review.slot,record])).changes===1;
  }
  function change(r:Review,update:(entry:Entry)=>void){
    const found=load(r.slot,r.jobDigest);
    ensure(found&&found.entry.review.runId===r.runId);
    const {entry,seal}=found;
    ensure(entry.receipt.status==='needs_reconciliation');
    update(entry);
    const record=JSON.stringify(entry);
    ensure(record.length<=8192&&db.prepare(`UPDATE ${table} SET approval_id=?,record=?,seal=? WHERE slot=? AND seal=?`)
      .run(entry.lease?.approvalId??null,record,digest([table,r.slot,record]),r.slot,seal).changes===1);
    return entry;
  }
  function pending(after:number){
    ensure(inspectOnly&&!synthetic&&integer(after));
    durable();
    const rows=db.prepare(`SELECT rowid,slot,json_extract(record,'$.review.jobDigest') AS job FROM ${table}
      WHERE rowid>? AND json_extract(record,'$.receipt.status')='needs_reconciliation' ORDER BY rowid LIMIT 33`).all(after);
    const entries=rows.slice(0,32).map(row=>{
      ensure(hash(row.slot)&&hash(row.job));
      const entry=load(row.slot,row.job)?.entry;
      ensure(entry&&entry.receipt.status==='needs_reconciliation');
      const {review,resources,pending,decision,receipt,lease}=entry;
      return {runId:review.runId,jobDigest:review.jobDigest,requestedAt:review.requestedAt,
        launchRequestedAt:receipt.launchRequestedAt,decision,unconfirmedCreate:pending,
        inventory:{volume:resources.volume,stageId:resources.stageId,guestId:resources.guestId},
        endpoint:lease?.endpoint,runtimeDigest:lease?.runtimeDigest,supervisorDigest:review.supervisorDigest,
        retryAllowed:false};
    });
    return {entries,...(rows.length>32&&{after:Number(rows[31].rowid)})};
  }
  return {get:(slot:string,jobDigest:string)=>load(slot,jobDigest)?.entry,reserve,change,pending};
}
