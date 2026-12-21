// A reviewed event bridge bound exclusively to the disposable installer profile.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';

export async function verifyIncidentTrends({env,projectId,origin,key,call,settingsApi,openBrowser}){
  const now=Date.now(),at=n=>new Date(now-n*60_000).toISOString();
  const source='urn:rig:pagerduty:PSVC001',occurrence='TESTINC';
  const metric=(id,value,minutes,windowSeconds=60)=>({id,kind:'metrics',metric:'latency_p95_ms',source,occurrence,
    at:at(minutes),value,samples:450,windowSeconds,baseline:{at:at(30),samples:400,value:240,windowSeconds}});
  const webhook={event:{id:'practice01',event_type:'incident.triggered',resource_type:'incident',occurred_at:at(7),
    data:{id:occurrence,type:'incident',status:'triggered',service:{id:'PSVC001',type:'service_reference'}}}};
  const evidence=[metric('start',340,6),metric('first',830,4),metric('second',910,3),metric('last',780,2),
    metric('large',850,3,180)];
  let sample='newer',reads=0;
  const bridge=createServer((req,res)=>{
    assert.equal(req.headers.cookie,undefined);
    assert.equal(req.headers.authorization,undefined);
    if(req.url==='/incidents/'+occurrence){
      reads++;
      assert.equal(req.method,'GET');
      assert.doesNotMatch(JSON.stringify(req.headers),/PSVC001|Keep this|latency_p95_ms/);
      const change=sample==='conflict'?at(7):at(2);
      const incident={id:occurrence,self:'https://api.pagerduty.com/incidents/'+occurrence,type:'incident',
        status:'acknowledged',created_at:at(7),last_status_change_at:change,title:'Never project title or investigator details',
        service:{id:'PSVC001',type:'service_reference',self:'https://api.pagerduty.com/services/PSVC001'}};
      if(sample==='moved')incident.service.id='PSVC002';
      if(sample==='alias')incident.service.service_id='PSVC002';
      if(sample==='region')incident.self=incident.self.replace('api.pagerduty.com','api.eu.pagerduty.com');
      if(sample==='no-link')delete incident.service.self;
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({
        version:1,observedAt:Date.now()-(sample==='expired'?61000:0),instance:'local',incident
      }));return;
    }
    assert.equal(req.url,'/rig/v1/events');
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({version:2,instance:'local',webhook,evidence}));
  });
  bridge.listen(0,'127.0.0.1');await once(bridge,'listening');
  const feeds=(action,fields={})=>settingsApi('intake',{action,...fields});
  try{
    const config={url:'http://127.0.0.1:'+bridge.address().port+'/rig/v1/events',interval:5,format:'pagerduty-v3',
      subscription:{source,type:'incident.triggered',instance:'local',purpose:'incident',evidence:['metrics'],events:6,seconds:15}};
    const approval=await feeds('preview',{projectId,config});
    const {feed}=await feeds('start',{reviewId:approval.reviewId});
    let status=feed;
    for(let i=0;i<100&&status.running;i++){await delay(30);status=(await feeds('status')).feed}
    assert.equal(status.processed,6,JSON.stringify(status));
    const incident=(await call('inbox.list')).items.find(t=>t.kind==='incident');
    const {workItemId,taskId}=incident;
    const {incoming}=await call('work.get',{workItemId,taskId});
    const {sessionId}=incoming;
    assert.equal(incoming.investigation.total,6);
    const trends=incoming.providerHistory.assessment.telemetry.trends;
    assert.deepEqual(trends.map(row=>row.points.length),[4,1]);
    const pagerTarget={port:bridge.address().port,serviceId:'PSVC001',incidentId:occurrence,instance:'local'};
    const scope={workItemId,taskId,sessionId,basis:incoming.investigation.basis};
    const preview=async(target=pagerTarget)=>call('incident.pagerReview',{...scope,target});
    const read=pagerToken=>call('incident.pagerRead',{...scope,pagerToken});
    await assert.rejects(preview({...pagerTarget,instance:'other'}));
    await assert.rejects(preview({...pagerTarget,serviceId:'PSVC002'}));
    assert.equal(reads,0);
    for(sample of ['alias','moved','region','no-link','expired','conflict']){
      const prompt=await preview();
      if(sample==='expired'||sample==='conflict'){
        const result=await read(prompt.pagerToken);
        assert.equal(result.observation.status,sample==='expired'?'unknown':'conflict');
        assert.deepEqual(result.observation.effects,[]);
        assert.equal(result.observation.acknowledgementAllowed,false);
        assert.equal(result.observation.resolutionAllowed,false);
        assert.doesNotMatch(JSON.stringify(result),/Never project|investigator details/);
      }else await assert.rejects(read(prompt.pagerToken));
      await assert.rejects(read(prompt.pagerToken));
    }
    assert.equal(reads,6);
    sample='newer';
    const {page,errors}=await openBrowser();
    await page.goto(origin+'/#key='+key);
    await page.locator('[data-act=workspace]').first().waitFor();
    await page.goto(origin+'/#workspace/'+[projectId,workItemId,taskId,sessionId].join('/')+'?tab=signals');
    const plot=page.locator('[data-trend-plot]'),details=page.locator('[data-trend-reading]');
    const series=page.locator('[data-trend-series]');
    await plot.waitFor();
    const notice=page.locator('[data-incident-updates]'),toggle=notice.locator('[data-action=incident-details]');
    await toggle.waitFor();
    assert.match(await toggle.innerText(),/1 unread incident/);
    await toggle.click();
    await notice.locator('article').waitFor();
    assert.match(await notice.innerText(),/6 of 6 snapshots unread/);
    assert.equal((await call('work.get',{workItemId,taskId})).unreviewed,true);
    const review=page.locator('[data-incident-review]');
    await review.locator('summary').click();
    assert.equal(await review.locator('ol li').count(),6);
    assert.match(await review.innerText(),/Suggested next checks/);
    assert.match(await details.innerText(),/780/);
    await plot.press('Home');
    assert.match(await details.innerText(),/340/);
    await plot.press('ArrowRight');
    assert.match(await details.innerText(),/830/);
    assert.match(await details.innerText(),/Gap after/);
    await series.selectOption('1');
    assert.match(await details.innerText(),/850/);
    await series.selectOption('0');
    await plot.press('End');
    await plot.press('ArrowLeft');
    assert.match(await details.innerText(),/910/);
    await page.locator('#unote').fill('Keep this unsent note.');
    // A different incident arrives while the editor is focused. The
    // notification renews independently, without an inbox refresh.
    await call('trigger.import',{event:{id:'extra-incident',type:'incident.triggered',reference:'QUEUE-25',title:'Second service alarm',
      inputs:[{kind:'pager',text:'No title or notes from a different task in the indicator.'}]}});
    await notice.getByText(/2 unread incidents/).waitFor({timeout:8000});
    assert.equal(await page.locator('#unote').evaluate(node=>document.activeElement===node),true);
    assert.equal(await page.locator('#unote').inputValue(),'Keep this unsent note.');
    assert.equal(await notice.locator('article').count(),0);
    await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    assert.equal(await notice.innerText(),'');
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await notice.getByText(/2 unread incidents/).waitFor();
    const load=page.waitForResponse(r=>r.url()===origin+'/api/workspace'&&r.request().postDataJSON().op==='work.get');
    await page.locator('[data-act=incident-refresh]').click();
    assert.ok((await load).ok());
    await page.locator('[data-provider-section]:not([aria-busy])').waitFor();
    assert.equal(await page.locator('#unote').inputValue(),'Keep this unsent note.');
    assert.equal(await review.locator('details[open]').count(),1);
    assert.match(await details.innerText(),/910/);
    const relay=page.locator('[data-relay=metric]');
    await relay.locator('summary').first().click();
    await relay.locator('[name=observation]').selectOption('pager');
    const field=name=>relay.locator('[name='+name+']');
    for(const [name,value] of Object.entries({port:bridge.address().port,serviceId:'PSVC001',incidentId:occurrence,pagerInstance:'local'}))
      await field(name).fill(String(value));
    const inspect=relay.locator('[data-action=relay-review]'),confirm=relay.locator('[data-action=relay-read]');
    await inspect.click();
    await confirm.waitFor();
    assert.equal(reads,6);
    await field('incidentId').fill('ANOTHER');
    assert.equal(await confirm.isVisible(),false);
    assert.equal(reads,6);
    await field('incidentId').fill(occurrence);
    await inspect.click();await confirm.click();
    await relay.locator('[data-pager-status=newer]').waitFor();
    assert.equal(reads,7);
    assert.match(await relay.innerText(),/Relay state · acknowledged/);
    assert.doesNotMatch(await relay.innerText(),/Never project|investigator details/);
    assert.equal(await page.locator('#unote').inputValue(),'Keep this unsent note.');
    assert.equal((await call('work.get',{workItemId,taskId})).incoming.investigation.basis,scope.basis);
    if(process.env.RIG_TREND_SCREENSHOT==='1'){
      await page.locator('[data-incident-trend]').screenshot({path:'build/rig-trends.png'});
    }
    assert.deepEqual(errors,[]);
    const index=(await call('inbox.list')).items.findIndex(t=>t.taskId===taskId);
    const terminal=spawn('./rig',['studio'],{env,timeout:15000,cwd:new URL('../',import.meta.url)});
    let output='';
    terminal.stdout.on('data',chunk=>output+=chunk);terminal.stderr.resume();
    terminal.stdin.end('/work\n/work '+(index+1)+'\n/updates\n/incident timeline\n/do what changed in this incident\n/signals latency 60\n/do read this chart\n/observe pager '+bridge.address().port+' PSVC001 TESTINC local\n/observe pager confirm\n/observe pager confirm\n/quit\n');
    const [code]=await once(terminal,'close');
    assert.equal(code,0);
    assert.match(output,/2 verified unread incidents/);
    assert.match(output,/Private incident review/);
    assert.match(output,/6 saved inputs/);
    assert.match(output,/910 from 450 samples/);
    assert.match(output,/Reported 780 from 450 samples/);
    assert.match(output,/baseline 240/);
    assert.match(output,/PagerDuty comparison · newer/);
    assert.doesNotMatch(output,/Never project|investigator details|pagerToken/);
    assert.equal(reads,8);
    console.log('Chrome and Studio · scoped monitoring import, two durations, keyboard selection, preserved note, same newest measurement and supplied baseline.');
  }finally{await feeds('stop').catch(()=>{});bridge.closeAllConnections();bridge.close()}
}
