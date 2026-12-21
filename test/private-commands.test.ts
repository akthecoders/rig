import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {newWorkspace} from '../src/rpc.ts';
import {newRegistry} from '../src/registry.ts';
import {modelRoutes} from '../src/model/routes.ts';
import {inventory} from '../src/action-registry.ts';
import {clientBinding} from '../src/client-bindings.ts';
import {discoverCapabilities} from '../src/lab/broker.ts';
import {seed} from '../fixtures/lab/seeds.ts';
import {allowed} from '../src/operations.ts';
import type {Data} from '../src/contracts.ts';

async function setup(t:TestContext,voice?:string){
  const dir=realpathSync(mkdtempSync('/tmp/rig-private-commands-')),path=join(dir,'private.sqlite');
  let store=newRegistry(path,'test'),routes=modelRoutes(false,dir);
  const workspace=()=>newWorkspace(store,dir,undefined,undefined,{available:r=>!!voice&&r===voice,generate:async()=>assert.fail(),settings:routes.workSettings});
  let dispatch=workspace();
  const stop=()=>{dispatch.close();store.close();routes.close()};
  t.after(()=>{stop();rmSync(dir,{recursive:true,force:true})});
  const directory=()=>dispatch({operation:'project.list',requestId:randomUUID(),input:{},version:2});
  let account=await directory();
  const projectId=store.add(dir,'Silica').id;
  const restart=async()=>{
    stop();store=newRegistry(path,'test');routes=modelRoutes(false,dir);
    dispatch=workspace();
    account=await directory();
  };
  const rpc=(operation:string,input:Data={},p:string|null=projectId,requestId:string=randomUUID())=>dispatch({
    version:2,operation,input:{...input,contextId:account.contextId},projectId:p??undefined,requestId});
  const {workItemId}=await rpc('work.create',{title:'Compare segment size',kind:'feature'});
  const {taskId}=await rpc('task.create',{workItemId,expectedRevision:'1',objective:'Trace compaction',target:'checkout'});
  const {sessionId}=await rpc('session.open',{workItemId,taskId});
  const focus={workItemId,taskId,sessionId};
  const view:Data={stream:randomUUID(),focus,workspace:true,panel:'overview'};
  const request=(text:string)=>rpc('assistant.command',{...view,text});
  const apply=async(reply:Data)=>{
    while(reply.review==='Next part')reply=await request('next part');
    assert.match(reply.review??'',/^Confirm /,reply.summary);
    assert.equal(reply.action.phase,'proposed');
    assert.ok(reply.action.remainingMs>0);
    const {permit,action}=await request(reply.review);
    assert.ok(permit);
    assert.equal(action.proposalId,reply.action.proposalId);
    assert.equal(action.phase,'permitted');
    const rid=randomUUID(),input={...view,permit};
    const result=await rpc('assistant.commandConfirm',input,projectId,rid);
    assert.equal((await rpc('request.status',{originalRequestId:rid})).operation,'assistant.commandConfirm');
    assert.equal(result.action.receiptId,rid);
    assert.equal(result.action.phase,'committed');
    assert.equal(result.action.proposalId,action.proposalId);
    assert.equal(result.action.automaticRetry,false);
    await assert.rejects(rpc('assistant.commandConfirm',input));
    return result;
  };
  return {rpc,request,apply,focus,view,restart,projectId,routes:()=>routes};
}

test('operation discovery fails shut on drift and cannot dispatch unknown verbs or an unbound confirmation',async t=>{
  const {rpc,view}=await setup(t);
  assert.throws(()=>inventory({...allowed,'document.publish':''}));
  assert.throws(()=>clientBinding('Web','ui/workspace/app.js','arbitrary-effect'));
  assert.throws(()=>clientBinding('Studio','src/studio.ts','/unknown'));
  assert.ok(clientBinding('Web','ui/workspace/settings.html','intake-confirm').operations.includes('feed.start'));
  const rows=await rpc('assistant.capabilities');
  assert.equal(rows.version,1);
  assert.equal(rows.actions.length,inventory().length);
  const pairing=rows.actions.find((r:Data)=>r.operation==='context.pairing');
  assert.equal(pairing?.assistant,'manual');
  assert.equal(pairing?.effect,'inspect');
  assert.ok(rows.actions.every((r:Data)=>r.authority&&r.recovery&&r.postcondition&&!r.automaticRetry));
  for(const op of ['document.publish','thread.release','constructor','__proto__','worker.launch','voice.newTask'])
    await assert.rejects(rpc(op));
  await assert.rejects(rpc('assistant.commandConfirm',{...view,permit:randomUUID()}));
});

test('private command selections are scoped, stale reviews fail, ending a stream invalidates a permit',async t=>{
  const {rpc,request,view,focus}=await setup(t);
  const {fileId}=await rpc('file.import',{...focus,name:'repair.ts',text:'const limit = 18;',kind:'source'});
  const file=await rpc('file.open',{...focus,fileId});
  view.panel='files';
  const ref={id:fileId,revision:file.revision,draftRevision:file.draftRevision,start:6,length:5,view:'editor'};
  view.screen={version:1,surface:'task',focus:'sourceEditor',controls:['files','sourceEditor'],file:ref};
  assert.equal((await request('read selection')).summary,'limit');
  assert.equal((await request('read file')).display.fileId,fileId);
  assert.match((await request('describe this screen')).summary,/repair.ts/);
  const proposed=await request('set next step to read the test results');
  ref.start++;
  assert.equal((await request(proposed.review)).permit,undefined);
  const again=await request('set next step to review the test results');
  const {permit}=await request(again.review);
  assert.ok(permit);
  await rpc('assistant.endDrive',{stream:view.stream});
  await assert.rejects(rpc('assistant.commandConfirm',{...view,permit}));
  assert.equal((await rpc('work.get',focus)).drafts.length,0);
  view.screen.cookies='x';
  await assert.rejects(request('what is on screen'));
  delete view.screen.cookies;
  ref.revision='9';
  await assert.rejects(request('read file'));
  ref.revision=file.revision;ref.length=300;
  await assert.rejects(request('read selection'));
});

test('typed requests share durable goals with the ordinary task, revise explicit checks and preserve the report through a restart',async t=>{
  const {rpc,request,apply,focus,restart}=await setup(t);
  await rpc('file.import',{...focus,name:'index.md',text:'Segment size is 4 KiB. Compare disk throughput.',kind:'contract'});
  await apply(await request('plan how to compare segment size then check disk throughput'));
  const goalId=(await rpc('goal.list',focus)).goals[0].goalId;
  const read=()=>rpc('goal.get',{...focus,goalId});
  assert.equal((await read()).criteria.length,2);
  await apply(await request('preview goal reads'));
  await apply(await request('run goal investigation'));
  assert.ok((await read()).budget.spentCalls>0);
  await apply(await request('revise goal to compare segment size then review query latency'));
  assert.equal((await read()).criteria[1].query,'review query latency');
  await apply(await request('save goal report'));
  await restart();
  assert.equal((await rpc('document.list',focus)).documents.length,1);
  await apply(await request('stop the goal'));
  assert.equal((await read()).status,'cancelled');
});

test('reviewed route assignment works without inference, rejects stale proof and leaves providers inactive after restart',async t=>{
  const {request,apply,routes,restart}=await setup(t);
  const router=routes(),{config,revision}=router.settings();
  const providers=[{id:'lab',label:'Lab',kind:'compatible',url:'http://127.0.0.1:1/v1/'}];
  router.configure({config:{...config,providers},active:[],revision});
  const proposed=await request('set the chat route to MixedCase-v1 on Lab');
  assert.match(proposed.detail,/MixedCase-v1/);
  assert.equal(router.workSettings.status().activeMode,'model-free');
  await apply(proposed);
  assert.equal(router.settings().config.routes.chat?.model,'MixedCase-v1');
  await apply(await request('set the chat fallback route to Backup-v2 on Lab'));
  assert.equal(router.settings().config.fallbacks?.chat?.model,'Backup-v2');
  assert.match((await request('list model routes')).summary,/fallback Lab.*Backup-v2/);
  await apply(await request('disable the chat fallback route'));
  assert.equal(router.settings().config.fallbacks?.chat,null);
  assert.equal(router.workSettings.status().configuredMode,'provider-only');
  const proof=router.workSettings.status().lastChange?.proof;
  assert.ok(proof);
  await restart();
  assert.equal(routes().workSettings.status().lastChange?.proof,proof);
  assert.equal(routes().workSettings.status().activeMode,'model-free');
  assert.equal(routes().enabled('control'),false);
  await apply(await request('set the control route to Manual-v1 on Lab'));
  await apply(await request('disable the control route'));
  assert.equal(routes().enabled('control'),false);
  assert.equal(routes().settings().config.controlFallback,false);
});

test('mixed MCP and direct inventory de-duplicates capabilities, ranks authorized routes and refuses a revoked catalog',async t=>{
  const {rpc}=await setup(t);
  const {projectId:p}=await rpc('lab.seed',{route:'mixed'},null);
  const {inventory}=await rpc('catalog.discover',{dataset:'relay'},p);
  assert.equal(inventory.status,'complete');
  const {routes,capabilities}=inventory;
  assert.ok(routes.length>=2&&routes.every((r:Data)=>r.status==='reachable'));
  assert.equal(new Set(capabilities.map((x:Data)=>x.id)).size,capabilities.length);
  for(const route of routes)assert.equal(route.capabilityCount,capabilities.filter((r:Data)=>r.channels.includes(route.channel)).length);
  const ranked=await rpc('catalog.rank',{query:'latency'},p);
  assert.ok(ranked.items.length>0&&ranked.items.every((r:Data)=>r.channels.length>0));
  await rpc('lab.access',{enabled:false,expectedRevision:'1'},p);
  await assert.rejects(rpc('catalog.rank',{query:'latency'},p));
});

test('independent local feed survives a port replacement and restart without accepting an unregistered event',async t=>{
  const {rpc,restart}=await setup(t);
  const ledger:string[]=[];
  const source='urn:quartz:ops',type='quartz.service.anomaly';
  const data={title:'Cache evictions elevated',reference:'QZ-33',inputs:[
    {kind:'pager',text:'14:50 UTC paging on cache miss rate.'},{kind:'metrics',text:'Miss ratio rose to 50 percent.'},
    {kind:'logs',text:'Check allocator warnings by region.'}]};
  const event={id:'observation-33',specversion:'1.0',type,source,data};
  const receive=async()=>{
    const endpoint=createServer((req,res)=>{
      if(req.headers.authorization!=='Bearer disposable'||req.url!=='/rig/v1/events'){res.writeHead(403).end();return}
      ledger.push('events');
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({version:1,
        events:[{...event,id:'unrelated',source:'urn:other'},event,event]}));
    });
    endpoint.listen(0,'127.0.0.1');await once(endpoint,'listening');
    try{
      const addr=endpoint.address();assert.ok(addr&&typeof addr!=='string');
      const config={url:'http://127.0.0.1:'+addr.port+'/rig/v1/events',token:'disposable',interval:5,
        subscription:{source,type,purpose:'incident',events:4,seconds:15}};
      await rpc('feed.start',{config});
      for(let i=0;i<100;i++){
        const result=await rpc('feed.status',{},null);
        if(result.enrollment?.duplicates||!result.running)return result;
        await wait(15);
      }
      throw Error('No local poll observed.');
    }finally{await rpc('feed.stop',{},null);endpoint.close()}
  };
  const first=await receive();
  assert.equal(first.processed,1);
  assert.equal(first.enrollment.filtered,1);
  await restart();
  const second=await receive();
  assert.equal(second.processed,0);
  assert.equal(second.enrollment.duplicates,2);
  assert.deepEqual(ledger,['events','events']);
  const rows=(await rpc('work.list')).items.filter((r:Data)=>r.reference===data.reference);
  assert.equal(rows.length,1);
  const work=await rpc('work.get',{workItemId:rows[0].workItemId,taskId:rows[0].taskId});
  const result=await rpc('journey.get',{workItemId:rows[0].workItemId,taskId:rows[0].taskId,sessionId:work.incoming.sessionId});
  assert.ok(result.stages[1].answer||result.stages[1].analysis);
});

test('failed capability catalogs contribute no routes, with scoped direct fallback only on complete discovery',async()=>{
  const state=seed('relay','journey');
  const inventory=await discoverCapabilities(state,'mixed',{catalogFaults:{current:'rate_limited'}});
  assert.equal(inventory.status,'partial');
  assert.equal(inventory.routes.find(r=>r.channel==='current')?.status,'rate_limited');
  assert.deepEqual(inventory.capabilities.map(r=>r.id).sort(),state.allowed().map(s=>s+'.read').sort());
  assert.ok(inventory.capabilities.every(r=>r.channels.length===1&&r.channels[0]==='direct'));
  const lost=await discoverCapabilities(state,'mixed',{catalogFaults:{current:'unavailable',direct:'unavailable'}});
  assert.equal(lost.status,'unavailable');
  assert.deepEqual(lost.capabilities,[]);
  for(const fault of ['badSchema','cursorLoop'] as const){
    const bad=await discoverCapabilities(state,'current',{fault});
    assert.equal(bad.status,'unavailable');
    assert.deepEqual(bad.capabilities,[]);
  }
  let ticks=0;
  await assert.rejects(discoverCapabilities(state,'mixed',{checkAccess(){if(++ticks>3)throw Error('access ended')}}));
});

test('a chart narration uses only current scoped synthetic observations and stops on revocation',async t=>{
  const {rpc}=await setup(t);
  const {projectId:p}=await rpc('lab.seed',{route:'mixed'},null);
  const {workItemId,taskId}=(await rpc('work.list',{},p)).items.find((r:Data)=>r.kind==='incident');
  const {sessionId}=await rpc('session.open',{taskId,workItemId},p);
  const focus={workItemId,taskId,sessionId};
  const request={stream:randomUUID(),focus,workspace:true,panel:'overview',text:'describe this chart',
    screen:{version:1,surface:'task',focus:'workspace',controls:['incidentChart']}};
  const say=()=>rpc('assistant.command',request,p);
  await assert.rejects(say());
  const {incident}=await rpc('lab.read',{...focus,dataset:'relay',case:'incident'},p);
  assert.match((await say()).summary,/2400 milliseconds.*320 milliseconds/);
  const {sampleTime,p95Ms,baselineMs}=incident;
  for(const client of ['web','studio']){
    const chart={sampleTime,p95Ms,baselineMs};
    const screen={...request.screen,client,panels:['signals'],focused:false,chart};
    const speak=()=>rpc('assistant.command',{...request,screen,panel:'signals'},p);
    assert.match((await speak()).summary,/2400 milliseconds.*320 milliseconds/);
    chart.p95Ms++;
    await assert.rejects(speak(),{code:'STALE_REVISION'});
  }
  await rpc('lab.access',{enabled:false,expectedRevision:'1'},p);
  await assert.rejects(say());
});

test('an old route review cannot overwrite a manual configuration or borrow a later provider',async t=>{
  const {request,routes,rpc,view}=await setup(t);
  const router=routes(),{config,revision}=router.settings();
  const providers=[{id:'one',label:'Llama Cloud',kind:'compatible',url:'http://127.0.0.1:1/v1/'}];
  router.configure({config:{...config,providers},active:[],revision});
  let original=await request('set the chat route to llama on LLAMA Cloud');
  while(original.review==='Next part')original=await request('next part');
  const {permit}=await request(original.review);
  assert.ok(permit);
  assert.match(original.detail,/"model":"llama"/);
  const {revision:next}=router.settings();
  router.configure({config:{...config,providers:[{...providers[0],url:'http://127.0.0.1:2/v1/'}]},active:[],revision:next});
  assert.throws(()=>router.workSettings.apply({provider:'one',model:'llama',revision:next,role:'chat',proof:'expired'}),{code:'STALE_REVISION'});
  await assert.rejects(rpc('assistant.commandConfirm',{...view,permit}),{code:'STALE_REVISION'});
  assert.notEqual(router.settings().config.routes.chat?.provider,'one');
});

test('document draft, private revision, anchored feedback and visible suggestion review are individually scoped',async t=>{
  const {request,apply,rpc,focus,view}=await setup(t);
  const created=await apply(await request('create document titled Replica policy'));
  const {documentId}=created.display;
  view.panel='documents';
  view.screen={version:1,surface:'document',focus:'editor',controls:['documentEditor','threads'],document:{id:documentId,revision:'1'}};
  const proposal=await request('append paragraph saying Create two replicas');
  assert.match(proposal.detail,/two replicas/);
  const saved=await apply(await request('save document draft'));
  assert.equal(saved.display.documentId,documentId);
  const {draftId,draftRevision}=saved.display;
  view.screen.document={id:documentId,revision:'1',draftId,draftRevision};
  assert.match((await request('describe this screen')).summary,/private draft/);
  const committed=await apply(await request('save document as a new private revision'));
  assert.equal(committed.display.revision,'2');
  view.screen.document={id:documentId,revision:'2'};
  await apply(await request('comment on paragraph one saying Can we tolerate two lost zones'));
  const {threads}=await rpc('thread.list',{...focus,documentId});
  const {threadId,threadRevision}=threads[0];
  const {suggestionId}=await rpc('suggestion.prepare',{...focus,documentId,threadId,expectedRevision:'2',
    expectedThreadRevision:threadRevision,replacement:'Create three replicas'});
  const review=()=>request('review accepting this suggestion');
  assert.equal((await review()).review,undefined);
  view.screen.thread={id:threadId,revision:threadRevision};
  const comparison=await request('inspect suggestion');
  assert.equal(comparison.display.suggestionId,suggestionId);
  view.screen.controls.push('suggestionDiff');
  view.screen.suggestion={id:suggestionId,revision:'1'};
  const approve=await review();
  assert.match(approve.detail,/two replicas[\s\S]*three replicas/);
  assert.equal((await request('accept')).permit,undefined);
  const write=await apply(await review());
  assert.equal(write.display.revision,'3');
  assert.equal((await rpc('document.get',{...focus,documentId})).blocks.at(-1).text,'Create three replicas');
  await assert.rejects(review());
});

test('an expired review and a stale feed revision cannot cross the dispatch boundary',async t=>{
  const {view,request,rpc}=await setup(t);
  const proposed=await request('set my blocker to awaiting replication');
  const now=performance.now();
  const clock=t.mock.method(performance,'now',()=>now+4*60*1000);
  try{assert.equal((await request(proposed.review)).permit,undefined)}
  finally{clock.mock.restore()}
  const config={url:'http://127.0.0.1:1/rig/v1/events',interval:30};
  await assert.rejects(rpc('feed.start',{config,expectedRevision:'99',checkoutGeneration:'99'}));
  assert.equal((await rpc('feed.status',{},null)).running,false);
  assert.equal((await rpc('work.get',view.focus)).drafts.length,0);
});

test('one unfamiliar event remains a single goal through spoken pause, stale permission, restart, typed revision and cited report',async t=>{
  const revision=randomUUID(),{view,rpc,request,apply,restart}=await setup(t,revision);
  const event={id:'ops.74',source:'urn:dispatch:quartz',specversion:'1.0',type:'cold.storage.inspection',
    data:{reference:'CS-74',title:'Inspect compressor drain cycles',inputs:[
      {kind:'logs',text:'Compressor drain cycles reach 7 minutes in zone K.'},
      {kind:'metrics',text:'Valve back pressure rose 10 percent after the inspection.'}]}};
  await rpc('trigger.import',{event});
  const item=(await rpc('work.list')).items.find((row:Data)=>row.reference==='CS-74');
  const {workItemId,taskId}=item;
  const {sessionId,goalId}= (await rpc('work.get',{workItemId,taskId})).incoming;
  view.focus={workItemId,taskId,sessionId};
  const state=()=>rpc('goal.get',{...view.focus,goalId});
  const first=await state();
  assert.ok(first.budget.spentCalls>0);
  const voice={...view,revision,stream:randomUUID()};
  const say=(text:string)=>rpc('assistant.drive',{...voice,text});
  const stale=await request('stop the goal');
  const {permit}=await request(stale.review);
  assert.ok(permit);
  const pause=await say('pause the goal');
  assert.match(pause.review,/^Confirm /);
  const confirm=await say(pause.review);
  await rpc('assistant.voiceConfirm',{...voice,permit:confirm.permit});
  assert.equal((await state()).status,'paused');
  await assert.rejects(rpc('assistant.commandConfirm',{...view,permit}));
  await restart();
  assert.equal((await rpc('trigger.import',{event})).duplicate,true);
  assert.equal((await state()).status,'paused');
  await apply(await request('resume the goal'));
  await apply(await request('revise goal to check compressor drain cycles then check valve back pressure'));
  await apply(await request('preview goal reads'));
  await apply(await request('run goal investigation'));
  const last=await state();
  assert.ok(last.budget.spentCalls>first.budget.spentCalls);
  assert.equal(last.criteria.length,2);
  for(const row of last.criteria)assert.deepEqual(row.sourceIds,first.criteria[0].sourceIds);
  assert.equal((await rpc('goal.list',view.focus)).goals.length,1);
  const report=await apply(await request('save goal report'));
  const doc=await rpc('document.get',{...view.focus,documentId:report.display.documentId});
  assert.ok(doc.sourcesCurrent&&doc.sources.length);
  assert.match(JSON.stringify(doc.blocks),/compressor/i);
});

test('reported web and Studio panels follow visible order and reject stale or forged selections',async t=>{
  const {request,view,rpc,focus}=await setup(t);
  const panels=['behavior','code','checks','checkpoint','documents','activity','files'];
  view.panel='behavior';
  view.screen={version:1,surface:'task',client:'web',focused:false,panels,focus:'workspace',controls:['files','documents']};
  assert.equal((await request('next tab')).tab,'code');
  assert.equal((await request('previous tab')).tab,'files');
  assert.equal((await request('open checks')).tab,'checks');
  assert.equal((await request('open signals')).tab,undefined);
  const enter=await request('enter focus mode');
  assert.equal(enter.focusMode,true);
  assert.equal(enter.action.verifyInClient,true);
  view.screen.focused=true;
  assert.match((await request('describe this screen')).summary,/Focus mode is on.*Behavior, Code change, Checks/);
  assert.equal((await request('exit focus mode')).focusMode,false);
  view.panel='documents';
  view.screen={...view.screen,client:'studio',panels:['checkpoint','documents','files','activity','sources']};
  assert.equal((await request('next tab')).tab,'files');
  const pending=await request('set the next step to prepare the rollout');
  view.screen.panels.reverse();
  assert.equal((await request(pending.review)).permit,undefined);
  for(const wrong of [['files'],['documents','files','files'],['documents','delete']]){
    view.screen.panels=wrong;
    await assert.rejects(request('next tab'));
  }
  view.panel='files';
  view.screen.panels=['documents','files'];
  const {fileId}=await rpc('file.import',{...focus,name:'span.ts',text:'const first = 9;',kind:'source'});
  const saved=await rpc('file.open',{...focus,fileId});
  view.screen.file={id:fileId,revision:saved.revision,draftRevision:saved.draftRevision,start:6,length:5,view:'editor'};
  assert.equal((await request('read selection')).summary,'first');
  assert.equal((await request('repeat')).summary,'first');
  await rpc('file.replace',{...focus,fileId,text:'const other = 7;',baseDigest:saved.baseDigest,expectedRevision:saved.revision});
  assert.doesNotMatch((await request('repeat')).summary,/first/);
  await assert.rejects(request('read selection'),{code:'STALE_REVISION'});
});

test('a related task requires the exact parent work revision and a fresh confirmation',async t=>{
  const {rpc,focus,view,request,apply,restart}=await setup(t);
  const parent=await rpc('work.get',focus);
  const add='Add a related task named Update the reader';
  const proposal=await request(add);
  assert.match(proposal.review,/^Confirm /);
  const {permit}=await request(proposal.review);
  assert.ok(permit);
  await rpc('task.create',{workItemId:focus.workItemId,expectedRevision:'2',target:'checkout',objective:'Concurrent review'});
  await assert.rejects(rpc('assistant.commandConfirm',{...view,permit}),{status:409});
  assert.equal((await rpc('work.list')).items.length,2);
  const result=await apply(await request(add));
  const next=result.selectTask;
  assert.equal(next.workItemId,focus.workItemId);
  assert.notEqual(next.taskId,focus.taskId);
  assert.match((await request('list related tasks')).summary,/task 3/i);
  await restart();
  const sibling=await rpc('work.get',{taskId:next.taskId,workItemId:next.workItemId});
  assert.equal(sibling.checkpoint.objective,'Update the reader');
  assert.equal(sibling.drafts.length,0);
  assert.deepEqual((await rpc('work.get',focus)).checkpoint,parent.checkpoint);
  const tasks=(await rpc('work.list')).items;
  assert.equal(tasks.length,3);
  assert.doesNotMatch(JSON.stringify(tasks),/Update the reader|Concurrent review/);
});

test('explicit private panel navigation is literal, scoped, nonreplayable and cannot approve a pending change',async t=>{
  const revision=randomUUID(),{rpc,request,view,focus}=await setup(t,revision);
  const voice=(text:string)=>rpc('assistant.drive',{...view,revision,text});
  for(const [text,page] of [['open research panel','research'],['open delivery review panel','delivery'],
      ['open knowledge panel','knowledge'],['open tool discovery panel','discovery'],
      ['open project map','context'],['open onboarding','knowledge'],['open tools','discovery'],
      ['open settings','settings'],['open model settings','settingsRoutes'],['open MCP settings','settingsConnectors'],
      ['open engineering journey','journey'],['open browser teaching','teaching'],['open browser journey','siteJourney'],
      ['open goals panel','goals'],['open project map panel','context'],['open private skills panel','skills']]){
    for(const run of [request,voice]){
      const answer=await run('Please '+text+'!');
      assert.deepEqual(answer.display,{kind:'adaptive',page});
      assert.equal(answer.action.phase,'display_requested');
      assert.equal(answer.action.automaticRetry,false);
      assert.deepEqual(Object.keys(answer).sort(),['action','display','summary']);
      assert.equal((await run('repeat')).display,undefined);
    }
  }
  const home=(text:string)=>rpc('assistant.command',{text,stream:randomUUID(),workspace:false,panel:'overview'},null);
  assert.equal((await home('open research panel')).display.page,'research');
  assert.equal((await home('open knowledge panel')).display.page,'knowledge');
  assert.equal((await home('open tool discovery panel')).display.page,'discovery');
  for(const [text,page] of [['open settings','settings'],['open MCP sources','settingsConnectors'],
      ['open intake settings','settingsIntake'],['open provider settings','settingsProviders'],
      ['open research source settings','settingsRecords'],['open settings assistant','settingsAssistant'],
      ['open settings diagnostics','settingsDiagnostics']]){
    const answer=await home(text);
    assert.equal(answer.display?.page,page);
    assert.equal(answer.action.phase,'display_requested');
  }
  for(const text of ['open browser journey','open browser teaching','open engineering journey','open settings and connect a tool'])
    assert.equal((await home(text)).display,undefined);
  for(const text of ['open project map panel','open goals panel','open delivery review panel','open private skills panel'])
    assert.equal((await home(text)).display,undefined);
  const proposal=await request('set next step to review the test results');
  assert.ok(proposal.review);
  const avoid=await request('open goals panel');
  assert.equal(avoid.display,undefined);
  assert.match(avoid.summary,/closed without approval/);
  assert.equal((await request(proposal.review)).permit,undefined);
  assert.equal((await request('open private skills panel and save a draft')).display,undefined);
  assert.equal((await rpc('work.get',focus)).drafts.length,0);
});

test('panel guidance rechecks local audio, project and current session without importing command or field content',async t=>{
  const revision=randomUUID(),{rpc,view,focus}=await setup(t,revision);
  const {localRevision:projectRevision,checkoutGeneration}=await rpc('project.get');
  const selected={revision,projectRevision,checkoutGeneration,page:'delivery',intent:'controls',
    controls:['close','coordinate','newDelivery','panels','refresh','stop'],focus:{...focus,taskRevision:'1'}};
  const ask=(a:Data={})=>rpc('assistant.panelGuide',{...selected,...a});
  const result=await ask();
  assert.deepEqual(Object.keys(result).sort(),['controls','intent','page','summary','validForMs','version']);
  assert.equal(result.validForMs,3000);
  assert.deepEqual(result.controls,selected.controls);
  assert.match(result.summary,/Coordinate file changes/);
  assert.doesNotMatch(result.summary,/compaction|segment size/i);
  for(const bad of [{revision:randomUUID()},{projectRevision:'100'},{checkoutGeneration:'500'},
    {focus:{...selected.focus,sessionId:randomUUID()}},{focus:{...selected.focus,taskRevision:'4'}},
    {controls:['stop','stop']},{controls:['stop','close']},{controls:['approve','stop']},{controls:['question','stop']},
    {controls:['newDelivery']},{controls:['constructor','stop']},{intent:'confirm'},{text:'publish'}, {page:'__proto__'}])
    await assert.rejects(ask(bad));
  const global={revision,page:'research',intent:'location',controls:['stop']};
  assert.match((await rpc('assistant.panelGuide',global,null)).summary,/Research/);
  await assert.rejects(rpc('assistant.panelGuide',{...global,page:'context'},null));
  await assert.rejects(rpc('assistant.panelGuide',{...global,page:'goals',projectRevision,checkoutGeneration}));
  await rpc('assistant.drive',{...view,revision,text:'open delivery review panel'});
  await assert.rejects(ask());
  await rpc('assistant.endDrive',{stream:view.stream});
  assert.deepEqual(await ask(),result);
});
