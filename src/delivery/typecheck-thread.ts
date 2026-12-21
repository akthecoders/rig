// Only the pinned TypeScript compiler runs here. CompilerHost has no host
// filesystem fallback, module loaders, plugin discovery, transformers or emit.
import {parentPort,workerData} from 'node:worker_threads';
import {readFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import ts from 'typescript';
import {sensitiveModelInput} from '../source-checks.ts';
import type {TypeInput,Finding} from './typecheck.ts';

const options:ts.CompilerOptions={
  module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,moduleResolution:ts.ModuleResolutionKind.Bundler,
  moduleDetection:ts.ModuleDetectionKind.Force,strict:true,noEmit:true,allowImportingTsExtensions:true,
  skipLibCheck:true,types:[],typeRoots:[],lib:['lib.es2022.d.ts'],resolvePackageJsonImports:false,resolvePackageJsonExports:false
};
const root='/selected/';
const standard='/standard/';
// Build a closed set from the compiler's own ES2022 declarations before
// handling any input. A project reference can never choose a host pathname.
function standardLibrary(){
  const folder=dirname(ts.getDefaultLibFilePath(options));
  const index=new Map<string,string>();
  const queue=new Set(['es2022']);
  for(const name of queue){
    const file='lib.'+name+'.d.ts';
    const text=readFileSync(join(folder,file),'utf8');
    index.set(standard+file,text);
    for(const m of text.matchAll(/^\/\/\/ <reference lib="([a-z0-9.]+)"\s*\/>/gmi))queue.add(m[1].toLowerCase());
    if(queue.size>100)throw Error('Unexpected standard library');
  }
  return index;
}

function compile(files:TypeInput[],lib:Map<string,string>,version:'before'|'after'){
  const sources=new Map(files.map(f=>[root+f.name,f[version]]));
  const readFile=(name:string)=>sources.get(name)??lib.get(name);
  const host:ts.CompilerHost={
    getCurrentDirectory:()=>root,getCanonicalFileName:n=>n,useCaseSensitiveFileNames:()=>true,
    getNewLine:()=>'\n',getDefaultLibFileName:()=>standard+'lib.es2022.d.ts',
    fileExists:n=>readFile(n)!==undefined,readFile,
    getSourceFile(name,language){
      const body=readFile(name);
      return body===undefined?undefined:ts.createSourceFile(name,body,language);
    },
    writeFile:()=>{throw Error('Unexpected compiler output')}
  };
  const program=ts.createProgram([...sources.keys()],options,host);
  const issues=ts.getPreEmitDiagnostics(program).filter(d=>d.category===ts.DiagnosticCategory.Error);
  const rows:Omit<Finding,'status'>[]=[];
  for(const d of issues){
    if(!d.file||d.start===undefined||!sources.has(d.file.fileName))throw Error('Unexpected diagnostic location');
    const point=d.file.getLineAndCharacterOfPosition(d.start);
    const msg=ts.flattenDiagnosticMessageText(d.messageText,' ').replaceAll(root,'')
      .replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/g,' ').trim();
    const message=sensitiveModelInput(msg)?'Check this location privately. Diagnostic withheld.':
      (msg.length>300?msg.slice(0,299).toWellFormed()+'…':msg);
    rows.push({name:d.file.fileName.slice(root.length),line:point.line+1,column:point.character+1,code:d.code,message});
  }
  return rows;
}

function compare(files:TypeInput[]){
  const lib=standardLibrary();
  const original=compile(files,lib,'before'),proposed=compile(files,lib,'after');
  // Pair identical error locations and messages by occurrence. A moved or
  // altered diagnostic remains visible even if the error count did not change.
  const key=(row:Omit<Finding,'status'>)=>JSON.stringify(row);
  const old=new Map<string,number>();
  for(const row of original)old.set(key(row),(old.get(key(row))??0)+1);
  const findings:Finding[]=proposed.map(row=>{
    const count=old.get(key(row))??0;
    if(count)old.set(key(row),count-1);
    return {...row,status:count?'remaining':'added'};
  });
  for(const row of original){
    const count=old.get(key(row))??0;
    if(count){
      findings.push({...row,status:'resolved'});
      old.set(key(row),count-1);
    }
  }
  const incomplete=proposed.some(d=>[2307,2580,2582,2583,2584,2591,2593,2688,2792,2882,6053,7016,6307].includes(d.code));
  return {compiler:'TypeScript '+ts.version,version:1,baselineCount:original.length,candidateCount:proposed.length,
    status:incomplete?'incomplete':proposed.length?'errors':'clear',
    summary:incomplete?'A dependency or environment declaration is missing. Check the selection and project dependencies.':
      proposed.length?'TypeScript found errors in the proposed files.':'No TypeScript errors in the proposed selection.',
    findings:findings.slice(0,24),truncated:findings.length>24};
}
if(parentPort)parentPort.postMessage(compare(workerData as TypeInput[]));
