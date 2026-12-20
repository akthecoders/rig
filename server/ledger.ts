// Independent synthetic target and pre-send journal. Only an inert counter can change.
// No network, shell, checkout, credentials, raw artifacts or message delivery.
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {canonical,digest,requireThat} from './team-access.ts';

export type Intent={orgId:string;projectId:string;taskId:string;actionId:string;attemptId:string;generation:string;
  brokerInstanceId:string;incarnation:string;targetKey:string;expectedTargetVersion:string;deadline:number;
  requestDigest:string;manifestDigest:string};
export type Proof={outcome:'applied'|'not_applied';evidenceId:string;revision:string};
export class FixtureLedger{
  private db:DatabaseSync;
  private clock:()=>number;
  constructor(path:string,clock:()=>number=Date.now){
    this.clock=clock;
    this.db=new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA busy_timeout=250;
      CREATE TABLE IF NOT EXISTS authority(org TEXT PRIMARY KEY,epoch TEXT NOT NULL,head INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS journal(org TEXT,pos INTEGER,id TEXT,entry TEXT NOT NULL,PRIMARY KEY(org,pos),UNIQUE(org,id)) STRICT;
      CREATE TABLE IF NOT EXISTS targets(target TEXT PRIMARY KEY,revision INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS receipts(org TEXT,id TEXT,hash TEXT NOT NULL,outcome TEXT NOT NULL,proof TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(org,id)) STRICT;`);
  }
  close(){this.db.close();}
  private tx<T>(body:()=>T):T{
    this.db.exec('BEGIN IMMEDIATE');
    try{const v=body();this.db.exec('COMMIT');return v;}
    catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  epoch(org:string){
    this.db.prepare('INSERT OR IGNORE INTO authority VALUES(?,?,0)').run(org,randomUUID());
    return String(this.db.prepare('SELECT epoch FROM authority WHERE org=?').get(org)!.epoch);
  }
  // A pre-restore service retains its old actor roster. It must never pick up
  // the new incarnation by opening a new request against the recovered row.
  bindOrganizations(actors:readonly {orgId:string}[]){
    const initial=new Map([...new Set(actors.map(actor=>actor.orgId))].map(org=>[org,this.epoch(org)]));
    return (org:string)=>{
      const epoch=initial.get(org);
      requireThat(epoch!==undefined&&epoch===this.epoch(org),'RECOVERY_REQUIRED',409);
      return epoch;
    };
  }
  version(target:string){
    return String(this.db.prepare('SELECT revision FROM targets WHERE target=?').get(target)?.revision??0);
  }
  append(item:Intent){
    return this.tx(()=>{
      requireThat(this.epoch(item.orgId)===item.incarnation&&this.clock()<item.deadline,'STALE_LEASE',409);
      const row=this.db.prepare('SELECT entry FROM journal WHERE org=? AND id=?').get(item.orgId,item.actionId);
      if(row){requireThat(row.entry===canonical(item),'INTENT_CONFLICT',409);return;}
      const pos=this.db.prepare('UPDATE authority SET head=head+1 WHERE org=? RETURNING head').get(item.orgId)!.head;
      this.db.prepare('INSERT INTO journal VALUES(?,?,?,?)').run(item.orgId,pos,item.actionId,canonical(item));
    });
  }
  private write(item:Intent,outcome:Proof['outcome']):Proof{
    const evidenceId=randomUUID(),revision=this.version(item.targetKey);
    this.db.prepare('INSERT INTO receipts VALUES(?,?,?,?,?,?)').run(item.orgId,item.actionId,digest(item),outcome,evidenceId,Number(revision));
    return {outcome,evidenceId,revision};
  }
  lookup(item:Intent):Proof|undefined{
    const row=this.db.prepare('SELECT * FROM receipts WHERE org=? AND id=?').get(item.orgId,item.actionId);
    if(!row)return;
    requireThat(row.hash===digest(item),'INTENT_CONFLICT',409);
    return {outcome:row.outcome as Proof['outcome'],evidenceId:String(row.proof),revision:String(row.revision)};
  }
  // Neither the caller nor the recovery path can mint a positive receipt.
  apply(item:Intent,liveBroker:string):Proof{
    return this.tx(()=>{
      const row=this.db.prepare('SELECT entry FROM journal WHERE org=? AND id=?').get(item.orgId,item.actionId);
      requireThat(row?.entry===canonical(item)&&liveBroker===item.brokerInstanceId&&
        this.epoch(item.orgId)===item.incarnation&&!this.lookup(item),'DENIED_SEND',409);
      requireThat(this.clock()<item.deadline,'EXPIRED_SEND',409);
      if(this.version(item.targetKey)!==item.expectedTargetVersion)return this.write(item,'not_applied');
      this.db.prepare('INSERT INTO targets VALUES(?,1) ON CONFLICT(target) DO UPDATE SET revision=revision+1').run(item.targetKey);
      return this.write(item,'applied');
    });
  }
  // Permanent negative evidence under the same transaction lock as apply().
  fence(item:Intent):Proof{
    return this.tx(()=>this.lookup(item)??this.write(item,'not_applied'));
  }
  head(org:string){return Number(this.db.prepare('SELECT head FROM authority WHERE org=?').get(org)?.head??0);}
  rotate(org:string,watermark:number,expected?:{epoch:string;head:number}){
    return this.tx(()=>{
      if(expected){
        const current=this.db.prepare('SELECT epoch,head FROM authority WHERE org=?').get(org);
        requireThat(current?.epoch===expected.epoch && current.head===expected.head,'WRITER_FENCED',409);
      }
      requireThat(watermark>=0&&watermark<=this.head(org),'JOURNAL_GAP',409);
      const entries=this.db.prepare('SELECT pos,entry FROM journal WHERE org=? AND pos>? ORDER BY pos').all(org,watermark);
      requireThat(entries.length===this.head(org)-watermark&&entries.every((r,i)=>r.pos===i+watermark+1),'JOURNAL_GAP',409);
      const epoch=randomUUID();
      this.db.prepare('UPDATE authority SET epoch=? WHERE org=?').run(epoch,org);
      return {epoch,items:entries.map(row=>JSON.parse(String(row.entry)) as Intent)};
    });
  }
}
