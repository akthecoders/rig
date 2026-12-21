// Runs only inside verify-todo's disposable local installer profile.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {spawn} from 'node:child_process';

export async function verifyObservations({env,origin,key,call,projectId,openBrowser}){
  await call('trigger.import',{event:{id:'test-relay',type:'incident.triggered',reference:'QUEUE-21',title:'Queue delay',
    inputs:[{kind:'pager',text:'Review private service alert.'}]}});
  const pageTask=(await call('inbox.list')).items.find(t=>t.kind==='incident');
  const intake={workItemId:pageTask.workItemId,taskId:pageTask.taskId};
  const incoming=(await call('work.get',intake)).incoming;
  const {workItemId}=await call('work.create',{kind:'feature',title:'Adjust quota'});
  const {taskId}=await call('task.create',{workItemId,expectedRevision:'1',target:'checkout',objective:'Clarify quota'});
  const {sessionId}=await call('session.open',{workItemId,taskId});
  const scope={workItemId,taskId,sessionId},edit={...scope,expectedTaskRevision:'1'};
  const file=async(name,kind,text)=>(await call('file.import',{...scope,name,kind,text})).fileId;
  const fileId=await file('quota.ts','source','const quota = 3;');
  const {baseDigest}=await call('file.open',{...scope,fileId});
  await call('file.saveDraft',{...edit,expectedRevision:'0',fileId,baseDigest,text:'const quota = 5;'});
  const repository='daylist/quota',head='higher-limit',base='main',pr={title:'Raise quota',body:'Private details',rollback:'Restore original.'};
  const d=await call('delivery.prepare',{...edit,repository,base,head,fileIds:[fileId],plan:{
    summary:'Set a new quota',risks:['Resource use'],checks:['unit']},critique:{findings:[],openQuestions:[]},pr});
  const {deliveryId}=d;
  await call('delivery.review',{...edit,deliveryId,expectedRevision:d.revision,reviewDigest:d.reviewDigest});
  const observedAt=Date.now(),ids={provider:'github',repository,repoId:'11',accountId:'7'};
  const target={...ids,pullRequestId:'15',base,head,baseDigest:d.bundle.baseDigest,headDigest:d.bundle.headDigest,
    baseCommit:'a'.repeat(40),headCommit:'b'.repeat(40),protectionRevision:'3'};
  const ref={...ids,source:'branch_ref',observedAt},requiredChecks=['unit'];
  const branchTips={base:{...ref,ref:base,commit:target.baseCommit},head:{...ref,ref:head,commit:target.headCommit}};
  const decision=await file('policy.json','decision',JSON.stringify({schemaVersion:3,observedAt,target,branchTips,requiredChecks}));
  const job={jobId:'unit-1',name:'unit',attempt:1};
  const ci=await file('runs.json','ci',JSON.stringify({schemaVersion:2,target,observedAt,complete:true,inventory:[job],
    attempts:[{...job,runId:'run-1',result:'passed',receipt:'passed-1',headCommit:target.headCommit,baseCommit:target.baseCommit,observedAt}]}));
  const repo={id:11,full_name:repository,owner:{id:7}};
  const result={version:1,observedAt,branchTips,protection:{...ids,ref:base,protectionRevision:'3',requiredChecks,observedAt},
    pull:{id:303,number:15,url:'https://api.github.com/repos/'+repository+'/pulls/15',state:'open',draft:false,merged:false,
      closed_at:null,merged_at:null,updated_at:new Date(observedAt-1000).toISOString(),title:pr.title,body:pr.body,
      base:{repo,ref:base,sha:target.baseCommit},head:{repo,ref:head,sha:target.headCommit}}};
  const when=seconds=>new Date(observedAt-seconds*1000).toISOString();
  const url='https://api.github.com/repos/'+repository+'/actions/runs/21';
  const linked={id:303,number:15,base:{ref:base,sha:target.baseCommit,repo:{id:11}},head:{ref:head,sha:target.headCommit,repo:{id:11}}};
  const run={id:21,url,workflow_id:9,event:'pull_request',run_attempt:1,status:'completed',conclusion:'success',
    head_branch:head,head_sha:target.headCommit,created_at:when(150),run_started_at:when(120),updated_at:when(80),
    repository:repo,head_repository:repo,pull_requests:[linked]};
  const unit={id:123,name:'unit',run_id:21,run_attempt:1,run_url:url,head_sha:target.headCommit,status:'completed',
    conclusion:'success',started_at:when(110),completed_at:when(90)};
  const snapshot={schemaVersion:2,source:'github_actions',target,observedAt,currentRun:run,attempts:[
    {run,perPage:30,jobPages:[{page:1,response:{total_count:1,jobs:[unit]}}],testedBases:[{jobId:123,baseCommit:target.baseCommit}]}]};
  const history=await file('actions.json','ci',JSON.stringify(snapshot));
  let metrics=0,pulls=0,logs=0,runs=0,branches=0;
  const samples=now=>[
    [[now-210,'2.45'],[now-110,'1.00'],[now,'7.125']],
    [[now-250,'1'],[now-150,'1.00000000000000001'],[now-60,'1.25'],[now,'1.00000000000000002']],
    [[now-149,'2'],[now,'3']],
    [[now-245,'1'],[now-220,'2'],[now-75,'1'],[now,'2']]
  ];
  const relay=createServer((req,res)=>{
    assert.equal(req.method,'GET');
    for(const key of ['cookie','referer','authorization','proxy-authorization'])assert.equal(req.headers[key],undefined);
    assert.doesNotMatch(JSON.stringify([req.url,req.headers]),/private|QUEUE-21|higher-limit|Raise|quota\.ts/i);
    const url=new URL(req.url,'http://127.0.0.1');
    res.writeHead(200,{'Content-Type':'application/json'});
    if(req.url==='/repos/daylist/quota/branches/main/protection'){
      branches++;
      res.end(JSON.stringify({version:1,observedAt:Date.now(),repository:repo,branch:{name:base,commit:{sha:target.baseCommit}},
        protection:{url:'https://api.github.com'+req.url,required_status_checks:{strict:true,
          contexts:['unit'],checks:[{context:'unit',app_id:127}]}}}));return;
    }
    if(req.url==='/repos/daylist/quota/pulls/15'){pulls++;res.end(JSON.stringify(result));return}
    if(req.url==='/repos/daylist/quota/actions/runs/21'){
      runs++;
      res.end(JSON.stringify({version:1,observedAt:Date.now(),run:{...run,run_attempt:2,conclusion:'failure',
        run_started_at:when(55),updated_at:when(3)}}));return;
    }
    if(url.pathname==='/loki/api/v1/query'){
      assert.equal(url.searchParams.get('query'),'count_over_time({environment="test",service="router"} |= "error" [300s])');
      const at=url.searchParams.get('time');
      assert.match(at,/^\d+000000000$/);
      logs++;
      res.end(JSON.stringify({status:'success',data:{resultType:'vector',result:[{
        metric:{environment:'test',service:'router'},value:[Number(at.slice(0,-9)),'0']}]}}));return;
    }
    assert.equal(url.pathname,'/api/v1/query');
    assert.equal(url.searchParams.get('query'),'{__name__="queue_depth",environment="test",service="router"}[300s]');
    const now=Number(url.searchParams.get('time'));
    metrics++;
    res.end(JSON.stringify({status:'success',data:{resultType:'matrix',result:[{
      metric:{__name__:'queue_depth',environment:'test',service:'router'},values:samples(now)[(metrics-1)%4]}]}}));
  });
  relay.listen(0,'127.0.0.1');await once(relay,'listening');
  const port=String(relay.address().port);
  try{
    const {page,errors}=await openBrowser();
    await page.goto(origin+'/#key='+key);
    await page.locator('[data-act=workspace]').first().waitFor();
    const display=(t,session,tab)=>page.goto(origin+'/#workspace/'+[projectId,t.workItemId,t.taskId,session].join('/')+'?tab='+tab);
    const action=k=>page.locator('[data-action=relay-'+k+']');
    const confirm=action('read');
    await display(intake,incoming.sessionId,'signals');
    const chart=page.locator('[data-relay=metric]');
    await chart.locator('summary').first().click();
    for(const [name,value] of Object.entries({port,metric:'queue_depth',service:'router',environment:'test'}))
      await chart.locator('[name='+name+']').fill(value);
    await action('review').click();await confirm.waitFor();assert.equal(metrics,0);
    await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    assert.equal(await confirm.isVisible(),false);
    await action('review').click();await confirm.click();
    await chart.getByText('7.125',{exact:true}).waitFor();
    assert.equal(metrics,1);assert.equal(await confirm.isVisible(),false);
    assert.equal(await chart.locator('[data-metric-windows]').count(),0);
    for(const status of ['comparable','unknown','limited']){
      await action('clear').click();
      await chart.locator('[name=comparison]').selectOption('windows');
      await action('review').click();
      const receipt=page.waitForResponse(r=>r.url()===origin+'/api/workspace'&&r.request().postDataJSON().op==='incident.metricRead');
      await confirm.click();
      const {reading}=await (await receipt).json();
      assert.equal(reading.windows.status,status);
      const summary=chart.locator('[data-metric-windows="'+status+'"]');
      await summary.waitFor();
      if(status==='comparable'){
        assert.equal(reading.windows.earlier.count,2);
        assert.equal(reading.windows.later.count,2);
        assert.equal(reading.windows.earlier.last.at,reading.windows.splitAt);
        assert.equal(reading.windows.direction,'higher');
        assert.ok((await summary.innerText()).includes('Later final value · higher'));
        assert.ok((await summary.innerText()).includes('1.00000000000000002'));
      }else{
        assert.equal(reading.windows.direction,undefined);
        assert.doesNotMatch(await summary.innerText(),/Later final value/);
      }
    }
    assert.equal(metrics,4);
    await action('clear').click();
    const labels=chart.locator('[data-relay-label-summary]');
    const extra=chart.locator('form details');
    await labels.click();
    await extra.locator('[name=job]').fill('internal');
    await extra.locator('[name=region]').fill('west');
    await labels.click();
    assert.match(await labels.innerText(),/Prometheus.*job, region/);
    assert.doesNotMatch(await labels.innerText(),/internal|west/);
    await chart.locator('[name=observation]').selectOption('log');
    assert.match(await labels.innerText(),/Loki.*None selected/);
    assert.equal(await extra.locator('[name=job]').inputValue(),'');
    await chart.locator('[name=category]').selectOption('error');
    await chart.locator('[name=range]').selectOption('300');
    await action('review').click();await confirm.waitFor();
    assert.equal(logs,0);
    await confirm.click();
    await chart.locator('[data-log-count]').waitFor();
    assert.match(await chart.locator('[data-log-count]').innerText(),/\b0\b/);
    assert.equal(logs,1);
    await chart.locator('[name=observation]').selectOption('metric');
    assert.equal(await chart.locator('[data-log-count]').count(),0);
    assert.ok(await extra.locator('[name=region]').isVisible());
    assert.equal(await extra.locator('[name=job]').inputValue(),'internal');
    assert.equal(await extra.locator('[name=region]').inputValue(),'west');
    await display(scope,sessionId,'plan');
    await page.locator('[data-act=adaptive-delivery]').first().click();
    await page.locator('[data-ad-action=delivery-open]').first().click();
    await page.locator('[data-ad-action=prep-mode][data-id=evidence]').click();
    const form=page.locator('[data-ad-form=prep-correlate]');
    const policy=form.locator('[name=branchPolicyFileId]');
    await policy.selectOption(decision);await form.locator('[name=pipelineFileId]').selectOption(ci);
    const comparison=page.locator('[data-relay=pull]');
    const preview=async()=>{
      await form.locator('button[type=submit]').click();
      await comparison.locator('summary').click();
      await comparison.locator('[name=port]').fill(port);
      await action('review').click();await confirm.waitFor();
    };
    await preview();assert.equal(pulls,0);
    await policy.selectOption('');
    assert.equal(await comparison.count(),0);
    await policy.selectOption(decision);await preview();
    await confirm.click();
    await comparison.getByText('Pull request · reported match',{exact:true}).waitFor();
    assert.equal(pulls,1);
    await action('clear').click();
    await comparison.locator('[name=observation]').selectOption('branch');
    await action('review').click();await confirm.waitFor();
    assert.equal(branches,0);
    await confirm.click();
    await comparison.locator('[data-branch-status=names_match]').waitFor();
    assert.equal(branches,1);
    assert.doesNotMatch(await comparison.innerText(),/Private details/);
    await action('clear').click();
    await form.locator('[name=pipelineFileId]').selectOption(history);
    await form.locator('button[type=submit]').click();
    await comparison.locator('summary').first().click();
    await comparison.locator('[name=observation]').selectOption('actions');
    await comparison.locator('[name=port]').fill(port);
    await action('review').click();await confirm.waitFor();
    assert.equal(runs,0);
    await confirm.click();
    await comparison.locator('[data-actions-status=rerun]').waitFor();
    assert.equal(runs,1);
    assert.doesNotMatch(await comparison.innerText(),/Private details/);
    assert.deepEqual(errors,[]);
    console.log('Chrome · Prometheus, explicit Loki zero, pull observation and a later Actions rerun. Blur and changed evidence canceled prior reviews.');
    const inbox=(await call('inbox.list')).items;
    const open=t=>'/work '+(1+inbox.findIndex(v=>v.taskId===t.taskId));
    const metric='/observe metric '+port+' queue_depth 300 router test';
    const pull=['/observe pull',port,deliveryId,decision,ci].join(' ');
    const log='/observe log '+port+' error 300 router test';
    const actions=['/observe actions',port,deliveryId,decision,history].join(' ');
    const terminal=spawn('./rig',['studio'],{env,cwd:new URL('../',import.meta.url),timeout:12000});
    let output='';
    terminal.stdout.on('data',chunk=>output+=chunk);terminal.stderr.resume();
    const done=once(terminal,'close');
    terminal.stdin.end(['/work',open(intake),metric,'/incident timeline','/observe metric confirm',metric,'/observe metric confirm',
      '/observe metric confirm',...Array.from({length:3},()=>[metric+' --compare','/observe metric confirm']).flat(),log,'/observe metric confirm',log,'/observe log confirm','/observe log confirm',
      '/work',open(scope),pull,'/observe pull confirm','/observe pull confirm',
      ['/observe branch',port,deliveryId,decision,ci].join(' '),'/observe branch confirm',
      actions,'/observe cancel','/observe actions confirm',actions,'/observe actions confirm','/quit',''].join('\n'));
    const [code]=await done;
    assert.equal(code,0);
    assert.equal(metrics,8);assert.equal(pulls,2);assert.equal(logs,2);assert.equal(runs,2);assert.equal(branches,2);
    assert.match(output,/Later final value · higher/);
    assert.match(output,/Comparison unknown/);
    assert.match(output,/Comparison limited/);
    assert.ok(output.includes('1.00000000000000002'));
    assert.match(output,/GitHub branch protection · local relay/);
    assert.match(output,/7\.125/);
    assert.match(output,/PR reported match/);
    assert.match(output,/Reported matching lines · 0/);
    assert.match(output,/Run comparison · rerun/);
    assert.equal(output.match(/One read consumed/g)?.length,8);
    assert.doesNotMatch(output,/metricToken|logToken|pullToken|actionsToken|Private details/);
    console.log('Studio · interrupted review and replay denied, original incident and PR comparison available on explicit confirmation.');
  }finally{relay.closeAllConnections();relay.close()}
}
