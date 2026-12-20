// Optional local output. No daemon port, remote inference or model downloads on a speech request.
import {execFile,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants,createReadStream,lstatSync,mkdirSync,mkdtempSync,readFileSync,rmSync,linkSync} from 'node:fs';
import {copyFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {env,policy,tempDir,verifyFile} from './voice.ts';

const pythonRoot='/Library/Frameworks/Python.framework/Versions/3.13';
const site=pythonRoot+'/lib/python3.13/site-packages';
const python=pythonRoot+'/bin/python3.13',espeak='/opt/homebrew/Cellar/espeak-ng/1.52.0';
const runtime={
  [python]:'f5d584368bd127649722baa482517054d3c941ea5fbd29a669a8c5323dd21be5',
  [site+'/onnxruntime/capi/libonnxruntime.1.32.0.dylib']:'fa585fabbea65b823b9a8f7e27d46aee3989d1be7e36b528203d3a1fd613aae7',
  [site+'/onnxruntime/capi/onnxruntime_pybind11_state.so']:'418aa2c559cbeebdaa5d4b52a1670625d115a15e959479e5dc204434fe5a7cf7',
  [site+'/numpy/_core/_multiarray_umath.cpython-313-darwin.so']:'2d12c73b5158422bad07479bdfaf990047d8ed2b3cea82ce5de6fe95660e62e7',
  [espeak+'/bin/espeak-ng']:'f14f3a14801ad4f62f91787dd69fe9d13362827e445126b9d7a3b9c1a4c385de',
  [espeak+'/lib/libespeak-ng.1.dylib']:'75598426e08f7702cfc683e236851af0aa03b66116a861431e2662c2a3f82dbe'
};
const root=join(homedir(),'.cache/rig/kokoro-v1');
const source='https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/';
const assets={
  model:{name:'model_quantized.onnx',path:'onnx/',size:92361116,sha:'fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478'},
  tokenizer:{name:'tokenizer.json',path:'',size:3497,sha:'77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34'},
  af_heart:{name:'af_heart.bin',path:'voices/',size:522240,sha:'d583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b'},
  am_michael:{name:'am_michael.bin',path:'voices/',size:522240,sha:'1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1'}
};
type Asset=typeof assets.model;
function valid(file:string,info:Asset){
  const stat=lstatSync(file);
  return stat.isFile()&&stat.size===info.size&&verifyFile(file,info.sha);
}
function runtimeReady(){
  try{return process.platform==='darwin'&&process.arch==='arm64'&&
    Object.entries(runtime).every(([file,sha])=>verifyFile(file,sha))}
  catch{return false}
}
export function naturalReady(){
  try{return lstatSync(root).isDirectory()&&runtimeReady()&&Object.values(assets).every(a=>valid(join(root,a.name),a))}
  catch{return false}
}
async function install(){
  if(!runtimeReady())throw Error('This Mac lacks the verified Kokoro runtime. Use the system voice or a configured speech provider.');
  process.umask(0o077);
  mkdirSync(root,{recursive:true,mode:0o700});
  const dir=lstatSync(root);
  if(!dir.isDirectory()||dir.uid!==process.getuid?.()||(dir.mode&0o077))throw Error('Expected a private model directory.');
  const tmp=mkdtempSync(join(root,'.fetch-'));
  try{
    for(const item of Object.values(assets)){
      const target=join(root,item.name),file=join(tmp,item.name);
      try{
        if(!valid(target,item))throw Error('Existing voice data did not match. Nothing replaced.');
        continue;
      }catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
      console.log('Fetching '+item.name);
      await new Promise<void>((resolve,reject)=>execFile('/usr/bin/curl',['-q','--proto','=https','--proto-redir','=https',
        '-fsSL','--retry','2','--max-filesize',String(item.size),'--max-time','360','-o',file,source+item.path+item.name],
        {cwd:tmp,env:env(tmp)},err=>err?reject(Error('Voice download failed. Retry when online.')):resolve()));
      if(!valid(file,item))throw Error('Unexpected voice data.');
      linkSync(file,target);
    }
  }finally{rmSync(tmp,{recursive:true,force:true})}
  if(!naturalReady())throw Error('Local voice verification failed.');
  console.log('Kokoro is ready. Restart your voice session to use it.');
}
function phonemes(dir:string,input:string,signal:AbortSignal){
  return new Promise<Buffer>((resolve,reject)=>{
    signal.throwIfAborted();
    const command=[espeak+'/bin/espeak-ng','-q','--ipa=3','-v','en-us','--stdin'];
    const child=execFile('/usr/bin/sandbox-exec',['-p',policy,...command],{cwd:dir,env:env(dir),encoding:'buffer',
      timeout:2500,maxBuffer:65536,killSignal:'SIGKILL'},(error,out)=>error?reject(Error('Local narration failed.')):resolve(out));
    const kill=()=>child.kill('SIGKILL');
    signal.addEventListener('abort',kill,{once:true});
    process.once('exit',kill);
    child.once('close',()=>{signal.removeEventListener('abort',kill);process.off('exit',kill)});
    child.stdin!.on('error',kill);
    child.stdin!.end(input);
  });
}

// Render ordinary text, never a command or speech directive. Preserve sentence
// pauses in the model input while eSpeak handles numbers and pronunciations.
export function phrases(text:string){
  if(typeof text!=='string'||text.length>1600)throw Error('Speech unavailable.');
  const clean=text.normalize('NFKC').replace(/\[\[[\s\S]*?\]\]/g,' ').replace(/https?:\/\/\S+/gi,' link ')
    .replace(/\b(CI|API|PR|SQL|SLO|HTTP|MCP|URL|SDK|RFC)\b/g,id=>id.split('').join(' '))
    .replace(/(\d)\s*ms\b/gi,'$1 milliseconds').replace(/(\d)\s*s\b/g,'$1 seconds')
    .replace(/(\d)\s*%/g,'$1 percent').replace(/([a-z\d])\n/gi,'$1. ')
    .replace(/[^\p{L}\p{N}.,!?…'’ -]/gu,' ').replace(/\s+/g,' ').trim();
  if(!/[\p{L}\p{N}]/u.test(clean))throw Error('Nothing to speak.');
  return clean;
}
async function tokens(dir:string,text:string,vocab:Record<string,number>,signal:AbortSignal){
  const parts=text.split(/(?<=[.?!…,:])\s+/);
  const groups:number[][]=[];
  // Keep process counts bounded even for punctuation-heavy material.
  for(let i=0;i<parts.length;i++){
    const part=i===23?parts.slice(i).join(' '):parts[i];
    if(!/[\p{L}\p{N}]/u.test(part))continue;
    const ipa=await phonemes(dir,part,signal);
    const speech=ipa.toString('utf8').replace(/\u200d/g,'').replace(/\s+/g,' ').trim()
      .replace(/aɪ/g,'I').replace(/aʊ/g,'W').replace(/eɪ/g,'A').replace(/oʊ/g,'O').replace(/ɔɪ/g,'Y')
      .replace(/tʃ/g,'ʧ').replace(/dʒ/g,'ʤ').replace(/ɹ̩/g,'ɚ').replace(/ɫ/g,'l');
    if(!speech)throw Error('No phonemes.');
    const stop=part.match(/[.?!…,]$/)?.[0]??'.';
    for(const word of (speech+stop).split(' ')){
      const ids=[...word].map(c=>vocab[c]).filter(n=>n>0);
      if(!ids.length)continue;
      let group=groups.at(-1);
      if(!group||group.length+1+ids.length>340){
        group=[];groups.push(group);
      }
      if(group.length)group.push(vocab[' ']);
      group.push(...ids);
    }
    if(i===23)break;
  }
  if(!groups.length||groups.length>24||groups.some(g=>g.length>360))throw Error('Speech is too long.');
  return groups;
}
const idleMs=55_000,maxWav=8_388_608;
const unavailable=()=>Error('Local narration unavailable.');
type WorkerProcess=ReturnType<typeof spawn>;

class Narrator {
  readonly life=new AbortController();
  readonly ready=Promise.withResolvers<void>();
  readonly done:Promise<void>;
  readonly dir=tempDir();
  private child?:WorkerProcess;
  private timer?:NodeJS.Timeout;
  private monitor?:NodeJS.Timeout;
  private booting=true;
  private busy=false;
  private remaining?:number;
  private reply?:PromiseWithResolvers<Buffer>;
  private vocab:Record<string,number>={};
  private phonemizing?:Promise<number[][]>;

  constructor(){
    const cleanup=()=>rmSync(this.dir,{recursive:true,force:true});
    const exit=()=>{this.child?.kill('SIGKILL');cleanup()};
    process.once('exit',exit);
    this.arm(30_000);
    this.done=this.launch().catch(()=>{}).finally(async()=>{
      this.stop();
      this.ready.reject(unavailable());
      this.reply?.reject(unavailable());
      this.reply=undefined;
      clearTimeout(this.timer);clearInterval(this.monitor);
      await this.phonemizing?.catch(()=>{});
      process.off('exit',exit);
      cleanup();
    });
  }

  stop(){
    if(this.life.signal.aborted)return;
    this.life.abort();
    this.child?.stdout?.destroy();
    this.child?.stdin?.destroy();
  }

  private arm(ms:number){
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>this.stop(),ms);
  }

  private async launch(){
    const {signal}=this.life;
    // Verify our immutable snapshots, including replacements during copy.
    for(const asset of Object.values(assets)){
      signal.throwIfAborted();
      const file=join(this.dir,asset.name);
      await copyFile(join(root,asset.name),file,constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE);
      if(lstatSync(file).size!==asset.size)throw unavailable();
      const hash=createHash('sha256');
      for await(const bytes of createReadStream(file,{signal}))hash.update(bytes);
      if(hash.digest('hex')!==asset.sha)throw unavailable();
    }
    this.vocab=JSON.parse(readFileSync(join(this.dir,assets.tokenizer.name),'utf8')).model.vocab;
    const helper=readFileSync(new URL('./kokoro.py',import.meta.url),'utf8');
    signal.throwIfAborted();
    const child=spawn('/usr/bin/sandbox-exec',['-p',policy,python,'-I','-B','-S','-c',helper],
      {cwd:this.dir,env:env(this.dir),stdio:['pipe','pipe','ignore'],signal,killSignal:'SIGKILL'});
    this.child=child;
    child.on('error',()=>this.stop());
    child.stdin.on('error',()=>this.stop());
    child.stdout.on('error',()=>this.stop());
    child.stdout.on('readable',()=>this.readFrame());
    let checking=false;
    this.monitor=setInterval(()=>{
      if(checking||signal.aborted||!child.pid)return;
      checking=true;
      execFile('/bin/ps',['-o','rss=','-p',String(child.pid)],{timeout:900,env:{}},(err,out)=>{
        checking=false;
        const kib=Number(out);
        if(err||!Number.isFinite(kib)||kib>2*1024*1024)this.stop();
      });
    },1500);
    await new Promise<void>(resolve=>child.once('close',()=>resolve()));
  }

  private readFrame(){
    const stream=this.child!.stdout!;
    if(this.life.signal.aborted)return;
    if(this.remaining===undefined){
      const header=stream.read(4) as Buffer|null;
      if(!header)return;
      if(header.length!==4){this.stop();return}
      const size=header.readUInt32BE();
      if(this.booting&&size===0){
        if(stream.readableLength){this.stop();return}
        this.booting=false;
        this.arm(idleMs);
        this.ready.resolve();
        return;
      }
      if(!this.reply||size<=44||size>maxWav){this.stop();return}
      this.remaining=size;
    }
    const wav=stream.read(this.remaining) as Buffer|null;
    if(!wav)return;
    if(wav.length!==this.remaining||stream.readableLength||wav.toString('ascii',0,4)!=='RIFF'||
      wav.readUInt32LE(4)!==wav.length-8||wav.toString('ascii',8,16)!=='WAVEfmt '||
      wav.readUInt32LE(16)!==16||wav.readUInt16LE(20)!==1||wav.readUInt16LE(22)!==1||
      wav.readUInt32LE(24)!==24000||wav.readUInt32LE(28)!==48000||wav.readUInt16LE(32)!==2||
      wav.readUInt16LE(34)!==16||wav.toString('ascii',36,40)!=='data'||wav.length%2||
      wav.readUInt32LE(40)!==wav.length-44){this.stop();return}
    this.remaining=undefined;
    this.reply!.resolve(wav);
    this.reply=undefined;
  }

  async speak(message:string,voice:string){
    const {signal}=this.life;
    if(signal.aborted||this.busy)throw unavailable();
    this.busy=true;
    this.arm(35_000);
    try{
      this.phonemizing=tokens(this.dir,message,this.vocab,signal);
      const chunks=await this.phonemizing;
      this.phonemizing=undefined;
      signal.throwIfAborted();
      const reply=this.reply=Promise.withResolvers<Buffer>();
      this.child!.stdin!.write(JSON.stringify({voice,chunks})+'\n');
      return await reply.promise;
    }finally{
      this.phonemizing=undefined;
      this.busy=false;
      if(!signal.aborted)this.arm(idleMs);
    }
  }
}

let worker:Narrator|undefined,epoch=0;
async function narrator(){
  const turn=epoch;
  if(worker?.life.signal.aborted)await worker.done;
  if(turn!==epoch)throw unavailable();
  if(!naturalReady()){
    worker?.stop();
    throw unavailable();
  }
  if(!worker){
    const created=worker=new Narrator();
    void created.done.then(()=>{if(worker===created)worker=undefined});
  }
  const active=worker;
  await active.ready.promise;
  if(active.life.signal.aborted||turn!==epoch)throw unavailable();
  return active;
}

export async function warmNaturalVoice(){await narrator()}

export async function closeNaturalVoice(){
  epoch++;
  const active=worker;
  active?.stop();
  await active?.done;
}

export async function naturalSpeech(text:string,voice='af_heart'){
  if(!['af_heart','am_michael'].includes(voice))throw Error('Choose an available local voice.');
  const message=phrases(text);
  return (await narrator()).speak(message,voice);
}
if(import.meta.main){
  if(process.argv.length!==3||process.argv[2]!=='--install')throw Error('Use --install to fetch local voice data.');
  await install();
}
