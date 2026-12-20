import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {verifyLegacy,type LegacySnapshot} from '../server/team-import.ts';

test('frozen v1 feed replay checks gaps, heads, labels, project aliases, unresolved holds and independent evidence',()=>{
  const first=randomUUID(),second=randomUUID(),owner='fixture-a',target='fixture-origin/tenant/ledger/lab';
  const mapping={owner,verified:true,orgId:randomUUID(),principalId:randomUUID(),projects:{[first]:target,[second]:target}};
  const ticket=(project_id:string,position:string,kind='project.registered')=>({owner_id:owner,project_id,position,
    event_id:randomUUID(),name:'Demo',kind});
  const snapshot:LegacySnapshot={writersStopped:true,heads:[{owner_id:owner,position:'3'}],
    feed:[ticket(first,'1'),ticket(first,'2','project.archived'),ticket(second,'3')],
    jobs:['running','needs_reconciliation','queued','complete','cancelled'].map((phase,i)=>({
      owner_id:owner,id:randomUUID(),project_id:i<2?first:second,phase}))};
  const start=(s=snapshot)=>verifyLegacy(s,[mapping]);
  const report=start();
  assert.equal(start().checksum,report.checksum);
  assert.deepEqual(report.candidate.counts,{events:3,projects:2,jobs:5,unresolved:2});
  assert.equal(report.candidate.projects[0].state,'archived');
  assert.equal(report.candidate.jobs[2].phase,'frozen');
  assert.equal(report.canActivate(),false);
  assert.throws(()=>start({...snapshot,writersStopped:false}),/WRITERS_ACTIVE/);
  assert.throws(()=>start({...snapshot,feed:snapshot.feed.slice(1)}),/FEED_GAP/);
  assert.throws(()=>start({...snapshot,heads:[{owner_id:owner,position:'2'}]}),/HEAD_MISMATCH/);
  const bad=structuredClone(snapshot);bad.feed[2].name='bad/name';
  assert.equal(start(bad).candidate.quarantined.length,1);
  const unknown=verifyLegacy(snapshot,[]);
  assert.equal(unknown.candidate.projects.length,0);
  assert.equal(unknown.canDispatch('any-other-target'),false);
  const operator={principalId:randomUUID(),legacyRecovery:true};
  for(const job of report.pending()){
    assert.equal(report.canDispatch(mapping.projects[second]),false);
    const evidence={owner,jobId:job.id,targetKey:target,outcome:'not_applied' as const,evidenceId:randomUUID(),
      verified:true,fenced:true,pending:false};
    assert.throws(()=>report.resolve(job.caseId,{...operator,legacyRecovery:false},'test',evidence),/ACCESS_DENIED/);
    assert.throws(()=>report.resolve(job.caseId,operator,'test',{...evidence,fenced:false}),/EVIDENCE_REQUIRED/);
    report.resolve(job.caseId,operator,'Independent no-effect receipt',evidence);
    assert.throws(()=>report.resolve(job.caseId,operator,'duplicate',evidence),/REVISION_CONFLICT/);
  }
  assert.equal(report.canDispatch(target),true);assert.equal(report.canActivate(),true);assert.equal(report.audit().length,2);
});
