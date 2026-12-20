// Private, opt-in evaluation on the reviewed Mac. No provider, download,
// network listener or persisted prompt cache. Fresh process for each team.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {lstatSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {request} from 'node:http';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

export const digest=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
export const weights={
  mini:{file:'MINI.gguf',size:45949216,sha:'797b70c4edf85907fe0a49eb85811256f65fa0f7bf52166b147fd16be2be4662',pool:'mean'},
  bge:{file:'bge.gguf',size:67308128,sha:'f0b2fef971e8366438bfd2d9aefea1b0115919389448806d290237f638bae999',pool:'cls'},
  reranker:{file:'reranker.gguf',size:46222400,sha:'992a89d4832f557e80e32fdd97e8422f39386806df10b62c10d8ab3760c76461',pool:'rank'}
} as const;
type Mode=keyof typeof weights;
const executable='/opt/homebrew/Cellar/llama.cpp/1.0.0/bin/llama-server';
export const runtime={
  "/opt/homebrew/Cellar/llama.cpp/1.0.0/bin/llama-server": "d033a0ed82552d938052c9ac796a0278a11425e5209728a1adca966a2517d82e",
  "/opt/homebrew/opt/llama.cpp/lib/libllama.1.dylib": "aef3e6fe2a806c121470e0dfcf98107e8c8f17dea601008bb204619dc7a4e8a1",
  "/opt/homebrew/opt/llama.cpp/lib/libllama-common.1.dylib": "f348cce3cf0b28daa88d11a55ac9d939bc98fc6ec4b847686c3f7ab84612c130",
  "/opt/homebrew/opt/llama.cpp/lib/libllama-server-impl.dylib": "c312e849fb9906caf58cc7d5eb69a532f529cfef8d6d5a2e49b3d2a7e5ebabba",
  "/opt/homebrew/opt/ggml/lib/libggml.1.dylib": "12f65e9a363c9ec1a781aa749c5da7e8f136a7e0dd866ba97aaa11236cdd8bca",
  "/opt/homebrew/opt/ggml/lib/libggml-base.1.dylib": "9913be53f9b095d46da3d4a528ecabe5154cb02ae6678adfe9465545d6492594",
  "/opt/homebrew/opt/openssl@4/lib/libssl.4.dylib": "79e9d2bd1c442951180071a326061a4efd8db8cd11ed90cfc25886a5a492a10b",
  "/opt/homebrew/opt/openssl@4/lib/libcrypto.4.dylib": "efb00fbd817f6f81d59427129d191cc5cfd408671b59c715569e5ebafc81454e"
};
function checkedWeights(folder:string,mode:Mode){
  const m=weights[mode],file=join(folder,m.file),info=lstatSync(file);
  assert.ok(info.isFile()&&info.size===m.size,'Unexpected weight file');
  const data=readFileSync(file);
  assert.ok(digest(data)===m.sha,'Weights differ from the reviewed release');
  return data;
}
export function preflight(folder:string){
  assert.equal(process.platform,'darwin');
  assert.equal(process.arch,'arm64');
  for(const [path,hash] of Object.entries(runtime))
    assert.ok(digest(readFileSync(path))===hash,'Review changed model runtime before running');
  for(const name of Object.keys(weights) as Mode[])checkedWeights(folder,name);
}

type Reply={status?:string;data?:{index:number;embedding:number[]}[];results?:{index:number;relevance_score:number}[]};
function rpc(socketPath:string,path:string,payload?:object){
  const body=payload?JSON.stringify(payload):'';
  assert.ok(Buffer.byteLength(body)<8192);
  return new Promise<Reply>((resolve,reject)=>{
    const req=request({socketPath,agent:false,method:payload?'POST':'GET',path,signal:AbortSignal.timeout(3000),
      headers:{'content-type':'application/json','content-length':Buffer.byteLength(body)}},response=>{
      const chunks:Buffer[]=[];
      let size=0;
      response.on('error',reject);
      response.on('data',(buf:Buffer)=>{
        if((size+=buf.length)>65536)response.destroy(Error('Reply too large'));
        else chunks.push(buf);
      });
      response.on('end',()=>{
        try{
          if(response.statusCode!==200)throw Error('Local inference refused the request');
          resolve(JSON.parse(Buffer.concat(chunks).toString()));
        }catch{reject(Error('No valid model response'))}
      });
    });
    req.on('error',reject);req.end(body);
  });
}
export function validateVector(r:Reply){
  const v=r.data?.[0]?.embedding;
  assert.ok(r.data?.length===1&&r.data[0].index===0&&Array.isArray(v)&&v.length===384&&v.every(Number.isFinite));
  const length=Math.hypot(...v);
  assert.ok(length>1e-7&&Number.isFinite(length));
  return v.map(x=>x/length);
}
export function validateOrder(r:Reply,count:number){
  const list=r.results;
  assert.ok(Array.isArray(list)&&list.length===count&&count>0&&count<=10&&list.every(x=>Number.isInteger(x.index)&&
    x.index>=0&&x.index<count&&Number.isFinite(x.relevance_score))&&new Set(list.map(x=>x.index)).size===count);
  return list.toSorted((l,r)=>r.relevance_score-l.relevance_score||l.index-r.index).map(r=>r.index);
}
type Inference={embed:(text:string)=>Promise<number[]>;order:(query:string,docs:string[])=>Promise<number[]>};
export async function isolated(folder:string,mode:Mode,run:(client:Inference)=>Promise<void>){
  const dir=mkdtempSync('/private/tmp/rig-eval-'),socket=join(dir,'model.sock');
  assert.ok(realpathSync(dir)===dir&&/^\/private\/tmp\/rig-eval-[a-zA-Z0-9]+$/.test(dir));
  const profile=`(version 1)
    (allow default)
    (deny process-fork)
    (deny network*)
    (allow network* (local unix-socket (path "SOCKET")))
    (deny file-write*)
    (allow file-write* (literal "SOCKET"))
    (deny file-read* (subpath "/Users") (subpath "/Volumes") (subpath "/private/var/root"))`.replaceAll('SOCKET',socket);
  try{
    writeFileSync(join(dir,'model.gguf'),checkedWeights(folder,mode),{flag:'wx',mode:0o400});
    const start=performance.now();
    const child=spawn('/usr/bin/sandbox-exec',['-p',profile,executable,'--host',socket,'--offline','-m','model.gguf',
      '--no-agent','--no-webui','--no-slots','--no-cache-prompt','--no-cache-idle-slots','-cram','0','-ngl','0','-dev','none',
      '-t','4','-tb','4','-c','512','-b','512','-ub','512','-np','1',mode==='reranker'?'--rerank':'--embedding',
      '--pooling',weights[mode].pool],{env:{PATH:'/usr/bin:/bin',HOME:'/var/empty',TMPDIR:dir},cwd:dir,stdio:'ignore'});
    const exited=once(child,'close');
    let stopped=false,peakKiB=0,expired=false,calls=0;
    child.on('close',()=>{stopped=true});
    const terminate=()=>{expired=true;if(!stopped)child.kill('SIGKILL')};
    const timer=setTimeout(terminate,60_000);
    const sample=()=>{
      if(!child.pid||stopped)return;
      try{
        const value=Number(execFileSync('/bin/ps',['-o','rss=','-p',String(child.pid)],{encoding:'utf8',timeout:1000,stdio:'pipe'}));
        if(Number.isFinite(value))peakKiB=Math.max(peakKiB,value);
        if(peakKiB>768*1024)terminate();
      }catch{terminate()}
    };
    process.once('SIGINT',terminate);process.once('SIGTERM',terminate);
    try{
      for(;;){
        if(stopped||expired||performance.now()-start>20000)throw Error('Private runtime unavailable');
        try{
          const stat=lstatSync(socket);
          if(stat.isSocket()&&stat.uid===process.getuid?.()&&(await rpc(socket,'/health')).status==='ok')break;
        }catch{ /* readiness only, never retry inference */ }
        await sleep(100);
      }
      const startupMs=Math.round(performance.now()-start);
      sample();
      const poll=setInterval(sample,1000);
      try{
        await run({
          async embed(text){
            assert.ok(mode!=='reranker'&&text.length<=512&&++calls<=256);
            return validateVector(await rpc(socket,'/v1/embeddings',{input:text,encoding_format:'float'}));
          },
          async order(query,docs){
            assert.ok(mode==='reranker'&&docs.length>=1&&docs.length<=10&&++calls<=128);
            return validateOrder(await rpc(socket,'/v1/rerank',{query,documents:docs,top_n:docs.length}),docs.length);
          }
        });
      }finally{clearInterval(poll)}
      sample();
      assert.ok(!expired&&peakKiB>0);
      return {mode,startupMs,peakKiB,calls};
    }finally{
      clearTimeout(timer);
      process.off('SIGINT',terminate);process.off('SIGTERM',terminate);
      if(!stopped)child.kill('SIGTERM');
      const kill=setTimeout(terminate,2000);
      try{await exited}finally{clearTimeout(kill)}
    }
  }finally{rmSync(dir,{recursive:true,force:true})}
}
