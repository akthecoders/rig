// Installation-side provisioning only. No signing keys, service, runtime
// selection or execution switch live here. Each signature covers one job
// slot and one installation. Only the supervisor allocates the run ID.
import {KeyObject,verify} from 'node:crypto';
import {closeSync,constants,fstatSync,fsyncSync,lstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {canonical,decodeIntegerRecord,digest,id,only} from '../contracts.ts';
import {evidencePath,gateDigest} from '../isolation.ts';
import {installationPolicy} from './installation.ts';
import {ensure,sha,supervisorDigest,supervisorJob,validateLease,type Admission,
  type Authority,type JobPin,type NodeJob,type Review} from './supervisor-policy.ts';

type Domain='operator'|'fixture';
type Role='operator'|'reviewer';
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const uuid=z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
const instant=z.number().int().positive();
const endpoint=z.enum(['system-socket','docker-desktop-socket']);
const jobPin=z.strictObject({
  version:z.literal(1),projectId:uuid,packetDigest:hash,attemptId:uuid,epoch:instant,
  stage:z.enum(['baseline','candidate','withheld','retest']),
  checkId:z.enum(['unit','contract','independent-unit','independent-contract','negative-case']),
  inputsDigest:hash,slot:hash,jobDigest:hash,maxSeconds:instant.max(180),maxOutputBytes:instant.min(1024).max(65536)
}).refine(job=>{
  const visible=job.checkId==='unit'||job.checkId==='contract';
  return (job.stage==='retest'||(job.stage==='withheld'?!visible:visible))&&
    job.slot===digest(['rig.node-job.v1',job.projectId,job.attemptId,job.epoch,job.stage,job.checkId]);
});
const scope=z.strictObject({anchor:hash,installationId:uuid,approvalId:uuid,reviewDigest:hash,
  endpoint,runtimeDigest:hash,issuedAt:instant,expiresAt:instant,declarationDigest:hash.optional()});
const planned=scope.extend({version:z.literal(1),domain:z.enum(['operator','fixture']),job:jobPin,
  supervisorDigest:hash,gateDigest:hash,approvalsDigest:hash}).refine(p=>
    p.expiresAt>p.issuedAt&&p.expiresAt-p.issuedAt<=300_000);
export type GrantScope=z.infer<typeof scope>;
export type GrantPlan=z.infer<typeof planned>;
export type SignedGrant={plan:GrantPlan;operatorSignature:Buffer;reviewerSignature:Buffer};
export type Installation={
  installationId:string;projectId:string;runtimeDigest:string;endpoint:Admission['endpoint'];
  operatorKey:KeyObject;reviewerKey:KeyObject;journalPath:string;witnessPath:string;
  authorized:(plan:GrantPlan)=>boolean;
  declaration?:string;reviewEvidence?:unknown;declarationCurrent?:(digest:string)=>boolean;
};
type FixtureLease=Admission&{evidence:'fixture'};

function bytes(file:string|URL){
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const before=fstatSync(fd,{bigint:true});
    ensure(before.isFile()&&before.nlink===1n&&before.size>0n&&before.size<=262144n);
    const buf=Buffer.alloc(Number(before.size)+1);
    ensure(readSync(fd,buf)===buf.length-1);
    const after=fstatSync(fd,{bigint:true});
    ensure(after.size===before.size&&after.mtimeNs===before.mtimeNs&&after.ctimeNs===before.ctimeNs);
    return buf.subarray(0,-1);
  }finally{closeSync(fd)}
}
const moduleSource=new URL('./approvals.ts',import.meta.url);
const installed=sha(bytes(moduleSource));
function fingerprint(){
  ensure(sha(bytes(moduleSource))===installed);
  return {supervisorDigest:supervisorDigest(),gateDigest:gateDigest(),approvalsDigest:installed};
}
// verificationReview.planned supplies the same JobPin without disclosing
// independent test sources. On dispatch the supervisor derives it again
// from the exact bytes, test path, packet and budgets.
export function grantPlan(input:NodeJob|JobPin,selection:GrantScope,domain:Domain):GrantPlan{
  const job='files' in input?supervisorJob(input):input;
  return planned.parse({version:1,...scope.parse(selection),domain,job,...fingerprint()});
}
export function signatureBytes(plan:GrantPlan,role:Role){
  ensure(role==='operator'||role==='reviewer');
  return Buffer.from(canonical(['rig.supervisor.approval.v1',role,planned.parse(plan)]));
}

function operatorPolicy(config:Installation,anchor:string){
  try{
    const policy=installationPolicy(config,anchor);
    if(!policy)return;
    const item=decodeIntegerRecord(new TextDecoder('utf-8',{fatal:true}).decode(bytes(evidencePath)));
    if(item.schema===2&&item.verdict==='passed'&&item.requestedMode==='tasks'&&item.gateDigest===gateDigest()&&
      item.runtimeDigest===config.runtimeDigest&&item.guest?.endpoint===config.endpoint&&
      Date.parse(item.recordedAt)<=policy.issuedAt&&policy.current())return policy;
  }catch{/* No alternate evidence, endpoint or runtime. */}
}
function live(config:Installation,plan:GrantPlan,policy:ReturnType<typeof operatorPolicy>){
  try{
    if(plan.domain==='operator'&&(!policy||policy.declarationDigest!==plan.declarationDigest||
      plan.issuedAt<policy.issuedAt||plan.expiresAt>policy.expiresAt||!policy.current()))return false;
    if(config.authorized(structuredClone(plan))!==true)return false;
    const pin=fingerprint();
    if(plan.supervisorDigest!==pin.supervisorDigest||plan.gateDigest!==pin.gateDigest||
        plan.approvalsDigest!==pin.approvalsDigest)return false;
    return plan.domain==='fixture'?plan.declarationDigest===undefined:policy?.current()===true;
  }catch{return false}
}

const mainSchema='CREATE TABLE grants(seq INTEGER PRIMARY KEY,body TEXT NOT NULL,stamp TEXT NOT NULL) STRICT';
const witnessSchema='CREATE TABLE head(id INTEGER PRIMARY KEY CHECK(id=1),anchor TEXT NOT NULL,seq INTEGER NOT NULL,stamp TEXT NOT NULL) STRICT';
function privateIdentity(path:string,folder=false){
  const stat=lstatSync(path,{bigint:true});
  ensure(realpathSync(path)===path&&Number(stat.uid)===process.geteuid?.()&&
    (folder?stat.isDirectory()&&(stat.mode&0o7777n)===0o700n:
      stat.isFile()&&stat.nlink===1n&&(stat.mode&0o7777n)===0o600n&&stat.size<16n*1024n*1024n));
  return [stat.dev,stat.ino,stat.birthtimeNs].join(':');
}
function keyPin(key:KeyObject){
  ensure(key instanceof KeyObject&&key.type==='public'&&key.asymmetricKeyType==='ed25519');
  return sha(key.export({format:'der',type:'spki'}));
}
// Even a read-only SQLite open may create shared memory for a WAL file.
// Inspect only a complete rollback-mode database, with no sidecars.
export function initialDatabase(path:string,identity:string){
  for(const suffix of ['-wal','-shm','-journal'])ensure(!lstatSync(path+suffix,{throwIfNoEntry:false}));
  const fd=openSync(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
  try{
    const s=fstatSync(fd,{bigint:true}),header=Buffer.alloc(20);
    ensure(s.isFile()&&[s.dev,s.ino,s.birthtimeNs].join(':')===identity&&
      readSync(fd,header)===20&&header.subarray(0,16).equals(Buffer.from('SQLite format 3\0'))&&
      header[18]===1&&header[19]===1&&privateIdentity(path)===identity);
  }finally{closeSync(fd)}
}

function database(config:Installation,domain:Domain,create:boolean,readInitial=false){
  ensure(!create||!readInitial);
  const {journalPath,witnessPath,projectId,installationId,runtimeDigest}=config;
  const operator=keyPin(config.operatorKey),reviewer=keyPin(config.reviewerKey);
  ensure(operator!==reviewer&&id(projectId)&&id(installationId)&&hash.safeParse(runtimeDigest).success&&
    endpoint.safeParse(config.endpoint).success&&(config.endpoint==='system-socket'||process.platform==='darwin')&&
    (domain==='operator'||domain==='fixture')&&typeof config.authorized==='function');
  const paths=[journalPath,witnessPath],dirs=paths.map(path=>dirname(path));
  ensure(paths.every(path=>path.startsWith('/')&&path.isWellFormed()&&path.length<=512&&
    !/[\p{Cc}\p{Cf}?#]/u.test(path))&&dirs[0]!==dirs[1]&&!dirs[0].startsWith(dirs[1]+'/')&&!dirs[1].startsWith(dirs[0]+'/'));
  const folders=dirs.map(path=>privateIdentity(path,true));
  ensure(folders[0]!==folders[1]);
  if(create){
    // Refuse incomplete pairs. Never create a replacement for a lost
    // witness, even if the other side happens to look empty.
    for(const path of paths)for(const suffix of ['','-journal','-wal','-shm'])
      ensure(!lstatSync(path+suffix,{throwIfNoEntry:false}));
    for(const path of paths)closeSync(openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600));
  }
  const files=paths.map(path=>privateIdentity(path));
  ensure(files[0]!==files[1]);
  function guard(){
    for(const [i,path] of paths.entries()){
      ensure(privateIdentity(dirs[i],true)===folders[i]&&privateIdentity(path)===files[i]);
      for(const suffix of ['-wal','-shm','-journal'])if(lstatSync(path+suffix,{throwIfNoEntry:false})){
        ensure(!readInitial&&suffix==='-journal');
        privateIdentity(path+suffix);
      }
    }
  }
  guard();
  const anchor=digest(['rig.node.grants.v1',domain,projectId,installationId,operator,reviewer,
    config.endpoint,runtimeDigest,folders,files]);
  if(readInitial)paths.forEach((path,i)=>initialDatabase(path,files[i]));
  const db=new DatabaseSync(journalPath,{readOnly:readInitial,allowExtension:false,enableDoubleQuotedStringLiterals:false});
  try{
    db.exec('PRAGMA trusted_schema=OFF;PRAGMA temp_store=MEMORY');
    if(readInitial)db.exec('PRAGMA query_only=ON');
    db.prepare('ATTACH DATABASE ? AS witness').run(witnessPath);
    for(const name of ['main','witness']){
      ensure(db.prepare('PRAGMA '+name+'.journal_mode').get()?.journal_mode==='delete');
      db.exec('PRAGMA '+name+'.synchronous=EXTRA');
      ensure(db.prepare('PRAGMA '+name+'.synchronous').get()?.synchronous===3);
    }
    if(create){
      db.exec('BEGIN IMMEDIATE;'+mainSchema+';'+witnessSchema.replace('TABLE head','TABLE witness.head'));
      db.prepare('INSERT INTO witness.head VALUES(1,?,0,?)').run(anchor,anchor);
      db.exec('COMMIT');
      for(const dir of dirs){
        const fd=openSync(dir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
        try{fsyncSync(fd)}finally{closeSync(fd)}
      }
    }
    for(const [name,expected] of [['main',mainSchema],['witness',witnessSchema]]){
      const objects=db.prepare('SELECT sql FROM '+name+'.sqlite_schema LIMIT 2').all();
      ensure(objects.length===1&&objects[0].sql===expected&&db.prepare('PRAGMA '+name+'.quick_check').get()?.quick_check==='ok');
    }
    guard();
    return {db,anchor,guard};
  }catch(error){db.close();throw error}
}

const signature=z.string().regex(/^[A-Za-z0-9+/]{86}==$/);
const entry=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('grant'),at:instant,plan:planned,operatorSignature:signature,reviewerSignature:signature}),
  z.strictObject({kind:z.literal('spend'),at:instant,approvalId:uuid,runId:uuid,requestedAt:instant}),
  z.strictObject({kind:z.literal('cancel'),at:instant,approvalId:uuid})
]);
type Entry=z.infer<typeof entry>;
type Grant={plan:GrantPlan;recordedAt:number;deadline:number;lease?:Admission;cancelled:boolean};
type Verified={body:string;stamp:string;event:Entry;deadline:number};
const maxGrants=512;

// Both databases use SQLite rollback journaling and one attached transaction.
// A lost response after COMMIT is still a spend. The separately retained
// witness detects one-sided rollback. The operator must protect it against
// deletion or joint restoration, and provide a trustworthy clock on restart.
function open(config:Installation,domain:Domain,create=false){
  config=Object.freeze({...config});
  const {db,anchor,guard}=database(config,domain,create);
  const authorization=domain==='operator'?operatorPolicy(config,anchor):undefined;
  // Compare every byte of the previously committed prefix on every read.
  // Cache only successful transactions, never a rejected addition or a
  // lease. Replay always reconstructs spend and cancellation state.
  const history:Verified[]=[];
  let closed=false,busy=false,wall=Date.now(),clockFailed=false;
  const policy=authorization&&Object.freeze({...authorization,current:()=>!closed&&!clockFailed&&authorization.current()});
  function now(){
    const at=Date.now();
    if(!Number.isSafeInteger(at)||at<wall)clockFailed=true;
    ensure(!clockFailed);
    return wall=at;
  }
  function within({plan,deadline}:Grant){
    const at=now();
    return at>=plan.issuedAt&&at<plan.expiresAt&&performance.now()<deadline;
  }
  function transaction<T>(fn:(slots:Map<string,Grant>,grants:Map<string,Grant>,append:(event:Entry)=>void)=>T):T{
    ensure(!closed&&!busy);
    busy=true;
    try{
      guard();
      db.exec('BEGIN IMMEDIATE');
      const head=db.prepare('SELECT * FROM witness.head WHERE id=1').get();
      ensure(head?.anchor===anchor);
      const grants=new Map<string,Grant>(),slots=new Map<string,Grant>(),runs=new Set<string>();
      const additions:Verified[]=[];
      let seq=0,stamp=anchor,lastTime=0;
      function verifyNext(body:string){
        const event=entry.parse(decodeIntegerRecord(body));
        ensure(canonical(event)===body);
        let deadline=0;
        if(event.kind==='grant'){
          for(const role of ['operator','reviewer'] as const){
            const encoded=event[role==='operator'?'operatorSignature':'reviewerSignature'];
            const bytes=Buffer.from(encoded,'base64');
            ensure(bytes.length===64&&bytes.toString('base64')===encoded&&verify(null,signatureBytes(event.plan,role),
              role==='operator'?config.operatorKey:config.reviewerKey,bytes));
          }
          deadline=performance.now()+Math.max(0,event.plan.expiresAt-now());
        }
        const verified={body,stamp:digest([stamp,seq+1,body]),event,deadline};
        additions.push(verified);
        return verified;
      }
      function apply({event,deadline}:Verified){
        ensure(event.at>=lastTime);
        lastTime=event.at;
        if(event.kind==='grant'){
          const {plan}=event;
          ensure(plan.domain===domain&&plan.installationId===config.installationId&&plan.anchor===anchor&&
            plan.job.projectId===config.projectId&&plan.runtimeDigest===config.runtimeDigest&&plan.endpoint===config.endpoint&&
            plan.issuedAt<=event.at&&event.at<plan.expiresAt&&grants.size<maxGrants&&
            !grants.has(plan.approvalId)&&!slots.has(plan.job.slot));
          const grant={plan,recordedAt:event.at,deadline,cancelled:false};
          grants.set(plan.approvalId,grant);
          slots.set(plan.job.slot,grant);
        }else{
          const grant=grants.get(event.approvalId);
          ensure(grant&&!grant.cancelled);
          if(event.kind==='cancel'){grant.cancelled=true;return}
          const {plan,recordedAt}=grant;
          ensure(!grant.lease&&!runs.has(event.runId)&&recordedAt<=event.requestedAt&&event.requestedAt<=event.at&&event.at<plan.expiresAt);
          runs.add(event.runId);
          grant.lease={version:1,approvalId:plan.approvalId,runId:event.runId,reviewDigest:plan.reviewDigest,
            supervisorDigest:plan.supervisorDigest,jobDigest:plan.job.jobDigest,runtimeDigest:plan.runtimeDigest,
            endpoint:plan.endpoint,expiresAt:plan.expiresAt};
        }
      }
      for(const row of db.prepare('SELECT seq,body,stamp FROM main.grants ORDER BY seq LIMIT '+(3*maxGrants+1)).iterate()){
        ensure(row.seq===seq+1&&seq<3*maxGrants&&typeof row.body==='string'&&row.body.length<=4096);
        const verified=history[seq]??verifyNext(row.body);
        ensure(verified.body===row.body&&verified.stamp===row.stamp);
        stamp=verified.stamp;
        seq++;
        apply(verified);
      }
      ensure(seq>=history.length&&head.seq===seq&&head.stamp===stamp&&now()>=lastTime);
      function append(input:Entry){
        const body=canonical(entry.parse(input)),verified=verifyNext(body),next=verified.stamp;
        apply(verified);
        ensure(body.length<=4096&&db.prepare('INSERT INTO main.grants VALUES(?,?,?)').run(seq+1,body,next).changes===1);
        ensure(db.prepare('UPDATE witness.head SET seq=?,stamp=? WHERE id=1 AND anchor=? AND seq=? AND stamp=?')
          .run(seq+1,next,anchor,seq,stamp).changes===1);
      }
      const result=fn(slots,grants,append);
      db.exec('COMMIT');
      history.push(...additions);
      guard();
      return result;
    }catch(error){
      if(db.isTransaction)db.exec('ROLLBACK');
      throw error;
    }finally{busy=false}
  }
  try{transaction(()=>{})}catch(error){db.close();throw error}
  function current(value:Admission){
    try{
      only(value,'version approvalId runId jobDigest supervisorDigest runtimeDigest reviewDigest endpoint expiresAt');
      return transaction((_,grants)=>{
        const grant=grants.get(value.approvalId);
        return !!grant?.lease&&!grant.cancelled&&digest(value)===digest(grant.lease)&&
          within(grant)&&live(config,grant.plan,policy)&&within(grant);
      });
    }catch{return false}
  }
  // Exact witnessed ownership can outlive launch permission. Recovery
  // must still be able to remove this installation's cancelled guest.
  function spent(value:Admission){
    try{
      return transaction((_,grants)=>{
        const lease=grants.get(value.approvalId)?.lease;
        return !!lease&&digest(lease)===digest(value);
      });
    }catch{return false}
  }
  function consume(review:Review){
    try{
      const {runId,requestedAt,supervisorDigest,...job}=structuredClone(review);
      const lease=transaction((slots,_,append)=>{
        const grant=slots.get(job.slot);
        ensure(grant&&!grant.cancelled&&!grant.lease&&digest(jobPin.parse(job))===digest(grant.plan.job)&&
          supervisorDigest===grant.plan.supervisorDigest&&within(grant)&&live(config,grant.plan,policy));
        append({kind:'spend',at:now(),approvalId:grant.plan.approvalId,runId,requestedAt});
        const result=(grant as Grant).lease;
        ensure(result&&within(grant));
        validateLease(result,review);
        return result;
      });
      return current(lease)?lease:undefined;
    }catch{return}
  }
  function record(input:SignedGrant){
    only(input,'plan operatorSignature reviewerSignature');
    const {operatorSignature,reviewerSignature}=input,plan=planned.parse(input.plan);
    ensure(Buffer.isBuffer(operatorSignature)&&operatorSignature.length===64&&
      Buffer.isBuffer(reviewerSignature)&&reviewerSignature.length===64);
    return transaction((_,grants,append)=>{
      append({kind:'grant',plan,at:now(),operatorSignature:operatorSignature.toString('base64'),
        reviewerSignature:reviewerSignature.toString('base64')});
      const grant=grants.get(plan.approvalId);
      ensure(grant&&within(grant)&&live(config,plan,policy)&&within(grant));
      return {approvalId:plan.approvalId};
    });
  }
  function cancel(approvalId:string){
    return transaction((_,grants,append)=>{
      const grant=grants.get(id(approvalId));
      ensure(grant);
      if(!grant.cancelled)append({kind:'cancel',at:now(),approvalId});
      return true;
    });
  }
  function status(approvalId:string){
    return transaction((_,grants)=>{
      const grant=grants.get(id(approvalId));
      if(!grant)return 'missing' as const;
      if(grant.cancelled)return 'cancelled' as const;
      if(grant.lease)return 'spent' as const;
      if(!within(grant))return 'expired' as const;
      return live(config,grant.plan,policy)&&within(grant)?'ready' as const:'denied' as const;
    });
  }
  return {anchor,record,cancel,status,consume,current,spent,policy,close(){
    ensure(!busy);
    if(!closed){closed=true;db.close()}
  }};
}

// Lost the first provisioning reply. This lookup cannot recover an
// authority after use, attach a declaration or spend a grant.
export function initialApprovalAnchor(config:Installation){
  const {db,guard,anchor}=database(config,'operator',false,true);
  try{
    db.exec('BEGIN');
    const head=db.prepare('SELECT anchor,seq,stamp FROM witness.head WHERE id=1').get();
    ensure(head?.anchor===anchor&&head.seq===0&&head.stamp===anchor&&
      !db.prepare('SELECT 1 FROM grants LIMIT 1').get());
    guard();
    return anchor;
  }finally{db.close()}
}

export function provisionApprovals(config:Installation,domain:Domain){
  const store=open(config,domain,true);
  store.close();
  return {anchor:store.anchor};
}
const installedAuthorities=new WeakMap<Authority,{spent:(lease:Admission)=>boolean;policy:ReturnType<typeof operatorPolicy>}>();
export function isInstalledAuthority(value:unknown):value is Authority{
  return installedAuthorities.has(value as Authority);
}
export function spentHere(authority:Authority|undefined,lease:Admission){
  const installed=authority&&installedAuthorities.get(authority);
  return !!installed&&installed.spent(lease)&&installed.policy?.current()===true;
}
export function fixedJobAllowed(authority:Authority|undefined){
  const policy=authority&&installedAuthorities.get(authority)?.policy;
  return !!policy&&policy.current()&&Date.now()<policy.expiresAt;
}
export function installAuthority(config:Installation){
  const {consume,current,spent,policy,...controls}=open(config,'operator');
  function bind(value:Authority){
    const authority=Object.freeze(value);
    installedAuthorities.set(authority,{spent,policy});
    return authority;
  }
  // Additional delivery checks may only narrow the signed installation.
  // Neither a caller-supplied lease nor a substitute current() is trusted.
  function restrict({allow,retain}:{allow:(request:Review)=>boolean;retain:(lease:Admission)=>boolean}){
    return bind({
      consume(request){
        const exact=structuredClone(request);
        if(allow(structuredClone(exact))!==true)return;
        const lease=consume(exact);
        return lease&&retain(structuredClone(lease))===true?lease:undefined;
      },
      current(lease){
        const exact=structuredClone(lease);
        return retain(structuredClone(exact))===true&&current(exact);
      }
    });
  }
  return {...controls,authority:bind({consume,current}),restrict,
    ...(policy&&{declarationDigest:policy.declarationDigest,expiresAt:policy.expiresAt})};
}
export function qualificationApprovals(config:Installation){
  const {consume,current,spent:_,policy:_policy,...controls}=open(config,'fixture');
  return {...controls,
    exercise(review:Review):FixtureLease|undefined{
      const lease=consume(review);
      return lease&&{...lease,evidence:'fixture'};
    },
    fixtureCurrent(input:FixtureLease){
      if(input?.evidence!=='fixture')return false;
      const {evidence,...lease}=input;
      return current(lease);
    }};
}
