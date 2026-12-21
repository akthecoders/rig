import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync,symlinkSync,linkSync,mkdirSync,existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {sampleEvents} from '../fixtures/events.ts';
import {join} from 'node:path';
import {newRegistry} from '../src/registry.ts';
import {newWorkspace} from '../src/rpc.ts';
import {digest} from '../src/contracts.ts';
import type {Data} from '../src/contracts.ts';

async function setup(t:TestContext){
  const dir=mkdtempSync('/tmp/rig-adaptive-');
  const store=newRegistry(join(dir,'workspace.sqlite'),'fixture');
  let dispatch=newWorkspace(store,dir);
  t.after(()=>{dispatch.close();store.close();rmSync(dir,{recursive:true,force:true})});
  const send=(operation:string,input:Data={},projectId?:string,requestId:string=randomUUID())=>
    dispatch({version:2,operation,input,projectId,requestId});
  let account=await send('project.list');
  const projectId=store.add(dir,'Pine').id;
  const call=(op:string,args:Data={},req?:string)=>send(op,{contextId:account.contextId,...args},projectId,req);
  const item=await call('work.create',{kind:'feature',title:'Batch receipt import',reference:'IMP-837'});
  const {taskId,workItemId}=await call('task.create',{workItemId:item.workItemId,objective:'Support zip upload',target:'checkout',expectedRevision:'1'});
  const task={taskId,workItemId};
  const open=async()=>({...task,sessionId:(await call('session.open',task)).sessionId});
  const one=await open(),two=await open();
  async function restart(){
    dispatch.close();dispatch=newWorkspace(store,dir);
    account=await send('project.list');
    return account;
  }
  return {dir,call,send,task,one,two,projectId,store,restart,account};
}

test('home settings, exact session and draft badge survive restart without creating a session',async t=>{
  const {call,one,two,projectId,restart,task,account}=await setup(t);
  assert.deepEqual(account.home,{revision:'0',mode:'adaptive',panels:[]});
  const settings={preferred:true,mode:'command',panels:['reviews','health'],expectedRevision:'0'};
  const req=randomUUID();
  const saved=await call('home.save',settings,req);
  assert.equal(saved.projectId,projectId);
  assert.equal((await call('home.save',settings,req)).recovered,true);
  await assert.rejects(call('home.save',settings),{status:409});
  await assert.rejects(call('home.save',{...settings,panels:['<b>']}),{status:400});
  await call('work.saveDraft',{...one,draftId:randomUUID(),baseRevision:'0',expectedRevision:'0',patch:{nextStep:'Read contract'}});
  const ids=(await call('work.get',task)).sessions;
  assert.equal(ids.find((s:Data)=>s.sessionId===one.sessionId).hasDraft,true);
  assert.equal(ids.find((s:Data)=>s.sessionId===two.sessionId).hasDraft,false);
  assert.deepEqual((await restart()).home,saved);
  const snap=await call('session.resume',one);
  assert.equal(snap.checkpoint.sessions.length,2);
  assert.equal(snap.sessionId,one.sessionId);
  assert.equal(snap.checkpoint.drafts[0].body.nextStep,'Read contract');
  await assert.rejects(call('session.resume',{...two,sessionId:randomUUID()}),{status:404});
  await call('project.archive',{expectedRevision:'1',authority:'local'});
  assert.equal((await restart()).home.projectId,undefined);
});

test('private source snapshots, conflict review, stale writes and exact restore',async t=>{
  const {call,one,two,task,restart,projectId}=await setup(t);
  const text='export const cap = 1024;\r\n// café\r\n',edit=text.replace('1024','2048').slice(0,-2);
  for(const name of ['../host','/root/a','src/.env','key.pem','x:y','a\\b','src//q']){
    await assert.rejects(call('file.import',{...one,name,kind:'source',text}),{status:400});
  }
  const {fileId}=await call('file.import',{...one,name:'src/limit.ts',kind:'source',text});
  const ref={...one,fileId};
  const {baseDigest}=await call('file.open',ref);
  const update={...ref,baseDigest,expectedRevision:'0',expectedTaskRevision:'1',text:edit};
  await call('file.saveDraft',update);
  await assert.rejects(call('file.saveDraft',update),{status:409});
  assert.equal((await call('file.open',{...two,fileId})).text,text);
  const {diff,manifestDigest}=await call('file.diff',ref);
  assert.match(diff,/\+export const cap = 2048;\r\n/);
  assert.match(diff,/No newline at end of file/);
  await restart();
  const resumed=await call('session.resume',one);
  assert.equal(resumed.files[0].changed,true);
  assert.equal((await call('work.get',task)).sessions.find((s:Data)=>s.sessionId===one.sessionId).hasDraft,true);
  assert.equal((await call('file.open',ref)).text,edit);
  assert.equal((await call('file.list',one)).manifestDigest,manifestDigest);
  await call('file.replace',{...two,fileId,expectedRevision:'1',baseDigest,text:'external change'});
  const changed=await call('file.open',ref);
  assert.equal(changed.conflict,true);
  assert.equal(changed.base,'external change');
  assert.equal(changed.originalBase,text);
  assert.notEqual((await call('file.diff',ref)).manifestDigest,manifestDigest);
  const next={...update,baseDigest:changed.baseDigest,expectedRevision:'1'};
  await assert.rejects(call('file.saveDraft',next),{status:409});
  await call('file.saveDraft',{...next,rebase:true});
  assert.equal((await call('file.open',ref)).conflict,false);
  await call('file.discardDraft',{...ref,expectedRevision:'2',baseDigest:changed.baseDigest});
  await assert.rejects(call('file.saveDraft',{...next,expectedRevision:'0'}),{status:409});
  assert.equal((await call('file.open',ref)).hasDraft,false);
  await call('file.remove',{...ref,expectedRevision:'2',baseDigest:changed.baseDigest});
  assert.equal((await call('file.list',one)).files.length,0);
  assert.ok(projectId);
});

async function runPlan(call:(op:string,args:Data)=>Promise<Data>,scope:Data,purpose:string,input:Data={}){
  const plan=await call('assistant.prepare',{...scope,purpose,expectedTaskRevision:'1',...input});
  const {planId,planDigest}=plan;
  const {investigationId}=await call('investigation.start',{...scope,planId,planDigest});
  await assert.rejects(call('investigation.start',{...scope,planId,planDigest}),{status:409});
  for(let i=0;i<200;i++){
    const state=await call('investigation.get',{...scope,investigationId});
    if(state.status!=='running'){
      assert.equal(state.status,'complete',JSON.stringify(state.steps));
      assert.equal(state.calls,plan.steps.length);
      return call('assistant.card',{...scope,investigationId});
    }
    await new Promise(r=>setTimeout(r,15));
  }
  throw Error('No investigation result.');
}

test('unfamiliar non-lab task uses only chosen inputs and consumes exact reviewed wording once',async t=>{
  const {call,one,two,task,restart}=await setup(t);
  const ids=[];
  for(const [kind,name,text] of [
    ['ticket','ops/brief.txt','Allow shipArchive() to accept a payload up to 7 MB'],
    ['contract','public/spec.txt','Maximum payload 2 MiB'],
    ['source','src/archive.ts','function sendBatch(){\n  return shipArchive()\n}\n'],
    ['test','verify/limit.ts','test("oversize", () => expect(reject))'],
    ['ci','release/check.txt','Failed build at commit 76ab83d'],
    ['decision','design/hidden.txt','excluded-marker']
  ])ids.push((await call('file.import',{...one,kind,name,text})).fileId);
  const input={...one,purpose:'design',expectedTaskRevision:'1'};
  await assert.rejects(call('assistant.prepare',{...input,transport:'mixed'}),{status:404});
  await assert.rejects(call('assistant.prepare',{...input,fileIds:[ids[0],ids[0]]}),{status:400});
  const plan=await call('assistant.prepare',input);
  const {planId,planDigest}=plan;
  await assert.rejects(call('investigation.start',{...two,planId,planDigest}),{status:404});
  const start=await call('investigation.start',{...one,planId,planDigest});
  await call('investigation.cancel',{...one,investigationId:start.investigationId});
  await assert.rejects(call('assistant.card',{...one,investigationId:start.investigationId}));
  const card=await runPlan(call,one,'design',{fileIds:ids.slice(0,-1)});
  assert.match(card.text,/7000000 bytes.*exceeds.*2097152 bytes/);
  assert.match(card.text,/sendBatch/);
  assert.doesNotMatch(JSON.stringify(card),/excluded-marker/);
  assert.ok(card.citations.length>=3);
  const apply=(c:Data,scope=one,rid?:string)=>call('document.create',{...scope,expectedRevision:'0',previewId:c.previewId,previewDigest:c.previewDigest},rid);
  await assert.rejects(apply(card,two),{status:409});
  const base=await call('file.open',{...one,fileId:ids[1]});
  await call('file.replace',{...two,fileId:ids[1],baseDigest:base.baseDigest,expectedRevision:'1',text:'Maximum payload 12 MB'});
  await assert.rejects(apply(card));
  const current=await runPlan(call,one,'review');
  assert.match(current.text,/fits within/);
  const rid=randomUUID(),saved=await apply(current,one,rid);
  assert.equal((await apply(current,one,rid)).documentId,saved.documentId);
  await assert.rejects(apply(current),{status:409});
  await restart();
  const doc=await call('document.get',{...one,documentId:saved.documentId});
  assert.deepEqual(doc.blocks.map((b:Data)=>b.text),current.blocks.map((b:Data)=>b.text));
  assert.ok(doc.sources.length>0&&doc.sources.every((s:Data)=>s.routeId==='snapshot.v1'));
  await assert.rejects(call('evidence.read',{evidenceId:doc.sources[0].evidenceId,routeId:'snapshot.v1'}));
  const {workItemId}=await call('work.create',{kind:'feature',title:'Reuse dispatch finding'});
  const {taskId}=await call('task.create',{workItemId,objective:'Compare limits',target:'checkout',expectedRevision:'1'});
  const next={workItemId,taskId,sessionId:(await call('session.open',{workItemId,taskId})).sessionId};
  const list=await call('finding.list',next);
  assert.equal(list.findings[0].findingId,saved.documentId);
  const related=await runPlan(call,next,'feature',{findingId:saved.documentId,fileIds:[]});
  assert.ok(related.sources.some((s:Data)=>s.routeId==='finding.v1'));
  const ref={...one,fileId:ids[1]},entry=await call('file.open',ref);
  await call('file.replace',{...ref,expectedRevision:entry.revision,baseDigest:entry.baseDigest,text:'New contract'});
  assert.equal((await call('finding.list',next)).findings.length,0);
  await assert.rejects(apply(related,next));
  const stale=await call('document.get',{...one,documentId:saved.documentId});
  assert.equal(stale.sourcesCurrent,false);
  const updated=await call('file.open',ref);
  await call('file.remove',{...ref,expectedRevision:updated.revision,baseDigest:updated.baseDigest});
  await assert.rejects(call('document.get',{...one,documentId:saved.documentId}));
  assert.equal((await call('document.list',one)).documents.length,0);
  assert.equal((await call('work.get',task)).sessions.length,2);
});

test('custom incident uses synthetic transports with grant checks and an explicit log gap',async t=>{
  const {send,account}=await setup(t);
  const {projectId,items}=await send('lab.seed',{contextId:account.contextId});
  const call=(op:string,args:Data)=>send(op,{contextId:account.contextId,...args},projectId);
  const {taskId,workItemId}=items[1],task={taskId,workItemId};
  const scope={...task,sessionId:(await call('session.open',task)).sessionId};
  for(const [kind,text] of [['pager','11:48 alert on edge queue'],['release','11:43 deployed build r7'],['metrics','11:49 p95 latency 650 ms'],['directory','On call jo@example.invalid']]){
    await call('file.import',{...scope,kind,name:kind+'.txt',text});
  }
  const preview=await runPlan(call,scope,'incident',{transport:'mixed'});
  assert.match(preview.text,/650 ms/);
  assert.match(preview.text,/jo@example.invalid/);
  assert.match(preview.text,/log/i);
  await call('lab.access',{expectedRevision:'1',enabled:false});
  await assert.rejects(call('document.create',{...scope,previewId:preview.previewId,previewDigest:preview.previewDigest,expectedRevision:'0'}));
  await assert.rejects(call('file.list',scope));
});

test('learning counts distinct tasks across days only with consent and keeps schedules private',async t=>{
  const {call,one,two,restart,store}=await setup(t);
  let now=new Date(2026,11,12,10,5).valueOf();
  t.mock.method(Date,'now',()=>now);
  const change=(operation:string,revision:string,a:Data={})=>call(operation,{expectedRevision:revision,...a});
  const choice=(scope:Data,revision:string)=>change('preference.observe',revision,{...scope,expectedTaskRevision:'1',style:'expanded'});
  await assert.rejects(choice(one,'0'));
  const schedule={hour:10,quietStart:22,quietEnd:8,onCall:true};
  let data=await change('preference.configure','0',{learning:true,schedule});
  assert.equal(data.reminder.count,1);
  data=await choice(one,data.revision);
  data=await choice(two,data.revision);
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM private_choices').get()?.n,1);
  for(let i=1;i<=2;i++){
    const {workItemId}=await call('work.create',{kind:'feature',title:'Other task '+i});
    const {taskId}=await call('task.create',{workItemId,objective:'Plan a review',target:'checkout',expectedRevision:'1'});
    const {sessionId}=await call('session.open',{taskId,workItemId});
    assert.equal(data.suggestion,undefined);
    if(i===2)now+=86400000;
    data=await choice({taskId,sessionId,workItemId},data.revision);
  }
  assert.match(data.suggestion.reason,/3 of 3/);
  assert.equal(data.style,'default');
  data=await change('preference.dismiss',data.revision);
  assert.equal(data.suggestion,undefined);
  data=await change('assistant.keep',data.revision,{...one,style:'compact',expectedTaskRevision:'1'});
  await restart();
  assert.equal((await call('preference.list')).style,'compact');
  data=await change('preference.configure',data.revision,{learning:false,schedule:null});
  assert.equal(data.reminder,undefined);
  assert.equal(data.style,'compact');
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM private_choices').get()?.n,0);
  now+=31*86400000;
  assert.equal((await call('preference.list')).style,'default');
  data=await change('preference.forget',data.revision,{what:'all'});
  await assert.rejects(choice(two,data.revision));
  await assert.rejects(change('preference.configure','0',{learning:true}));
});

test('guide navigation is limited to known visible task routes and deeply scoped requests',async t=>{
  if(process.platform!=='darwin'){t.skip('Mac-only navigation');return}
  const {call,one}=await setup(t);
  const args={...one,mode:'guide',target:'documents',windowId:randomUUID(),grantId:randomUUID(),generation:1,expectedTaskRevision:'1'};
  assert.equal((await call('guide.authorize',args)).allowed,true);
  for(const override of [{target:'approve'},{target:'signals'},{sessionId:randomUUID()},{mode:'save'},{expectedTaskRevision:'2'}])
    await assert.rejects(call('guide.authorize',{...args,...override}));
});

test('linked implementation reviews expire on changed feedback and cannot count telemetry as a passing test',async t=>{
  const {call,one,restart}=await setup(t);
  const attach=async(kind:string,name:string,text:string)=>(await call('file.import',{...one,kind,name,text})).fileId;
  const fileId=await attach('source','src/archive.ts','export const maxFiles=2;');
  const ticketFileId=await attach('ticket','upload.txt','Support up to seven files.');
  const other=await attach('ticket','queue.txt','Support ten concurrent writes.');
  const card=await runPlan(call,one,'design',{fileIds:[ticketFileId,fileId]});
  let view=await call('journey.start',{...one,ticketFileId,kind:'feature',expectedRevision:'0',expectedTaskRevision:'1'});
  const stage=(name:string)=>view.stages.find((s:Data)=>s.stage===name);
  const act=async(operation:string,fields:Data)=>{
    view=await call('journey.'+operation,{...one,expectedRevision:view.revision,...fields});
  };
  const submit=(stage:string,fields:Data={})=>act('submit',{stage,text:'Review the upload boundary.',...fields});
  const accept=(name:string,token=stage(name).reviewToken)=>act('review',{stage:name,decision:'accept',reviewToken:token,note:'Reviewed this revision.'});
  await accept('ticket');await submit('questions');await accept('questions');
  await submit('evidence',{investigationId:card.cardId,fileIds:[ticketFileId,fileId]});
  await accept('evidence');await submit('design');await accept('design');
  const title='Batch size',text='Raise the maximum to seven.';
  const {documentId}=await call('document.create',{...one,title,expectedRevision:'0'});
  const doc={...one,documentId};
  const draft=await call('document.saveDraft',{...doc,title,baseRevision:'1',expectedRevision:'0',blocks:[{type:'paragraph',text}]});
  const {revision}=await call('document.save',{...doc,expectedRevision:'1',draftId:draft.draftId,draftRevision:draft.revision});
  const {blocks}=await call('document.get',doc);
  const {threadId}=await call('thread.create',{...doc,expectedRevision:revision,expectedThreadRevision:'0',
    anchor:{blockId:blocks[0].id,from:0,to:text.length,quote:text},message:'Check empty input.'});
  const design={version:1,documentId,revision,blockIds:[blocks[0].id],threads:[{threadId,revision:'1'}]};
  const revise=async(message:string)=>{
    const reply=await call('thread.reply',{...doc,threadId,expectedThreadRevision:design.threads[0].revision,expectedRevision:revision,message});
    design.threads[0].revision=reply.threadRevision;
  };
  async function change(requirementFileId:string){
    const input={...one,expectedTaskRevision:'1',fileIds:[fileId],requirementFileId,design};
    const {basis}=await call('delivery.changeOpen',input);
    const updated={...input,basis,edits:[{fileId,text:'export const maxFiles=7;'}]};
    const {previewDigest}=await call('delivery.changePreview',updated);
    await call('delivery.changeSave',{...updated,previewDigest});
  }
  const submitFiles=()=>submit('implementation',{fileIds:[fileId]});
  await change(other);
  await assert.rejects(submitFiles(),{status:409});
  await change(ticketFileId);await submitFiles();
  const original=stage('implementation').reviewToken;
  assert.ok(original);
  await revise('Also cover the old maximum.');
  await assert.rejects(accept('implementation',original),{status:409});
  await assert.rejects(submitFiles(),{status:409});
  await change(ticketFileId);await submitFiles();await accept('implementation');
  const approval=stage('implementation').approvalDigest;
  assert.ok(approval);
  const metric=await attach('metrics','queue.json','Queue below alert threshold.');
  const log=await attach('logs','metric.json',JSON.stringify({version:1,kind:'logs',at:'2026-12-21T12:01:00Z',
    pattern:'error',count:0,windowSeconds:60}));
  const testFile=await attach('test','src/upload.test.ts','assert.equal(maxFiles,7);');
  const blank=await attach('ci','empty.txt','  \n');
  for(const fileIds of [[metric],[log],[testFile],[blank],[testFile,metric]]){
    await submit('testing',{fileIds,verdict:'passed'});
    assert.equal(stage('testing').testingEvidence.status,'incomplete');
    await assert.rejects(accept('testing'),{status:409});
  }
  const results=await attach('ci','results.txt','The engineer ran the empty, seven and eight file tests. All three passed.');
  await submit('testing',{fileIds:[results,metric],verdict:'passed'});
  assert.equal(stage('testing').testingEvidence.status,'manual');
  await accept('testing');
  await restart();
  view=await call('journey.get',one);
  assert.equal(stage('implementation').approvalDigest,approval);
  await revise('Explain whether partial uploads count.');
  view=await call('journey.get',one);
  assert.equal(view.currentStage,'implementation');
  assert.equal(stage('implementation').status,'stale');
  assert.equal(stage('implementation').reviewToken,undefined);
  assert.equal(stage('implementation').approvalDigest,undefined);
  assert.equal(stage('testing').approvalDigest,undefined);
  await assert.rejects(submit('testing',{fileIds:[results],verdict:'passed'}),{status:409});
});

test('scoped feed prepares a PRD and a diagnosis before opening, fences reviews and deduplicates after restart',async t=>{
  const {call,send,one,account,store,restart}=await setup(t);
  let events=sampleEvents,reads=0;
  const feed=createServer((req,res)=>{
    assert.equal(req.headers.authorization,'Bearer synthetic');
    assert.equal(req.url,'/rig/v1/events');
    reads++;
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({version:1,events}));
  });
  feed.listen(0,'127.0.0.1');await once(feed,'listening');t.after(()=>{feed.close()});
  const address=feed.address();assert.ok(address&&typeof address!=='string');
  const config={url:'http://127.0.0.1:'+address.port+'/rig/v1/events',token:'synthetic',interval:5};
  let contextId=account.contextId;
  const status=()=>send('feed.status',{contextId});
  await assert.rejects(call('feed.start',{config:{...config,url:'https://example.invalid/private'}}));
  async function receive(){
    const n=reads;
    await call('feed.start',{config});
    for(let i=0;i<100&&reads===n;i++)await new Promise(r=>setTimeout(r,10));
    assert.ok(reads>n);
    for(let i=0;i<100;i++){
      const result=await status();
      if(!result.running||result.processed===2)return result;
      await new Promise(r=>setTimeout(r,10));
    }
    return status();
  }
  const first=await receive();
  assert.equal(first.processed,2,JSON.stringify(first));
  await send('feed.stop',{contextId});
  const ids=()=>store.db.prepare('SELECT task_id taskId,work_item_id workItemId,session_id sessionId FROM incoming_receipts ORDER BY rowid').all();
  const [prd,page]=ids();
  const unreviewed=async()=>(await call('inbox.list',{state:'unreviewed'})).items.map((row:Data)=>row.taskId);
  assert.deepEqual((await unreviewed()).sort(),[prd.taskId,page.taskId].sort());
  const original=await call('work.get',{workItemId:prd.workItemId,taskId:prd.taskId});
  assert.equal(original.checkpointRevision,'0');
  await call('work.review',{...prd,reviewToken:original.reviewToken});
  assert.deepEqual(await unreviewed(),[page.taskId]);
  assert.equal((await call('file.list',one)).files.length,0);
  const incident=await call('journey.get',page);
  assert.match(incident.stages[1].analysis.text,/1800/);
  assert.ok(!incident.stages[1].reviewToken);
  assert.equal((await call('work.get',{workItemId:page.workItemId,taskId:page.taskId})).incoming.sessionId,page.sessionId);
  const request=await call('journey.get',prd);
  assert.match(request.stages[2].analysis.text,/8 MiB/i);
  const files=(await call('file.list',prd)).files as Data[];
  assert.equal(files.length,4);
  const source=files.find(f=>f.kind==='source')!;
  await assert.rejects(call('file.open',{...page,fileId:source.fileId}));
  let view=request;
  const action=(operation:string,input:Data)=>call('journey.'+operation,{...prd,expectedRevision:view.revision,...input});
  const accept=async(stage:string)=>{
    assert.equal(view.currentStage,stage);
    const row=view.stages.find((s:Data)=>s.stage===stage);
    assert.ok(row.reviewToken);
    view=await action('review',{stage,decision:'accept',reviewToken:row.reviewToken,note:'Reviewed in the fictional exercise.'});
  };
  const draft=async(stage:string,args:Data={})=>{view=await action('submit',{stage,text:'Review '+stage+' for RCPT-216',...args})};
  await assert.rejects(action('review',{stage:'ticket',decision:'accept',reviewToken:'bogus'}));
  await accept('ticket');await accept('questions');await accept('evidence');
  await draft('design');await accept('design');
  const target={...prd,fileId:source.fileId,baseDigest:source.baseDigest,expectedTaskRevision:'1'};
  await call('file.saveDraft',{...target,expectedRevision:'0',text:'export const maxReceiptBytes = 8 * 1024 * 1024;'});
  await draft('implementation',{fileIds:[source.fileId]});await accept('implementation');
  await draft('testing',{verdict:'not_run',fileIds:[source.fileId]});
  await assert.rejects(accept('testing'),{status:409});
  const ci=await call('file.import',{...prd,kind:'ci',name:'ci.txt',text:'Synthetic results. Checked the 8 MiB boundary and one byte above. Passed.'});
  await draft('testing',{verdict:'passed',fileIds:[ci.fileId]});
  const testing=()=>view.stages.find((r:Data)=>r.stage==='testing');
  assert.equal(testing().testingEvidence.status,'manual');
  const ticketId=files.find(f=>f.kind==='ticket')!.fileId;
  const proposal=await call('delivery.prepare',{...prd,expectedTaskRevision:'1',repository:'receipts/editor',base:'main',head:'upload/size',
    fileIds:[source.fileId],plan:{requirementFileId:ticketId,summary:'Raise the limit',risks:['Large files'],checks:['unit']},
    critique:{findings:[],openQuestions:[]},pr:{title:'Receipt limit',body:'Update the cap',rollback:'Restore the original cap'}});
  const key={...prd,deliveryId:proposal.deliveryId,expectedTaskRevision:'1',expectedRevision:proposal.revision};
  const policy={toolchain:'node',checks:['unit'],withheld:['negative-case'],maxSteps:3,maxSeconds:60,maxOutputBytes:16384};
  const evidenceFileIds:string[]=[];
  const assess=()=>call('delivery.assessChecks',{...key,policy,evidenceFileIds});
  const storeReport=async({checks,...target}:Data,failed:boolean,label:string)=>{
    const checkId=checks[0],observer=target.stage==='withheld'?'independent':'author';
    const report={...target,observer,checks:[{receiptId:label,checkId,checkDigest:digest(checkId),observedAt:Date.now(),
      outcome:failed?'failed':'passed'}]};
    return (await call('file.import',{...prd,kind:'ci',name:label+'.json',text:JSON.stringify(report)})).fileId;
  };
  const initialReports=(await assess()).reportTargets;
  const failed=await storeReport(initialReports[1],true,'prior-failure');
  for(const r of initialReports)evidenceFileIds.push(await storeReport(r,r.stage==='baseline','result-'+r.stage));
  await draft('testing',{verdict:'passed',fileIds:[failed]});
  assert.equal(testing().testingEvidence.status,'conflict');
  await assert.rejects(accept('testing'),{status:409});
  const submitReport=()=>draft('testing',{verdict:'passed',fileIds:[evidenceFileIds[1]]});
  await submitReport();
  assert.equal(testing().testingEvidence.status,'incomplete');
  await assert.rejects(accept('testing'),{status:409});
  await call('delivery.review',{...key,reviewDigest:proposal.reviewDigest,checkReview:(await assess()).checkReview});
  const pendingEvidence=(await call('journey.get',prd)).stages.find((s:Data)=>s.stage==='testing');
  assert.equal(pendingEvidence.testingEvidence.status,'incomplete');
  assert.ok(pendingEvidence.blockers.length);
  await assert.rejects(accept('testing'),{status:409});
  await submitReport();
  assert.equal(testing().testingEvidence.status,'reported');
  assert.equal(testing().testingEvidence.pin,undefined);
  await accept('testing');
  const hidden=await call('file.open',{...prd,fileId:evidenceFileIds[2]});
  await call('file.remove',{...prd,fileId:hidden.fileId,baseDigest:hidden.baseDigest,expectedRevision:hidden.revision});
  assert.equal((await call('journey.get',prd)).stages.find((s:Data)=>s.stage==='testing').status,'stale');
  await draft('testing',{verdict:'passed',fileIds:[ci.fileId]});await accept('testing');
  const critique=await runPlan(call,prd,'review',{fileIds:[source.fileId,ci.fileId]});
  await draft('critique',{verdict:'passed',fileIds:[source.fileId],investigationId:critique.cardId});
  await accept('critique');await draft('handover');await accept('handover');
  assert.equal(view.currentStage,null);
  await call('file.saveDraft',{...target,expectedRevision:'1',text:'export const maxReceiptBytes = 9;'});
  assert.equal((await call('journey.get',prd)).currentStage,'implementation');
  ({contextId}=await restart());
  assert.equal((await receive()).processed,0);
  await send('feed.stop',{contextId});
  events=[{...sampleEvents[0],title:'Unexpected re-use'}];
  assert.ok((await receive()).lastError);
  assert.equal(ids().length,2);
});

test('private guide histories are session-bound, revised explicitly, forgotten and counted once per task',async t=>{
  const {one,two,call,store}=await setup(t);
  const step={target:'attached.logs',service:'media',level:'error',parameter:'service',expectedOutcome:'logs.matches.v1'};
  const item={name:'Compare logs',steps:[step],expectedTaskRevision:'1'};
  await call('preference.configure',{expectedRevision:'0',patternLearning:true});
  await assert.rejects(call('guide.template.save',{...one,...item,steps:[{...step,cookie:'no'}]}));
  const {templateId}=await call('guide.template.save',{...one,...item});
  const authorize=(revision:string,overrides:Record<string,unknown>={})=>call('guide.authorize',{...one,mode:'act',
    target:step.target,windowId:randomUUID(),grantId:randomUUID(),generation:1,expectedTaskRevision:'1',
    replay:{templateId,revision,position:0},...overrides});
  if(process.platform==='darwin'){
    assert.deepEqual((await authorize('1')).replay,{templateId,revision:'1',position:0});
    for(const change of [{...two},{mode:'guide'},{target:'attached.history'},{replay:{templateId,revision:'1',position:1}}])
      await assert.rejects(authorize('1',change));
  }
  const update={...item,templateId,expectedRevision:'1',steps:[{...step,expectedOutcome:'logs.empty.v2'}]};
  await assert.rejects(call('guide.template.save',{...two,...update}));
  const next=await call('guide.template.save',{...one,...update});
  assert.equal(next.history[0].steps[0].expectedOutcome,step.expectedOutcome);
  if(process.platform==='darwin'){
    await assert.rejects(authorize('1'));
    assert.equal((await authorize('2')).allowed,true);
  }
  await assert.rejects(call('guide.template.save',{...one,...update}));
  await call('guide.template.save',{...two,...item});
  const count=()=>store.db.prepare('SELECT count(*) n FROM private_patterns').get()?.n;
  assert.equal(count(),1);
  for(let i=0;i<2;i++){
    const {workItemId}=await call('work.create',{kind:'feature',title:'Inspect live delays '+i});
    const {taskId}=await call('task.create',{workItemId,expectedRevision:'1',target:'checkout',objective:'Compare logs'});
    const {sessionId}=await call('session.open',{workItemId,taskId});
    await call('guide.template.save',{workItemId,taskId,sessionId,...item});
  }
  const pref=await call('preference.list');
  assert.equal(pref.patterns[0].tasks,3);assert.equal(pref.style,'default');
  await call('preference.configure',{patternLearning:false,expectedRevision:pref.revision});
  assert.equal(count(),0);
  await call('guide.template.remove',{...one,templateId,expectedRevision:'2',expectedTaskRevision:'1'});
  if(process.platform==='darwin')await assert.rejects(authorize('2'));
  assert.equal(store.db.prepare('SELECT count(*) n FROM guide_template_history').get()?.n,0);
  assert.equal((await call('guide.template.list',two)).templates.length,1);
});

test('folder consent pins a session, root and bytes and never follows links',{skip:!existsSync('build/folder-helper.node')},async t=>{
  const {one,two,dir,call}=await setup(t);
  const path=join(dir,'app');
  mkdirSync(path);writeFileSync(join(path,'index.ts'),'export const id = 3;');
  writeFileSync(join(path,'secret.pem'),'synthetic');
  symlinkSync('index.ts',join(path,'alias.ts'));
  writeFileSync(join(path,'target.ts'),'dummy');
  linkSync(join(path,'target.ts'),join(path,'other.ts'));
  const {consentId}=await call('folder.prompt',one);
  const {grantId,rootDirectoryId}=await call('folder.grant',{...one,consentId});
  await assert.rejects(call('folder.grant',{...one,consentId}));
  const root={grantId,directoryId:rootDirectoryId};
  await assert.rejects(call('folder.list',{...two,...root}));
  const directoryId=(await call('folder.list',{...one,...root})).entries.find((e:Data)=>e.name==='app').entryId;
  const entries=async()=> (await call('folder.list',{...one,grantId,directoryId})).entries;
  const list=await entries();
  assert.deepEqual(list.map((e:Data)=>e.name),['index.ts']);
  const open=async(entryId:string)=>{const {version,previewId}=await call('folder.preview',{...one,grantId,entryId});return {...one,grantId,version,previewId,kind:'source'}};
  const stale=await open(list[0].entryId);
  writeFileSync(join(path,'index.ts'),'export const id = 4;');
  await assert.rejects(call('folder.import',stale));
  const {fileId}=await call('folder.import',await open((await entries())[0].entryId));
  assert.match((await call('file.open',{...one,fileId})).text,/4/);
  await call('folder.revoke',{...one,grantId});
  await assert.rejects(call('folder.list',{...one,...root}));
});

test('independent service reads yield scoped, auditable records without snapshot replays',async t=>{
  const {send,account}=await setup(t);
  const {projectId,items}=await send('lab.seed',{contextId:account.contextId});
  const call=(op:string,args:Data)=>send(op,{contextId:account.contextId,...args},projectId);
  const {taskId,workItemId}=items[1],task={taskId,workItemId};
  const scope={...task,sessionId:(await call('session.open',task)).sessionId};
  const card=await runPlan(call,scope,'incident',{transport:'mixed',serviceSet:'relay'});
  assert.ok(card.serviceRecords.length>1);
  assert.ok(card.serviceRecords.some((r:Data)=>r.text.includes('2400')));
  const ref=card.sources[0];
  assert.ok((await call('evidence.read',{evidenceId:ref.evidenceId,routeId:ref.routeId})).current);
  await call('lab.access',{expectedRevision:'1',enabled:false});
  await assert.rejects(call('assistant.card',{...scope,investigationId:card.cardId}));
});

test('next-step learning transfers an observed sequence to unfamiliar private work without copying its content',async t=>{
  const {call,store,one,two,restart,projectId}=await setup(t);
  let serial=0;
  const fresh=async(kind='local')=>{
    const {workItemId}=await call('work.create',{kind,title:'Synthetic capacity workshop '+(++serial)});
    const {taskId}=await call('task.create',{workItemId,target:'checkout',objective:'Set the attendance cap',expectedRevision:'1'});
    const {sessionId}=await call('session.open',{workItemId,taskId});
    return {workItemId,taskId,sessionId};
  };
  const count=()=>store.db.prepare('SELECT count(*) n FROM private_step_events').get()?.n;
  const hint=async(scope:Data)=>(await call('work.get',scope)).nextStepSuggestion;
  const start=async(scope:Data)=>{
    const rid=randomUUID(),input={...scope,kind:'decision',name:'seats-'+(++serial)+'.md',text:'Never copy this guest list'};
    const {fileId}=await call('file.import',input,rid);
    assert.equal((await call('file.import',input,rid)).recovered,true);
    const {goalId,revision}=await call('goal.open',{...scope,expectedTaskRevision:'1',outcome:'Check seats in venue '+serial});
    return {goalId,revision,fileId};
  };
  const finish=(scope:Data)=>call('document.create',{...scope,title:'Never copy these invitations',expectedRevision:'0'});
  await start(one);
  assert.equal(count(),0);
  let pref=await call('preference.configure',{expectedRevision:'0',nextStepLearning:true});
  assert.equal(pref.learning,false);
  assert.ok(pref.nextStepLearning);
  await start(one);await finish(one);
  await start(two);await finish(two);
  assert.equal(count(),6);
  const second=await fresh('design');
  await start(second);await finish(second);
  const target=await fresh();
  await start(target);
  assert.equal(await hint(target),undefined,'two sessions in one item count once');
  const third=await fresh('incident');
  const goal=await start(third);await finish(third);
  const found=await hint(target);
  assert.equal(found.support,3);
  assert.match(found.suggestion,/create a document/);
  assert.match(found.reason,/add a source.*set a goal.*3 of 3/);
  assert.doesNotMatch(JSON.stringify(found),/guest|seats|venue|invitation/i);
  assert.doesNotMatch(JSON.stringify(store.db.prepare('SELECT * FROM private_step_events').all()),/guest|seats|venue|invitation/i);
  const unrelated={...target,sessionId:(await call('session.open',{taskId:target.taskId,workItemId:target.workItemId})).sessionId};
  assert.equal(await hint(unrelated),undefined);
  assert.equal((await call('document.list',target)).documents.length,0);
  await restart();
  assert.deepEqual((await call('session.resume',target)).checkpoint.nextStepSuggestion,found);
  await call('goal.stop',{...third,goalId:goal.goalId,expectedRevision:goal.revision});
  assert.equal(await hint(target),undefined);
  await assert.rejects(call('preference.dismiss',{nextStepId:found.nextStepId,expectedRevision:pref.revision}),{status:409});
  const fourth=await fresh();
  await start(fourth);await finish(fourth);
  const next=await hint(target);
  assert.equal(next.support,3);
  pref=await call('preference.dismiss',{nextStepId:next.nextStepId,expectedRevision:pref.revision});
  assert.equal(await hint(target),undefined);
  assert.equal(pref.nextStepLearning,true);
  pref=await call('preference.forget',{what:'history',expectedRevision:pref.revision});
  assert.equal(count(),0);
  assert.equal(pref.nextStepLearning,true);
  assert.equal(store.db.prepare('SELECT count(*) n FROM private_step_hidden').get()?.n,0);
  const focus={projectId,...target};
  const ask=()=>call('assistant.route',{focus,text:'What do I usually do next?'});
  assert.match((await ask()).summary,/no current private/i);
  // Replay the same setup on the same task after clearing choices. The
  // alternative is a previously unseen order, with a different next action.
  for(let i=0;i<3;i++){
    const prior=await fresh();
    const {fileId}=await start(prior);
    const {baseDigest}=await call('file.open',{...prior,fileId});
    await call('file.saveDraft',{...prior,fileId,baseDigest,expectedRevision:'0',expectedTaskRevision:'1',text:'New summary'});
  }
  await start(target);
  const revised=await ask();
  assert.equal(revised.chat,'never');
  assert.match(revised.summary,/draft a file change next/);
  assert.doesNotMatch(revised.summary,/document|seats|guest/i);
  assert.match((await call('assistant.route',{text:'What do I usually do next?'})).summary,/Open a private task/);
  await call('preference.configure',{expectedRevision:pref.revision,nextStepLearning:false});
  assert.equal(count(),0);
  assert.ok(!(await call('preference.list')).nextStepLearning);
  assert.equal(store.db.prepare('SELECT count(*) n FROM private_step_consent WHERE project_id=?').get(projectId)?.n,0);
});

test('next-step learning respects counterexamples, expiry and distinct sessions',async t=>{
  const {call,store,one,restart}=await setup(t);
  await call('preference.configure',{expectedRevision:'0',nextStepLearning:true});
  const begin=(scope:Data)=>call('goal.open',{...scope,expectedTaskRevision:'1',outcome:'Compare supplier lead times'});
  const suggest=async()=>(await call('work.get',one)).nextStepSuggestion;
  await begin(one);
  for(let i=0;i<5;i++){
    const {workItemId}=await call('work.create',{kind:'local',title:'Vendor '+i});
    const {taskId}=await call('task.create',{workItemId,target:'checkout',objective:'Review the quote',expectedRevision:'1'});
    const {sessionId}=await call('session.open',{workItemId,taskId});
    const scope={workItemId,taskId,sessionId};
    await begin(scope);
    if(i<3)await call('document.create',{...scope,title:'Quote',expectedRevision:'0'});
    else await call('file.import',{...scope,kind:'contract',text:'Terms',name:'terms'+i+'.md'});
    if(i===3)assert.equal((await suggest()).compared,4);
  }
  assert.equal(await suggest(),undefined);
  store.db.prepare("UPDATE private_step_events SET observed=0 WHERE action='add a source'").run();
  assert.equal(await suggest(),undefined,'a session that ends here still counts');
  store.db.prepare('UPDATE private_step_events SET observed=0 WHERE task_id IN (SELECT task_id FROM private_step_events WHERE observed=0)').run();
  assert.equal((await suggest()).support,3);
  store.db.prepare('UPDATE private_step_events SET observed=?').run(Date.now()+3600000);
  assert.equal(await suggest(),undefined);
  await restart();
  assert.equal(store.db.prepare('SELECT count(*) n FROM private_step_events').get()?.n,0);
});

test('imported anchors stay separate from a shared count of log procedures across private sessions',async t=>{
  const {one,two,call,store}=await setup(t);
  await call('preference.configure',{expectedRevision:'0',patternLearning:true});
  const count=()=>store.db.prepare('SELECT count(*) AS total FROM private_patterns').get()?.total;
  const entry=await call('guide.template.save',{...one,expectedTaskRevision:'1',kind:'imported',name:'Check inventory details',
    steps:[{pageId:'inventory',role:'heading',fingerprint:'a'.repeat(64)}]});
  const create=(scope:Data)=>call('guide.template.save',{...scope,expectedTaskRevision:'1',name:'Compare logs',
    steps:[{target:'attached.logs',service:'media',level:'error',parameter:'service',expectedOutcome:'logs.matches.v1'}]});
  const remove=(scope:Data,templateId:string)=>call('guide.template.remove',{...scope,templateId,expectedRevision:'1',expectedTaskRevision:'1'});
  const first=await create(one),second=await create(two);
  assert.equal(count(),1);
  await remove(one,first.templateId);
  assert.equal(count(),1);
  await remove(two,second.templateId);
  assert.equal(count(),0);
  const saved=await call('guide.template.list',{...one,kind:'imported'});
  assert.equal(saved.templates[0].templateId,entry.templateId);
});

test('withdrawing a reviewed skill elsewhere removes the teaching session from private predictions',async t=>{
  const {call,one}=await setup(t);
  await call('preference.configure',{expectedRevision:'0',nextStepLearning:true});
  const create=async(i:number)=>{
    const {workItemId}=await call('work.create',{title:'Compare zones '+i,kind:'feature'});
    const {taskId}=await call('task.create',{workItemId,expectedRevision:'1',objective:'Compare zones',target:'checkout'});
    const {sessionId}=await call('session.open',{workItemId,taskId});
    const scope={workItemId,taskId,sessionId,expectedTaskRevision:'1'};
    const input={taskKind:'feature',facts:['selected'],controls:{query:'r1'},values:{region:'east'}};
    const lesson={title:'Compare regions '+i,intent:'Compare two regions',applicability:{taskKinds:['feature'],requires:['selected'],excludes:['restricted']},
      parameters:[{name:'region',type:'text'}],steps:[{action:'read',control:'query',controlRevision:'r1',parameterNames:['region'],
        instruction:'Read the authorized region',expectedOutcome:'rows'}],demonstration:input};
    const taught=await call('skill.teach',{...scope,lesson});
    if(i===4)return {workItemId,taskId,sessionId};
    return call('skill.review',{...scope,skillId:taught.skillId,expectedRevision:taught.revision,reviewDigest:taught.reviewDigest,cases:[
      {kind:'fresh',input:{...input,values:{region:'west'}},expected:'ready'},
      {kind:'negative',input:{...input,facts:[]},expected:'inactive'},
      {kind:'drift',input:{...input,controls:{query:'r2'}},expected:'paused'}]});
  };
  const origin=await create(1);await create(2);await create(3);
  const scope=await create(4);
  const hint=async()=>(await call('work.get',scope)).nextStepSuggestion;
  assert.equal((await hint()).support,3);
  const removed=await call('skill.withdraw',{...one,expectedTaskRevision:'1',skillId:origin.skillId,expectedRevision:origin.revision});
  assert.ok(removed.privateHintsChanged);
  assert.equal(await hint(),undefined);
});

test('personal evidence and workflow suggestions require three live approved journeys including sibling sources',async t=>{
  const {call,restart,store}=await setup(t);
  await call('preference.configure',{expectedRevision:'0',learning:true,patternLearning:true});
  async function incident(i:number){
    const event={...sampleEvents[1],title:'Bay '+i+' delay',reference:'BAY-'+i,id:'bay-'+i};
    await call('trigger.import',{event});
    const {workItemId,taskId}=(await call('work.list')).items.find((item:Data)=>item.reference===event.reference);
    const {incoming}=await call('work.get',{workItemId,taskId});
    const scope={workItemId,taskId,sessionId:incoming.sessionId};
    const accept=async()=>{
      let view=await call('journey.get',scope);
      for(const stage of ['ticket','diagnosis']){
        const row=view.stages.find((s:Data)=>s.stage===stage);
        assert.ok(row.reviewToken,JSON.stringify(view.stages.map((s:Data)=>[s.stage,s.status])));
        view=await call('journey.review',{...scope,stage,expectedRevision:view.revision,decision:'accept',
          reviewToken:row.reviewToken,note:'Reviewed the fictional observations.'});
      }
    };
    const read=()=>call('work.get',scope);
    const file=async(kind:string)=>{
      const {fileId}=(await call('file.list',scope)).files.find((s:Data)=>s.kind===kind);
      return call('file.open',{...scope,fileId});
    };
    return {scope,accept,read,file};
  }
  const tasks=await Promise.all([1,2,3,4].map(incident));
  const patterns=async()=>(await call('preference.list')).patterns;
  for(const item of tasks.slice(0,3))await item.accept();
  await restart();
  const suggested=async()=>(await tasks[3].read()).evidenceSuggestion;
  assert.deepEqual(await patterns(),[{patternId:'incident.compare-signals',tasks:3}]);
  assert.equal((await suggested()).tasks,3);
  await tasks[3].accept();
  assert.ok(!(await suggested()));
  const replace=async(i:number,kind:string)=>{
    const {fileId,baseDigest,revision}=await tasks[i].file(kind);
    await call('file.replace',{...tasks[i].scope,fileId,baseDigest,expectedRevision:revision,text:'New observation to review.'});
  };
  // An invalidated acceptance is neither a suppression nor a contribution.
  await replace(3,'logs');
  assert.equal((await suggested()).tasks,3);
  const {fileId,baseDigest}=await tasks[0].file('metrics');
  await call('file.saveDraft',{...tasks[0].scope,fileId,baseDigest,expectedRevision:'0',expectedTaskRevision:'1',text:'My private annotation.'});
  assert.equal((await suggested()).tasks,3);
  await replace(0,'logs');
  assert.equal(await suggested(),undefined);
  assert.deepEqual(await patterns(),[]);
  const prefs=await call('preference.list');
  await call('preference.forget',{expectedRevision:prefs.revision,what:'history'});
  for(const table of ['private_evidence_reviews','private_pattern_reviews','private_patterns'])
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM '+table).get()?.n,0);
});

test('opted-in next-step predictions count approved coordinated drafts without copying the changes',async t=>{
  const {call,store}=await setup(t);
  await call('preference.configure',{expectedRevision:'0',nextStepLearning:true});
  for(let n=1;n<=4;n++){
    const {workItemId}=await call('work.create',{kind:'feature',title:'Plan capacity '+n});
    const {taskId}=await call('task.create',{workItemId,target:'checkout',objective:'Set the capacity',expectedRevision:'1'});
    const {sessionId}=await call('session.open',{workItemId,taskId});
    const scope={workItemId,taskId,sessionId};
    const {fileId}=await call('file.import',{...scope,name:'count-'+n+'.ts',kind:'source',text:'export const n=1;'});
    await call('goal.open',{...scope,expectedTaskRevision:'1',outcome:'Plan capacity for venue '+n});
    const hint=(await call('work.get',scope)).nextStepSuggestion;
    if(n===4)assert.match(hint.suggestion,/draft a file change/);
    else assert.equal(hint,undefined);
    const input={...scope,expectedTaskRevision:'1',fileIds:[fileId]};
    const {basis}=await call('delivery.changeOpen',input);
    const change={...input,basis,edits:[{fileId,text:'export const n=2;'}]};
    const preview=await call('delivery.changePreview',change);
    await call('delivery.changeSave',{...change,previewDigest:preview.previewDigest});
  }
  assert.doesNotMatch(JSON.stringify(store.db.prepare('SELECT * FROM private_step_events').all()),/export|\.ts|capacity|venue/);
});

test('imported table lookups retain only selected fingerprints in one private session, never fixture replay',async t=>{
  const {one,two,call,store,restart}=await setup(t);
  await call('preference.configure',{expectedRevision:'0',patternLearning:true});
  const kind='importedTable',name='Compare inventory';
  const left={pageId:'before',tableDigest:'a'.repeat(64),keyHeaderDigest:'b'.repeat(64),valueHeaderDigest:'c'.repeat(64)};
  const right={...left,pageId:'after',tableDigest:'d'.repeat(64)};
  const fields={...one,kind,name,expectedTaskRevision:'1'};
  const save=(steps:Data[],options:Data={})=>call('guide.template.save',{...fields,steps,...options});
  for(const steps of [[],[left,left],[left,right,right],[{...left,tableDigest:'A'.repeat(64)}],
    [{...left,pageId:'https://internal.invalid'}],[{...left,keyHeaderDigest:left.valueHeaderDigest}],
    [{...left,key:'media'}],[{...left,values:['ok']}],[{...left,url:'https://example.invalid'}],
    [left,{...right,keyHeaderDigest:'0'.repeat(64)}],[left,{...right,valueHeaderDigest:'1'.repeat(64)}]])
    await assert.rejects(save(steps));
  const entry=await save([left]);
  const update={templateId:entry.templateId,expectedRevision:'1'};
  await assert.rejects(save([left,right],{...two,...update}));
  await assert.rejects(save([left,right],{...update,kind:'imported'}));
  const revised=await save([left,right],update);
  assert.deepEqual(revised.history,[{revision:'1',name,steps:[left]}]);
  await assert.rejects(save([left],update));
  await restart();
  assert.deepEqual(await call('guide.template.list',{...one,kind}),{templates:[revised]});
  for(const scope of [one,{...one,kind:'imported'},{...two,kind}])
    assert.deepEqual(await call('guide.template.list',scope),{templates:[]});
  await assert.rejects(call('guide.authorize',{...one,mode:'act',target:'attached.history',
    windowId:randomUUID(),grantId:randomUUID(),generation:1,expectedTaskRevision:'1',
    replay:{templateId:entry.templateId,revision:'2',position:0}}));
  const stored=store.db.prepare('SELECT steps FROM guide_templates').get()!.steps;
  assert.deepEqual(JSON.parse(String(stored)),{version:1,kind,steps:[left,right]});
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM private_patterns').get()?.n,0);
  const remove={...one,kind,templateId:entry.templateId,expectedRevision:'2',expectedTaskRevision:'1'};
  await assert.rejects(call('guide.template.remove',{...remove,kind:'imported'}));
  await call('guide.template.remove',remove);
  assert.deepEqual(await call('guide.template.list',{...one,kind}),{templates:[]});
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM guide_template_history').get()?.n,0);
});
