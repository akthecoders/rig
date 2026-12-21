import type {Pool,PoolClient} from 'pg';
import type {FixtureLedger,InstalledAuthority} from './ledger.ts';
import {requireThat,validId} from './team-access.ts';
import {fresh} from './team-state.ts';

async function scopedRole(db:PoolClient){
  await db.query('SET LOCAL ROLE rig_lab');
  const permissions=await db.query(`SELECT current_user='rig_lab' AND row_security_active('team_lab')
    AND has_table_privilege('team_lab','UPDATE') AS ok`);
  requireThat(permissions.rows[0]?.ok===true,'RECOVERY_REQUIRED',409);
}

async function scope(db:PoolClient,org:string){
  requireThat(validId(org),'RECOVERY_REQUIRED',409);
  await db.query("SELECT set_config('rig.org',$1,true)",[org]);
}

// Called only from the disposable operator handoff. Use the very same
// role and tenant selection as the serving readiness check.
export async function scopeRecovery(db:PoolClient,org:string){
  await scopedRole(db);
  await scope(db,org);
}

// Only bootstrap an unused organization. A crash between the independent
// journal commit and the PostgreSQL commit leaves a fence, never permission
// to synthesize an empty row on the next start. No request calls this path.
export async function initializeFixtureOrganizations(pool:Pool,ledger:FixtureLedger,orgs:readonly string[]){
  for(const org of new Set(orgs)){
    let db:PoolClient|undefined,committed=false;
    try{
      db=await pool.connect();
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='2s'");
      await scopedRole(db);
      await scope(db,org);
      const row=await db.query(`SELECT EXISTS(SELECT 1 FROM team_lab WHERE org_id=$1) AS installed,
        NOT pg_is_in_recovery() AND current_setting('transaction_read_only')='off'
        AND has_table_privilege('team_lab','INSERT') AS writable`,[org]);
      if(row.rows[0]?.installed===false&&row.rows[0].writable===true){
        const epoch=ledger.createOrganization(org);
        await db.query('INSERT INTO team_lab(org_id,state) VALUES($1,$2)',[org,fresh(org,epoch)]);
      }
      await db.query('COMMIT');
      committed=true;
    }catch{
      // Other organizations can still serve. A failed connection is dropped
      // with any open transaction. A failed probe never authorizes creation.
    }finally{db?.release(!committed)}
  }
}

type Inspect=(org:string,installed:InstalledAuthority)=>void;

async function probe(pool:Pool,orgs:readonly string[],inspect:Inspect){
  const budget=2000,deadline=performance.now()+budget;
  const connection:{client?:PoolClient}={};
  let stopped=false,committed=false;
  let timer:NodeJS.Timeout|undefined;
  async function snapshot(){
    const db=await pool.connect();
    if(stopped){db.release();return false}
    connection.client=db;
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await db.query("SET LOCAL statement_timeout='1500ms'");
    const writable=await db.query(`SELECT NOT pg_is_in_recovery()
      AND current_setting('default_transaction_read_only')='off' AS ok`);
    requireThat(writable.rows[0]?.ok===true,'RECOVERY_REQUIRED',409);
    if(orgs.length)await scopedRole(db);
    const rows=new Map<string,InstalledAuthority>();
    for(const org of orgs){
      if(stopped||performance.now()>=deadline)return false;
      await scope(db,org);
      // Project only the installation fields. Preserve an explicit null
      // pin so it cannot be mistaken for an unrotated organization.
      const result=await db.query(`SELECT jsonb_build_object('orgId',state->'orgId','incarnation',state->'incarnation')
        || CASE WHEN state ? 'recoveryAuthority' THEN jsonb_build_object('recoveryAuthority',state->'recoveryAuthority')
                ELSE '{}'::jsonb END AS installed FROM team_lab WHERE org_id=$1`,[org]);
      requireThat(result.rowCount===1,'RECOVERY_REQUIRED',409);
      rows.set(org,result.rows[0].installed);
    }
    await db.query('COMMIT');
    committed=true;
    // Use the serving process's original, still-current enrollment binding.
    // No actor withdrawals, expired job sweeps or journal writes on GET.
    for(const [org,installed] of rows){
      if(stopped||performance.now()>=deadline)return false;
      inspect(org,installed);
    }
    return performance.now()<deadline;
  }
  try{
    return await Promise.race([snapshot(),new Promise<boolean>(resolve=>{
      timer=setTimeout(()=>resolve(false),budget);
    })]);
  }catch{return false}
  finally{
    stopped=true;
    clearTimeout(timer);
    connection.client?.release(!committed);
  }
}

// A public health probe may occupy at most one connection. Do not cache
// success across checks or expose which organization was unavailable.
export function fixtureReadiness(pool:Pool,orgs:readonly string[],inspect:Inspect){
  const configured=[...new Set(orgs)];
  let pending:Promise<boolean>|undefined;
  return ()=>pending??=probe(pool,configured,inspect).finally(()=>{pending=undefined});
}
