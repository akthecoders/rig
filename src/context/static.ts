import {posix} from 'node:path';
import {rustHttpFacts} from './rust-http.ts';
import {goHttpFacts} from './go-http.ts';
import {springHttpFacts} from './spring-http.ts';
import {httpFacts,type RouteFact} from './http.ts';
import {grpcCalls,protobufFacts,type ProtoSchema,type Rpc} from './protobuf.ts';
import type {Facts,Reference} from './model.ts';

export type Ecosystem='npm'|'go'|'python';
export type StaticModule={ecosystem:Ecosystem;name:string;line:number;version?:string;requires?:Record<string,string>;
  replaced?:string[];replacementsIncomplete?:boolean};
export type StaticReference=Reference&{ecosystem?:Ecosystem;dependency?:boolean;method?:string;constructionLine?:number;
  grpc?:Rpc['shape']|'any';protoImport?:true};
export type StaticFacts=Omit<Facts,'references'>&{references:StaticReference[];modules?:StaticModule[];routes?:RouteFact[];proto?:ProtoSchema};

const limit=80;
const npmName=/^(?:@[a-z\d][\w.-]*\/)?[a-z\d][\w.-]*$/i;
const npmVersion=/^\d{1,10}\.\d{1,10}\.\d{1,10}(?:[-+][\w.+-]{1,60})?$/;
const goName=/^[a-z\d][a-z\d.-]*(?:\/[a-z\d][a-z\d._~+-]*)+$/i;
const pythonName=/^[a-z_][\w]*(?:\.[a-z_][\w]*)*$/i;
const moduleReference=/\b(?:from\s*|import\s*\(\s*|import\s+|require\s*\(\s*)['"]([^'"\s]{1,180})['"]/g;
const callReference=/\b(?:fetch|callService|serviceClient|grpcClient)\s*\(\s*['"]([^'"\s]{1,180})['"]/g;
const fieldReference=/(?:^|[,{]\s*)["']?(?:\$ref|schema|contract|service|endpoint|topic|dependency)["']?\s*[:=]\s*["']?([\w@./#:-]{1,180})(?=["',}\s]|$)/g;

function npmFacts(text:string,lines:string[]):StaticFacts{
  try{
    const pkg:unknown=JSON.parse(text);
    if(!pkg||typeof pkg!=='object'||Array.isArray(pkg))return {references:[],partial:true};
    const {name,version,dependencies,optionalDependencies}=pkg as Record<string,unknown>;
    const declared=typeof name==='string'&&name.length<=180&&npmName.test(name)?name:null;
    const modules:StaticModule[]=declared?[{ecosystem:'npm',name:declared,line:Math.max(1,lines.findIndex(line=>line.includes('"name"')&&line.includes(JSON.stringify(declared)))+1)}]:[];
    const targets=new Set<string>(),replaced=new Set<string>(),requires=new Map<string,string>();
    for(const group of [dependencies,optionalDependencies]){
      if(!group||typeof group!=='object'||Array.isArray(group))continue;
      for(const [target,spec] of Object.entries(group)){
        if(target.length>180||!npmName.test(target)||typeof spec!=='string')continue;
        if(/^(?:npm:|https?:|git(?:\+|:)|file:|link:|\.\.?\/)/i.test(spec))replaced.add(target);
        else{
          targets.add(target);
          if(npmVersion.test(spec))requires.set(target,spec);
          else requires.delete(target);
        }
      }
    }
    const references=[...targets].filter(target=>!replaced.has(target)).slice(0,limit).map((target):StaticReference=>({
      kind:'imports',dependency:true,ecosystem:'npm',target,line:Math.max(1,lines.findIndex(line=>line.includes(JSON.stringify(target)))+1)
    }));
    if(modules[0]){
      if(typeof version==='string'&&npmVersion.test(version))modules[0].version=version;
      modules[0].requires=Object.fromEntries([...requires].slice(0,limit));
      modules[0].replaced=[...replaced].slice(0,limit);
      modules[0].replacementsIncomplete=replaced.size>limit;
    }
    return {modules,references,partial:targets.size>limit||replaced.size>limit};
  }catch{return {references:[],partial:true}}
}

function goModFacts(lines:string[]):StaticFacts{
  const modules:StaticModule[]=[],references:StaticReference[]=[],replaced=new Set<string>();
  let block:string|undefined,partial=false;
  for(const [i,line] of lines.entries()){
    const clean=line.split('//',1)[0].trim();
    if(!clean)continue;
    if(clean===')'){block=undefined;continue}
    const open=/^(require|replace)\s*\($/.exec(clean);
    if(open){block=open[1];continue}
    const [directive,remainder]=block?[block,clean]:[clean.split(/\s+/,1)[0],clean.replace(/^\S+\s*/,'')];
    const target=remainder.split(/\s+/,1)[0].replace(/^"(.*)"$/,'$1');
    if(target.length>180||!goName.test(target))continue;
    if(directive==='module')modules.push({ecosystem:'go',name:target,line:i+1});
    if(directive==='replace')replaced.add(target);
    if(directive==='require'){
      if(references.length<limit)references.push({kind:'imports',dependency:true,ecosystem:'go',target,line:i+1});
      else partial=true;
    }
  }
  if(modules.length>1)return {references:[],partial:true};
  if(modules[0]){
    modules[0].replaced=[...replaced].slice(0,limit);
    modules[0].replacementsIncomplete=replaced.size>limit;
  }
  return {modules,references:references.filter(ref=>!replaced.has(ref.target)),partial:partial||replaced.size>limit};
}

function pythonManifest(lines:string[],file:string):StaticFacts{
  let section='',module:StaticModule|undefined,partial=false;
  for(const [i,raw] of lines.entries()){
    const line=raw.trim(),heading=/^\[([\w.-]+)\]$/.exec(line);
    if(heading){section=heading[1];continue}
    if(section!==(file==='setup.cfg'?'metadata':'project'))continue;
    const match=/^name\s*=\s*["']?([\w.-]+)["']?\s*(?:#.*)?$/.exec(line);
    if(!match)continue;
    const name=match[1].replace(/[-.]/g,'_');
    if(name.length>180||!pythonName.test(name))continue;
    if(module){partial=true;break}
    module={ecosystem:'python',name,line:i+1};
  }
  return {modules:module&&!partial?[module]:[],references:[],partial};
}

// The role is also the cache discriminator. Preserve the exact manifest and
// extension case so a cached file and a cold parse select the same grammar.
export function staticFactRole(path:string){
  const name=posix.basename(path);
  return /^(?:go\.mod|package\.json|pyproject\.toml|setup\.cfg)$/i.test(name)?name:path.match(/\.(proto|go|rs|java|kt|pyi?|[cm]?[jt]sx?)$/i)?.[1]??'';
}

export function extractFacts(text:string,path=''):StaticFacts{
  const lines=text.split(/\r\n|\n|\r/),role=staticFactRole(path);
  if(role==='proto')return protobufFacts(lines.join('\n'),limit);
  if(role==='rs'){
    const {routes,calls,partial}=rustHttpFacts(text,limit);
    return {routes,references:calls,partial};
  }
  if(role==='package.json')return npmFacts(text,lines);
  if(role==='go.mod')return goModFacts(lines);
  if(role==='pyproject.toml'||role==='setup.cfg')return pythonManifest(lines,role);
  const references:StaticReference[]=[];
  const patterns=[['imports',moduleReference],['calls',callReference],['uses',fieldReference]] as const;
  const go=role==='go',python=role==='py'||role==='pyi';
  const http=python||/^[cm]?[jt]sx?$/.test(role)?httpFacts(lines,python?'python':'js',limit):null;
  const grpc=http?grpcCalls(lines,http.positions,python,limit):null;
  const spring=role==='java'||role==='kt';
  const protocol=go?goHttpFacts(lines,limit):spring?springHttpFacts(lines.join('\n'),role==='kt',limit):http;
  const routes=protocol?.routes;
  const typedCalls=new Map<number,StaticReference[]>();
  for(const call of [...(protocol?.calls??[]),...(grpc?.calls??[])]){
    const group=typedCalls.get(call.line)??[];
    group.push(call);
    typedCalls.set(call.line,group);
  }
  let goBlock=false;
  for(const [index,rawLine] of lines.entries()){
    const line=rawLine.trimStart();
    if(line.startsWith('//')||line.startsWith('#')||line.startsWith('*'))continue;
    const calls=typedCalls.get(index+1)??[];
    const targets:StaticReference[]=[...calls];
    if(go){
      if(/^import\s*\(\s*(?:\/\/.*)?$/.test(line)){goBlock=true;continue}
      if(goBlock&&/^\)/.test(line)){goBlock=false;continue}
      const match=(goBlock?/^(?:[.\w]+\s+)?["`]([^"`\s]{1,180})["`]/:/^import\s+(?:[.\w]+\s+)?["`]([^"`\s]{1,180})["`]/).exec(line);
      if(match&&goName.test(match[1]))targets.push({target:match[1],line:index+1,kind:'imports',ecosystem:'go'});
    }
    if(python){
      const from=/^from\s+([.\w]+)\s+import\s+(\w+)/.exec(line),direct=/^import\s+([^#;]+)/.exec(line);
      const names=from?[(/^\.+$/.test(from[1])?from[1]+from[2]:from[1])]:direct?.[1].split(',').map(part=>part.trim().split(/\s+as\s+/,1)[0])??[];
      for(const target of names){
        if(target.length<=180&&pythonName.test(target.replace(/^\.+/,'')))
          targets.push({target,line:index+1,kind:'imports',ecosystem:'python'});
      }
    }
    for(const [kind,pattern] of patterns){
      if(kind==='imports'&&(python||go))continue;
      for(const match of line.matchAll(pattern)){
        if(http&&!http.positions[index][match.index])continue;
        if(kind==='calls'&&calls.some(call=>call.target===match[1]))continue;
        // An incomplete or concatenated RPC path must not become a generic
        // service lookup just because its first string is a known name.
        if(http&&kind==='calls'&&match[0].startsWith('grpcClient')&&match[1].startsWith('/'))continue;
        targets.push({target:match[1],line:index+1,kind,...(kind==='imports'&&{ecosystem:'npm' as const})});
      }
    }
    if(references.length+targets.length>limit)return {routes,references:references.concat(targets.slice(0,limit-references.length)),partial:true};
    references.push(...targets);
  }
  return {routes,references,partial:!!(protocol?.partial||grpc?.partial)};
}

export function moduleCandidates(ecosystem:Ecosystem,target:string):string[]{
  if(ecosystem==='npm'){
    const root=target.split('/').slice(0,target.startsWith('@')?2:1).join('/');
    return npmName.test(root)?[root]:[];
  }
  const parts=target.split(ecosystem==='go'?'/':'.');
  const join=ecosystem==='go'?'/':'.';
  const candidates:string[]=[];
  for(let n=parts.length;n>=(ecosystem==='go'?2:1);n--)candidates.push(parts.slice(0,n).join(join));
  return candidates;
}

export function matchingPathCandidates(from:string,target:string,ecosystem?:Ecosystem):string[]{
  if(ecosystem==='python'&&target.startsWith('.')){
    const relative=/^(\.+)(.+)$/.exec(target);
    if(!relative)return [];
    target='../'.repeat(relative[1].length-1)+'./'+relative[2].replaceAll('.','/');
  }
  if(!target.startsWith('./')&&!target.startsWith('../'))return [];
  if(target.includes('\\')||target.includes(':'))return [];
  const [rel]=target.split('#',1);
  const base=posix.normalize(posix.join(posix.dirname(from),rel));
  if(base==='..'||base.startsWith('../')||base==='.')return [];
  if(ecosystem==='python')return [base+'.py',base+'.pyi',base+'/__init__.py'];
  const extensions=['.ts','.tsx','.mts','.cts','.js','.jsx','.mjs','.cjs','.json','.yaml','.yml','.proto','.graphql','.py','.go','.rs'];
  if(/\.(m|c)?jsx?$/.test(base))return [base,base.replace(/\.jsx?$/,'.ts'),base.replace(/\.jsx?$/,'.tsx'),base.replace(/\.mjs$/,'.mts'),base.replace(/\.cjs$/,'.cts')];
  if(posix.extname(base))return [base];
  return [base,...extensions.map(ext=>base+ext),...extensions.map(ext=>base+'/index'+ext)];
}
