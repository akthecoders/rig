// A disposable project in the real local Rig daemon. No outside service, checkout,
// credential or provider. Only the fixed, reviewed fixture cases below can run.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {studioAdaptive} from '../src/studio-adaptive.ts';

const fixture=new URL('../fixtures/todo/',import.meta.url);
const read=name=>readFileSync(new URL(name,fixture),'utf8');
const before=[read('cases/baseline-list.js'),read('cases/baseline-summary.js')];
const first=[read('cases/candidate-list.js'),read('summary.js')];
const fixed=[read('list.js'),read('summary.js')];
// Compare only to a reviewed expression, without evaluating the proposal.
// Equivalent rewrites outside this deliberately small grammar need human review.
function matchesFilter(text,reference){
  const parts=value=>value.replace(/[ \t\r\n]/g,'').replace(/;$/,'');
  const normal=parts(reference),candidate=parts(text);
  const start=normal.indexOf('item=>')+6,end=normal.lastIndexOf(')');
  const prefix=normal.slice(0,start),suffix=normal.slice(end);
  if(!candidate.startsWith(prefix)||!candidate.endsWith(suffix))return false;
  const operator=normal.includes('||')?'||':'&&';
  const filters=line=>line.slice(start,-suffix.length).split(operator).sort().join(operator);
  return filters(normal)===filters(candidate);
}
const home=mkdtempSync(join(realpathSync(tmpdir()),'rig-todo-'));
const env={HOME:home,HARNESS_HOME:join(home,'rig'),TMPDIR:home,LANG:'C',npm_config_offline:'true',
  PATH:dirname(process.execPath)+':'+process.env.PATH};
let launcher,closed,browser,projectId,contextId,origin,key;

let onboardingFixture;
async function launch(pairing){
  launcher=spawn('./install',['--local','--no-voice','--no-open',...(pairing?[pairing.profileId?'--connections-stdin':'--gateway-stdin']:[])],{
    cwd:new URL('../',import.meta.url),env,stdio:[pairing?'pipe':'ignore','pipe','pipe'],timeout:90000});
  if(pairing){launcher.stdin.on('error',()=>{});launcher.stdin.end(JSON.stringify(pairing))}
  closed=once(launcher,'exit');
  launcher.stderr.resume();
  await new Promise((resolve,reject)=>{
    let buffer='';
    launcher.stdout.on('data',chunk=>{
      buffer+=chunk;
      const m=/^(http:\/\/127\.0\.0\.1:\d+)\/#key=([a-f0-9]{64})$/m.exec(buffer);
      if(m){origin=m[1];key=m[2];resolve();}
    });
    closed.then(()=>reject(Error('Local Rig launcher exited before startup.')),reject);
  });
}
async function call(op,data={},signal=AbortSignal.timeout(10000)){
  const response=await fetch(origin+'/api/workspace',{method:'POST',redirect:'error',signal,
    headers:{origin,'x-rig-session':key,'content-type':'application/json'},
    body:JSON.stringify({op,input:{...data,contextId},projectId})});
  const result=await response.json();
  if(!response.ok)throw Error(op+' ('+response.status+') '+(result.error?.message??result.error??result.message));
  return result;
}
async function assignment(){
  ({contextId}=await call('project.list'));
  ({id:projectId}=await call('project.add',{name:'Daylist'}));
  assert.ok(projectId);
  const event={id:'todo-17',type:'task.assigned',reference:'TODO-17',title:'Clear completed tasks safely',inputs:[
    {kind:'ticket',text:'# Clear completed\n## Acceptance criteria\n- Clearing must affect only the selected list.\n- Pinned tasks must survive clearing.\n- The counter must match the number of tasks removed.'},
    {kind:'contract',text:'Each task belongs to one list. A task can be pinned independently of completion. Clearing must preserve all other lists.'}
  ]};
  await call('trigger.import',{event});
  const {workItemId,taskId}=(await call('inbox.list')).items.find(row=>row.reference===event.reference);
  const {incoming,taskRevision}=await call('work.get',{workItemId,taskId});
  const scope={workItemId,taskId,sessionId:incoming.sessionId};
  const goal=await call('goal.get',{...scope,goalId:incoming.requirementGoalId});
  assert.equal(goal.criteria.length,3);
  assert.ok(goal.brief.fileId);
  const {previewId,previewDigest}=await call('goal.report',{...scope,goalId:goal.goalId,expectedRevision:goal.revision,format:'design'});
  const doc=await call('document.create',{...scope,expectedRevision:'0',previewId,previewDigest});
  assert.ok(doc.documentId);
  const fileIds=[];
  for(const [i,name] of ['list.js','summary.js'].entries()){
    fileIds.push((await call('file.import',{...scope,name,kind:'source',text:before[i]})).fileId);
  }
  console.log('Daylist · TODO-17 received, three requirements and a private design document saved.');
  return {scope,documentId:doc.documentId,edit:{...scope,expectedTaskRevision:String(taskRevision)},requirementFileId:goal.brief.fileId,fileIds};
}

async function studioReview({scope,edit,fileIds,requirementFileId}){
  let sends=0;
  const provider=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const {model,messages}=JSON.parse(Buffer.concat(chunks).toString());
    assert.equal(model,'writer');
    assert.match(JSON.stringify(messages),/Pinned tasks must survive/);
    sends++;
    const content=JSON.stringify({edits:first.map((text,i)=>({slot:i+1,text}))});
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  try{
    const route={kind:'compatible',model:'writer',url:'http://127.0.0.1:'+provider.address().port+'/v1'};
    await localCodeRoute(route);
    const studio=studioAdaptive((op,input)=>call(op,{...scope,...input}),()=>projectId,()=>true,()=>{},
      async()=>edit.expectedTaskRevision,async action=>{
        assert.equal(action,'status');
        return settingsApi('provider-status');
      });
    const command=arg=>studio.command('/delivery',arg);
    await command('change-open '+JSON.stringify({fileIds,requirementFileId}));
    await command('change-model');
    studio.cancelModel();
    await assert.rejects(command('change-send confirm'),/Review the request/);
    await command('change-model');
    await localCodeRoute({...route,model:'other'});
    await assert.rejects(command('change-send confirm'),/destination changed/);
    assert.equal(sends,0);
    await localCodeRoute(route);
    await command('change-model');
    await command('change-send confirm');
    await assert.rejects(command('change-send confirm'),/Review the request/);
    assert.equal(sends,1);
    studio.reset(true);
    console.log('Studio · Cancelled, changed and reused consents rejected. One reviewed fixture request reached preview.');
  }finally{provider.closeAllConnections();provider.close()}
}

async function review({scope,edit,fileIds,requirementFileId}){
  const input={...edit,fileIds,requirementFileId};
  const {basis,modelRequest,files}=await call('delivery.changeOpen',input);
  assert.deepEqual(files.map(f=>f.text),before);
  assert.deepEqual(JSON.parse(modelRequest.context).targets.map(t=>t.text),before);
  assert.equal(modelRequest.format,'coordinated-v1');
  assert.ok(matchesFilter(fixed[0],fixed[0])&&matchesFilter(fixed[1],fixed[1]));
  assert.ok(!matchesFilter(fixed[0].replace('item.pinned','!item.pinned'),fixed[0]));
  for(const text of [before.join(''),before[0].repeat(4)]){
    const combined=JSON.stringify({edits:[{slot:1,text},{slot:2,text:before.join('')}]});
    await assert.rejects(call('delivery.changePreview',{...input,basis,proposal:combined}),/delivery.changePreview/);
  }
  const invalid=fileIds.map((fileId,i)=>({fileId,text:i===0?'const broken = ;':first[i]}));
  const invalidReview=await call('delivery.changePreview',{...input,basis,edits:invalid});
  assert.ok(invalidReview.files[0].checks.syntaxError&&!invalidReview.files[0].checks.executed);
  await assert.rejects(call('delivery.changeSave',{...input,basis,edits:invalid,previewDigest:invalidReview.previewDigest}),/delivery.changeSave/);
  for(const id of fileIds)assert.ok(!modelRequest.context.includes(id));
  // Script the provider's wire format. No inference or network model is used.
  const proposal=JSON.stringify({edits:[{slot:2,text:first[1]},{slot:1,text:first[0]}]});
  const preview=await call('delivery.changePreview',{...input,basis,proposal});
  const edits=preview.files.map(({fileId,text})=>({fileId,text}));
  assert.deepEqual(edits,fileIds.map((fileId,i)=>({fileId,text:first[i]})));
  const save={...input,basis,edits,previewDigest:preview.previewDigest};
  await assert.rejects(call('delivery.changePreview',{...input,basis,proposal:proposal.replace('"slot":2','"slot":1')}),/delivery.changePreview/);
  await assert.rejects(call('delivery.changeSave',{...save,edits:[edits[0],{...edits[1],text:before[1]}]}),/delivery.changeSave/);
  for(const fileId of fileIds)assert.equal((await call('file.open',{...scope,fileId})).draftRevision,'0');
  const saved=await call('delivery.changeSave',save);
  assert.deepEqual(saved.files.map(f=>f.fileId),fileIds);
  await assert.rejects(call('delivery.changeSave',save),/delivery.changeSave/);
  console.log('Rig · Repeated slot, changed review and stale replay rejected. Two private drafts saved together.');
  const proposalRecord=await call('delivery.prepare',{...edit,repository:'fictional/daylist',base:'main',head:'todo-17',fileIds,
    plan:{summary:'Scope clearing and the count to one list.',risks:['Losing completed tasks'],checks:['Compare selected and other lists']},
    critique:{findings:[],openQuestions:['Do we keep pinned tasks?']},
    pr:{title:'Clear completed tasks in the selected list',body:'Keep tasks on other lists.',rollback:'Restore the previous handlers.'}});
  return {...edit,deliveryId:proposalRecord.deliveryId,expectedRevision:proposalRecord.revision,
    policy:{toolchain:'node',checks:['unit'],withheld:['negative-case'],maxSteps:3,maxSeconds:60,maxOutputBytes:65536},evidenceFileIds:[]};
}

async function checkBundle(scope,fileIds,deliveryId,expected){
  const {bundle}=await call('delivery.get',{...scope,deliveryId});
  assert.equal(bundle.files.length,fileIds.length);
  for(const [i,id] of fileIds.entries()){
    const row=bundle.files.find(f=>f.fileId===id);
    assert.equal(row.before,before[i]);
    assert.equal(row.after,expected[i]);
  }
}
function runCase(revision,independent,expectedFailures){
  const file=independent?'cases/independent.mjs':'cases/visible.mjs';
  const checkDigest=createHash('sha256').update(read(file)).update(read('cases/select.mjs')).digest('hex');
  const run=spawnSync(process.execPath,['--test','--test-reporter=tap',fileURLToPath(new URL(file,fixture))],{
    cwd:home,encoding:'utf8',timeout:12000,maxBuffer:65536,
    env:{HOME:home,TMPDIR:home,LANG:'C',PATH:dirname(process.execPath),TODO_CASE:revision}});
  assert.ifError(run.error);
  assert.equal(run.status,expectedFailures?1:0);
  return {raw:run.stdout,checkDigest};
}
const producerReports=new WeakMap();
async function record(target,fileId,revision,stage,expectedFailures){
  const independent=['withheld','retest'].includes(stage);
  const {raw,checkDigest}=runCase(revision,independent,expectedFailures);
  const selection={stage,checkDigest,checkId:independent?'negative-case':'unit',observedAt:Date.now(),
    receiptId:revision+'-'+stage,observer:independent?'fixture-independent':'fixture-visible'};
  if(stage==='withheld'&&expectedFailures)selection.diagnostic={fileId,line:2,message:'Pinned tasks must remain after clearing.'};
  const input={...target,selection,raw};
  // Build the producer's summary independently of Rig's imports, assessment
  // or private receipt hashes, using only this fixture's expected TAP run.
  const producer=producerReports.get(target);
  const total=independent?2:3;
  if(producer){
    const {packet,reports}=producer;
    const {deliveryId,revision:requestRevision,manifestDigest,bundleDigest}=packet;
    const item=packet.checks.find(r=>r.stage===stage&&r.checkId===selection.checkId);
    reports.push({schemaVersion:1,kind:'delivery-checks',deliveryId,revision:requestRevision,stage,
      observer:selection.observer,manifestDigest,bundleDigest,contentDigest:item.contentDigest,checks:[{
        checkId:selection.checkId,checkDigest,receiptId:selection.receiptId,observedAt:selection.observedAt,
        outcome:expectedFailures?'failed':'passed',
        testReport:{format:'node-tap',total,passed:total-expectedFailures,failed:expectedFailures,skipped:0}}]});
  }
  if(stage==='baseline'){
    await assert.rejects(call('delivery.tapPreview',{...input,raw:raw.split('# duration_ms')[0]}),/delivery.tapPreview/);
  }
  const preview=await call('delivery.tapPreview',input);
  assert.deepEqual(preview.summary,{total,passed:total-expectedFailures,failed:expectedFailures,skipped:0,outcome:expectedFailures?'failed':'passed'});
  const request={...input,previewDigest:preview.previewDigest};
  if(stage==='baseline')await assert.rejects(call('delivery.tapSave',{...request,selection:{...selection,observer:'changed'}}),/delivery.tapSave/);
  const saved=await call('delivery.tapSave',request);
  const {workItemId,taskId,sessionId}=target;
  const receipt=await call('file.open',{workItemId,taskId,sessionId,fileId:saved.fileId});
  assert.deepEqual(JSON.parse(receipt.text),preview.report);
  assert.doesNotMatch(receipt.text,/TAP version|Subtest|\.mjs|stack:|file:\/\//);
  target.evidenceFileIds.push(saved.fileId);
  console.log('Node · '+revision+' / '+stage+' · '+preview.summary.passed+'/'+total+' passed, '+expectedFailures+' failed.');
}

// Checkpoint the same inert attempt before the independent fixture runs.
// Only local check receipts are supplied to Rig. No worker is activated.
async function beginRehearsal(target){
  const {previousDeliveryId,...input}=target;
  const packet=await call('delivery.runnerPacket',input);
  assert.equal(packet.executionAllowed,false);
  assert.equal(packet.previousDeliveryId,previousDeliveryId);
  assert.equal(packet.withinBudget,true);
  const {packetDigest,producerPacket}=packet;
  assert.equal(producerPacket.schemaVersion,2);
  const reports=[];
  producerReports.set(target,{packet:producerPacket,reports});
  const attempt={attemptId:randomUUID(),epoch:1,state:'unknown',requestedAt:Date.now()};
  const request={...input,packetDigest,attempt,observations:[]};
  const missing=await call('delivery.runnerReconcile',request);
  assert.equal(missing.next.action,'reconcile_attempt');
  const saved=await call('delivery.runnerSave',{...request,checkpointDigest:missing.checkpointDigest});
  const {policy,...base}=input;
  return async(expected)=>{
    const resume={...base,checkpointFileId:saved.fileId};
    const waiting=await call('delivery.runnerReconcile',resume);
    assert.equal(waiting.retryAllowed,false);
    assert.equal(waiting.resultStatus,'unreported');
    const completedAt=Date.now();
    const generated=spawnSync('./rig',['producer-result'],{cwd:new URL('../',import.meta.url),
      input:JSON.stringify({schemaVersion:2,producerPacket,attempt,completedAt,reports:reports.toReversed()}),
      env:{HOME:home,LANG:'C',TMPDIR:home,PATH:env.PATH},encoding:'utf8',timeout:8000});
    assert.ifError(generated.error);
    if(expected==='collect_reports'){
      assert.equal(generated.status,1);
      assert.equal(generated.stdout,'');
      assert.equal(waiting.expectedResultDigest,undefined);
      return;
    }
    assert.equal(generated.status,0,generated.stderr);
    const independent=JSON.parse(generated.stdout);
    assert.equal(independent.packetDigest,packetDigest);
    assert.equal(independent.attemptId,attempt.attemptId);
    assert.match(independent.resultDigest,/^[a-f0-9]{64}$/);
    assert.equal(independent.resultDigest,waiting.expectedResultDigest);
    const observation={attemptId:attempt.attemptId,epoch:1,packetDigest,receiptId:'observed-1',observerId:'fixture',
      observedAt:completedAt,kind:'effectCommitted',resultDigest:independent.resultDigest};
    const compare=row=>call('delivery.runnerReconcile',{...resume,observations:[row]});
    assert.equal((await compare({...observation,resultDigest:'b'.repeat(64)})).resultStatus,'mismatch');
    const matched=await compare(observation);
    assert.equal(matched.resultStatus,'matched');
    assert.equal(matched.next.action,expected,JSON.stringify(matched.gaps));
    assert.equal(matched.executionAllowed,false);
    console.log('Rig · Recovered supplied attempt · '+matched.next.action+' · no worker.');
    return matched.next;
  };
}

// Pass one intact producer response between the installed CLI, web client
// and Studio. Only the reviewed Daylist fixtures above run outside Rig.
async function handoffExercise(){
  const {scope,edit,fileIds}=await assignment();
  for(const [i,fileId] of fileIds.entries()){
    const {baseDigest}=await call('file.open',{...scope,fileId});
    await call('file.saveDraft',{...edit,fileId,baseDigest,expectedRevision:'0',text:first[i]});
  }
  const proposal=await call('delivery.prepare',{...edit,repository:'fictional/daylist',base:'main',head:'feature/clear',fileIds,
    plan:{summary:'Keep other lists',risks:[],checks:['Visible and independent']},critique:{findings:[],openQuestions:[]},
    pr:{title:'Clear completed tasks',body:'Compare the selected list.',rollback:'Restore the previous handlers.'}});
  const request={...edit,deliveryId:proposal.deliveryId,expectedRevision:proposal.revision,
    policy:{toolchain:'node',checks:['unit'],withheld:['negative-case'],maxSteps:6,maxSeconds:60,maxOutputBytes:65536},evidenceFileIds:[]};
  const {producerPacket,packetDigest}=await call('delivery.runnerPacket',request);
  const reports=[],attempt={attemptId:randomUUID(),epoch:1,requestedAt:Date.now(),state:'unknown'};
  producerReports.set(request,{packet:producerPacket,reports});
  await record(request,fileIds[0],'baseline','baseline',2);
  await record(request,fileIds[0],'candidate','candidate',0);
  await record(request,fileIds[0],'candidate','withheld',2);
  const input={...request,attempt,packetDigest,observations:[]};
  const comparison=await call('delivery.runnerReconcile',input);
  const waiting=await call('delivery.runnerSave',{...input,checkpointDigest:comparison.checkpointDigest});
  const completedAt=Date.now(),receipt={observerId:'outside',receiptId:'daylist-observation'};
  const {requestedAt}=attempt;
  const runtime={version:1,runId:randomUUID(),requestedAt,startedAt:requestedAt};
  const final={...runtime,stopReason:'completed',stoppedAt:completedAt,cleanedAt:completedAt,
    usage:{steps:3,peakMemoryBytes:1024,peakProcesses:2,outputBytes:30}};
  const metric=(id,data,a=attempt)=>({kind:'runtime',packetDigest,attemptId:a.attemptId,epoch:a.epoch,receiptId:id,
    observerId:'instrument',observedAt:completedAt,runtime:data});
  const otherAttempt={...attempt,attemptId:randomUUID()};
  const otherRun={...runtime,runId:randomUUID()};
  const other={...input,attempt:otherAttempt,evidenceFileIds:[],observations:[metric('side',otherRun,otherAttempt)]};
  const side=await call('delivery.runnerReconcile',other);
  await call('delivery.runnerSave',{...other,checkpointDigest:side.checkpointDigest});
  const supplement=rows=>({checkpointFileId:waiting.fileId,observations:rows});
  const trials=[
    [supplement([metric('begin',runtime)]),'runtime_blocked','cleanup unconfirmed'],
    [supplement([metric('stop',{...final,cancelRequestedAt:requestedAt})]),'runtime_blocked','cancellation unconfirmed'],
    [supplement([metric('less',{...final,usage:{...final.usage,steps:1}})]),'conflict','reported steps below completed checks'],
    [supplement([metric('restart',otherRun)]),'conflict','runtime reused'],
    [supplement([metric('begin',runtime),metric('end',final)]),'pending','reported']
  ];
  const bundle={schemaVersion:2,producerPacket,attempt,reports,completedAt,receipt};
  function fromProducer(payload){
    const child=spawnSync(fileURLToPath(new URL('../rig',import.meta.url)),['producer-result','--handoff'],{
      input:JSON.stringify(payload),encoding:'utf8',env,cwd:home,timeout:8000});
    assert.ifError(child.error);
    return child;
  }
  const incomplete=fromProducer({...bundle,reports:reports.slice(1)});
  assert.equal(incomplete.status,1);
  assert.equal(incomplete.stdout,'');
  const generated=fromProducer(bundle);
  assert.equal(generated.status,0,generated.stderr);
  const response=generated.stdout.trim();
  assert.doesNotMatch(response,/fixture-independent|daylist\/|\.js|TAP|checks|diagnostic/);
  const {page,errors}=await openBrowser();
  await page.goto(origin+'/#key='+key);
  await page.locator('[data-act=workspace]').first().waitFor();
  await page.goto(origin+'/#workspace/'+[projectId,scope.workItemId,scope.taskId,scope.sessionId].join('/')+'?tab=plan');
  await page.locator('[data-act=adaptive-delivery]').first().click();
  const act=name=>page.locator('[data-ad-action="'+name+'"]').first().click();
  await act('delivery-open');
  await act('prep-mode');
  await page.locator('[data-ad-action=prep-runner-pick][data-id="'+waiting.fileId+'"]').first().click();
  const form=page.locator('[data-ad-form=prep-runner-reconcile]');
  const paste=form.locator('[name=handoff]'),save=page.locator('[data-ad-action=prep-runner-save]');
  const compare=async text=>{
    await paste.fill(text);
    const result=page.waitForResponse(r=>r.url()===origin+'/api/workspace'&&r.request().postDataJSON()?.op==='delivery.runnerReconcile');
    await form.locator('[type=submit]').click();
    return result;
  };
  const supplied=form.locator('[name=observations]');
  for(const [trial,status,reason] of trials){
    await supplied.fill(JSON.stringify(trial));
    const reply=await compare('');
    assert.ok(reply.ok(),'The supplied runtime record should reconcile.');
    const result=await reply.json();
    assert.equal(result.executionAllowed,false);
    assert.equal(result.retryAllowed,false);
    assert.deepEqual(result.effects,[]);
    if(status==='pending')assert.equal(result.runtimeEvidence.status,'reported');
    else assert.equal(result.resultStatus,status);
    const card=page.locator('[data-runner-result]');
    await card.waitFor();
    assert.ok((await card.innerText()).toLowerCase().includes(reason),'Missing runtime guidance for '+reason);
    assert.equal(await card.locator('[data-ad-action=delivery-runner-assess]').count(),0);
    if(status==='conflict'){
      assert.equal(await save.count(),0);
      assert.equal(await card.locator('[data-ad-action=prep-runner-conflict]').count(),1);
    }
  }
  await supplied.fill(JSON.stringify({checkpointFileId:waiting.fileId}));
  assert.ok(!(await compare(response.replace('{','{"epoch":1,'))).ok());
  assert.equal(await save.count(),0);
  const reviewed=await compare(response);
  assert.ok(reviewed.ok());
  const verified=await reviewed.json();
  assert.equal(verified.resultStatus,'matched');
  assert.equal(verified.next.action,'review_repair');
  assert.equal(verified.executionAllowed,false);
  await save.waitFor();
  await paste.fill(response+' ');
  assert.equal(await save.count(),0);
  await compare(response);
  let acknowledgements=0,readbacks=0;
  await page.route(origin+'/api/workspace',async route=>{
    const {op}=route.request().postDataJSON();
    if(op==='delivery.runnerSave')acknowledgements++;
    // The daemon has already acknowledged this save. A failed subsequent
    // refresh must retain only the ID, without an actionable stale packet.
    if(op==='delivery.get'&&acknowledgements&&++readbacks===1)
      return route.fulfill({status:400,json:{error:'Unavailable'}});
    await route.continue();
  });
  await save.click();
  const savedFileId=(await page.locator('[data-runner-saved]').innerText()).split(' · ').at(-1);
  assert.notEqual(savedFileId,waiting.fileId);
  assert.equal(acknowledgements,1);
  assert.equal(readbacks,1);
  assert.equal(await save.count(),0);
  assert.equal(await page.locator('[data-ad-action=prep-runner-pick]').count(),0);
  assert.equal(await page.locator('[data-ad-action=delivery-runner-assess]').count(),0);
  const recordFile=await call('file.open',{...scope,fileId:savedFileId});
  const saved=JSON.parse(recordFile.text);
  assert.equal(saved.observations.length,1);
  assert.equal(saved.observations[0].observedAt,completedAt);
  assert.equal(saved.observations[0].receiptId,receipt.receiptId);
  assert.equal(saved.observations[0].resultDigest,JSON.parse(response).resultDigest);
  const terminal=spawn('./rig',['studio'],{env,cwd:new URL('../',import.meta.url),timeout:15000});
  let output='';
  terminal.stdout.on('data',chunk=>output+=chunk);
  terminal.stderr.resume();
  terminal.stdin.end(['/work','/work 1','/deliveries','/delivery 1','/delivery runner-resume '+savedFileId,
    '/delivery runner-handoff '+response,...trials.map(([trial])=>'/delivery runner-reconcile '+JSON.stringify(trial)),'/quit',''].join('\n'));
  const [exit]=await once(terminal,'close');
  assert.equal(exit,0);
  assert.ok(!output.split('\n').some(line=>/^  !/.test(line)),'Studio rejected the pasted handoff.');
  assert.equal(output.split('The supplied records are already saved.').length-1,2);
  assert.ok(output.includes('Evidence matched')&&output.includes('daylist-observation'));
  for(const [, , reason] of trials)assert.ok(output.toLowerCase().includes(reason),'Studio must surface '+reason);
  assert.deepEqual(errors,[]);
  console.log('Daylist · Intact handoff from the standalone producer matched in Chrome. Studio rechecked identical receipt bytes without creating another observation. Repair evidence only.');
}

async function exercise(){
  const assignmentData=await assignment();
  const {scope,fileIds}=assignmentData;
  await studioReview(assignmentData);
  const target=await review(assignmentData);
  await checkBundle(scope,fileIds,target.deliveryId,first);
  const compareFailure=await beginRehearsal(target);
  await record(target,fileIds[0],'baseline','baseline',2);
  await record(target,fileIds[0],'candidate','candidate',0);
  await record(target,fileIds[0],'candidate','withheld',2);
  const failed=await call('delivery.assessChecks',target);
  assert.equal(failed.status,'blocked');
  assert.ok(failed.observations.some(row=>row.stage==='withheld'&&row.outcome==='failed'&&row.diagnostic?.fileId===fileIds[0]));
  const decision=await compareFailure('review_repair');
  assert.equal(decision.repairs[0].receiptId,'candidate-withheld');
  const repair={...scope,...decision.repairs[0],text:fixed[0]};
  const preview=await call('delivery.repairPreview',repair);
  assert.ok(!preview.modelRequest,'Withheld failure details must stay out of the Code model request.');
  const successor=await call('delivery.repairSave',{...repair,previewDigest:preview.previewDigest});
  assert.equal(successor.verification,'retest_required');
  await checkBundle(scope,fileIds,successor.deliveryId,fixed);
  const revised={...target,deliveryId:successor.deliveryId,expectedRevision:successor.revision,previousDeliveryId:target.deliveryId,
    evidenceFileIds:[...target.evidenceFileIds]};
  const compareRepair=await beginRehearsal(revised);
  console.log('Rig · Blocked first fix. Saved a reviewed successor that also preserves pins.');
  await record(revised,fileIds[0],'repair','candidate',0);
  await record(revised,fileIds[0],'repair','withheld',0);
  const pending=await call('delivery.assessChecks',revised);
  assert.equal(pending.status,'blocked');
  await compareRepair('collect_reports');
  await record(revised,fileIds[0],'repair','retest',0);
  const result=await call('delivery.assessChecks',revised);
  assert.equal(result.status,'reported_repair_for_review',JSON.stringify(result.gaps));
  const finalDecision=await compareRepair('review_checks');
  assert.equal(finalDecision.review.deliveryId,successor.deliveryId);
  // Keep all observations and receipts intact while exchanging roles on the
  // repair. Trial-by-trial checks alone would accept these same two observers.
  const switched=[];
  for(const [index,fileId] of revised.evidenceFileIds.entries()){
    if(index<3){switched.push(fileId);continue}
    const snapshot=await call('file.open',{...scope,fileId});
    const report=JSON.parse(snapshot.text);
    report.observer=report.stage==='candidate'?'Fixture-Independent':'Fixture-Visible';
    const altered=await call('file.import',{...scope,kind:'ci',name:'role-swap-'+index+'.json',text:JSON.stringify(report)});
    switched.push(altered.fileId);
  }
  const biased=await call('delivery.assessChecks',{...revised,evidenceFileIds:switched});
  assert.equal(biased.status,'blocked');
  assert.match(biased.gaps.join(' '),/separate reported observer/);
  assert.match(biased.gaps.join(' '),/withheld retest/);
  assert.equal(result.executionAllowed,false);
  assert.equal(result.applicationAllowed,false);
  const approved=await call('delivery.review',{...scope,...finalDecision.review});
  assert.equal(approved.proof.current,true);
  const readBack=await call('delivery.get',{...scope,deliveryId:successor.deliveryId});
  assert.equal(readBack.reviewedChecks.observations.length,6);
  assert.equal(readBack.proof.proofId,approved.proof.proofId);
  console.log('Rig · '+result.status+' · '+result.observations.length+' observations, no checkout execution or application.');

}

// Feed a coordinated proposal from Codex on stdin. Only the reviewed source
// fixtures can be executed by runCase. No inference endpoint is needed.
async function readProposal(){
  assert.ok(!process.stdin.isTTY,'Pipe one coordinated proposal JSON object to --proposal.');
  const chunks=[];
  let size=0;
  for await(const chunk of process.stdin){
    size+=chunk.length;
    assert.ok(size<=96000,'Proposal too large.');
    chunks.push(chunk);
  }
  const text=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)).trim();
  assert.ok(text&&text.length<=24000,'Supply one nonempty coordinated proposal.');
  return text;
}
function inspectProposal(preview,fileIds){
  assert.equal(preview.version,1);
  assert.equal(preview.files.length,fileIds.length);
  assert.equal(new Set(preview.files.map(f=>f.fileId)).size,fileIds.length);
  assert.ok(preview.files.every(f=>fileIds.includes(f.fileId)&&f.diff&&f.checks.status==='clear'&&f.checks.executed===false));
  return preview.files.filter(f=>!matchesFilter(f.text,fixed[fileIds.indexOf(f.fileId)]));
}
async function reviewProposal(proposal){
  const {scope,edit,fileIds,requirementFileId}=await assignment();
  const input={...edit,fileIds,requirementFileId};
  const {basis}=await call('delivery.changeOpen',input);
  const preview=await call('delivery.changePreview',{...input,basis,proposal});
  const unmatched=inspectProposal(preview,fileIds);
  for(const fileId of fileIds)assert.equal((await call('file.open',{...scope,fileId})).draftRevision,'0');
  assert.equal(unmatched.length,0,'Review the proposed filters for '+unmatched.map(f=>f.name).join(', ')+'.');
  console.log('Rig · Both supplied filters match the checked reference. No model calls, draft saves or proposal execution.');
}

// Optional browser trial with an explicitly configured, disposable loopback route.
// No fallback, stored settings, credentials, model downloads or automatic startup.
function trialRoute(){
  const {RIG_TODO_PROVIDER:kind,RIG_TODO_MODEL:model,RIG_TODO_PORT:port}=process.env;
  assert.ok(['compatible','gateway','ollama'].includes(kind),'Set RIG_TODO_PROVIDER to compatible, gateway or ollama.');
  assert.ok(model&&/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(model),'Set RIG_TODO_MODEL to the configured model identifier.');
  assert.ok(/^[1-9][0-9]{0,4}$/.test(port)&&Number(port)<=65535,'Set RIG_TODO_PORT to the configured loopback port.');
  const url='http://127.0.0.1:'+port+(kind==='compatible'?'/v1':kind==='gateway'?'/':'');
  return {kind,model,url};
}
async function settingsApi(name,data={}){
  const response=await fetch(origin+'/api/'+name,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
    headers:{origin,'x-rig-session':key,'content-type':'application/json'},body:JSON.stringify(data)});
  assert.ok(response.ok,name);
  return response.json();
}
async function localCodeRoute({kind,model,url,reviewer}){
  const {config,revision}=await settingsApi('settings');
  const provider={id:'todo',label:'Daylist trial',kind,url};
  config.providers=[provider];
  config.routes.code={provider:provider.id,model};
  if(reviewer)config.routes.chat={provider:provider.id,model:reviewer};
  config.timeout=50;
  await settingsApi('configure',{revision,config,active:[provider.id],tokens:{}});
}
async function todoApp(page){
  await page.goto(new URL('index.html',fixture).href);
  const tasks=page.locator('#tasks .name');
  const titles=()=>tasks.allTextContents();
  const initial=await titles();
  assert.equal(initial.length,4);
  assert.equal(await page.textContent('#clear'),'Clear completed (1)');
  await page.click('#clear');
  assert.deepEqual(await titles(),[initial[0],...initial.slice(2)]);
  await page.click('#home');
  assert.deepEqual(await titles(),['Water the herbs','Order coffee beans']);
  await page.click('#undo');
  await page.click('#work');
  assert.deepEqual(await titles(),initial);
  await page.fill('#input','Pack lunch');
  await page.press('#input','Enter');
  await page.getByLabel('Pin Pack lunch',{exact:true}).click();
  await page.getByRole('checkbox',{name:'Pack lunch'}).check();
  await page.click('#clear');
  await page.reload();
  assert.deepEqual(await titles(),['Pack lunch',initial[0],...initial.slice(2)]);
  await page.getByLabel('Remove Pack lunch',{exact:true}).click();
  await page.setViewportSize({width:375,height:800});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.click('#reset');
  assert.deepEqual(await titles(),initial);
  console.log('Chrome · Todo clear, cross-list retention, undo, add, pin, completion, reload, remove and narrow layout passed.');
}
// Run through the real Studio parser. A direct studioFiles() call misses
// cancellation between commands. The loopback double never evaluates a draft.
async function studioExercise(){
  await assignment();
  const calls=[];
  const provider=createServer(async(req,res)=>{
    if(req.url!=='/v1/chat/completions'||req.method!=='POST')return res.writeHead(404).end();
    const data=[];
    for await(const chunk of req)data.push(chunk);
    const {model,messages}=JSON.parse(Buffer.concat(data).toString());
    calls.push({model,messages});
    if(model==='critic'&&calls.length===2)return res.writeHead(503).end();
    const content=model==='critic'?'The example still needs six.':'export const batch = '+(calls.length===1?'5':'6')+';';
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  try{
    await localCodeRoute({kind:'compatible',model:'writer',reviewer:'critic',url:'http://127.0.0.1:'+provider.address().port+'/v1'});
    const client=spawn('./rig',['studio'],{env,cwd:new URL('../',import.meta.url),timeout:15000});
    const lines=['open Daylist tasks','/open 1','/file-import source ["batch.ts","export const batch = 4;"]',
      '/file-model "Raise to five"','/file-model-send confirm','/file-model-check','/file-model-check confirm',
      '/file-model-check confirm','/file-model-check','/file-model-check confirm',
      '/file-model-correct "Use six"','/file-model-send confirm','/file-model-keep confirm','/file-text',
      '/file-model "No transmission"','/help','/file-model-send confirm','/quit'];
    let output='';
    client.stdout.on('data',chunk=>output+=chunk);
    client.stderr.resume();
    client.stdin.end(lines.join('\n')+'\n');
    const [exit]=await once(client,'close');
    assert.equal(exit,0);
    const errors=output.split('\n').filter(line=>/^  !/.test(line));
    assert.equal(errors.length,3,errors.join(' '));
    assert.match(errors[0],/No usable critique/);
    assert.match(errors[1],/Review the request with \/file-model-check/);
    assert.match(errors[2],/Review the model request/);
    assert.deepEqual(calls.map(row=>row.model),['writer','critic','critic','writer']);
    assert.match(JSON.stringify(calls[3].messages),/batch = 5/);
    assert.match(output,/The example still needs six\.[\s\S]*batch = 6/);
    console.log('Studio · Reviewed a proposal, requested a correction, kept the private draft and cancelled a later request.');
  }finally{provider.closeAllConnections();provider.close()}
}
async function routingExercise(){
  // Never enable or call a provider in this exercise. The endpoint is only
  // here so the installed Settings client can edit its saved assignments.
  const {config,revision}=await settingsApi('settings');
  config.providers=['alpha','beta','spare'].map(id=>({id,label:'Gateway '+id,kind:'gateway',url:origin+'/unavailable/'+id}));
  config.routes.chat={provider:'beta',model:'read',pin:{reportedModel:'report-1'}};
  config.routes.code={provider:'alpha',model:'write'};
  config.fallbacks={chat:{provider:'spare',model:'other',pin:{deploymentRevision:'stable-2'}}};
  await settingsApi('configure',{revision,config,active:[],tokens:{}});
  const {page,errors}=await openBrowser();
  await page.goto(origin+'/settings.html#key='+key);
  const renamed=page.locator('[data-provider="0"][data-field=id]');
  await renamed.fill('beta');
  await renamed.pressSequentially('-two');
  const primary=role=>page.locator('select[data-role="'+role+'"][data-field=provider]');
  assert.equal(await primary('chat').inputValue(),'beta');
  assert.equal(await primary('code').inputValue(),'beta-two');
  assert.equal(await page.locator('select[data-fallback=chat]').inputValue(),'spare');
  const field=(role,which,key)=>page.locator('[data-pin-role="'+role+'"][data-assignment="'+which+'"][data-pin-field="'+key+'"]');
  assert.equal(await field('chat','routes','reportedModel').inputValue(),'report-1');
  assert.equal(await field('chat','fallbacks','deploymentRevision').inputValue(),'stable-2');
  await field('chat','routes','deploymentRevision').fill('stable-1');
  await field('chat','fallbacks','reportedModel').fill('report-2');
  const code=field('code','routes','reportedModel');
  await code.locator('xpath=ancestor::details/summary').click();
  await code.fill('write-v2');
  await page.locator('input[data-role=code][data-field=model]').fill('writer');
  assert.equal(await code.inputValue(),'');
  await code.fill('writer-v2');
  await page.setViewportSize({width:375,height:700});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.locator('#save').click();
  const review=page.locator('#consent-summary');
  await review.waitFor();
  for(const name of ['report-1','report-2','stable-1','stable-2','writer-v2'])assert.ok((await review.innerText()).includes(name));
  const saved=page.waitForResponse(r=>r.url()===origin+'/api/configure');
  await page.locator('#consent button[value=save]').click();
  assert.ok((await saved).ok());
  const after=await settingsApi('settings');
  assert.deepEqual(after.active,[]);
  assert.deepEqual(after.config.routes.chat,{provider:'beta',model:'read',pin:{reportedModel:'report-1',deploymentRevision:'stable-1'}});
  assert.deepEqual(after.config.routes.code,{provider:'beta-two',model:'writer',pin:{reportedModel:'writer-v2'}});
  assert.deepEqual(after.config.fallbacks.chat,{provider:'spare',model:'other',pin:{reportedModel:'report-2',deploymentRevision:'stable-2'}});
  assert.deepEqual(errors,[]);
  console.log('Settings · Temporary ID collision, unrelated assignments, primary and fallback model identity, narrow layout and saved readback passed. No provider enabled.');
}
async function openBrowser(scope=origin){
  const {chromium}=createRequire(process.env.RIG_PLAYWRIGHT?realpathSync(process.env.RIG_PLAYWRIGHT):import.meta.url)('playwright');
  browser=await chromium.launch({headless:true,channel:'chrome',env,
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  const context=await browser.newContext({serviceWorkers:'block',permissions:[]});
  await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    const allowed=url.origin===scope||['index.html','list.js','summary.js','app.js'].some(name=>url.href===new URL(name,fixture).href);
    return allowed?route.continue():route.abort();
  });
  const page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.name));
  page.setDefaultTimeout(5000);
  return {page,errors};
}
// Exercise only the private daemon and the installed Studio/web clients.
// The source strings are read as data. No checkout, provider or test worker.
async function learningExercise(){
  ({contextId}=await call('project.list'));
  ({id:projectId}=await call('project.add',{name:'Workshop'}));
  async function newSession(n){
    const {workItemId}=await call('work.create',{kind:'local',title:'Venue shortlist '+n});
    const {taskId}=await call('task.create',{workItemId,expectedRevision:'1',target:'checkout',objective:'Compare workshop venues'});
    const {sessionId}=await call('session.open',{workItemId,taskId});
    return {workItemId,taskId,sessionId};
  }
  const target=await newSession(4);
  const {config,revision}=await settingsApi('settings');
  config.connectors=[{id:'workshop',protocol:'current',fixture:'relay'}];
  await settingsApi('configure',{revision,config,active:[],tokens:{}});
  const {page,errors}=await openBrowser();
  const route=origin+'/#workspace/'+[projectId,target.workItemId,target.taskId,target.sessionId].join('/')+'?tab=checkpoint';
  await page.goto(origin+'/#key='+key);
  await page.locator('[data-act=workspace]').first().waitFor();
  await page.goto(route);
  const click=name=>page.locator('[data-act="'+name+'"]').first().click();
  await page.locator('.uhead').waitFor();
  await click('settings');
  await click('preferences');
  await click('preference-configure');
  const toggle=page.locator('[name=nextStepLearning]');
  assert.equal(await toggle.isChecked(),false);
  await toggle.check();
  await page.getByRole('button',{name:'Save preferences',exact:true}).click();
  await toggle.waitFor({state:'detached'});
  const state=await call('preference.list');
  assert.equal(state.nextStepLearning,true);
  assert.equal(state.learning,false);
  const begin=scope=>call('goal.open',{...scope,outcome:'Check venue availability',expectedTaskRevision:'1'});
  for(let i=1;i<=3;i++){
    const session=await newSession(i);
    await begin(session);
    await call('document.create',{...session,title:'Venue notes',expectedRevision:'0'});
  }
  await page.keyboard.press('Escape');
  await page.locator('[data-act=tab][data-i=plan]').first().click();
  await click('adaptive-goals');
  await page.locator('[data-ad-action=goal-new]').first().click();
  const form=page.locator('[data-ad-form=goal-save]');
  await form.locator('[name=outcome]').fill('Check venue availability');
  await form.locator('[type=submit]').click();
  await form.waitFor({state:'detached'});
  await page.locator('[data-ad-action=goal-options]').first().click();
  const options=page.locator('[data-goal-options]');
  assert.match(await options.innerText(),/Check 1.*venue availability/i);
  assert.match(await options.innerText(),/workshop \(fixture\)/);
  await options.locator('[data-ad-action=goal-connectors]').click();
  await options.filter({hasText:/MCP · Compared/i}).waitFor();
  assert.equal(await options.locator('[data-ad-action=goal-connectors]').count(),0);
  await page.keyboard.press('Escape');
  const hint=page.locator('[data-task-next-step]');
  assert.match(await hint.innerText(),/create a document next.*3 of 3/);
  const tasks=(await call('inbox.list',{state:'all'})).items;
  const index=tasks.findIndex(item=>item.taskId===target.taskId);
  assert.ok(index>=0);
  const client=spawn('./rig',['studio'],{env,cwd:new URL('../',import.meta.url),timeout:15000});
  let output='';
  client.stdout.on('data',chunk=>output+=chunk);
  client.stderr.resume();
  client.stdin.end('/work\n/work '+(index+1)+'\n/goals\n/goal 1\n/goal options\n/goal connectors\n/goal connectors\n/preferences\nWhat do I usually do next?\n/quit\n');
  const [exit]=await once(client,'close');
  assert.equal(exit,0);
  assert.match(output,/create a document next.*3 of 3/);
  assert.match(output,/Options for open checks.*compared/i);
  assert.match(output,/Use \/goal options first/);
  assert.match(output,/Next-step suggestions are on/);
  assert.match(output,/Private suggestion\. You could create a document next/);
  await page.reload();
  assert.match(await hint.innerText(),/create a document next.*3 of 3/);
  await click('preference-dismiss-next-step');
  await hint.waitFor({state:'detached'});
  assert.equal((await call('session.resume',target)).checkpoint.nextStepSuggestion,undefined);
  assert.equal((await call('document.list',target)).documents.length,0);
  assert.deepEqual(errors,[]);
  console.log('Workshop · Opt-in, observed next step across three work items, goal options in Studio and Chrome, dismissal and no automatic document verified.');
}

async function continuityExercise(){
  const {scope,edit,fileIds,documentId}=await assignment();
  const file={...scope,fileId:fileIds[0]};
  const {baseDigest}=await call('file.open',file);
  const draft={...edit,fileId:file.fileId,baseDigest,expectedRevision:'0',text:first[0]};
  await call('file.saveDraft',draft);
  async function bind(name,files){
    const {previewId}=await call('context.preview',{kind:'folder',name});
    const {source,generation}=await call('context.apply',{previewId});
    return call('context.refresh',{sourceId:source.id,version:source.version,generation,revision:'r1',files});
  }
  const source=(path,who)=>[
    {path:'api.rs',text:'fn api(){ axum::Router::new().route("'+path+'", axum::routing::post(clear)); }'},
    {path:'rotation.md',text:'Daylist on-call: '+who}
  ];
  await bind('frontend',[{path:'clear.py',text:"requests.post('http://daylist/clear')"}]);
  const service=await bind('daylist',source('/clear','Maple'));
  const endpoint=async path=>{
    const result=await call('graph.neighbors',{kind:'endpoint'});
    const found=result.nodes.filter(node=>node.name==='POST '+path);
    assert.equal(found.length,1);
    return {nodeId:found[0].id,generation:result.generation};
  };
  const prior=await endpoint('/clear');
  const callers=async node=>(await call('impact.preview',{...node,direction:'incoming',depth:3})).paths.map(p=>p.service.name);
  assert.deepEqual(await callers(prior),['frontend']);
  const question='Who is on call for Daylist?';
  const research=()=>call('research.open',{question});
  const pending=await research();
  assert.equal(pending.answer.text,'Daylist on-call: Maple');
  const event={id:'daylist-page-03',type:'incident.triggered',reference:'OPS-03',title:'Clear queue lag',
    inputs:[{kind:'pager',text:'Clear queue lag rose to 140 seconds.'},{kind:'metrics',text:'Daylist p95 latency was 80 ms.'}]};
  assert.ok((await call('trigger.import',{event})).received);
  launcher.kill('SIGTERM');
  await closed;
  await launch();
  ({contextId}=await call('project.list'));
  await assert.rejects(call('research.check',{turnId:pending.turnId}),/research.check/);
  assert.ok((await call('trigger.import',{event})).duplicate);
  const items=(await call('inbox.list')).items;
  assert.equal(items.filter(row=>row.reference==='OPS-03').length,1);
  const resumed=await call('session.resume',scope);
  assert.equal(resumed.sessionId,scope.sessionId);
  const reopened=await call('file.open',file);
  assert.equal(reopened.text,first[0]);
  assert.equal(reopened.draftRevision,'1');
  assert.equal(reopened.baseDigest,baseDigest);
  await assert.rejects(call('file.saveDraft',draft),/file.saveDraft/);
  assert.ok((await call('document.get',{...scope,documentId})).sourcesCurrent);
  assert.deepEqual(await callers(prior),['frontend']);
  const turn=await research();
  assert.equal(turn.answer.text,'Daylist on-call: Maple');
  const updated=await call('context.refresh',{sourceId:service.source.id,version:service.source.version,
    generation:prior.generation,revision:'r2',files:source('/lists/clear','Spruce')});
  assert.equal(updated.stats.parsed,2);
  await assert.rejects(call('research.check',{turnId:turn.turnId}),/research.check/);
  await assert.rejects(callers(prior),/impact.preview/);
  assert.deepEqual(await callers(await endpoint('/lists/clear')),[]);
  assert.equal((await research()).answer.text,'Daylist on-call: Spruce');
  const client=spawn('./rig',['studio'],{env,cwd:new URL('../',import.meta.url),timeout:15000});
  let output='';
  client.stdout.on('data',chunk=>output+=chunk);
  client.stderr.resume();
  client.stdin.end('/research '+question+'\n/quit\n');
  const [exit]=await once(client,'close');
  assert.equal(exit,0);
  assert.match(output,/From evidence \d+ · Daylist on-call: Spruce/);
  assert.doesNotMatch(output,/Maple/);
  assert.equal((await call('file.open',file)).text,first[0]);
  console.log('Daylist · Duplicate incident after restart, exact session and draft, changed API mount, expired evidence and Studio readback verified.');
}

async function evidenceExercise(){
  await assignment();
  const calls=[];
  const pending=Promise.withResolvers(),cancelled=Promise.withResolvers();
  const answerCalls=[];
  let synthesizing=false,ordinary=false;
  const question='Which nights does Silver spool retention cover?';
  const text='Silver spool retention covers six nights.';
  const {previewId}=await call('context.preview',{kind:'folder',name:'Snapshot'});
  const {source,generation}=await call('context.apply',{previewId});
  await call('context.refresh',{sourceId:source.id,version:source.version,generation,revision:'r1',
    files:[{path:'private-name.md',text},{path:'elsewhere.md',text:'Excluded fixture detail.'}]});
  assert.equal((await call('research.open',{question})).canReview,undefined);
  const provider=createServer(async(req,res)=>{
    if(req.url!=='/v1/chat/completions'||req.method!=='POST')return res.writeHead(404).end();
    const data=[];
    for await(const chunk of req)data.push(chunk);
    const payload=JSON.parse(Buffer.concat(data).toString());
    if(synthesizing){
      answerCalls.push(payload);
      if(payload.model==='reader')return res.writeHead(503).end();
      const content=ordinary?'Fixture response.':JSON.stringify({version:1,text:'The retention period is six nights.',citations:[{id:'p1',quote:text}]});
      return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
    }
    calls.push(payload);
    if(calls.length===4){
      res.once('close',()=>cancelled.resolve());
      pending.resolve();
      return;
    }
    const content=JSON.stringify({version:1,ids:calls.length<3?['p1']:[]});
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  try{
    const url='http://127.0.0.1:'+provider.address().port+'/v1';
    await localCodeRoute({kind:'compatible',model:'writer',reviewer:'reader',url});
    const client=spawn('./rig',['studio'],{env,cwd:new URL('../',import.meta.url),timeout:15000});
    let output='';
    client.stdout.on('data',chunk=>output+=chunk);
    client.stderr.resume();
    client.stdin.end(['/research '+question,'/research review','/help','/research select confirm',
      '/research review','/research select confirm','/quit',''].join('\n'));
    const [exit]=await once(client,'close');
    assert.equal(exit,0);
    assert.match(output,/Use \/research review first/);
    assert.match(output,/Suggested passage 1/);
    assert.equal(calls.length,1);
    const {page,errors}=await openBrowser();
    await page.goto(origin+'/#key='+key);
    await page.locator('[data-act=workspace]').first().waitFor();
    await page.locator('[data-act=adaptive-research]').first().click();
    const act=verb=>page.locator('[data-ad-action="research-'+verb+'"]').click();
    const form=page.locator('[data-ad-form="research-ask"]'),input=form.locator('[name=question]');
    for(const abstain of [false,true]){
      await form.getByText('Search knowledge',{exact:true}).waitFor();
      await input.fill(question);
      const search=page.waitForResponse(r=>r.url()===origin+'/api/workspace'&&r.request().postDataJSON().op==='research.open');
      await form.locator('[type=submit]').click();
      const response=await search;
      assert.ok(response.ok());
      assert.equal((await response.json()).canReview,true);
      await page.locator('[data-ad-action="research-review"]').waitFor();
      await input.fill('Keep this unsent follow-up');
      await act('review');
      const preview=page.locator('[data-research-preview]');
      await preview.waitFor();
      for(const exact of [question,text,'reader',url])assert.ok((await preview.innerText()).includes(exact));
      if(!abstain){
        await act('cancel');
        await page.locator('[data-ad-action="research-review"]').waitFor();
        assert.equal(calls.length,1);
        assert.equal(await input.inputValue(),'Keep this unsent follow-up');
        await act('review');
      }
      await act('select');
      const result=page.locator('[data-research-shortlist]');
      await result.waitFor();
      assert.match(await result.innerText(),abstain?/Chat abstained/:/Chat suggested evidence 1/);
      assert.equal(await page.locator('[data-research-suggested]').count(),abstain?0:1);
      assert.equal(await input.inputValue(),'Keep this unsent follow-up');
      await act('stop');
      await result.waitFor({state:'detached'});
    }
    await form.getByText('Search knowledge',{exact:true}).waitFor();
    await input.fill(question);
    await form.locator('[type=submit]').click();
    await act('review');
    await act('select');
    const deadline=AbortSignal.timeout(5000);
    const bounded=promise=>Promise.race([promise,once(deadline,'abort').then(()=>{throw Error('Chat cancellation timed out.')})]);
    await bounded(pending.promise);
    await page.keyboard.press('Escape');
    await bounded(cancelled.promise);
    assert.equal(await page.locator('.adaptiveDialog').count(),0);
    assert.deepEqual(errors,[]);
    assert.equal(calls.length,4);
    for(const call of calls){
      assert.equal(call.model,'reader');
      assert.deepEqual(call.messages.map(m=>m.role),['system','user']);
      assert.deepEqual(JSON.parse(call.messages[1].content),{question,passages:[{id:'p1',text}]});
    }
    synthesizing=true;
    await page.goto(origin+'/settings.html#key='+key);
    const alternate=page.locator('select[data-fallback=chat]');
    await alternate.selectOption('todo');
    await page.locator('input[data-fallback=chat]').fill('reader-backup');
    await page.locator('#save').click();
    const review=page.locator('#consent-summary');
    assert.match(await review.innerText(),/reader-backup/);
    assert.ok((await review.innerText()).includes(url));
    const saved=page.waitForResponse(r=>r.url()===origin+'/api/configure');
    await page.locator('#consent button[value=save]').click();
    assert.ok((await saved).ok());
    assert.equal((await settingsApi('settings')).config.fallbacks.chat.model,'reader-backup');
    assert.equal(answerCalls.length,0);
    await page.goto(origin+'/#key='+key);
    await page.locator('[data-act=adaptive-research]').first().click();
    await input.fill(question);
    await form.locator('[type=submit]').click();
    await act('answer');
    assert.match(await page.locator('[data-research-preview]').innerText(),/reader-backup/);
    assert.equal(answerCalls.length,0);
    await act('answer-confirm');
    const synthesis=await page.locator('[data-research-answer]').innerText();
    assert.match(synthesis,/Fallback.*reader-backup/);
    assert.match(synthesis,/six nights/);
    assert.equal(await page.locator('[data-cited-span] q').innerText(),text);
    assert.equal(await page.locator('[data-research-cited]').count(),1);
    assert.deepEqual(errors,[]);
    const terminal=spawn('./rig',['studio'],{env,cwd:new URL('../',import.meta.url),timeout:15000});
    let rendered='';
    terminal.stdout.on('data',chunk=>rendered+=chunk);
    terminal.stderr.resume();
    terminal.stdin.end(['/research '+question,'/research answer','/research answer confirm','/quit',''].join('\n'));
    const [status]=await once(terminal,'close');
    assert.equal(status,0);
    assert.match(rendered,/Chat synthesis.*reader-backup/);
    assert.match(rendered,/The retention period is six nights/);
    assert.deepEqual(answerCalls.map(c=>c.model),['reader','reader-backup','reader','reader-backup']);
    for(const body of answerCalls){
      assert.deepEqual(JSON.parse(body.messages[1].content),{question,passages:[{id:'p1',text}]});
      assert.doesNotMatch(JSON.stringify(body),/private-name|elsewhere|Excluded fixture detail/);
    }
    ordinary=true;
    answerCalls.length=0;
    await page.keyboard.press('Escape');
    await page.locator('.adaptiveDialog').waitFor({state:'detached'});
    const send=async()=>{
      await page.locator('#query').fill('What is binary search?');
      const pending=page.waitForResponse(r=>r.url()===origin+'/api/ask');
      await page.locator('[data-act=send]').first().click();
      return (await pending).ok();
    };
    assert.equal(await send(),true);
    const bubble=page.locator('.bubble.assistant');
    assert.match(await bubble.innerText(),/Fallback assignment · reader-backup/);
    assert.match(await bubble.innerText(),/Fixture response/);
    const studio=spawn('./rig',['studio'],{env,cwd:new URL('../',import.meta.url),timeout:15000});
    let message='';
    studio.stdout.on('data',chunk=>message+=chunk);
    studio.stderr.resume();
    studio.stdin.end('/model What is binary search?\n/quit\n');
    const [code]=await once(studio,'close');
    assert.equal(code,0);
    assert.match(message,/Fallback assignment · reader-backup/);
    assert.deepEqual(answerCalls.map(c=>c.model),['reader','reader-backup','reader','reader-backup']);
    const settings=await settingsApi('settings');
    settings.config.fallbacks.chat=null;
    await settingsApi('configure',{config:settings.config,revision:settings.revision,active:settings.active,tokens:{}});
    await page.reload();
    answerCalls.length=0;
    assert.equal(await send(),false);
    assert.deepEqual(answerCalls.map(c=>c.model),['reader']);
    assert.equal(await bubble.count(),0);
    assert.deepEqual(errors,[]);
    console.log('Studio and Chrome · Research consent, citations, cancellation and explicit-only chat fallback verified.');
  }finally{provider.closeAllConnections();provider.close()}
}

// Issue real compiler diagnostics. The local response supplies inert source
// text only. Nothing from the proposal is loaded as an executable module.
async function typeExercise(){
  ({contextId}=await call('project.list'));
  ({id:projectId}=await call('project.add',{name:'Inventory'}));
  const {workItemId}=await call('work.create',{kind:'feature',title:'Raise the stock count'});
  const {taskId}=await call('task.create',{workItemId,expectedRevision:'1',target:'checkout',objective:'Raise the default count'});
  const {sessionId}=await call('session.open',{workItemId,taskId});
  const scope={workItemId,taskId,sessionId};
  const before='export const count = 0;',broken='export const count = "3";',fixed='export const count = 3;';
  const reader='import {count} from "./inventory";\nexport const current:number = count;';
  const save=async(name,text)=>(await call('file.import',{...scope,name,kind:'source',text})).fileId;
  const fileIds=[await save('inventory.ts',before),await save('reader.ts',reader)];
  await save('ignored.ts','export const unrelated = "excluded";');
  const title='Private inventory notes';
  const {documentId}=await call('document.create',{...scope,expectedRevision:'0',title});
  const doc={...scope,documentId};
  const draft=await call('document.saveDraft',{...doc,title,baseRevision:'1',expectedRevision:'0',
    blocks:[{type:'paragraph',text:'Set the initial stock to three units.'},{type:'paragraph',text:'Excluded supplier note.'}]});
  const {revision}=await call('document.save',{...doc,expectedRevision:'1',draftId:draft.draftId,draftRevision:draft.revision});
  const {blocks}=await call('document.get',doc);
  const discuss=(block,message)=>call('thread.create',{...doc,expectedRevision:revision,expectedThreadRevision:'0',
    anchor:{blockId:block.id,from:0,to:block.text.length,quote:block.text},message});
  const {threadId}=await discuss(blocks[0],'Keep a numeric stock count.');
  await discuss(blocks[1],'Ignore the warehouse address.');
  const instruction='Raise the default count to three.';
  const requests=[];
  const reached=Promise.withResolvers(),resume=Promise.withResolvers();
  const cancelling=Promise.withResolvers(),cancelled=Promise.withResolvers();
  const provider=createServer(async(req,res)=>{
    const data=[];
    for await(const chunk of req)data.push(chunk);
    const request=JSON.parse(Buffer.concat(data).toString());
    requests.push(request);
    if(request.model==='cancel'){
      res.on('close',()=>cancelled.resolve());
      cancelling.resolve();
      return;
    }
    if(request.model==='paused'){
      reached.resolve();await resume.promise;
      res.writeHead(503).end();return;
    }
    if(request.model==='down'){res.writeHead(503).end();return}
    const content=JSON.stringify({edits:[{slot:1,text:request.model==='fallback'?broken:fixed},{slot:2,text:reader}]});
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  try{
    const url='http://127.0.0.1:'+provider.address().port+'/v1';
    await localCodeRoute({kind:'compatible',model:'writer',url});
    const client=spawn('./rig',['studio'],{env,cwd:new URL('../',import.meta.url),timeout:25000});
    let output='';
    client.stdout.on('data',chunk=>output+=chunk);
    client.stderr.resume();
    const edits=fileIds.map((fileId,i)=>({fileId,text:i?reader:broken}));
    client.stdin.end(['/work','/work 1','/delivery designs','/delivery design 1',
      '/delivery change-open '+JSON.stringify({fileIds,instruction,sections:[1],discussions:[1]}),
      '/delivery change-preview '+JSON.stringify({edits}),'/delivery change-repair','/delivery change-send confirm',
      '/delivery cancel-preview','/quit',''].join('\n'));
    const [exit]=await once(client,'close');
    assert.equal(exit,0);
    assert.match(output,/Selected design/);
    assert.match(output,/added TS2322/);
    assert.match(output,/No TypeScript errors in the proposed selection/);
    assert.equal(requests.length,1);
    assert.equal((await call('file.open',{...scope,fileId:fileIds[0]})).hasDraft,false);
    const {page,errors}=await openBrowser();
    await page.goto(origin+'/#key='+key);
    await page.locator('[data-act=workspace]').first().waitFor();
    await page.goto(origin+'/#workspace/'+[projectId,workItemId,taskId,sessionId].join('/')+'?tab=plan');
    await page.locator('[data-act=adaptive-delivery]').first().click();
    const act=name=>page.locator('[data-ad-action="'+name+'"]').first().click();
    const form=name=>page.locator('[data-ad-form="'+name+'"]');
    await act('change-start');
    for(const id of fileIds)await form('change-open').locator('[value="'+id+'"]').check();
    await form('change-open').locator('[name=instruction]').fill(instruction);
    await act('change-design-list');
    await form('change-open').locator('[name=designDocumentId]').selectOption(documentId);
    await act('change-design-read');
    await form('change-open').locator('[name=designThreadIds][value="'+threadId+'"]').check();
    await form('change-open').locator('[name=designBlockIds][value="'+blocks[0].id+'"]').check();
    assert.equal(await form('change-open').locator('[name=instruction]').inputValue(),instruction);
    assert.equal(await form('change-open').locator('[name=fileIds]:checked').count(),2);
    await form('change-open').locator('[type=submit]').click();
    const selected=await page.locator('[data-change-design]').innerText();
    assert.match(selected,/Keep a numeric stock count/);
    assert.doesNotMatch(selected,/supplier|warehouse/);
    const source=form('change-preview').locator('[name=slot0]');
    assert.equal(await source.inputValue(),before);
    await source.fill(broken);
    await form('change-preview').locator('[type=submit]').click();
    const report=page.locator('[data-change-types]');
    assert.match(await report.innerText(),/added · TS2322/);
    assert.match(await report.innerText(),/reader\.ts/);
    await act('change-type-repair');
    await page.getByText('Send these contents to '+url+' · writer?',{exact:true}).waitFor();
    await act('change-cancel-request');
    await report.waitFor();
    assert.equal(requests.length,1);
    await act('change-type-repair');
    await act('change-send');
    await report.filter({hasText:'No TypeScript errors'}).waitFor({timeout:12500});
    assert.equal(requests.length,2);
    for(const request of requests){
      assert.match(JSON.stringify(request),/TS2322/);
      const payload=JSON.stringify(request);
      assert.match(payload,/Set the initial stock to three units/);
      assert.match(payload,/Keep a numeric stock count/);
      assert.doesNotMatch(payload,/excluded|ignored\.ts|reader\.ts|warehouse|supplier|Private inventory notes/i);
      for(const id of [documentId,threadId,blocks[0].id,...fileIds])assert.ok(!payload.includes(id));
    }
    await act('change-save');
    await form('delivery-save').waitFor();
    const saved=await call('file.open',{...scope,fileId:fileIds[0]});
    assert.equal(saved.text,fixed);
    assert.equal(saved.base,before);
    assert.deepEqual(errors,[]);
    console.log('Inventory · Chrome and Studio found TS2322 in a dependent file and rechecked a reviewed correction. Only Chrome saved a draft.');

    const selectedSources={...scope,expectedTaskRevision:'1',fileIds,instruction,design:{
      version:1,documentId,revision,blockIds:[blocks[0].id],threads:[{threadId,revision:'1'}]}};
    const review=async model=>{
      const {config,revision}=await settingsApi('settings');
      config.routes.code.model=model;
      config.fallbacks={...config.fallbacks,code:{provider:'todo',model:'fallback'}};
      await settingsApi('configure',{revision,config,active:['todo'],tokens:{}});
      const {revision:routeRevision,codeDestination}=await settingsApi('provider-status');
      assert.match(codeDestination,/fallback/);
      const {basis,sendKey}=await call('delivery.changeOpen',{...selectedSources,routeRevision});
      return {...selectedSources,routeRevision,basis,sendKey};
    };
    const send=input=>call('delivery.changeSuggest',input);
    const approved=await review('down');
    await assert.rejects(send({...approved,instruction:'Change the instruction.'}));
    assert.equal(requests.length,2);
    assert.equal((await send(approved)).usedFallback,true);
    await assert.rejects(send(approved));
    assert.deepEqual(requests.slice(2).map(r=>r.model),['down','fallback']);
    const stop=new AbortController();
    const abandoned=await review('cancel');
    const cancel=assert.rejects(call('delivery.changeSuggest',abandoned,stop.signal),{name:'AbortError'});
    let timer;
    const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Code request stayed active after disconnect.')),5000)});
    try{
      await Promise.race([cancelling.promise,deadline]);
      stop.abort();
      await Promise.race([Promise.all([cancel,cancelled.promise]),deadline]);
    }finally{clearTimeout(timer);stop.abort()}
    await assert.rejects(send(abandoned));
    const interrupted=await review('paused');
    const waiting=assert.rejects(send(interrupted),/delivery.changeSuggest \(400\) Work changed/);
    await Promise.race([reached.promise,waiting.then(()=>{throw Error('Expected one primary request.')})]);
    await call('thread.reply',{...doc,threadId,expectedThreadRevision:'1',expectedRevision:revision,message:'Withdraw this input.'});
    resume.resolve();
    await waiting;
    await assert.rejects(send(interrupted));
    assert.deepEqual(requests.slice(4).map(r=>r.model),['cancel','paused']);
    assert.equal((await call('file.open',{...scope,fileId:fileIds[0]})).text,fixed);
    console.log('A reviewed fallback received one current request. Disconnect cancelled the pending request. A changed discussion blocked fallback. No replay or draft change.');
  }finally{resume.resolve();provider.closeAllConnections();provider.close()}
}

async function linkExercise(){
  ({contextId}=await call('project.list'));
  const root=mkdtempSync(join(home,'review-'));
  const git=(...args)=>{
    const isolated={...env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',
      GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'writer@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'writer@example.invalid'};
    const result=spawnSync('git',['-c','core.hooksPath=/dev/null',...args],{cwd:root,env:isolated,encoding:'utf8',timeout:7000});
    assert.equal(result.status,0,result.stderr);
    return result.stdout.trim();
  };
  git('init','-q','--initial-branch=main','--object-format=sha1');
  writeFileSync(join(root,'read.js'),'const labels=false;');
  writeFileSync(join(root,'style.js'),'const styled=false;');
  git('add','--','read.js','style.js');git('commit','-qm','Initial Daylist');
  const head=git('rev-parse','HEAD');
  ({id:projectId}=await call('project.add',{name:'Daylist',root}));
  const {workItemId}=await call('work.create',{kind:'feature',title:'Share list labels'});
  async function changes(name,expectedRevision,selected){
    const {taskId}=selected??await call('task.create',{workItemId,expectedRevision,target:'checkout',objective:name+' labels'});
    const {sessionId}=selected??await call('session.open',{workItemId,taskId});
    const scope={workItemId,taskId,sessionId};
    const {fileId}=await call('file.import',{...scope,name:name+'.js',kind:'source',text:'const labels=false;'});
    const {baseDigest}=await call('file.open',{...scope,fileId});
    await call('file.saveDraft',{...scope,fileId,baseDigest,expectedTaskRevision:'1',expectedRevision:'0',text:'const labels=true;'});
    return {scope,fileId};
  }
  const writer=await changes('write','1');
  const {fileId:ticket}=await call('file.import',{...writer.scope,name:'labels.md',kind:'ticket',text:'Support optional labels.'});
  const first=await call('delivery.prepare',{...writer.scope,expectedTaskRevision:'1',fileIds:[writer.fileId],repository:'daylist/write',
    base:'main',head:'feat/labels',plan:{summary:'Write labels',risks:[],checks:['round trip']},
    critique:{findings:[],openQuestions:[]},pr:{title:'Save labels',body:'Write optional labels.',rollback:'Restore original.'}});
  const reviewed=await call('delivery.review',{...writer.scope,expectedTaskRevision:'1',deliveryId:first.deliveryId,
    expectedRevision:first.revision,reviewDigest:first.reviewDigest});
  const {page,errors}=await openBrowser();
  await page.goto(origin+'/#key='+key);
  await page.locator('[data-act=workspace]').first().waitFor();
  const link=target=>origin+'/#workspace/'+[projectId,workItemId,target.taskId,target.sessionId].join('/')+'?tab=plan';
  await page.goto(link(writer.scope));
  await page.locator('[data-act=related-task]').first().click();
  await page.getByLabel('Task objective').fill('read labels');
  await page.getByRole('button',{name:'Create related task'}).click();
  await page.getByRole('heading',{name:'Share list labels · Task 2'}).waitFor();
  const child=(await call('work.list')).items.find(row=>row.workItemId===workItemId&&row.taskNumber===2);
  const details=await call('work.get',{workItemId,taskId:child.taskId});
  assert.equal(details.checkpoint.objective,'read labels');
  assert.equal(details.sessions.length,1);
  assert.equal(details.drafts.length,0);
  assert.notEqual(details.sessions[0].sessionId,writer.scope.sessionId);
  assert.equal((await call('file.open',{...writer.scope,fileId:writer.fileId})).text,'const labels=true;');
  const {scope,fileId}=await changes('read','2',{taskId:child.taskId,sessionId:details.sessions[0].sessionId});
  const {fileId:second}=await call('file.import',{...scope,name:'style.js',kind:'source',text:'const styled=false;'});
  const {baseDigest}=await call('file.open',{...scope,fileId:second});
  await call('file.saveDraft',{...scope,fileId:second,baseDigest,expectedTaskRevision:'1',expectedRevision:'0',text:'const styled=true;'});
  writeFileSync(join(root,'unrelated.md'),'Keep this note.');
  const route=link(scope);
  await page.goto(route);
  await page.locator('[data-act=adaptive-delivery]').first().click();
  await page.locator('[data-ad-action=delivery-new]').click();
  const form=page.locator('[data-ad-form=delivery-save]');
  const field=name=>form.locator('[name="'+name+'"]');
  for(const id of [fileId,second])await form.locator('[value="'+id+'"]').check();
  await field('requirementFileId').selectOption(ticket);
  await field('afterDeliveryId').selectOption(first.deliveryId);
  for(const [name,value] of Object.entries({repository:'daylist/read',base:'main',head:'feat/labels',summary:'Read labels',
    checks:'Round trip',title:'Display labels',body:'Read labels if present.',rollback:'Restore the original.'}))await field(name).fill(value);
  const pending=page.waitForResponse(r=>r.url()===origin+'/api/workspace'&&r.request().postDataJSON()?.op==='delivery.prepare');
  await form.locator('[type=submit]').click();
  const response=await pending;
  assert.ok(response.ok());
  const {plan}=response.request().postDataJSON().input;
  assert.equal(plan.requirementRevision,'1');
  assert.equal(plan.afterProofId,reviewed.proof.proofId);
  const links=page.locator('[data-delivery-links]').first();
  assert.match(await links.innerText(),/daylist\/read after daylist\/write/);
  assert.ok((await links.innerText()).includes(ticket));
  await links.locator('summary').click();
  assert.ok((await links.innerText()).includes(reviewed.proof.proofId));
  const act=name=>page.locator('[data-ad-action="'+name+'"]').first().click();
  assert.equal(await page.locator('[data-patch-panel]').count(),0);
  await act('delivery-review-open');
  await act('delivery-review');
  const operator=page.locator('[data-operator-reference]');
  await operator.locator('summary').click();
  assert.match(await operator.innerText(),/2 source files/);
  const handoff=JSON.parse(await operator.locator('textarea').inputValue());
  assert.equal(handoff.scope.taskId,scope.taskId);
  assert.equal(handoff.scope.sessionId,scope.sessionId);
  assert.equal(handoff.review.expectedTaskRevision,'1');
  await operator.locator('summary').click();
  await act('delivery-patch-forward');
  const panel=page.locator('[data-patch-panel]');
  await panel.getByText(/SHA-256/).waitFor();
  const downloaded=page.waitForEvent('download');
  await act('delivery-patch-download');
  const artifact=await downloaded;
  const patch=readFileSync(await artifact.path());
  assert.match(patch.toString(),/^diff --git a\/read.js b\/read.js\n/);
  assert.ok(!patch.toString().includes('write.js'));
  assert.ok(artifact.suggestedFilename().endsWith(createHash('sha256').update(patch).digest('hex').slice(0,12)+'.patch'));
  await act('delivery-patch-reverse');
  await panel.locator('pre').filter({hasText:'-const labels=true;'}).waitFor();
  await act('delivery-patch-close');
  const comparison=page.locator('[data-git-checkout]');
  await act('delivery-git-open');
  await comparison.getByText('Review a local Git read').waitFor();
  await act('delivery-git-close');
  await act('delivery-git-open');
  await act('delivery-git-confirm');
  await comparison.getByText(/Selected paths · Matches Git/).waitFor();
  assert.ok((await comparison.innerText()).includes(head));
  await act('delivery-git-recheck');
  await comparison.getByText('Same selected basis observed again').waitFor();
  await act('delivery-git-close');
  // Only the fixture changes one file. The other must be recoverable independently.
  writeFileSync(join(root,'read.js'),'const labels=true;');
  await act('delivery-git-open');
  await act('delivery-git-confirm');
  await comparison.getByText('Comparison blocked').waitFor();
  assert.equal(await comparison.locator('[data-ad-action=delivery-git-recheck]').count(),0);
  await act('delivery-git-close');
  await act('delivery-git-readback');
  await comparison.getByText('Compare on-disk files with the reviewed proposal').waitFor();
  await act('delivery-git-confirm');
  await comparison.getByText('Some selected files match the proposal').waitFor();
  assert.match(await comparison.innerText(),/On disk · proposal/);
  assert.match(await comparison.innerText(),/On disk · base/);
  assert.equal(await comparison.locator('.ad-patch').count(),0);
  await act('delivery-git-recheck');
  await comparison.getByText(/Same selected files and Git evidence observed again/).waitFor();
  await act('delivery-git-close');
  await act('delivery-compare-files');
  await panel.getByText(/Read these files once/).waitFor();
  await act('delivery-compare-close');
  await act('delivery-compare-files');
  await act('delivery-compare-confirm');
  await act('delivery-reverse-partial');
  await panel.locator('pre').filter({hasText:'-const labels=true;'}).waitFor();
  assert.doesNotMatch(await panel.locator('pre').innerText(),/style\.js/);
  await act('delivery-finish-partial');
  await panel.locator('pre').filter({hasText:'+const styled=true;'}).waitFor();
  const remainder=page.waitForEvent('download');
  await act('delivery-patch-download');
  const partial=readFileSync(await (await remainder).path());
  assert.match(partial.toString(),/^diff --git a\/style.js b\/style.js\n/);
  assert.doesNotMatch(partial.toString(),/read\.js/);
  const tasks=(await call('inbox.list',{state:'all'})).items;
  const index=tasks.findIndex(t=>t.taskId===scope.taskId);
  assert.ok(index>=0);
  const terminal=spawn('./rig',['studio'],{env,cwd:new URL('../',import.meta.url),timeout:15000});
  let output='';
  terminal.stdout.on('data',chunk=>output+=chunk);
  terminal.stderr.resume();
  terminal.stdin.end('/work\n/work '+(index+1)+'\n/deliveries\n/delivery 1\n/delivery git\n/delivery git confirm\n/delivery readback\n/delivery readback confirm\n/delivery readback-recheck confirm\n/delivery patch\n/delivery patch bytes confirm\n/delivery compare\n/delivery compare confirm\n/delivery patch remaining\n/delivery patch bytes confirm\n/related Verify the reader\n/work\n/quit\n');
  const [exit]=await once(terminal,'close');
  assert.equal(exit,0);
  const third=(await call('work.list')).items.find(row=>row.workItemId===workItemId&&row.taskNumber===3);
  assert.ok(third?.taskId,'Studio should create a third task under the same work item.');
  assert.equal((await call('work.get',{workItemId,taskId:third.taskId})).checkpoint.objective,'Verify the reader');
  assert.match(output,/Comparison blocked/);
  assert.match(output,/Some selected files match the proposal/);
  assert.match(output,/Same selected files and Git evidence observed again/);
  assert.ok(output.includes(head));
  assert.equal(readFileSync(join(root,'unrelated.md'),'utf8'),'Keep this note.');
  console.log('Git · Chrome confirmed and rechecked selected HEAD and index. Both clients blocked a changed path without touching another file.');
  assert.ok(output.includes(patch.toString('base64')),'Studio patch bytes differ from the Chrome download.');
  assert.ok(output.includes(partial.toString('base64')),'Studio partial patch differs from Chrome.');
  assert.equal(readFileSync(join(root,'read.js'),'utf8'),'const labels=true;');
  assert.equal(readFileSync(join(root,'style.js'),'utf8'),'const styled=false;');
  for(const detail of [ticket,first.deliveryId,reviewed.proof.proofId])assert.ok(output.includes(detail),detail);
  assert.match(output,/Follows "daylist\/write" · private review order/);
  // Inspect the destination review with only the assigned backup active.
  // Never send project material in this check.
  let contacts=0;
  const server=createServer((req,res)=>{contacts++;res.writeHead(503).end()});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const url='http://127.0.0.1:'+server.address().port;
    const {config,revision}=await settingsApi('settings');
    config.providers=['main','spare'].map(id=>({id,label:id,kind:'gateway',url:url+'/'+id}));
    config.routes.chat={provider:'main',model:'reader'};
    config.fallbacks={chat:{provider:'spare',model:'second-reader'}};
    await settingsApi('configure',{config,revision,active:['spare'],tokens:{}});
    await page.reload();
    await page.locator('[data-act=journey]').first().click();
    await page.locator('[data-action=start]').click();
    await page.locator('[data-action=accept], [data-action=sample]').first().waitFor();
    if(await page.locator('[data-action=accept]').isVisible())await page.locator('[data-action=accept]').click();
    await page.locator('[data-action=sample]').click();
    const preview=page.locator('.jr-detail').filter({hasText:'Review the model request'});
    for(const detail of [url+'/main',url+'/spare','second-reader'])assert.ok((await preview.innerText()).includes(detail));
    assert.equal(await preview.locator('[data-action=run-sample]').isEnabled(),true);
    await preview.locator('[data-action=dismiss-sample]').click();
    assert.equal(contacts,0);
  }finally{server.closeAllConnections();server.close()}
  assert.deepEqual(errors,[]);
  console.log('Daylist · Linked reviews and identical complete and partial Git patch bytes in Chrome and Studio, reverse preview, canceled comparison and backup-only journey preview verified.');
}

async function browserExercise(route){
  const {page,errors}=await openBrowser();
  if(route)await localCodeRoute(route);
  else await todoApp(page);
  const {fileIds,scope,requirementFileId,edit}=await assignment();
  const {workItemId,taskId,sessionId}=scope;
  await page.setViewportSize({width:1320,height:850});
  await page.goto(origin+'/#key='+key);
  await page.locator('[data-act=workspace]').first().waitFor();
  await page.goto(origin+'/#workspace/'+[projectId,workItemId,taskId,sessionId].join('/')+'?tab=plan');
  const act=action=>page.locator('[data-ad-action="'+action+'"]').first().click();
  const form=name=>page.locator('[data-ad-form="'+name+'"]');
  const submit=name=>form(name).locator('[type=submit]').click();
  const field=(id,name)=>form(id).locator('[name="'+name+'"]');
  try{
    await page.locator('[data-act=adaptive-delivery]').first().click();
    await act('change-start');
    for(const id of fileIds)await form('change-open').locator('[value="'+id+'"]').check();
    await field('change-open','requirementFileId').selectOption(requirementFileId);
    if(route)await field('change-open','instruction').fill(process.argv.includes('--feedback')?
      'Correct the earlier inverted pin check. Each function accepts (items, list). A completed, pinned item must remain. A completed unpinned item on another list must also remain. In clearList keep a row if its list differs OR it is unfinished OR its pinned flag is true. In clearCount count the opposite. Preserve globalThis and use item.list, item.done, item.pinned.':
      'Implement these JavaScript interfaces with one assignment each.\nFile 1: globalThis.clearList = (items, list) => items.filter(item => ...);\nKeep if the list differs OR not done OR pinned is true.\nFile 2: globalThis.clearCount = (items, list) => items.filter(item => ...).length;\nCount tasks matching the list AND completed AND unpinned. Use item.list, item.done and item.pinned.');
    await submit('change-open');
    if(route){
      await act('change-model');
      await page.getByText('Send these contents to '+route.url+' · '+route.model+'?',{exact:true}).waitFor();
      const proposed=page.waitForResponse(response=>response.url()===origin+'/api/workspace'&&
        response.request().postDataJSON()?.op==='delivery.changeSuggest',{timeout:69000});
      await act('change-send');
      const received=await proposed;
      assert.ok(received.ok(),'Model proposal failed validation.');
      const preview=await received.json();
      await page.locator('[data-ad-action="change-save"]').waitFor();
      const unmatched=inspectProposal(preview,fileIds);
      await page.locator('.ad-body').getByText(/Pinned tasks must survive clearing/).first().waitFor();
      for(const fileId of fileIds)assert.equal((await call('file.open',{...scope,fileId})).draftRevision,'0');
      if(unmatched.length){
        console.log('Configured provider · Reference comparison failed for '+unmatched.map(f=>f.name).join(', ')+'. No generated code was run or saved.');
        // Exercise a reviewer replacing the proposal with known-good contents.
        // Keep the failed model comparison distinct from successful recovery.
        await act('change-edit');
        for(const [slot,file] of preview.files.entries()){
          const editor=field('change-preview','slot'+slot);
          assert.equal(await editor.inputValue(),file.text.replaceAll('\r\n','\n'));
          await editor.fill(fixed[fileIds.indexOf(file.fileId)]);
        }
        await submit('change-preview');
        await act('change-save');
        await form('delivery-save').waitFor();
        for(const [i,fileId] of fileIds.entries())assert.equal((await call('file.open',{...scope,fileId})).text,fixed[i]);
        assert.deepEqual(errors,[]);
        console.log('Chrome · Corrected both files from the reviewed fixture and verified the saved private drafts.');
        process.exitCode=1;
        return;
      }
      assert.deepEqual(errors,[]);
      console.log('Chrome · The configured provider returned two filters matching the tested reference. Neither was run or saved.');
      return;
    }
    for(let slot=0;slot<2;slot++){
      const editor=field('change-preview','slot'+slot);
      const index=before.indexOf(await editor.inputValue());
      assert.ok(index>=0);
      await editor.fill(first[index]);
    }
    // Hold the actual request so a fast loopback response cannot hide a race.
    const endpoint=origin+'/api/workspace',release=Promise.withResolvers();
    const previewRequest=req=>req.url()===endpoint&&req.postDataJSON()?.op==='delivery.changePreview';
    const intercept=async route=>{
      if(previewRequest(route.request()))await release.promise;
      await route.fallback();
    };
    const editor=field('change-preview','slot0'),value=await editor.inputValue();
    await page.route(endpoint,intercept);
    try{
      await Promise.all([page.waitForRequest(previewRequest),submit('change-preview')]);
      assert.equal(await editor.isEditable(),false);
      assert.equal(await editor.inputValue(),value);
    }finally{release.resolve()}
    await act('change-edit');
    await page.unroute(endpoint,intercept);
    assert.ok(await editor.isEditable());
    assert.equal(await editor.inputValue(),value);
    await submit('change-preview');
    await act('change-save');
    await form('delivery-save').waitFor();
    assert.equal(await form('delivery-save').locator('[name=fileIds]:checked').count(),2);
    for(const [fieldName,value] of Object.entries({repository:'fictional/daylist',base:'main',head:'todo-17',
      summary:'Limit clearing to one list',title:'Protect other lists',body:'Scope cleared tasks',rollback:'Restore previous version'}))
      await field('delivery-save',fieldName).fill(value);
    await submit('delivery-save');
    await act('prep-mode');
    await submit('prep-runner');
    const supplied=field('prep-runner-reconcile','observations');
    const attempt={attemptId:randomUUID(),epoch:1,requestedAt:Date.now(),state:'unknown'};
    await supplied.fill(JSON.stringify({attempt,observations:[]}));
    await submit('prep-runner-reconcile');
    const saveCheckpoint=page.locator('[data-ad-action="prep-runner-save"]');
    await saveCheckpoint.waitFor();
    await supplied.fill('{}');
    assert.equal(await saveCheckpoint.count(),0);
    await supplied.fill(JSON.stringify({attempt,observations:[]}));
    await submit('prep-runner-reconcile');
    await saveCheckpoint.click();
    const checkpointFileId=(await page.locator('[data-runner-saved]').innerText()).split(' · ').at(-1);
    const saved=await call('file.open',{...scope,fileId:checkpointFileId});
    assert.equal(JSON.parse(saved.text).attempt.attemptId,attempt.attemptId);
    await field('prep-runner-resume','checkpointFileId').fill(checkpointFileId);
    await submit('prep-runner-resume');
    await page.locator('[data-runner-result]').filter({hasText:'already saved'}).waitFor();
    assert.equal(await saveCheckpoint.count(),0);
    console.log('Chrome · Interrupted attempt saved, reopened and read back from project Files.');
    await act('delivery-manifest-open');
    for(const value of ['unit','negative-case'])await form('delivery-manifest').locator('[value="'+value+'"]').check();
    await submit('delivery-manifest');
    await act('delivery-checks-open');
    await act('tap-start');
    const {items}=await call('delivery.list',scope);
    await checkBundle(scope,fileIds,items[0].deliveryId,first);
    const {checkDigest,raw}=runCase('baseline',false,2);
    await field('tap-preview','target').selectOption('baseline/unit');
    for(const [fieldName,value] of Object.entries({observer:'fixture-visible',receiptId:'browser-baseline',checkDigest,raw,observedAt:String(Date.now())}))
      await field('tap-preview',fieldName).fill(value);
    await submit('tap-preview');
    await page.getByText(/1 passed · 2 failed/).waitFor();
    await act('tap-save');
    await page.locator('[data-check-report]').getByText(/browser-baseline/).first().waitFor();
    assert.equal(await form('delivery-assess-checks').locator('[name=evidenceFileIds]:checked').count(),1);
    const receipt=field('delivery-assess-checks','evidenceFileIds');
    const baseline=await receipt.inputValue(),report=page.locator('[data-check-report]');
    await act('delivery-checks-open');
    await report.getByText(/browser-baseline/).first().waitFor();
    assert.equal(await receipt.inputValue(),baseline);
    assert.ok(await receipt.isChecked());
    await receipt.uncheck();
    assert.equal(await report.count(),0);
    await act('delivery-checks-open');
    await report.waitFor();
    assert.equal(await receipt.isChecked(),false);
    assert.doesNotMatch(await report.innerText(),/browser-baseline/);
    await receipt.check();
    await submit('delivery-assess-checks');
    await report.getByText(/browser-baseline/).first().waitFor();
    const target={...edit,deliveryId:items[0].deliveryId,expectedRevision:items[0].revision,evidenceFileIds:[baseline],
      policy:{toolchain:'node',checks:['unit'],withheld:['negative-case'],maxSteps:3,maxSeconds:60,maxOutputBytes:16384}};
    await record(target,fileIds[0],'candidate','candidate',0);
    await record(target,fileIds[0],'candidate','withheld',2);
    await act('delivery-checks-open');
    const check=id=>form('delivery-assess-checks').locator('[value="'+id+'"]');
    for(const id of target.evidenceFileIds.slice(1))await check(id).check();
    await submit('delivery-assess-checks');
    await act('delivery-repair-open');
    await field('delivery-repair-preview','text').fill(fixed[0]);
    await submit('delivery-repair-preview');
    await act('delivery-repair-save');
    await act('delivery-retest');
    await report.waitFor();
    const successor=(await call('delivery.list',scope)).items.find(item=>item.deliveryId!==target.deliveryId);
    await checkBundle(scope,fileIds,successor.deliveryId,fixed);
    const revised={...target,deliveryId:successor.deliveryId,expectedRevision:successor.revision,previousDeliveryId:target.deliveryId,
      evidenceFileIds:[...target.evidenceFileIds]};
    await record(revised,fileIds[0],'repair','candidate',0);
    await act('delivery-checks-open');
    const added=check(revised.evidenceFileIds.at(-1));
    await added.check();
    await act('delivery-checks-open');
    await report.getByText(/repair-candidate/).first().waitFor();
    assert.ok(await added.isChecked()&&await added.isEnabled());
    for(const id of target.evidenceFileIds)assert.ok(await check(id).isChecked()&&await check(id).isDisabled());
    await record(revised,fileIds[0],'repair','withheld',0);
    await record(revised,fileIds[0],'repair','retest',0);
    await act('delivery-checks-open');
    for(const id of revised.evidenceFileIds.slice(-2))await check(id).check();
    await submit('delivery-assess-checks');
    await act('delivery-checked-open');
    await act('delivery-checked-save');
    const reviewed=page.locator('[data-reviewed-checks]');
    await reviewed.getByText(/repair-retest/).waitFor();
    await act('delivery-refresh');
    await reviewed.getByText(/candidate-withheld/).waitFor();
    const stored=await call('delivery.get',{...scope,deliveryId:revised.deliveryId});
    assert.equal(stored.reviewedChecks.status,'reported_repair_for_review');
    assert.equal(stored.reviewedChecks.observations.length,6);
    assert.ok(stored.proof.current);
    const trials=reviewed.locator('[data-reported-trial]');
    const visibleTrials=()=>trials.evaluateAll(groups=>groups.map(group=>({
      trial:group.dataset.reportedTrial,
      outcomes:[...group.querySelectorAll('[data-outcome]')].map(outcome=>outcome.dataset.outcome)
    })));
    const expectedTrials=[
      {trial:'original',outcomes:['failed','passed','failed']},
      {trial:'current',outcomes:['passed','passed','passed']}
    ];
    assert.deepEqual(await visibleTrials(),expectedTrials);
    for(const {trial,receiptId} of stored.reviewedChecks.observations)
      assert.equal(await reviewed.locator('[data-reported-trial='+trial+']').getByText(receiptId,{exact:false}).count(),1);
    await page.setViewportSize({width:360,height:800});
    assert.deepEqual(await visibleTrials(),expectedTrials);
    assert.ok(await trials.evaluateAll(groups=>groups[1].getBoundingClientRect().top>=groups[0].getBoundingClientRect().bottom&&
      groups.every(group=>group.scrollWidth<=group.clientWidth)));
    await page.setViewportSize({width:1320,height:850});
    await act('delivery-patch-forward');
    const patch=page.locator('[data-patch-panel] pre');
    await patch.waitFor();
    const patchHash=createHash('sha256').update(await patch.textContent()).digest('hex');
    assert.ok((await page.locator('[data-patch-panel]').innerText()).includes('SHA-256 · '+patchHash));
    for(const style of ['added','removed','hunk'])assert.ok(await patch.locator('.'+style).count());
    for(const id of fileIds)assert.ok((await patch.innerText()).includes(stored.bundle.files.find(row=>row.fileId===id).name));
    assert.deepEqual(errors,[]);
    console.log('Chrome · The repaired Todo review retained all six observations after refresh and opened the matching two-file Git patch.');
    // An unavailable supporting report blocks the checkout patch. The
    // separately reviewed, exact private draft reversal is still safe.
    await act('delivery-patch-close');
    const evidenceId=revised.evidenceFileIds.at(-1);
    const evidence=await call('file.open',{...scope,fileId:evidenceId});
    await call('file.remove',{...scope,fileId:evidenceId,baseDigest:evidence.baseDigest,expectedRevision:evidence.revision});
    const stale=await call('delivery.get',{...scope,deliveryId:revised.deliveryId});
    assert.equal(stale.status,'stale');
    assert.ok(stale.canPreviewReversal);
    await act('delivery-refresh');
    await page.locator('[data-ad-action=delivery-patch-forward]').waitFor({state:'hidden'});
    await act('prep-reversal-open');
    await act('prep-reversal-review');
    for(const id of fileIds)assert.ok((await call('file.open',{...scope,fileId:id})).hasDraft);
    await act('prep-reversal-apply');
    await page.locator('[data-reversal-history]').getByText(/Restored 2 private snapshots/).waitFor();
    await act('delivery-refresh');
    await page.locator('[data-reversal-history]').getByText(/still match this receipt/).waitFor();
    assert.equal(await page.locator('[data-ad-action=prep-reversal-open]').count(),0);
    for(const id of fileIds){
      const restored=await call('file.open',{...scope,fileId:id});
      assert.equal(restored.hasDraft,false);
      assert.equal(restored.text,restored.base);
    }
    assert.deepEqual(errors,[]);
    console.log('Chrome · A stale report blocked patch export. The separately reviewed private draft reversal retained its receipt after refresh.');
  }catch(error){
    console.error('Delivery status:',await page.locator('.ad-banner').first().textContent({timeout:400}).catch(()=>'Unavailable'));
    throw error;
  }
}
try{
  const args=process.argv.slice(2);
  const modes=args.filter(a=>['--task-catalog','--settings-window','--connections','--onboarding','--proposal','--browser','--model','--studio','--research','--continuity','--links','--types','--handoff','--guidance','--observations','--commands','--recovery','--signals','--learning','--records','--sources','--routing','--review','--paths','--audio-review','--focus'].includes(a));
  assert.ok(!args.length||modes.length===1&&
    (args.length===1||args.length===2&&modes[0]==='--model'&&args.includes('--feedback')),
    'Choose one mode: --task-catalog, --settings-window, --connections, --onboarding, --proposal, --browser, --studio, --research, --records, --sources, --routing, --review, --paths, --audio-review, --focus, --learning, --links, --types, --handoff, --guidance, --observations, --commands, --recovery, --signals, --continuity or --model [--feedback].');
  const route=modes[0]==='--model'?trialRoute():undefined;
  const proposal=modes[0]==='--proposal'?await readProposal():undefined;
  if(['--task-catalog','--onboarding'].includes(modes[0]))onboardingFixture=await (await import('./verify-onboarding.mjs')).fixtureGateway();
  await launch(onboardingFixture?.pairing);
  if(proposal)await reviewProposal(proposal);
  else if(modes[0]==='--task-catalog'){
    const {scope}=await assignment(),{source,bearer}=onboardingFixture.pairing;
    const {config,revision}=await settingsApi('settings');
    config.connectors=[source];
    await settingsApi('configure',{config,revision,tokens:{},active:[]});
    const {page,errors}=await openBrowser();
    await page.clock.install();
    await page.goto(origin+'/#key='+key);
    await page.locator('[data-act=workspace]').first().waitFor();
    await page.goto(origin+'/#workspace/'+[projectId,scope.workItemId,scope.taskId,scope.sessionId].join('/')+'?tab=plan');
    await page.locator('[data-act=adaptive-playbooks]').first().waitFor();
    await page.locator('[data-act=settings]').first().click();
    await page.locator('#sheet [data-act=mcp]').click();
    const list=page.locator('#sourceList');
    await list.locator('strong').first().waitFor();
    assert.match(await list.innerText(),/Retention policy/);
    assert.match(await list.innerText(),/List ownership/);
    await page.locator('#sourcesForm [name=query]').fill('retention');
    await page.locator('#sourcesForm button[type=submit]').click();
    await page.waitForFunction(()=>document.querySelector('#sourceList strong')?.textContent==='Retention policy');
    await list.locator('[data-help=true]').first().click();
    await list.locator('[data-help=true][aria-pressed=true]').waitFor();
    assert.match(await page.locator('#sourceCount').innerText(),/^1 source · .*Pairing expires/);
    assert.ok(!(await page.content()).includes(bearer));
    // Only advance this disposable page. The Studio client keeps its own clock.
    await page.clock.fastForward(190000);
    await page.locator('#sourceCount').filter({hasText:'Pairing expired'}).waitFor();
    assert.equal(await list.innerText(),'');
    assert.equal(await page.locator('#sourcesForm').isVisible(),false);
    assert.deepEqual(errors,[]);
    const file=join(home,'manifest.json');
    writeFileSync(file,JSON.stringify({version:1,sources:[source]}),{mode:0o600});
    const terminal=spawn('./rig',['studio'],{env,cwd:new URL('../',import.meta.url),timeout:15000});
    let text='';
    terminal.stdout.on('data',chunk=>text+=chunk);terminal.stderr.on('data',chunk=>text+=chunk);
    terminal.stdin.end(['/work','/work 1','/mcp configured','/mcp rank retention','/mcp discover '+file,
      '/mcp clear','/quit',''].join('\n'));
    assert.equal((await once(terminal,'close'))[0],0);
    assert.equal(text.includes(bearer),false);
    assert.equal((text.match(/Retention policy/g)??[]).length,3);
    assert.equal((text.match(/Pairing expires/g)??[]).length,3);
    assert.doesNotMatch(text,/Archive each month|The lists group owns/);
    console.log('Paired task catalog · Installed Web list, rank and vote, Studio configured and explicit manifest. Only capability metadata returned.');
  }
  else if(modes[0]==='--settings-window'){
    const {verifySettingsWindow}=await import('./verify-settings-window.mjs');
    await verifySettingsWindow({env,openBrowser});
  }
  else if(modes[0]==='--connections'){
    const {verifyConnections}=await import('./verify-connections.mjs');
    await verifyConnections({home,call,openBrowser,settingsApi,
      async project(root){
        const account=await call('project.list');contextId=account.contextId;
        ({id:projectId}=await call('project.add',{name:'Daylist',root}));
        return {profileId:account.profileId,projectId};
      },
      async reconnect(pairing){
        launcher.kill('SIGTERM');await closed;
        await launch(pairing);({contextId}=await call('project.list'));
        return {origin,key};
      }});
  }
  else if(modes[0]==='--onboarding'){
    const {verifyOnboarding}=await import('./verify-onboarding.mjs');
    await verifyOnboarding({assignment,call,project:()=>projectId,origin,key,openBrowser,settingsApi,source:onboardingFixture.pairing.source});
  }
  else if(modes[0]==='--paths'){
    const {verifyPaths}=await import('./verify-snapshot-paths.mjs');
    await verifyPaths({assignment,call,project:()=>projectId,origin,key,openBrowser,env});
  }
  else if(modes[0]==='--commands'){
    const {verifyCommands}=await import('./verify-command-selection.mjs');
    await verifyCommands({assignment,call,project:()=>projectId,origin,key,openBrowser,env});
  }
  else if(modes[0]==='--recovery'){
    const {verifyRecovery}=await import('./verify-recovery.mjs');
    await verifyRecovery({origin,key,openBrowser});
  }
  else if(modes[0]==='--observations'){
    const {verifyObservations}=await import('./verify-observations.mjs');
    ({contextId}=await call('project.list'));
    ({id:projectId}=await call('project.add',{name:'Daylist',root:mkdtempSync(join(home,'observations-'))}));
    await verifyObservations({env,origin,key,projectId,call,openBrowser});
  }
  else if(modes[0]==='--records'){
    const {verifyDirectRecords}=await import('./verify-direct-records.mjs');
    ({contextId}=await call('project.list'));
    ({id:projectId}=await call('project.add',{name:'Daylist'}));
    await verifyDirectRecords({env,origin,key,openBrowser});
  }
  else if(modes[0]==='--sources'){
    const {verifySources}=await import('./verify-sources.mjs');
    await verifySources({env,origin,key,call,assignment,project:()=>projectId,settingsApi,openBrowser});
  }
  else if(modes[0]==='--focus'){
    const {verifyFocusedQuestions}=await import('./verify-focus.mjs');
    const {scope}=await assignment();
    await verifyFocusedQuestions({scope,projectId,origin,key,call,openBrowser,localCodeRoute});
  }
  else if(modes[0]==='--routing')await routingExercise();
  else if(modes[0]==='--audio-review'){
    const {verifyVoiceReview}=await import('./verify-voice-review.mjs');
    await verifyVoiceReview({origin,key,settingsApi,openBrowser});
  }
  else if(modes[0]==='--review'){
    const {verifyInputs}=await import('./verify-reviewed-inputs.mjs');
    await verifyInputs({assignment,origin,key,project:()=>projectId,openBrowser,call,env,localCodeRoute});
  }
  else if(modes[0]==='--studio')await studioExercise();
  else if(modes[0]==='--research')await evidenceExercise();
  else if(modes[0]==='--types')await typeExercise();
  else if(modes[0]==='--links')await linkExercise();
  else if(modes[0]==='--handoff')await handoffExercise();
  else if(modes[0]==='--signals'){
    const {verifyIncidentTrends}=await import('./verify-incident-trends.mjs');
    ({contextId}=await call('project.list'));
    ({id:projectId}=await call('project.add',{name:'Daylist',root:mkdtempSync(join(home,'incident-'))}));
    await verifyIncidentTrends({env,projectId,origin,key,call,settingsApi,openBrowser});
  }
  else if(modes[0]==='--guidance'){
    const {verifyPrivateGuidance}=await import('./verify-private-guidance.mjs');
    await verifyPrivateGuidance({assignment,call,project:()=>projectId,origin,key,openBrowser,env});
  }
  else if(modes[0]==='--learning')await learningExercise();
  else if(modes[0]==='--continuity')await continuityExercise();
  else if(modes.length)await browserExercise(route);
  else await exercise();
}catch(error){
  // An exception during navigation can otherwise include the temporary session key.
  console.error(String(error.stack??error).replaceAll(key??'#key=','#redacted'));
  process.exitCode=1;
}finally{
  try{await browser?.close();await onboardingFixture?.close()}
  finally{
    if(launcher?.exitCode===null)launcher.kill('SIGTERM');
    if(closed)await closed;
    rmSync(home,{recursive:true,force:true});
  }
}
