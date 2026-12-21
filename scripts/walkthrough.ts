// Disposable Relay profile. Automated runs cannot produce a participant record.
import assert from 'node:assert/strict';
import {spawn,spawnSync,type ChildProcess} from 'node:child_process';
import {randomInt,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmdirSync,rmSync,writeFileSync} from 'node:fs';
import {request} from 'node:http';
import {homedir,release} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {setTimeout as delay} from 'node:timers/promises';
import type {Data} from '../src/contracts.ts';
import {exerciseTerminal,protectedText,ProtectedTerminalContent,type TerminalCheck,type InspectPane} from './walkthrough-terminal.ts';
import {candidateBinding,sourceBinding,accessSettings,binding,settings,reasons,errors,seal,scope as reportScope,verify} from './walkthrough-evidence.ts';

const root=resolve(import.meta.dirname,'..'),rig=join(root,'rig');
const bundle=join(root,'mac/.build/Rig.app/Contents/MacOS/HarnessMac');
// Recorded observations use the same app identity as the installed client.
// A standalone SwiftPM build is enough for the unrecorded practice mode.
const mac=existsSync(bundle)||['--verify','--record','--practice'].includes(process.argv[2]??'')
  ?bundle:join(root,'mac/.build/debug/HarnessMac');
const reply='Recheck the budget.',comment='How long will the retries take?';
const pollMs=200,goalMs=30000,timeoutMs=120000;
type Observation='waiting'|'correct'|'wrong-task'|'changed';
type Read=()=>Promise<Observation>;

// Bound the acknowledgement between the start of the last negative read and
// the end of the first positive one. A sample spanning the goal is inconclusive.
export function timing(observation:Observation,lowerMs:number,upperMs:number){
  lowerMs=Math.floor(lowerMs);upperMs=Math.ceil(upperMs);
  const result=observation==='waiting'?'timeout':observation;
  const goal=result!=='correct'?'unverified':upperMs<=goalMs?'met':lowerMs>goalMs?'missed':'uncertain';
  return {result,goal,goalMs,pollMs,lowerMs,upperMs};
}
async function measure(read:Read,signal:AbortSignal){
  if(await read()!=='waiting')return timing('changed',0,0);
  const start=performance.now();
  console.log('Find the blocked Relay retry task in Rig Assistant. Open its Checkpoint tab, read the update, then choose “Mark updates seen”.');
  let lower=0;
  for(;;){
    await delay(pollMs,undefined,{signal});
    const began=performance.now()-start,result=await read(),elapsed=performance.now()-start;
    if(result!=='waiting'||elapsed>=timeoutMs)return timing(result,lower,elapsed);
    lower=began;
  }
}

function environment(home:string){
  return {HOME:home,HARNESS_HOME:home,TMPDIR:home,CFFIXED_USER_HOME:home,NO_COLOR:'1',
    PATH:dirname(process.execPath)+':/usr/bin:/bin',HARNESS_NODE:process.execPath,HARNESS_CLI:join(root,'src/cli.ts')};
}

// Keep the managed value inside the same private display boundary. Return
// only the verification outcome. Never forward its bytes to either client.
async function metric(home:string,projectId:string,input:Data){
  const requestId=randomUUID();
  return new Promise<string>((resolve,reject)=>{
    const req=request({socketPath:join(home,'local.sock'),path:'/v2/view',method:'POST',agent:false,
      headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(5000)},response=>{
      const chunks:Buffer[]=[];
      response.on('data',b=>chunks.push(b)).on('error',reject).on('end',()=>{
        try{
          const {version,requestId:id,ok,error,result}=JSON.parse(Buffer.concat(chunks).toString('utf8'));
          assert.ok(id===requestId&&version===2);
          if(!ok)return resolve(error.code);
          assert.ok(response.headers['cache-control']==='no-store'&&result.synthetic===true&&
            result.managedView.scopeId===projectId&&result.managedView.generation===input.expectedRevision&&
            result.managedView.contextId===input.contextId&&Number.isFinite(result.metricMs));
          resolve('visible');
        }catch{reject(Error('Invalid managed response.'))}
      });
    });
    req.on('error',reject);
    req.end(JSON.stringify({version:2,requestId,projectId,operation:'lab.transientMetric',input}));
  });
}

async function prepare(home:string){
  function studio(commands:string[]){
    const result=spawnSync(rig,['studio'],{env:environment(home),cwd:home,
      input:[...commands,'/quit',''].join('\n'),encoding:'utf8',timeout:20000});
    assert.ok(result.status===0&&!/^  !|Unknown command/m.test(result.stdout),'Studio command failed.');
    assert.ok(!protectedText.test(result.stdout+result.stderr),'Protected output found in Studio.');
    return result.stdout;
  }
  const blocker='Waiting for integration coverage',nextStep='Review the retry budget';
  // Both tasks start unseen. Marking the other one is a measurable error.
  const feature=['open DEV-284','/open 1'],other=['open INC-42','/open 1'];
  studio(['/lab',...feature,'/read','/try exponential 2','/design','/confirm','/comment 4 '+comment,'/suggest',
    '/blocker '+blocker,'/note '+nextStep,'/save','/sources work ci','/home',...other,'/note Review unsent incident update','/save']);

  // config.ts resolves the socket once on import. This entry point runs in its own process.
  process.env.HARNESS_HOME=home;
  const {invoke}=await import('../src/client.ts');
  const {contextId}=await invoke('project.list');
  const {items}=await invoke('inbox.list',{contextId});
  const find=(ref:string)=>items.find((row:Data)=>row.reference===ref);
  const item=find('DEV-284'),incident=find('INC-42');
  assert.ok(item?.unreviewed&&incident?.unreviewed&&incident.projectId===item.projectId);
  const {projectId}=item;
  const call=(op:string,input:Data={})=>invoke(op,{contextId,...input},projectId);
  const task=({workItemId,taskId}:Data)=>({workItemId,taskId});
  const get=(row=item)=>call('work.get',task(row));
  const initial=await get(),initialIncident=await get(incident);
  assert.ok(initial.checkpoint.blocker===blocker&&initial.checkpoint.nextStep===nextStep);
  assert.ok(initial.reviewToken&&initialIncident.reviewToken&&initial.consulted.some((s:Data)=>s.kind==='ci'));
  const scope={...task(item),sessionId:initial.sessions[0].sessionId};
  const {documents}=await call('document.list',scope);
  const doc=documents.find((d:Data)=>d.title.startsWith('RFC-12'));
  assert.ok(doc);
  const paper=(op:string,extra:Data={})=>call(op,{...scope,documentId:doc.documentId,...extra});
  const original=await paper('document.get');
  const {threads}=await paper('thread.list');
  const thread=threads.find((t:Data)=>t.status==='open'&&t.attachment==='attached'&&t.pendingSuggestionId);
  assert.ok(thread);
  const discussion=()=>paper('thread.get',{threadId:thread.threadId});
  const initialThread=await discussion();
  const openPaper=[...feature,'/docs','/doc 1','/thread 1'];
  const initialText=studio([...openPaper,'/inspect']);
  assert.ok(initialText.includes(comment)&&initialText.includes(thread.anchor.quote)&&initialText.includes('Review before /accept'));

  async function observe():Promise<Observation>{
    const [current,second]=await Promise.all([get(),get(incident)]);
    if(current.reviewToken!==initial.reviewToken||second.reviewToken!==initialIncident.reviewToken)return 'changed';
    if(second.unreviewed!==true)return 'wrong-task';
    return current.unreviewed===false?'correct':'waiting';
  }
  async function replied(){
    const result=await discussion();
    return result.status==='open'&&result.attachment==='attached'&&
      Number(result.threadRevision)===Number(initialThread.threadRevision)+1&&
      result.messages.length===initialThread.messages.length+1&&result.messages.at(-1).message===reply;
  }
  async function splitDraft(){
    const current=await paper('document.get');
    if(current.drafts.length!==1||current.revision!==original.revision)return;
    const {sessionId,draftId}=current.drafts[0];
    const draft=await paper('document.getDraft',{sessionId,draftId});
    const added=draft.blocks.find((b:Data)=>!original.blocks.some((old:Data)=>old.id===b.id));
    if(draft.blocks.length!==original.blocks.length+1||!added?.text?.trim()||
       draft.selection?.blockId!==added.id||draft.selection.from!==draft.selection.to)return;
    return {sessionId,draftId,draft};
  }
  async function saved(snapshot:Awaited<ReturnType<typeof splitDraft>>){
    if(!snapshot)return false;
    const body=await paper('document.get'),thread=await discussion();
    if(Number(body.revision)!==Number(original.revision)+1||body.drafts.length||thread.attachment!=='attached'||
      JSON.stringify(body.blocks)!==JSON.stringify(snapshot.draft.blocks))return false;
    const output=studio(openPaper);
    return output.includes(comment)&&output.includes('Discussion    /    open    /    attached')&&
      output.includes('RFC-12')&&output.includes('v'+body.revision)&&
      body.summaries.every((line:string)=>output.includes(line.replaceAll('\n',' ')))&&
      thread.messages.every((m:Data)=>output.includes(m.message));
  }
  async function access(inspect?:InspectPane){
    const note='Check that the unrelated note survives';
    const {sessionId}=await call('session.open',task(item));
    const draft=await call('work.saveDraft',{...task(item),sessionId,expectedRevision:'0',
      baseRevision:(await get()).checkpointRevision,patch:{nextStep:note}});
    const retained=async()=>!!(await get()).drafts.find((d:Data)=>d.draftId===draft.draftId&&d.body.nextStep===note);
    // Only the draft depends on the source. Its unrelated parent stays visible.
    const {observations}=await call('lab.read',{...scope,case:'feature'});
    const evidenceId=observations[0].evidenceId;
    const {documentId}=await call('document.create',{...scope,title:'Private notes',expectedRevision:'0'});
    const {draftId}=await call('document.saveDraft',{...scope,documentId,baseRevision:'1',expectedRevision:'0',
      title:'Draft bound to a fixture source',blocks:[],evidenceIds:[evidenceId]});
    const read=()=>call('document.getDraft',{...scope,documentId,draftId});
    assert.ok((await read()).draftId===draftId);
    const fenced=async()=>{
      await assert.rejects(read(),{code:'NOT_AVAILABLE'});
      assert.equal((await call('document.get',{...scope,documentId})).drafts.length,0);
    };
    const {grantRevision,enabled}=await call('project.get');
    assert.ok(enabled&&await retained());
    const view=(expectedRevision:string)=>metric(home,projectId,{...task(incident),sessionId:initialIncident.sessions[0].sessionId,
      contextId,expectedRevision});
    assert.equal(await view(grantRevision),'visible');
    const revoked=await call('lab.access',{enabled:false,expectedRevision:grantRevision});
    assert.ok(!revoked.enabled&&await retained());
    assert.equal(await view(grantRevision),'ACCESS_DENIED');
    await fenced();
    const restored=await call('lab.access',{enabled:true,expectedRevision:revoked.grantRevision});
    assert.ok(restored.enabled&&await retained());
    assert.equal(await view(grantRevision),'STALE_REVISION');
    assert.equal(await view(restored.grantRevision),'visible');
    await call('lab.read',{...scope,case:'feature'});
    await fenced();
    studio([...other,'/refresh','/drafts']);
    const terminal=await exerciseTerminal(home,environment(home),rig,note,inspect);
    for(const file of readdirSync(home).filter(name=>name.startsWith('registry.sqlite')))
      assert.ok(!protectedText.test(readFileSync(join(home,file),'latin1')),'Protected marker in registry.');
    return terminal;
  }
  async function rehearse(){
    assert.equal(await observe(),'waiting');
    studio([...feature,'/reviewed']);
    assert.equal(await observe(),'correct');
    studio([...other,'/reviewed']);
    assert.equal(await observe(),'wrong-task');
    studio([...openPaper,'/reply '+reply]);
    assert.ok(await replied());
    const blocks=[...original.blocks,{type:'paragraph',text:'東京'}];
    await paper('document.saveDraft',{baseRevision:original.revision,expectedRevision:'0',title:original.title,blocks,
      selection:{blockIndex:blocks.length-1,from:2,to:2}});
    const split=await splitDraft();
    assert.ok(split);
    await paper('document.save',{draftId:split.draftId,draftRevision:split.draft.revision,expectedRevision:original.revision});
    assert.ok(await saved(split));
    const terminal=await access();
    assert.equal(await observe(),'changed');
    return terminal;
  }
  return {observe,replied,splitDraft,saved,access,rehearse};
}


type Result={id:string;expected:string;state:'unverified'|'observed'|'failed'|'skipped';reason?:string;daemon?:boolean;recordedAt?:string};
const prompts={
  'OPERATE-1':'Did you read and mark the blocked retry checkpoint seen before acknowledging any other task?',
  'V05-navigation':'Using only the keyboard, open DEV-284 in Workspace, choose Documents, then open RFC-12. Reach the text, retry figure, discussion and Inspect suggestion. Move back to the editor without a focus trap.',
  'V05-voiceover':'With VoiceOver already running, check the reading order, both versions of the suggestion and focus return. Leave the suggestion undecided.',
  'V05-zoom':'Use Document zoom or Command-plus to reach 200%. Check that the editor, retry figure and discussion remain usable.',
  'V05-motion':'If Reduce Motion is already on, check focus and transitions while moving between editor and discussion.',
  'V05-reply':'Use only the keyboard to post this exact reply on the existing RFC-12 discussion once, including punctuation — '+reply,
  'V05-composition':'Use an installed input method. At the end of an unrelated paragraph press Return. Compose a fictional word on the new line. Wait for the draft. Leave the caret there without saving the revision yet.',
  'V05-reopen':'Leave and reopen RFC-12 in the same session. Verify the draft and caret. Choose Save revision, confirm, reopen and verify the text and discussion. The guide also checks Studio.',
  'V10-visible':'Close the document. In Workspace open INC-42 → Incident → Synthetic queue delay → Show for up to 1.2s. While the value is visible switch away. It must stay gone on return.',
  'V10-pending':'Request it again and hide the app immediately, before the result arrives. On return the old response must stay hidden. Skip if you could not observe a pending request.',
  'V10-accessibility':'Check that neither the dismissed reading nor a pending response remains in the accessibility tree.',
  'V10-sleep':'Only if this session spanned real sleep with a visible or pending reading, verify no value returned after wake. Otherwise skip. Do not trigger sleep.',
  'V10-restoration':'Only after an actual OS restoration attempt, check that no stale value returned in either the view or the accessibility tree. A normal launch is insufficient.',
  'V10-access':'After the fixture loses and regains access, verify the old reading stays hidden and the unrelated feature draft remains available.',
  'V10-history':'Check this exercise’s terminal scrollback and drafts for any protected value. Do not paste or transcribe it.'
};
type CheckId=keyof typeof prompts;
export function participantRecord(binary=mac,accessOnly=false,prebuildSourceSha256?:string){
  function diagnostic(file:string,args:string[]){
    const result=spawnSync(file,args,{cwd:root,encoding:'utf8',timeout:5000,env:{PATH:'/usr/bin:/bin'}});
    return result.status===0?result.stdout.trim():undefined;
  }
  const commit=diagnostic('/usr/bin/git',['rev-parse','HEAD']);
  const hardware=diagnostic('/usr/sbin/sysctl',['-n','hw.model']);
  const dirty=diagnostic('/usr/bin/git',['status','--porcelain']);
  return {
    version:accessOnly?4:2,mode:accessOnly?'access-review':'guided-human',fixture:'Relay',started:new Date().toISOString(),
    build:{commit:commit&&/^[0-9a-f]{40}$/.test(commit)?commit:'unknown',dirty:dirty===undefined?null:!!dirty,
      ...(accessOnly?{...candidateBinding(binary),sourceSha256:sourceBinding(),prebuildSourceSha256}:binding(binary)),
      node:process.version,hardware:hardware&&/^[a-zA-Z0-9,.-]{1,48}$/.test(hardware)?hardware:'unknown',
      os:process.platform,arch:process.arch,kernel:release(),macOS:diagnostic('/usr/bin/sw_vers',['-productVersion'])},
    settings:{} as Record<string,string>,timing:undefined as ReturnType<typeof timing>|undefined,
    reportedErrors:undefined as string|undefined,
    checks:Object.entries(prompts).filter(([id])=>!accessOnly||id.startsWith('V10-')).map(([id,expected]):Result=>({id,expected,state:'unverified'})),
    scope:reportScope,terminal:'not-run' as TerminalCheck,restoration:'not-tested',
    interviewFinished:false
  };
}

type Scenario=Awaited<ReturnType<typeof prepare>>;
async function manual(test:Scenario,startMac:(mark?:string)=>Promise<ChildProcess>,signal:AbortSignal,record:boolean,
  binary=mac,accessDirectory?:string,prebuildSourceSha256?:string){
  const report=participantRecord(binary,!!accessDirectory,prebuildSourceSha256);
  if(accessDirectory)assert.equal(report.build.sourceSha256,prebuildSourceSha256,'Candidate sources changed before the interview.');
  const target=record?join(accessDirectory??mkdtempSync(join(homedir(),'.rig-walkthrough-')),'results.json'):undefined;
  const terminal=createInterface({input:process.stdin,output:process.stdout,terminal:false,historySize:0});
  const closed=new AbortController();
  let client!:ChildProcess;
  terminal.once('close',()=>closed.abort());
  const asking=AbortSignal.any([closed.signal,signal]);
  async function choose(question:string,options:string[]){
    for(;;){
      const answer=(await terminal.question(question+' ['+options.join('/')+'] ',{signal:asking})).trim().toLowerCase();
      if(options.includes(answer))return answer;
      console.log('Enter one of the listed choices.');
    }
  }
  async function openStudyClient(key:'window'|'relaunchWindow'){
    if(!accessDirectory){client=await startMac();return async()=>{}}
    // Do not print the answer or store the marker. Only this fresh foreground
    // client inherits it; the daemon, Studio and ordinary Rig never receive it.
    const choices=new Set<string>();
    while(choices.size<4)choices.add(String(randomInt(100000,1000000)));
    const options=[...choices],mark=options[randomInt(options.length)];
    client=await startMac(mark);
    return async()=>{
      const picked=await choose('Bring the temporary Rig window forward. In Terminal choose the six-digit Access review code shown in that window.',[...options,'skip']);
      const ok=picked===mark&&client.exitCode===null&&client.signalCode===null;
      report.settings[key]=ok?'confirmed':'unconfirmed';
      if(!ok)throw Error('Study window unconfirmed.');
    };
  }
  const inspectPane:InspectPane=async(kind,history)=>{
    console.log('Read the retained '+(kind==='rich'?'interactive':'plain')+' Studio history from this disposable pane. Check every page for a managed queue value. Do not copy any content.');
    const lines=history.split('\n'),size=Math.max(6,Math.min(20,(process.stdout.rows||24)-5));
    let observation='observed';
    for(let i=0;i<lines.length;i+=size){
      console.log(lines.slice(i,i+size).join('\n'));
      const last=i+size>=lines.length;
      const answer=await choose(last?'Finished inspecting this pane?':'Inspect the next page?', [last?'observed':'next','fail','skip']);
      if(answer==='fail'||answer==='skip'){observation=answer==='fail'?'failed':'skipped';break}
    }
    report.settings[kind==='rich'?'richHistory':'plainHistory']=observation;
  };
  const row=(id:CheckId)=>report.checks.find(r=>r.id===id)!;
  function skip(id:CheckId,reason:string){Object.assign(row(id),{state:'skipped',reason,recordedAt:new Date().toISOString()})}
  async function step(id:CheckId,proof?:()=>Promise<boolean>){
    const entry=row(id);
    const answer=await choose('\n'+id+' · '+entry.expected,['ok','fail','skip']);
    entry.recordedAt=new Date().toISOString();
    if(answer==='skip'){skip(id,'not-observed');return}
    if(answer==='fail'){
      entry.state='failed';
      entry.reason=await choose('Observed problem',reasons);
      return;
    }
    if(client.exitCode!==null||client.signalCode!==null){
      entry.state='failed';entry.reason='client-exited';return;
    }
    if(proof){
      entry.state='failed';entry.reason='verification-interrupted';
      entry.daemon=await proof();
      if(!entry.daemon){entry.reason='state-mismatch';console.log('The required change was not verified.');return}
      delete entry.reason;
    }
    entry.state='observed';
  }
  try{
    const confirmStart=await openStudyClient('window');
    await confirmStart();
    console.log('Disposable Relay study. Use fictional text only. No settings or power changes are required.');
    console.log('Choose ok only for what you actually observed. Skip unavailable conditions. Do not type raw notes.');
    console.log(target?'A private JSON result will be saved under your home folder.':'No file will be saved. Use --record for a private JSON result.');
    if(accessDirectory){
      console.log('F08 only. Start in the marked window at Rig Assistant, open INC-42, then choose Workspace and Incident. If no document is open, go directly to the synthetic queue delay. Return to this terminal after each step.');
      report.settings.reviewer=await choose('Your role for this candidate',accessSettings.reviewer);
      report.settings.accessibility=await choose('Which already available method are you using for accessibility inspection?',accessSettings.accessibility);
    }else{
    const timed=row('OPERATE-1');
    if(await choose('Wait for Rig Assistant to list your Relay work. Leave both tasks unseen. Start the timed task?',['start','skip'])==='start'){
      const sample=report.timing=await measure(test.observe,signal);
      timed.daemon=sample.result==='correct';
      if(!timed.daemon){
        timed.state='failed';timed.reason=sample.result;timed.recordedAt=new Date().toISOString();
        console.log('No valid timing. Outcome was '+sample.result+'.');
      }else{
        console.log('Daemon observed the correct update between '+sample.lowerMs+' and '+sample.upperMs+' ms. Goal '+sample.goal+'.');
        await step('OPERATE-1');
      }
      report.reportedErrors=await choose('How many navigation or selection errors did you notice?',errors);
    }else skip('OPERATE-1','not-started');
    console.log('\nReport current settings only. Leave system preferences unchanged.');
    for(const [key,options] of Object.entries(settings))
      report.settings[key]=await choose(key==='input'?'Installed input method used for composition':key,options);
    await step('V05-navigation');
    if(report.settings.voiceover==='on')await step('V05-voiceover');
    else skip('V05-voiceover','not-enabled-or-unknown');
    await step('V05-zoom');
    if(report.settings['reduce-motion']==='on')await step('V05-motion');
    else skip('V05-motion','not-enabled-or-unknown');
    await step('V05-reply',test.replied);
    let draft:Awaited<ReturnType<Scenario['splitDraft']>>;
    if(report.settings.input!=='none')await step('V05-composition',async()=>!!(draft=await test.splitDraft()));
    else skip('V05-composition','no-input-method');
    if(draft)await step('V05-reopen',()=>test.saved(draft));
    else skip('V05-reopen','no-verified-draft');

    }
    await step('V10-visible');
    await step('V10-pending');
    if(report.settings.accessibility==='unavailable')skip('V10-accessibility','not-observed');
    else await step('V10-accessibility');
    if(accessDirectory)report.settings.sleep=await choose('If this session has already spanned real sleep, which state was present just before sleep? Leave power settings alone.',accessSettings.sleep);
    if(report.settings.sleep==='not-observed')skip('V10-sleep','not-observed');
    else await step('V10-sleep');
    if(await choose('To check restoration, quit only the temporary Mac app during a reading. Relaunch after it exits?',['relaunch','skip'])==='relaunch'){
      if(client.exitCode===null&&client.signalCode===null)skip('V10-restoration','app-still-running');
      else{
        const confirmRelaunch=await openStudyClient('relaunchWindow');
        console.log('Rig opts private windows out of restoration. Report suppression only if you know the OS attempted restoration.');
        if(accessDirectory)report.settings.restorationBasis=await choose('What confirmed an OS restoration attempt? A fresh launch alone is ordinary.',accessSettings.restorationBasis);
        const result=await choose('What happened on relaunch?',['suppressed','restored','ordinary','unknown']);
        if(result==='ordinary'||result==='unknown'||accessDirectory&&!['os-prompt','os-record'].includes(report.settings.restorationBasis))skip('V10-restoration','ordinary-launch');
        else{report.restoration=result;await step('V10-restoration')}
        if(accessDirectory)console.log('After observing restoration, if the reviewed app has no window, open a new window in that app to identify the relaunch.');
        await confirmRelaunch();
      }
    }else skip('V10-restoration','not-relaunched');
    if(await choose('Create a separate DEV-284 draft and test the synthetic protected read before, during and after revocation?',['run','skip'])==='run'){
      const access=row('V10-access');
      access.state='failed';access.reason='verification-interrupted';
      try{report.terminal=await test.access(accessDirectory?inspectPane:undefined)}
      catch(error){
        if(error instanceof ProtectedTerminalContent){
          Object.assign(row('V10-history'),{state:'failed',reason:'stale-value',recordedAt:new Date().toISOString()});
        }
        throw error;
      }
      access.daemon=true;
      delete access.reason;
      console.log('Daemon denied the old grant and a draft tied to that source. Reload DEV-284 and view the saved draft in Sessions.');
      console.log('Look for “Check that the unrelated note survives”. Private terminal check · '+report.terminal+'.');
      await step('V10-access');
    }else skip('V10-access','not-exercised');
    if(accessDirectory&&(report.settings.plainHistory==='failed'||report.settings.richHistory==='failed')){
      Object.assign(row('V10-history'),{state:'failed',reason:'stale-value',recordedAt:new Date().toISOString()});
    }else if(accessDirectory&&(report.settings.plainHistory!=='observed'||report.settings.richHistory!=='observed')){
      skip('V10-history','not-observed');
    }else{
      if(accessDirectory)console.log('You inspected both Studio histories. Now check the draft displayed by the marked Rig window before answering.');
      await step('V10-history');
    }
    report.interviewFinished=true;
  }finally{
    terminal.close();
    let stableBuild=false;
    try{
      const scoped=accessDirectory?candidateBinding(binary):undefined;
      const latest=scoped?{...scoped,sourceSha256:sourceBinding()}:binding(binary);
      stableBuild=latest.macBinarySha256===report.build.macBinarySha256&&latest.sourceSha256===report.build.sourceSha256&&
        (!scoped||'macBundleSha256' in report.build&&scoped.macBundleSha256===report.build.macBundleSha256&&
          prebuildSourceSha256===latest.sourceSha256);
    }catch{}
    const text=JSON.stringify(seal({...report,finished:new Date().toISOString(),stableBuild}),null,2)+'\n';
    if(target){
      writeFileSync(target,text,{flag:'wx',mode:0o600});
      console.log('Private result saved in ~/'+target.slice(homedir().length+1));
      const review=verify(target,prompts,binary);
      console.log('Result check · '+review.status+'. Human review is required.');
      if(review.gaps.length)console.log('Gaps · '+review.gaps.join(', '));
      if(accessDirectory&&review.status!=='review-required')process.exitCode ||= 1;
    }else console.log(text);
    const outstanding=report.checks.filter(r=>r.state!=='observed').map(r=>r.id);
    if(outstanding.length)console.log('Open observations · '+outstanding.join(', '));
    if(report.checks.some(r=>r.state==='failed'))process.exitCode ||= 1;
  }
}


async function main(){
  const mode=process.argv[2]??'';
  if(mode==='--verify'&&process.argv.length<=4){
    const result=verify(process.argv[3],prompts,mac);
    console.log(JSON.stringify(result,null,2));
    process.exitCode=result.status==='review-required'?0:result.status==='invalid'?1:2;
    return;
  }
  const access=mode==='--access-review'||mode==='--access-check';
  if(process.argv.length>3||!access&&!['','--record','--practice','--check','--rehearse'].includes(mode)){
    console.error('Usage: node scripts/walkthrough.ts [--check | --rehearse | --practice | --record | --access-review | --access-check | --verify [results.json]]');
    process.exitCode=1;return;
  }
  const automatic=mode==='--check'||mode==='--rehearse'||mode==='--access-check';
  if(!automatic&&(!process.stdin.isTTY||!process.stdout.isTTY||process.platform!=='darwin'||!access&&!existsSync(mac))){
    console.error('Run make '+(access?'access-review':mode==='--practice'?'ui-practice':'walkthrough')+' in an interactive Mac terminal. Use --check for preparation only.');
    process.exitCode=1;return;
  }
  process.umask(0o077);
  const home=mkdtempSync(join(realpathSync('/tmp'),'rig-walk-'));
  const children:ChildProcess[]=[],stop=new AbortController(),{signal}=stop;
  for(const name of ['SIGINT','SIGTERM','SIGHUP'] as const)process.once(name,()=>{
    process.exitCode=name==='SIGINT'?130:1;
    stop.abort();
  });
  async function launch(file:string,args:string[],mark?:string){
    signal.throwIfAborted();
    const child=spawn(file,args,{env:{...environment(home),...(mark?{RIG_ACCESS_REVIEW_MARK:mark}:{})},cwd:home,stdio:'ignore'});
    children.push(child);
    if(file===rig)child.once('exit',()=>stop.abort());
    await once(child,'spawn');
    return child;
  }
  let accessDirectory:string|undefined;
  try{
    let binary=mac,prebuildSourceSha256:string|undefined;
    if(access){
      accessDirectory=automatic?home:mkdtempSync(join(realpathSync(homedir()),'.rig-access-'));
      const destination=join(accessDirectory,'candidate');
      mkdirSync(destination,{mode:0o700});
      prebuildSourceSha256=sourceBinding();
      const built=spawnSync(rig,['mac','--build-only',destination],{stdio:'inherit',timeout:240000});
      assert.equal(built.status,0);
      binary=join(destination,'Rig.app','Contents','MacOS','HarnessMac');
      candidateBinding(binary);
      assert.equal(sourceBinding(),prebuildSourceSha256);
    }
    await launch(rig,['daemon']);
    for(let n=0;n<100&&!existsSync(join(home,'local.sock'));n++)await delay(50,undefined,{signal});
    signal.throwIfAborted();
    assert.ok(existsSync(join(home,'local.sock')));
    const test=await prepare(home);
    if(mode==='--practice'){
      // Use the real seeded client, without entering the interview or writing a participant record.
      const client=await launch(mac,[]);
      const lines=createInterface({input:process.stdin,output:process.stdout,terminal:false,historySize:0});
      try{
        console.log('Relay practice only. No timer or participant report. All practice edits are temporary.');
        console.log('Press Return here to close this Rig window and remove the practice profile.');
        await Promise.race([once(lines,'line',{signal}),once(lines,'close',{signal}),once(client,'exit',{signal})]);
        if(client.exitCode!==null&&client.exitCode!==0)throw Error('Practice client exited.');
      }finally{lines.close()}
    }else if(!automatic)await manual(test,mark=>launch(binary,[],mark),signal,mode==='--record'||access,binary,accessDirectory,prebuildSourceSha256);
    else if(access){
      const report=participantRecord(binary,true,prebuildSourceSha256);
      assert.equal(report.checks.length,7);
      const histories:string[]=[];
      const terminal=await test.access(async(kind,history)=>{
        assert.ok(history.trim().length>0);
        histories.push(kind);
      });
      if(terminal==='verified')assert.deepEqual(histories.sort(),['plain','rich']);
      console.log(JSON.stringify({mode:'F08 preparation',human:false,terminal,screenedPanes:histories.length,
        revocationChecked:true,acceptanceGranted:false}));
    }else{
      const rehearsal=mode==='--rehearse';
      const terminal=rehearsal?await test.rehearse():'not-run';
      console.log(JSON.stringify({mode:rehearsal?'synthetic-rehearsal':'synthetic-preparation',human:false,
        clients:['daemon','studio'],terminal,verified:['two-unseen-tasks','checkpoint-and-ci','rfc-discussion',
          ...(rehearsal?['correct-acknowledgement','wrong-task','changed-checkpoint','posted-reply',
            'draft-selection','studio-parity','revocation-and-regrant','source-draft-fenced','unrelated-draft']:[]),
          ...(terminal==='verified'?['tmux-scrollback','plain-and-fullscreen-pty']:[])],
        unverified:['OPERATE-1','V05','V10','QA-1']}));
    }
  }catch(error){
    // Avoid printing child output, file paths, payloads, request IDs or terminal input.
    const stack=error instanceof Error?error.stack:undefined;
    const where=stack?.match(/walkthrough\.ts:(\d+):\d+/)?.[1];
    const steps=[...stack?.matchAll(/walkthrough-terminal\.ts:(\d+):\d+/g)??[]].map(match=>match[1]);
    console.error(signal.aborted?'Walkthrough stopped.':'Walkthrough verification stopped.'+(where?' Check line '+where+'.':'')+
      (steps.length?' Terminal lines '+steps.join(', ')+'.':''));
    process.exitCode ||= 1;
  }finally{
    for(const child of children.reverse()){
      if(!child.pid||child.exitCode!==null||child.signalCode!==null)continue;
      const closed=once(child,'close');
      child.kill('SIGTERM');
      const timer=setTimeout(()=>child.kill('SIGKILL'),3000);
      try{await closed}finally{clearTimeout(timer)}
    }
    rmSync(home,{recursive:true,force:true});
    if(accessDirectory&&accessDirectory!==home&&!existsSync(join(accessDirectory,'results.json'))){
      rmSync(join(accessDirectory,'candidate'),{recursive:true,force:true});
      if(readdirSync(accessDirectory).length===0)rmdirSync(accessDirectory);
    }
  }
}

if(import.meta.main)await main();
