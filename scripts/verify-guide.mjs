// Dedicated AppKit event loop. swift test's command-line host cannot reliably
// report occlusion. Use a disposable build with a test entry and optional layout markers.
import assert from 'node:assert/strict';
import {spawn,spawnSync,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {constants,copyFileSync,cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

assert.equal(process.platform,'darwin','Requires macOS. Window probes also require a logged-in desktop.');
const layout=process.argv[2]==='--panel-layout';
const combined=process.argv[2]==='--combined';
const snapshots=process.argv[2]==='--snapshots',teachCopy=snapshots||process.argv[2]==='--imported';
const mixed=process.argv[2]==='--connected-panel';
const bridge=process.argv[2]==='--delivery-bridge';
const delivery=bridge||process.argv[2]==='--delivery-panel';
const speech=mixed||process.argv[2]==='--speech-panel';
assert([undefined,'--panel-layout','--combined','--panel','--settings','--assistant','--loopback','--teaching','--speech-panel','--connected-panel','--delivery-panel','--delivery-bridge','--active-screen','--snapshots','--imported'].includes(process.argv[2]));
const assistant=combined||snapshots||speech||['--assistant','--active-screen'].includes(process.argv[2]);
const root=fileURLToPath(new URL('../',import.meta.url));
const scratch=mkdtempSync('/private/tmp/rig-guide-'),home=join(scratch,'profile');
const stage=join(scratch,'app'),sources=join(stage,'Sources/HarnessMac');
try{
  mkdirSync(home,{mode:0o700});
  for(const path of ['Package.swift','Sources','VoiceUsage.plist'])
    cpSync(join(root,'mac',path),join(stage,path),{recursive:true});
  mkdirSync(join(stage,'Tests/HarnessMacTests'),{recursive:true});
  const entry=join(sources,'Workbench.swift'),body=readFileSync(entry,'utf8');
  assert.equal(body.match(/^@main$/gm)?.length,1);
  writeFileSync(entry,body.replace(/^@main$/m,''));
  cpSync(join(root,'mac/Tests/GuideProbe/GuideRunner.swift'),join(sources,'GuideRunner.swift'));
  if(delivery)cpSync(join(root,'mac/Tests/GuideProbe/DeliveryProbe.swift'),join(sources,'DeliveryProbe.swift'));
  function instrument(name,changes){
    const path=join(sources,name+'.swift');
    let code=readFileSync(path,'utf8');
    for(const [match,replacement] of changes){
      assert.equal(code.split(match).length,2,match);
      code=code.replace(match,replacement);
    }
    writeFileSync(path,code);
  }
  if(teachCopy){
    // Exercise the SwiftUI actions and the real WebKit highlight verifier.
    // The only substitutes are fixed inert input bytes and one dropped reply.
    instrument('GuideRunner',[[`else if CommandLine.arguments.dropFirst().first == "--teaching"`,
      `else if CommandLine.arguments.dropFirst().first == "--imported" { try await runImported() }
                else if CommandLine.arguments.dropFirst().first == "--teaching"`]]);
    const marker='.task { await refreshTemplates() }';
    const lost='guard updated == expected else { throw BridgeError.failed }';
    instrument('WebGuideImportedTeaching',[
      [marker,marker+'.task { await probeIfRequested() }'],
      [lost,lost+'\n        if RevisionProbe.interrupt { RevisionProbe.interrupt = false; throw BridgeError.failed }']
    ]);
    const path=join(sources,'WebGuideImportedTeaching.swift');
    writeFileSync(path,readFileSync(path,'utf8')+'\n'+readFileSync(join(root,'mac/Tests/GuideProbe/ImportedProbe.swift'),'utf8'));
  }
  if(layout){
    cpSync(join(root,'mac/Tests/GuideProbe/PanelLayoutProbe.swift'),join(sources,'PanelLayoutProbe.swift'));
    instrument('GuideRunner',[
      ['app.setActivationPolicy(.accessory)','guard app.activationPolicy() == .prohibited || app.setActivationPolicy(.prohibited) else { exit(77) }'],
      ['else { try await runPanel() }','else { try await runPanelLayout() }'],
      ['print("Passed native guide"); exit(0)','print("Passed isolated panel layout"); exit(0)']]);
    instrument('AdaptivePanelVoice',[['private struct PanelVoiceMarker:', 'struct PanelVoiceMarker:']]);
    instrument('PrivatePlaybooks',[
      ['private struct PlaybookSessionView:', 'struct PlaybookSessionView:'],
      ['Text(verbatim:panelStatus(fact))','Text(verbatim:panelStatus(fact)).background(ProbeMarker(name:panelStatus(fact)).allowsHitTesting(false))']]);
  }else if(bridge){
    // Use an async command-line entry instead of starting an AppKit event loop.
    for(const [name,from,to] of [['GuideRunner','@main enum GuideRunner','enum GuideRunner'],
      ['DeliveryProbe','enum DeliveryBridgeMain','@main enum DeliveryBridgeMain']]){
      const path=join(sources,name+'.swift'),code=readFileSync(path,'utf8');
      assert.equal(code.split(from).length,2);
      writeFileSync(path,code.replace(from,to));
    }
  }else if(delivery){

    const mark=(match,label)=>[match,match+'.background(ProbeMarker(name:'+label+').allowsHitTesting(false))'];
    instrument('GuideRunner',[['else { try await runPanel() }','else { try await runDelivery() }']]);
    instrument('AdaptiveDelivery',[mark('Button("Coordinate file changes") { coordinating = true }','"coordinate"')]);
    instrument('AdaptiveCoordinatedChange',[
      mark('.disabled(selected.count >= 6 && !selected.contains(id))','file.str("name")'),
      mark('.accessibilityIdentifier("rig.delivery.designList")','"designs"'),
      // Keep all events within our own panel. Expose the menu's unmodified
      // document buttons inline, without opening a system-tracked menu.
      ['Menu("Choose a saved design") {','VStack {'],
      mark('.accessibilityIdentifier("rig.delivery.designRead")','"design"'),
      mark('.disabled(hasDiscussion || (!included && passages.count >= 8))','passage.text'),
      mark('.disabled(!discussions.contains(thread.threadId) && discussions.count >= 4)','"discussion"'),
      mark('Button("Open selected snapshots") { openSelection() }','"open"'),
      mark('Button("Review coding model request") { prepareModelReview(opened) }','"review"'),
      mark('Button(review.repair == nil ? "Back to proposed contents" : "Back to combined diff") { modelReview = nil }','"back"'),
      mark('.accessibilityIdentifier("rig.delivery.sendChange")','review.repair == nil ? "send" : "send repair"'),
      mark('.accessibilityIdentifier("rig.delivery.reviewTypeRepair")','"repair"'),
      mark('Button("Save reviewed private drafts") { save(review, opened: opened) }','review.preview.typeCheck?.status == .clear ? "save" : "blocked"'),
      mark('Button("Start another change", action: reset)','"saved"')
    ]);
    instrument('VoiceWorkspace',[
      mark('.accessibilityIdentifier("rig.voiceWork.connectedConsent")','"chat"'),
      mark('.accessibilityIdentifier("rig.voiceWork.codeConsent")','"code"'),
      mark('Toggle("Allow voice navigation and reviewed private changes in this window", isOn: $session.consent)','"navigation"'),
      mark('.accessibilityIdentifier("rig.voiceWork.end")','"close"')
    ]);
  }
  if(combined||process.argv[2]==='--loopback'){
    // Fault injection only at the serving boundary in the disposable build.
    // Leave the title, route, response headers and expected passage unchanged.
    const source=join(sources,'WebGuide.swift'),code=readFileSync(source,'utf8');
    const marker='let passage = Self.passage(route, query: query)';
    assert.equal(code.split(marker).length,2);
    writeFileSync(source,code.replace(marker,
      'let passage = getenv("RIG_PROBE_WRONG_BODY") != nil ? "Unexpected fixture body." : Self.passage(route, query: query)'));
  }
  if(assistant){
    // CLI-hosted SwiftUI can expose an empty AX tree. Add noninteractive frame
    // markers to our temporary build, leaving the real button actions intact.
    const shell=join(sources,'WorkspaceShell.swift');
    let code=readFileSync(shell,'utf8');
    for(const [match,label] of [
      ['.accessibilityIdentifier("rig.workspace.askRig")','Ask Rig'],
      ['.help("Toggle task focus")','Task Focus'],
      ['.accessibilityIdentifier("rig.workspace.switchReview")','Chooser'],
      ['.accessibilityIdentifier("rig.workspace.actOnce")','Act · Open once'],
      ['Button("Cancel") { dismissSwitch() }','Cancel'],
      ['Button("Open this project") { openProject(project, reviewed: true) }','Open this project']
    ]){
      assert.equal(code.split(match).length,2);
      code=code.replace(match,match+'.background(ProbeMarker(name:"'+label+'").allowsHitTesting(false))');
    }
    const bind='voiceWork.screen.bind($0)';
    assert.equal(code.split(bind).length,2);
    code=code.replace(bind,bind+'; if $0 != nil { ProbeMarker.screen = voiceWork.screen; ProbeMarker.commands = commands }');
    // Shorten only the local countdown, in the disposable build. The daemon
    // still considers the challenge live, so replay checks the retirement RPC.
    const commandsFile=join(sources,'PrivateCommands.swift');
    let commands=readFileSync(commandsFile,'utf8');
    for(const role of ['input','review']){
      const marker='.accessibilityIdentifier("rig.commands.'+role+'")';
      assert.equal(commands.split(marker).length,2);
      commands=commands.replace(marker,marker+'.background(ProbeMarker(name:"Private '+role+'").allowsHitTesting(false))');
    }
    const clock='ContinuousClock.now.advanced(by:.milliseconds(duration))';
    assert.equal(commands.split(clock).length,2);
    writeFileSync(commandsFile,commands.replace(clock,'ContinuousClock.now.advanced(by:.milliseconds(ProbeMarker.countdown(duration)))'));
    const focusMarker='ProbeMarker(name:"Task Focus")';
    assert.equal(code.split(focusMarker).length,2);
    writeFileSync(shell,code.replace(focusMarker,'ProbeMarker(name:focus ? "Show panels" : "Task Focus")'));
    const panel=join(sources,'VoiceWorkspace.swift');
    const needle='.accessibilityIdentifier("rig.voiceWork.start")';
    const source=readFileSync(panel,'utf8');
    assert.equal(source.split(needle).length,2);
    writeFileSync(panel,source.replace(needle,needle+'.background(ProbeMarker(name:"Voice start").allowsHitTesting(false))'));
  }
  if(speech){
    // Only the disposable build replaces the two hardware boundaries. Leave
    // recognition, consent, the turn limit, UI, command dispatch and TTS live.
    const file=join(sources,'NativeVoice.swift');
    let audio=readFileSync(file,'utf8');
    const mic='begin { [weak self] text in self?.completeTurn(text) }';
    const first=audio.indexOf('if continueConversation,allowInterruption,try await self.playWithInterruptions');
    const last=audio.indexOf('if continueConversation && self.conversing && self.turnsLeft > 0',first);
    assert.equal(audio.split(mic).length,2);
    assert.ok(first>0&&last>first);
    audio=audio.slice(0,first)+'try PanelAudio.output(data)\n                '+audio.slice(last);
    writeFileSync(file,audio.replace(mic,'PanelAudio.send = { [weak self] text in self?.completeTurn(text) }'));
    const session=join(sources,'VoiceWorkspace.swift');
    const init='screen.freeze(model)';
    const ui=readFileSync(session,'utf8');
    assert.equal(ui.split(init).length,2);
    writeFileSync(session,ui.replace(init,init+'; PanelAudio.current = self'));
  }
  if(combined||process.argv[2]==='--teaching'){
    const source=join(sources,'FixtureTeaching.swift');
    let code=readFileSync(source,'utf8');
    const markers=[
      ['.guideControl(target, model: model, activate: { false }, verify: { model.webGuide.route == route })','route.rawValue'],
      ['.disabled(!enabled || model.webGuide.verifiedURL == nil)','"record"'],
      ['Button("Review demonstration") { teaching = false; reviewing = true }.disabled(steps.isEmpty)','steps.isEmpty ? "waiting" : "review"'],
      ['TextField("Template name", text: $name)','"name"'],
      ['.disabled(!enabled || model.webGuide.verifiedURL == nil || name.trimmingCharacters(in: .whitespaces).isEmpty)','name.isEmpty ? "waiting" : "save"'],
      ['.toggleStyle(.checkbox)','revised ? "v2" : "v1"'],
      ['Button("Search fixture logs") { manuallyOpen(.logs, query: FixtureLogQuery(service: service, level: level, revised: revised)) }','"query"'],
      ['replayState = FixtureReplay(template: selected)\n                    }.disabled(!enabled)','"replay"'],
      ['.accessibilityIdentifier("rig.fixture.replay.service.\\(replacement.rawValue)")','(review.service == replacement ? "selected." : "parameter.")+replacement.rawValue'],
      ['Button("Confirm and run this step") { replay(selected, index) }.disabled(!enabled)','"confirm"'],
      ['Button("Save reviewed revision") { saveDrift(drift) }.disabled(!enabled || !stillObserved(drift))','"revise"'],
      ['Button("Keep current template") { resetReplay(); status = "Current template retained." }','"keep"']
    ];
    for(const [match,label] of markers){
      assert.equal(code.split(match).length,2,label);
      code=code.replace(match,match+'.background(ProbeMarker(name:'+label+').allowsHitTesting(false))');
    }
    writeFileSync(source,code);
  }
  const built=spawnSync('swift',['build','--package-path',stage],{stdio:'inherit',timeout:240000});
  assert.equal(built.status,0,'Failed to compile the isolated AppKit probe.');
  for(const mode of snapshots?['--active-screen','--imported']:combined?['--assistant','--loopback','--panel','--teaching','--active-screen']:speech?['--speech-panel']:[process.argv[2]??'--panel']){
  const profile=join(home,mode);
  mkdirSync(profile,{mode:0o700});
  const env={HOME:profile,HARNESS_HOME:profile,TMPDIR:profile,HARNESS_CLI:join(root,'src/cli.ts'),
    HARNESS_NODE:process.execPath,PATH:'/usr/bin:/bin'};
  if(layout){
    // No daemon, audio permission, real credentials, user input or foreground window.
    const {panelGuide}=await import('../src/panel-guidance.ts');
    const observationId=randomUUID();
    const reply=panelGuide({page:'playbooks',intent:'details',controls:['stop'],observationId,
      evidence:{state:'open',count:1,attention:1,positions:[1]}},true,true);
    const probe=spawnSync(join(stage,'.build/debug/HarnessMac'),[mode],{cwd:profile,stdio:'inherit',timeout:15000,
      env:{HOME:profile,CFFIXED_USER_HOME:profile,HARNESS_HOME:profile,TMPDIR:profile,PATH:'/usr/bin:/bin',
        RIG_OBSERVATION:observationId,RIG_REPLY:JSON.stringify(reply)}});
    if(probe.status===77){console.error('SKIP: native layout unavailable');process.exitCode=77}
    else assert.equal(probe.status,0,'Isolated native layout failed.');
    continue;
  }
  const spoken=mode==='--speech-panel';
  if(spoken)env.RIG_MAC_VOICE='1';
  if(mixed){
    const folder='.cache/rig/voice-v1',weights=join(folder,'ggml-base.en.bin');
    mkdirSync(join(profile,folder),{recursive:true,mode:0o700});
    copyFileSync(join(process.env.HOME,weights),join(profile,weights),constants.COPYFILE_FICLONE);
  }
  if(bridge){
    const checkout=join(profile,'dispatch');
    mkdirSync(checkout,{mode:0o700});
    writeFileSync(join(checkout,'loan.ts'),'export const limit: number = 5;');
    const git=(...args)=>{
      const result=spawnSync('git',['-c','core.hooksPath=/dev/null',...args],{
        cwd:checkout,env:{...env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',
          GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'writer@example.invalid',
          GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'writer@example.invalid'},timeout:8000});
      assert.equal(result.status,0,'Cannot prepare disposable checkout.');
    };
    git('init','-b','main');git('add','loan.ts');git('commit','-m','Set the initial limit');
  }
  const server=spawn(process.execPath,[join(root,'src/daemon.ts'),...(mixed?['--audio-only']:spoken?['--voice']:[])],
    {env:spoken&&!mixed?{...env,HOME:process.env.HOME}:env,cwd:root,stdio:'ignore'});
  const done=once(server,'exit');
  let connected;
  try{
    for(let i=0;i<120&&!existsSync(join(profile,'local.sock'))&&server.exitCode===null;i++)await delay(50);
    assert.ok(server.exitCode===null&&existsSync(join(profile,'local.sock')));
    const received=[],cancelled=[];
    if(bridge){
      // One synthetic 16-bit PCM sample. Never open an audio device.
      const wav=Buffer.alloc(46);
      wav.write('RIFF');wav.writeUInt32LE(38,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
      wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);
      wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(2,40);wav.writeInt16LE(64,44);
      writeFileSync(join(profile,'input.wav'),wav);
    }
    if(mixed||delivery){
      connected=createServer(async(req,res)=>{
        if(req.method!=='POST'||req.url!=='/answer'||Number(req.headers['content-length'])>8192){
          res.writeHead(403).end();return;
        }
        const chunks=[];
        for await(const part of req)chunks.push(part);
        try{
          const event=JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if(bridge&&['chat','transcribe'].includes(event.task)){
            const request=event.task==='chat'?'ask':'transcribe';
            cancelled.push([event.task,event.model]);
            if(event.model.endsWith('-spare')){res.writeHead(400).end();return}
            const timer=setTimeout(()=>res.writeHead(503).end(),3500);
            res.once('close',()=>{
              clearTimeout(timer);
              if(!res.writableEnded)writeFileSync(join(profile,request+'.closed'),'closed');
            });
            writeFileSync(join(profile,request+'.ready'),'ready');
            return;
          }
          received.push(event);
          if(delivery){
            const text=received.length===1?'export const limit: number = "wrong";':'export const limit: number = 7;';
            const proposal=JSON.stringify({edits:[{slot:1,text}]});
            res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({text:proposal}));
            return;
          }
          // Longer than the ordinary RPC deadline, within this provider's reply budget.
          await delay(5600);
          res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({text:'Connected answer. Go to documents.'}));
        }catch{res.writeHead(400).end()}
      });
      connected.listen(0,'127.0.0.1');await once(connected,'listening');
      env.RIG_GUIDE_PROVIDER='http://127.0.0.1:'+connected.address().port+'/answer';
      process.env.HARNESS_HOME=profile;
      const {localVoice}=await import('../src/voice-client.ts');
      const settings=JSON.parse(await localVoice('settings',Buffer.from('{}')));
      const {config,revision}=settings;
      assert.equal(settings.builtin,false);
      assert.deepEqual(settings.localRoles.sort(),delivery?[]:['speak','transcribe']);
      assert.equal(config.routes.chat,null);
      assert.equal(config.controlFallback,false);
      config.providers=[{id:'probe',label:'Probe',kind:'gateway',url:env.RIG_GUIDE_PROVIDER}];
      config.routes.chat={provider:'probe',model:'probe-model'};
      if(delivery)config.routes.code={provider:'probe',model:'probe-writer'};
      if(bridge){
        config.routes.transcribe={provider:'probe',model:'probe-mic'};
        config.fallbacks={transcribe:{provider:'probe',model:'mic-spare'},chat:{provider:'probe',model:'chat-spare'}};
      }
      const saved=await localVoice('configure',Buffer.from(JSON.stringify({revision,config,active:['probe']})));
      env.RIG_GUIDE_REVISION=JSON.parse(saved).revision;
    }
    const test=await promisify(execFile)(join(stage,'.build/debug/HarnessMac'),[mode],
      {env,cwd:stage,encoding:'utf8',timeout:spoken?180000:delivery?90000:45000}).catch(error=>{
        console.error(error.stdout,error.stderr);throw error;
      });
    if(bridge){
      assert.deepEqual(cancelled,[['chat','probe-model'],['transcribe','probe-mic']]);
      console.log('Mac bridge · Stopping a pending spoken question and transcription disconnected both primary requests before fallback.');
    }
    if(delivery){
      assert.equal(received.length,2,'Only the approved proposal and repair should reach Code.');
      for(const item of received){
        assert.equal(item.task,'code');assert.equal(item.model,'probe-writer');
        assert.deepEqual(Object.keys(item.input).sort(),['system','text']);
        assert.match(item.input.text,/Raise the limit to seven/);
        assert.match(item.input.text,/Preserve numeric values/);
        assert.doesNotMatch(JSON.stringify(item),/Unselected|Internal schedule|loan\.ts|sibling\.ts|privateSibling|documentId|threadId|sendKey|repairKey|fileId/i);
      }
      assert.match(received[0].input.text,/limit: number = 5/);
      assert.match(received[1].input.text,/wrong/);
      assert.match(received[1].input.text,/TS2322/);
    }
    if(mixed){
      assert.equal(received.length,1);
      assert.equal(existsSync(join(profile,'.cache/rig/voice-v1/Qwen3-0.6B-Q8_0.gguf')),false);
      console.log('Audio-only panel used local speech and one opted-in connected question without a local text model.');
      const [item]=received;
      assert.equal(item.task,'chat');assert.equal(item.model,'probe-model');
      assert.deepEqual(Object.keys(item.input).sort(),['system','text']);
      assert.match(item.input.text,/binary search/i);
      assert.doesNotMatch(JSON.stringify(item),/Relay|DEV-284|INC-42|backlog|webhook|checkpoint/i);
    }
    assert.match(test.stdout,bridge?/Passed native delivery bridge/:/Passed native guide/);
    if(mode!=='--panel')console.log(test.stdout.trim());
    else {
      assert.match(test.stdout,/Stale and deleted revisions did not navigate/);
      console.log(test.stdout.trim());
      console.log('Verified two isolated panels, Guide, one-shot Act, attachment, changed log outcome, cancellation, replacement, focus loss and ephemeral native Settings.');
    }
  }finally{
    connected?.closeAllConnections();connected?.close();
    if(server.exitCode===null)server.kill('SIGTERM');
    await done;
  }
  }
}finally{
  rmSync(scratch,{recursive:true,force:true});
}
