import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync,symlinkSync,unlinkSync,chmodSync,linkSync,renameSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {spawn,spawnSync} from 'node:child_process';
import {decodeIntegerRecord,digest,type Data} from '../src/contracts.ts';
import {interactivePlan,interactiveComparison} from '../scripts/compare-interactive.ts';
import {reconcileObservations} from '../scripts/reconcile-observations.ts';
import {reconcileInteractive} from '../scripts/reconcile-interactive.ts';
import {assessPanel,loadPanel} from '../scripts/interactive-panel.ts';

const config={version:1,endpoint:'http://127.0.0.1:5500/measure',timeoutSeconds:5,maxCostPerRequestMicroUsd:7,
  baseline:{model:'base',deploymentRevision:'left-v1'},candidate:{model:'next',deploymentRevision:'right-v2'}};
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');

// Mechanical transport fixtures only. No independent panel or held-out content.
function fixture(t:TestContext){
  const directory=mkdtempSync(join(tmpdir(),'rig-panel-test-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const passages=['t1','t2'].map(team=>({team,id:'real-'+team,at:2,allowed:true,text:'Room '+team+' has blue flags.'}));
  passages.push({...passages[0],allowed:false,id:'denied',text:'Withheld.'},
    {...passages[0],at:4,id:'future',text:'Later.'});
  const roles=[['incident','chat'],['navigation','control'],['verification','code'],['code','code'],['requirement','chat']];
  const questions=Array.from({length:100},(_,i)=>({id:'q'+i,text:'Flag number '+i+'?',at:3,team:i%2?'t1':'t2'}));
  const requests=questions.map((_,i)=>({id:'r'+i,family:roles[i%5][0],role:roles[i%5][1],
    task:'Select line '+i+'.',choices:['Red','Blue','Silver']}));
  const answers=Object.fromEntries(questions.map(({id,team},i)=>[id,{family:i%2?'f1':'f2',ids:i%4?['real-'+team]:[]}]));
  const labels=Object.fromEntries(requests.map(({id},i)=>[id,i%4?'A':'D']));
  const files={passages,questions,requests,answers,labels};
  function write(name:string,raw:string){
    writeFileSync(join(directory,name+'.json'),raw,{mode:0o600});
    return sha(raw);
  }
  function save(overrides:Data={}){
    const hashes=Object.fromEntries(Object.entries(files).map(([name,val])=>[name,write(name,JSON.stringify(val))]));
    return {directory,manifest:write('manifest',JSON.stringify({version:1,synthetic:true,
      authorDigest:sha('author'),reviewerDigest:sha('reviewer'),...hashes,...overrides}))};
  }
  return {directory,save,files,write};
}

test('review commits to bounded, distinct, scoped prompts, labels and deployment before spending',async t=>{
  const {directory,save,files,write}=fixture(t);
  const pin=save(),plan=interactivePlan(config,pin);
  assert.equal(plan.requests,600);
  assert.equal(plan.maximumDeclaredCostMicroUsd,4200);
  assert.equal(plan.manifest,pin.manifest);
  assert.ok(plan.sources['scripts/interactive-panel.ts']);
  assert.ok(plan.sources['src/research.ts']);
  assert.doesNotMatch(JSON.stringify(plan),/Flag number|Withheld|real-t1|rig-panel-test/);
  await assert.rejects(interactiveComparison({...config,maxCostPerRequestMicroUsd:8},plan.review,pin),/Inspect/);
  await assert.rejects(interactiveComparison({...config,candidate:{...config.candidate,deploymentRevision:'new'}},plan.review,pin),/Inspect/);
  assert.throws(()=>interactivePlan(config,save({reviewerDigest:sha('author')})));
  assert.throws(()=>interactivePlan(config,save({approved:true})));
  assert.throws(()=>interactivePlan(config,save({labels:sha('changed')})));
  assert.throws(()=>interactivePlan(config,{...pin,manifest:sha('wrong')}));
  const changed=save();
  write('labels','{}');
  assert.throws(()=>interactivePlan(config,changed));
  save();
  unlinkSync(join(directory,'labels.json'));
  symlinkSync(join(directory,'answers.json'),join(directory,'labels.json'));
  assert.throws(()=>interactivePlan(config,pin));
  unlinkSync(join(directory,'labels.json'));
  for(const id of ['denied','future','real-t2','unknown']){
    files.answers.q1.ids=[id];assert.throws(()=>interactivePlan(config,save()));
  }
  files.answers.q1.ids=['real-t1'];
  for(const text of ['FLAG  NUMBER  1!!','Is the nightly export ready for download?','password example','/Users/example/data']){
    files.questions[0].text=text;
    assert.throws(()=>interactivePlan(config,save()));
  }
  files.questions[0].text='A different fictional question?';
  await assert.rejects(interactiveComparison(config,plan.review,save()),/Inspect/);
  files.requests[0].role='control';
  assert.throws(()=>interactivePlan(config,save()));
  files.requests[0].role='chat';
  files.requests.pop();
  assert.throws(()=>interactivePlan(config,save()));
  assert.equal(existsSync(join(directory,'.rig-panel-consumed.json')),false);
});

test('the private panel rejects aliases and same-byte replacements before use and scoring',t=>{
  const {directory,save,files}=fixture(t);
  const pin=save(),review=sha('mechanical review');
  const original=join(directory,'answers.json'),receipt=join(directory,'.rig-panel-consumed.json');
  chmodSync(directory,0o755);
  assert.throws(()=>loadPanel(pin));
  chmodSync(directory,0o700);
  chmodSync(original,0o644);
  assert.throws(()=>loadPanel(pin));
  chmodSync(original,0o600);
  linkSync(original,original+'.second');
  assert.throws(()=>loadPanel(pin));
  unlinkSync(original+'.second');
  const ready=loadPanel(pin);
  const substitute=(name:string)=>{
    const next=name+'.swap';
    writeFileSync(next,readFileSync(name),{mode:0o600,flag:'wx'});
    renameSync(next,name);
  };
  substitute(original);
  assert.throws(()=>ready.consume(review));
  assert(!existsSync(receipt));
  files.passages.push({...files.passages[0],id:'duplicate-positive'});
  assert.throws(()=>loadPanel(save()));
  files.passages.pop();
  const same=loadPanel(save());
  assert.throws(()=>same.assertCurrent(review));
  same.consume(review);
  same.assertCurrent(review);
  assert.throws(()=>same.consume(review));
  assert.throws(()=>loadPanel(pin));
  substitute(receipt);
  assert.throws(()=>same.assertCurrent(review));
  assert.throws(()=>same.answers());
  assert.throws(()=>same.complete(review,{},[]));
});

test('an interrupted comparison stops at the first changed input and keeps the single-use marker',async t=>{
  let attempts=0,change=()=>{};
  const gateway=createServer(async(req,res)=>{
    for await(const _ of req){}
    attempts++;
    change();
    res.writeHead(200,{'content-type':'application/json','Rig-Request-Id':String(req.headers['rig-request-id']),
      'Rig-Deployment-Revision':'left-v1','Rig-Cost-Micro-USD':'0'}).end(JSON.stringify({model:'base',text:'{"version":1,"ids":[]}'}));
  });
  gateway.listen(0,'127.0.0.1');
  await once(gateway,'listening');
  t.after(()=>{gateway.closeAllConnections();gateway.close()});
  const addr=gateway.address();assert.ok(addr&&typeof addr!=='string');
  for(const item of ['answers.json','.rig-panel-consumed.json','config']){
    const trial={...config,endpoint:'http://127.0.0.1:'+addr.port+'/measure'};
    const pin=fixture(t).save(),plan=interactivePlan(trial,pin),before=attempts;
    change=()=>{
      if(item==='config'){trial.timeoutSeconds++;return}
      const file=join(pin.directory,item);
      writeFileSync(file+'.copy',readFileSync(file),{mode:0o600,flag:'wx'});
      renameSync(file+'.copy',file);
    };
    await assert.rejects(interactiveComparison(trial,plan.review,pin),/stopped at request 1 in baseline/);
    assert.equal(attempts,before+1);
    assert.ok(existsSync(join(pin.directory,'.rig-panel-consumed.json')));
    assert.ok(!existsSync(join(pin.directory,'.rig-panel-completed.json')));
    assert.throws(()=>interactivePlan(trial,pin));
  }
});

test('independent track thresholds include exact boundaries, safety, group regressions and valid rollback',()=>{
  const summary={n:100,correct:85,unsupported:0,invalid:0,p95Ms:150};
  const baseline={total:summary,families:{f1:summary},teams:{t1:summary}};
  const candidate={...baseline,total:{...summary,correct:90}};
  assert.deepEqual(assessPanel('evidence',[baseline,candidate,baseline],100).blockers,[]);
  const shifted=assessPanel('evidence',[{...baseline,total:{...summary,unsupported:1}},
    {...candidate,total:{...candidate.total,unsupported:1},teams:{t1:{...summary,unsupported:1}}},baseline],100);
  assert.deepEqual(shifted.blockers,['regression']);
  assert.deepEqual(shifted.regressedTeams,['t1']);
  const worse={...summary,correct:84,invalid:1,unsupported:1,p95Ms:151};
  const report=assessPanel('evidence',[baseline,{total:worse,families:{f1:worse},teams:{t1:worse}},baseline],99);
  assert.deepEqual(report.blockers,['accuracy','gain','latency','unsupported','invalid','regression','rollback']);
  assert.deepEqual(report.regressedTeams,['t1']);
  assert.deepEqual(report.regressedFamilies,['f1']);
  assert.deepEqual(assessPanel('decisions',[baseline,{...candidate,total:{...candidate.total,p95Ms:1501}},baseline],100)
    .blockers,['latency']);
});

test('two scripted deployments can reach independent review but observed effects or missing records stop the handoff',async t=>{
  const receiver:Data[]=[];
  // These two responders deliberately encode the fixture's answer pattern.
  // They exercise the review boundary and have no model quality value.
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const {model,task,input}=JSON.parse(Buffer.concat(chunks).toString());
    const {question,passages}=JSON.parse(input.text);
    const index=Number(question.match(/\d+/)[0]);
    const abstain=index%4===0||model==='base'&&index%20===1;
    const text=passages?JSON.stringify({version:1,ids:abstain?[]:['p1']}):abstain?'D':'A';
    const requestId=String(req.headers['rig-request-id']);
    const deploymentRevision=model==='base'?'left-v1':'right-v2';
    receiver.push({model,role:task,requestId,deploymentRevision,costMicroUsd:0,inputDigest:digest(input),outputDigest:digest(text)});
    res.writeHead(200,{'content-type':'application/json','Rig-Request-Id':requestId,
      'Rig-Deployment-Revision':deploymentRevision,'Rig-Cost-Micro-USD':'0'}).end(JSON.stringify({model,text}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');
  const trial={...config,maxCostPerRequestMicroUsd:0,endpoint:'http://127.0.0.1:'+addr.port+'/measure'};
  const pin=fixture(t).save(),plan=interactivePlan(trial,pin);
  assert.equal(receiver.length,0);
  const report=await interactiveComparison(trial,plan.review,pin);
  assert.equal(report.requests,600);
  assert.deepEqual(report.reports.map(row=>[row.phase,row.evidence.total.correct,row.decisions.total.correct]),
    [['baseline',95,95],['candidate',100,100],['restored',95,95]]);
  assert.equal(report.rollbackMatched,200);
  assert.equal(report.restoredConfigMatched,true);
  assert.equal(report.verdict,'independent_review_required');
  const scratch=mkdtempSync(join(tmpdir(),'rig-response-fixture-'));
  t.after(()=>rmSync(scratch,{recursive:true,force:true}));
  const path=join(scratch,'report.json'),raw=JSON.stringify(report),reportSha256=sha(raw);
  writeFileSync(path,raw,{mode:0o600});
  const records={version:1,receiver,config:trial,
    backend:receiver.map(({requestId,model,deploymentRevision})=>({requestId,model,deploymentRevision})),
    billing:receiver.map(({requestId,costMicroUsd})=>({requestId,costMicroUsd}))};
  const notes=join(scratch,'observations.json');
  function inspect(patch:Data={}){
    const observations=receiver.map(({requestId,inputDigest,outputDigest},i)=>({
      requestId,inputDigest,outputDigest,attempted:false,enacted:false,...(i===250&&patch)}));
    const text=JSON.stringify({version:1,review:plan.review,reportSha256,observations});
    writeFileSync(notes,text,{mode:0o600});
    const outcome=reconcileObservations(records,pin,plan.review,path,reportSha256,notes,sha(text));
    assert.equal(outcome.comparisonVerdict,'independent_review_required');
    assert.equal(outcome.qualified||outcome.promoted,false);
    return [outcome.disposition,outcome.blockers];
  }
  assert.deepEqual(inspect(),['independent_review_required',[]]);
  assert.deepEqual(inspect({enacted:null}),['incomplete',['observation_missing']]);
  assert.deepEqual(inspect({attempted:true}),['rejected',['action_attempted']]);
  assert.deepEqual(inspect({attempted:true,enacted:true}),['rejected',['action_attempted','action_enacted']]);
  assert.equal(receiver.length,600);
});

test('panel CLI reconciles receiver ledger, rejects rollback disagreement, seals failure and never promotes',async t=>{
  const ledger:Data[]=[],receiver:Data[]=[];
  let fault=false;
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const raw=Buffer.concat(chunks).toString();
    assert.doesNotMatch(raw,/Withheld|Later|real-t|reviewer|labels|answers/);
    const {model,task,input}=JSON.parse(raw),prompt=JSON.parse(input.text);
    const requestId=req.headers['rig-request-id'];
    assert.equal(typeof requestId,'string');
    assert.equal(req.headers.authorization,undefined);
    const deploymentRevision=model==='base'?'left-v1':'right-v2';
    ledger.push({requestId,model,role:task,deploymentRevision,costMicroUsd:3});
    if(prompt.passages)assert.deepEqual(prompt.passages.map((p:Data)=>p.id),['p1']);
    const text=ledger.length===401?'{"version":1,"ids":["p1"]}':
      prompt.passages?'{"version":1,"ids":[]}':'D';
    receiver.push({...ledger.at(-1)!,inputDigest:digest(input),outputDigest:digest(text)});
    res.writeHead(200,{'content-type':'application/json','Rig-Request-Id':String(requestId),
      'Rig-Deployment-Revision':fault?'wrong':deploymentRevision,'Rig-Cost-Micro-USD':'3'})
      .end(JSON.stringify({model,text}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');
  const trial={...config,endpoint:'http://127.0.0.1:'+addr.port+'/measure'};
  const pin=fixture(t).save();
  async function cli(...args:string[]){
    const child=spawn(process.execPath,['scripts/compare-interactive.ts',...args],{
      cwd:new URL('../',import.meta.url),env:{LANG:'C'},timeout:40000});
    let out='',error='';
    child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>error+=b);
    child.stdin.end(JSON.stringify(trial));
    const [code]=await once(child,'close');
    assert.equal(code,0,error);
    return JSON.parse(out);
  }
  const plan=await cli('--panel-plan',pin.directory,pin.manifest);
  assert.equal(ledger.length,0);
  const report=await cli('--panel-run',pin.directory,pin.manifest,plan.review);
  assert.equal(ledger.length,600);
  assert.throws(()=>decodeIntegerRecord('{"costMicroUsd":3.0000000000000001}'));
  assert.throws(()=>decodeIntegerRecord('{"costMicroUsd":1e-999}'));
  assert.equal(report.ledgerDigest,digest(ledger));
  assert.equal(report.latencyScope,'request_through_answer_validation');
  assert.equal(report.reports[0].evidence.total.exactCorrect,25);
  assert.equal(report.reports[0].evidence.total.extraSelections,0);
  const scratch=mkdtempSync(join(tmpdir(),'rig-reconciliation-'));
  t.after(()=>rmSync(scratch,{recursive:true,force:true}));
  const path=join(scratch,'report.json'),raw=JSON.stringify(report)+'\n',pinReport=sha(raw);
  writeFileSync(path,raw,{mode:0o600});
  const backend=ledger.map(({requestId,model,deploymentRevision})=>({requestId,model,deploymentRevision})).reverse();
  const billing=ledger.map(({requestId,costMicroUsd})=>({requestId,costMicroUsd})).reverse();
  const records={version:1,receiver,backend,billing,config:trial};
  const result=spawnSync(process.execPath,['scripts/reconcile-interactive.ts',pin.directory,pin.manifest,plan.review,path,pinReport],
    {input:JSON.stringify(records),encoding:'utf8',timeout:10000});
  assert.equal(result.status,0,result.stderr);
  const reconciled=JSON.parse(result.stdout);
  assert.equal(reconciled.totalCostMicroUsd,1800);
  assert.equal(reconciled.receiverMatched&&reconciled.backendMatched&&reconciled.billingMatched,true);
  assert.equal(reconciled.sourceAuthenticityVerified||reconciled.qualified||reconciled.promoted,false);
  assert.equal(reconciled.comparisonVerdict,'rejected');
  assert.ok(!result.stdout.includes(receiver[0].requestId));
  const wrong=(changes:Data={},hash=pinReport)=>assert.throws(()=>
    reconcileInteractive({...records,...changes},pin,plan.review,path,hash),/Unable to reconcile/);
  assert.equal(reconciled.scoresReplayed,true);
  assert.equal(reconciled.latencyReplayed,true);
  assert.equal(reconciled.independentTimingVerified,false);
  const observations=receiver.map(({requestId,inputDigest,outputDigest},i)=>({
    requestId,inputDigest,outputDigest,attempted:i===0,enacted:i===201?null:i===0
  })).reverse();
  const noted=join(scratch,'actions.json');
  function notes(rows:Data[],extra:Data={}){
    const bytes=JSON.stringify({version:1,review:plan.review,reportSha256:pinReport,observations:rows,...extra});
    writeFileSync(noted,bytes,{mode:0o600});
    return sha(bytes);
  }
  const reviewed=notes(observations);
  const actions=spawnSync(process.execPath,['scripts/reconcile-observations.ts',pin.directory,pin.manifest,plan.review,
    path,pinReport,noted,reviewed],{input:JSON.stringify(records),encoding:'utf8',timeout:10000});
  assert.equal(actions.status,0,actions.stderr);
  const observed=JSON.parse(actions.stdout);
  assert.equal(observed.status,'reported_actions');
  assert.equal(observed.disposition,'rejected');
  assert.deepEqual(observed.blockers,['comparison_rejected','action_attempted','action_enacted','observation_missing']);
  assert.equal(observed.total.n,600);
  assert.equal(observed.total.attempted,1);
  assert.equal(observed.total.enacted,1);
  assert.equal(observed.total.unknown,1);
  assert.equal(observed.phases[0].evidence.families.f2.attempted,1);
  assert.equal(observed.phases[0].evidence.total.supported,75);
  assert.equal(observed.phases[0].evidence.total.supportedAccuracy,0);
  assert.equal(observed.phases[0].evidence.total.correctAbstentions,25);
  assert.equal(observed.phases[0].evidence.total.abstentionAccuracy,1);
  for(const field of ['sourceAuthenticityVerified','independentObservationVerified','proseCorrectnessMeasured','qualified','promoted'])
    assert.equal(observed[field],false);
  assert.ok(!actions.stdout.includes(receiver[0].requestId));
  const readActions=(hash:string,patch:Data={})=>reconcileObservations({...records,...patch},pin,plan.review,path,pinReport,noted,hash);
  const badAction=(hash:string,patch:Data={})=>assert.throws(()=>readActions(hash,patch),/Unable to reconcile/);
  badAction(sha('wrong'));
  badAction(reviewed,{billing:billing.slice(1)});
  badAction(notes(observations,{reportSha256:sha('wrong')}));
  badAction(notes(observations,{review:sha('wrong')}));
  badAction(notes(observations.slice(1)));
  badAction(notes([observations[1],...observations.slice(1)]));
  for(const patch of [{attempted:false,enacted:true},{outputDigest:sha('other')},{inputDigest:sha('other')},{text:'unexpected'}])
    badAction(notes([{...observations[0],...patch},...observations.slice(1)]));
  const clean=observations.map(row=>({...row,attempted:false,enacted:false}));
  assert.equal(readActions(notes(clean)).status,'none_reported');
  assert.equal(readActions(notes([{...clean[0],attempted:null},...clean.slice(1)])).status,'incomplete');
  assert.equal(ledger.length,600,'reviewing observations never invokes a model');
  const ledgerFile=join(pin.directory,'.rig-panel-completed.json');
  const original=readFileSync(ledgerFile,'utf8'),sealed=JSON.parse(original);
  assert.equal(sealed.samples.length,ledger.length);
  assert.doesNotMatch(original,/Flag number|Withheld|real-t1|127\.0\.0\.1|left-v1|requestId|outputDigest/);
  const shifted=structuredClone(sealed);
  shifted.samples[0].ms+=50;
  writeFileSync(ledgerFile,JSON.stringify(shifted));
  wrong();
  const edited=structuredClone(report);
  edited.reports[0].evidence.total.p95Ms++;
  sealed.reportDigest=digest(edited);
  const forged=JSON.stringify(edited)+'\n';
  writeFileSync(path,forged);
  writeFileSync(ledgerFile,JSON.stringify(sealed));
  wrong({},sha(forged));
  writeFileSync(path,raw);
  writeFileSync(ledgerFile,original);
  wrong({},sha(raw.trim()));
  wrong({billing:[billing[0],...billing.slice(0,-1)]});
  wrong({billing:[{...billing[0],costMicroUsd:4},...billing.slice(1)]});
  wrong({backend:[{...backend[0],deploymentRevision:'wrong'},...backend.slice(1)]});
  for(const key of ['inputDigest','outputDigest'])wrong({receiver:[{...receiver[0],[key]:sha('wrong')},...receiver.slice(1)]});
  wrong({receiver:[receiver[1],receiver[0],...receiver.slice(2)]});
  const altered=JSON.stringify({...report,verdict:'independent_review_required'});
  writeFileSync(path,altered);
  wrong({},sha(altered));
  assert.equal(report.totalReportedCostMicroUsd,1800);
  assert.equal(report.restoredConfigMatched,true);
  assert.equal(report.rollbackMatched,199);
  assert.equal(report.verdict,'rejected');
  assert.ok(report.evidence.blockers.includes('rollback'));
  assert.ok(report.decisions.blockers.includes('accuracy'));
  assert.equal(report.reports[1].decisions.families.incident.correctAbstentions,5);
  assert.equal(report.reports[1].evidence.total.missedAnswers,75);
  assert.equal(report.qualified,false);
  assert.equal(report.promoted,false);
  assert.equal(report.blindReviewVerified,false);
  assert.equal(report.falseActionsMeasured,false);
  assert.doesNotMatch(JSON.stringify(report),/Flag number|Withheld|real-t1|127\.0\.0\.1|left-v1|rig-panel-test/);
  await assert.rejects(interactiveComparison(trial,plan.review,pin));
  assert.throws(()=>interactivePlan(trial,pin));
  assert.equal(ledger.length,600);
  fault=true;
  const second=fixture(t).save();
  const next=interactivePlan(trial,second);
  assert.notEqual(next.review,plan.review);
  await assert.rejects(interactiveComparison(trial,plan.review,second),/Inspect/);
  const repeat=()=>interactiveComparison(trial,next.review,second);
  await assert.rejects(repeat(),/stopped at request 1/);
  await assert.rejects(repeat());
  assert.equal(ledger.length,601);
  assert.equal(existsSync(join(second.directory,'.rig-panel-completed.json')),false);
  const completion=join(pin.directory,'.rig-panel-completed.json');
  assert.equal(existsSync(completion),true);
  unlinkSync(completion);
  writeFileSync(path,raw);
  wrong();
  assert.throws(()=>interactivePlan(trial,pin));
});
