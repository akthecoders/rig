// Process lease for the controlled service volume. Neither side can evict
// a live process. SQLite releases the lock on process death. A lost
// installation is not bootstrapped by the offline handoff command.
import {DatabaseSync} from 'node:sqlite';
import {closeSync,constants,lstatSync,openSync,realpathSync} from 'node:fs';
import {checkWitnessProfile} from './failover.ts';
import {requireThat} from './team-access.ts';

export const serviceRoot='/var/lib/rig';
const lockPath=serviceRoot+'/service-lease-v1.sqlite';
export const journalPath=serviceRoot+'/independent.sqlite';
export function serviceIdentity(path:string,directory=false){
  const item=lstatSync(path,{bigint:true});
  requireThat(realpathSync(path)===path&&Number(item.uid)===process.geteuid?.()&&
    (directory?item.isDirectory()&&(item.mode&0o7777n)===0o700n:
      item.isFile()&&(item.mode&0o7777n)===0o600n&&item.nlink===1n),'RECOVERY_REQUIRED',409);
  return [item.dev,item.ino,item.birthtimeNs].join(':');
}

export function serviceSession(mode:'service'|'operator'){
  const {RIG_WITNESSED_SERVICE:run,PGHOST:host,PGUSER:user,PGDATABASE:database}=process.env;
  requireThat(run&&process.env.HARNESS_FIXTURE_STATE===serviceRoot&&
    (process.env.PGPORT===undefined||process.env.PGPORT==='5432')&&
    (mode==='service'||database==='harness'),'CONTROLLED_PROFILE_REQUIRED',403);
  checkWitnessProfile(run,serviceRoot,host,database,user);
  const directory=serviceIdentity(serviceRoot,true);
  if(mode==='service'&&!lstatSync(lockPath,{throwIfNoEntry:false})){
    closeSync(openSync(lockPath,constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_WRONLY,0o600));
  }
  const file=serviceIdentity(lockPath);
  const lease=new DatabaseSync(lockPath);
  function current(){
    requireThat(lease.isTransaction&&serviceIdentity(serviceRoot,true)===directory&&serviceIdentity(lockPath)===file&&
      process.env.RIG_WITNESSED_SERVICE===run&&process.env.RIG_SERVICE_REHEARSAL===run,'RECOVERY_REQUIRED',409);
  }
  try{
    lease.exec('PRAGMA trusted_schema=OFF;PRAGMA busy_timeout=0;BEGIN EXCLUSIVE');
    current();
    return {run,host,user,current,close:()=>lease.close()};
  }catch(error){lease.close();throw error}
}
