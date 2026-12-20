import {spawn,spawnSync,type ChildProcess} from 'node:child_process';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {teamClient} from '../src/teams/client.ts';
import {centralOrigin,teamProfile} from '../src/teams/endpoint.ts';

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
async function credential(){
  if(interactive)return prompt('Device token (hidden)  ',true);
  let s='';
  for await(const chunk of process.stdin){
    s+=chunk;
    if(s.length>4096)throw Error('Credential exceeds the setup limit.');
  }
  return s.trim();
}
async function main(){
  let manifest:string|undefined;
  let local=false,remote=false,server='',port=0,open=true,check=false,mac=false;
  let voiceMode:'--voice'|'--audio-only'|'--no-voice'|undefined;
  while(flags.length){
    const flag=flags.shift();
    if(flag==='--local')local=true;
    else if(flag==='--central'){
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
  if(manifest&&!local)throw Error('Use --local for metadata-only MCP discovery.');
  if(manifest)(await import('../src/lab/manifest.ts')).manifestStamp(manifest);
  if(mac&&(process.platform!=='darwin'||!open||check))throw Error('Use --mac on macOS without --no-open or --check.');
  if(local&&remote)throw Error('Choose either --local or --central.');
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
        spawnSync('sh',['scripts/voice-models.sh',...(audioOnly?['--audio-only']:[])],{stdio:'inherit'});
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
  const daemon=spawn(process.execPath,['src/daemon.ts',...(voice?[voiceMode!]:[]),...(central?['--central-stdin']:[])],{env,stdio:'pipe'});
  let app:Awaited<ReturnType<typeof import('./web.ts').startWeb>>|undefined,stopped=false;
  const stop=async()=>{
    if(stopped)return;
    stopped=true;
    daemon.kill('SIGTERM');
    await app?.close();
  };
  for(const sig of ['SIGINT','SIGTERM','SIGHUP'] as const)process.once(sig,()=>void stop());
  daemon.stdin.on('error',()=>{});
  try{
    daemon.stdin.end(central?JSON.stringify(central):'');
    try{await ready(daemon)}catch(error){if(stopped)return;throw error}
    if(stopped)return;
    daemon.once('exit',()=>{
      if(!stopped){console.error('The workspace daemon exited.');process.exitCode=1;void stop()}
    });
    const {invoke}=await import('../src/client.ts');
    const {contextId}=await invoke('project.list');
    if(central)await invoke('sync.start',{contextId});
    if(check||stopped){if(!stopped)console.log('Ready. '+(central?'Central':'Local')+' workspace'+(voiceMode==='--audio-only'?' with local speech available':voice?' with local AI available':'')+'.');return}
    const {startWeb}=await import('./web.ts');
    app=await startWeb({central:!!central,voice:!!voice,port,stop,manifest});
    if(stopped){await app.close();return}
    console.log('Rig is running. Keep this terminal open. Press Ctrl+C to stop.\nPrivate workspace link (keep on this device)\n'+app.link+'\n');
    if(mac){
      const desktop=spawn('./run-mac',voice?['--voice']:[],{env,stdio:['ignore','inherit','inherit']});
      desktop.once('error',()=>console.error('The Mac app could not start. The private browser link remains available.'));
      desktop.once('exit',code=>{if(code&&!stopped)console.error('The Mac app exited. The browser is still available.')});
    }else if(open){
      const browser=spawn(process.platform==='darwin'?'open':'xdg-open',[app.link],{stdio:'ignore'});
      browser.on('error',()=>console.log('Open the private link above in your browser.'));
    }
  }finally{if(!app)await stop()}
}
const startupHelp:Record<string,string>={
  SCHEMA:'Rig could not verify the stored schema or migration checksums. Keep the profile and backups offline. Check the matching Rig version before attempting recovery on a copy.',
  BACKUP_EXISTS:'A pre-upgrade backup already exists for this migration. Keep the profile and existing backup. Compare them offline on separate copies before retrying the upgrade.',
  BACKUP_FAILED:'Rig could not verify or publish the pre-upgrade backup. Keep the profile and any partial backup. Check available storage and permissions before retrying.',
  PROFILE_MODE:'The saved profile belongs to another connection mode or sync configuration. Start it with its original settings, or choose another private profile.',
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
