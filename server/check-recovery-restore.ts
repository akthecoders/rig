// Fresh-process installation for check-recovery.ts, confined to its synthetic org.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import pg from 'pg';
import {FixtureLedger} from './ledger.ts';
import {readArtifact} from './recovery-files.ts';
import {digest, validId} from './team-access.ts';
import {recoverColdRehearsal} from './team-recovery.ts';
import {postgresStore, versions} from './team-state.ts';
import {teamFixture} from './teams.ts';

const {PGHOST:host,PGUSER:user,PGDATABASE:database,PGPASSWORD:password}=process.env;
assert.match(process.env.RIG_SERVICE_REHEARSAL??'',/^rig-verify-[a-f0-9]{20}$/);
assert.ok(host==='db' && user==='harness_fixture' && database==='harness' && password);
const {org,now,journal,recoveryFiles,pin,priorDigest,backupDigest}=JSON.parse(readFileSync(0,'utf8'));
assert.ok(validId(org) && Number.isSafeInteger(now));
const clock=()=>now, ledger=new FixtureLedger(journal,clock);
const pool=new pg.Pool({host,user,database,password,port:5432,max:1,connectionTimeoutMillis:5000,statement_timeout:5000});
try {
  const epoch=ledger.epoch(org);
  const result=recoverColdRehearsal(org,ledger,clock,recoveryFiles,pin);
  const snapshot=JSON.parse(readArtifact(recoveryFiles.backupPath).toString('utf8')).copy;
  assert.equal(digest(snapshot),backupDigest);
  const store=postgresStore(pool);
  await store.mutate(org,epoch,state=>{
    assert.equal(digest(state),priorDigest,'Unexpected live organization state before restoration.');
    Object.assign(state,snapshot.state);
  });
  const service=teamFixture({actors:result.actors,store,ledger,clock});
  const actor=result.actors[0];
  // The old PostgreSQL state is physically installed. The independent fence
  // must reject serving it, even with a newly issued recovery credential.
  await assert.rejects(service.execute(actor,'sync/open',{version:2,requestId:randomUUID(),
    ...versions(result.state,actor),input:{}}),/RECOVERY_REQUIRED/);
  await store.mutate(org,epoch,state=>{
    assert.equal(digest(state),digest(snapshot.state),'The staged snapshot changed before installation.');
    Object.assign(state,result.state);
  });
  process.stdout.write(JSON.stringify(result));
} finally {
  ledger.close();
  await pool.end();
}
