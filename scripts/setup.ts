import {spawn,spawnSync,type ChildProcess} from 'node:child_process';
import {get} from 'node:http';
import {fstatSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {teamClient} from '../src/teams/client.ts';
import {centralOrigin,teamProfile} from '../src/teams/endpoint.ts';
import {centralSelector} from '../src/central-profile.ts';

process.umask(0o077);
const flags=process.argv.slice(2);
const interactive=!!process.stdin.isTTY;
async function prompt(label:string,secret=false){
  if(!interactive)throw Error('Specify the server address after --central and supply the token on stdin.');
  process.stdout.write(label);
  const output=secret?new Writable({write(_chunk,_enc,done){done()}}):process.stdout;
  const rl=createInterface({input:process.stdin,output,terminal:true,historySize:0});
  rl.on('SIGINT',()=>{rl.close();process.exit(130)});
  try{return (await rl.question('')).trim()}
  finally{rl.close();if(secret)process.stdout.write('\n')}
}
async function credential(limit=4096){
  if(interactive)return prompt('Device token (hidden)  ',true);
  let s='';
  for await(const chunk of process.stdin){
    s+=chunk;
    if(Buffer.byteLength(s)>limit)throw Error('Credential exceeds the setup limit.');
  }
  return s.trim();
}
async function main(){
  let manifest:string|undefined,gateway:string|undefined;
  let local=false,remote=false,server='',port=0,open=true,check=false,mac=false;
  let voiceMode:'--voice'|'--audio-only'|'--no-voice'|undefined;
  while(flags.length){
    const flag=flags.shift();
    if(flag==='--local')local=true;
    else if(flag==='--gateway-stdin'||flag==='--connections-stdin'){
      if(gateway)throw Error('Pass one controlled gateway session.');
      gateway=flag;
    }
    else if(flag==='--central'){
      if(remote)throw Error('Choose one central server address.');
      remote=true;
      if(flags[0]&&!flags[0].startsWith('-'))server=flags.shift()!;
    }else if(flag==='--voice'||flag==='--no-voice'||flag==='--audio-only'){
      if(voiceMode!==undefined)throw Error('Select one voice option.');
      voiceMode=flag;
    }else if(flag==='--no-open')open=false;
    else if(flag==='--check')check=true;
    else if(flag==='--mac')mac=true;
    else if(flag==='--mcp-manifest'){
      if(manifest||!flags[0]?.startsWith('/'))throw Error('Pass one absolute MCP manifest path.');
      manifest=flags.shift();
    }
    else if(flag==='--port'){
      const raw=flags.shift()??'';
      if(!/^[1-9]\d{0,4}$/.test(raw)||Number(raw)>65535)throw Error('Invalid port.');
      port=Number(raw);
    }else throw Error('Unknown option. See ./install --help.');
  }
  if(gateway&&(!local||remote||interactive||!fstatSync(0).isFIFO()&&!fstatSync(0).isSocket()))
    throw Error('Use --local '+gateway+' with one private input pipe.');
  if(manifest&&!local)throw Error('Use --local for metadata-only MCP discovery.');
  if(manifest)(await import('../src/lab/manifest.ts')).manifestStamp(manifest);
  if(mac&&(process.platform!=='darwin'||!open||check))throw Error('Use --mac on macOS without --no-open or --check.');
  if(local&&remote)throw Error('Choose either --local or --central.');
  if(process.env.HARNESS_HOME!==undefined&&!isAbsolute(process.env.HARNESS_HOME))
    throw Error('Set HARNESS_HOME to an absolute path to a private profile, or unset it to use the default.');
  console.log('\nRig   /   Engineering workspace\n');
  if(!local&&!remote&&interactive&&!check){
    const choice=await prompt('1  Run locally on this computer\n2  Connect to an existing Rig server\nChoose [1]  ');
    if(!['','1','2'].includes(choice))throw Error('Select 1 or 2.');
    remote=choice==='2';
  }
  let central:{origin:string;token:string;expectedProfile:string}|undefined;
  if(remote){
    try{
      const origin=centralOrigin(server||await prompt('Central HTTPS address or IP and port  '));
      console.log('Connecting to '+origin);
      const token=await credential();
      if(Buffer.byteLength(JSON.stringify({origin,token}))>4096)throw Error();
      const profile=await teamClient({origin,token,central:true}).open();
      const expectedProfile=teamProfile(origin,profile);
      if(Buffer.byteLength(JSON.stringify({origin,token,expectedProfile}))>4096)throw Error();
      process.env.HARNESS_HOME=join(process.env.HARNESS_HOME??join(homedir(),'.rig'),'team-'+expectedProfile.slice(0,16));
      central={origin,token,expectedProfile};
    }catch{
      const failure='Central connection failed. Check the server address, trusted certificate and device token.';
      if(!interactive||check||!/^y(es)?$/i.test(await prompt(failure+'\nStart a separate local workspace instead? [y/N]  ')))
        throw Error(failure+' Use ./install --local to work independently.');
    }
  }
  const {voiceReady,voiceRuntimeReady,audioReady,audioRuntimeReady}=await import('./voice.ts');
  if(voiceMode===undefined&&interactive&&!check&&process.platform==='darwin'){
    const choice=(await prompt('Enable built-in models? Enter yes for local AI and voice (~787 MB), audio-only for Whisper and macOS speech (~148 MB), or no [N]  ')).toLowerCase();
    voiceMode=choice==='audio-only'?'--audio-only':/^y(es)?$/.test(choice)?'--voice':'--no-voice';
  }
  if(voiceMode==='--voice'||voiceMode==='--audio-only'){
    const audioOnly=voiceMode==='--audio-only';
    const ready=audioOnly?audioReady:voiceReady, runtimeReady=audioOnly?audioRuntimeReady:voiceRuntimeReady;
    if(!ready()){
      if(!check&&runtimeReady()){
        console.log(audioOnly?'Verifying the Whisper model. Missing speech weights download from Hugging Face.':
          'Verifying local AI models. Missing weights download from Hugging Face.');
        spawnSync('sh',['scripts/voice-models.sh',...(audioOnly?['--audio-only']:[])],{stdio:['ignore','inherit','inherit']});
      }
      if(!ready()){
        const reason=audioOnly?'Audio-only mode needs the verified Apple Silicon Whisper runtime, Whisper weights and macOS speech. See README.md.':
          'Local voice needs the verified macOS llama.cpp and whisper.cpp builds and model files. See README.md.';
        if(!interactive||check||!/^y(es)?$/i.test(await prompt(reason+'\nContinue without local AI and voice? [y/N]  ')))
          throw Error(reason+' Use --no-voice for the standard workspace.');
        voiceMode='--no-voice';
      }
    }
  }
  const voice=voiceMode==='--voice'||voiceMode==='--audio-only';
  const env:NodeJS.ProcessEnv={};
  for(const k of ['HOME','PATH','LANG','TMPDIR','HARNESS_HOME','NODE_EXTRA_CA_CERTS'])
    if(process.env[k])env[k]=process.env[k];
  let pairing=gateway?await credential(gateway==='--connections-stdin'?32768:4096):'';
  if(gateway&&!pairing)throw Error('Missing controlled gateway session.');
  const daemon=spawn(process.execPath,['src/daemon.ts',...(voice?[voiceMode!]:[]),...(central?['--central-stdin']:gateway?[gateway]:[])],{env,stdio:'pipe'});
  const daemonClosed=new Promise<void>(resolve=>daemon.once('close',()=>resolve()));
  let app:Awaited<ReturnType<typeof import('./web.ts').startWeb>>|undefined,stopping:Promise<void>|undefined,running=false,checked=false;
  let desktop:ChildProcess|undefined,desktopClosed:Promise<void>|undefined,interrupted=false;
  const stop=()=>stopping??=(async()=>{
    // Only the native app launched by this installer owns this process group.
    // Include an unfinished Swift build so it cannot open a window after Stop.
    if(desktop?.pid&&desktop.exitCode===null&&desktop.signalCode===null){
      try{process.kill(-desktop.pid,'SIGTERM')}catch{desktop.kill('SIGTERM')}
    }
    daemon.kill('SIGTERM');
    await Promise.all([app?.close(),daemonClosed,desktopClosed]);
  })();
  for(const sig of ['SIGINT','SIGTERM','SIGHUP'] as const)process.once(sig,()=>{
    interrupted=true;
    void stop();
  });
  daemon.stdin.on('error',()=>{});
  try{
    daemon.stdin.end(central?JSON.stringify(central):pairing);pairing='';
    try{await ready(daemon)}catch(error){if(stopping)return;throw error}
    if(stopping)return;
    daemon.once('exit',()=>{
      if(!stopping){console.error('The workspace daemon exited.');process.exitCode=1;void stop()}
    });
    const {invoke}=await import('../src/client.ts');
    const {contextId,capabilities}=await invoke('project.list');
    const selector=central?centralSelector(env.HARNESS_HOME!):undefined;
    if(central){
      if(!capabilities?.includes('centralBoard.v1'))throw Error('Central profile unavailable.');
      await invoke('sync.start',{contextId});
    }
    if(stopping)return;
    const {startWeb}=await import('./web.ts');
    if(stopping)return;
    app=await startWeb({central:!!central,voice:!!voice,port,stop,manifest});
    if(stopping){await app.close();return}
    await verifyWeb(app.link);
    if(stopping)return;
    if(check){checked=true;return}
    if(selector&&selector!==centralSelector(env.HARNESS_HOME!))throw Error('Central workspace changed. Restart the launcher.');
    console.log('Rig is running. Keep this terminal open. Press Ctrl+C to stop.\nPrivate workspace link (keep on this device)\n'+app.link+'\n');
    if(selector){
      const command='./rig --central-profile '+selector;
      console.log('In a second terminal with the same HARNESS_HOME parent, use these commands until Rig stops.');
      console.log('  '+command+' studio\n  '+command+' sync-status');
      if(process.platform==='darwin'&&!mac)console.log('  '+command+' mac'+(voice?' --voice':''));
    }
    if(mac){
      desktop=spawn('./run-mac',voice?['--voice']:[],{env,detached:true,stdio:['ignore','inherit','inherit']});
      desktopClosed=new Promise<void>(resolve=>desktop!.once('close',()=>resolve()));
      desktop.once('error',()=>console.error('The Mac app could not start. The private browser link remains available.'));
      desktop.once('exit',(code,signal)=>{if((code||signal)&&!stopping)console.error('The Mac app exited. The browser is still available.')});
    }else if(open){
      const browser=spawn(process.platform==='darwin'?'open':'xdg-open',[app.link],{stdio:'ignore'});
      const suggestBrowser=()=>{if(!stopping)console.log('Open the private link above in your browser.')};
      browser.once('error',suggestBrowser);
      browser.once('exit',(code,signal)=>{if(code||signal)suggestBrowser()});
      browser.unref();
    }
    running=true;
  }catch(error){if(!stopping)throw error}
  finally{
    if(!running)await stop();
    if(check&&interrupted)throw Error('Startup check interrupted before verification completed.');
    if(checked){
      if(daemon.exitCode!==0)throw Error('The workspace started, but the daemon did not shut down cleanly.');
      console.log('Ready. '+(central?'Central':'Local')+' workspace'+(voiceMode==='--audio-only'?' with local speech available':voice?' with local AI available':'')+'.');
    }
  }
}
async function verifyWeb(link:string){
  // Read representative startup resources through the actual loopback server.
  // Resolving these routes discards the fragment containing the session key.
  for(const route of ['/','/app.js','/style.css']){
    try{
      await new Promise<void>((resolve,reject)=>{
        get(new URL(route,link),{agent:false,signal:AbortSignal.timeout(5000)},response=>{
          response.once('error',reject);
          response.once('end',()=>response.statusCode===200?resolve():reject(Error('Workspace asset unavailable.')));
          response.resume();
        }).once('error',reject);
      });
    }catch{
      throw Error('Could not load the local browser workspace. Check that you extracted the complete Rig archive, then retry.');
    }
  }
}
const startupHelp:Record<string,string>={
  SCHEMA:'Rig could not verify the stored schema or migration checksums. Keep the profile and backups offline. Check the matching Rig version before attempting recovery on a copy.',
  BACKUP_EXISTS:'A pre-upgrade backup already exists for this migration. Keep the profile and existing backup. Compare them offline on separate copies before retrying the upgrade.',
  BACKUP_FAILED:'Rig could not verify or publish the pre-upgrade backup. Keep the profile and any partial backup. Check available storage and permissions before retrying.',
  PROFILE_MODE:'The saved profile belongs to another connection mode or sync configuration. Start it with its original settings, or choose another private profile.',
  PROFILE_SETTINGS:'Rig could not read the saved model or connector settings. The upgrade has not started. Keep an offline copy of the profile and check the settings version and file permissions before retrying.',
  CONTINUITY:'The registry and its independent history could not be reconciled. Keep the profile, receipt journal, pending requests and backups offline. Verify a separate recovery copy against the latest surviving journal.',
  STORE_INVALID:'Rig could not validate the private store. Check its integrity, owner and permissions on a separate recovery copy.',
  STORE_BUSY:'Another process owns this profile. Stop its daemon before starting the installer again.'
};
function ready(child:ChildProcess){
  return new Promise<void>((resolve,reject)=>{
    const hints=createInterface({input:child.stderr!,terminal:false});
    let guidance:string|undefined;
    hints.on('line',line=>{
      const code=/^RIG_STARTUP ([A-Z_]+)$/.exec(line)?.[1];
      if(code&&Object.hasOwn(startupHelp,code))guidance=startupHelp[code];
    });
    const output=createInterface({input:child.stdout!,terminal:false});
    const cleanup=()=>{
      clearTimeout(timer);
      child.off('error',fail);child.off('close',fail);
      hints.close();output.close();
      child.stderr!.resume();child.stdout!.resume();
    };
    const fail=()=>{
      cleanup();
      reject(Error(guidance??'Cannot start the private daemon. Check profile permissions and stop any other Rig process using this profile.'));
    };
    const timer=setTimeout(()=>{
      console.log('Rig is still preparing the private workspace. Verifying a store or migration backup can take time. Press Ctrl+C to stop.');
    },20000).unref();
    child.once('error',fail);
    // Close follows pipe drainage, so a final classified error arrives before failure is reported.
    child.once('close',fail);
    output.on('line',line=>{if(line==='Harness registry ready.'){cleanup();resolve()}});
  });
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
