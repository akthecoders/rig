import type {DatabaseSync} from 'node:sqlite';
import {decode,id,isRecord,stale,type Data} from './contracts.ts';

// The witness may already cover a reservation when an asynchronous read
// completes or a setting is recovered. Never replace a witnessed row.
// Public request IDs must be UUIDs, so this key cannot alias a caller's ID.
const prefix='resolution:v1:',operation='internal.resolution.v1';
export const receiptResolutionSchema=`CREATE TRIGGER receipt_resolution_v1 BEFORE INSERT ON local_receipts
WHEN NEW.request_id GLOB '${prefix}*' OR NEW.operation='${operation}'
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM local_receipts AS original
    WHERE NEW.operation='${operation}' AND original.principal=NEW.principal
      AND NEW.request_id GLOB '${prefix}*' AND length(original.request_id)=36
      AND original.request_id=substr(NEW.request_id,${prefix.length+1})
      AND original.project_id IS NEW.project_id
      AND json_extract(NEW.result,'$.version')=1 AND json_type(NEW.result,'$.receipt')='object'
      AND json_extract(NEW.result,'$.operation')=original.operation
      AND json_extract(NEW.result,'$.reservation')=original.hash
      AND (original.hash GLOB 'reserved:*' OR original.hash='settings:'||NEW.hash)
      AND ((length(NEW.hash)=64 AND NEW.hash NOT GLOB '*[^0-9a-f]*')
        OR (NEW.hash='cancelled' AND original.hash GLOB 'reserved:*'))
      AND NOT EXISTS (SELECT 1 FROM local_receipts prior
        WHERE prior.principal=NEW.principal AND prior.request_id=NEW.request_id)
  ) THEN RAISE(ABORT,'Unmatched receipt resolution') END;
END;`;

function matches(reservation:string,hash:string){
  return reservation.startsWith('reserved:')&&hash==='cancelled'||
    /^[a-f0-9]{64}$/.test(hash)&&(reservation.startsWith('reserved:')||reservation==='settings:'+hash);
}

export function localReceiptStore(db:DatabaseSync,principal:string){
  const get=db.prepare('SELECT * FROM local_receipts WHERE principal=? AND request_id=?');
  function status(key:string):Data|undefined{
    const row=get.get(principal,id(key)),terminal=get.get(principal,prefix+key);
    if(!terminal)return row;
    if(!row||terminal.operation!==operation||terminal.project_id!==row.project_id||
        !matches(String(row.hash),String(terminal.hash)))stale();
    const resolution=decode(String(terminal.result));
    if(resolution.version!==1||resolution.operation!==row.operation||resolution.reservation!==row.hash||
        !isRecord(resolution.receipt)||terminal.hash==='cancelled'&&Object.keys(resolution.receipt).length)stale();
    return {...row,hash:terminal.hash,result:JSON.stringify(resolution.receipt)};
  }
  function settle(key:string,reservation:string,hash:string,receipt:Data){
    const row=status(key);
    if(!row||row.hash!==reservation||!matches(reservation,hash)||!isRecord(receipt)||
        hash==='cancelled'&&Object.keys(receipt).length)stale();
    const result=JSON.stringify({version:1,operation:row.operation,reservation,receipt});
    db.prepare('INSERT INTO local_receipts VALUES(?,?,?,?,?,?,?)')
      .run(principal,prefix+key,row.project_id,operation,hash,result,Date.now());
  }
  return {status,settle};
}
