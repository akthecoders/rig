import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {Fault,newRegistry} from '../src/registry.ts';
import type {Claim} from '../src/registry.ts';
import type {Observation} from '../src/evidence.ts';

// Fictional contract observations. The fixture MCP program serves v1; later versions stand in
// for a contract that changed after a claim was reviewed.
const contract=(maxBytes:number,revision='fixture-v1'):Observation=>({kind:'mcp_contract',verification:'fixture_read',
  source:'fixture://media/upload-contract/'+revision,
  value:JSON.stringify({service:'fixture-media',revision,method:'POST',path:'/media/uploads',maxBytes,acceptedTypes:['image/png']})});
const ofField=(claims:Claim[],name:string)=>claims.filter(c=>c.field===name);
const fault=(status:number, text:RegExp)=>(e:unknown)=>e instanceof Fault&&e.status===status&&text.test(e.message);

test('exact-version approvals: claims, stale reviews, superseding, rejection and tampering',()=>{
  const base=mkdtempSync('/tmp/rig-approve-'),path=join(base,'registry.sqlite'),db=newRegistry(path);
  try{
    const project=db.add(base,'Fixture');
    const policy=db.evidencePolicy(project.id,project.revision,'read_upload_contract',true);
    const first=db.recordEvidence(project.id,policy.revision,'read_upload_contract',contract(1048576));
    // Deterministic extraction: one provisional claim per typed field of the observed contract.
    assert.deepEqual(first.claims.map(c=>c.field),['acceptedTypes','maxBytes','method','path','revision','service']);
    assert.ok(first.claims.every(c=>c.status==='provisional'&&c.decision===undefined&&c.basis.length===1),'nothing is verified without a review');
    const limit=ofField(first.claims,'maxBytes')[0],revision=db.get(project.id).revision;
    assert.equal(limit.value,1048576);assert.match(limit.version,/^[a-f0-9]{64}$/);

    // The caller must name the exact version that was reviewed.
    assert.throws(()=>db.approve(project.id,revision,limit.id,'0'.repeat(64),'approved'),fault(409,/Stale review/));
    assert.throws(()=>db.approve(project.id,revision,limit.id,limit.version+'0','approved'),fault(409,/Stale review/));
    assert.throws(()=>db.approve(project.id,revision+1,limit.id,limit.version,'approved'),fault(409,/Project changed/));
    assert.throws(()=>db.approve(project.id,revision,'unknown',limit.version,'approved'),fault(404,/Claim not found/));
    assert.throws(()=>db.approve(project.id,revision,limit.id,limit.version,'maybe'),fault(400,/Usage/));
    assert.equal(ofField(db.knowledge(project.id).claims,'maxBytes')[0].status,'provisional','refused approvals are not recorded');

    const reviewed=db.approve(project.id,revision,limit.id,limit.version,'approved','Checked against the fictional contract');
    assert.equal(ofField(reviewed.claims,'maxBytes')[0].status,'verified');
    assert.equal(ofField(reviewed.claims,'maxBytes')[0].decision?.stale,false);
    assert.equal(ofField(reviewed.claims,'path')[0].status,'provisional','approving one claim leaves its siblings alone');

    // Seeing the same value again strengthens the same claim; its exact-version approval holds.
    const again=db.recordEvidence(project.id,db.get(project.id).revision,'read_upload_contract',contract(1048576));
    assert.equal(again.claims.length,first.claims.length);
    assert.equal(ofField(again.claims,'maxBytes')[0].status,'verified');

    // A changed value is a new claim and makes the reviewed one stale; it is never auto-approved.
    const second=db.recordEvidence(project.id,db.get(project.id).revision,'read_upload_contract',contract(2097152,'fixture-v2'));
    const limits=ofField(second.claims,'maxBytes');
    assert.deepEqual(limits.map(c=>[c.value,c.status]).sort(),[[1048576,'superseded'],[2097152,'provisional']]);
    assert.equal(limits.find(c=>c.value===1048576)?.decision?.stale,true);
    assert.equal(limits.find(c=>c.value===2097152)?.decision,undefined);
    assert.throws(()=>db.approve(project.id,db.get(project.id).revision,limit.id,limit.version,'approved'),fault(409,/Stale review/));
    // An unchanged field keeps one claim with both observations behind it.
    const paths=ofField(second.claims,'path');
    assert.equal(paths.length,1);assert.equal(paths[0].basis.length,2);

    // The latest decision for a version wins, and history is kept.
    const current=limits.find(c=>c.value===2097152)!,now=db.get(project.id).revision;
    const rejected=db.approve(project.id,now,current.id,current.version,'rejected','Limit not confirmed');
    assert.equal(ofField(rejected.claims,'maxBytes').find(c=>c.value===2097152)?.status,'rejected');
    const reapproved=db.approve(project.id,now,current.id,current.version,'approved');
    assert.equal(ofField(reapproved.claims,'maxBytes').find(c=>c.value===2097152)?.status,'verified');
    assert.equal(ofField(reapproved.claims,'maxBytes').find(c=>c.value===2097152)?.decision?.note,'');

    // Content is re-derived on every read: edited or missing evidence can never stay verified.
    const raw=new DatabaseSync(path);
    try{
      const id=ofField(reapproved.claims,'path')[0].id;
      raw.prepare("UPDATE claims SET value='\"/other\"' WHERE id=?").run(id);
      assert.equal(ofField(db.knowledge(project.id).claims,'path')[0].status,'unbacked');
      raw.prepare("UPDATE claims SET value='\"/media/uploads\"' WHERE id=?").run(id);
      assert.equal(ofField(db.knowledge(project.id).claims,'path')[0].status,'provisional');
      const evidence=raw.prepare('SELECT id FROM project_knowledge WHERE project_id=? ORDER BY rowid DESC').get(project.id) as {id:string};
      raw.prepare('DELETE FROM project_knowledge WHERE id=?').run(evidence.id);
      const after=db.knowledge(project.id).claims;
      assert.ok(after.some(c=>c.status==='unbacked'),'a claim whose observation is gone is unbacked');
      assert.ok(after.every(c=>c.status!=='verified'));
      assert.throws(()=>db.approve(project.id,db.get(project.id).revision,limit.id,limit.version,'approved'),fault(409,/Stale review/));
      // A registry written by a newer contract version is refused, not read with older rules.
      raw.prepare("UPDATE contracts SET version=2 WHERE name='approval'").run();
    }finally{raw.close();}
    assert.throws(()=>newRegistry(path),/newer stored contracts/);
  }finally{db.close();rmSync(base,{recursive:true,force:true});}
});
