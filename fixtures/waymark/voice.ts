// Optional file-backed browser exercise. This process cannot observe a physical microphone or speaker.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {existsSync,realpathSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {speak} from '../../scripts/voice.ts';

export async function checkVoice(temp:string,link:string,phase:(name:string)=>void){
  phase('file voice · local speech synthesis');
  const commandOnly=process.env.RIG_SPEECH_COMMAND_TEST==='1';
  const audio=await speak(commandOnly?'End conversation.':'What is two plus three? Answer with one word.');
  const padded=Buffer.concat([audio,Buffer.alloc(128000)]);
  padded.writeUInt32LE(padded.length-8,4);
  padded.writeUInt32LE(padded.length-44,40);
  const file=join(temp,'question.wav');
  writeFileSync(file,padded,{mode:0o600,flag:'wx'});
  phase('file voice · disposable Chromium');
  for(const key of Object.keys(process.env)){
    if(key==='DEBUG'||key.startsWith('PW_')||key==='PWDEBUG'||key.startsWith('PLAYWRIGHT_')&&key!=='PLAYWRIGHT_BROWSERS_PATH')
      delete process.env[key];
  }
  const require=createRequire(import.meta.url);
  let library;
  try{library=require.resolve('playwright')}
  catch{library=createRequire(realpathSync(execFileSync('which',['playwright'],{encoding:'utf8'}).trim())).resolve('playwright')}
  const {chromium}=require(library);
  const browser=await chromium.launch({headless:true,env:{PATH:process.env.PATH,HOME:temp,TMPDIR:temp,LANG:'C'},
    ...(existsSync(chromium.executablePath())?{}:{channel:'chrome'}),
    args:['--use-fake-device-for-media-stream','--use-file-for-fake-audio-capture='+file,'--mute-audio',
      '--disable-background-networking','--disable-sync','--disable-component-update','--no-first-run']});
  try{
    const origin=new URL(link).origin;
    assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
    const context=await browser.newContext({serviceWorkers:'block'});
    await context.grantPermissions(['microphone'],{origin});
    let blocked=0;
    await context.route('**/*',(route:any)=>{
      if(new URL(route.request().url()).origin===origin)return route.continue();
      blocked++;
      return route.abort();
    });
    await context.routeWebSocket('**/*',(ws:any)=>{blocked++;return ws.close()});
    const page=await context.newPage();
    await page.addInitScript(`window.audioProof={starts:0,stops:0,played:0,ended:0};
      window.rigTiming={stops:[],playing:[]};
      const media=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia=async (...args)=>{
        const stream=await media(...args);
        for(const track of stream.getAudioTracks()){
          window.audioProof.starts++;
          const stop=track.stop.bind(track);
          track.stop=()=>{stop();window.audioProof.stops++;window.rigTiming.stops.push(performance.now())};
        }
        return stream;
      };
      const play=HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play=function(...args){
        this.addEventListener('playing',()=>{window.audioProof.played++;window.rigTiming.playing.push(performance.now())},{once:true});
        this.addEventListener('ended',()=>window.audioProof.ended++,{once:true});
        return play.apply(this,args);
      };`);
    let dialogs=0;
    page.on('dialog',async(dialog:any)=>{dialogs++;await dialog.dismiss()});
    await page.goto(link);
    const button=(id:string)=>page.locator('[data-act="'+id+'"]:visible').first();
    if(commandOnly){
      const proof=()=>page.evaluate(()=>(window as any).audioProof);
      let chats=0;
      page.on('request',(request:any)=>{if(request.url().endsWith('/api/ask'))chats++});
      phase('voice commands · end conversation');
      await button('conversation').click();
      await page.waitForFunction(()=>document.querySelector('#alert')?.textContent==='Conversation ended.',null,{timeout:18000});
      assert.deepEqual(await proof(),{starts:1,stops:1,played:0,ended:0});
      phase('voice commands · open fictional work and focus companion');
      await page.locator('#query').fill('Go to DEV 284.');
      await button('send').click();
      await button('choose').click({timeout:5000});
      await page.locator('.uwork h1').waitFor({timeout:6000});
      await page.keyboard.press('Control+Shift+J');
      await page.locator('.aContext #query').waitFor({timeout:3500});
      assert.equal(await page.locator('#attach').isChecked(),false);
      const command=async(text:string)=>{
        const buffer=await speak(text);
        const data=Buffer.concat([buffer,Buffer.alloc(128000)]);
        data.writeUInt32LE(data.length-8,4);
        data.writeUInt32LE(data.length-44,40);
        writeFileSync(file,data);
        await button('conversation').click();
        await page.locator('#sheet[open]').waitFor({timeout:12000});
      };
      phase('voice commands · change tab');
      await command('Go to another tab.');
      await page.locator('#sheet [data-act="tab"][data-i="docs"]').click({timeout:5000});
      await page.locator('.utabs .on[data-i="docs"]').waitFor({timeout:5000});
      phase('voice commands · change project');
      await command('Go to another project.');
      await page.locator('#sheet [data-act="project-open"]').filter({hasText:'Waymark voice practice'}).click({timeout:5000});
      await page.locator('.uwork h1').filter({hasText:'Waymark voice practice'}).waitFor({timeout:5000});
      assert.equal(chats,0);
      assert.equal(dialogs,0);
      assert.equal(blocked,0);
      assert.deepEqual(await proof(),{starts:3,stops:3,played:0,ended:0});
      return {schema:1,synthetic:true,browser:browser.version(),observedAt:new Date().toISOString(),
        input:'Three generated commands through browser fake microphone',spokenStop:true,typedWorkReference:true,
        companionShortcut:true,confirmedTab:'Documents',confirmedProject:'Waymark voice practice',
        chatCalls:chats,allTracksStopped:true,physicalObservation:false};
    }
    if(process.env.RIG_CAPTURE_VOICE_PREVIEW==='1'){
      await page.setViewportSize({width:1320,height:886});
      await page.locator('#interruptions').waitFor({timeout:6000});
      await page.evaluate(()=>document.fonts.ready.then(()=>true));
      await page.screenshot({path:'docs/previews/talk-to-rig.png'});
    }
    await page.locator('#spoken').check({timeout:6000});
    assert.equal(await page.locator('#talk').isChecked(),false);
    phase('file voice · record and review transcript');
    await button('record').click();
    await page.waitForFunction(()=>(window as any).audioProof.starts===1);
    await page.waitForTimeout(Math.round(audio.length/32)+700);
    await button('record').click();
    await page.waitForFunction(()=>!!document.querySelector<HTMLTextAreaElement>("#query")?.value,null,{timeout:50000});
    const transcript=await page.locator('#query').inputValue();
    assert.match(transcript,/\b(two|2)\b.*(plus|\+).*\b(three|3)\b/i);
    assert.equal(await page.locator('.bubble.assistant').count(),0);
    phase('file voice · send and play reply');
    await button('send').click();
    await page.waitForFunction(()=>(window as any).audioProof.ended===1,null,{timeout:70000});
    const answer=await page.locator('.bubble.assistant').innerText();
    assert.match(answer,/\b(five|5)\b/i);
    assert.equal(blocked,0);
    assert.deepEqual(await page.evaluate(()=>(window as any).audioProof),{starts:1,stops:1,played:1,ended:1});
    phase('file voice · single click and two automatic replies');
    await page.locator('#spoken').uncheck();
    const voice=await page.locator('#talk-hint strong').innerText();
    assert.match(voice,/^On device/);
    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);
    await page.getByRole('button',{name:'Talk to Rig',exact:true}).click();
    await page.waitForFunction(()=>(window as any).audioProof.starts===4,null,{timeout:95000});
    assert.equal(await button('conversation').innerText(),'End conversation');
    assert.equal(await page.locator('.bubble.assistant').count(),3);
    const proof=()=>page.evaluate(()=>(window as any).audioProof);
    assert.deepEqual(await proof(),{starts:4,stops:3,played:3,ended:3});
    phase('file voice · Escape releases third listen');
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>(window as any).audioProof.stops===4);
    await page.waitForTimeout(550);
    assert.deepEqual(await proof(),{starts:4,stops:4,played:3,ended:3});
    phase('file voice · opt-in mid-reply interruption through real audio worklet');
    assert.equal(await page.locator('#interruptions').isChecked(),false);
    await page.locator('#interruptions').check();
    const playback=readFileSync(new URL('../../docs/previews/voice-heart.wav',import.meta.url));
    // Supply a long, deterministic response so the repeating fake mic has time
    // to interrupt it. All STT, routing and chat requests still reach the daemon.
    await page.route('**/api/speak',(route:any)=>route.fulfill({contentType:'audio/wav',body:playback}));
    let recordings=0,questions=0;
    page.on('request',(request:any)=>{
      if(request.url().endsWith('/api/transcribe'))recordings++;
      if(request.url().endsWith('/api/ask'))questions++;
    });
    await button('conversation').click();
    await page.waitForFunction(()=>(window as any).audioProof.played===5,null,{timeout:45000});
    const interrupted=await proof();
    assert.equal(interrupted.ended,3);
    assert.equal(interrupted.starts,7);
    assert.equal(interrupted.stops,6);
    assert.equal(questions,2);
    assert.equal(recordings,2);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1000);
    assert.deepEqual(await proof(),{starts:7,stops:7,played:5,ended:3});
    assert.equal(recordings,2);
    phase('file voice · contextual work questions stay in the workspace');
    const ask=async(text:string)=>{
      await page.locator('#query').fill(text);
      await button('send').click();
      await page.locator('.aRecap section h2').waitFor({timeout:5000});
      return page.locator('.aRecap section h2').innerText();
    };
    assert.match(await ask('What can you do?'),/saved checkpoint/);
    assert.match(await ask('Show my work'),/saved work/);
    const second=await page.locator('.aRecap .aOption').nth(1).innerText();
    const selected=await ask('the second one');
    assert.ok(second.split('\n').some((s:string)=>s.length>5&&selected.includes(s)));
    const status=await ask('What is the next step for DEV-284?');
    assert.match(status,/review the retry budget/i);
    assert.match(await ask('Why did that fail?'),/fixed delay/i);
    assert.equal(questions,2);
    const timing=await page.evaluate(()=>(window as any).rigTiming);
    const afterCaptureMs=[1,2].map(i=>Math.round(timing.playing[i]-timing.stops[i]));
    assert.ok(afterCaptureMs.every(ms=>ms>0));
    assert.equal(dialogs,0);
    assert.equal(blocked,0);
    return {schema:3,synthetic:true,voice,handsFreeReplies:2,afterCaptureMs,scopedCheckpointFollowUp:true,interruptedPlayback:true,interruptedTurnSubmittedOnce:true,
      escapeDuringReply:true,contextualFollowUp:true,interruptionPlayback:'fixed generated voice preview',oneClick:true,escapeStopped:true,observedAt:new Date().toISOString(),browser:browser.version(),input:'Generated WAV via fake capture',
      transcriptMatched:true,reviewBeforeSend:true,answerContainedFive:true,playbackEnded:true,captureReleased:true,
      physicalObservation:false,output:'Muted browser playback'};
  }finally{await browser.close()}
}
