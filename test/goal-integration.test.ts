import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,symlinkSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {readFileSync,chmodSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {digest} from '../src/contracts.ts';
import {newRegistry} from '../src/registry.ts';
import {newWorkspace} from '../src/rpc.ts';
import type {Data} from '../src/contracts.ts';
import {teamFixture} from '../server/teams.ts';
import {InvestigationFixture} from '../server/team-investigation.ts';
import type {Store} from '../server/team-state.ts';
import {fresh,versions} from '../server/team-state.ts';
import {FixtureLedger} from '../server/ledger.ts';
import type {Identity} from '../server/team-access.ts';

async function pilot(t:TestContext){
  const dir=realpathSync(mkdtempSync('/tmp/rig-goal-'));
  const root=join(dir,'tree');
  mkdirSync(root);
  let store=newRegistry(join(dir,'store.sqlite'),'fixture'),dispatch=newWorkspace(store,dir);
  const p=store.add(root,'Cloud reader').id;
  t.after(()=>{dispatch.close();store.close();rmSync(dir,{recursive:true,force:true})});
  let account=await dispatch({version:2,operation:'project.list',requestId:randomUUID(),input:{}});
  const call=(operation:string,args:Data={},profile=false,requestId:string=randomUUID())=>dispatch({
    version:2,operation,requestId,projectId:profile?undefined:p,input:{...args,contextId:account.contextId}});
  const restart=async()=>{
    dispatch.close();store.close();
    store=newRegistry(join(dir,'store.sqlite'),'fixture');dispatch=newWorkspace(store,dir);
    account=await dispatch({version:2,operation:'project.list',requestId:randomUUID(),input:{}});
  };
  const {workItemId}=await call('work.create',{title:'Prove a delivery assumption',kind:'feature'});
  const {taskId}=await call('task.create',{workItemId,expectedRevision:'1',target:'checkout',objective:'Assess spectral budgets'});
  const {sessionId}=await call('session.open',{taskId,workItemId});
  const scope={workItemId,taskId,sessionId},edit={...scope,expectedTaskRevision:'1'};
  const file=async(name:string,text:string,kind='source')=>(await call('file.import',{...scope,name,text,kind})).fileId;
  async function bind(name:string,kind='folder',scope?:string){
    const {previewId}=await call('context.preview',{kind,name,scope});
    const {generation,source}=await call('context.apply',{previewId});
    return {sourceId:source.id,generation,version:source.version};
  }
  return {call,scope,edit,file,restart,account,p,root,bind,dir,
    facts:()=>store.db.prepare('SELECT f.path,f.language,b.facts FROM adaptive_map_files f JOIN adaptive_map_blobs b ON b.project_id=f.project_id AND b.principal=f.principal AND b.source_id=f.source_id AND b.id=f.blob_id ORDER BY f.path').all(),
    enableHead:()=>store.evidencePolicy(p,store.get(p).revision,'read_git_revision',true)};
}

test('unseen goal, stale review, replan, document and recovery share one authorized session',async t=>{
  const {call,scope,file,edit,restart}=await pilot(t);
  const fileId=await file('limit.ts','const limit = 3;'),extra=await file('notes.md','Assume a queue exists.');
  const criteria=[{type:'contains',query:'limit = 3',sourceIds:[fileId]},{type:'absent',query:'cancelled',sourceIds:[extra]}];
  const goal=await call('goal.open',{...edit,criteria,outcome:'Check limits'});
  const key={...scope,goalId:goal.goalId};
  const preview=await call('goal.preview',{...key,expectedRevision:goal.revision});
  assert.equal(preview.nodes.length,2);
  await restart();
  await assert.rejects(call('goal.start',{...key,expectedRevision:preview.revision,previewId:preview.previewId}),{status:409});
  const freshPlan=await call('goal.preview',{...key,expectedRevision:preview.revision});
  const run={...key,expectedRevision:freshPlan.revision,previewId:freshPlan.previewId};
  const requestId=randomUUID();
  const result=await call('goal.start',run,false,requestId);
  assert.equal(result.status,'verified');
  assert.equal(result.budget.spentCalls,2);
  assert.equal((await call('goal.start',run,false,requestId)).recovered,true);
  const report=await call('goal.report',{...key,expectedRevision:result.revision});
  const create={...scope,expectedRevision:'0',previewId:report.previewId,previewDigest:report.previewDigest};
  const doc=await call('document.create',create);
  assert.equal((await call('document.get',{...scope,documentId:doc.documentId})).sourcesCurrent,true);
  const {previewId,previewDigest}=await call('goal.report',{...key,expectedRevision:result.revision});
  const {baseDigest}=await call('file.open',{...scope,fileId});
  await call('file.replace',{...scope,fileId,baseDigest,expectedRevision:'1',text:'const limit = 4;'});
  await assert.rejects(call('document.create',{...create,previewId,previewDigest}),{status:409});
  const updated=await call('goal.get',key);
  assert.equal(updated.nodes.length,1);
  assert.equal(updated.results[1].status,'satisfied');
  assert.equal((await call('document.get',{...scope,documentId:doc.documentId})).sourcesCurrent,false);
  const plan=await call('goal.preview',{...key,expectedRevision:updated.revision});
  const inflight=call('goal.start',{...key,expectedRevision:plan.revision,previewId:plan.previewId});
  const pending=await call('goal.get',key);
  const stopped=await call('goal.pause',{...key,expectedRevision:pending.revision});
  await assert.rejects(inflight,{status:409});
  await restart();
  const resumed=await call('goal.resume',{...key,expectedRevision:stopped.revision});
  assert.equal(resumed.budget.spentCalls,3);
  assert.equal(resumed.nodes.length,1);
  const next=await call('goal.preview',{...key,expectedRevision:resumed.revision});
  assert.equal((await call('goal.start',{...key,expectedRevision:next.revision,previewId:next.previewId})).status,'disproved');
});

test('staged research, lazy graph, three-hop impact, changed evidence, expired cursors and relink fencing',async t=>{
  const {bind,call,dir,edit}=await pilot(t);
  const source=await bind('Atlas');
  const files=[{path:'src/a.ts',text:' '.repeat(4000)+'spectral_budget'},{path:'src/b.ts',text:'export const beta=2;'}];
  const entities=['atlas','river','mist','shore'].map(name=>({name,key:name,kind:'service'}));
  const relations=entities.map(({key},i)=>({from:key,to:entities[(i+1)%4].key,kind:'calls',path:'src/a.ts',line:1,
    certainty:'observed',propagation:'incompatible',change:'v2'}));
  const input={...source,files,entities,relations,revision:'v1'};
  const result=await call('context.refresh',input);
  assert.equal(result.stats.parsed,2);
  const current={...input,generation:result.generation,version:result.source.version};
  const again=await call('context.refresh',current);
  assert.equal(again.stats.parsed,0);
  assert.equal(again.generation,result.generation);
  const page=await call('graph.neighbors',{limit:1});
  assert.ok(page.cursor);
  const graph=await call('graph.neighbors',{kind:'service'});
  const nodeId=graph.nodes.find((n:Data)=>n.name==='atlas').id;
  assert.equal(graph.nodes[0].evidence,undefined);
  assert.ok((await call('graph.detail',{nodeId})).node);
  const impact=await call('impact.start',{nodeId,depth:3,direction:'outgoing',change:'v2'});
  assert.deepEqual(impact.paths.map((path:Data)=>path.hops),[1,2,3]);
  assert.ok(impact.paths.every((path:Data)=>!path.classification.startsWith('confirmed')));
  assert.equal((await call('impact.preview',{nodeId,depth:3,direction:'incoming'})).paths.length,3);
  await call('impact.cancel',{runId:impact.runId});
  await assert.rejects(call('impact.get',{runId:impact.runId}));
  const search=await call('research.open',{question:'spectral budget',mode:'private'},true);
  assert.equal(search.status,'unknown');
  assert.deepEqual(await call('research.check',{turnId:search.turnId},true),{current:true});
  const widened=await call('research.widen',{turnId:search.turnId},true);
  await assert.rejects(call('research.check',{turnId:search.turnId},true));
  await assert.rejects(call('research.check',{turnId:widened.turnId}));
  assert.deepEqual(await call('research.check',{turnId:widened.turnId},true),{current:true});
  assert.equal(widened.results[0].title,'src/a.ts');
  const criteria=[{type:'absent',query:'spectral_budget',sourceIds:[widened.results[0].sourceId]}];
  const goal=await call('goal.open',{...edit,outcome:'Check a full snapshot',criteria});
  const key={goalId:goal.goalId,workItemId:edit.workItemId,taskId:edit.taskId,sessionId:edit.sessionId};
  const proposal=await call('goal.preview',{...key,expectedRevision:goal.revision});
  assert.equal((await call('goal.start',{...key,expectedRevision:proposal.revision,previewId:proposal.previewId})).status,'disproved');
  const changed=await call('context.refresh',{...current,files:[files[0],{...files[1],text:'changed'}],revision:'v2'});
  assert.deepEqual([changed.stats.parsed,changed.stats.reused],[1,1]);
  await assert.rejects(call('research.check',{turnId:widened.turnId},true));
  await assert.rejects(call('research.ask',{turnId:widened.turnId,question:'what about it?'},true));
  const currentQuestion=await call('research.open',{question:'current deployed spectral budget',mode:'context'},true);
  assert.notEqual(currentQuestion.status,'match');
  assert.equal(currentQuestion.externalReads,0);
  await assert.rejects(call('graph.neighbors',{limit:1,cursor:page.cursor}),{status:409});
  const project=await call('project.get');
  const root=join(dir,'new');mkdirSync(root);
  await call('project.relink',{root,expectedRevision:project.localRevision,checkoutGeneration:project.checkoutGeneration});
  assert.equal((await call('context.list')).sources.length,0);
  await assert.rejects(call('graph.detail',{nodeId}));
  await assert.rejects(call('research.ask',{turnId:widened.turnId,question:'what about it?'},true));
});

test('selected local directories exclude siblings, links and changed files, including a large selection',async t=>{
  const {call,bind,root,account}=await pilot(t);
  if(!account.capabilities.includes('folder.v1'))return t.skip('Native folder reader unavailable.');
  const source=await bind('Waves','folder','core');
  mkdirSync(join(root,'core'));writeFileSync(join(root,'other.ts'),'outside');
  symlinkSync(join(root,'other.ts'),join(root,'core','alias.ts'));
  for(let i=0;i<36;i++)writeFileSync(join(root,'core',i+'.ts'),'export const limit='+i+';');
  const scan=await call('context.scanPreview',source);
  assert.equal(scan.files.length,36);
  writeFileSync(join(root,scan.files[0]),'changed');
  await assert.rejects(call('context.scanApply',{previewId:scan.previewId,files:scan.files}));
  const fresh=await call('context.scanPreview',source);
  assert.equal((await call('context.scanApply',{previewId:fresh.previewId,files:fresh.files})).stats.parsed,36);
});

test('normalized arbitrary events deduplicate after restart and cannot widen task-only inputs',async t=>{
  const {call,restart,scope,bind}=await pilot(t);
  const event={specversion:'1.0',source:'urn:dispatch:atlas',type:'supply.review.requested',id:'evt.0082',
    data:{title:'Investigate pigment shortage',reference:'ART-14',inputs:[{kind:'logs',text:'No pigment from the north supplier.'}]}};
  assert.equal((await call('trigger.import',{event})).received,true);
  await restart();
  assert.equal((await call('trigger.import',{event})).duplicate,true);
  await assert.rejects(call('trigger.import',{event:{...event,data:{...event.data,title:'Changed'}}}),{status:409});
  const inbox=await call('inbox.list');
  const item=inbox.items.find((r:Data)=>r.reference==='ART-14');
  const task={workItemId:item.workItemId,taskId:item.taskId};
  const view=await call('work.get',task);
  assert.ok(view.incoming?.goalId);
  const ctx={...task,sessionId:view.incoming.sessionId};
  const seen=await call('goal.get',{...ctx,goalId:view.incoming.goalId});
  assert.equal(seen.budget.spentCalls,1);
  assert.equal((await call('file.list',scope)).files.length,0);
  const snapshot=await bind('Notes');
  const fileIds=(await call('file.list',ctx)).files.map((r:Data)=>r.fileId);
  await assert.rejects(call('context.import',{...snapshot,...ctx,fileIds}));
});

test('fixture MCP and direct readings agree without mixing a personal query into provider traffic',async t=>{
  const {call}=await pilot(t);
  const result=await call('research.compare',{question:'INC-42 p95 latency',dataset:'relay'},true);
  assert.ok(result.results.length&&result.fixtureCalls>0);
  assert.equal(result.externalReads,0);
  assert.equal(result.status,'partial');
  const missing=await call('research.compare',{question:'INC-42009 p95 latency',dataset:'relay'},true);
  assert.equal(missing.status,'unknown');assert.deepEqual(missing.results,[]);
  const wrong=await call('research.compare',{question:'INC-42 "unseen cluster alias"',dataset:'relay'},true);
  assert.deepEqual(wrong.results,[]);
  assert.doesNotMatch(JSON.stringify(result),/RESTRICTED_SENTINEL/);
  await assert.rejects(call('research.ask',{turnId:result.turnId,question:'what about it?'},true));
  await assert.rejects(call('research.check',{turnId:result.turnId},true));
  await call('research.stop',{turnId:result.turnId},true);
});

test('teaching, transfer, drift, wrong task, correction and withdrawal stay private',async t=>{
  const {call,scope,edit}=await pilot(t);
  await call('guide.template.save',{...edit,name:'Read local logs',steps:[
    {target:'attached.logs',expectedOutcome:'logs.matches.v1',parameter:'service',service:'routing',level:'warning'}]});
  const example=(await call('skill.list',scope)).demonstrations[0];
  assert.equal(example.lesson.demonstration.values.service1,'routing');
  assert.equal((await call('skill.teach',{...edit,lesson:example.lesson})).activeRevision,null);
  const input={taskKind:'feature',facts:['selected'],controls:{query:'r1'},values:{region:'east'}};
  const lesson={title:'Read region',intent:'Compare two regions',applicability:{taskKinds:['feature'],requires:['selected'],excludes:['restricted']},
    parameters:[{name:'region',type:'text'}],steps:[{action:'read',control:'query',controlRevision:'r1',parameterNames:['region'],
      instruction:'Read the authorized region',expectedOutcome:'rows'}],demonstration:input};
  const taught=await call('skill.teach',{...edit,lesson});
  const key={...edit,skillId:taught.skillId};
  const transfer={...input,values:{region:'west'}};
  const drift={...input,controls:{query:'r2'}};
  const cases=[{kind:'fresh',input:transfer,expected:'ready'},{kind:'negative',input:{...input,facts:[]},expected:'inactive'},
    {kind:'drift',input:drift,expected:'paused'}];
  const review={...key,expectedRevision:taught.revision,reviewDigest:taught.reviewDigest,cases};
  await assert.rejects(call('skill.review',{...review,cases:cases.slice(0,2)}));
  const active=await call('skill.review',review);
  const use={...key,revision:active.activeRevision};
  assert.equal((await call('skill.use',{...use,input:transfer})).status,'ready');
  // These parameter values were absent from the demonstration and the review cases.
  for(const region of ['north-central','southeast']){
    const fresh={...input,values:{region}};
    assert.equal((await call('skill.use',{...use,input:fresh})).status,'ready');
    assert.equal((await call('skill.use',{...use,input:{...fresh,facts:['selected','restricted']}})).status,'inactive');
    assert.equal((await call('skill.use',{...use,input:{...fresh,controls:{query:'r3'}}})).status,'paused');
  }
  assert.equal((await call('skill.use',{...use,input:drift})).status,'paused');
  await assert.rejects(call('skill.use',{...use,input:{...input,taskKind:'incident'}}));
  const corrected=await call('skill.correct',{...key,expectedRevision:active.revision,lesson:{...lesson,title:'Check region'},reason:'Change label'});
  assert.equal(corrected.activeRevision,active.activeRevision);
  await call('skill.withdraw',{...key,expectedRevision:corrected.revision});
  await assert.rejects(call('skill.use',{...use,input}));
  assert.equal((await call('skill.list',scope)).items.find((item:Data)=>item.skillId===taught.skillId).withdrawn,true);
});

test('draft to reversal rehearsal, supplied CI and release evidence, no worker or deployment',async t=>{
  const {call,scope,file,edit}=await pilot(t);
  const fileId=await file('queue.ts','let budget=3;');
  const {baseDigest}=await call('file.open',{...scope,fileId});
  const draft={...edit,fileId,baseDigest,expectedRevision:'0',text:'let budget=5;'};
  await call('file.saveDraft',draft);
  const repository='waves/core',base='main',head='queue/five';
  const d=await call('delivery.prepare',{...edit,repository,base,head,fileIds:[fileId],
    plan:{summary:'Allow five entries',risks:['Slower reads'],checks:['unit']},critique:{findings:[],openQuestions:[]},
    pr:{title:'Adjust queue size',body:'Permit five objects.',rollback:'Restore three.'}});
  const key={...edit,deliveryId:d.deliveryId,expectedRevision:d.revision};
  const policy={toolchain:'node',checks:['unit'],withheld:['negative-case'],maxSteps:6,maxSeconds:30,maxOutputBytes:12000};
  const manifest=await call('delivery.manifest',{...key,policy});
  assert.equal(manifest.executionAllowed,false);
  const simulate={...key,policy,manifestDigest:manifest.manifestDigest,receipts:[
    {checkId:'unit',stage:'baseline',outcome:'passed'},{checkId:'unit',stage:'candidate',outcome:'failed'},
    {checkId:'negative-case',stage:'withheld',outcome:'passed'}]};
  assert.equal((await call('delivery.simulate',simulate)).repair.recommendation,'inspect_candidate');
  await assert.rejects(call('delivery.simulate',{...simulate,policy:{...policy,maxSteps:5}}));
  const now=Date.now(),shared={schemaVersion:1,repository,head,headDigest:d.bundle.headDigest};
  const policyFileId=await file('branch.json',JSON.stringify({schemaVersion:1,repository,base,requiredChecks:['unit']}),'decision');
  const ciFileId=await file('observations.json',JSON.stringify({...shared,base,baseDigest:d.bundle.baseDigest,
    checks:[{name:'unit',observedAt:now,receipt:'ci-23',result:'passed'}]}),'ci');
  const target={service:'queue',environment:'preview'};
  const window={start:now-60000,end:now};
  const control={artifact:'v1',deployment:'c'},baseline={artifact:'v1',deployment:'b',start:now-120000,end:now-60000};
  const candidate={artifact:'v2',deployment:'a'};
  const releaseFileId=await file('release.json',JSON.stringify({...shared,...target,...window,...candidate,baseline,control,
    commit:'c12',build:'b12',objectives:[{name:'duration',direction:'atMost',limit:90,maxRegression:10}]}),'release');
  const metricFileIds=[];
  for(const [cohort,reading] of Object.entries({candidate,baseline,control})){
    metricFileIds.push(await file(cohort+'.json',JSON.stringify({schemaVersion:1,...target,...window,...reading,cohort,
      measurements:[{name:'duration',value:cohort==='candidate'?150:72,samples:500}]}),'metrics'));
  }
  const observed=await call('delivery.update',{...key,policyFileId,ciFileId,releaseFileId,metricFileIds});
  assert.equal(observed.ci.status,'reported_pass');
  assert.equal(observed.release.status,'reported_degraded');
  const reviewed=await call('delivery.review',{...key,expectedRevision:observed.revision,reviewDigest:observed.reviewDigest});
  assert.deepEqual(reviewed.proof.effects,[]);
  await call('file.saveDraft',{...draft,expectedRevision:'1',text:'let budget=6;'});
  assert.equal((await call('delivery.get',{...scope,deliveryId:d.deliveryId})).status,'stale');
  await assert.rejects(call('delivery.manifest',{...key,expectedRevision:reviewed.revision,policy}));
});

test('central synthetic event intake binds enrollment, comparison, duplicate, identity and revocation',async t=>{
  const ledger=new FixtureLedger(':memory:');
  t.after(()=>ledger.close());
  let now=Date.now();
  const orgId=randomUUID(),projectId=randomUUID(),sourceId=randomUUID(),selector=randomUUID(),team=randomUUID();
  const actors:Identity[]=['subscription.enroll','event.deliver','brief.read'].map((operation,i)=>({
    orgId,principalId:randomUUID(),deviceId:randomUUID(),credentialVersion:'1',visibilityVersion:'1',policyVersion:'1',
    active:true,expiresAt:now+360000,canCreateProject:i===0,...(i===1&&{serviceKind:'fixture-intake' as const}),
    teams:i===1?[]:[{id:team,active:true,roles:{[projectId]:i===0?['view','admin','review','prepare']:['view']}}],
    grants:[{id:randomUUID(),revision:'1',projectId,source:'fixture-event',resource:sourceId,purpose:'synthetic-triage',
      destination:'team-board',active:true,upstream:true,expiresAt:now+360000,operation}]}));
  const [admin,bot,reader]=actors;
  const state=fresh(orgId,ledger.epoch(orgId));
  const central=teamFixture({ledger,actors,clock:()=>now,store:{async mutate(_,epoch,write){return write(state)}}});
  const send=(actor:Identity,path:string,input:Data={})=>central.execute(actor,path,{version:2,requestId:randomUUID(),...versions(state,actor),input}) as Promise<Data>;
  await send(admin,'sync/push',{events:[{eventVersion:1,eventId:randomUUID(),projectId,type:'project.registered',
    expectedRevision:'0',sourceTime:new Date(now).toISOString(),payload:{offline:false,shareLabel:'River'}}]});
  const prefix='projects/'+projectId+'/';
  const list=()=>send(reader,prefix+'work/list');
  const {leaseId}=await send(admin,prefix+'intake/enroll',{sourceId,selector,deviceId:bot.deviceId,previousLeaseId:null,expiresAt:now+180000});
  const artifactId=randomUUID();
  const reading={artifactId,releaseArtifactId:artifactId,metric:'duration_ms',value:150,limit:100,observedAt:now};
  const event={sourceId,selector,leaseId,eventId:randomUUID(),sequence:1,reading};
  const deliver=(input:Data)=>send(bot,prefix+'intake/deliver',input);
  assert.equal((await deliver(event)).status,'received');
  assert.equal((await deliver(event)).status,'duplicate');
  await assert.rejects(deliver({...event,reading:{...reading,value:12}}));
  await assert.rejects(send(bot,prefix+'work/list'));
  assert.equal((await list()).intakeBriefs[0].status,'reported_above_limit');
  await deliver({...event,eventId:randomUUID(),sequence:2,reading:{...reading,releaseArtifactId:randomUUID()}});
  assert.ok((await list()).intakeBriefs.some((r:Data)=>r.status==='unrelated_artifact'));
  reader.grants![0].active=false;
  assert.equal(Object.hasOwn(await list(),'intakeBriefs'),false);
  reader.grants![0].active=true;now+=190000;
  await assert.rejects(deliver({...event,eventId:randomUUID(),sequence:3}));
  assert.equal(Object.hasOwn(await list(),'intakeBriefs'),false);
});

test('two independently named sources discover package relationships and lose removed neighbors',async t=>{
  const {call,bind}=await pilot(t);
  const a=await bind('west');
  await call('context.refresh',{...a,revision:'a1',files:[
    {path:'package.json',text:JSON.stringify({name:'@fixture/reader',dependencies:{'@fixture/provider':'1.0.0'}})},
    {path:'index.ts',text:"import {lookup} from '@fixture/provider/lookup';"}]});
  const b=await bind('east');
  const mapped=await call('context.refresh',{...b,revision:'b1',files:[
    {path:'package.json',text:JSON.stringify({name:'@fixture/provider',version:'1.0.0'})}]});
  const page=await call('graph.neighbors',{kind:'service'});
  const nodeId=page.nodes.find((n:Data)=>n.name==='east').id;
  const paths=(await call('impact.preview',{nodeId,direction:'incoming'})).paths;
  assert.ok(paths.some((path:Data)=>path.service.name==='west'&&path.classification==='potential impact'));
  await call('context.remove',{sourceId:b.sourceId,generation:mapped.generation,version:mapped.source.version});
  await assert.rejects(call('graph.detail',{nodeId}));
  assert.ok(!(await call('graph.neighbors',{})).nodes.some((n:Data)=>n.name==='east'));
});

test('an explicit Git source tracks HEAD and reuses unchanged facts across a revision change',async t=>{
  const {call,bind,root,account}=await pilot(t);
  if(!account.capabilities.includes('folder.v1'))return t.skip('Native folder reader unavailable.');
  const source=await bind('Reading','repo');
  mkdirSync(join(root,'.git','refs','heads'),{recursive:true});
  writeFileSync(join(root,'.git','HEAD'),'ref: refs/heads/main\n');
  const branch=join(root,'.git','refs','heads','main');
  writeFileSync(branch,'1'.repeat(40)+'\n');
  writeFileSync(join(root,'main.ts'),'let factor=3');
  const scan=async(s:Data)=>{
    const {previewId,files}=await call('context.scanPreview',s);
    return call('context.scanApply',{previewId,files});
  };
  const initial=await scan(source);
  assert.equal(initial.stats.parsed,1);
  const next={...source,generation:initial.generation,version:initial.source.version};
  assert.equal((await scan(next)).generation,initial.generation);
  writeFileSync(branch,'2'.repeat(40)+'\n');
  const changed=await scan(next);
  assert.notEqual(changed.source.revision,initial.source.revision);
  assert.equal(changed.stats.parsed,0);
  assert.equal(changed.stats.reused,1);
  const service=await bind('Deployment history','service');
  const repositorySourceId=source.sourceId,observedAt=Date.now();
  const remote={repositorySourceId,commit:'2'.repeat(40),ref:'main',observedAt};
  const deployment={repositorySourceId,service:'reader',environment:'east',deploymentId:'r13',artifact:'sha256:'+'a'.repeat(64),commit:'1'.repeat(40),observedAt};
  await call('context.refresh',{...service,revision:'observation-13',remote,deployment});
  const {revisionComparisons}=await call('context.list');
  assert.deepEqual(revisionComparisons.map((r:Data)=>r.status),['matches','different']);
  assert.ok(revisionComparisons.every((r:Data)=>r.verification==='supplied_observation'));
  await assert.rejects(call('context.refresh',{...next,checkout:{commit:'b'.repeat(40)}}));
});

test('archive and explicit deletion also remove derived maps and adaptive history',async t=>{
  const {call,bind,edit,scope}=await pilot(t);
  await bind('Authorized folder');
  await call('goal.open',{...edit,outcome:'Review a bounded change'});
  const project=await call('project.get');
  await call('project.archive',{expectedRevision:project.localRevision,authority:'local'});
  await assert.rejects(call('goal.list',scope));
  const preview=await call('project.deletePreview');
  await call('project.delete',{previewId:preview.previewId,previewDigest:preview.previewDigest});
  assert.equal((await call('research.open',{question:'bounded change'},true)).results.length,0);
});

test('model prioritization sends reviewed labels only, and rejects invented targets or changed settings',async t=>{
  const module=new URL('../ui/workspace/adaptive-priority.js',import.meta.url);
  const {priorityAction}=await import(module.href);
  const previous=Object.getOwnPropertyDescriptor(globalThis,'document');
  Object.defineProperty(globalThis,'document',{configurable:true,value:{hasFocus:()=>true,hidden:false}});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'document',previous);else Reflect.deleteProperty(globalThis,'document')});
  const goal={goalId:randomUUID(),outcome:'Review latency',revision:'2',reviewToken:'pinned',
    nodes:['one','two'].map(label=>({name:'private/folder/'+label,nodeId:'internal-'+label,sourceId:'private-'+label}))};
  const s:Data={goal};
  let revision='1',reply='[1,3]',sent=0,proposals=0;
  const binding={current:()=>true,providerCall:async(op:string,args:Data)=>{
    if(op==='provider-status')return {code:true,codeDestination:'local fixture',revision};
    assert.equal(op,'code');assert.doesNotMatch(JSON.stringify(args),/private|internal|pinned|folder/);sent++;
    return {text:reply};
  }};
  const call=async(op:string,args:Data)=>{
    if(op==='goal.get')return goal;
    assert.equal(op,'goal.preview');proposals++;
    assert.deepEqual(args.proposal,{version:1,sourceIds:['private-two','private-one']});
    return goal;
  };
  const act=(name:string)=>priorityAction(s,'priority-'+name,call,binding);
  await act('review');assert.equal(sent,0);
  await assert.rejects(act('send'));assert.equal(proposals,0);
  reply='[2,1]';revision='2';await assert.rejects(act('send'));assert.equal(sent,1);
  await act('review');await act('send');assert.equal(proposals,0);
  await act('preview');assert.equal(proposals,1);
});

async function candidate(t:TestContext){
  const setup=await pilot(t);
  const {file,call,scope,edit}=setup;
  const name='replica.ts',before='let replicas=1;',after='let replicas=3;';
  const fileId=await file(name,before);
  const {baseDigest}=await call('file.open',{...scope,fileId});
  await call('file.saveDraft',{...edit,fileId,baseDigest,expectedRevision:'0',text:after});
  const repository='mirage/writer',base='main',head='resilience/replicas';
  const d=await call('delivery.prepare',{...edit,repository,base,head,fileIds:[fileId],
    plan:{summary:'Tolerate losing one replica',risks:['More storage'],checks:['quorum']},critique:{findings:[],openQuestions:[]},
    pr:{title:'Increase replicas',body:'Replicate across zones.',rollback:'Restore one replica.'}});
  return {...setup,d,key:{...edit,deliveryId:d.deliveryId,expectedRevision:d.revision},name,before,after,fileId,repository,base,head};
}

test('runner denies dispatch, fences mixed reports and reconciles one reviewed private reversal after restart',async t=>{
  const {call,scope,edit,file,restart,key,before,fileId}=await candidate(t);
  const policy={toolchain:'node',checks:['unit'],withheld:['negative-case'],maxSteps:6,maxSeconds:30,maxOutputBytes:12000};
  const packet=await call('delivery.runnerPacket',{...key,policy});
  assert.equal(packet.executionAllowed,false);
  assert.equal(packet.admission.beforeLaunch,true);
  assert.equal(packet.runtime.coverage['AGENT-1'],'disabled');
  assert.ok(packet.recipe.ceilings.maxMemoryBytes>0);
  const attempt={attemptId:randomUUID(),epoch:1,state:'unknown',requestedAt:Date.now()};
  const {packetDigest}=packet;
  const report={attemptId:attempt.attemptId,epoch:1,packetDigest,receiptId:'obs1',observerId:'inert',observedAt:Date.now(),
    kind:'effectCommitted',resultDigest:digest('fictional result')};
  const reconcile=(observations:Data[])=>call('delivery.runnerReconcile',{...key,policy,packetDigest,attempt,observations});
  assert.equal((await reconcile([])).reportedStatus,'needs_reconciliation');
  const duplicate=await reconcile([report,report]);
  assert.equal(duplicate.reportedStatus,'reported_committed');
  assert.equal(duplicate.retryAllowed,false);
  assert.equal(duplicate.realResolution,'none');
  assert.equal((await reconcile([report,{...report,resultDigest:digest('other'),receiptId:'obs2'}])).reportedStatus,'conflict');
  await assert.rejects(reconcile([{...report,epoch:2}]));
  await assert.rejects(call('delivery.runnerPacket',{...key,policy:{...policy,shell:true}}));
  const other=await file('unsaved.md','a');
  const open=(fileId:string)=>call('file.open',{...scope,fileId});
  await call('file.saveDraft',{...edit,fileId:other,baseDigest:(await open(other)).baseDigest,expectedRevision:'0',text:'b'});
  const preview=await call('delivery.reversalPreview',key);
  await assert.rejects(call('delivery.reversalReview',{...key,previewDigest:digest('unrelated')}));
  const {reviewId}=await call('delivery.reversalReview',{...key,previewDigest:preview.previewDigest});
  const request=randomUUID();
  const reversed=await call('delivery.reversalApply',{...key,reviewId},false,request);
  assert.equal(reversed.status,'reversed');
  await restart();
  assert.equal((await call('request.status',{originalRequestId:request})).status,'committed');
  assert.deepEqual((await call('delivery.reversalStatus',{...scope,deliveryId:key.deliveryId,reviewId})).receipt,reversed.receipt);
  assert.equal((await open(fileId)).text,before);
  assert.equal((await open(other)).text,'b');
});

test('live folder and loose HEAD are bound to reviewed bytes and movement blocks a preview without writes',async t=>{
  const {call,key,fileId,root,enableHead,scope,name,before,account}=await candidate(t);
  if(!account.capabilities.includes('folder.v1'))return t.skip('Needs native descriptor support.');
  const ref=join(root,'.git','refs','heads','main');
  mkdirSync(join(root,'.git','refs','heads'),{recursive:true});
  writeFileSync(join(root,'.git','HEAD'),'ref: refs/heads/main\n');
  writeFileSync(ref,'a'.repeat(40)+'\n');
  writeFileSync(join(root,name),before);
  const {consentId}=await call('folder.prompt',scope);
  const {grantId,rootDirectoryId:directoryId}=await call('folder.grant',{...scope,consentId});
  const selection=async()=>{
    const {entries}=await call('folder.list',{...scope,grantId,directoryId});
    const entryId=entries.find((r:Data)=>r.name===name).entryId;
    const {previewId,version}=await call('folder.preview',{...scope,grantId,entryId});
    return {...key,grantId,files:[{fileId,previewId,version}]};
  };
  const fields=await selection();
  await assert.rejects(call('delivery.checkoutPreview',fields));
  enableHead();
  const preview=await call('delivery.checkoutPreview',fields);
  assert.equal(preview.status,'preview');
  assert.equal(preview.applicationAllowed,false);
  assert.equal(preview.target.observedCommit,'a'.repeat(40));
  const verify=()=>call('delivery.checkoutVerify',{...fields,previewDigest:preview.previewDigest});
  assert.equal((await verify()).status,'basis_rechecked');
  const head=join(root,'.git','HEAD');
  writeFileSync(head,'0'.repeat(40)+'\n');
  await assert.rejects(call('delivery.checkoutPreview',fields));
  await assert.rejects(verify());
  writeFileSync(head,'ref: refs/heads/main\n');
  writeFileSync(ref,'0'.repeat(64)+'\n');
  await assert.rejects(call('delivery.checkoutPreview',fields));
  await assert.rejects(verify());
  writeFileSync(ref,'b'.repeat(40)+'\n');
  await assert.rejects(verify());
  assert.equal(readFileSync(join(root,name),'utf8'),before);
  writeFileSync(join(root,name),'a local edit');
  const dirty=await selection();
  assert.equal((await call('delivery.checkoutPreview',dirty)).status,'blocked');
  await call('folder.revoke',{...scope,grantId});
  await assert.rejects(call('delivery.checkoutPreview',dirty));
  assert.equal(readFileSync(join(root,name),'utf8'),'a local edit');
});

test('controlled review ledger explains a missing response and a conflicting repeat, checks bind to exact branch and attempt',async t=>{
  const {call,file,key,repository,base,head,d}=await candidate(t);
  const target={provider:'mirage',accountId:'qa',repoId:'writer',pullRequestId:'PR-15',repository,base,head,
    baseDigest:d.bundle.baseDigest,headDigest:d.bundle.headDigest,baseCommit:'a'.repeat(40),headCommit:'b'.repeat(40),protectionRevision:'3'};
  const write=(name:string,row:Data,kind='decision')=>file(name+'.json',JSON.stringify({schemaVersion:2,...row}),kind);
  const observedAt=Date.now();
  const branchPolicyFileId=await write('policy',{target,observedAt,requiredChecks:['quorum']});
  const job={jobId:'quorum-1',name:'quorum',attempt:1};
  const pipeline={target,complete:true,observedAt,inventory:[job],attempts:[{...job,runId:'run-1',result:'passed',receipt:'passed-1',headCommit:target.headCommit,observedAt}]};
  const pipelineFileId=await write('checks',pipeline,'ci');
  const check=(extra:Data={})=>call('delivery.correlate',{...key,branchPolicyFileId,pipelineFileId,...extra});
  const {ci,forge}=await check();
  assert.equal(ci.status,'reported_pass');
  const undated=await write('undated-policy',{target,requiredChecks:['quorum']});
  assert.equal((await check({branchPolicyFileId:undated})).ci.status,'incomplete');
  const hour=3600_000;
  const expired=await write('aged-check',{...pipeline,observedAt:observedAt-20*hour,
    attempts:[{...pipeline.attempts[0],observedAt:observedAt-25*hour}]},'ci');
  const stale=(await check({pipelineFileId:expired})).ci;
  assert.equal(stale.status,'incomplete');
  assert.equal(stale.checks[0].status,'stale');
  const invalid=await write('null-head',{...pipeline,target:{...target,headCommit:'0'.repeat(64)}},'ci');
  await assert.rejects(check({pipelineFileId:invalid}));
  assert.equal(forge.status,'needs_reconciliation');
  assert.equal(forge.submissionAllowed,false);
  const record={receiptId:'effect1',pullRequestId:target.pullRequestId,responseDigest:digest('one'),observedAt};
  const ledger={...forge.intent,source:'independent_ledger',complete:true,observedAt,receipts:[record,record]};
  const forgeLedgerFileId=await write('ledger',ledger);
  assert.equal((await check({forgeLedgerFileId})).forge.status,'reported_once');
  const forgeFileId=await write('conflict',{...ledger,source:'provider',receipts:[{...record,receiptId:'effect2'}]});
  assert.equal((await check({forgeLedgerFileId,forgeFileId})).forge.status,'conflict');
  const moved=await write('moved',{...pipeline,target:{...target,baseCommit:'c'.repeat(40)}},'ci');
  assert.equal((await check({pipelineFileId:moved})).ci.status,'mismatch');
  const missing=await write('missing',{...pipeline,inventory:[job,{...job,attempt:2}]},'ci');
  assert.notEqual((await check({pipelineFileId:missing})).ci.status,'reported_pass');
});

test('real disposable Git index and loose objects verify only selected paths, including staged bytes and file mode',async t=>{
  const {root,dir,enableHead,name,before,call,scope,key,fileId,account}=await candidate(t);
  if(!account.capabilities.includes('folder.v1'))return t.skip('Needs native descriptor support.');
  const env={PATH:process.env.PATH,HOME:dir,LANG:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',
    GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'writer@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'writer@example.invalid'};
  const git=(...args:string[])=>execFileSync('git',['-c','core.hooksPath=/dev/null',...args],{env,cwd:root,timeout:8000,stdio:'pipe'});
  git('init','-q','--initial-branch=main','--object-format=sha1');
  const path=join(root,name),unrelated=join(root,'note.md');
  writeFileSync(path,before);writeFileSync(unrelated,'saved');
  git('add','--',name,'note.md');git('commit','-qm','Initial fixture');
  writeFileSync(unrelated,'unrelated local change');
  enableHead();
  const {consentId}=await call('folder.prompt',scope);
  const {grantId,rootDirectoryId:directoryId}=await call('folder.grant',{...scope,consentId});
  const current=async()=>{
    const {entries}=await call('folder.list',{...scope,grantId,directoryId});
    const entryId=entries.find((r:Data)=>r.name===name).entryId;
    const {version,previewId}=await call('folder.preview',{...scope,grantId,entryId});
    const input={...key,grantId,files:[{fileId,version,previewId}]};
    const report=await call('delivery.checkoutPreview',input);
    assert.equal(report.applicationAllowed,false);
    return {report,verify:()=>call('delivery.checkoutVerify',{...input,previewDigest:report.previewDigest})};
  };
  const clean=await current();
  assert.equal(clean.report.cleanliness.status,'verified_clean',clean.report.cleanliness.reason);
  assert.equal((await clean.verify()).status,'basis_rechecked');
  git('add','--','note.md');
  await assert.rejects(clean.verify());
  chmodSync(path,0o755);
  assert.equal((await current()).report.cleanliness.status,'dirty');
  chmodSync(path,0o644);
  writeFileSync(path,'let replicas=7;');
  assert.equal((await current()).report.cleanliness.status,'dirty');
  git('add','--',name);writeFileSync(path,before);
  const staged=await current();
  assert.equal(staged.report.cleanliness.status,'dirty');
  assert.equal(staged.report.status,'blocked');
  git('add','--',name);git('update-index','--index-version=4');
  assert.equal((await current()).report.cleanliness.status,'unknown');
  assert.equal(readFileSync(path,'utf8'),before);
  assert.equal(readFileSync(unrelated,'utf8'),'unrelated local change');
});

test('central investigation takes over an expired claim, ignores a late result and withholds revoked evidence',{timeout:6500},async t=>{
  const ledger=new FixtureLedger(':memory:');
  t.after(()=>ledger.close());
  let now=Date.now();
  const orgId=randomUUID(),projectId=randomUUID(),sourceId=randomUUID(),selector=randomUUID(),team=randomUUID();
  const actors:Identity[]=['subscription.enroll','event.deliver','brief.read','investigation.read'].map((operation,i)=>({
    orgId,principalId:randomUUID(),deviceId:randomUUID(),credentialVersion:'1',visibilityVersion:'1',policyVersion:'1',
    active:true,expiresAt:now+360000,canCreateProject:i===0,...(i%2&&{serviceKind:'fixture-intake' as const}),
    teams:i%2?[]:[{id:team,active:true,roles:{[projectId]:i===0?['view','admin','review','prepare']:['view']}}],
    grants:[{id:randomUUID(),revision:'1',projectId,source:'fixture-event',resource:sourceId,purpose:'synthetic-triage',
      destination:'team-board',active:true,upstream:true,expiresAt:now+360000,operation}]}));
  const [admin,bot,reader,investigator]=actors;
  let state=fresh(orgId,ledger.epoch(orgId));
  const store:Store={async mutate(_,epoch,write){return write(state)},async mutateTimed(_,epoch,write){return write(state,now)}};
  const samples=[1,2,3].map(i=>{
    const artifactId=randomUUID();
    return {orgId,projectId,sourceId,eventId:randomUUID(),evidenceRevision:'1',
      release:{id:randomUUID(),artifactId,observedAt:now},
      metric:{id:randomUUID(),artifactId,observedAt:now,kind:i===1?'duration_ms':'queue_depth',value:i*50,limit:60}};
  });
  const config={store,ledger,actors,clock:()=>now,investigationEvidence:new InvestigationFixture(samples)};
  let delayed=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const primary=teamFixture({...config,afterInvestigationRead:async()=>{delayed.resolve();await release.promise}});
  const replica=teamFixture(config);
  t.after(async()=>{release.resolve();await Promise.all([primary.closeInvestigations(),replica.closeInvestigations()])});
  const send=(actor:Identity,path:string,input:Data={})=>primary.execute(actor,path,{version:2,requestId:randomUUID(),...versions(state,actor),input}) as Promise<Data>;
  await send(admin,'sync/push',{events:[{eventVersion:1,eventId:randomUUID(),projectId,type:'project.registered',
    expectedRevision:'0',sourceTime:new Date(now).toISOString(),payload:{offline:false,shareLabel:'River'}}]});
  const prefix='projects/'+projectId+'/';
  const list=()=>send(reader,prefix+'work/list');
  const enroll=(id:string)=>send(admin,prefix+'intake/enroll',{sourceId,selector,deviceId:bot.deviceId,
    investigatorDeviceId:id,previousLeaseId:null,expiresAt:now+180000});
  await assert.rejects(enroll(bot.deviceId));
  const {leaseId}=await enroll(investigator.deviceId);
  const emit=(n:number,extra:Data={})=>send(bot,prefix+'intake/deliver',{sourceId,selector,leaseId,
    eventId:samples[n].eventId,sequence:n+1,evidenceRevision:'1',...extra});
  await assert.rejects(emit(0,{reading:{value:2}}));
  assert.equal((await emit(0)).investigation,'queued');
  await delayed.promise;
  assert.equal((await emit(0)).status,'duplicate');
  await assert.rejects(emit(0,{evidenceRevision:'2'}));
  assert.equal(await replica.investigate!(orgId),'idle');
  assert.equal((await list()).intakeInvestigations[0].status,'running');
  state=JSON.parse(JSON.stringify(state));
  now+=16000;
  assert.equal(await replica.investigate!(orgId),'complete');
  const result=(await list()).intakeBriefs[0];
  assert.deepEqual(result.citations.map((c:Data)=>c.id),[samples[0].release.id,samples[0].metric.id]);
  assert.equal(result.status,'reported_within_limit');
  release.resolve();
  await new Promise(r=>setImmediate(r));
  assert.deepEqual((await list()).intakeBriefs,[result]);
  assert.equal(state.boards![projectId].intake!.events[0].investigation?.attempts,2);
  delayed=Promise.withResolvers<void>();release=Promise.withResolvers<void>();
  await emit(1);
  await delayed.promise;
  await primary.closeInvestigations();
  now+=16000;
  assert.equal(await replica.investigate!(orgId),'complete');
  assert.equal((await list()).intakeBriefs[0].status,'reported_above_limit');
  assert.equal((await list()).intakeBriefs.length,2);
  await emit(2);
  const gated=teamFixture({...config,afterInvestigationRead:async()=>{investigator.grants![0].active=false}});
  try{assert.equal(await gated.investigate!(orgId),'stale')}finally{await gated.closeInvestigations()}
  assert.equal(Object.hasOwn(await list(),'intakeBriefs'),false);
  assert.ok(state.boards![projectId].intake!.events.every(e=>!e.reading&&!e.investigation?.citations));
});

test('incremental map matches cold parse after deletion, rename and parser-role change. Expiry hides citations and cancels cursors',async t=>{
  const warm=await pilot(t),cold=await pilot(t);
  const files=[
    {path:'main.ts',text:'const count = 7;\rconst depot = "Rice silo";'},
    {path:'other.json',text:'{"name":"@rig/farm","version":"1.2.3"}'},
    {path:'remove.ts',text:'import {gone} from "./obsolete";'}
  ];
  const first=await warm.call('context.refresh',{...await warm.bind('Grain'),revision:'1',files});
  const entities=['primary','elevator','store'].map(key=>({key,name:key,kind:'service',path:'main.ts',line:2}));
  const relations=entities.slice(1).map(row=>({from:'primary',to:row.key,kind:'calls',path:'main.ts',line:2,certainty:'observed'}));
  const params={revision:'2',files:[files[0],{...files[1],path:'package.json'},
    {path:'fresh.ts',text:'import {item} from "./main";'}],entities,relations};
  const updated=await warm.call('context.refresh',{sourceId:first.source.id,version:first.source.version,generation:first.generation,...params});
  assert.ok(updated.stats.reused>=1);
  await cold.call('context.refresh',{...await cold.bind('Grain'),...params});
  assert.deepEqual(warm.facts(),cold.facts());
  const expiresAt=Date.now()+20000;
  const renewed=await warm.call('context.refresh',{generation:updated.generation,sourceId:updated.source.id,
    version:updated.source.version,revision:'2',expiresAt});
  assert.ok(renewed.generation>updated.generation);
  assert.equal(renewed.stats.parsed,0);
  const row=(await warm.call('graph.neighbors',{kind:'service'})).nodes.find((n:Data)=>n.name==='primary');
  const nodeId=row.id;
  const detail=()=>warm.call('graph.detail',{nodeId});
  assert.match(JSON.stringify((await detail()).evidence),/Rice silo/);
  const input={nodeId,limit:1,direction:'outgoing'};
  const {cursor}=await warm.call('impact.preview',input);
  assert.ok(cursor);
  const clock=t.mock.method(Date,'now',()=>expiresAt+1);
  try{
    await assert.rejects(warm.call('impact.preview',{...input,cursor}));
    const after=await detail();
    assert.ok(after.evidence.every((e:Data)=>e.freshness==='stale'&&!e.excerpt&&!e.note));
    assert.doesNotMatch(JSON.stringify(after),/Rice silo/);
  }finally{clock.mock.restore()}
  const reference={kind:'link',name:'Integration spec',reference:'https://docs.example.invalid/grain'};
  await assert.rejects(warm.call('context.preview',{...reference,reference:'https://reader:secret@docs.example.invalid/'}));
  const {previewId}=await warm.call('context.preview',reference);
  const attached=await warm.call('context.apply',{previewId});
  assert.equal(attached.source.mode,'reference');
});

test('research keeps incident identity and environment across follow-ups, and cites only a safe supporting span',async()=>{
  const {researchPassage,researchSubject}=await import('../src/research.ts');
  const initial=researchSubject('INC-4 latency in production at 10:41 UTC');
  const next=researchSubject('What about p95?',initial.words,initial.anchors);
  const lookup=new Set(next.lookup);
  const find=(body:string)=>researchPassage('note',body,lookup,next.anchors);
  const text='INC-4 production at 10:41 UTC p95 latency 95 ms';
  assert.ok(find(text));
  assert.equal(find(text.replace('INC-4','INC-42')),undefined);
  assert.equal(find(text.replace('production','staging')),undefined);
  assert.equal(find(text.replace('41','42')),undefined);
  assert.equal(find('password:\n'+text),undefined);
  assert.ok(find('other detail '.repeat(44)+text)?.excerpt.includes('INC-4'));
  const switched=researchSubject('What about INC-42?',next.words,next.anchors);
  assert.deepEqual(switched.anchors.map(a=>a.text),['inc-42']);
});
