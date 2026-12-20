// One transactional baseline for the disposable, single-schema fixture.
// The organization data import and cutover remain separate offline operations.
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import type {Pool,PoolClient} from 'pg';

const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
const schema=readFileSync(new URL('./schema.sql',import.meta.url),'utf8');
const tasks=readFileSync(new URL('./tasks.sql',import.meta.url),'utf8');
const legacy=schema.slice(0,schema.indexOf('-- An unknown legacy device'));
const history=`CREATE TABLE schema_migrations(
  version integer PRIMARY KEY,
  checksum text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now(),
  minimum_writer integer NOT NULL,
  shape_checksum text NOT NULL
)`;
const checksum=sha(JSON.stringify([schema,tasks,history]));
const writer=1;
function check(value:unknown):asserts value{
  if(!value)throw Error('Unsupported or modified PostgreSQL fixture schema. Migration refused.');
}

// Compare catalog definitions instead of guessing from IF NOT EXISTS. Ignore
// object IDs and the reference namespace so a restored copy has the same shape.
async function shape(db:PoolClient){
  const {rows}=await db.query(`
    SELECT c.relname,c.relkind,c.relpersistence,c.relrowsecurity,c.relforcerowsecurity,
      pg_get_userbyid(c.relowner) AS owner,c.relacl::text AS grants,
      ARRAY(SELECT json_build_array(a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,
                   a.attidentity,a.attgenerated,pg_get_expr(d.adbin,d.adrelid))::text
            FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
            WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum) AS columns,
      ARRAY(SELECT conname||':'||pg_get_constraintdef(oid) FROM pg_constraint
            WHERE conrelid=c.oid ORDER BY conname) AS constraints,
      ARRAY(SELECT replace(pg_get_indexdef(indexrelid),' ON '||current_schema()||'.',' ON ')
            FROM pg_index WHERE indrelid=c.oid AND indisvalid AND indisready ORDER BY 1) AS indexes,
      ARRAY(SELECT (to_jsonb(p)-'schemaname')::text FROM pg_policies p
            WHERE p.schemaname=current_schema() AND p.tablename=c.relname ORDER BY p.policyname) AS policies,
      ARRAY(SELECT tgname FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal ORDER BY tgname) AS triggers
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=current_schema() AND c.relkind NOT IN ('i','I')
    ORDER BY c.relname
  `);
  return {hash:sha(JSON.stringify(rows)),names:rows.map(r=>r.relname as string)};
}

export async function migratePostgres(pool:Pool, beforeCommit?:()=>void){
  check(sha(schema)==='443a028871b07ebd12beac19055fe3fe043508715d371be790186b0590445b05'&&
    sha(tasks)==='9464bd37e851b45b596eb2670cc3f6f51606d48d3eefcc5d7d98716b3b5c16df');
  const db=await pool.connect();
  try{
    await db.query('BEGIN');
    await db.query("SET LOCAL search_path TO public");
    await db.query('SELECT pg_advisory_xact_lock(1919510375,1)');
    check((await db.query("SELECT current_schema()='public' AS ok")).rows[0].ok);
    const existing=await shape(db);
    if(existing.names.includes('schema_migrations')){
      const {rows}=await db.query('SELECT version,checksum,minimum_writer,shape_checksum,isfinite(applied_at) AS valid FROM schema_migrations');
      check(rows.length===1&&rows[0].version===1&&rows[0].checksum===checksum&&rows[0].valid&&
        rows[0].minimum_writer===writer&&rows[0].shape_checksum===existing.hash);
    }else{
      if(existing.names.length){
        // Accept exactly the original populated v1 layout or the complete
        // pre-versioning team fixture. Build a clean reference, then discard it.
        const ref='rig_ref_'+randomBytes(12).toString('hex');
        await db.query('SAVEPOINT compare_shape');
        await db.query('CREATE SCHEMA '+ref);
        await db.query('SET LOCAL search_path TO '+ref);
        await db.query(existing.names.includes('team_lab')?schema:legacy);
        await db.query(tasks);
        check(existing.hash===(await shape(db)).hash);
        await db.query('ROLLBACK TO SAVEPOINT compare_shape');
        await db.query('LOCK TABLE owner_feed, project_feed, fixture_job IN ACCESS EXCLUSIVE MODE');
        check((await shape(db)).hash===existing.hash);
      }
      await db.query(schema);
      await db.query(tasks);
      await db.query(history);
      const installed=await shape(db);
      await db.query('INSERT INTO schema_migrations(version,checksum,minimum_writer,shape_checksum) VALUES(1,$1,$2,$3)',
        [checksum,writer,installed.hash]);
      beforeCommit?.();
    }
    const role=await db.query("SELECT 1 FROM pg_roles WHERE rolname='rig_lab' AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls");
    check(role.rowCount===1);
    await db.query('COMMIT');
  }catch(error){
    await db.query('ROLLBACK').catch(()=>{});
    throw error;
  }finally{db.release();}
}
