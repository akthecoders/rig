// A disposable project in the real local Rig daemon. No outside service, checkout,
// credential or provider. Only the fixed, reviewed fixture cases below can run.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';

const fixture=new URL('../fixtures/todo/',import.meta.url);
const read=name=>readFileSync(new URL(name,fixture),'utf8');
const before=[read('cases/baseline-list.js'),read('cases/baseline-summary.js')];
const first=[read('cases/candidate-list.js'),read('summary.js')];
const fixed=[read('list.js'),read('summary.js')];
const home=mkdtempSync(join(realpathSync(tmpdir()),'rig-todo-'));
const env={HOME:home,HARNESS_HOME:join(home,'rig'),TMPDIR:home,LANG:'C',npm_config_offline:'true',
  PATH:dirname(process.execPath)+':'+process.env.PATH};
let launcher,closed,browser,projectId,contextId,origin,key;

async function launch(){
  launcher=spawn('./install',['--local','--no-voice','--no-open'],{
    cwd:new URL('../',import.meta.url),env,stdio:['ignore','pipe','pipe'],timeout:90000});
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
async function call(op,data={}){
  const response=await fetch(origin+'/api/workspace',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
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
  return {scope,edit:{...scope,expectedTaskRevision:String(taskRevision)},requirementFileId:goal.brief.fileId,fileIds};
}

async function review({scope,edit,fileIds,requirementFileId}){
  const input={...edit,fileIds,requirementFileId};
  const {basis,modelRequest,files}=await call('delivery.changeOpen',input);
  assert.deepEqual(files.map(f=>f.text),before);
  assert.deepEqual(JSON.parse(modelRequest.context).targets.map(t=>t.text),before);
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
async function record(target,fileId,revision,stage,expectedFailures){
  const independent=['withheld','retest'].includes(stage);
  const {raw,checkDigest}=runCase(revision,independent,expectedFailures);
  const selection={stage,checkDigest,checkId:independent?'negative-case':'unit',observedAt:Date.now(),
    receiptId:revision+'-'+stage,observer:independent?'fixture-independent':'fixture-visible'};
  if(stage==='withheld'&&expectedFailures)selection.diagnostic={fileId,line:2,message:'Pinned tasks must remain after clearing.'};
  const input={...target,selection,raw};
  if(stage==='baseline'){
    await assert.rejects(call('delivery.tapPreview',{...input,raw:raw.split('# duration_ms')[0]}),/delivery.tapPreview/);
  }
  const preview=await call('delivery.tapPreview',input);
  const total=independent?2:3;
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
  return input;
}

async function exercise(){
  const assignmentData=await assignment();
  const {scope,fileIds}=assignmentData;
  const target=await review(assignmentData);
  await checkBundle(scope,fileIds,target.deliveryId,first);
  await record(target,fileIds[0],'baseline','baseline',2);
  await record(target,fileIds[0],'candidate','candidate',0);
  await record(target,fileIds[0],'candidate','withheld',2);
  const failed=await call('delivery.assessChecks',target);
  assert.equal(failed.status,'blocked');
  assert.ok(failed.observations.some(row=>row.stage==='withheld'&&row.outcome==='failed'&&row.diagnostic?.fileId===fileIds[0]));
  const repair={...target,assessmentDigest:failed.assessmentDigest,receiptId:'candidate-withheld',text:fixed[0]};
  const preview=await call('delivery.repairPreview',repair);
  assert.ok(!preview.modelRequest,'Withheld failure details must stay out of the Code model request.');
  const successor=await call('delivery.repairSave',{...repair,previewDigest:preview.previewDigest});
  assert.equal(successor.verification,'retest_required');
  await checkBundle(scope,fileIds,successor.deliveryId,fixed);
  const revised={...target,deliveryId:successor.deliveryId,expectedRevision:successor.revision,previousDeliveryId:target.deliveryId,
    evidenceFileIds:[...target.evidenceFileIds]};
  console.log('Rig · Blocked first fix. Saved a reviewed successor that also preserves pins.');
  await record(revised,fileIds[0],'repair','candidate',0);
  await record(revised,fileIds[0],'repair','withheld',0);
  const pending=await call('delivery.assessChecks',revised);
  assert.equal(pending.status,'blocked');
  const last=await record(revised,fileIds[0],'repair','retest',0);
  const result=await call('delivery.assessChecks',revised);
  assert.equal(result.status,'reported_repair_for_review',JSON.stringify(result.gaps));
  assert.equal(result.executionAllowed,false);
  assert.equal(result.applicationAllowed,false);
  console.log('Rig · '+result.status+' · '+result.observations.length+' observations, no checkout execution or application.');
  return {...assignmentData,revised,last};
}

// Optional browser pass, using a fresh task and actual UI (no mocked RPC).
async function browserExercise(){
  const {chromium}=createRequire(process.env.RIG_PLAYWRIGHT?realpathSync(process.env.RIG_PLAYWRIGHT):import.meta.url)('playwright');
  browser=await chromium.launch({headless:true,channel:'chrome',env,
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  const context=await browser.newContext({serviceWorkers:'block',permissions:[]});
  await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    const allowed=url.origin===origin||['index.html','list.js','summary.js','app.js'].some(name=>url.href===new URL(name,fixture).href);
    return allowed?route.continue():route.abort();
  });
  const page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.name));
  page.setDefaultTimeout(5000);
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
  const {fileIds,scope,requirementFileId}=await assignment();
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
    await submit('change-open');
    for(let slot=0;slot<2;slot++){
      const editor=field('change-preview','slot'+slot);
      const index=before.indexOf(await editor.inputValue());
      assert.ok(index>=0);
      await editor.fill(first[index]);
    }
    await submit('change-preview');
    await act('change-save');
    await form('delivery-save').waitFor();
    assert.equal(await form('delivery-save').locator('[name=fileIds]:checked').count(),2);
    for(const [fieldName,value] of Object.entries({repository:'fictional/daylist',base:'main',head:'todo-17',
      summary:'Limit clearing to one list',title:'Protect other lists',body:'Scope cleared tasks',rollback:'Restore previous version'}))
      await field('delivery-save',fieldName).fill(value);
    await submit('delivery-save');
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
    assert.deepEqual(errors,[]);
    console.log('Chrome · Rig Delivery opened two files, saved both edits, prepared a bundle and imported the reviewed test receipt.');
  }catch(error){
    console.error('Delivery status:',await page.locator('.ad-banner').first().textContent({timeout:400}).catch(()=>'Unavailable'));
    throw error;
  }
}
try{
  await launch();
  if(process.argv.includes('--browser'))await browserExercise();
  else await exercise();
}catch(error){
  // An exception during navigation can otherwise include the temporary session key.
  console.error(String(error.stack??error).replaceAll(key??'#key=','#redacted'));
  process.exitCode=1;
}finally{
  try{await browser?.close();}
  finally{
    if(launcher?.exitCode===null)launcher.kill('SIGTERM');
    if(closed)await closed;
    rmSync(home,{recursive:true,force:true});
  }
}
