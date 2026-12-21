// Independent synthetic target and pre-send journal. Only an inert counter can change.
// No network, shell, checkout, credentials, raw artifacts or message delivery.
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {canonical,Denied,digest,requireThat,validId,type Identity} from './team-access.ts';
import {checkRoster,grantFingerprints,policyPin,recoveryPolicy,remainingRoster,withdrawalPin,
  type RecoveryPolicy,type Rotation,type Withdrawals} from './recovery-authority.ts';
import type {State} from './team-state.ts';

export type InstalledAuthority=Pick<State,'orgId'|'incarnation'|'recoveryAuthority'>;
export type Intent={orgId:string;projectId:string;taskId:string;actionId:string;attemptId:string;generation:string;
  brokerInstanceId:string;incarnation:string;targetKey:string;expectedTargetVersion:string;deadline:number;
  requestDigest:string;manifestDigest:string};
export type Proof={outcome:'applied'|'not_applied';evidenceId:string;revision:string};
export class FixtureLedger{
  private db:DatabaseSync;
  private clock:()=>number;
  private requireExisting:boolean;
  constructor(path:string,clock:()=>number=Date.now,options:{requireExisting?:boolean}={}){
    this.clock=clock;
    this.requireExisting=options.requireExisting===true;
    this.db=new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA busy_timeout=250;
      CREATE TABLE IF NOT EXISTS authority(org TEXT PRIMARY KEY,epoch TEXT NOT NULL,head INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS recovery_authority_v1(
        org TEXT PRIMARY KEY,epoch TEXT NOT NULL,policy TEXT NOT NULL,pin TEXT NOT NULL,
        withdrawals TEXT NOT NULL,seal TEXT NOT NULL) STRICT;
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
  // A fresh organization also has a paired row. Never silently upgrade an
  // unpaired journal or reconstruct a missing fence from service state.
  private authority(org:string,create=false):{epoch:string;pin:string;policy:RecoveryPolicy|null;withdrawn:Withdrawals}{
    const read=()=>this.db.prepare(`SELECT a.epoch,f.epoch AS paired,f.policy,f.pin,f.withdrawals,f.seal
      FROM (SELECT ? AS org) k LEFT JOIN authority a ON a.org=k.org
      LEFT JOIN recovery_authority_v1 f ON f.org=k.org`).get(org)!;
    const row=read();
    if(create&&row.epoch===null&&row.paired===null){
      if(!this.db.isTransaction)return this.tx(()=>this.authority(org,true));
      requireThat(!this.db.prepare('SELECT 1 FROM journal WHERE org=? UNION ALL SELECT 1 FROM receipts WHERE org=? LIMIT 1')
        .get(org,org),'RECOVERY_REQUIRED',409);
      const epoch=randomUUID(),pin=policyPin(org,epoch,null),withdrawn={members:[],grants:[]};
      this.db.prepare('INSERT INTO authority VALUES(?,?,0)').run(org,epoch);
      this.db.prepare('INSERT INTO recovery_authority_v1 VALUES(?,?,?,?,?,?)')
        .run(org,epoch,'null',pin,canonical(withdrawn),withdrawalPin(pin,withdrawn));
      return {epoch,pin,policy:null,withdrawn};
    }
    requireThat(validId(row.epoch)&&row.paired===row.epoch&&typeof row.policy==='string'&&
      typeof row.withdrawals==='string','RECOVERY_REQUIRED',409);
    let policy:unknown,withdrawn:Withdrawals;
    try{policy=JSON.parse(row.policy);withdrawn=JSON.parse(row.withdrawals)}
    catch{throw new Denied('RECOVERY_REQUIRED')}
    if(policy!==null)recoveryPolicy(policy);
    const pin=policyPin(org,row.epoch,policy);
    requireThat(row.pin===pin&&row.policy===canonical(policy)&&row.seal===withdrawalPin(pin,withdrawn)&&
      row.withdrawals===canonical(withdrawn),'RECOVERY_REQUIRED',409);
    return {epoch:row.epoch,pin,policy,withdrawn};
  }
  epoch(org:string):string{
    return this.authority(org,!this.requireExisting).epoch;
  }
  // Startup only, after checking for an absent service row. An existing
  // journal must never be used to initialize an empty replacement row.
  createOrganization(org:string):string{
    return this.tx(()=>{
      requireThat(validId(org)&&!this.db.prepare(`SELECT 1 FROM authority WHERE org=?
        UNION ALL SELECT 1 FROM recovery_authority_v1 WHERE org=?
        UNION ALL SELECT 1 FROM targets WHERE target=? LIMIT 1`).get(org,org,'fixture-origin/'+org+'/ledger/lab'),
        'RECOVERY_REQUIRED',409);
      return this.authority(org,true).epoch;
    });
  }
  checkAuthority(org:string,actors?:readonly Identity[],state?:State,boundEpoch?:string,previous:readonly string[]=[]):string{
    return this.validateAuthority(org,actors,state,boundEpoch,previous,false);
  }
  private validateAuthority(org:string,actors:readonly Identity[]|undefined,state:InstalledAuthority|undefined,
    boundEpoch:string|undefined,previous:readonly string[],inspect:boolean):string{
    const {epoch,pin,policy,withdrawn}=this.authority(org);
    if(boundEpoch!==undefined)requireThat(boundEpoch===epoch,'RECOVERY_REQUIRED',409);
    if(state)requireThat(state.orgId===org&&state.incarnation===epoch&&
      (policy?state.recoveryAuthority?.version===1&&state.recoveryAuthority.digest===pin:state.recoveryAuthority===undefined),
      'RECOVERY_REQUIRED',409);
    if(policy&&actors){
      const next=checkRoster(org,policy,withdrawn,actors,boundEpoch!==undefined,previous);
      if(next){
        // An unauthenticated health probe may not apply issuer changes.
        requireThat(!inspect,'RECOVERY_REQUIRED',409);
        // Re-evaluate after taking the journal lock. A second service might
        // have withdrawn another identity or rotated the organization.
        if(!this.db.isTransaction)return this.tx(()=>this.validateAuthority(org,actors,state,boundEpoch,previous,false));
        const updated=this.db.prepare('UPDATE recovery_authority_v1 SET withdrawals=?,seal=? WHERE org=? AND epoch=?')
          .run(canonical(next),withdrawalPin(pin,next),org,epoch);
        requireThat(updated.changes===1,'RECOVERY_REQUIRED',409);
      }
    }
    return epoch;
  }
  // A pre-restore service retains its old actor roster. It must never pick up
  // the new incarnation by opening a new request against the recovered row.
  bindOrganizations(actors:readonly Identity[]){
    const initial=new Map<string,{epoch:string;grants?:string[]}>();
    for(const org of new Set(actors.map(actor=>actor.orgId))){
      try{
        const {epoch,policy}=this.authority(org,!this.requireExisting);
        if(this.checkAuthority(org,actors)===epoch)initial.set(org,{epoch,grants:policy?grantFingerprints(org,actors):undefined});
      }catch{/* Quarantine this organization for the lifetime of this process. */}
    }
    const current=(org:string,state?:State)=>{
      const binding=initial.get(org);
      requireThat(binding&&binding.epoch===this.checkAuthority(org,actors,state,binding.epoch,binding.grants),'RECOVERY_REQUIRED',409);
      if(binding.grants)binding.grants=grantFingerprints(org,actors);
      return binding.epoch;
    };
    current.inspect=(org:string,state:InstalledAuthority)=>{
      const binding=initial.get(org);
      requireThat(binding&&state&&binding.epoch===this.validateAuthority(org,actors,state,binding.epoch,binding.grants??[],true),
        'RECOVERY_REQUIRED',409);
    };
    return current;
  }
  version(target:string){
    return String(this.db.prepare('SELECT revision FROM targets WHERE target=?').get(target)?.revision??0);
  }
  append(item:Intent){
    return this.tx(()=>{
      requireThat(this.authority(item.orgId).epoch===item.incarnation&&this.clock()<item.deadline,'STALE_LEASE',409);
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
        this.authority(item.orgId).epoch===item.incarnation&&!this.lookup(item),'DENIED_SEND',409);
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
  rotate(org:string,watermark:number,expected?:Rotation){
    return this.tx(()=>{
      const prior=this.authority(org);
      if(prior.policy)requireThat(expected?.recovery&&expected.priorRoster&&
        canonical(remainingRoster(prior.policy,prior.withdrawn))===canonical(expected.priorRoster),'RECOVERY_REQUIRED',409);
      if(expected){
        const current=this.db.prepare('SELECT epoch,head FROM authority WHERE org=?').get(org);
        requireThat(current?.epoch===expected.epoch && current.head===expected.head,'WRITER_FENCED',409);
      }
      requireThat(watermark>=0&&watermark<=this.head(org),'JOURNAL_GAP',409);
      const entries=this.db.prepare('SELECT pos,entry FROM journal WHERE org=? AND pos>? ORDER BY pos').all(org,watermark);
      requireThat(entries.length===this.head(org)-watermark&&entries.every((r,i)=>r.pos===i+watermark+1),'JOURNAL_GAP',409);
      let policy:RecoveryPolicy|null=null;
      if(expected?.recovery){
        recoveryPolicy(expected.recovery);
        policy={...expected.recovery,retired:[...new Set([...(prior.policy?.retired??[]),
          ...prior.withdrawn.grants,...expected.recovery.retired])].sort()};
        recoveryPolicy(policy);
      }
      const epoch=randomUUID(),pin=policyPin(org,epoch,policy),withdrawn={members:[],grants:[]};
      this.db.prepare('UPDATE authority SET epoch=? WHERE org=?').run(epoch,org);
      this.db.prepare('UPDATE recovery_authority_v1 SET epoch=?,policy=?,pin=?,withdrawals=?,seal=? WHERE org=?')
        .run(epoch,canonical(policy),pin,canonical(withdrawn),withdrawalPin(pin,withdrawn),org);
      return {epoch,items:entries.map(row=>JSON.parse(String(row.entry)) as Intent),
        ...(policy?{recoveryAuthority:{version:1 as const,digest:pin}}:{})};
    });
  }
}
