// Run only inside the disposable Compose control container after readiness.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import pg from 'pg';
import {migratePostgres} from './migrations.ts';

const {PGHOST,PGUSER,PGPASSWORD,PGDATABASE,HARNESS_FIXTURE_STATE}=process.env;
assert.match(process.env.RIG_SERVICE_REHEARSAL??'',/^rig-verify-[a-f0-9]{20}$/);
assert.ok(PGHOST==='db'&&PGUSER==='harness_fixture'&&PGPASSWORD&&PGDATABASE==='harness'&&HARNESS_FIXTURE_STATE==='/var/lib/rig');
const settings={host:PGHOST,user:PGUSER,password:PGPASSWORD,port:5432,statement_timeout:5000};
const admin=new pg.Pool({...settings,database:PGDATABASE});
const database='rig_test_'+randomBytes(16).toString('hex');
const trial=new pg.Pool({...settings,database});
const schema=readFileSync(new URL('./schema.sql',import.meta.url),'utf8');
const tasks=readFileSync(new URL('./tasks.sql',import.meta.url),'utf8');
const history=async()=> (await trial.query('SELECT * FROM schema_migrations')).rows;
const refused=()=>assert.rejects(migratePostgres(trial),/Unsupported or modified/);
let created=false;
try{
  await admin.query('CREATE DATABASE '+database+' TEMPLATE template0');
  created=true;
  assert.equal((await trial.query('SELECT current_database() AS name')).rows[0].name,database);
  await Promise.all([migratePostgres(trial),migratePostgres(trial)]);
  const applied=await history();
  assert.equal(applied.length,1);
  await migratePostgres(trial);
  assert.deepEqual(await history(),applied);
  for(const change of ["checksum='modified'",'version=0','version=2','minimum_writer=2',"applied_at='infinity'"]){
    await trial.query('UPDATE schema_migrations SET '+change);
    await refused();
    await trial.query('UPDATE schema_migrations SET version=1,checksum=$1,minimum_writer=1,applied_at=$2',
      [applied[0].checksum,applied[0].applied_at]);
  }
  await trial.query('ALTER TABLE owner_feed ALTER COLUMN position DROP DEFAULT');
  await refused();
  await trial.query('DROP TABLE project_feed,owner_feed,team_lab,fixture_job,schema_migrations');
  await trial.query('CREATE TABLE owner_feed(owner_id integer)');
  await refused();
  await trial.query('DROP TABLE owner_feed');
  await trial.query(schema.slice(0,schema.indexOf('-- An unknown legacy device')));
  await trial.query(tasks);
  const project=randomUUID();
  await trial.query("INSERT INTO owner_feed VALUES('pilot',1)");
  await trial.query("INSERT INTO project_feed VALUES('pilot',1,$1,$2,'project.registered','Public')",[randomUUID(),project]);
  await trial.query("INSERT INTO fixture_job(owner_id,id,project_id,title,phase,generation) VALUES('pilot',$1,$2,'Demo','needs_reconciliation',4)",
    [randomUUID(),project]);
  const snapshot=async()=> (await trial.query(`SELECT to_jsonb(o) AS owner, to_jsonb(j) AS job,
    to_jsonb(p)-'actor_device' AS registration FROM owner_feed o JOIN project_feed p USING(owner_id)
    JOIN fixture_job j USING(owner_id,project_id)`)).rows;
  const saved=await snapshot();
  assert.equal(saved.length,1);
  await assert.rejects(migratePostgres(trial,()=>{throw Error('interrupted');}),/interrupted/);
  assert.deepEqual(await snapshot(),saved);
  assert.equal((await trial.query("SELECT to_regclass('schema_migrations') AS history")).rows[0].history,null);
  assert.equal((await trial.query("SELECT 1 FROM information_schema.columns WHERE table_name='project_feed' AND column_name='actor_device'")).rowCount,0);
  await migratePostgres(trial);
  await migratePostgres(trial);
  assert.deepEqual(await snapshot(),saved);
  assert.equal((await trial.query('SELECT actor_device FROM project_feed')).rows[0].actor_device,null);
  // A supported unversioned team fixture must bootstrap without losing state.
  await trial.query('DROP TABLE schema_migrations');
  await migratePostgres(trial);
  assert.deepEqual(await snapshot(),saved);
  assert.equal((await history()).length,1);
  console.log('PostgreSQL migration checks passed: fresh, concurrent, restart, drift, unsupported versions, populated upgrade and rollback.');
}finally{
  try{
    await trial.end();
    if(created)await admin.query('DROP DATABASE '+database);
  }finally{await admin.end();}
}
