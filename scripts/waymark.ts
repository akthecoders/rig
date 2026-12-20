// One-shot private system exercise. The only durable output is a sanitized stdout summary.
import assert from 'node:assert/strict';
import {spawn,type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,realpathSync,rmSync,existsSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const mode=process.argv[2];
assert.ok(process.argv.length===3&&['--run','--open','--voice','--voice-file','--voice-mac'].includes(mode),'Use --run, --open, --voice, --voice-mac or --voice-file.');
process.umask(0o077);
const root=realpathSync(fileURLToPath(new URL('../',import.meta.url)));
process.chdir(root);
const temp=mkdtempSync(join(realpathSync('/tmp'),'rig-waymark-'));
const profile=join(temp,'profile');
process.env.HARNESS_HOME=profile;
let daemon:ChildProcess|undefined,closing=false;
let phase='initialization';
const step=(value:string)=>{phase=value;console.error('  · '+value)};
const checks:{label:string;detail:string}[]=[];
const pass=(label:string,detail:string)=>{checks.push({label,detail});console.error('  ✓ '+label)};
const start=Date.now();
const voice=mode==='--voice'||mode==='--voice-file'||mode==='--voice-mac';
const signal=()=>{closing=true};
process.on('SIGINT',signal);
process.on('SIGTERM',signal);
async function stop(){
  const child=daemon;
  if(!child)return;
  daemon=undefined;
  if(child.exitCode===null&&child.signalCode===null){
    const exit=once(child,'exit');
    child.kill('SIGTERM');
    const timer=setTimeout(()=>child.kill('SIGKILL'),6500);
    try{await exit}finally{clearTimeout(timer)}
  }
}
async function restart(){
  await stop();
  if(closing)throw Error('Interrupted');
  const env={HOME:voice?process.env.HOME:temp,HARNESS_HOME:profile,TMPDIR:temp,PATH:process.env.PATH,LANG:'C'};
  const child=spawn(process.execPath,['src/daemon.ts',...(voice?['--voice']:[])],{cwd:root,env,stdio:'pipe'});
  daemon=child;child.stdin.end();child.stderr.resume();
  await new Promise<void>((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error('Startup timeout')),12000);
    child.once('error',reject);
    child.once('exit',()=>{clearTimeout(timeout);reject(Error('Private daemon stopped'))});
    child.stdout.on('data',b=>{if(String(b).includes('Harness registry ready.')){clearTimeout(timeout);resolve()}});
  });
}
function present(link:string,label:string){
  assert.match(link,/^http:\/\/127\.0\.0\.1:\d+\/#key=[a-f0-9]{64}$/);
  if(process.env.RIG_WAYMARK_MANUAL!=='1'){
    const opener=spawn(process.platform==='darwin'?'open':'xdg-open',[link],{stdio:'ignore'});
    opener.on('error',()=>console.error('Open the private link in your browser.'));
  }
  console.error(label+' · Keep this link private.\n'+link);
}
async function inspect({origin,token}:{origin:string;token:string}){
  step('Docker organization and separate team client');
  const env={HOME:temp,HARNESS_HOME:join(temp,'team'),TMPDIR:temp,PATH:process.env.PATH,LANG:'C'};
  const team=spawn(process.execPath,['scripts/setup.ts','--central',origin,'--no-voice','--no-open'],{cwd:root,env,stdio:'pipe'});
  const closed=once(team,'exit');
  team.stderr.resume();
  team.stdin.on('error',()=>{});
  team.stdin.end(token);
  try{
    const link=await new Promise<string>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Team client timeout')),15000);
      let output='';
      team.stdout.on('data',data=>{
        output+=data;
        const match=/^http:\/\/127\.0\.0\.1:\d+\/#key=[a-f0-9]{64}$/m.exec(output);
        if(match){clearTimeout(timer);resolve(match[0])}
      });
      team.once('exit',()=>{clearTimeout(timer);reject(Error('Team client stopped'))});
    });
    // Verify the same transient path as the browser. An online-only project
    // must remain visible here without being copied into the offline list.
    const url=new URL(link);
    assert.equal(url.hostname,'127.0.0.1');
    async function read(op:string,input:Record<string,unknown>={},projectId?:string){
      const response=await fetch(url.origin+'/api/workspace',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
        headers:{origin:url.origin,'content-type':'application/json','x-rig-session':url.hash.slice(5)},
        body:JSON.stringify({op,input,projectId})});
      assert.ok(response.ok);
      return response.json();
    }
    const {contextId}=await read('project.list');
    assert.deepEqual((await read('sync.start',{contextId})).projects,[]);
    const {projects}=await read('team.directory',{contextId});
    assert.equal(projects.length,1);
    assert.equal(projects[0].shareLabel,'Waymark');
    const board=await read('team.list',{contextId},projects[0].projectId);
    assert.equal(board.tasks.length,8);
    assert.equal(board.knowledge[0].title,'Compare retry cohorts');
    pass('Online team directory','The central web client listed Waymark and opened eight assignments and the reviewed runbook. The offline list stayed empty.');
    console.error('Docker Compose · rig-waymark · control and PostgreSQL are live for up to 60 minutes.');
    present(link,'Team view · Rig menu → Shared projects → Waymark');
    team.once('exit',signal);
    await view();
  }finally{
    if(team.exitCode===null&&team.signalCode===null)team.kill('SIGTERM');
    await closed;
  }
}
async function nativeVoice(){
  step('Mac voice practice · fictional Relay tasks and offline browser');
  const child=spawn(join(root,'run-mac'),['--voice-practice'],{cwd:root,stdio:'inherit',
    env:{HOME:process.env.HOME,HARNESS_HOME:profile,PATH:process.env.PATH,LANG:process.env.LANG??'C'}});
  const ended=once(child,'exit');
  child.once('exit',signal);
  child.once('error',signal);
  console.error('Quit the practice app or press Ctrl+C here to discard this session. It ends automatically in 60 minutes.');
  const deadline=performance.now()+3600_000;
  while(!closing&&performance.now()<deadline&&daemon?.exitCode===null)await wait(250);
  const done=child.exitCode!==null||child.signalCode!==null;
  if(!done)child.kill('SIGTERM');
  const timer=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')},5000);
  try{
    const [code]=await ended;
    if(done&&code!==0&&code!==null)throw Error('Could not start Mac voice practice');
  }finally{clearTimeout(timer)}
}
async function view(){
  step('private web client');
  const {startWeb}=await import('./web.ts');
  const web=await startWeb({central:false,voice,port:0,stop:async()=>signal()});
  try{
    if(mode==='--voice-file'){
      const {checkVoice}=await import('../fixtures/waymark/voice.ts');
      console.log(JSON.stringify(await checkVoice(temp,web.link,step),null,2));
      return;
    }
    present(web.link,voice?'Voice practice':'Private view · WM-31 → Work plan → Delivery review');
    console.error('Rig menu → Stop Rig or Ctrl+C ends the exercise. Temporary data is discarded after 60 minutes.');
    const deadline=performance.now()+3600_000;
    while(!closing&&performance.now()<deadline&&daemon?.exitCode===null)await wait(250);
  }finally{await web.close()}
}
async function run(){
  const {stateDir}=await import('../src/config.ts');
  assert.equal(stateDir,profile);
  if(voice){
    step('local voice readiness');
    const {voiceReady}=await import('./voice.ts');
    if(!voiceReady())throw Error('No verified voice setup');
  }else if(!existsSync(join(root,'build/folder-helper.node')))throw Error('Missing native folder reader');
  step('private daemon');
  await restart();
  if(voice){
    const {invoke}=await import('../src/client.ts');
    const account=await invoke('project.list');
    assert.equal(account.projects.length,0);
    const practice=join(temp,'voice');
    mkdirSync(practice);
    const privateProject=await invoke('project.add',{contextId:account.contextId,name:'Waymark voice practice',root:practice});
    const {contextId}=account;
    const {projectId}=await invoke('lab.seed',{contextId,route:'mixed'});
    const {items}=await invoke('work.list',{contextId},projectId);
    for(const {workItemId,taskId,reference} of items){
      const {sessionId}=await invoke('session.open',{contextId,workItemId,taskId},projectId);
      const scope={contextId,workItemId,taskId,sessionId};
      const patch=reference==='DEV-284'?
        {blocker:'Waiting for integration coverage',nextStep:'Review the retry budget',
          failedApproaches:'A fixed delay did not leave enough time for the slowest downstream service.'}:
        {blocker:'Customer impact is unconfirmed',nextStep:'Compare delivery latency before and after the release'};
      const draft=await invoke('work.saveDraft',{...scope,expectedRevision:'0',baseRevision:'0',patch},projectId);
      await invoke('work.save',{...scope,draftId:draft.draftId,draftRevision:draft.revision,expectedRevision:'0'},projectId);
    }
    if(mode==='--voice-mac'){
      // An ordinary private project has the same goal and file boundaries as a user project.
      // Keep these synthetic observations separate from the sealed Relay lab.
      const id=privateProject.id;
      for(const [kind,title,reference] of [['incident','Worker backlog','WM-31'],['feature','Retry policy','WM-32']]){
        const item=await invoke('work.create',{contextId,title,kind,reference},id);
        const task=await invoke('task.create',{contextId,workItemId:item.workItemId,objective:title,expectedRevision:item.revision,target:'checkout'},id);
        const keys={contextId,workItemId:item.workItemId,taskId:task.taskId};
        const {sessionId}=await invoke('session.open',keys,id);
        if(kind==='incident'){
          const end=Date.now()-60000;
          const metrics=JSON.stringify({schemaVersion:1,service:'delivery',environment:'practice',artifact:'worker-28',
            deployment:'roll-28',cohort:'candidate',start:end-1800000,end,
            measurements:[{name:'p95 latency in milliseconds',value:2400,samples:1800},{name:'queued jobs',value:86,samples:30}]});
          for(const [name,type,text] of [
            ['backoff.ts','source','export const maxRetries = 2;'],
            ['ci.log','ci','Fictional build 28. The retry limit check failed. No deployment decision was recorded.'],
            ['delivery.json','metrics',metrics],
            ['retry.test.ts','test','// Fictional contract test for the retry limit.\nassert.equal(maxRetries, 3);'],
            ['worker.log','logs','Fictional record. 10:42 UTC. The queue reached 86 jobs. Customer impact is unknown.']
          ])await invoke('file.import',{...keys,sessionId,name,kind:type,text},id);
        }
      }
      return nativeVoice();
    }
    if(mode==='--voice')console.error('Includes fictional Relay tasks for questions about current work. Microphone is off until you start.');
    await view();
    return;
  }
  const {drill}=await import('../fixtures/waymark/drill.ts');
  const builds=await drill(temp,restart,pass,value=>{if(closing)throw Error('Interrupted');step(value)},mode==='--open'?inspect:undefined);
  pass('Infrastructure removed','The isolated builds and disposable organization were removed. Compose reported no remaining containers, networks or volumes for this project.');
  return builds;
}
try{
  const sibling=mode==='--run'?mkdtempSync(join(realpathSync('/tmp'),'rig-waymark-neighbor-')):undefined;
  const marker='unrelated synthetic profile '+start;
  if(sibling)writeFileSync(join(sibling,'profile'),marker,{flag:'wx',mode:0o600});
  const builds=await run().finally(async()=>{
    try{try{await stop()}finally{rmSync(temp,{recursive:true,force:true})}
      if(sibling){
        assert.equal(readFileSync(join(sibling,'profile'),'utf8'),marker);
        pass('Neighbor preserved','An unrelated synthetic profile sentinel survived fixture and stack cleanup byte for byte.');
      }
    }finally{if(sibling)rmSync(sibling,{recursive:true,force:true})}
  });
  assert(!existsSync(temp));
  if(builds){
    pass('Temporary data removed','The local daemon stopped. Its profile, fixture Git histories and test snapshots were discarded.');
    console.log(JSON.stringify({schema:1,synthetic:true,observedAt:new Date().toISOString(),durationMs:Date.now()-start,
      name:'Waymark',checks,builds,scope:'Private daemon, fixed CI container, loopback team service and PostgreSQL.',
      limits:['The fixture relays a fictional assignment and page. No production identity provider or company data.',
        'The builds use hash-checked Rig source with fixed policy inputs. No agent execution.',
        'PR state uses a local HTTP and SQLite fixture. Cohorts replay virtual retry waits. No live deployment or rollback.',
        'No participant, microphone or speaker observation.']},null,2));
  }
}catch(e){
  // Never print assertions, cookies, tokens, API payloads or filesystem locations.
  const error=e as Error&{code?:string};
  const line=error.stack?.match(/(?:waymark[\/][a-z-]+|waymark|org-lifecycle|client)\.ts:\d+/g)?.slice(0,4)??[];
  const label=/^[A-Z_]+$/.test(error.message)?error.message:error.code??'CHECK_FAILED';
  console.error('Waymark stopped during '+phase+' · '+label+' · '+line.join(', '));
  if(phase==='local voice readiness')console.error('Run ./install --local --voice to set up the local models.');
  if(phase==='initialization')console.error('Run ./install --local --no-voice --check to prepare dependencies and the native reader.');
  process.exitCode=1;
}
