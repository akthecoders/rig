import type {RouteFact} from './http.ts';

type Router={prefix:string;line:number;entries:RouteFact[];uncertain:boolean};
type Mount={router:Router;prefix:string;line:number;count:number};
const definition=/^([A-Za-z_]\w*)\s*=\s*(fastapi\.)?(FastAPI|APIRouter)\((.*)\)$/;
const include=/^([A-Za-z_]\w*)\.include_router\(\s*(?:router\s*=\s*)?([A-Za-z_]\w*)\s*(?:,\s*(.*))?\)$/;
const decorator=/^@([A-Za-z_]\w*)\.(get|post|put|patch|delete|head|options)\(\s*(?:path\s*=\s*)?(["'])([^"'\\]{0,160})\3\s*(?:,\s*(?:response_model|status_code)\s*=\s*[\w.]+\s*)*,?\s*\)$/;
const literal=/^\/(?:[a-zA-Z0-9._~-]+\/)*[a-zA-Z0-9._~-]*$/;
const safePath=(path:string)=>literal.test(path)&&!path.split('/').some(part=>part==='.'||part==='..');

// Prefixes are concatenated by FastAPI, not joined or URL-normalized.
// Recognize only an explicit string and optional simple tag metadata.
function prefix(input:string){
  let rest=input.trim(),path:string|undefined,tags=false;
  while(rest){
    const part=/^prefix\s*=\s*(["'])([^"'\\]{0,160})\1\s*(?:,\s*|$)/.exec(rest);
    if(part&&path===undefined){
      path=part[2];
      if(path&&(!safePath(path)||path.endsWith('/')))return;
      rest=rest.slice(part[0].length);
      continue;
    }
    const tag=/^tags\s*=\s*\[\s*(?:(?:"[\w .-]+"|'[\w .-]+')\s*(?:,\s*(?:"[\w .-]+"|'[\w .-]+')\s*)*(?:,\s*)?)?\]\s*(?:,\s*|$)/.exec(rest);
    if(!tag||tags)return;
    tags=true;
    rest=rest.slice(tag[0].length);
  }
  return path??'';
}

// Infer one module's literal registrations only. Each include copies the
// routes already registered at that point, not subsequent decorators.
export function fastapiRouters(lines:string[],positions:Uint8Array[],limit:number){
  const routes:RouteFact[]=[],mounts:Mount[]=[];
  if(!lines.some(line=>/\b(?:APIRouter|include_router)\b/.test(line)))return {routes,partial:false};
  const imports=new Set<string>(),routers=new Map<string,Router>();
  let app:string|undefined,uncertainApp=false,partial=false,depth=0,continued=false;
  let pending:{router:Router;entry:RouteFact}[]=[];
  for(const [i,raw] of lines.entries()){
    const line=raw.trimStart(),code=positions[i];
    if(!line||line.startsWith('#'))continue;
    const top=!!code[0]&&raw===line&&!depth&&!continued;
    for(let j=0;j<line.length;j++)if(code[j]){
      if('([{'.includes(line[j]))depth++;
      else if(')]}'.includes(line[j]))depth--;
    }
    continued=!!code[line.length-1]&&line.endsWith('\\');
    const statement=top?line.split('#',1)[0].trimEnd():'';
    const route=decorator.exec(statement);
    if(route&&routers.has(route[1])){
      const router=routers.get(route[1])!,path=route[4];
      if(path&&!safePath(path)||!path&&!router.prefix)partial=true;
      else pending.push({router,entry:{method:route[2].toUpperCase(),path:router.prefix+path,line:i+1,
        ...(router.prefix&&{prefixLine:router.line})}});
      continue;
    }
    if(pending.length){
      if(/^(?:async\s+)?def\s+[A-Za-z_]\w*\s*\(.*\)\s*(?:->\s*[^:]+)?:/.test(statement)){
        // Stacked Python decorators are applied from the bottom up.
        for(const {router,entry} of pending.reverse())router.entries.push(entry);
      }else partial=true;
      pending=[];
    }
    if(/^from\s+\S+\s+import\s+\*/.test(statement))return {routes:[],partial:true};
    const source=/^from fastapi import ([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)$/.exec(statement);
    if(source||statement==='import fastapi'){
      for(const name of source?source[1].split(/\s*,\s*/):['fastapi']){
        if(routers.has(name)||app===name||imports.has(name))return {routes:[],partial:true};
        if(!source||name==='FastAPI'||name==='APIRouter')imports.add(name);
      }
      continue;
    }
    const create=definition.exec(statement);
    if(create&&imports.has(create[2]?'fastapi':create[3])){
      const [,name,,kind,args]=create;
      if(routers.has(name)||app===name||imports.has(name))return {routes:[],partial:true};
      if(kind==='FastAPI'){
        if(app!==undefined||args.trim())uncertainApp=true;
        app=name;
      }else{
        const path=prefix(args);
        if(path===undefined)partial=true;
        else routers.set(name,{prefix:path,line:i+1,entries:[],uncertain:false});
      }
      continue;
    }
    const mount=include.exec(statement);
    if(mount&&mount[1]===app){
      const router=routers.get(mount[2]),path=prefix(mount[3]??'');
      if(!router||path===undefined)partial=true;
      else mounts.push({router,prefix:path,line:i+1,count:router.entries.length});
      continue;
    }
    if(route&&route[1]===app)continue; // Direct app routes belong to http.ts.
    // Reject uncertain receivers, rebinding, aliases, prefix mutation and
    // conditional mounts. Comments and literal contents are masked upstream.
    for(const token of line.matchAll(/\b[A-Za-z_]\w*\b/g)){
      if(!code[token.index])continue;
      const name=token[0];
      if(name==='include_router'||name==='APIRouter')partial=true;
      if(name===app)uncertainApp=true;
      const receiver=routers.get(name);
      if(receiver)receiver.uncertain=true;
      if(imports.has(name))return {routes:[],partial:true};
    }
  }
  if(uncertainApp||depth||continued)return {routes:[],partial:true};
  if(pending.length)partial=true;
  let examined=0;
  for(const {router,prefix,line,count} of mounts){
    if(router.uncertain){partial=true;continue}
    for(let i=0;i<count;i++){
      if(++examined>limit)return {routes,partial:true};
      const entry=router.entries[i],path=prefix+entry.path;
      if(path.length>160){partial=true;continue}
      routes.push({...entry,path,mountLine:line});
    }
  }
  return {routes,partial};
}
