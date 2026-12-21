import {fastapiRouters} from './fastapi-routers.ts';
import {expressRouters} from './express-routers.ts';
import {boundHttp} from './bound-http.ts';
import {flaskRoutes} from './flask-http.ts';

// Extract literal HTTP contracts from selected source text. Nothing here opens a URL.
export type RouteFact={method:string;path:string;line:number;prefixLine?:number;mountLine?:number};
export type HttpCall={target:string;method:string;line:number;kind:'calls';constructionLine?:number;dependency?:true};
const literalPath=/^\/(?:[a-zA-Z0-9._~-]+\/)*[a-zA-Z0-9._~-]*$/;
const route=/^(@?)([\w$]+)\.(get|post|put|patch|delete|head|options)\(\s*(["'])(\/[^"'\\]{0,159})\4\s*(?=[,)])/;
const httpCall=/(?<![\w$.])(axios|requests|httpx)\.(get|post|put|patch|delete|head|options)\(\s*(["'])(https?:\/\/[^"'\s\\]{1,174})\3\s*(?=[,)])/g;
const fetchCall=/(?<![\w$.])fetch\(\s*(["'])(https?:\/\/[^"'\s\\]{1,174})\1\s*(\)|,\s*\{\s*method\s*:\s*["'](get|post|put|patch|delete|head|options)["']\s*\}\s*\))/gi;

// Keep token offsets in the original line so captures can still cite literal
// arguments. Mask strings, comments and templates across line boundaries.
function codePositions(line:string,language:'js'|'python',state:{end:string}){
  const code=new Uint8Array(line.length);
  for(let i=0;i<line.length;){
    if(state.end){
      if(line.startsWith(state.end,i)){
        i+=state.end.length;
        state.end='';
      }else if(state.end!=='*/'&&line[i]==='\\')i+=2;
      else i++;
      continue;
    }
    if(language==='python'?line[i]==='#':line.startsWith('//',i))break;
    const triple=line.slice(i,i+3);
    const start=language==='js'&&line.startsWith('/*',i)?'/*':
      language==='python'&&(triple==='"'.repeat(3)||triple==="'".repeat(3))?triple:
      line[i]==='"'||line[i]==="'"||language==='js'&&line[i]==='`'?line[i]:'';
    if(start){
      state.end=start==='/*'?'*/':start;
      i+=start.length;
    }else code[i++]=1;
  }
  return code;
}

// Express also uses app.get(name) to read application settings. Infer a
// registration only when a handler argument begins after the literal path.
function hasExpressHandler(lines:string[],index:number,tail:string){
  if(!tail.startsWith(','))return false;
  const argument=tail.slice(1).trimStart()||lines[index+1]?.trimStart()||'';
  return /^(?:[a-zA-Z_$]|\(|\[|\.\.\.)/.test(argument);
}

export function httpFacts(lines:string[],language:'js'|'python',limit:number){
  const routes:RouteFact[]=[],calls:HttpCall[]=[];
  const apps=new Set<string>();
  const positions:Uint8Array[]=[];
  let partial=false;
  let factory=false;
  const state={end:''};
  for(const [i,raw] of lines.entries()){
    const line=raw.trimStart();
    const code=codePositions(line,language,state);
    positions.push(code);
    if(code[0]){
      if(language==='python' ? /^from fastapi import (?:FastAPI(?:\s*,\s*APIRouter)?|APIRouter\s*,\s*FastAPI)\s*(?:#.*)?$/.test(line)
        : /^(?:import express(?:\s*,\s*\{\s*Router\s*\})? from ['"]express['"]|(?:const|let|var) express\s*=\s*require\(['"]express['"]\))\s*;?$/.test(line))factory=true;
      const app=language==='python'?/^(\w+)\s*=\s*FastAPI\(\s*\)/.exec(line)
        :/^(?:const|let|var) ([\w$]+)\s*=\s*express\(\s*\)/.exec(line);
      if(factory&&app)apps.add(app[1]);
      const matched=route.exec(line);
      if(matched&&apps.has(matched[2])&&Boolean(matched[1])===(language==='python')&&literalPath.test(matched[5])&&
        (language==='python'||hasExpressHandler(lines,i,line.slice(matched[0].length)))){
        if(routes.length===limit)partial=true;
        else routes.push({method:matched[3].toUpperCase(),path:matched[5],line:i+1});
      }
    }
    function addCall(method:string,target:string){
      if(calls.length===limit)partial=true;
      else calls.push({method:method.toUpperCase(),target,line:i+1,kind:'calls'});
    }
    for(const match of line.matchAll(httpCall)){
      if(code[match.index]&&(language==='js')===(match[1]==='axios'))addCall(match[2],match[4]);
    }
    if(language==='js')for(const match of line.matchAll(fetchCall))if(code[match.index])addCall(match[4]??'GET',match[2]);
  }
  // Router paths are relative to a verified application mount. Never
  // expose the unmounted suffix as an independent service endpoint.
  const mounted=language==='python'?fastapiRouters(lines,positions,limit-routes.length):
    expressRouters(lines.map(line=>line.trimStart()),positions,limit-routes.length);
  routes.push(...mounted.routes);
  if(language==='python'){
    const flask=flaskRoutes(lines,positions,limit-routes.length);
    routes.push(...flask.routes);
    partial||=flask.partial;
  }
  const bound=boundHttp(lines,positions,language==='python',limit-calls.length);
  calls.push(...bound.calls);
  return {routes,calls,positions,partial:partial||mounted.partial||bound.partial};
}
