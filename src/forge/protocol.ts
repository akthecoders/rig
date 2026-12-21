import {lstatSync} from 'node:fs';
import {dirname} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import {digest,id,only,type Data} from '../contracts.ts';
import {hex,instant,publicationText,requireForge,type ForgeSource} from './basis.ts';

export type Offer={providerId:string;reviewId:string;expiresAt:number;sourceStamp:string};
export type Publication=Offer&{
  version:1;operationKey:string;targetDigest:string;requestDigest:string;bundleDigest:string;
  patchSha256:string;proofDigest:string;title:string;body:string;reviewDigest:string;
};
export type Authorization={approvalId:string;operationKey:string;reviewDigest:string;expiresAt:number};
export type Commit={
  providerId:string;operationKey:string;reviewDigest:string;requestDigest:string;targetDigest:string;
  receiptId:string;recordId:string;pullRequestId:string;createdAt:number;
};
export type Receipt=Commit&{responseDigest:string};
export type History={version:1;providerId:string;operationKey:string;provider?:Receipt;witness?:Receipt};

// A future operator-controlled Git host would have to supply these
// semantics atomically at the destination. A plain GitHub create endpoint
// does not establish them. No product request chooses the transport.
export type OperatorForgeTransport={
  readonly providerId:string;
  readTrackedRefs(signal:AbortSignal):Promise<Offer&{source:ForgeSource}>;
  conditionalCreate(request:Publication,signal:AbortSignal):Promise<History>;
  readReceiptHistory(operationKey:string,signal:AbortSignal):Promise<History>;
};

export function reviewPin(fields:Omit<Publication,'reviewDigest'>){
  return digest(['rig.controlled-publication.v1',fields]);
}
export function validatePublication(row:Publication){
  only(row,'version providerId operationKey targetDigest requestDigest bundleDigest patchSha256 proofDigest title body reviewId expiresAt sourceStamp reviewDigest');
  const {reviewDigest,...rest}=row;
  requireForge(row.version===1&&id(row.providerId)&&id(row.reviewId)&&instant(row.expiresAt)&&
    [row.operationKey,row.targetDigest,row.requestDigest,row.bundleDigest,row.patchSha256,row.proofDigest,row.sourceStamp].every(hex)&&
    row.requestDigest===digest(['delivery.review-request.v2',row.targetDigest,row.bundleDigest,publicationText(row.title,row.body)])&&
    reviewDigest===reviewPin(rest));
}
export const responsePin=(commit:Commit)=>digest(['rig.controlled-pull.v1',commit]);
export function verifyReceipt(value:Data){
  only(value,'providerId operationKey reviewDigest requestDigest targetDigest receiptId recordId pullRequestId createdAt responseDigest');
  const {responseDigest,...commit}=value;
  requireForge(id(value.providerId)&&id(value.recordId)&&id(value.receiptId)&&
    instant(value.createdAt)&&typeof value.pullRequestId==='string'&&/^[1-9]\d{0,15}$/.test(value.pullRequestId)&&
    Number.isSafeInteger(Number(value.pullRequestId))&&
    [value.operationKey,value.reviewDigest,value.requestDigest,value.targetDigest].every(hex)&&
    responseDigest===responsePin(commit as Commit));
  return value as Receipt;
}
export function durable(db:DatabaseSync){
  const file=db.location();
  requireForge(file&&!db.isTransaction);
  const stat=lstatSync(file,{bigint:true});
  const parent=lstatSync(dirname(file),{bigint:true});
  const sync=db.prepare('PRAGMA synchronous').get()?.synchronous;
  requireForge(stat.isFile()&&stat.nlink===1n&&stat.uid===BigInt(process.getuid?.()??-1)&&
    ((stat.mode&0o077n)===0n||parent.isDirectory()&&parent.uid===stat.uid&&(parent.mode&0o077n)===0n)&&
    (sync===2||sync===3)&&['delete','persist','truncate','wal'].includes(String(db.prepare('PRAGMA journal_mode').get()?.journal_mode)));
  return String(stat.dev)+':'+String(stat.ino);
}
export function atomic<T>(db:DatabaseSync,body:()=>T){
  durable(db);
  db.exec('BEGIN IMMEDIATE');
  try{
    const result=body();
    db.exec('COMMIT');
    return result;
  }catch(error){
    if(db.isTransaction)db.exec('ROLLBACK');
    throw error;
  }
}
