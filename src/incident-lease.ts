import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {decode,digest,fail,type Data} from './contracts.ts';

export const incidentLeaseSchema=`CREATE TABLE private_monitoring_lease(
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),holder TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,binding TEXT NOT NULL,
  config TEXT NOT NULL CHECK(json_valid(config)),started INTEGER NOT NULL,tick INTEGER NOT NULL,
  expires INTEGER NOT NULL,event_limit INTEGER NOT NULL CHECK(event_limit BETWEEN 1 AND 1000),
  admitted INTEGER NOT NULL CHECK(admitted BETWEEN 0 AND event_limit),
  failures INTEGER NOT NULL CHECK(failures BETWEEN 0 AND 4),next_poll INTEGER NOT NULL
) STRICT;
-- These small internal fences participate in the independent receipt witness.
-- Restoring an older workspace cannot resurrect an acknowledged cancellation
-- or refund an acknowledged observation from the original admission budget.
CREATE TRIGGER monitoring_lease_revoked AFTER DELETE ON private_monitoring_lease BEGIN
  INSERT INTO local_receipts(principal,request_id,project_id,operation,hash,result,created)
    VALUES('internal.monitoring',lower(hex(randomblob(16))),OLD.project_id,'monitoring.revoked',OLD.holder,'{}',unixepoch()*1000);
END;
CREATE TRIGGER monitoring_lease_admitted AFTER UPDATE OF admitted ON private_monitoring_lease BEGIN
  INSERT INTO local_receipts(principal,request_id,project_id,operation,hash,result,created)
    VALUES('internal.monitoring',lower(hex(randomblob(16))),NEW.project_id,'monitoring.admitted',NEW.holder,'{}',unixepoch()*1000);
END;`;

const tick=()=>Number(process.hrtime.bigint()/1_000_000n);
type Lease={holder:string;projectId:string;binding:string;config:Data;started:number;tick:number;
  expires:number;eventLimit:number;admitted:number;failures:number;nextPoll:number};
export type IncidentLease=Lease;
export type IncidentLeaseStore=ReturnType<typeof incidentLeaseStore>;

// Wall time includes suspend. Monotonic time prevents a wall-clock rollback
// from extending a lease through a daemon restart on the same boot.
export function remainingLease(row:Lease){
  const now=Date.now(),elapsed=tick()-row.tick,duration=row.expires-row.started;
  if(!Number.isSafeInteger(duration)||duration<5000||duration>900000||now<row.started||elapsed<0)return 0;
  return Math.max(0,Math.min(row.expires-now,duration-elapsed));
}

export function incidentLeaseStore(db:DatabaseSync,authority:(p:string)=>string,advance?:()=>void){
  let pendingSeal=false;
  function seal(){
    if(pendingSeal){advance?.();pendingSeal=false;}
  }
  function drop(row:Pick<Lease,'holder'>){
    // Automatic expiry, access loss and startup rejection also append fences.
    // Seal only after COMMIT; an unsuccessful seal never repeats the deletion.
    if(db.isTransaction)fail(409,'Monitoring cancellation requires a committed boundary.');
    if(db.prepare('DELETE FROM private_monitoring_lease WHERE singleton=1 AND holder=?').run(row.holder).changes)
      pendingSeal=true;
    seal();
  }
  function consent(row:Lease){
    return digest(['private-monitoring-consent.v2',authority(row.projectId),row.projectId,row.config,
      row.started,row.tick,row.expires,row.eventLimit]);
  }
  function binding(row:Lease,grant=consent(row)){
    return digest(['private-monitoring-lease.v3',grant,row.holder,row.admitted,row.failures,row.nextPoll]);
  }
  // Compare the entire durable state at each boundary, including the budget
  // and retry reservation. A matching holder alone cannot authorize changes.
  const current=`singleton=1 AND holder=? AND binding=? AND project_id=? AND config=? AND started=? AND tick=?
    AND expires=? AND event_limit=? AND admitted=? AND admitted<event_limit AND failures=? AND next_poll=?`;
  const fields=(row:Lease)=>[row.holder,row.binding,row.projectId,JSON.stringify(row.config),row.started,row.tick,
    row.expires,row.eventLimit,row.admitted,row.failures,row.nextPoll];
  function checkedConsent(row:Lease){
    const grant=consent(row);
    if(remainingLease(row)<=0||binding(row,grant)!==row.binding||!db.prepare('SELECT 1 FROM private_monitoring_lease WHERE '+current)
      .get(...fields(row)))fail(403,'The saved monitoring lease ended.');
    return grant;
  }
  function create(projectId:string,config:Data){
    seal();
    const {interval,format,subscription}=config;
    // Persist only reviewed, token-free fields, never the incoming config object.
    if(config.resume!==true||config.token!==undefined||!subscription?.instance||!format)fail(400,'Choose a labeled token-free provider feed.');
    const safe={resume:true,url:config.url,interval,format,subscription:{source:subscription.source,
      ...(subscription.types?{types:[...subscription.types]}:{type:subscription.type}),instance:subscription.instance,
      ...(subscription.evidence?{evidence:[...subscription.evidence]}:{}),
      purpose:'incident',events:subscription.events,seconds:subscription.seconds}};
    const now=Date.now(),row:Lease={holder:randomUUID(),projectId,binding:'',config:safe,started:now,tick:tick(),
      expires:now+subscription.seconds*1000,eventLimit:subscription.events,admitted:0,failures:0,nextPoll:now};
    row.binding=binding(row);
    db.prepare('INSERT INTO private_monitoring_lease VALUES(1,?,?,?,?,?,?,?,?,?,?,?)')
      .run(row.holder,row.projectId,row.binding,JSON.stringify(safe),row.started,row.tick,row.expires,row.eventLimit,0,0,now);
    return row;
  }
  function claim():Lease|undefined{
    seal();
    const record=db.prepare(`SELECT holder,project_id AS projectId,binding,
      CASE WHEN length(CAST(config AS BLOB))<=4096 THEN config ELSE '' END AS config,
      CAST(started AS TEXT) AS started,CAST(tick AS TEXT) AS tick,CAST(expires AS TEXT) AS expires,
      event_limit AS eventLimit,admitted,failures,CAST(next_poll AS TEXT) AS nextPoll
      FROM private_monitoring_lease WHERE singleton=1`).get();
    if(!record)return;
    const previous=String(record.holder);
    try{
      const row={...record,config:decode(String(record.config)),started:Number(record.started),tick:Number(record.tick),
        expires:Number(record.expires),nextPoll:Number(record.nextPoll)} as Lease;
      if(![row.started,row.tick,row.expires,row.nextPoll].every(n=>Number.isSafeInteger(n)&&n>=0)||
        row.nextPoll<row.started||row.nextPoll>row.expires+300000)fail(409,'The monitoring schedule changed.');
      // Upgrade an existing v2 consent while claiming its exact stored state.
      const grant=consent(row);
      if(remainingLease(row)<=0||row.admitted>=row.eventLimit||
        row.binding!==binding(row,grant)&&row.binding!==grant)fail(403,'The saved monitoring lease ended.');
      if(row.failures>=4)fail(409,'The monitoring retry budget ended.');
      const next={...row,holder:randomUUID()};
      next.binding=binding(next,grant);
      if(db.prepare('UPDATE private_monitoring_lease SET holder=?,binding=? WHERE '+current)
        .run(next.holder,next.binding,...fields(row)).changes!==1)fail(403,'The monitoring lease changed.');
      return next;
    }catch{
      drop({holder:previous});
    }
  }
  // Treat only scheduling metadata as inert for spoken confirmation epochs.
  // Every actual admission, cancellation and authority change remains visible.
  let scheduleChanges=0;
  function schedule(row:Lease,failures:number,delay:number){
    const grant=checkedConsent(row);
    const next={...row,failures,nextPoll:Date.now()+delay};
    next.binding=binding(next,grant);
    if(db.prepare('UPDATE private_monitoring_lease SET failures=?,next_poll=?,binding=? WHERE '+current)
      .run(next.failures,next.nextPoll,next.binding,...fields(row)).changes!==1)fail(403,'The monitoring lease changed.');
    Object.assign(row,next);
    scheduleChanges++;
  }
  function admit(row:Lease){
    // Invoked inside the same SQLite transaction as the immutable observation
    // and its receipt. Replays skip this charge.
    const grant=checkedConsent(row);
    const next={...row,admitted:row.admitted+1};
    next.binding=binding(next,grant);
    if(db.prepare('UPDATE private_monitoring_lease SET admitted=?,binding=? WHERE '+current)
      .run(next.admitted,next.binding,...fields(row)).changes!==1)fail(403,'The monitoring admission limit was reached.');
    // Any rollback ends this run. Never retry an ambiguous admission.
    Object.assign(row,next);
  }
  return {create,claim,check(row:Lease){checkedConsent(row)},schedule,admit,drop,schedulingWrites:()=>scheduleChanges};
}
