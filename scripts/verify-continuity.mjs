// Child of the opt-in Swift three-client test. Accept only its throwaway
// fixture profile, never the operator's running instance or a supplied URL.
import assert from 'node:assert/strict';
import {realpathSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {createRequire} from 'node:module';
import {startWeb} from './web.ts';
import {invoke} from '../src/client.ts';

let stage='fixture';
async function interrupt(projectId,contextId){
  // A genuinely incoming alert while Mac is editing, before the draft has been parked.
  stage='monitoring export';
  const fingerprint='011ffde443172909',labels={job:'parcel-gateway',route:'publish'};
  const bundle={version:1,asOf:'2026-12-20T12:09:30Z',maxAgeSeconds:120,
    alertmanager:{sourceId:'parcel-notifier',capturedAt:'2026-12-20T12:09:23Z',fingerprint,
      webhook:{version:'4',status:'firing',truncatedAlerts:0,alerts:[
        {status:'firing',fingerprint,startsAt:'2026-12-20T12:08:02Z',annotations:{summary:'Hidden delivery detail'}}]}},
    prometheus:{sourceId:'parcel-metrics',unit:'milliseconds',labels,
      response:{status:'success',data:{resultType:'vector',result:[
        {metric:{...labels,process:'test-process-42'},value:[Date.parse('2026-12-20T12:09:12Z')/1000,'1375']}]}}}};
  const converted=spawnSync(process.execPath,['scripts/incident-envelope.ts'],{
    input:JSON.stringify(bundle),encoding:'utf8',timeout:8000});
  assert.equal(converted.status,0);
  const event=JSON.parse(converted.stdout);
  assert.doesNotMatch(converted.stdout,/Hidden delivery|test-process-42|011ffde443172909/);
  const feed=createServer((req,res)=>{
    if(req.method!=='GET'||req.url!=='/rig/v1/events'||req.headers.authorization!=='Bearer fictional-parcel')
      return res.writeHead(403).end();
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({version:1,
      events:[{...event,source:'urn:other'},event,event]}));
  });
  stage='duplicate page';
  feed.listen(0,'127.0.0.1');await once(feed,'listening');
  try{
    const config={url:'http://127.0.0.1:'+feed.address().port+'/rig/v1/events',interval:5,token:'fictional-parcel',
      subscription:{source:event.source,type:event.type,purpose:'incident',events:4,seconds:30}};
    await invoke('feed.start',{contextId,config},projectId);
    try{
      let status;
      for(let i=0;i<120;i++){
        status=await invoke('feed.status',{contextId});
        if(status.enrollment?.duplicates||!status.running)break;
        await delay(20);
      }
      assert.equal(status.processed,1);
      assert.equal(status.enrollment.duplicates,1);
      assert.equal(status.enrollment.filtered,1);
    }finally{await invoke('feed.stop',{contextId})}
    const rows=(await invoke('work.list',{contextId},projectId)).items.filter(item=>item.reference===event.data.reference);
    assert.equal(rows.length,1);
    assert.match(rows[0].taskId,/^[a-f0-9-]{36}$/i);
    console.log(rows[0].taskId);
  }finally{feed.closeAllConnections();feed.close()}
}

async function exercise(){
  const home=realpathSync(process.env.HARNESS_HOME);
  assert.equal(home,process.env.HOME);
  assert.match(home,/^\/private\/tmp\/rig-timing-[a-f0-9-]{36}$/i);
  const pageMode=process.argv[2]==='--page';
  const ids=process.argv.slice(pageMode?3:2);
  assert.equal(ids.length,5);
  for(const id of ids)assert.match(id,/^[a-f0-9-]{36}$/i);
  const [projectId,workItemId,taskId,sessionId,fileId]=ids;
  const {contextId,projects}=await invoke('project.list');
  assert.ok(projects.some(item=>item.id===projectId&&item.name==='Parcel drill'));
  const scope={contextId,workItemId,taskId,sessionId,fileId};
  if(pageMode){
    const current=await invoke('file.open',scope,projectId);
    assert.equal(current.name,'tests/boundary.ts');
    return interrupt(projectId,contextId);
  }
  const before=await invoke('file.open',scope,projectId);
  assert.equal(before.name,'tests/boundary.ts');
  assert.equal(before.text,'// from Mac · 5 MB');
  stage='browser';
  const {chromium}=createRequire(realpathSync(process.env.RIG_PLAYWRIGHT))('playwright');
  const app=await startWeb({central:false,voice:false,port:0,stop:async()=>{}});
  let browser;
  try{
    browser=await chromium.launch({headless:true,channel:'chrome',args:['--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
    const page=await browser.newPage({serviceWorkers:'block',reducedMotion:'reduce'});
    page.setDefaultTimeout(6500);
    await page.goto(app.link);
    await page.locator('#query').waitFor();
    await page.evaluate(hash=>{location.hash=hash},'#workspace/'+ids.slice(0,4).join('/')+'?tab=files&file='+fileId);
    const source=page.locator('[data-file-editor]');
    await source.waitFor();
    assert.equal(await source.inputValue(),before.text);
    stage='browser-save';
    const after=before.text+'\n// from browser · boundary + 1';
    await source.fill(after);
    const [saved]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/workspace')&&
      r.request().postDataJSON().op==='file.saveDraft'),page.locator('[data-file-act=save]:visible').first().click()]);
    assert.ok(saved.ok());
    assert.equal((await invoke('file.open',scope,projectId)).text,after);
    stage='studio';
    const terminal=spawnSync(process.execPath,[process.env.HARNESS_CLI,'studio'],{
      env:{...process.env,RIG_PLAIN:'1'},encoding:'utf8',timeout:12000,
      input:'open Parcel boundary drill\n/work 1\n/files boundary\n/file 1\n/file-diff\n/quit\n'});
    assert.equal(terminal.status,0);
    assert.ok(terminal.stdout.includes('from Mac · 5 MB')&&terminal.stdout.includes('from browser · boundary + 1'));
    assert.ok(terminal.stdout.includes('+// from browser · boundary + 1'));
    console.log('verified');
  }finally{
    await browser?.close();
    await app.close();
  }
}
exercise().catch(()=>{console.log('Failed during '+stage);process.exitCode=1});
