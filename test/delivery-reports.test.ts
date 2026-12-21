import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {newRegistry} from '../src/registry.ts';
import {studioAdaptive} from '../src/studio-adaptive.ts';
import {newWorkspace} from '../src/rpc.ts';
import {digest,type Data} from '../src/contracts.ts';
import {parseGoSummary,parsePytestSummary} from '../src/delivery/json-test-reports.ts';
import {buildTapReport} from '../src/delivery/check-import.ts';

const go=(Action:string,Test?:string,Package='sample/cart')=>({Package,Action,Test});
const stream=(...events:Data[])=>events.map(e=>JSON.stringify(e)).join('\r\n')+'\r\n';
const start=go('start'),end=go('pass'),run=go('run','TestPrice'),pass=go('pass','TestPrice'),fail=go('fail','TestPrice');
const sub=go('run','TestPrice/discount'),bad=go('fail','TestPrice/discount');
const output={...go('output','TestPrice'),Output:'private log text\n'};
const goFailure=stream(start,run,output,sub,bad,fail,go('fail'));
const onePass={outcome:'passed',total:1,passed:1,failed:0,skipped:0};

test('Go interleaved packages, parallel subtests, skips and repeated runs retain every result',()=>{
  const peer=(action:string,test?:string)=>go(action,test,'sample/items');
  const mixed=stream(start,run,peer('start'),sub,{...sub,Action:'pause'},peer('run','TestPrice'),peer('pass','TestPrice'),
    peer('pass'),{...sub,Action:'cont'},{...sub,Action:'skip'},output,pass,run,fail,go('fail'));
  assert.deepEqual(parseGoSummary(mixed),{outcome:'failed',total:4,passed:2,failed:1,skipped:1});
  assert.deepEqual(parseGoSummary(goFailure),{outcome:'failed',total:2,passed:0,failed:2,skipped:0});
  assert.deepEqual(parseGoSummary(stream({...start,Time:'2026-11-01T00:00:00.123456Z'},run,{...pass,Elapsed:0.01},end)),onePass);
  for(const raw of [stream(start,go('skip')),stream(start,end),stream(start,run,{...pass,Action:'skip'},end),
    stream(start,run,pass,end,peer('start'),peer('skip'))])assert.equal(parseGoSummary(raw).outcome,'unavailable');
});

test('Go rejects cancellation, incomplete tests, interrupted packages, mismatches and duplicate fields',()=>{
  for(const raw of ['',stream(start),stream(start,run,end),stream(start,run,pass),stream(run,pass,end),
    stream(start,run,output,go('fail')),stream(start,run,go('cancel','TestPrice'),pass,end),
    stream(start,run,{...output,Output:'panic: test timed out after 1s\n'},pass,end),
    stream(start,run,{...output,Output:'[output truncated]\n'},pass,end),
    stream(start,run,pass,end,start),stream(start,run,run,pass,end),stream(start,run,pass,pass,end),
    stream(start,sub,bad,go('fail')),stream(start,run,sub,bad,pass,go('fail')),
    stream(start,run,sub,pass,bad,go('fail')),stream(start,run,fail,end),
    stream(start,run,go('pause','TestPrice'),pass,end),stream(start,run,go('cont','TestPrice'),pass,end),
    stream(start,run,pass,end,go('start',undefined,'sample/other')),stream(start,{...go('fail'),FailedBuild:'build'}),
    stream(start,run,pass,end).replace('"Action":"pass"','"Action":"fail","Action":"pass"'),
    stream(start,run,pass,end).slice(0,-3),stream(start,run,{...pass,Elapsed:-1},end)])
    assert.throws(()=>parseGoSummary(raw),{status:400});
});

const ok={outcome:'passed',duration:0.01};
const row={nodeid:'test_cart.py::test_discount',outcome:'passed',setup:ok,call:ok,teardown:ok};
const python={exitcode:0,summary:{total:1,collected:1,passed:1},tests:[row]};
const pytest=(outcome:string,changes:Data,exitcode=0)=>JSON.stringify({...python,exitcode,
  summary:{total:1,collected:1,[outcome]:1},tests:[{...row,outcome,...changes}]});
test('pytest requires complete collection, matching totals, phases and exit status',()=>{
  assert.deepEqual(parsePytestSummary(JSON.stringify(python)),onePass);
  assert.equal(parsePytestSummary(pytest('failed',{call:{outcome:'failed'}},1)).outcome,'failed');
  assert.equal(parsePytestSummary(pytest('error',{teardown:{outcome:'failed'}},1)).outcome,'failed');
  assert.equal(parsePytestSummary(pytest('skipped',{setup:{outcome:'skipped'},call:undefined})).outcome,'unavailable');
  assert.equal(parsePytestSummary(pytest('xfailed',{call:{outcome:'skipped'}})).outcome,'unavailable');
  assert.equal(parsePytestSummary(pytest('xpassed',{})).outcome,'unavailable');
  for(const changes of [{exitcode:1},{exitcode:2},{tests:undefined},{tests:[{...row,teardown:undefined}]},
    {tests:[{...row,call:{outcome:'failed'}}]},{collectors:[{outcome:'failed'}]},
    {summary:{...python.summary,collected:2,deselected:1}},{summary:{...python.summary,failed:1}},
    {tests:[row,row],summary:{total:2,collected:2,passed:2}}])
    assert.throws(()=>parsePytestSummary(JSON.stringify({...python,...changes})),{status:400});
});

test('report formats match the selected test check and only the normalized result survives',()=>{
  const target={schemaVersion:1,kind:'delivery-checks',deliveryId:randomUUID(),revision:'1',bundleDigest:digest('bundle'),
    manifestDigest:digest('manifest'),contentDigest:digest('content'),stage:'candidate',checks:['unit','build','typecheck']};
  const selection={stage:'candidate',checkId:'unit',checkDigest:digest('test'),receiptId:'test',observer:'dev',observedAt:1};
  const raw=JSON.stringify({...python,environment:{private:'private log text'}});
  const normalized=buildTapReport(target,selection,raw,1,'python');
  assert.deepEqual(normalized.summary,onePass);
  assert.doesNotMatch(JSON.stringify(normalized),/test_cart|private log text/);
  for(const wrong of ['go','node','swift'])assert.throws(()=>buildTapReport(target,selection,raw,1,wrong));
  for(const checkId of ['typecheck','build'])assert.throws(()=>buildTapReport(target,{...selection,checkId},raw,1,'python'));
  assert.throws(()=>buildTapReport(target,selection,raw+' '.repeat(65536),1,'python'));
  const tap='TAP version 13\nok 1 - sample\n1..1\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 0.12\n';
  assert.deepEqual(buildTapReport(target,selection,tap,1,'node').summary,onePass);
  assert.throws(()=>buildTapReport(target,selection,tap,1,'go'));
});

test('Go receipt revalidates raw bytes and observer before saving and opens one private repair',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'rig-reports-')),root=join(dir,'sample');
  mkdirSync(root);
  const routeRevision=randomUUID();
  let sends=0;
  const store=newRegistry(join(dir,'store.sqlite'),'fixture'),dispatch=newWorkspace(store,dir,undefined,undefined,{
    available:()=>false,generate:async()=>assert.fail(),
    manualCode:{current:revision=>revision===routeRevision,propose:async(revision,request,signal,check)=>{
      sends++;check();signal.throwIfAborted();
      assert.equal(revision,routeRevision);
      assert.equal(request.format,'diagnostic-v1');
      assert.deepEqual(JSON.parse(request.context),{target:source+'80\n',diagnostic:{line:2,message:'A discount should leave 90.'}});
      return {text:'~~~go\n'+source+'90\n~~~',usedFallback:true};
    }}
  });
  t.after(()=>{dispatch.close();store.close();rmSync(dir,{recursive:true,force:true})});
  const projectId=store.add(root,'Cart').id;
  const {contextId}=await dispatch({version:2,operation:'project.list',requestId:randomUUID(),input:{}});
  const call=(operation:string,input:Data)=>dispatch({version:2,operation,requestId:randomUUID(),projectId,input:{...input,contextId}});
  const {workItemId}=await call('work.create',{title:'Check prices',kind:'feature'});
  const {taskId}=await call('task.create',{workItemId,expectedRevision:'1',target:'checkout',objective:'Review a discount'});
  const {sessionId}=await call('session.open',{taskId,workItemId});
  const scope={workItemId,taskId,sessionId},edit={...scope,expectedTaskRevision:'1'};
  const source='package cart\nconst Price = ';
  const {fileId}=await call('file.import',{...scope,name:'cart.go',kind:'source',text:source+'100\n'});
  const {baseDigest}=await call('file.open',{...scope,fileId});
  await call('file.saveDraft',{...edit,fileId,baseDigest,expectedRevision:'0',text:source+'80\n'});
  const delivery=await call('delivery.prepare',{...edit,repository:'sample/cart',base:'main',head:'cart/discount',fileIds:[fileId],
    plan:{summary:'Discount cart',risks:['Wrong rate'],checks:['unit']},critique:{findings:[],openQuestions:[]},
    pr:{title:'Adjust cart price',body:'Reduce cart price.',rollback:'Restore prior price.'}});
  const policy={toolchain:'go',checks:['unit'],withheld:['negative-case'],maxSteps:3,maxSeconds:30,maxOutputBytes:4096};
  const key={...edit,deliveryId:delivery.deliveryId,expectedRevision:delivery.revision,policy};
  const selection={stage:'candidate',checkId:'unit',checkDigest:digest('unit'),receiptId:'cart-1',observer:'dev',observedAt:Date.now(),
    diagnostic:{fileId,line:2,message:'A discount should leave 90.'}};
  const input={...key,selection,raw:goFailure};
  const preview=await call('delivery.tapPreview',input);
  assert.equal(preview.summary.outcome,'failed');
  const save={...input,previewDigest:preview.previewDigest};
  await assert.rejects(call('delivery.tapSave',{...save,raw:goFailure.replace('private','changed')}),{status:409});
  await assert.rejects(call('delivery.tapSave',{...save,selection:{...selection,observer:'other'}}),{status:409});
  const saved=await call('delivery.tapSave',save);
  const receipt=await call('file.open',{...scope,fileId:saved.fileId});
  assert.deepEqual(JSON.parse(receipt.text),preview.report);
  assert.doesNotMatch(receipt.text,/private log text|TestPrice|sample\/cart/);
  const assess={...key,evidenceFileIds:[saved.fileId]};
  const report=await call('delivery.assessChecks',assess);
  assert.equal(report.executionAllowed,false);
  assert.equal(report.applicationAllowed,false);
  const repair={...assess,assessmentDigest:report.assessmentDigest,receiptId:selection.receiptId,text:source+'90\n'};
  const change=await call('delivery.repairPreview',repair);
  const {text,...failure}=repair;
  const {sendKey}=await call('delivery.repairPreview',{...failure,routeRevision});
  const approved={...failure,routeRevision,sendKey};
  await assert.rejects(call('delivery.repairSuggest',{...approved,text}));
  await assert.rejects(call('delivery.repairSuggest',{...approved,assessmentDigest:digest('wrong')}));
  await assert.rejects(call('delivery.repairSuggest',{...approved,routeRevision:randomUUID()}));
  assert.equal(sends,0);
  const proposed=await call('delivery.repairSuggest',approved);
  assert.equal(proposed.text,text);
  assert.equal(proposed.usedFallback,true);
  assert.equal(proposed.previewDigest,change.previewDigest);
  await assert.rejects(call('delivery.repairSuggest',approved));
  assert.equal(sends,1);
  assert.equal((await call('file.open',{...scope,fileId})).text,source+'80\n');
  const lines:string[]=[];
  const studio=studioAdaptive((operation,input={})=>call(operation,{
    ...(operation==='delivery.get'||operation==='delivery.list'?scope:edit),...input
  }),()=>projectId,()=>true,(...args)=>lines.push(args.join(' ')),async()=>'1',async action=>{
    assert.equal(action,'status');
    return {code:true,revision:routeRevision,codeDestination:'Synthetic Code'};
  });
  const command=(arg:string)=>studio.command('/delivery',arg);
  await studio.command('/deliveries','');
  await command('1');
  const attempt={attemptId:randomUUID(),epoch:1,state:'unknown',requestedAt:Date.now()};
  const {fileId:privateReport}=await call('file.import',{...scope,name:'another-check.json',kind:'ci',text:receipt.text});
  await command('runner '+JSON.stringify({...policy,evidenceFileIds:[privateReport]}));
  const reconcile='runner-reconcile '+JSON.stringify({attempt,observations:[]});
  await assert.rejects(command(reconcile.replace('"epoch":1','"epoch":1.00000000000000001')));
  await command(reconcile);
  await assert.rejects(command('runner-reconcile {"observations":'));
  await assert.rejects(command('runner-save confirm'),/Inspect/);
  await command(reconcile);
  await assert.rejects(command('runner-resume '+randomUUID()));
  await assert.rejects(command('runner-save confirm'),/Inspect/);
  await command('runner '+JSON.stringify({...policy,evidenceFileIds:[privateReport]}));
  await command(reconcile);
  studio.cancelResearchReview();
  await assert.rejects(command('runner-save confirm'),/Inspect/);
  await command(reconcile);
  await command('runner-save confirm');
  const checkpoint=(await call('file.list',scope)).files.find((row:Data)=>row.kind==='rehearsal');
  const first=JSON.parse((await call('file.open',{...scope,fileId:checkpoint.fileId})).text);
  assert.equal(first.attempt.attemptId,attempt.attemptId);
  await command('runner-resume '+checkpoint.fileId);
  assert.match(lines.join(' '),/already saved/);
  await assert.rejects(command('runner-save confirm'),/Inspect/);
  await command('runner-reconcile '+JSON.stringify({observations:[{kind:'noEffectFinal',
    epoch:1,attemptId:attempt.attemptId,packetDigest:first.packetDigest,observerId:'synthetic',receiptId:'denied-1',
    observedAt:Date.now(),fenceDigest:digest('fixture fence')}]}));
  await command('runner-save confirm');
  assert.equal((await call('file.list',scope)).files.filter((row:Data)=>row.kind==='rehearsal').length,2);
  const oldReport=await call('file.open',{...scope,fileId:privateReport});
  await call('file.saveDraft',{...edit,fileId:privateReport,baseDigest:oldReport.baseDigest,expectedRevision:'0',text:'{}'});
  await assert.rejects(command('runner-resume '+checkpoint.fileId));
  await assert.rejects(command('runner-save confirm'),/Inspect/);
  await command('assess '+JSON.stringify({policy,evidenceFileIds:assess.evidenceFileIds}));
  await assert.rejects(command('repair-model '+selection.receiptId),/Assess/);
  assert.equal((await call('delivery.assessChecks',assess)).evidenceBlock,'unavailable');
  await assert.rejects(call('delivery.repairSave',{...repair,previewDigest:change.previewDigest}),{status:409});
  assert.equal(sends,1);
  // A new independently identified report can be assessed on its own.
  // Copying the withdrawn receipt under the original ID cannot bypass it.
  const renewed={...input,selection:{...selection,receiptId:'cart-2',observedAt:Date.now()}};
  const confirm=await call('delivery.tapPreview',renewed);
  const fresh=await call('delivery.tapSave',{...renewed,previewDigest:confirm.previewDigest});
  const evidenceFileIds=[fresh.fileId];
  const {assessmentDigest}=await call('delivery.assessChecks',{...key,evidenceFileIds});
  const valid={...repair,evidenceFileIds,assessmentDigest,receiptId:renewed.selection.receiptId};
  const amended=await call('delivery.repairPreview',valid);
  await command('assess '+JSON.stringify({policy,evidenceFileIds}));
  await command('repair-model '+renewed.selection.receiptId);
  assert.equal(sends,1);
  await command('repair-send confirm');
  await assert.rejects(command('repair-send confirm'),/Review the request/);
  assert.equal(sends,2);
  assert.match(lines.join('\n'),/configured Code fallback/);
  assert.match(lines.join('\n'),/Price = 90/);
  assert.equal((await call('file.open',{...scope,fileId})).text,source+'80\n');
  const next=await call('delivery.repairSave',{...valid,previewDigest:amended.previewDigest});
  assert.equal(next.verification,'retest_required');
  assert.equal(next.executionAllowed,false);
  assert.equal((await call('file.open',{...scope,fileId})).text,repair.text);
  await assert.rejects(call('delivery.tapPreview',input),{status:409});
});

test('explicit JUnit XML is checked by case, suite and aggregate before retaining only counts',()=>{
  const target={schemaVersion:1,kind:'delivery-checks',deliveryId:randomUUID(),revision:'1',bundleDigest:digest('bundle'),
    manifestDigest:digest('manifest'),contentDigest:digest('content'),stage:'candidate',checks:['unit','build']};
  const selection={format:'junit-xml',stage:'candidate',checkId:'unit',checkDigest:digest('test'),receiptId:'junit',observer:'dev',observedAt:1};
  const mixed='<?xml version="1.0" encoding="UTF-8"?>\n<testsuites tests="4" errors="1" failures="1" skipped="1">'+
    '<testsuite name="Cart" tests="3" errors="0" failures="1" skipped="1"><testcase classname="Price" name="default"/>'+
    '<testcase name="missing"><skipped/></testcase><testcase name="mismatch"><failure message="bad &amp; worse"><![CDATA[do not retain]]></failure></testcase>'+
    '<system-out>local output</system-out></testsuite><testsuite name="Other" tests="1" failures="0" errors="1">'+
    '<testcase name="crash"><error type="AssertionError"/></testcase></testsuite></testsuites>';
  for(const chain of ['jvm','swift','go','node','python']){
    const result=buildTapReport(target,selection,mixed,2,chain);
    assert.deepEqual(result.summary,{outcome:'failed',total:4,passed:1,failed:2,skipped:1});
    const {caseSetDigest,...totals}=result.report.checks[0].testReport!;
    assert.match(caseSetDigest!,/^[a-f0-9]{64}$/);
    assert.deepEqual(totals,{format:'junit-xml',total:4,passed:1,failed:2,skipped:1});
    assert.doesNotMatch(JSON.stringify(result),/local output|do not retain|AssertionError|Cart/);
  }
  const one='<testsuite name="Cart" tests="1" failures="0" errors="0"><testcase name="x"/></testsuite>';
  assert.deepEqual(buildTapReport(target,selection,one,2,'jvm').summary,onePass);
  assert.throws(()=>buildTapReport(target,{...selection,format:undefined},one,2,'jvm'));
  for(const raw of [mixed.replace('tests="4"','tests="5"'),mixed.replace('name="missing"','name="mismatch"'),
    mixed.replace('<skipped/>','<skipped/><failure/>'),mixed.replace('bad &amp;','&unknown;'),one.replace('tests="1"','tests="1" tests="1"'),
    one.replace('name="x"','name="x" status="failed"'),one.replace('/>','><timeout/></testcase>'),
    one.replace('errors="0"','errors="1"'),one.replace('errors="0"',''),one.slice(0,-2),one+one,'<!DOCTYPE testsuite>'+one]){
    assert.throws(()=>buildTapReport(target,selection,raw,2,'jvm'),raw.slice(-140));
  }
});
