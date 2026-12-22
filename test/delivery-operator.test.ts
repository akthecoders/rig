import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn,spawnSync,execFileSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {randomUUID,generateKeyPairSync} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {newRegistry} from '../src/registry.ts';
import {newWorkspace} from '../src/rpc.ts';
import {continuity} from '../src/storage.ts';
import {digest,type Data} from '../src/contracts.ts';
import {witness} from '../src/operator/storage.ts';
import {operatorGuidance} from '../src/delivery/operator-guidance.ts';

test('private operator pipe reopens a real reviewed checkout, retains attempts and never turns local review into execution',
  {timeout:45_000},async t=>{
  if(!existsSync('build/folder-helper.node'))return t.skip('Requires native Git descriptor support.');
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'rig-operator-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const folder=(name:string)=>{const p=join(dir,name);mkdirSync(p,{mode:0o700});return p};
  const home=folder('private'),root=folder('sample'),local=folder('operator'),remote=folder('witness');
  const env={PATH:process.env.PATH,HOME:dir,HARNESS_HOME:home,LANG:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
    GIT_TERMINAL_PROMPT:'0',GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'writer@example.invalid',
    GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'writer@example.invalid'};
  const git=(...args:string[])=>execFileSync('git',['-c','core.hooksPath=/dev/null',...args],{cwd:root,env,timeout:8000,encoding:'utf8'}).trim();
  const name='limit.js',before='export const limit = 7;\n',after='export const limit = 8;\n';
  git('init','-q','--initial-branch=main','--object-format=sha1');
  writeFileSync(join(root,name),before);
  git('add','--',name);git('commit','-qm','Review starting point');
  const commit=git('rev-parse','HEAD'),path=join(home,'registry.sqlite');
  async function create(){
    const registry=newRegistry(path),workspace=newWorkspace(registry,home),history=continuity(registry.db,home);
    try{
      const projectId=registry.add(root,'Reading list').id;
      const {contextId,profileId}=await workspace({version:2,operation:'project.list',requestId:randomUUID(),input:{}});
      const call=(operation:string,input:Data)=>workspace({version:2,operation,requestId:randomUUID(),projectId,input:{...input,contextId}});
      const {workItemId}=await call('work.create',{title:'Update limit',kind:'feature'});
      const {taskId}=await call('task.create',{workItemId,expectedRevision:'1',target:'checkout',objective:'Review the new loan limit'});
      const {sessionId}=await call('session.open',{taskId,workItemId});
      const work={workItemId,taskId,sessionId},edit={...work,expectedTaskRevision:'1'};
      const {fileId}=await call('file.import',{...work,name,text:before,kind:'source'});
      const {baseDigest}=await call('file.open',{...work,fileId});
      await call('file.saveDraft',{...edit,fileId,expectedRevision:'0',baseDigest,text:after});
      const draft=await call('delivery.prepare',{...edit,repository:'library/catalog',base:'main',head:'expand',fileIds:[fileId],
        plan:{summary:'Increase loan limit',risks:[],checks:['renewals']},critique:{findings:[],openQuestions:[]},
        pr:{title:'Limits',body:'Extend the limit.',rollback:'Restore the previous limit.'}});
      const {deliveryId,reviewDigest}=draft;
      const reviewed=await call('delivery.review',{...edit,deliveryId,expectedRevision:draft.revision,reviewDigest});
      assert.equal(reviewed.operatorReference,undefined);
      const view=await call('delivery.get',{...work,deliveryId});
      const ref={profileId,scope:{projectId,...work,deliveryId},review:{proofId:reviewed.proof.proofId,
        expectedTaskRevision:'1',expectedRevision:reviewed.revision}};
      assert.deepEqual(view.operatorReference,ref);
      assert.equal(view.operatorGuidance.length,1);
      assert.match(view.operatorGuidance[0],/1 source file/);
      const release=registry.pinOperatorCheckout(projectId,registry.get(projectId).revision);
      assert.equal(registry.operatorCheckoutBound(projectId),true);
      assert.throws(()=>registry.evidenceTarget(projectId,'read_git_revision'));
      release();
      assert.throws(()=>registry.operatorCheckoutBound(projectId));
      history.advance();
      return ref;
    }finally{history.close();workspace.close();registry.close()}
  }
  const ref=await create();
  for(const file of [path,join(home,'continuity.sqlite')])chmodSync(file,0o600);
  const spki=()=>generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'der'}).toString('base64');
  const installation={installationId:randomUUID(),runtimeDigest:digest('no-run'),endpoint:'system-socket',
    operatorSpki:spki(),reviewerSpki:spki(),journalDirectory:local,witnessDirectory:remote};
  async function run(input:Data,commands:Data[]=[],failure=false,deny=false){
    const child=spawn(process.execPath,['scripts/delivery-operator.ts'],{env,stdio:['pipe','pipe','pipe'],timeout:9000});
    const result=once(child,'exit'),records:Data[]=[];
    let error='';
    child.stderr.on('data',chunk=>{error+=chunk});
    try{
      for await(const line of createInterface({input:child.stdout})){
        const row=JSON.parse(line),q=row.prompt;
        if(!q){records.push(row);continue}
        let response:Data;
        if(q.kind==='reference')response=input;
        else if(q.kind==='read-git-revision'){
          assert.equal(q.projectId,ref.scope.projectId);
          assert.equal(q.processOnly,true);
          response={pin:q.pin,confirmed:!deny};
        }else{
          assert.equal(q.kind,'command');
          assert.ok(!JSON.stringify(q.last).includes('withheld-data'));
          records.push(q.last);response=commands.shift()??{action:'close'};
        }
        child.stdin.write(JSON.stringify({version:1,promptId:row.promptId,response})+'\n');
      }
      const [code]=await result;
      assert.equal(code,failure?1:0,error);
      assert.doesNotMatch(error,/withheld-data|sample\/|limit\.js|grants\.sqlite|folder-helper/);
      return records;
    }finally{if(child.exitCode===null)child.kill('SIGTERM')}
  }
  const request={version:1,action:'provision',...ref,installation};
  await run(request,[],true,true);
  await run({...request,installation:{...installation,journalDirectory:root}},[],true);
  const [created]=await run(request);
  assert.equal(created.status,'provisioned');
  assert.equal(created.executionAllowed,false);
  await run(request,[],true);
  // Losing the initial pipe reply must never require overwriting either ledger.
  const lookup={...request,action:'provision.receipt'};
  const ledgers=[join(local,'jobs.sqlite'),join(local,'grants.sqlite'),join(remote,'witness.sqlite')];
  const pins=()=>ledgers.map(p=>digest(readFileSync(p).toString('hex')));
  const first=pins();
  assert.deepEqual((await run(lookup))[0],created);
  await run({...lookup,installation:{...installation,installationId:randomUUID()}},[],true);
  await run({...lookup,installation:{...installation,reviewerSpki:spki()}},[],true);
  await run({...lookup,installation:{...installation,anchor:created.anchor}},[],true);
  const sidecar=ledgers[2]+'-journal';
  writeFileSync(sidecar,'incomplete',{mode:0o600,flag:'wx'});
  await run(lookup,[],true);
  assert.equal(readFileSync(sidecar,'utf8'),'incomplete');
  rmSync(sidecar);
  assert.deepEqual(pins(),first);
  assert.deepEqual((await run(lookup))[0],created);
  const job={repository:'library/catalog',branch:'main',commit,controls:{version:1,attemptId:randomUUID(),epoch:1,
    preparedAt:Date.now(),toolchain:'node',checks:[{checkId:'unit',path:'spec.mjs',text:"import test from 'node:test'; test('catalog',()=>{});"}],
    independent:{reviewerId:randomUUID(),sourceRevision:'1',checks:[{checkId:'independent-unit',path:'case.mjs',
      text:"import test from 'node:test'; test('withheld-data',()=>{});"}]},support:[],maxSteps:6,maxSeconds:60,maxOutputBytes:65536}};
  const open={...request,action:'open',job,installation:{...installation,anchor:created.anchor}};
  const [identified]=await run({...open,action:'identify'});
  const [opened,prepared,status]=await run(open,[{action:'prepare'},{action:'status'}]);
  assert.equal(opened.activation,identified.activation);
  assert.equal(prepared.gateAllowed,false);
  assert.equal(prepared.plans.length,3);
  assert.equal(prepared.signing.length,3);
  assert.deepEqual(prepared.grants,prepared.plans.map((p:Data)=>({approvalId:p.approvalId,status:'missing'})));
  assert.equal(Object.hasOwn(status,'grants'),false);
  assert.notEqual(prepared.signing[0].operator,prepared.signing[0].reviewer);
  assert.equal(status.status,'prepared');
  await run(lookup,[],true); // Initial receipt is no longer an option once the operator store has been used.
  const activation=join(remote,'activation.sha256');
  writeFileSync(activation,opened.activation,{mode:0o600});
  const monitor=witness(remote,'activation',opened.activation);
  assert.ok(monitor());
  const [,recovered,reopened,blocked]=await run(open,[{action:'prepare'},{action:'status'},{action:'run'}]);
  assert.deepEqual(recovered.grants,prepared.grants);
  assert.deepEqual(recovered.signing,prepared.signing);
  assert.deepEqual(status,reopened);
  assert.equal(blocked.status,'blocked');
  rmSync(activation);assert.equal(monitor(),false);
  writeFileSync(activation,opened.activation,{mode:0o600});
  assert.equal(monitor(),false);
  await run({...open,review:{...ref.review,proofId:randomUUID()}},[],true);
  const jobs=join(local,'jobs.sqlite');
  const crash=spawnSync(process.execPath,['--input-type=module','-e',`
    import {DatabaseSync} from 'node:sqlite';
    process.umask(0o077);
    const db=new DatabaseSync(process.argv[1]);
    db.exec('PRAGMA cache_size=2; BEGIN IMMEDIATE; CREATE TABLE interrupted(b BLOB); INSERT INTO interrupted VALUES(zeroblob(200000))');
    process.exit(23);
  `,jobs],{env,timeout:8000});
  assert.equal(crash.status,23);
  assert.ok(existsSync(jobs+'-journal'));
  const [,restored]=await run(open,[{action:'status'}]);
  assert.deepEqual(restored,status);
  const checked=new DatabaseSync(jobs,{readOnly:true});
  try{assert.equal(checked.prepare("SELECT name FROM sqlite_schema WHERE name='interrupted'").get(),undefined)}finally{checked.close()}
  assert.equal(existsSync(jobs+'-journal'),false);
  symlinkSync(activation,jobs+'-journal');
  try{await run(open,[],true)}finally{rmSync(jobs+'-journal')}
  assert.equal(readFileSync(activation,'utf8'),opened.activation);
  const noProof={...open,review:undefined};
  const [,history]=await run(noProof,[{action:'status'}]);
  assert.equal(history.status,'blocked');
  assert.equal(history.gateAllowed,false);
  assert.equal(history.reconciliationPending,false);
  for(const key of ['review','grants','testsDigest'])assert.equal(history[key],undefined);
  const [,stopped]=await run(open,[{action:'cancel'}]);
  assert.equal(stopped.status,'cancelled');
  await run(open,[{action:'prepare'}],true);
  const [,resumed,past,again]=await run(noProof,[{action:'reconcile'},{action:'status'},{action:'reconcile'}]);
  for(const record of [resumed,past,again]){
    assert.equal(record.status,'cancelled');
    assert.equal(record.gateAllowed,false);
    assert.equal(record.reconciliationPending,false);
  }
  const data=new DatabaseSync(path,{readOnly:true});
  try{assert.equal(data.prepare('SELECT count(*) AS n FROM evidence_policy').get()?.n,0)}finally{data.close()}
  assert.equal(readFileSync(join(root,name),'utf8'),before);
  assert.equal(git('status','--porcelain'),'');
  renameSync(join(remote,'witness.sqlite'),join(remote,'lost.sqlite'));
  await run(open,[],true);
  assert.equal(existsSync(join(remote,'witness.sqlite')),false);
});


test('operator guidance describes independent file, capacity and branch restrictions before handoff',()=>{
  const base={base:'main',head:'change',repository:'examples/list'};
  const files=Array.from({length:9},(_,i)=>({kind:'source',name:'unit'+i+'.mts'}));
  const supported=operatorGuidance({...base,files});
  assert.equal(supported.length,1);
  assert.match(supported[0]!,/9 source files/);
  const notes=operatorGuidance({...base,base:'a'.repeat(40),files:[...files,{kind:'test',name:'unit.test.js'}]});
  assert.equal(notes.length,3);
  assert.match(notes[0]!,/Supply tests separately/);
  assert.match(notes[1]!,/up to 9 source/);
  assert.match(notes[2]!,/distinct base and head/);
  assert.equal(operatorGuidance({...base,head:base.base,files}).length,2);
  assert.match(operatorGuidance({...base,files:[{kind:'source',name:'lib.py'}]})[0]!,/cannot run/);
});
