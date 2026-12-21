// Runs only in the non-root, disposable qualification container built by
// verify-checkout.sh. No user checkout, worker command or host connection.
import {execFileSync,spawnSync} from 'node:child_process';
import {generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import assert from 'node:assert/strict';
import {unlinkSync,existsSync,lstatSync,readFileSync,readdirSync,writeFileSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
import {canonical,digest} from '../../src/contracts.ts';
import {identity} from '../../src/checkout.ts';
import {unified} from '../../src/source-files.ts';
import {openCheckoutRecovery,checkoutRecoveryPermit,inspectCheckoutPosition,inspectCheckoutHistory,inspectCheckoutProvision,openCheckoutBroker,provisionCheckoutJournal,type ApprovedCheckout} from '../../src/delivery/checkout-broker.ts';
import {checkoutJournalPermit,recoverCheckoutJournal} from '../../src/delivery/broker/journal-recovery.ts';
import {qualificationProvision} from '../../src/delivery/broker/qualification.ts';

const root='/rig-qualification/checkout',privateDir='/rig-qualification/private';
assert.equal(process.platform,'linux');
assert.equal(process.cwd(),'/rig-qualification/test');
assert.ok(process.geteuid?.()&&existsSync('/.dockerenv')&&!existsSync('/var/run/docker.sock'));
for(const name of ['/rig-qualification',privateDir,root]){
  const st=lstatSync(name);
  assert.ok(st.isDirectory()&&st.uid===process.geteuid!()&&st.dev===lstatSync('/').dev&&(st.mode&0o7777)===0o700);
}
assert.deepEqual(readdirSync(root),[]);assert.deepEqual(readdirSync(privateDir),[]);
const git=(...args:string[])=>execFileSync('/usr/bin/git',args,{cwd:root,
  env:{HOME:'/nonexistent',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',LC_ALL:'C'},
  encoding:'utf8',timeout:5000}).trim();
const read=(file:string)=>readFileSync(join(root,file),'utf8');
const write=(file:string,value:string)=>writeFileSync(join(root,file),value,{mode:0o644});
process.umask(0o022);
git('init','-q','-b','main');
const scope:ApprovedCheckout['scope']=[randomUUID(),randomUUID(),randomUUID(),randomUUID(),randomUUID()];
const files=['done.mjs','title.mjs'].map((name,index)=>{
  const before=index?'export const title = "Daylist";\n':'export const done = false;\n';
  const after=index?'export const title = "Daylist tasks";\n':'export const done = true;\n';
  write(name,before);
  return {fileId:randomUUID(),name,before,after,kind:'source',revision:'1',draftRevision:'1',
    beforeDigest:digest(before),afterDigest:digest(after),diff:unified(name,before,after)};
});
chmodSync(join(root,files[0].name),0o755);
write('other.txt','base\n');
git('add','--','done.mjs','title.mjs','other.txt');
git('-c','user.name=Local Fixture','-c','user.email=fixture@example.invalid','commit','-qm','Controlled fixture');
write('other.txt','unrelated edit\n');
write('draft.txt','pending draft\n');
const index=readFileSync(join(root,'.git/index'));
const repository='rig-qualification/fixture';
const basis={format:'private-text-patch.v1' as const,files,repository,base:'main',head:'checkout-review',taskRevision:'1',
  baseDigest:digest(files.map(f=>[f.name,f.beforeDigest])),headDigest:digest(files.map(f=>[f.name,f.afterDigest]))};
const approved:ApprovedCheckout={version:1,scope,deliveryId:randomUUID(),proofId:randomUUID(),revision:'2',
  reviewDigest:digest('review'),testsDigest:digest('fixture-only'),exact:{...basis,bundleDigest:digest(['delivery.patch.v1',scope,basis])},
  target:{repository,rootIdentity:identity(root),gitIdentity:identity(join(root,'.git')),commit:git('rev-parse','HEAD'),
    checkoutGeneration:'1',branch:'main'}};
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
let allowed=true;
const options=qualificationProvision({witnessed:true,journalId:randomUUID(),approvalKey:publicKey,exclusive:()=>allowed,current:()=>approved});
const history=(expectedStamp?:string)=>inspectCheckoutHistory({version:1,qualification:options,expectedStamp});
const initial=()=>inspectCheckoutProvision({version:1,qualification:options});
await assert.rejects(history());
await assert.rejects(initial());
assert.ok(!existsSync(options.journalPath));
const provisioned=provisionCheckoutJournal(options);
assert.equal(provisioned.evidence,'qualification');
const receipt=await initial();
assert.equal(receipt.status,'provision_receipt');assert.equal(receipt.genesis,provisioned.genesis);
assert.equal(receipt.executionAllowed||receipt.applicationAllowed,false);
assert.deepEqual(receipt.actions,[]);
assert.deepEqual(await initial(),receipt);
allowed=false;
await assert.rejects(initial());
allowed=true;
const beforeId=approved.proofId;
approved.proofId=randomUUID();
await assert.rejects(initial());
approved.proofId=beforeId;
assert.throws(()=>provisionCheckoutJournal(options));
assert.deepEqual(await initial(),receipt);
let broker=openCheckoutBroker(options);
assert.throws(()=>openCheckoutBroker({...options}));
const signature=(packet:object)=>sign(null,Buffer.from(canonical(packet)),privateKey);
const denied=broker.preview('apply');
assert.throws(()=>broker.commit(denied.packet,Buffer.alloc(64)));
assert.equal(broker.reconcile().state,'unchanged');
const stale=broker.preview('apply');
write('other.txt','a newer unrelated edit\n');
assert.throws(()=>broker.commit(stale.packet,signature(stale.packet)));
for(const file of files)assert.equal(read(file.name),file.before);
const review=broker.preview('apply');
assert.equal(review.packet.purpose,'rig.checkout-qualification.v1');
const applied=broker.commit(review.packet,signature(review.packet));
assert.equal(applied.evidence,'qualification');assert.equal(applied.status,'verified');
await assert.rejects(initial());
assert.throws(()=>broker.commit(review.packet,signature(review.packet)));
for(const file of files)assert.equal(read(file.name),file.after);
assert.equal(lstatSync(join(root,files[0].name)).mode&0o777,0o755);
assert.deepEqual(index,readFileSync(join(root,'.git/index')));
broker.close();
const observed=await history(applied.stamp);
assert.equal(observed.sequence,5);assert.equal(observed.recordedState,'applied');
assert.equal(observed.staged,false);assert.equal(observed.remaining,0);
assert.equal(observed.witness,'matched');assert.equal(observed.applicationAllowed,false);
assert.equal(observed.executionAllowed,false);assert.deepEqual(observed.actions,[]);
assert.equal((await history()).witness,'unwitnessed');
await assert.rejects(inspectCheckoutHistory({version:1,qualification:{...options}}));
writeFileSync(options.journalPath+'-wal','untrusted sidecar',{flag:'wx',mode:0o600});
await assert.rejects(history(applied.stamp));
unlinkSync(options.journalPath+'-wal');
function spill(){
  const interrupted=spawnSync(process.execPath,['--input-type=module','-e',`
    import {DatabaseSync} from 'node:sqlite';
    process.umask(0o077);
    const db=new DatabaseSync(process.argv[1]);
    db.exec('PRAGMA cache_size=1; BEGIN IMMEDIATE; CREATE TABLE interrupted_write(v BLOB); INSERT INTO interrupted_write VALUES(zeroblob(400000))');
    process.exit(44);
  `,options.journalPath],{timeout:10000,env:{HOME:'/nonexistent',LC_ALL:'C'}});
  assert.equal(interrupted.status,44);
}
// Interrupt a real SQLite transaction after the first page spills. The
// immutable reader must not perform recovery itself. Wrong approvals and
// signed but stale heads must leave the only retained pair byte-for-byte intact.
{
  const state={version:1 as const,qualification:options,expectedStamp:applied.stamp!,genesis:provisioned.genesis};
  const rollback=options.journalPath+'-journal';
  spill();
  const bytes=()=>[options.journalPath,rollback].map(file=>readFileSync(file));
  const saved=bytes();
  assert.equal(saved[1].subarray(0,8).toString('hex'),'d9d505f920a163d7');
  await assert.rejects(history(applied.stamp));
  assert.throws(()=>openCheckoutBroker(options));
  const old={...state,expectedStamp:digest('different')};
  await assert.rejects(checkoutJournalPermit(old));
  const permit=await checkoutJournalPermit(state);
  await assert.rejects(recoverCheckoutJournal({...state,permit,signature:Buffer.alloc(64)}));
  assert.deepEqual(bytes(),saved);
  const token={...state,permit,signature:signature(permit)};
  const receipt=await recoverCheckoutJournal(token);
  assert.ok(receipt.journalRecovered);
  assert.equal(receipt.stamp,applied.stamp);
  assert.deepEqual(receipt.actions,[]);
  assert.equal(existsSync(rollback),false);
  await assert.rejects(recoverCheckoutJournal(token));
  assert.deepEqual(await history(applied.stamp),observed);
  const view=await checkoutRecoveryPermit(state,'inspect');
  const reader=await openCheckoutRecovery({...state,permit:view,signature:signature(view)});
  try{
    assert.equal(reader.reconcile().stamp,applied.stamp);
    for(const op of ['reverse','apply','finish'] as const)assert.throws(()=>reader.preview(op));
    assert.throws(reader.previewCleanup);
  }finally{reader.close()}
  for(const file of files)assert.equal(read(file.name),file.after);
  assert.deepEqual(index,readFileSync(join(root,'.git/index')));
  console.log('Authenticated rollback restored only the exact retained journal. Inspection was read-only.');
}
// Simulate losing the success response. Reopen using the same journal and
// independently observe the checkout before reviewing a reversal.
broker=openCheckoutBroker(options);
assert.deepEqual(broker.reconcile().actions,['reverse']);
assert.throws(()=>broker.preview('apply'));
write('draft.txt','later draft\n');
const undo=broker.preview('reverse');
allowed=false;
assert.throws(()=>broker.commit(undo.packet,signature(undo.packet)));
allowed=true;
const fresh=broker.preview('reverse');
const reversed=broker.commit(fresh.packet,signature(fresh.packet));
assert.equal(reversed.status,'verified');
assert.equal(broker.reconcile().state,'unchanged');
broker.close();
await assert.rejects(history(applied.stamp));
const latest=await history(reversed.stamp);
assert.equal(latest.sequence,10);
assert.equal(latest.recordedState,'unchanged');
// A new permit confers one action at one witnessed head. It must not
// re-enable application or perform a reversal with stale authority.
async function recovery(stamp:string,action:'cleanup'|'reverse'|'finish'){
  const state={version:1 as const,qualification:options,expectedStamp:stamp,genesis:provisioned.genesis};
  await assert.rejects(checkoutRecoveryPermit({...state,expectedStamp:digest('different')},action));
  const permit=await checkoutRecoveryPermit(state,action);
  await assert.rejects(openCheckoutRecovery({...state,permit,signature:Buffer.alloc(64)}));
  const token={...state,permit,signature:signature(permit)};
  const candidate=await openCheckoutRecovery(token);
  assert.throws(()=>candidate.preview('apply'));
  assert.throws(()=>candidate.preview(action==='reverse'?'finish':'reverse'));
  if(action!=='cleanup')assert.throws(candidate.previewCleanup);
  return {candidate,token};
}
async function signedStep(stamp:string,action:'finish'|'reverse'){
  const {candidate,token}=await recovery(stamp,action);
  const next=candidate.preview(action);
  const complete=candidate.commit(next.packet,signature(next.packet));
  candidate.close();
  assert.equal(complete.status,'verified');
  await assert.rejects(openCheckoutRecovery(token));
  return complete.stamp!;
}

// Kill the *fixed fixture* between its two writes. The signed orphans
// on the two sides of an exchange contain opposite byte sequences.
for(const swapped of [false,true]){
  const child=spawnSync(process.execPath,['scripts/qualification/interrupt.ts'],{
    timeout:15000,encoding:'utf8',env:{HOME:'/nonexistent',LC_ALL:'C'},
    input:JSON.stringify({approved,journalId:options.journalId,swapped,
      fixtureKey:privateKey.export({format:'der',type:'pkcs8'}).toString('base64')})});
  assert.equal(child.status,82,child.stderr);
  const stamp=child.stdout;
  assert.match(stamp,/^[a-f0-9]{64}$/);
  const interrupted=await history(stamp);
  assert.equal(interrupted.staged,true);
  assert.equal(readdirSync(root).filter(f=>f.startsWith('.rig-broker-')).length,1);
  const {candidate,token}=await recovery(stamp,'cleanup');
  const denied=candidate.previewCleanup();
  assert.equal(denied.packet.exchanged,swapped);
  assert.throws(()=>candidate.commitCleanup({...denied.packet,exchanged:!swapped},signature(denied.packet)));
  const cleanup=candidate.previewCleanup();
  const done=candidate.commitCleanup(cleanup.packet,signature(cleanup.packet));
  candidate.close();
  assert.equal(done.status,'cleaned');
  await assert.rejects(openCheckoutRecovery(token));
  assert.equal(read(files[0].name),swapped?files[0].after:files[0].before);
  assert.equal(read(files[1].name),files[1].before);
  assert.equal(readdirSync(root).filter(f=>f.startsWith('.rig-broker-')).length,0);
  if(swapped){
    const fixed=await signedStep(done.stamp!,'finish');
    for(const file of files)assert.equal(read(file.name),file.after);
    const undone=await signedStep(fixed,'reverse');
    assert.equal((await history(undone)).recordedState,'unchanged');
  }
}
const position=()=>inspectCheckoutPosition({version:1,qualification:options,genesis:provisioned.genesis});
for(const cut of ['before','after']){
  const prior=await position();
  assert.equal(prior.phase,'stable');
  const child=spawnSync(process.execPath,['scripts/qualification/interrupt.ts'],{
    timeout:15000,encoding:'utf8',env:{HOME:'/nonexistent',LC_ALL:'C'},
    input:JSON.stringify({approved,journalId:options.journalId,cut,at:prior.sequence+(cut==='after'?3:0),
      fixtureKey:privateKey.export({format:'der',type:'pkcs8'}).toString('base64')})});
  assert.equal(child.status,cut==='before'?83:84,child.stderr);
  assert.equal(child.stdout,'');
  const pending=await position();
  assert.equal(pending.phase,'pending');
  assert.deepEqual(pending.actions,[]);
  assert.equal(pending.sequence,prior.sequence+(cut==='after'?2:0));
  // A later interrupted open can also leave a rollback journal. Neither
  // the predecessor nor a guessed new head can be assumed to have won.
  spill();
  await assert.rejects(history());
  const state={version:1 as const,qualification:options,expectedStamp:pending.stamp,genesis:provisioned.genesis};
  const permit=await checkoutJournalPermit(state);
  const result=await recoverCheckoutJournal({...state,permit,signature:signature(permit)});
  const actual=await position();
  assert.equal(actual.phase,'stable');
  assert.ok(actual.epoch>pending.epoch);
  assert.equal(actual.sequence,prior.sequence+(cut==='after'?3:0));
  assert.equal(actual.stamp,result.stamp);
  if(cut==='before')assert.equal(result.stamp,prior.stamp);
  else{
    assert.notEqual(result.stamp,pending.stamp);
    assert.equal(result.remaining,1);
    assert.equal(read(files[0].name),files[0].after);
    assert.equal(read(files[1].name),files[1].before);
    const complete=await signedStep(result.stamp,'finish');
    await signedStep(complete,'reverse');
  }
}
console.log('Both pending receipt outcomes were witnessed without a checkout retry.');
allowed=false;await assert.rejects(history());
for(const file of files)assert.equal(read(file.name),file.before);
assert.equal(read('other.txt'),'a newer unrelated edit\n');
assert.equal(read('draft.txt'),'later draft\n');
assert.deepEqual(index,readFileSync(join(root,'.git/index')));
assert.deepEqual(readdirSync(root).filter(file=>file.startsWith('.rig-broker-')),[]);
console.log('Qualification passed. Sealed interruptions, cleanup, finish and signed reversal preserved the index, mode and unrelated edits.');
