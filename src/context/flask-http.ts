import type {RouteFact} from './http.ts';
import {plainPath} from './literal-url.ts';

const application=/^([A-Za-z_]\w*)\s*=\s*(flask\.)?Flask\(\s*__name__\s*\)$/;
const decorator=/^@([A-Za-z_]\w*)\.(route|get|post|put|delete|patch)\(\s*(["'])([^"'\\]{1,160})\3\s*(?:,\s*methods\s*=\s*\[([^\]]{1,120})\]\s*)?,?\)$/;
const handler=/^(?:async\s+)?def\s+[A-Za-z_]\w*\s*\(.*\)\s*(?:->\s*[^:]+)?:/;

// Flask's route() defaults to GET. Do not infer implicit HEAD or OPTIONS,
// nonliteral method lists or suffixes of blueprints without a verified mount.
export function flaskRoutes(lines:string[],positions:Uint8Array[],limit:number){
  const routes:RouteFact[]=[],pending:RouteFact[]=[];
  if(!lines.some(line=>line.includes('flask')))return {routes,partial:false};
  const imports=new Set<string>();
  let app:string|undefined,creation:number|undefined,partial=false,depth=0;
  for(const [i,raw] of lines.entries()){
    const line=raw.trimStart(),code=positions[i];
    if(!line||line.startsWith('#'))continue;
    const top=!!code[0]&&!depth&&raw===line;
    for(let j=0;j<line.length;j++)if(code[j]){
      if('([{'.includes(line[j]))depth++;
      if(')]}'.includes(line[j]))depth--;
    }
    const statement=top?line.split('#',1)[0].trimEnd():'';
    const route=decorator.exec(statement);
    if(route&&route[1]===app){
      const [,name,verb,,path,list]=route;
      if(!name||!plainPath(path)||list!==undefined&&verb!=='route'){partial=true;continue}
      const methods=list===undefined?[verb==='route'?'GET':verb.toUpperCase()]:
        list.replace(/,\s*$/,'').split(',').map(item=>/^(["'])(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\1$/.exec(item.trim())?.[2]);
      if(methods.some(m=>!m)||new Set(methods).size!==methods.length){partial=true;continue}
      for(const method of methods){
        if(routes.length+pending.length>=limit){partial=true;break}
        pending.push({method:method!,path,line:i+1,prefixLine:creation});
      }
      continue;
    }
    if(pending.length){
      if(handler.test(statement))routes.push(...pending);
      else partial=true;
      pending.length=0;
    }
    if(/^from\s+\S+\s+import\s+\*/.test(statement))return {routes:[],partial:true};
    const source=/^from flask import ([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)$/.exec(statement);
    if(source?.[1].split(/\s*,\s*/).includes('Flask')){imports.add('Flask');continue}
    if(statement==='import flask'){imports.add('flask');continue}
    const create=application.exec(statement);
    if(create&&imports.has(create[2]?'flask':'Flask')){
      if(app||imports.has(create[1]))return {routes:[],partial:true};
      app=create[1];creation=i+1;
      continue;
    }
    for(const token of line.matchAll(/\b[A-Za-z_]\w*\b/g)){
      if(!code[token.index])continue;
      const name=token[0],tail=line.slice(token.index+name.length);
      if(imports.has(name))return {routes:[],partial:true};
      if(name!==app)continue;
      if(/^\s*\.run\(/.test(tail))continue;
      if(top&&token.index===1&&line.startsWith('@')&&tail.startsWith('.')){partial=true;continue}
      return {routes:[],partial:true};
    }
  }
  if(depth)return {routes:[],partial:true};
  return {routes,partial:partial||!!pending.length};
}
