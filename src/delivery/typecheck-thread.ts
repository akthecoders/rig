// Only the pinned TypeScript compiler runs here. CompilerHost has no host
// filesystem fallback, module loaders, plugin discovery, transformers or emit.
import {parentPort,workerData} from 'node:worker_threads';
import {readFileSync} from 'node:fs';
import {dirname,join,posix} from 'node:path';
import ts from 'typescript';
import {sensitiveModelInput} from '../source-checks.ts';
import type {TypeInput,Finding} from './typecheck.ts';

const options:ts.CompilerOptions={
  module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,moduleResolution:ts.ModuleResolutionKind.Bundler,
  moduleDetection:ts.ModuleDetectionKind.Force,strict:true,noEmit:true,allowImportingTsExtensions:true,
  skipLibCheck:true,types:[],typeRoots:[],lib:['lib.es2022.d.ts'],resolvePackageJsonImports:false,resolvePackageJsonExports:false,
  noUncheckedSideEffectImports:true,jsx:ts.JsxEmit.Preserve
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

const javascript=(name:string)=>/\.(?:[cm]?js|jsx)$/.test(name);

// JavaScript is parsed without type inference diagnostics. Walk actual AST
// references (not comments or quoted examples) to flag missing selections
// and proposals that simply removed the dependency under review.
function dependencies(files:ts.SourceFile[],sources:Map<string,string>,settings:ts.CompilerOptions,host:ts.CompilerHost){
  const edges=new Set<string>();
  let missing=0,unsupported=false;
  for(const file of files){
    const cjs=file.fileName.endsWith('.cjs');
    const js=javascript(file.fileName);
    const add=(ref:ts.Expression|undefined,kind:string)=>{
      // An unresolved expression is still a dependency. Removing it must
      // not turn an incomplete comparison into an apparently clean one.
      const specifier=ref&&ts.isStringLiteralLike(ref)?ref.text:null;
      const key=JSON.stringify([file.fileName,kind,specifier]);
      if(edges.has(key))return;
      if(edges.size>=256)throw Error('Too many module references');
      edges.add(key);
      if(!specifier||!/^\.{1,2}\//.test(specifier)||specifier.length>512||specifier.includes('\\')){missing++;return}
      const exact=posix.resolve(posix.dirname(file.fileName),specifier);
      const resolved=ts.resolveModuleName(specifier,file.fileName,settings,host).resolvedModule?.resolvedFileName;
      // Do not silently substitute an adjacent .ts file for an explicitly
      // selected .js target with the same stem.
      if(!resolved||!sources.has(resolved)||sources.has(exact)&&resolved!==exact)missing++;
    };
    function visit(node:ts.Node,nested:boolean){
      if(ts.isImportDeclaration(node))add(node.moduleSpecifier,node.importClause?.isTypeOnly?'type':'import');
      else if(ts.isExportDeclaration(node)&&node.moduleSpecifier)add(node.moduleSpecifier,node.isTypeOnly?'type':'export');
      else if(ts.isImportTypeNode(node)&&ts.isLiteralTypeNode(node.argument))add(node.argument.literal,'type');
      else if(ts.isImportEqualsDeclaration(node)&&ts.isExternalModuleReference(node.moduleReference))
        add(node.moduleReference.expression,node.isTypeOnly?'type':'require');
      else if(ts.isCallExpression(node)){
        if(node.expression.kind===ts.SyntaxKind.ImportKeyword)add(node.arguments[0],'dynamic');
        else if(ts.isIdentifier(node.expression)&&node.expression.text==='require')add(node.arguments[0],'require');
      }
      // The TS parser accepts some forms independently of extension.
      // Avoid claiming clear coverage for an ambiguous runtime grammar.
      if(js&&(
        cjs&&(ts.isImportDeclaration(node)||ts.isExportDeclaration(node)||node.kind===ts.SyntaxKind.ExportKeyword||
          ts.isMetaProperty(node)&&node.keywordToken===ts.SyntaxKind.ImportKeyword||
          !nested&&(ts.isAwaitExpression(node)||ts.isForOfStatement(node)&&!!node.awaitModifier))||
        !nested&&ts.isReturnStatement(node)&&!cjs||
        !file.fileName.endsWith('.jsx')&&(ts.isJsxElement(node)||ts.isJsxSelfClosingElement(node)||ts.isJsxFragment(node))
      ))unsupported=true;
      const inside=nested||ts.isFunctionLike(node);
      ts.forEachChild(node,child=>visit(child,inside));
    }
    visit(file,false);
  }
  return {edges,missing,unsupported};
}

function compile(files:TypeInput[],lib:Map<string,string>,version:'before'|'after',settings:ts.CompilerOptions){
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
  const program=ts.createProgram([...sources.keys()],settings,host);
  const selected=[...sources.keys()].map(name=>{
    const file=program.getSourceFile(name);
    if(!file||file.fileName!==name)throw Error('Missing source');
    return file;
  });
  const graph=dependencies(selected,sources,settings,host);
  const issues=selected.flatMap(file=>[
    ...program.getSyntacticDiagnostics(file),
    ...(javascript(file.fileName)?[]:program.getSemanticDiagnostics(file))
  ]).filter(d=>d.category===ts.DiagnosticCategory.Error);
  if(program.getOptionsDiagnostics().length||!settings.noLib&&program.getGlobalDiagnostics().length)
    throw Error('Unexpected compiler environment');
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
  return {rows,graph};
}

function compare(files:TypeInput[]){
  const syntaxOnlyFiles=files.filter(f=>javascript(f.name)).length,typedFiles=files.length-syntaxOnlyFiles;
  const coverage=!typedFiles?'syntax':syntaxOnlyFiles?'mixed':'types';
  // ModuleDetection.Force keeps unrelated scripts in separate scopes.
  // Pure JS needs no declarations, and never loads the standard library.
  const settings={...options,allowJs:!!syntaxOnlyFiles,checkJs:false,...(!typedFiles&&{noLib:true,lib:undefined})};
  const lib=typedFiles?standardLibrary():new Map<string,string>();
  const {rows:original,graph:before}=compile(files,lib,'before',settings);
  const {rows:proposed,graph:after}=compile(files,lib,'after',settings);
  const droppedDependencies=[...before.edges].filter(edge=>!after.edges.has(edge)).length;
  const missingDependencies=after.missing;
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
  const incomplete=proposed.some(d=>[2307,2503,2580,2582,2583,2584,2591,2593,2688,2792,2875,2882,6053,7016,7026,6307].includes(d.code));
  const limits=[
    missingDependencies||incomplete?'A dependency or environment declaration is missing or unresolved. Check the selection.':'',
    droppedDependencies?'The proposal removed or changed '+droppedDependencies+
      (droppedDependencies===1?' module reference.':' module references.')+' Review the original dependencies.':'',
    after.unsupported?'Check the JavaScript module or JSX grammar for the selected extension.':''
  ].filter(Boolean);
  const scope=coverage==='syntax'?'JavaScript parsing only.':coverage==='mixed'?'TypeScript type checks and JavaScript parsing only.':'';
  const summary=limits.length?limits.join(' '):proposed.length?'TypeScript found errors in the proposed files.':
    coverage==='types'?'No TypeScript errors in the proposed selection.':'No errors found in the checked selection.';
  return {compiler:'TypeScript '+ts.version,version:1,baselineCount:original.length,candidateCount:proposed.length,
    coverage,typedFiles,syntaxOnlyFiles,droppedDependencies,missingDependencies,
    status:limits.length?'incomplete':proposed.length?'errors':'clear',
    summary:[scope,summary].filter(Boolean).join(' '),
    findings:findings.slice(0,24),truncated:findings.length>24};
}
if(parentPort)parentPort.postMessage(compare(workerData as TypeInput[]));
