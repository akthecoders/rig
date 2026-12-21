import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {digest,type Data} from '../src/contracts.ts';
import {sha} from '../src/isolation/supervisor-policy.ts';
import {reviewCommitment} from '../src/isolation/installation.ts';
import {inspectWorker,workerManifest} from '../scripts/worker-review.ts';

// Local packaging and signature checks only. Synthetic strings below are
// deliberately denied the status of independent host measurements.
test('offline worker review commits to the installed bundle and independent report bytes and cannot enable a worker',t=>{
  const inventory=workerManifest();
  assert.equal(inventory.executionAllowed,false);
  assert.equal(inventory.trustInstalled,false);
  assert.equal(inventory.rootStatus,'no-compiled-roots');
  assert.equal(inventory.checkoutPackage,process.platform!=='linux'?'linux-required':
    inventory.build.native.checkoutBrokerSha256?'present':'broker-missing');
  assert.match(inventory.build.buildDigest,/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(inventory),/\/Users\/|node_modules|\/home\/|credential/);
  const key=()=>{
    const {publicKey,privateKey}=generateKeyPairSync('ed25519');
    return {public:publicKey.export({format:'der',type:'spki'}).toString('base64'),
      sign:(s:string)=>sign(null,Buffer.from(s,'base64'),privateKey).toString('base64')};
  };
  const operator=key(),checker=key(),owner=key(),reviewer=key();
  const setup={version:1,action:'identify',installation:{projectId:randomUUID(),installationId:randomUUID(),
    endpoint:inventory.recorded?.endpoint??'system-socket',runtimeDigest:inventory.recorded?.runtimeDigest??digest('fixture'),
    anchor:digest('dummy journal'),operatorSpki:operator.public,reviewerSpki:checker.public,
    buildDigest:inventory.build.buildDigest,supervisorDigest:inventory.supervisorDigest}};
  const identified=inspectWorker(setup) as Data;
  assert.equal(identified.subjectDigest,digest(identified.subject));
  assert.equal(identified.executionAllowed,false);
  assert.equal(identified.rootStatus,inventory.rootStatus);
  assert.throws(()=>inspectWorker({...setup,rootStatus:'public-pins-match'}));
  const observedAt=Date.now();
  const reports={observedAt,checks:inventory.controls.map(control=>{
    const bytes=Buffer.from('Fictional shape only. No measurement. '+control);
    return {control,result:'passed',reportSha256:sha(bytes),reportBase64:bytes.toString('base64')};
  })};
  const input={...setup,action:'prepare',epoch:1,issuedAt:observedAt,expiresAt:observedAt+120000,reports};
  const [first,...rest]=reports.checks;
  const manifest={version:1,epoch:1,observedAt,subjectDigest:identified.subjectDigest,
    checks:reports.checks.map(({reportBase64,...rest})=>rest)};
  assert.throws(()=>reviewCommitment({...manifest,checks:manifest.checks.slice(1)},identified.subject,1,observedAt));
  assert.throws(()=>reviewCommitment({...manifest,subjectDigest:digest('wrong')},identified.subject,1,observedAt));
  if(inventory.gate!=='passed'||inventory.recorded?.mode!=='tasks'){
    assert.throws(()=>inspectWorker(input));
    t.diagnostic('The recorded guest is unavailable for this build. Preparation was correctly refused.');
    return;
  }
  assert.throws(()=>inspectWorker({...input,reports:{...reports,checks:[{...first,reportSha256:digest('wrong')},...rest]}}));
  const response=spawnSync(process.execPath,['scripts/worker-review.ts'],{
    env:{},input:JSON.stringify(input),encoding:'utf8',timeout:15000});
  assert.equal(response.status,0,response.stderr);
  assert.ok(!response.stdout.includes(first.reportBase64));
  const {signingBytes,statement,reviewEvidence,executionAllowed,rootStatus}=JSON.parse(response.stdout);
  assert.equal(rootStatus,inventory.rootStatus);
  assert.equal(executionAllowed,false);
  assert.deepEqual(reviewEvidence,manifest);
  assert.equal(statement.reviewEvidenceDigest,reviewCommitment(manifest,identified.subject,1,observedAt));
  assert.notEqual(signingBytes.owner,signingBytes.independent);
  const signatures={ownerSpki:owner.public,independentSpki:reviewer.public,
    ownerSignature:owner.sign(signingBytes.owner),independentSignature:reviewer.sign(signingBytes.independent)};
  const query={...input,action:'verify',signatures};
  const checked=inspectWorker(query) as Data;
  assert.equal(checked.rootStatus,inventory.rootStatus);
  assert.equal(checked.signaturesMatch,true);assert.equal(checked.trustInstalled,false);assert.equal(checked.executionAllowed,false);
  assert.throws(()=>inspectWorker({...query,signatures:{...signatures,ownerSpki:operator.public,
    ownerSignature:operator.sign(signingBytes.owner)}}));
  assert.throws(()=>inspectWorker({...query,signatures:{...signatures,ownerSignature:owner.sign(signingBytes.independent)}}));
});
