import {Worker} from 'node:worker_threads';
import {digest,type Data} from '../contracts.ts';
import {sensitiveModelInput} from '../source-checks.ts';

export type TypeInput={name:string;before:string;after:string};
export type Finding={name:string;line:number;column:number;code:number;message:string;status:'remaining'|'added'|'resolved'};
type Summary={version:1;compiler:string;status:'clear'|'errors'|'incomplete'|'unavailable';summary:string;
  coverage:'types'|'syntax'|'mixed'|'none';typedFiles:number;syntaxOnlyFiles:number;
  droppedDependencies:number;missingDependencies:number;
  baselineCount:number;candidateCount:number;findings:Finding[];truncated:boolean};
const unavailable=(summary:string):Summary=>({version:1,compiler:'TypeScript',status:'unavailable',
  coverage:'none',typedFiles:0,syntaxOnlyFiles:0,droppedDependencies:0,missingDependencies:0,
  summary,baselineCount:0,candidateCount:0,findings:[],truncated:false});
let active=0;

// Treat the compiler as a bounded static analyzer, never as the project test
// runner. No checkout, host environment, build configuration or plugin input.
export async function typeCheck(opened:Data,preview:Data,signal?:AbortSignal){
  const files:TypeInput[]=opened.files.map((file:Data,i:number)=>({
    name:file.name,before:file.text,after:preview.files[i].text
  }));
  if(!files.some(f=>/\.[cm]?[tj]sx?$/i.test(f.name)))return;
  if(files.some(f=>!/\.(?:[cm]?[tj]s|[tj]sx)$/.test(f.name)||/\.d\.[cm]?tsx?$/.test(f.name)))
    return unavailable('Select JavaScript or TypeScript implementation files, including JSX or TSX, without declaration files.');
  if(new Set(files.map(f=>f.name.toLowerCase())).size!==files.length)
    return unavailable('Choose files with distinct paths.');
  if(files.some(f=>[f.before,f.after].some(t=>/\/\/\/\s*<reference|@ts-(?:ignore|nocheck|expect-error)\b/i.test(t))))
    return unavailable('Compiler overrides or reference directives prevent this check.');
  if(files.reduce((n,f)=>n+Buffer.byteLength(f.before)+Buffer.byteLength(f.after),0)>120_000)
    return unavailable('Choose a smaller selection for static comparison.');
  if(active>=2)return unavailable('Both local compiler slots are busy. Preview again.');
  signal?.throwIfAborted();
  active++;
  let thread:Worker|undefined;
  const stop=AbortSignal.timeout(8500);
  const cancel=signal?AbortSignal.any([signal,stop]):stop;
  try{
    const worker=thread=new Worker(new URL('./typecheck-thread.ts',import.meta.url),{workerData:files,env:{},execArgv:[],
      resourceLimits:{maxOldGenerationSizeMb:192,maxYoungGenerationSizeMb:16,stackSizeMb:3}});
    const result=await new Promise<Summary>((resolve,reject)=>{
      const cancelNow=()=>reject(Error('Interrupted'));
      const cleanup=()=>cancel.removeEventListener('abort',cancelNow);
      worker.once('message',value=>{cleanup();resolve(value)});
      worker.once('error',cancelNow);
      worker.once('messageerror',cancelNow);
      worker.once('exit',()=>{cleanup();cancelNow()});
      cancel.addEventListener('abort',cancelNow,{once:true});
      cancel.throwIfAborted();
    });
    cancel.throwIfAborted();
    return {...result,checkDigest:digest(['private-types.v1',opened.basis,preview.previewDigest,result])};
  }catch{
    signal?.throwIfAborted();
    return unavailable(stop.aborted?'The bounded compiler check timed out.':'The compiler could not check this selection.');
  }finally{
    try{await thread?.terminate()}finally{active--}
  }
}

export function typeRepair(opened:Data,preview:Data,check:Summary){
  if(!opened.modelRequest||check.coverage!=='types'||check.status!=='errors'||check.truncated||
     preview.files.some((f:Data)=>f.kind!=='source'||sensitiveModelInput(f.text)))return;
  const errors=check.findings.filter(f=>f.status==='added');
  if(!errors.length||errors.length>6)return;
  // Avoid including paths printed by the compiler. Describe the location by
  // slot, and keep names, diagnostic text and original file IDs out of prompts.
  const locations=errors.map(f=>'slot '+(preview.files.findIndex((p:Data)=>p.name===f.name)+1)+
    ' line '+f.line+' column '+f.column+' TS'+f.code);
  const context=JSON.stringify({requirement:JSON.parse(opened.modelRequest.context).requirement,
    targets:preview.files.map((f:Data,i:number)=>({slot:i+1,kind:f.kind,text:f.text}))});
  const text='Repair the proposed TypeScript for the original request. Preserve behavior and all checks. '+
    'Use minimal edits. Never add compiler suppressions or weaken types. Errors: '+locations.join(', ')+'. Original request: '+opened.modelRequest.text;
  if(text.length>1000||context.length>6000||sensitiveModelInput(text)||sensitiveModelInput(context))return;
  return {format:'coordinated-v1',text,context};
}
