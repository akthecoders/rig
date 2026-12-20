type Client={query:(sql:string,values?:unknown[])=>Promise<{rows:any[];rowCount:number|null}>;release:()=>void};
type Pool={connect:()=>Promise<Client>};
export class TaskFault extends Error {
  status:number;
  constructor(status:number,code:string){super(code);this.status=status;}
}
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
const projection='id,project_id AS "projectId",title,phase,generation,lease_until AS "leaseUntil"';
export async function sweepJobs(pool:Pool){
  const c=await pool.connect();
  try{await c.query(`UPDATE fixture_job SET phase='needs_reconciliation',lease_until=NULL
      WHERE phase='running' AND lease_until<=clock_timestamp()`);}
  finally{c.release();}
}
export async function fixtureTask(pool:Pool,owner:string,device:string,action:string,data:unknown,maxLeaseMs=30000){
  if(!['submit','claim','heartbeat','finish','cancel','list'].includes(action))throw new TaskFault(404,'not_found');
  if(!data||typeof data!=='object'||Array.isArray(data))throw new TaskFault(400,'invalid_request');
  const input=data as Record<string,unknown>;
  const lease=input.leaseMs??maxLeaseMs;
  if(!Number.isInteger(lease)||Number(lease)<1000||Number(lease)>maxLeaseMs)throw new TaskFault(400,'invalid_lease');
  const c=await pool.connect();
  try{
    await c.query('BEGIN');
    await c.query('INSERT INTO owner_feed(owner_id) VALUES($1) ON CONFLICT DO NOTHING',[owner]);
    await c.query('SELECT 1 FROM owner_feed WHERE owner_id=$1 FOR UPDATE',[owner]);
    await c.query(`UPDATE fixture_job SET phase='needs_reconciliation',lease_until=NULL
        WHERE owner_id=$1 AND phase='running' AND lease_until<=clock_timestamp()`,[owner]);
    // A rejected late heartbeat must not roll back the expiry transition.
    await c.query('SAVEPOINT mutation');
    let out:unknown;
    if(action==='list'){
      const phase=input.phase??null;
      if(phase!==null&&!['running','complete','queued','cancelled','needs_reconciliation'].includes(String(phase)))throw new TaskFault(400,'invalid_phase');
      const r=await c.query('SELECT '+projection+` FROM fixture_job WHERE owner_id=$1 AND ($2::text IS NULL OR phase=$2)
          ORDER BY (phase='needs_reconciliation') DESC,created_at DESC,id DESC LIMIT 100`,[owner,phase]);
      out={jobs:r.rows};
    }else if(action==='submit'){
      const {id,projectId,title}=input;
      if(!uuid(id)||!uuid(projectId)||typeof title!=='string'||!title.trim()||title.length>160||/[\x00-\x1f\x7f]/.test(title))throw new TaskFault(400,'invalid_task');
      const old=(await c.query('SELECT '+projection+' FROM fixture_job WHERE owner_id=$1 AND id=$2',[owner,id])).rows[0];
      if(old){
        if(old.projectId!==projectId||old.title!==title)throw new TaskFault(409,'task_id_conflict');
        out={job:old};
      }else{
        const exists=await c.query(`SELECT 1 FROM project_feed p WHERE p.owner_id=$1 AND p.project_id=$2 AND p.kind='project.registered'
          AND NOT EXISTS (SELECT 1 FROM project_feed a WHERE a.owner_id=p.owner_id AND a.project_id=p.project_id AND a.kind='project.archived')`,[owner,projectId]);
        if(!exists.rowCount)throw new TaskFault(404,'project_not_found');
        const r=await c.query('INSERT INTO fixture_job(owner_id,id,project_id,title) VALUES($1,$2,$3,$4) RETURNING '+projection,[owner,id,projectId,title]);
        out={job:r.rows[0]};
      }
    }else if(action==='claim'){
      const {projectId}=input;
      if(!uuid(projectId))throw new TaskFault(400,'project_required');
      const capacity=await c.query(`SELECT count(*)::int AS n FROM fixture_job WHERE owner_id=$1 AND phase='running'`,[owner]);
      if(capacity.rows[0].n>=2){out={job:null};}
      else{
        const r=await c.query(`UPDATE fixture_job SET phase='running',device=$3,generation=generation+1,
          lease_until=clock_timestamp()+$4::int*interval '1 millisecond'
          WHERE owner_id=$1 AND id=(SELECT j.id FROM fixture_job j
          WHERE j.owner_id=$1 AND j.project_id=$2 AND j.phase='queued'
          AND NOT EXISTS (SELECT 1 FROM fixture_job x WHERE x.owner_id=j.owner_id AND x.project_id=j.project_id AND x.phase IN ('running','needs_reconciliation'))
          AND NOT EXISTS (SELECT 1 FROM project_feed p WHERE p.owner_id=j.owner_id AND p.project_id=j.project_id AND p.kind='project.archived')
          ORDER BY j.created_at,j.id LIMIT 1) RETURNING `+projection,[owner,projectId,device,lease]);
        out={job:r.rows[0]??null};
      }
    }else{
      const {id,generation}=input;
      if(!uuid(id))throw new TaskFault(400,'task_required');
      const row=(await c.query('SELECT '+projection+',device FROM fixture_job WHERE owner_id=$1 AND id=$2',[owner,id])).rows[0];
      if(!row)throw new TaskFault(404,'task_not_found');
      if(action==='cancel'){
        if(row.phase!=='queued')throw new TaskFault(409,'task_not_queued');
        const r=await c.query("UPDATE fixture_job SET phase='cancelled' WHERE owner_id=$1 AND id=$2 RETURNING "+projection,[owner,id]);
        out={job:r.rows[0]};
      }else{
        if(row.phase!=='running'||row.device!==device||row.generation!==generation)throw new TaskFault(409,'stale_lease');
        const r=action==='heartbeat'?
          await c.query("UPDATE fixture_job SET lease_until=clock_timestamp()+$3::int*interval '1 millisecond' WHERE owner_id=$1 AND id=$2 AND lease_until>clock_timestamp() RETURNING "+projection,[owner,id,lease]):
          await c.query("UPDATE fixture_job SET phase='complete',lease_until=NULL WHERE owner_id=$1 AND id=$2 AND lease_until>clock_timestamp() RETURNING "+projection,[owner,id]);
        if(!r.rowCount)throw new TaskFault(409,'stale_lease');
        out={job:r.rows[0]};
      }
    }
    await c.query('COMMIT');return out;
  }catch(e){
    if(e instanceof TaskFault){await c.query('ROLLBACK TO SAVEPOINT mutation');await c.query('COMMIT');}
    else await c.query('ROLLBACK').catch(()=>{});
    throw e;
  }finally{c.release();}
}
