// One private operator request in the stopped control container's volume.
// No public listener, startup key enrollment, signing, automatic retry,
// database provisioning or target selection by URL.
import {fstatSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import pg from 'pg';
import {bytesDigest,Denied,digest,fields,fixtureIdentity,object,requireThat,validId,type Data} from './team-access.ts';
import {failoverSigned,inspectFailover,inspectInterruption,inspectPendingFailover,reviewFailover,type FailoverProfile} from './failover.ts';
import {journalPath,serviceIdentity,serviceRoot,serviceSession} from './failover-session.ts';
import {FixtureLedger} from './ledger.ts';
import {readArtifact} from './recovery-files.ts';
import type {Action} from './failover-authority.ts';

async function input(){
  const source=fstatSync(0);
  requireThat(process.argv.length===2&&!process.stdin.isTTY&&(source.isFIFO()||source.isSocket()));
  const chunks:Buffer[]=[];
  let size=0,bytes:Buffer|undefined;
  try{
    for await(const chunk of process.stdin){
      requireThat(Buffer.isBuffer(chunk)&&(size+=chunk.length)<=128*1024);
      chunks.push(chunk);
    }
    bytes=Buffer.concat(chunks);
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    const data:unknown=JSON.parse(text);
    requireThat(object(data));
    const stack:Set<string>[]=[];
    for(const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}\[\]]|-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?/gu)){
      if(token==='{'||token==='['){
        requireThat(stack.length<24);
        stack.push(new Set());
      }else if(token==='}'||token===']')stack.pop();
      else if(token.endsWith(':')){
        const key=JSON.parse(token.slice(0,-1)),keys=stack.at(-1)!;
        requireThat(!keys.has(key)&&!['__proto__','constructor','prototype'].includes(key));
        keys.add(key);
      }else if(!token.startsWith('"'))requireThat(/^(?:0|[1-9]\d*)$/.test(token)&&Number.isSafeInteger(Number(token)));
    }
    return data;
  }finally{
    for(const chunk of chunks)chunk.fill(0);
    bytes?.fill(0);
  }
}

// The issuer can withdraw its retained request during the handoff. This
// commitment alone grants nothing. The installed public keys verify both
// signatures and the exact disposition of a previous interruption.
function retention(run:string,org:string,current:()=>void){
  const folder=join(serviceRoot,run+'-approval'),path=join(folder,org+'.sha256');
  const stamp=()=>{
    current();
    const parent=serviceIdentity(folder,true),file=serviceIdentity(path),info=lstatSync(path,{bigint:true});
    requireThat(info.size===64n||info.size===65n,'UNKNOWN_AUTHORITY',409);
    return [parent,file,info.size,info.ctimeNs,info.mtimeNs].join('/');
  };
  const original=stamp();
  return (pin:string)=>{
    if(stamp()!==original)return false;
    const bytes=readArtifact(path);
    return (bytes.equals(Buffer.from(pin))||bytes.equals(Buffer.from(pin+'\n')))&&stamp()===original;
  };
}

function artifacts(run:string,org:string,incarnation:string){
  requireThat(validId(org)&&validId(incarnation));
  const backup=join(serviceRoot,run+'-backup'),witness=join(serviceRoot,run+'-witness');
  const name=org+'-'+incarnation+'.json';
  const base=serviceIdentity(backup,true),replica=serviceIdentity(witness,true);
  return {
    paths:{backupPath:join(backup,name),witnessPath:join(witness,name)},
    stable(){
      requireThat(serviceIdentity(backup,true)===base&&serviceIdentity(witness,true)===replica,
        'STALE_RECOVERY_WITNESS',409);
    }
  };
}

async function perform(data:Data,session:ReturnType<typeof serviceSession>,ledger:FixtureLedger,current:()=>void){
  const {action,installationId,version}=data,{run,host,user}=session;
  requireThat(version===1);
  if(action==='position'){
    fields(data,['version','action','orgId']);
    const {orgId}=data;
    requireThat(validId(orgId));
    const row=ledger.servicePosition(orgId);
    requireThat(row&&row.profile===digest(['rig.witnessed.service.v1',run,serviceRoot,host,user])&&
      row.epoch===ledger.checkAuthority(orgId)&&'version' in row.value&&row.value.orgId===orgId&&
      row.value.incarnation===row.epoch&&row.value.head===ledger.head(orgId),'STALE_RECOVERY_WITNESS',409);
    const {paths,stable}=artifacts(run,orgId,row.epoch);
    requireThat(bytesDigest(readArtifact(paths.backupPath))===row.value.backupDigest&&
      bytesDigest(readArtifact(paths.witnessPath))===row.value.witnessDigest,'STALE_RECOVERY_WITNESS',409);
    stable();
    return {version,position:row.value,...(row.source&&{source:row.source})};
  }
  const password=process.env.PGPASSWORD;
  requireThat(action==='prepare'||!!password,'CONTROLLED_DATABASE_REQUIRED',403);
  const options={host,user,password,port:5432,connectionTimeoutMillis:5000,max:1,statement_timeout:5000};
  const replica='harness_standby_'+run.slice(-20);
  if(action==='interruption'){
    fields(data,['version','action','orgId']);
    const {orgId}=data;
    requireThat(validId(orgId));
    const {position,interruption}=ledger.interruptedPosition(orgId);
    const {stable}=artifacts(run,orgId,position.incarnation);
    const pool=new pg.Pool({...options,database:interruption.source==='standby'?replica:'harness'});
    try{
      const observed=await inspectInterruption({ledger,run,orgId,root:serviceRoot,pool});
      stable();
      requireThat(observed.interruption.stamp===interruption.stamp,'STALE_RECOVERY_WITNESS',409);
      return observed;
    }finally{await pool.end()}
  }
  requireThat(action==='inspect'||action==='pending'||action==='prepare'||action==='execute');
  fields(data,['version','action','profile','installationId','actors',
    ...(action==='prepare'||action==='execute'?['operation']:[]),...(action==='execute'?['authorization']:[])]);
  const {profile,actors,operation,authorization}=data;
  requireThat(validId(installationId)&&object(profile)&&profile.run===run&&validId(profile.orgId)&&
    object(profile.position)&&validId(profile.position.incarnation)&&Array.isArray(actors)&&actors.length>0&&actors.length<=256);
  const org=profile.orgId;
  const roster=actors.map(item=>{
    const actor=fixtureIdentity(item,Date.now());
    requireThat(actor.active===item.active&&actor.orgId===org&&actor.grants?.length===0);
    return actor;
  });
  const {paths,stable}=artifacts(run,org,profile.position.incarnation);
  const slot=profile.version===2?profile.source:object(profile.interruption)?profile.interruption.source:'service';
  requireThat(slot==='service'||slot==='standby','CONTROLLED_PROFILE_REQUIRED',403);
  const source=slot==='standby'?replica:'harness';
  const primary=new pg.Pool({...options,database:source});
  const standby=profile.target==='standby'?new pg.Pool({...options,database:replica}):undefined;
  try{
    const setup={profile:profile as FailoverProfile,actors:roster,primary,standby,ledger,paths};
    const owner=ledger.servicePosition(org);
    requireThat(owner&&owner.profile===digest(['rig.witnessed.service.v1',run,serviceRoot,host,user]),
      'STALE_RECOVERY_WITNESS',409);
    if(action==='inspect')return await inspectFailover(setup,installationId);
    if(action==='pending')return await inspectPendingFailover(setup,installationId);
    requireThat(operation==='install'||object(operation));
    const op=operation as Action;
    const reviewed=reviewFailover(setup,op,installationId);
    stable();
    if(action==='prepare')return reviewed;
    fields(authorization,['operatorSignature','reviewerSignature']);
    const {operatorSignature,reviewerSignature}=authorization;
    requireThat(typeof operatorSignature==='string'&&typeof reviewerSignature==='string');
    const retained=retention(run,org,()=>{current();stable()});
    return await failoverSigned(setup,op,{installationId,operatorSignature,reviewerSignature,
      current:pin=>pin===reviewed.requestDigest&&retained(pin)});
  }finally{
    await Promise.all([primary.end(),standby?.end()]);
  }
}

async function operate(){
  process.umask(0o077);
  const data=await input(),session=serviceSession('operator');
  try{
    const file=serviceIdentity(journalPath);
    const current=()=>{
      session.current();
      requireThat(serviceIdentity(journalPath)===file,'RECOVERY_REQUIRED',409);
    };
    const ledger=new FixtureLedger(journalPath,Date.now,{operator:data.action==='execute'?'install':'inspect'});
    try{
      current();
      const response=await perform(data,session,ledger,current);
      current();
      return response;
    }finally{ledger.close()}
  }finally{session.close()}
}

if(import.meta.main){
  try{process.stdout.write(JSON.stringify(await operate())+'\n')}
  catch(error){
    const reason=error instanceof Denied&&/^[A-Z_]{3,48}$/.test(error.message)?error.message:'RECOVERY_REQUIRED';
    process.stderr.write('Controlled handoff unavailable ('+reason+'). Inspect the retained state before another decision.\n');
    process.exitCode=1;
  }
}
