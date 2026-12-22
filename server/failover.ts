// Operator-side handoff for one disposable organization. Both services
// must use the same independent journal. The original primary must still
// be reachable and locked. This is not a network partition protocol.
import type {Pool,PoolClient} from 'pg';
import {lstatSync,mkdirSync,realpathSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {bytesDigest,Denied,digest,fields,fixtureIdentity,requireThat,validId,type Identity} from './team-access.ts';
import type {FixtureLedger,InstallPin,Interruption} from './ledger.ts';
import {scopeRecovery} from './readiness.ts';
import {privatePaths,publishArtifact,readArtifact,type RecoveryPaths} from './recovery-files.ts';
import {request,requireDisposableBuild,signingBytes,verifyFailover,type Action,type FailoverAuthorization,type FailoverRoot,
  type PendingFailover,type Role} from './failover-authority.ts';
export type {FailoverAuthorization,FailoverRoot,PendingFailover} from './failover-authority.ts';
import {inspectInterruptedWrite,recoverPinnedOrganization,recoverySnapshotAge,reviewReplacement,serviceRehearsal,witnessedStore,type RecoveryPosition} from './team-recovery.ts';
import {fresh,postgresStore,type State,type Store} from './team-state.ts';

export type FailoverProfile={
  mode:'disposable';run:string;orgId:string;position:RecoveryPosition;
  target:'service'|'standby';startedAt:number;maxLossMs:number;maxRecoveryMs:number;interruption?:Interruption;
}&({version:1;source?:never}|{version:2;source:Interruption['source']});
export type FailoverInputs={
  profile:FailoverProfile;primary:Pool;standby?:Pool;ledger:FixtureLedger;paths:RecoveryPaths;
  actors:readonly Identity[];
};

const hash=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const bounded=(n:number,lower:number,upper:number)=>Number.isSafeInteger(n)&&n>=lower&&n<=upper;
const fixtureUser='harness_fixture';
function checkPool(pool:Pool,database:string){
  const options=pool.options;
  requireThat(['127.0.0.1','db'].includes(options.host??'')&&options.port===5432&&options.user===fixtureUser&&
    options.database===database&&options.connectionString===undefined&&options.stream===undefined&&
    bounded(options.connectionTimeoutMillis??0,1,10000),'CONTROLLED_DATABASE_REQUIRED',403);
}

function review(input:FailoverInputs,installationId?:string){
  const {primary,standby,ledger}=input;
  const p=structuredClone(input.profile),paths=structuredClone(input.paths);
  const now=Date.now(),start=performance.now();
  fields(p,['version','mode','run','orgId','position','target','startedAt','maxLossMs','maxRecoveryMs','interruption',
    ...(p.version===2?['source']:[])]);
  if(p.interruption!==undefined){
    fields(p.interruption,['source','stamp','reservedAt']);
    requireThat(hash(p.interruption.stamp)&&bounded(p.interruption.reservedAt,1,now)&&(p.interruption.source==='service'||
      p.interruption.source==='standby'&&p.target==='service'),'CONTROLLED_PROFILE_REQUIRED',403);
  }
  const {position,orgId}=p;
  // V1 always meant the original service except for an explicit interrupted
  // write. V2 names the witnessed source even for an ordinary recovery.
  // target=service rotates in place, target=standby requires a fresh slot.
  const source=p.version===2?p.source:p.interruption?.source??'service';
  requireThat((p.version===1||p.version===2)&&(source==='service'||source==='standby'&&p.target==='service')&&
    (!p.interruption||p.interruption.source===source),'CONTROLLED_PROFILE_REQUIRED',403);
  fields(position,['version','orgId','incarnation','sequence','head','stateDigest','witnessDigest','backupDigest','revocationDigest']);
  requireThat(p.mode==='disposable'&&typeof p.run==='string'&&/^rig-verify-[a-f0-9]{20}$/.test(p.run)&&
    process.env.RIG_SERVICE_REHEARSAL===p.run&&validId(orgId)&&position.orgId===orgId&&position.version===1&&
    validId(position.incarnation)&&bounded(position.sequence,1,Number.MAX_SAFE_INTEGER)&&bounded(position.head,0,Number.MAX_SAFE_INTEGER)&&
    [position.stateDigest,position.witnessDigest,position.backupDigest,position.revocationDigest].every(hash)&&
    bounded(p.startedAt,1,now)&&bounded(p.maxLossMs,0,300_000)&&bounded(p.maxRecoveryMs,1,900_000)&&
    (p.target==='service'&&standby===undefined||p.target==='standby'&&standby&&standby!==primary),
    'CONTROLLED_PROFILE_REQUIRED',403);
  const standbyName='harness_standby_'+p.run.slice(-20);
  const sourceName=source==='standby'?standbyName:'harness';
  checkPool(primary,sourceName);
  if(standby)checkPool(standby,standbyName);
  const actors=input.actors.map(actor=>fixtureIdentity(actor,now));
  requireThat(actors.every(a=>a.orgId===orgId&&Array.isArray(a.grants)&&a.grants.length===0)&&
    actors.some(a=>a.active&&!a.serviceKind)&&new Set(actors.map(a=>a.deviceId)).size===actors.length,
    'UNKNOWN_AUTHORITY',409);
  requireThat(installationId===undefined||validId(installationId),'UNKNOWN_AUTHORITY',409);
  const domain=p.version===2?'fixture.failover.v2':'fixture.failover.v1';
  const base=digest([domain,p,primary.options.host,standby?.options.host??null,actors.map(digest).sort()]);
  const approval=installationId===undefined?base:digest(['rig.failover.enrollment.v1',installationId,base]);
  const host=primary.options.host,other=standby?.options.host;
  const began=Math.min(p.startedAt,p.interruption?.reservedAt??p.startedAt);
  const elapsed=()=>Math.max(Date.now()-began,now-began+Math.ceil(performance.now()-start));
  function live(){
    const at=Date.now();
    checkPool(primary,sourceName);
    if(standby)checkPool(standby,standbyName);
    requireThat(at>=now&&elapsed()<=p.maxRecoveryMs&&actors.every(a=>!a.active||a.expiresAt>at)&&
      host===primary.options.host&&other===standby?.options.host&&process.env.RIG_SERVICE_REHEARSAL===p.run,
      'RECOVERY_WINDOW_CLOSED',409);
    return at;
  }
  const destination=standby?'standby' as const:source;
  return {p,orgId,position,actors,paths,approval,elapsed,live,primary,source,sourceName,standby,standbyName,destination,ledger};
}
type Handoff=ReturnType<typeof review>;

// Each phase uses a fresh transaction. Destroy the client on exit, even
// after success, so readback cannot reuse a session with pending state.
async function scoped<T>(pool:Pool,name:string,org:string,write:boolean,operation:(db:PoolClient)=>Promise<T>){
  checkPool(pool,name);
  const db=await pool.connect();
  let lost=false;
  const drop=()=>{
    if(lost)return;
    lost=true;
    db.release(true);
  };
  // Server timeouts cannot bound a broken transport. Discard this
  // connection once and never restart the interrupted operation.
  const deadline=setTimeout(drop,30_000);
  db.on('error',drop);
  try{
    requireThat(db.database===name&&db.host===pool.options.host&&db.port===5432&&db.user===fixtureUser,
      'CONTROLLED_DATABASE_REQUIRED',403);
    await db.query(write?'BEGIN':'BEGIN READ ONLY');
    await db.query("SET LOCAL statement_timeout='3s'");
    await db.query("SET LOCAL lock_timeout='2s'");
    await db.query("SET LOCAL idle_in_transaction_session_timeout='20s'");
    await db.query('SET LOCAL synchronous_commit=on');
    await db.query('SET LOCAL search_path TO public');
    const schema=await db.query(`SELECT version,minimum_writer FROM public.schema_migrations`);
    requireThat(schema.rowCount===1&&schema.rows[0].version===1&&schema.rows[0].minimum_writer===1,
      'RECOVERY_REQUIRED',409);
    await scopeRecovery(db,org);
    const checks=await db.query(`SELECT current_database()=$1 AND session_user='harness_fixture'
      AND current_user='rig_lab' AND current_setting('rig.org')=$2
      AND current_setting('fsync')='on' AND current_setting('synchronous_commit')='on'
      AND current_setting('default_transaction_read_only')='off' AND NOT pg_is_in_recovery()
      AND 'team_lab'::regclass='public.team_lab'::regclass AND row_security_active('public.team_lab')
      AND relpersistence='p' AND relkind='r'
      AND abs(floor(extract(epoch FROM clock_timestamp())*1000)-$3::bigint)<=5000 AS ok
      FROM pg_catalog.pg_class WHERE oid='public.team_lab'::regclass`,[name,org,Date.now()]);
    requireThat(checks.rows[0]?.ok===true,'RECOVERY_REQUIRED',409);
    const result=await operation(db);
    requireThat(!lost&&(await db.query('COMMIT')).command==='COMMIT'&&!lost,'RECOVERY_REQUIRED',409);
    return result;
  }finally{clearTimeout(deadline);drop()}
}
async function read(db:PoolClient,org:string,lock:boolean){
  const result=await db.query('SELECT state FROM public.team_lab WHERE org_id=$1'+(lock?' FOR UPDATE':''),[org]);
  requireThat(result.rowCount===1&&result.rows[0]?.state?.orgId===org,'RECOVERY_REQUIRED',409);
  return result.rows[0].state as State;
}

async function inspect(h:Handoff,expectedDigest?:string){
  const {orgId,primary,standby,standbyName,position,actors,ledger,approval}=h;
  if(standby){
    const old=await scoped(primary,h.sourceName,orgId,false,db=>read(db,orgId,false));
    requireThat(old.incarnation===position.incarnation&&digest(old)===position.stateDigest,'SOURCE_CHANGED',409);
  }
  const state=await scoped(standby??primary,standby?standbyName:h.sourceName,orgId,false,db=>read(db,orgId,false));
  const stateDigest=digest(state);
  const retained=ledger.servicePosition(orgId);
  requireThat((!retained?.source||retained.source===h.destination)&&(h.p.version===1||retained?.source===h.destination)&&
    state.incarnation!==position.incarnation&&(!expectedDigest||expectedDigest===stateDigest)&&
    ledger.inspectRecovered(orgId,actors,state,approval)===state.incarnation,'RECOVERY_REQUIRED',409);
  const elapsedMs=h.elapsed();
  return {version:1 as const,mode:h.p.mode,target:h.p.target,incarnation:state.incarnation,stateDigest,approval,
    ...(h.p.version===2&&{source:h.source,activeSource:h.destination}),
    priorEpochFenced:true,replayAllowed:false,elapsedMs,withinRecoveryWindow:elapsedMs<=h.p.maxRecoveryMs};
}

// Reconciliation only. A matching identity does not say whether later
// operations changed the state. Compare the digest to a retained receipt.
export async function inspectFailover(input:FailoverInputs,installationId?:string){
  try{return await inspect(review(input,installationId))}
  catch(error){
    if(error instanceof Denied)throw error;
    throw new Denied('RECOVERY_REQUIRED');
  }
}

// Only a private, immutable copy of the exact prepared state is retained.
// Its digest is paired with the rotated epoch in the independent journal.
// No bearer credentials, supplied grants or enrollments go in this file.
type Image={version:1;approval:string;issuer:string|null;state:State;snapshotAgeMs:number;lostLabels:number;oldestLostMs:number};
type Permit=ReturnType<typeof verifyFailover>;
function imagePath(h:Handoff,epoch:string){
  return privatePaths(h.paths).backupPath+'.install-'+epoch;
}
function stage(h:Handoff,prior:State,permit?:Permit){
  const {ledger,orgId,approval,position}=h,now=h.live();
  return ledger.stageInstall(orgId,position.incarnation,approval,()=>{
    const {state,snapshotAgeMs,lostLabels,oldestLostMs}=recoverPinnedOrganization(
      ledger,h.paths,position,prior,h.actors,now,h.p.maxLossMs,approval,permit,h.p.interruption);
    const epoch=ledger.inspectRecovered(orgId,h.actors,state,approval);
    const image:Image={version:1,approval,issuer:permit?.issuer??null,state,snapshotAgeMs,lostLabels,oldestLostMs};
    const fileDigest=publishArtifact(imagePath(h,epoch),image,undefined);
    return {epoch,approval,stateDigest:digest(state),fileDigest};
  });
}
function image(h:Handoff,pin:InstallPin){
  const files=privatePaths(h.paths);
  const bytes=readArtifact(imagePath(h,pin.epoch));
  const backup=readArtifact(files.backupPath);
  requireThat(bytesDigest(bytes)===pin.fileDigest&&bytesDigest(backup)===h.position.backupDigest&&
    bytesDigest(readArtifact(files.witnessPath))===h.position.witnessDigest,'STALE_RECOVERY_WITNESS',409);
  const data=JSON.parse(bytes.toString('utf8')) as Image;
  requireThat(data.version===1&&data.approval===h.approval&&data.state.incarnation===pin.epoch&&
    data.state.orgId===h.orgId&&digest(data.state)===pin.stateDigest,'RECOVERY_REQUIRED',409);
  // A separately authorized absent installation can occur long after
  // staging. Recheck the original backup time on each side of the write.
  // Inspection of an installed image does not authorize another write.
  const at=JSON.parse(backup.toString('utf8'))?.copy?.at;
  function measureLoss(){
    const age=recoverySnapshotAge(at,h.live(),h.p.maxLossMs);
    requireThat(age>=data.snapshotAgeMs,'INVALID_SNAPSHOT',409);
    return {snapshotAgeMs:age,lostLabels:data.lostLabels,
      oldestLostMs:data.lostLabels?data.oldestLostMs+age-data.snapshotAgeMs:0};
  }
  return {...data,measureLoss,snapshotAt:at as number};
}

function checkRetainedTarget(h:Handoff){
  const retained=h.ledger.servicePosition(h.orgId);
  if(!retained){
    requireThat(h.p.version===1&&!h.p.interruption,'STALE_RECOVERY_WITNESS',409);
    return;
  }
  const paths=privatePaths(h.paths),root=dirname(dirname(paths.backupPath));
  const name=h.orgId+'-'+h.position.incarnation+'.json';
  const host=h.primary.options.host;
  const pending='pending' in retained.value&&retained.value.interrupted;
  const matches=h.p.interruption?pending&&h.p.interruption.stamp===retained.stamp&&
    h.p.interruption.source===pending.source&&h.p.interruption.reservedAt===pending.at&&digest(pending.prior)===digest(h.position):
    digest(retained.value)===digest(h.position);
  requireThat(retained.profile===digest(['rig.witnessed.service.v1',h.p.run,root,host,fixtureUser])&&
    (retained.source===undefined?h.p.version===1:retained.source===h.source)&&
    retained.epoch===h.position.incarnation&&matches&&
    paths.backupPath===join(root,h.p.run+'-backup',name)&&paths.witnessPath===join(root,h.p.run+'-witness',name)&&
    (!h.standby||h.standby.options.host===host),'STALE_RECOVERY_WITNESS',409);
}
function projected(pin:InstallPin,status:PendingFailover['status']):PendingFailover{
  return {version:1,approval:pin.approval,incarnation:pin.epoch,stateDigest:pin.stateDigest,status};
}
function unchanged(h:Handoff,s:State){
  return s.incarnation===h.position.incarnation&&digest(s)===h.position.stateDigest;
}
async function pendingState(h:Handoff,pin:InstallPin,lock:boolean){
  return scoped(h.primary,h.sourceName,h.orgId,lock,async source=>{
    const prior=await read(source,h.orgId,lock);
    async function observe(db:PoolClient){
      const result=await db.query('SELECT state FROM public.team_lab WHERE org_id=$1'+(lock?' FOR UPDATE':''),[h.orgId]);
      if(result.rowCount===0&&h.standby)return projected(pin,'absent');
      requireThat(result.rowCount===1&&digest(result.rows[0].state)===pin.stateDigest,'RECOVERY_REQUIRED',409);
      return projected(pin,'installed');
    }
    if(!h.standby)return unchanged(h,prior)?projected(pin,'absent'):observe(source);
    requireThat(unchanged(h,prior),'SOURCE_CHANGED',409);
    return scoped(h.standby,h.standbyName,h.orgId,lock,observe);
  });
}
// Read-only. Any unexpected row, missing authority, or changed source is
// unresolved, never evidence that an install should be repeated.
export async function inspectPendingFailover(input:FailoverInputs,installationId?:string){
  try{
    const h=review(input,installationId);
    const pin=h.ledger.pendingInstall(h.orgId,h.approval);
    image(h,pin);
    const result=await pendingState(h,pin,false);
    requireThat(digest(pin)===digest(h.ledger.pendingInstall(h.orgId,h.approval)),'RECOVERY_REQUIRED',409);
    return result;
  }catch(error){
    if(error instanceof Denied)throw error;
    throw new Denied('RECOVERY_REQUIRED');
  }
}

async function install(h:Handoff,action:Action,permit?:Permit){
  const {orgId,primary,standby,standbyName,ledger,position,approval}=h;
  const live=()=>{permit?.live();h.live()};
  live();
  checkRetainedTarget(h);
  let pin:InstallPin|undefined;
  let atWrite:Pick<Image,'snapshotAgeMs'|'lostLabels'|'oldestLostMs'>|undefined;
  if(action==='install'){
    requireThat(ledger.checkAuthority(orgId)===position.incarnation,'WRITER_FENCED',409);
  }else{
    pin=ledger.pendingInstall(orgId,approval);
    requireThat((action.status==='absent'||action.status==='installed')&&digest(projected(pin,action.status))===digest(action),
      'RECOVERY_REQUIRED',409);
    const staged=image(h,pin);
    requireThat(staged.issuer===(permit?.issuer??null),'RECOVERY_REQUIRED',409);
    if(action.status==='absent')staged.measureLoss();
  }
  try{
    if(action==='install'||action.status==='absent'){
      await scoped(primary,h.sourceName,orgId,true,async source=>{
        const prior=await read(source,orgId,true);
        requireThat(unchanged(h,prior),'SOURCE_CHANGED',409);
        async function assign(db:PoolClient){
          if(standby){
            const reservation=await db.query(`INSERT INTO public.team_lab(org_id,state) VALUES($1,$2)
              ON CONFLICT DO NOTHING`,[orgId,{orgId}]);
            requireThat(reservation.rowCount===1,'STANDBY_OCCUPIED',409);
            requireThat(unchanged(h,await read(source,orgId,true)),'SOURCE_CHANGED',409);
          }
          live();
          if(!pin)pin=stage(h,prior,permit);
          requireThat(digest(ledger.pendingInstall(orgId,approval))===digest(pin),'RECOVERY_REQUIRED',409);
          const {state,measureLoss}=image(h,pin);
          live();
          measureLoss();
          const installed=await db.query(`UPDATE public.team_lab SET state=$2 WHERE org_id=$1 AND state=$3::jsonb
            RETURNING state`,[orgId,state,standby?{orgId}:prior]);
          requireThat(installed.rowCount===1&&digest(installed.rows[0].state)===pin.stateDigest,'RECOVERY_REQUIRED',409);
          live();
          atWrite=measureLoss();
        }
        return standby?scoped(standby,standbyName,orgId,true,assign):assign(source);
      });
    }
    // Both normal and interrupted installations require fresh readback
    // before the replacement service can bind to the new authority.
    requireThat(pin&&(await pendingState(h,pin,true)).status==='installed','RECOVERY_REQUIRED',409);
    const {state,snapshotAt,snapshotAgeMs,lostLabels,oldestLostMs}=image(h,pin);
    live();
    ledger.finishInstall(orgId,pin,h.actors,state,h.destination);
    const receipt=await inspect(h,pin.stateDigest);
    live();
    // An already installed image proves its identity, not when the
    // interrupted writer committed. Distinguish the two readings even
    // if both happen to fall on the same millisecond.
    const loss=atWrite??{snapshotAgeMs,lostLabels,oldestLostMs};
    const lossMeasurement={version:1 as const,basis:atWrite?'before_commit' as const:'staged_image' as const,
      snapshotAt,measuredAt:snapshotAt+loss.snapshotAgeMs};
    return {...receipt,...loss,lossMeasurement};
  }catch(error){
    if(pin)throw new Denied('RECOVERY_OUTCOME_UNKNOWN');
    if(error instanceof Denied)throw error;
    throw new Denied('RECOVERY_REQUIRED');
  }
}
export async function failoverFixture(input:FailoverInputs){
  requireDisposableBuild();
  return install(review(input),'install');
}
export async function completePendingFailover(input:FailoverInputs,pin:PendingFailover){
  requireDisposableBuild();
  requireThat(pin?.version===1,'RECOVERY_REQUIRED',409);
  return install(review(input),structuredClone(pin));
}
export function failoverSigningBytes(input:FailoverInputs,action:Action,role:Role,installationId:string){
  const h=review(input,installationId);
  h.live();
  checkRetainedTarget(h);
  return signingBytes(h.approval,action,role,installationId);
}
export function reviewFailover(input:FailoverInputs,action:Action,installationId:string){
  const h=review(input,installationId);
  checkRetainedTarget(h);
  const now=h.live();
  if(action==='install'){
    reviewReplacement(h.ledger,h.paths,h.position,h.actors,now,h.p.maxLossMs,h.p.interruption);
  }else{
    const pin=h.ledger.pendingInstall(h.orgId,h.approval);
    requireThat(digest(projected(pin,action.status))===digest(action),'RECOVERY_REQUIRED',409);
    const staged=image(h,pin);
    if(action.status==='absent')staged.measureLoss();
  }
  const operator=signingBytes(h.approval,action,'operator',installationId);
  const reviewer=signingBytes(h.approval,action,'reviewer',installationId);
  return {version:1 as const,profile:h.p,installationId,operation:action,approval:h.approval,
    rosterDigest:digest(h.actors.map(digest).sort()),active:h.actors.filter(a=>a.active).length,
    inactive:h.actors.filter(a=>!a.active).length,grants:0,
    requestDigest:request(h.approval,action,installationId),
    signingBytes:{operator:operator.toString('base64'),reviewer:reviewer.toString('base64')}};
}
async function signed(input:FailoverInputs,action:Action,authorization:FailoverAuthorization,fixtureRoot?:FailoverRoot){
  const h=review(input,authorization.installationId),request=structuredClone(action);
  const permit=verifyFailover(h.approval,h.actors,request,authorization,fixtureRoot);
  return install(h,request,permit);
}
export async function failoverSigned(input:FailoverInputs,action:Action,authorization:FailoverAuthorization){
  return signed(input,action,authorization);
}
// Provisioned synthetic keys only work within the exact disposable
// profile. They never become roots for the independently built entry.
export async function failoverFixtureApproval(input:FailoverInputs,action:Action,authorization:FailoverAuthorization,
  fixtureKeys:FailoverRoot){
  requireThat(fixtureKeys&&validId(fixtureKeys.installationId),'UNKNOWN_AUTHORITY',409);
  return signed(input,action,authorization,structuredClone(fixtureKeys));
}

function privateRoot(path:string){
  const stat=lstatSync(path);
  requireThat(path===realpathSync(path)&&stat.isDirectory()&&stat.uid===process.getuid?.()&&(stat.mode&0o777)===0o700,
    'INVALID_RECOVERY_DIRECTORY');
}
export function checkWitnessProfile(run:string,root:string,host:string|undefined,database:string|undefined,user:string|undefined){
  requireThat(typeof run==='string'&&/^rig-verify-[a-f0-9]{20}$/.test(run)&&process.env.RIG_SERVICE_REHEARSAL===run&&
    (host==='db'||host==='127.0.0.1')&&user===fixtureUser&&
    (database==='harness'||database==='harness_standby_'+run.slice(-20)),
    'CONTROLLED_PROFILE_REQUIRED',403);
  privateRoot(root);
  return database;
}

// Inspect one interrupted ordinary write. This is not an install receipt
// or a decision to retry. The signed installation rechecks the entire
// position under the source row lock before rotating the writer epoch.
export async function inspectInterruption(input:{run:string;root:string;pool:Pool;ledger:FixtureLedger;orgId:string}){
  const {run,root,pool,ledger,orgId}=input;
  requireThat(validId(orgId),'UNKNOWN_AUTHORITY',409);
  const {host,user}=pool.options;
  const database=checkWitnessProfile(run,root,host,pool.options.database,user);
  const initial=ledger.interruptedPosition(orgId);
  const {incarnation}=initial.position;
  requireThat(initial.profile===digest(['rig.witnessed.service.v1',run,root,host,user])&&
    initial.interruption.source===(database==='harness'?'service':'standby')&&validId(incarnation),
    'STALE_RECOVERY_WITNESS',409);
  const name=orgId+'-'+incarnation+'.json';
  const paths={backupPath:join(root,run+'-backup',name),witnessPath:join(root,run+'-witness',name)};
  const result=await scoped(pool,database,orgId,false,async db=>{
    const state=await read(db,orgId,false);
    return inspectInterruptedWrite(ledger,paths,state,Date.now());
  });
  requireThat(result.interruption.stamp===initial.interruption.stamp&&
    ledger.interruptedPosition(orgId).interruption.stamp===initial.interruption.stamp,'STALE_RECOVERY_WITNESS',409);
  return {version:1 as const,...result};
}

// Attach only to an unused fresh row, an independently sealed installation,
// or an exact acknowledged position. Never adopt arbitrary existing data.
// Each accepted commit gets its own snapshot. A lost acknowledgement
// quarantines this organization instead of quietly stopping publication.
export async function witnessedService(input:{run:string;root:string;pool:Pool;ledger:FixtureLedger;actors:Identity[];
  current?:()=>void}){
  const {run,root,pool,ledger,actors,current}=input;
  current?.();
  const {host,user}=pool.options;
  const database=checkWitnessProfile(run,root,host,pool.options.database,user);
  checkPool(pool,database);
  const source=database==='harness'?'service' as const:'standby' as const;
  const profile=digest(['rig.witnessed.service.v1',run,root,host,user]);
  const base=postgresStore(pool,{requireExisting:true});
  const records=new Map<string,{store:Store;position:()=>RecoveryPosition;paths:RecoveryPaths}>();
  function directory(kind:string){
    const dir=join(root,run+'-'+kind);
    mkdirSync(dir,{mode:0o700,recursive:true});
    privateRoot(dir);
    return dir;
  }
  const backup=directory('backup'),witnessRoot=directory('witness');
  function check(){
    current?.();
    checkWitnessProfile(run,root,host,database,user);
    requireThat(pool.options.host===host,'CONTROLLED_DATABASE_REQUIRED',403);
    checkPool(pool,database);
    privateRoot(backup);
    privateRoot(witnessRoot);
  }
  const orgs=new Set(actors.filter(a=>a.active).map(a=>a.orgId));
  requireThat(orgs.size>0,'UNKNOWN_AUTHORITY',409);
  for(const org of orgs){
    requireThat(validId(org),'UNKNOWN_AUTHORITY',409);
    const attached=await scoped(pool,database,org,true,async db=>{
      const state=await read(db,org,true),epoch=state.incarnation;
      const roster=actors.filter(a=>a.orgId===org);
      const saved=ledger.servicePosition(org);
      requireThat(database==='harness'||saved,'RECOVERY_REQUIRED',409);
      requireThat(!saved||saved.profile===profile&&saved.epoch===epoch&&(!saved.source||saved.source===source)&&
        ('version' in saved.value||'installed' in saved.value),'RECOVERY_REQUIRED',409);
      const prior=saved&&'version' in saved.value?saved.value:undefined;
      const expected=prior?.stateDigest??(saved&&'installed' in saved.value?saved.value.installed:digest(fresh(org,epoch)));
      requireThat(expected===digest(state),'STALE_RECOVERY_WITNESS',409);
      // Only an exact database attachment may record a roster withdrawal.
      requireThat(ledger.checkAuthority(org,roster,state)===epoch,'RECOVERY_REQUIRED',409);
      const name=org+'-'+epoch+'.json';
      const paths={backupPath:join(backup,name),witnessPath:join(witnessRoot,name)};
      const witness=serviceRehearsal(org,ledger,Date.now,paths,prior);
      let stamp=saved?.stamp;
      function assertCurrent(current?:State){
        check();
        requireThat(stamp&&ledger.servicePosition(org)?.stamp===stamp,'STALE_RECOVERY_WITNESS',409);
        if(current)ledger.observeForWitness(org,current,stamp);
      }
      function reserve(previous?:RecoveryPosition){
        current?.();
        stamp=ledger.reservePosition(org,epoch,profile,stamp,source,previous);
      }
      function retain(position:RecoveryPosition){
        current?.();
        stamp=ledger.publishPosition(org,epoch,profile,stamp,position,source);
      }
      check();
      witness.assertWritable(state);
      reserve(witness.priorForReservation(state,roster));
      if(prior)witness.beginMutation();
      witness.acknowledge(state,roster);
      witness.snapshot(state);
      retain(witness.currentPosition());
      const store=witnessedStore(org,base,actors,witness,{assertCurrent,reserve,retain});
      return {store,paths,position:()=>{assertCurrent();return witness.currentPosition()},stamp};
    });
    requireThat(attached.stamp,'RECOVERY_REQUIRED',409);
    ledger.attachWitness(org,attached.stamp);
    records.set(org,attached);
  }
  const get=(org:string)=>{
    const row=records.get(org);
    requireThat(row,'RECOVERY_REQUIRED',409);
    return row;
  };
  const store:Store={
    mutate:(org,epoch,write)=>get(org).store.mutate(org,epoch,write),
    mutateTimed:(org,epoch,write)=>get(org).store.mutateTimed!(org,epoch,write)
  };
  return {store,position:(org:string)=>get(org).position(),paths:(org:string)=>({...get(org).paths})};
}
