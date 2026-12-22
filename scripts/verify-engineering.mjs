// Installed UI against isolated loopback doubles. No real provider, user profile, media, or network account.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {constants,copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {audioReady} from './voice.ts';
import {createRequire} from 'node:module';
import {join,dirname} from 'node:path';
import assert from 'node:assert/strict';
import {sampleEvents} from '../fixtures/events.ts';

const chromium=createRequire(process.env.RIG_PLAYWRIGHT?realpathSync(process.env.RIG_PLAYWRIGHT):import.meta.url)('playwright').chromium;
const audioOnly=process.argv[2]==='--audio-only';
if(audioOnly)assert.ok(audioReady(),'Requires the optional verified Whisper runtime.');
const home=mkdtempSync(join(realpathSync('/tmp'),'rig-engineering-'));
const env={HOME:home,HARNESS_HOME:join(home,'profile'),TMPDIR:home,LANG:'C',npm_config_offline:'true',
  PATH:dirname(process.execPath)+':'+process.env.PATH};
const token='fictional-only-76';
const roles=['chat','code','transcribe','speak','image','video','embed','control'];
const wav=Buffer.alloc(3244);
wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);
wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);
wav.writeUInt32LE(wav.length-44,40);wav.writeInt16LE(1000,50);
const calls=[];
const pair=[],failedPair=[];
let siblingClosed=false;
let providerEvent;
const pageEvent={event:{id:'PV983',event_type:'incident.triggered',resource_type:'incident',occurred_at:'2026-12-20T08:00:00Z',
  data:{type:'incident',id:'PX009',status:'triggered',urgency:'high',title:'fixture-only private note',
    service:{id:'PSVC001',type:'service_reference'}}}};
let stallChat=false, pendingClosed=false;
const pendingStart=Promise.withResolvers();
let delayedControl;
let phase='setup',browser,child,closed,errors=0;
const doubles=createServer(async(req,res)=>{
  const json=body=>{res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(body))};
  if(req.url==='/rig/v1/events'&&req.method==='GET'&&!req.headers.authorization)return json(providerEvent??{version:1,events:sampleEvents});
  if(req.headers.authorization!=='Bearer '+token||req.method!=='POST'||req.url!=='/gateway/')return res.writeHead(403).end();
  const buffer=[];for await(const part of req)buffer.push(part);
  const {task,version,model,input}=JSON.parse(Buffer.concat(buffer).toString());
  if(version!==1||!input||task!=='probe'&&model!=='fixture')return res.writeHead(400).end();
  calls.push(task);
  if(task==='control'&&delayedControl){
    const trial=delayedControl;
    delayedControl=undefined;
    res.on('close',()=>trial.cancelled.resolve(!res.writableEnded));
    trial.started.resolve();
    return;
  }
  if(['code','chat'].includes(task)&&JSON.stringify(input).includes('Check failed review')){
    if(task==='code')res.once('close',()=>{siblingClosed=!res.writableEnded});
    failedPair.push({task,res});
    if(failedPair.length===2)failedPair.find(row=>row.task==='chat').res.writeHead(503).end();
    return;
  }
  if(['code','chat'].includes(task)&&JSON.stringify(input).includes('Raise the limit to seven')){
    pair.push({task,input,json});
    if(pair.length===2){
      for(const response of pair)response.json({text:response.task==='code'?'export const limit = 7;':'Check six, seven and eight.'});
    }
    return;
  }
  if(task==='chat'&&stallChat){
    stallChat=false;
    res.on('close',()=>{pendingClosed=!res.writableEnded});
    pendingStart.resolve();
    return;
  }
  if(task==='probe')return json({models:['fixture']});
  if(task==='embed'){
    assert.deepEqual(input,{texts:['Sample embed']});
    return json({version:1,embeddings:[[0.125,-0.75,0.5]]});
  }
  if(task==='control'&&input.text.endsWith('Sample control')){
    assert.deepEqual(Object.keys(input),['text']);
    assert.doesNotMatch(input.text,/Receipt practice|Fictional gateway|provider one of/);
    return json({text:JSON.stringify({action:'navigate',target:'files'})});
  }
  if(task==='control')return json({text:JSON.stringify({action:'disable',role:'code'})});
  if(task==='speak')return json({data:wav.toString('base64')});
  json({text:'Processed '+task,duration:0.125});
});
async function launch(){
  if(audioOnly){
    const dir='.cache/rig/voice-v1',weights=join(dir,'ggml-base.en.bin');
    mkdirSync(join(home,dir),{recursive:true,mode:0o700});
    copyFileSync(join(homedir(),weights),join(home,weights),constants.COPYFILE_FICLONE);
  }
  child=spawn('./install',['--local',audioOnly?'--audio-only':'--no-voice','--no-open'],{env,cwd:new URL('../',import.meta.url),stdio:['ignore','pipe','pipe'],timeout:85000});
  closed=once(child,'exit');child.stderr.resume();
  return new Promise((resolve,reject)=>{
    let pending='';
    child.stdout.on('data',data=>{
      pending+=data;
      const match=/^(http:\/\/127\.0\.0\.1:\d+)\/#key=([a-f0-9]{64})$/m.exec(pending);
      if(match)resolve({origin:match[1],key:match[2]});
    });
    closed.then(()=>reject(Error('Launcher stopped.')),reject);
  });
}
async function check(){
try{
  doubles.listen(0,'127.0.0.1');await once(doubles,'listening');
  const mock='http://127.0.0.1:'+doubles.address().port;
  const {origin,key}=await launch();
  browser=await chromium.launch({channel:'chrome',headless:true,env,args:['--mute-audio','--disable-background-networking',
    '--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  const context=await browser.newContext({serviceWorkers:'block',permissions:[]});
  await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const page=await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror',()=>errors++);
  const api=async(name,body={},revision)=>{
    const res=await fetch(origin+'/api/'+name,{method:'POST',redirect:'error',headers:{origin,'x-rig-session':key,'content-type':'application/json',
      ...(revision?{'x-rig-revision':revision}:{})},body:JSON.stringify(body)});
    assert.ok(res.ok,name);return res.json();
  };
  if(audioOnly){
    phase='open the speech-only workspace';
    const {contextId}=await api('workspace',{op:'project.list',input:{}});
    await api('workspace',{op:'lab.seed',input:{contextId}});
    await page.goto(origin+'/#key='+key);
    await page.click('[data-act="settings"]');
    const opened=page.waitForEvent('popup');
    await page.click('[data-act="providers"]');
    const settings=await opened;
    settings.on('pageerror',()=>errors++);
    const role=name=>settings.locator('select[data-role="'+name+'"][data-field="provider"]');
    for(const name of ['transcribe','speak'])assert.equal(await role(name).inputValue(),'builtin');
    for(const name of ['control','chat','code']){
      assert.equal(await role(name).inputValue(),'');
      assert.equal(await role(name).locator('option[value="builtin"]').count(),0);
    }
    phase='configure connected chat without local text models';
    await settings.click('#add-provider');
    const provider=k=>settings.locator('[data-provider="0"][data-field="'+k+'"]');
    await provider('label').fill('Test answers');
    await provider('kind').selectOption('gateway');
    await provider('url').fill(mock+'/gateway/');
    await provider('enabled').check();
    await provider('token').fill(token);
    await role('chat').selectOption(await provider('id').inputValue());
    await settings.fill('input[data-role="chat"][data-field="model"]','fixture');
    async function save(){
      await settings.click('#save');
      const applied=page.waitForResponse(origin+'/api/provider-status');
      await settings.click('#consent [value="save"]');
      return (await applied).json();
    }
    const connected=await save();
    assert.equal(connected.chat,true);assert.equal(connected.control,false);
    assert.equal(connected.audioLocal,true);
    assert.equal(connected.workChat.destination,mock+'/gateway/');
    assert.equal(calls.length,0);
    phase='send one typed question';
    await page.bringToFront();
    await page.getByText('Chat via '+mock+'/gateway/',{exact:true}).waitFor();
    await page.fill('#query','What is binary search?');
    await page.click('[data-act="send"]');
    await page.locator('.bubble.assistant').filter({hasText:'Processed chat'}).waitFor();
    assert.deepEqual(calls,['chat']);
    phase='read a private local answer without sharing it with the chat provider';
    await page.check('#spoken');
    await page.fill('#query','List tasks');
    const spoken=page.waitForRequest(origin+'/api/speak',{timeout:8000});
    await page.click('[data-act="send"]');
    const narration=(await spoken).postDataJSON().text;
    assert.match(narration,/Retry failed webhooks|Delivery latency spike/i);
    assert.deepEqual(calls,['chat']);
    await page.check('#talk');
    phase='remove the chat route and verify consent reset';
    await settings.bringToFront();
    await role('chat').selectOption('');
    await provider('enabled').uncheck();
    const disconnected=await save();
    assert.equal(disconnected.chat,false);assert.equal(disconnected.audioLocal,true);
    await page.bringToFront();
    await page.locator('.chatDestination').waitFor({state:'detached'});
    assert.equal(await page.locator('.bubble.assistant').count(),0);
    assert.equal(await page.isChecked('#talk'),false);
    assert.equal(existsSync(join(home,'.cache/rig/voice-v1/Qwen3-0.6B-Q8_0.gguf')),false);
    assert.deepEqual(calls,['chat']);assert.equal(errors,0);
    console.log('Verified Whisper-only installation, Settings, loopback Chat, one provider question, local task narration, separate Control and consent reset after disconnect.');
    return;
  }
  const rpc=(op,input,projectId)=>api('workspace',{op,input,projectId});
  const {contextId}=await rpc('project.list',{});
  const {id:projectId}=await rpc('project.add',{contextId,name:'Receipt practice'});
  phase='open Settings without local inference';
  const response=await page.goto(origin+'/settings.html#key='+key);
  assert.ok(response.headers()['content-security-policy'].includes("frame-src 'none'"));
  await page.click('#add-provider');
  const field=k=>page.locator('[data-provider="0"][data-field="'+k+'"]');
  await field('label').fill('Fictional gateway');
  await field('kind').selectOption('gateway');
  await field('url').fill(mock+'/gateway/');
  await field('enabled').check();await field('token').fill(token);
  const id=await field('id').inputValue();
  for(const role of roles){
    phase='assign '+role;
    await page.selectOption('select[data-role="'+role+'"]',id);
    await page.fill('input[data-role="'+role+'"][data-field="model"]','fixture');
  }
  phase='review settings';
  await page.click('#add-connector');await page.click('#save');
  await page.waitForSelector('#consent[open]');
  assert.equal(calls.length,0);
  const configured=page.waitForResponse(origin+'/api/configure');
  await page.click('#consent [value="save"]');assert.equal((await configured).status(),200);
  const {revision}=await api('settings');
  const path=join(env.HARNESS_HOME,'model-settings.v1.json');
  assert.equal(statSync(path).mode&0o777,0o600);assert.ok(!readFileSync(path,'utf8').includes(token));
  phase='model probe';await page.click('[data-probe="0"]');
  await page.waitForFunction(()=>document.querySelector('[data-probe-result]').textContent.includes('Reached'));
  phase='discover fixture MCP';
  await page.click('#discover');
  await page.waitForFunction(()=>document.querySelector('#discovered li'));
  for(const role of roles){
    phase='diagnostic '+role;
    await page.selectOption('#diagnostic-role',role);
    assert.equal(await page.inputValue('#diagnostic-text'),'');
    if(role!=='transcribe')await page.fill('#diagnostic-text','Sample '+role);
    if(['transcribe','image','video'].includes(role)){
      const [ext,mimeType,buffer]=role==='transcribe'?['wav','audio/wav',wav]:role==='image'?
        ['png','image/png',Buffer.from('89504e470d0a1a0a0000000d49484452','hex')]:['mp4','video/mp4',Buffer.from('000000186674797069736f6d00000200','hex')];
      await page.setInputFiles('#diagnostic-file',{name:'synthetic.'+ext,mimeType,buffer});
    }
    await page.click('#run-diagnostic');
    const expected=role==='speak'?'Speech sample ready':role==='control'?'Suggested destination · Files':
      role==='embed'?'Embedding received · 3 dimensions':'Processed '+role;
    await page.locator('#diagnostic-result').filter({hasText:expected}).waitFor();
    if(role==='control'||role==='embed'){
      assert.equal(await page.isVisible('#suggestion'),false);
      assert.ok(new URL(page.url()).pathname==='/settings.html');
      assert.doesNotMatch(await page.innerText('#diagnostic-result'),/0\.125|0\.75|action|Bearer/);
    }
  }
  assert.deepEqual(calls,['probe',...roles]);
  assert.equal((await api('settings')).revision,revision);
  if(process.argv[2]==='--settings-only'){
    phase='refuse credentials in settings and chat before transport';
    for(const [action,body] of [
      ['assist',{revision,text:'Change the default to '+token}],
      ['probe',{revision,version:1,role:'embed',text:'Sample '+token}],
      ['ask',{text:'Review the last exchange',context:'',history:[{role:'user',content:token},{role:'assistant',content:'Okay'}]}],
      ['speak',{text:'Read '+token}]
    ]){
      const res=await fetch(origin+'/api/'+action,{method:'POST',redirect:'error',headers:{
        origin,'x-rig-session':key,'content-type':'application/json','x-rig-revision':revision},body:JSON.stringify(body)});
      assert.equal(res.status,400);
      const reply=await res.json();
      assert.match(reply.error,/Remove credentials/);
      assert.ok(!JSON.stringify(reply).includes(token));
    }
    assert.deepEqual(calls,['probe',...roles]);
    phase='review, invalidate and cancel a settings answer';
    const ask=async()=>{
      await page.fill('#assist-text','Disable the code route.');
      await page.click('#ask-assistant');
    };
    await ask();
    const apply=page.locator('#apply-suggestion');
    await apply.waitFor();
    const visible=()=>page.evaluate(()=>{
      const b=document.querySelector('#apply-suggestion').getBoundingClientRect();
      return b.top>=0&&b.bottom<=document.querySelector('#savebar').getBoundingClientRect().top;
    });
    assert.ok(await visible(),'Desktop review control must clear the save bar');
    await page.fill('#assist-text','Keep my code route.');
    assert.equal(await apply.isVisible(),false);
    await page.fill('#diagnostic-text','A different sample');
    assert.equal(await page.isVisible('#diagnostic-result'),false);
    for(const method of ['edit','cancel']){
      const trial={started:Promise.withResolvers(),cancelled:Promise.withResolvers()};
      const bounded=p=>Promise.race([p,new Promise((_,reject)=>setTimeout(()=>reject(Error('Missing control '+method)),4000).unref())]);
      delayedControl=trial;
      await ask();
      await bounded(trial.started.promise);
      if(method==='edit')await page.fill('#assist-text','Keep my current settings.');
      else await page.getByRole('button',{name:'Cancel request',exact:true}).click();
      assert.ok(await bounded(trial.cancelled.promise));
      assert.equal(await apply.isVisible(),false);
      assert.equal(await page.textContent('#assist-status'),method==='cancel'?'Request cancelled.':'');
    }
    await page.setViewportSize({width:390,height:720});
    await ask();
    await apply.waitFor();
    assert.ok(await visible(),'Narrow review control must clear the save bar');
    assert.equal(await page.textContent('#assist-status'),'');
    assert.equal(await page.isVisible('#notice'),false);
    await page.click('#dismiss-suggestion');
    assert.equal(await page.inputValue('select[data-role="code"]'),id);
    assert.equal((await api('settings')).revision,revision);
    assert.equal(calls.length,1+roles.length+4);
    assert.equal(errors,0);
    console.log('Eight loopback roles, four credential refusals before transport, desktop and narrow review, edited requests, cancellation and dismissal. No local model, navigation or saved changes during sampling.');
    return;
  }
  phase='assistant requests a draft only';
  await page.fill('#assist-text','Disable the code route.');await page.click('#ask-assistant');
  await page.click('#apply-suggestion');
  assert.equal((await api('settings')).revision,revision);
  assert.equal(await page.inputValue('select[data-role="code"]'),'');
  assert.deepEqual(calls,['probe',...roles,'control']);
  const settingsCalls=calls.length;
  phase='start isolated event feed';
  page.on('dialog',d=>d.type()==='beforeunload'||d.message().startsWith('Poll '+mock+'/rig/v1/events ')?d.accept():d.dismiss());
  await page.fill('#intake-form [name=url]',mock+'/rig/v1/events');
  await page.click('#intake-form button');await page.waitForSelector('#intake-stop');
  for(let i=0;i<40;i++){
    if((await api('intake',{action:'status'})).feed.processed===2)break;
    await new Promise(r=>setTimeout(r,100));
  }
  await page.click('#intake-refresh');
  await page.waitForFunction(()=>document.querySelector('#intake-status').textContent.includes('2 new events'));
  await page.click('#intake-stop');await page.waitForSelector('#intake-form');
  phase='cancel a reviewed subscription and refuse replay';
  const intake=name=>'#intake-form [name='+name+']';
  await page.check(intake('enrolled'));
  await page.fill(intake('source'),'urn:quartz:ops');
  await page.fill(intake('type'),'quartz.service.anomaly');
  await page.selectOption(intake('purpose'),'incident');
  await page.fill(intake('token'),'fixture-only-77');
  const preview=page.waitForResponse(origin+'/api/intake');
  await page.click('#intake-form button');
  await page.waitForSelector('#intake-review[open]');
  const subscription=await (await preview).json();
  assert.ok(subscription.reviewId&&!JSON.stringify(subscription).includes('fixture-only-77'));
  const review=await page.innerText('#intake-review');
  assert.ok(review.includes('urn:quartz:ops')&&review.includes('quartz.service.anomaly')&&!review.includes('fixture-only-77'));
  assert.equal(await page.inputValue(intake('token')),'');
  const cancelled=page.waitForResponse(origin+'/api/intake');
  await page.click('#intake-cancel');
  assert.ok((await cancelled).ok());
  await assert.rejects(api('intake',{action:'start',reviewId:subscription.reviewId}));
  assert.equal((await api('intake',{action:'status'})).feed.running,false);
  phase='start a scoped feed and exclude the unrelated deliveries';
  await page.click('#intake-form button');
  await page.click('#intake-confirm');
  await page.waitForSelector('#intake-stop');
  let observed;
  for(let i=0;i<40;i++){
    observed=(await api('intake',{action:'status'})).feed;
    if(observed.enrollment?.filtered===2)break;
    await new Promise(r=>setTimeout(r,75));
  }
  assert.equal(observed.enrollment?.filtered,2);
  assert.equal(observed.processed,0);
  await page.click('#intake-stop');await page.waitForSelector('#intake-form');
  const {items}=await rpc('inbox.list',{contextId},projectId);
  assert.equal(items.length,2);
  for(const {taskId,workItemId} of items){
    const {incoming}=await rpc('work.get',{taskId,workItemId,contextId},projectId);
    const record=await rpc('journey.get',{contextId,taskId,workItemId,sessionId:incoming.sessionId},projectId);
    assert.equal(record.currentStage,'ticket');assert.ok(record.stages.some(s=>s.analysis));
  }
  phase='enroll and diagnose a raw PagerDuty notification from a private bridge';
  providerEvent={version:1,instance:'drill',webhook:pageEvent};
  await page.selectOption(intake('format'),'pagerduty-v3');
  await page.fill(intake('resource'),'PSVC001');
  assert.equal(await page.inputValue(intake('notification')),'incident.triggered');
  await page.selectOption(intake('notification'),'lifecycle');
  await page.fill(intake('instance'),'drill');
  await page.fill(intake('events'),'1');
  await page.click('#intake-form button');
  const summary=await page.locator('#intake-review[open]').innerText();
  for(const text of ['PagerDuty webhook v3','urn:rig:pagerduty:PSVC001','incident.triggered','incident.acknowledged','incident.resolved','drill'])
    assert.ok(summary.includes(text));
  await page.click('#intake-confirm');
  for(let i=0;i<40;i++){
    observed=(await api('intake',{action:'status'})).feed;
    if(observed.processed===1&&!observed.running)break;
    await new Promise(r=>setTimeout(r,75));
  }
  assert.equal(observed.processed,1);
  assert.equal(observed.running,false);
  const reports=await rpc('inbox.list',{contextId},projectId);
  const pd=reports.items.find(x=>x.reference?.startsWith('PD-'));
  assert.ok(pd);
  assert.ok(!JSON.stringify(reports).includes('fixture-only private note'));
  const pdWork=await rpc('work.get',{contextId,workItemId:pd.workItemId,taskId:pd.taskId},projectId);
  assert.equal(pdWork.incoming.providerHistory.observations[0].transition,'incident.triggered');
  const investigation=await rpc('journey.get',{contextId,workItemId:pd.workItemId,taskId:pd.taskId,
    sessionId:pdWork.incoming.sessionId},projectId);
  assert.ok(JSON.stringify(investigation).includes('PagerDuty'));
  assert.ok(!JSON.stringify(investigation).includes('fixture-only private note'));
  providerEvent=undefined;
  phase='open an incoming page from Assistant';
  await page.goto(origin+'/');
  phase='clear an unanswered provider turn and reuse the same route';
  stallChat=true;
  await page.fill('#query','What is a binary search tree?');
  await page.click('[data-act=send]');
  await Promise.race([pendingStart.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('Missing chat request')),4000).unref())]);
  await page.click('[data-act=clear]');
  for(let i=0;i<60&&!pendingClosed;i++)await new Promise(r=>setTimeout(r,40));
  assert.ok(pendingClosed,'Clear must cancel the provider call.');
  await page.fill('#query','What is a queue?');
  await page.click('[data-act=send]');
  await page.locator('.bubble.assistant').filter({hasText:'Processed chat'}).waitFor();
  assert.equal(await page.locator('.bubble.assistant').count(),1);
  assert.ok(!(await page.locator('body').innerText()).includes('binary search tree'));
  await page.click('[data-act=clear]');
  assert.deepEqual(calls.slice(-2),['chat','chat']);
  phase='review a private command without inference';
  await page.click('[data-act=settings]');
  await page.click('[data-act=private-command]');
  const submit=async text=>{
    await page.fill('#private-command',text);
    await page.click('[data-act=private-run]');
  };
  await submit('list projects');
  await page.locator('#sheet [role=status]').filter({hasText:'Receipt practice'}).waitFor();
  await submit('create project named Obsidian');
  const words=await page.locator('#sheet strong').first().innerText();
  assert.match(words,/^Confirm [a-z]+ [a-z]+/);
  await submit('dismiss review');
  await page.locator('#sheet [role=status]').filter({hasText:'Nothing was approved'}).waitFor();
  assert.equal((await rpc('project.list',{})).projects.length,1);
  await page.click('[data-act=private-end]');
  await page.waitForFunction(()=>document.querySelector('#alert')?.textContent==='Private command session ended.');
  phase='ask for page by reference';
  await page.fill('#query','open PAGE-217');
  await page.press('#query','Enter');
  phase='choose page by name';
  const choice=page.locator('[data-act=choose]').filter({hasText:'Receipt upload latency increased'}).first();
  try{await choice.click()}catch(e){
    console.error('Rendered choices',await page.locator('[data-act=choose]').count(),'query retained',!!(await page.inputValue('#query')),
      'error visible',await page.locator('#alert').isVisible(),'script errors',errors);
    throw e;
  }
  phase='open prepared evidence';
  await page.click('[data-act=inbound-review]');
  // Intake with an attached goal opens the adaptive evidence first.
  const evidence=page.locator('[data-ad-action=close]');
  await evidence.or(page.locator('#rig-journey [data-action=accept]')).first().waitFor();
  if(await evidence.isVisible()){
    await evidence.click();
    await page.click('[data-act=journey]');
  }
  phase='review incoming requirements';
  await page.click('#rig-journey [data-action=accept]');
  await page.waitForSelector('#rig-journey [data-stage=diagnosis][aria-current=step]');
  phase='return the diagnosis for changes';
  await page.fill('#rig-journey [data-input=reviewNote]','Compare east with west before choosing a cause.');
  await page.click('#rig-journey [data-action=revise]');
  await page.waitForSelector('#rig-journey [data-status=changes_requested]');
  phase='resume the incident and review a real private draft';
  await page.goto(origin+'/');
  await page.click('[data-act=settings]');
  await page.click('[data-act=private-command]');
  await submit('resume PAGE 217');
  await page.waitForSelector('[data-act=inbound-review]');
  await page.click('[data-act=settings]');
  await page.click('[data-act=private-command]');
  await submit('set the next step to compare the regions');
  const challenge=(await page.locator('#sheet strong').first().innerText()).split(' · ')[0];
  assert.match(challenge,/^Confirm [a-z]+ [a-z]+$/);
  await submit(challenge);
  await page.locator('#sheet [role=status]').filter({hasText:'Saved the next step draft locally'}).waitFor();
  const incident=items.find(x=>x.reference==='PAGE-217');
  const local=await rpc('work.get',{workItemId:incident.workItemId,taskId:incident.taskId,contextId},projectId);
  assert.equal(local.drafts[0].body.nextStep,'compare the regions');
  await page.click('[data-act=private-end]');
  await page.waitForFunction(()=>document.querySelector('#alert')?.textContent==='Private command session ended.');
  phase='read a file selection and its actual unified diff';
  const bound={workItemId:incident.workItemId,taskId:incident.taskId,sessionId:local.incoming.sessionId,contextId};
  const {fileId}=await rpc('file.import',{...bound,kind:'source',name:'limits.ts',text:'old limit'},projectId);
  const selected=await rpc('file.open',{...bound,fileId},projectId);
  await rpc('file.saveDraft',{...bound,fileId,baseDigest:selected.baseDigest,expectedRevision:'0',
    expectedTaskRevision:local.taskRevision,text:'new limit'},projectId);
  const doCommand=async words=>{
    await page.click('[data-act=settings]');
    await page.click('[data-act=private-command]');
    await submit(words);
  };
  await doCommand('open file limits.ts');
  const editor=page.locator('[data-file-editor]');
  await editor.waitFor();
  assert.equal(await editor.inputValue(),'new limit');
  await editor.evaluate(el=>{el.focus();el.setSelectionRange(4,9)});
  await doCommand('read selection');
  await page.locator('#sheet [role=status]').filter({hasText:'limit'}).waitFor();
  await submit('show diff');
  const patch=await page.locator('.filePatch').innerText();
  assert.ok(patch.includes('-old limit')&&patch.includes('+new limit'));
  phase='navigate real incident tabs and toggle Focus using the command shortcut';
  const shortcut=async text=>{
    await page.keyboard.press('Control+Shift+L');
    await page.locator('#private-command').waitFor();
    await submit(text);
  };
  await shortcut('go to signals');
  await page.locator('[data-act=metrics]').waitFor();
  await shortcut('next tab');
  await page.getByText('Record findings',{exact:true}).waitFor();
  await shortcut('next tab');
  await page.locator('#update').waitFor();
  await shortcut('enter focus mode');
  await page.locator('#studio.ufocus').waitFor();
  await shortcut('exit focus mode');
  await page.locator('#studio:not(.ufocus)').waitFor();
  await shortcut('previous tab');
  await page.locator('#update').waitFor({state:'detached'});
  assert.equal(calls.length,settingsCalls+2);
  phase='opt into two model roles and review an unsaved file proposal';
  await doCommand('open file limits.ts');
  await editor.waitFor();
  const act=name=>page.locator('[data-file-act="'+name+'"]:visible').first();
  phase='refresh Code after Settings without remounting the editor';
  await act('model-start').waitFor();
  const sameEditor=await editor.elementHandle();
  await editor.evaluate(el=>{el.focus();el.setSelectionRange(4,9)});
  await page.click('[data-act=settings]');
  const opened=page.waitForEvent('popup');
  await page.click('[data-act=providers]');
  const popup=await opened;
  popup.setDefaultTimeout(6000);
  popup.on('pageerror',()=>errors++);
  const codeRole=popup.locator('select[data-role="code"][data-field="provider"]');
  await popup.waitForFunction(()=>document.querySelector('select[data-role="code"]')?.value);
  assert.equal(await codeRole.inputValue(),id);
  for(const provider of ['',id]){
    await codeRole.selectOption(provider);
    if(provider)await popup.fill('input[data-role="code"][data-field="model"]','fixture');
    await popup.click('#save');
    const applied=page.waitForResponse(origin+'/api/provider-status');
    await popup.click('#consent [value="save"]');
    assert.equal((await (await applied).json()).code,!!provider);
    await act('model-start').waitFor({state:provider?'visible':'detached'});
    assert.deepEqual(await sameEditor.evaluate(el=>[el.isConnected,el.value,el.selectionStart,el.selectionEnd]),[true,'new limit',4,9]);
    assert.equal(calls.length,settingsCalls+2);
  }
  await popup.close();
  await page.bringToFront();
  phase='cancel during the final model route check';
  await act('model-start').click();
  await page.locator('[data-model-instruction]').fill('Do not send during cancellation');
  await act('model-review').click();
  await act('model-send').waitFor();
  const checking=Promise.withResolvers(),release=Promise.withResolvers();
  await page.route('**/api/provider-status',async route=>{
    checking.resolve();await release.promise;await route.continue();
  },{times:1});
  await act('model-send').click();
  await Promise.race([checking.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('Missing consent check')),3000).unref())]);
  await act('model-cancel').click();
  const resumed=page.waitForResponse(origin+'/api/provider-status');
  release.resolve();await resumed;
  await page.waitForFunction(()=>!document.querySelector('[data-file-editor]')?.readOnly);
  assert.equal(calls.length,settingsCalls+2);
  phase='cancel sibling on failed paired review';
  const route=(await api('provider-status')).revision;
  const failure={revision:route,text:'Check failed review',context:'let x=1;'};
  await assert.rejects(api('code',{...failure,pairVersion:2},route));
  assert.equal(failedPair.length,0);
  await assert.rejects(api('code',{...failure,pairVersion:1,context:'gh'+'p_'+'a'.repeat(36)},route));
  assert.equal(failedPair.length,0);
  await assert.rejects(api('code',{...failure,pairVersion:1},route));
  for(let i=0;i<50&&!siblingClosed;i++)await new Promise(resolve=>setTimeout(resolve,20));
  assert.ok(siblingClosed&&failedPair.length===2);
  phase='paired draft after cancellation';
  await act('model-start').click();
  await page.locator('[data-model-instruction]').fill('Raise the limit to seven');
  const paired=page.locator('[data-file-paired]');
  assert.ok(!await paired.isChecked());
  await paired.check();
  await act('model-review').click();
  await act('model-send').waitFor();
  assert.equal(pair.length,0);
  await act('model-send').click();
  await page.locator('[data-file-review]').filter({hasText:'Check six, seven and eight.'}).waitFor();
  assert.equal(pair.length,2);
  assert.deepEqual(pair.map(row=>row.task).sort(),['chat','code']);
  for(const {input} of pair){
    assert.ok(JSON.stringify(input).includes('new limit'));
    assert.ok(!input.system.includes('new limit'));
    const payload=JSON.parse(input.text);
    assert.equal(payload.original??payload.source,'new limit');
    assert.doesNotMatch(JSON.stringify(input),/fixture-only private note|compare the regions|export const limit|limits\.ts/);
  }
  await page.locator('[data-file-model] [data-checks=clear]').waitFor();
  assert.equal(await editor.inputValue(),'new limit');
  await act('model-apply').click();
  await page.waitForFunction(()=>document.querySelector('[data-file-editor]')?.value==='export const limit = 7;');
  assert.equal(await editor.inputValue(),'export const limit = 7;');
  assert.equal((await rpc('file.open',{...bound,fileId},projectId)).text,'new limit');
  assert.equal(calls.length,settingsCalls+6);
  phase='combine independent changes on a moved base';
  await editor.fill('local\nsecond\nthird\n');
  await act('save').click();
  await page.locator('[data-file-version]').filter({hasText:'Draft r2'}).waitFor();
  const mergeId=(await rpc('file.import',{...bound,kind:'source',name:'merge.ts',text:'first\nsecond\nthird\n'},projectId)).fileId;
  const mergeKey={...bound,fileId:mergeId};
  const mergeBase=await rpc('file.open',mergeKey,projectId);
  await rpc('file.saveDraft',{...mergeKey,baseDigest:mergeBase.baseDigest,expectedRevision:'0',
    expectedTaskRevision:local.taskRevision,text:'local\nsecond\nthird\n'},projectId);
  await rpc('file.replace',{...mergeKey,baseDigest:mergeBase.baseDigest,expectedRevision:mergeBase.revision,
    text:'first\nsecond\nupstream\n'},projectId);
  await act('refresh').click();
  await page.locator('[data-file-act="open"]').filter({hasText:'merge.ts'}).first().click();
  await act('compare').click();
  await act('use-merge').click();
  await page.waitForFunction(()=>document.querySelector('[data-file-editor]')?.value==='local\nsecond\nupstream\n');
  assert.ok((await rpc('file.open',mergeKey,projectId)).conflict);
  await act('resolve').click();
  await page.locator('[data-file-version]').filter({hasText:'Base r2 · Draft r2'}).waitFor();
  const merged=await rpc('file.open',mergeKey,projectId);
  assert.equal(merged.text,'local\nsecond\nupstream\n');
  assert.ok(!merged.conflict);
  assert.equal(calls.length,settingsCalls+6);
  assert.equal(errors,0);
  console.log('Verified no-local-model Settings, fixture MCP, eight gateway routes, paired coding and independent verification advice, consent and sibling cancellation, reviewed three-way merge, raw scoped pager diagnosis, stalled chat cancellation and recovery, draft-only Assistant controls and two automatic reviews, scoped enrollment, cancellation, replay denial and filtering, plus typed navigation, cancelled project creation and a reviewed private draft, exact selection and unified diff without model egress.');
}catch(error){
  const line=error?.stack?.match(/verify-engineering\.mjs:(\d+):/)?.[1]??'unknown';
  console.error('Engineering UI check failed during '+phase+'.',error?.name,'at line',line);process.exitCode=1;
}finally{
  await browser?.close();
  if(child&&child.exitCode===null)child.kill('SIGTERM');
  if(closed)await closed;
  doubles.close();
  rmSync(home,{recursive:true,force:true});
}
}
await check();
