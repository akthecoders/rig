import {randomUUID} from 'node:crypto';
import type {Pool} from 'pg';
import {digest,requireThat,type Data,type Identity} from './team-access.ts';
import type {Intent,Proof} from './ledger.ts';
import type {RecoveryPin} from './recovery-authority.ts';
import type {Board} from './team-work.ts';
import type {Job} from './team-runs.ts';
export type Project={projectId:string;revision:string;state:'active'|'archived'|'deleted';admin:string;offline:boolean;shareLabel:string};
export type Cursor={principal:string;scope:string;expires:number;mode:string;offset:number;watermark:number;rows?:Data[]};
export type Receipt={binding:string;projectId:string;hash:string;at:number;value:Data};
export type Action={item:Intent;revision:string;state:'reserved'|'sending'|'needs_reconciliation'|'applied'|'not_applied';
  proof?:Proof;resolution?:{principal:string;reason:string;at:number;priorRevision:string}};
export type State={orgId:string;incarnation:string;recoveryAuthority?:RecoveryPin;visibility:string;events:Data[];projects:Record<string,Project>;
  cursors:Record<string,Cursor>;receipts:Record<string,Receipt>;jobs:Record<string,Job>;actions:Record<string,Action>;
  runEvents:Data[];holds:Record<string,string>;boards?:Record<string,Board>};
export function fresh(orgId:string,incarnation:string):State{
  return {orgId,incarnation,visibility:'1',events:[],projects:{},cursors:{},receipts:{},jobs:{},actions:{},runEvents:[],holds:{}};
}
export const bump=(value:string)=>String(BigInt(value)+1n);
export function versions(s:State,a:Identity){
  return {incarnation:s.incarnation,policyVersion:a.policyVersion,
    visibilityVersion:String((BigInt(s.visibility)<<32n)+BigInt(a.visibilityVersion))};
}
export const stamped=(s:State,a:Identity)=>({...versions(s,a),credentialVersion:a.credentialVersion,authorityDigest:digest(a)});
export type Store={
  mutate:<T>(org:string,incarnation:string,write:(state:State)=>T)=>Promise<T>;
  mutateTimed?:<T>(org:string,incarnation:string,write:(state:State,now:number)=>T)=>Promise<T>;
};
// Only a failure to acquire a connection can take this path. Never label
// a transaction error or an uncertain commit as a retryable operation.
export class TeamConnectionUnavailable extends Error {}
// The disposable fixture serializes one bounded synthetic organization aggregate per
// row. All mutations are synchronous under the row lock. Only state is persisted.
export function postgresStore(pool:Pool,options:{requireExisting?:boolean}={}):Store{
  async function transact<T>(org:string,incarnation:string,write:(state:State,now:number)=>T,timed:boolean){
    const db=await pool.connect().catch((error:unknown)=>{
      if(error instanceof Error&&'code' in error&&typeof error.code==='string'&&
        ['ECONNREFUSED','ETIMEDOUT','ENETUNREACH','EHOSTUNREACH','ECONNRESET','EAI_AGAIN'].includes(error.code))
        throw new TeamConnectionUnavailable('SERVICE_UNAVAILABLE');
      throw error;
    });
    try{
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='2s'");
      await db.query('SET LOCAL ROLE rig_lab');
      await db.query("SELECT set_config('rig.org',$1,true)",[org]);
      if(!options.requireExisting)
        await db.query('INSERT INTO team_lab(org_id,state) VALUES($1,$2) ON CONFLICT DO NOTHING',[org,fresh(org,incarnation)]);
      const result=await db.query(`SELECT state,row_security_active('team_lab') AS scoped FROM team_lab
        WHERE org_id=$1 FOR UPDATE`,[org]);
      requireThat(result.rowCount===1&&result.rows[0]?.scoped===true,'RECOVERY_REQUIRED',409);
      const state=result.rows[0].state as State;
      // Read the database clock after acquiring the organization row lock.
      const now=timed?Number((await db.query('SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS now')).rows[0].now):0;
      if(timed&&(!Number.isSafeInteger(now)||now<=0))throw Error('Fixture database clock unavailable.');
      const response=write(state,now);
      await db.query('UPDATE team_lab SET state=$2 WHERE org_id=$1',[org,state]);
      await db.query('COMMIT');
      return response;
    }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
  }
  return {
    mutate:(org,incarnation,write)=>transact(org,incarnation,write,false),
    mutateTimed:(org,incarnation,write)=>transact(org,incarnation,write,true)
  };
}
export function cursor(s:State,value:Cursor){
  const key=randomUUID();s.cursors[key]=value;return key;
}
