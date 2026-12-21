// Independent synthetic target and pre-send journal. Only an inert counter can change.
// No network, shell, checkout, credentials, raw artifacts or message delivery.
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {canonical,Denied,digest,requireThat,validId,type Identity} from './team-access.ts';
import {checkRoster,grantFingerprints,policyPin,recoveryPolicy,remainingRoster,withdrawalPin,
  type RecoveryPolicy,type Rotation,type Withdrawals} from './recovery-authority.ts';
import type {State} from './team-state.ts';
import type {RecoveryPosition} from './team-recovery.ts';

export type InstalledAuthority=Pick<State,'orgId'|'incarnation'|'recoveryAuthority'>;
export type Intent={orgId:string;projectId:string;taskId:string;actionId:string;attemptId:string;generation:string;
  brokerInstanceId:string;incarnation:string;targetKey:string;expectedTargetVersion:string;deadline:number;
  requestDigest:string;manifestDigest:string};
export type Proof={outcome:'applied'|'not_applied';evidenceId:string;revision:string};
export type InstallPin={epoch:string;approval:string;stateDigest:string;fileDigest:string};
export type Interruption={stamp:string;source:'service'|'standby';reservedAt:number};
type Position=RecoveryPosition|{installed:string}|{pending:true;interrupted?:{
  version:1;nonce:string;source:Interruption['source'];at:number;authority:string;prior:RecoveryPosition;
}};
export class FixtureLedger{
  private db:DatabaseSync;
  private clock:()=>number;
  private requireExisting:boolean;
  private staging=false;
  private attached=new Map<string,string>();
  private observed=new WeakMap<State,string>();
  constructor(path:string,clock:()=>number=Date.now,options:{requireExisting?:boolean;operator?:'inspect'|'install'}={}){
    this.clock=clock;
    this.requireExisting=options.requireExisting===true||!!options.operator;
    this.db=new DatabaseSync(path,{readOnly:options.operator==='inspect'});
    if(options.operator){
      // A handoff is never a database initialization or a schema migration.
      try{
        this.db.exec('PRAGMA trusted_schema=OFF;PRAGMA synchronous=FULL;PRAGMA busy_timeout=250');
        requireThat(this.db.prepare('PRAGMA journal_mode').get()?.journal_mode==='wal'&&
          this.db.prepare('PRAGMA quick_check').get()?.quick_check==='ok','RECOVERY_REQUIRED',409);
        for(const table of ['authority','recovery_authority_v1','pending_install_v1','service_position_v1',
          'journal','receipts','targets']){
          requireThat(this.db.prepare("SELECT type FROM sqlite_schema WHERE name=?").get(table)?.type==='table',
            'RECOVERY_REQUIRED',409);
        }
        return;
      }catch(error){this.db.close();throw error}
    }
    this.db.exec(`PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA busy_timeout=250;
      CREATE TABLE IF NOT EXISTS authority(org TEXT PRIMARY KEY,epoch TEXT NOT NULL,head INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS recovery_authority_v1(
        org TEXT PRIMARY KEY,epoch TEXT NOT NULL,policy TEXT NOT NULL,pin TEXT NOT NULL,
        withdrawals TEXT NOT NULL,seal TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS pending_install_v1(
        org TEXT PRIMARY KEY,epoch TEXT NOT NULL,approval TEXT NOT NULL,stateDigest TEXT NOT NULL,fileDigest TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS service_position_v1(
        org TEXT PRIMARY KEY,epoch TEXT NOT NULL,profile TEXT NOT NULL,position TEXT NOT NULL,stamp TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS journal(org TEXT,pos INTEGER,id TEXT,entry TEXT NOT NULL,PRIMARY KEY(org,pos),UNIQUE(org,id)) STRICT;
      CREATE TABLE IF NOT EXISTS targets(target TEXT PRIMARY KEY,revision INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS receipts(org TEXT,id TEXT,hash TEXT NOT NULL,outcome TEXT NOT NULL,proof TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(org,id)) STRICT;`);
  }
  close(){this.db.close();}
  private tx<T>(body:()=>T):T{
    // Only a synchronous staged recovery can group rotate() and fence()
    // into its one all-or-nothing transaction.
    if(this.staging&&this.db.isTransaction)return body();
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
      requireThat(!this.db.prepare(`SELECT 1 FROM journal WHERE org=? UNION ALL SELECT 1 FROM receipts WHERE org=?
        UNION ALL SELECT 1 FROM pending_install_v1 WHERE org=? UNION ALL SELECT 1 FROM service_position_v1 WHERE org=? LIMIT 1`)
        .get(org,org,org,org),'RECOVERY_REQUIRED',409);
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
    requireThat(row.pin===pin&&row.policy===canonical(policy)&&row.seal===this.authoritySeal(org,pin,withdrawn)&&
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
  // Reconcile a possibly lost installation response without advancing the
  // issuer withdrawal position or binding a new service to this journal.
  inspectRecovered(org:string,actors:readonly Identity[],state:InstalledAuthority,expectedWitness:string){
    const epoch=this.validateAuthority(org,actors,state,undefined,[],true);
    const current=this.authority(org);
    requireThat(current.epoch===epoch&&current.policy?.witness===expectedWitness,'RECOVERY_REQUIRED',409);
    return epoch;
  }
  // The exact private image is fsynced separately. Seal only its digest
  // here. Until readback succeeds even a freshly enrolled replacement is
  // fenced. Losing the intent row cannot turn the pending seal into a pass.
  stageInstall(org:string,prior:string,approval:string,prepare:()=>InstallPin){
    requireThat(!this.staging,'RECOVERY_REQUIRED',409);
    return this.tx(()=>{
      requireThat(this.authority(org).epoch===prior,'WRITER_FENCED',409);
      this.staging=true;
      let pin:InstallPin;
      try{pin=prepare()}finally{this.staging=false}
      const current=this.authority(org);
      requireThat(pin.epoch!==prior&&pin.epoch===current.epoch&&pin.approval===approval&&
        current.policy?.witness===approval&&[pin.stateDigest,pin.fileDigest].every(x=>/^[a-f0-9]{64}$/.test(x)),
        'RECOVERY_REQUIRED',409);
      this.db.prepare('INSERT INTO pending_install_v1 VALUES(?,?,?,?,?)')
        .run(org,pin.epoch,approval,pin.stateDigest,pin.fileDigest);
      const seal=digest(['rig.install.pending.v1',org,pin,this.authoritySeal(org,current.pin,current.withdrawn)]);
      this.db.prepare('UPDATE recovery_authority_v1 SET seal=? WHERE org=?').run(seal,org);
      return pin;
    });
  }
  pendingInstall(org:string,approval:string):InstallPin{
    const row=this.db.prepare(`SELECT i.epoch,i.approval,i.stateDigest,i.fileDigest,f.pin,f.withdrawals,f.seal
      FROM pending_install_v1 i JOIN recovery_authority_v1 f USING(org,epoch)
      JOIN authority USING(org,epoch) WHERE i.org=? AND i.approval=?`).get(org,approval);
    requireThat(row&&validId(row.epoch)&&typeof row.stateDigest==='string'&&typeof row.fileDigest==='string'&&
      typeof row.pin==='string'&&typeof row.withdrawals==='string','RECOVERY_REQUIRED',409);
    const pin={epoch:row.epoch,approval,stateDigest:row.stateDigest,fileDigest:row.fileDigest};
    const prior=this.authoritySeal(org,row.pin,JSON.parse(row.withdrawals));
    requireThat(row.seal===digest(['rig.install.pending.v1',org,pin,prior]),'RECOVERY_REQUIRED',409);
    return pin;
  }
  finishInstall(org:string,pin:InstallPin,actors:readonly Identity[],state:State,source:Interruption['source']){
    this.tx(()=>{
      const prior=this.pendingInstall(org,pin.approval);
      requireThat(digest(prior)===digest(pin)&&digest(state)===pin.stateDigest,'RECOVERY_REQUIRED',409);
      const row=this.db.prepare('SELECT pin,withdrawals FROM recovery_authority_v1 WHERE org=?').get(org)!;
      const seal=this.authoritySeal(org,String(row.pin),JSON.parse(String(row.withdrawals)));
      this.db.prepare('UPDATE recovery_authority_v1 SET seal=? WHERE org=?').run(seal,org);
      this.db.prepare('DELETE FROM pending_install_v1 WHERE org=?').run(org);
      requireThat(this.inspectRecovered(org,actors,state,pin.approval)===pin.epoch,'RECOVERY_REQUIRED',409);
      const stored=this.servicePosition(org);
      if(stored)this.publishPosition(org,pin.epoch,stored.profile,stored.stamp,{installed:pin.stateDigest},source);
    });
  }
  private authoritySeal(org:string,pin:string,withdrawn:Withdrawals){
    const stamp=this.servicePosition(org)?.stamp,base=withdrawalPin(pin,withdrawn);
    return stamp?digest(['rig.witnessed.v1',base,stamp]):base;
  }
  // Keep the witness pin with the independent journal, never in its
  // backup directories or service database. An interrupted mutation
  // cannot be mistaken for a fresh start or an acknowledged position.
  servicePosition(org:string){
    const row=this.db.prepare('SELECT * FROM service_position_v1 WHERE org=?').get(org);
    if(!row)return;
    const {epoch,profile,position,stamp}=row;
    requireThat(validId(epoch)&&typeof profile==='string'&&typeof position==='string'&&typeof stamp==='string',
      'RECOVERY_REQUIRED',409);
    // Legacy positions had no database slot. The next verified service
    // attachment binds it. A v2 row must never be read as a v1 position.
    if(stamp===digest(['rig.service.v1',org,epoch,profile,position]))
      return {epoch,profile,stamp,value:JSON.parse(position) as Position,source:undefined};
    requireThat(stamp===digest(['rig.service.v2',org,epoch,profile,position]),'RECOVERY_REQUIRED',409);
    const entry=JSON.parse(position) as {source:Interruption['source'];value:Position};
    const {source,value}=entry;
    requireThat((source==='service'||source==='standby')&&value&&typeof value==='object'&&
      canonical({source,value})===position,'RECOVERY_REQUIRED',409);
    return {epoch,profile,stamp,value,source};
  }
  // The previous position is evidence for a new signed installation only.
  // There is deliberately no transition back to that serving position.
  reservePosition(org:string,epoch:string,profile:string,previous:string|undefined,
    source:Interruption['source'],prior?:RecoveryPosition){
    return this.tx(()=>{
      const current=this.servicePosition(org),authority=this.authority(org);
      if(!prior)return this.publishPosition(org,epoch,profile,previous,{pending:true},source);
      requireThat(current&&current.epoch===epoch&&digest(current.value)===digest(prior)&&
        prior.orgId===org&&prior.incarnation===epoch&&prior.head===this.head(org),'STALE_RECOVERY_WITNESS',409);
      return this.publishPosition(org,epoch,profile,previous,{pending:true,interrupted:{
        version:1,nonce:randomUUID(),source,at:this.clock(),prior,
        authority:withdrawalPin(authority.pin,authority.withdrawn)}},source);
    });
  }
  interruptedPosition(org:string){
    const row=this.servicePosition(org),authority=this.authority(org);
    const entry=row&&'pending' in row.value&&row.value.pending&&row.value.interrupted;
    requireThat(row&&entry&&entry.version===1&&validId(entry.nonce)&&
      (entry.source==='service'||entry.source==='standby')&&(!row.source||entry.source===row.source)&&
      Number.isSafeInteger(entry.at)&&entry.at>0&&
      row.epoch===authority.epoch&&entry.authority===withdrawalPin(authority.pin,authority.withdrawn)&&
      entry.prior.orgId===org&&entry.prior.incarnation===row.epoch&&entry.prior.head===this.head(org),
      'STALE_RECOVERY_WITNESS',409);
    return {position:entry.prior,interruption:{source:entry.source,stamp:row.stamp,reservedAt:entry.at},profile:row.profile};
  }
  publishPosition(org:string,epoch:string,profile:string,previous:string|undefined,value:Position,source:Interruption['source']){
    const publish=()=>{
      const current=this.servicePosition(org),prior=this.authority(org);
      requireThat((source==='service'||source==='standby')&&prior.epoch===epoch&&
        current?.stamp===previous&&(!current||current.profile===profile)&&
        (!current?.source||current.source===source||current.epoch!==epoch&&'installed' in value)&&
        /^[a-f0-9]{64}$/.test(profile),'STALE_RECOVERY_WITNESS',409);
      const position=canonical({source,value}),stamp=digest(['rig.service.v2',org,epoch,profile,position]);
      this.db.prepare(`INSERT INTO service_position_v1 VALUES(?,?,?,?,?) ON CONFLICT(org) DO UPDATE SET
        epoch=excluded.epoch,position=excluded.position,stamp=excluded.stamp`).run(org,epoch,profile,position,stamp);
      this.db.prepare('UPDATE recovery_authority_v1 SET seal=? WHERE org=?')
        .run(this.authoritySeal(org,prior.pin,prior.withdrawn),org);
      return stamp;
    };
    return this.db.isTransaction?publish():this.tx(publish);
  }
  attachWitness(org:string,stamp:string){
    const record=this.servicePosition(org);
    requireThat(record&&record.stamp===stamp&&record.epoch===this.authority(org).epoch&&'version' in record.value,
      'RECOVERY_REQUIRED',409);
    this.attached.set(org,record.profile);
  }
  observeForWitness(org:string,state:State,stamp:string){
    const stored=this.servicePosition(org);
    requireThat(stored&&stored.stamp===stamp&&'version' in stored.value&&stored.value.stateDigest===digest(state),
      'STALE_RECOVERY_WITNESS',409);
    this.observed.set(state,stamp);
  }
  private checkWitness(org:string,state?:State){
    const stored=this.servicePosition(org);
    requireThat(stored?.profile===this.attached.get(org)&&(!stored||'version' in stored.value&&
      (!state||this.observed.get(state)===stored.stamp)),'RECOVERY_REQUIRED',409);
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
          .run(canonical(next),this.authoritySeal(org,pin,next),org,epoch);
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
        this.checkWitness(org);
        const {epoch,policy}=this.authority(org,!this.requireExisting);
        if(this.checkAuthority(org,actors)===epoch)initial.set(org,{epoch,grants:policy?grantFingerprints(org,actors):undefined});
      }catch{/* Quarantine this organization for the lifetime of this process. */}
    }
    const current=(org:string,state?:State)=>{
      this.checkWitness(org,state);
      const binding=initial.get(org);
      requireThat(binding&&binding.epoch===this.checkAuthority(org,actors,state,binding.epoch,binding.grants),'RECOVERY_REQUIRED',409);
      if(binding.grants)binding.grants=grantFingerprints(org,actors);
      return binding.epoch;
    };
    current.inspect=(org:string,state:InstalledAuthority)=>{
      this.checkWitness(org);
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
      // A retained service can rotate only under the staged installation
      // seal, even when its last committed files are still intact on disk.
      requireThat(!this.servicePosition(org)||this.staging,'RECOVERY_REQUIRED',409);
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
        .run(epoch,canonical(policy),pin,canonical(withdrawn),this.authoritySeal(org,pin,withdrawn),org);
      return {epoch,items:entries.map(row=>JSON.parse(String(row.entry)) as Intent),
        ...(policy?{recoveryAuthority:{version:1 as const,digest:pin}}:{})};
    });
  }
}
