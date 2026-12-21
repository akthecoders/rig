import type {RouteFact} from './http.ts';

// Limit inference to a router and app created in the same module. Resolving
// exports, middleware composition and nested mounts needs additional evidence.
const imported=/^import\s+(?:([a-zA-Z_$][\w$]*)(?:\s*,\s*)?)?(?:\{\s*(Router)(?:\s+as\s+([a-zA-Z_$][\w$]*))?\s*,?\s*\})?\s+from\s+(?:"express"|'express')$/;
const required=/^const\s+(?:([a-zA-Z_$][\w$]*)|\{\s*(Router)(?:\s*:\s*([a-zA-Z_$][\w$]*))?\s*,?\s*\})\s*=\s*require\(\s*(?:"express"|'express')\s*\)$/;
const create=/^(?:export\s+)?const\s+([a-zA-Z_$][\w$]*)\s*=\s*([a-zA-Z_$][\w$]*)(\.Router)?\(\s*\)$/;
const mounting=/^([a-zA-Z_$][\w$]*)\.use\(\s*(["'])(\/[^"'\\]{0,159})\2\s*,\s*([a-zA-Z_$][\w$]*)\s*,?\s*\)$/;
const route=/^([a-zA-Z_$][\w$]*)\.(get|post|put|patch|delete|head|options)\(\s*(["'])(\/[^"'\\]{0,159})\3\s*,\s*/;
const literal=/^\/(?:[a-zA-Z0-9._~-]+\/)*[a-zA-Z0-9._~-]*$/;
const pathOk=(path:string)=>literal.test(path)&&!path.split('/').some(segment=>segment==='.'||segment==='..');
const handler=/^(?!(?:null|undefined|true|false|void)\b)(?:[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*\s*[,)]|(?:async\s*)?(?:function\b|(?:[a-zA-Z_$][\w$]*|\([^)]*\))\s*=>))/;
const assignment=/(?<![\w$.])([a-zA-Z_$][\w$]*)(?:\s*(?:\.\s*[\w$]+|\[[^\]]*\]))?\s*(?:\|\||&&|\?\?|[+-])?=(?!=|>)/g;
type Mount={app:string;prefix:string;line:number};

export function expressRouters(lines:string[],positions:Uint8Array[],limit:number):{routes:RouteFact[];partial:boolean}{
  const routes:RouteFact[]=[];
  if(!lines.some(line=>line.includes('express'))||!lines.some(line=>line.includes('Router')))return {routes,partial:false};
  const factories=new Set<string>(),constructors=new Set<string>(),common=new Set<string>();
  const apps=new Map<string,string>(),routers=new Map<string,string>();
  const mounts=new Map<string,Mount[]>(),registrations:(RouteFact&{router:string})[]=[];
  const bindings=new Set<string>(),invalid=new Set<string>();
  let depth=0,continuation=false,partial=false;
  for(const [i,raw] of lines.entries()){
    const mask=positions[i];
    let code='';
    const topLevel=depth===0&&!continuation&&mask[0];
    for(let j=0;j<raw.length;j++){
      // Retain a placeholder for a literal after "=" so it does not turn a
      // complete declaration into a continuation on the next line.
      const char=mask[j]?raw[j]:(!j||mask[j-1])&&/["'\x60]/.test(raw[j])?'_':' ';
      code+=char;
      if('({['.includes(char))depth++;
      if(')}]'.includes(char))depth--;
    }
    if(code.trim())continuation=/(?:^(?:else\s+)?(?:if|for|while)\s*\(.*\)|\b(?:else|do)|=>|[.=:?+,|&])$/.test(code.trimEnd());
    const declared=new Set<string>();
    const bind=(name:string)=>{
      if(bindings.has(name))invalid.add(name);
      bindings.add(name);declared.add(name);
    };
    if(topLevel){
      const line=raw.replace(/\/\/.*$/,'').trimEnd().replace(/;$/,'').trimEnd();
      const source=imported.exec(line)??required.exec(line);
      const created=create.exec(line);
      if(source){
        const [,factory,router,alias]=source;
        if(factory){bind(factory);factories.add(factory)}
        if(router){bind(alias??router);constructors.add(alias??router)}
        if(line.startsWith('const'))for(const name of declared)common.add(name);
      }else if(created){
        const [,name,origin,member]=created;
        if(factories.has(origin)){
          bind(name);
          (member?routers:apps).set(name,origin);
        }else if(!member&&constructors.has(origin)){
          bind(name);routers.set(name,origin);
        }
      }else{
        const mount=mounting.exec(line);
        if(mount&&apps.has(mount[1])&&routers.has(mount[4])&&pathOk(mount[3])){
          const list=mounts.get(mount[4])??[];
          list.push({app:mount[1],prefix:mount[3],line:i+1});
          mounts.set(mount[4],list);
        }else{
          const unknown=/^([\w$]+)\.use\(.*,\s*([\w$]+)\s*\)$/.exec(line);
          if(unknown&&apps.has(unknown[1])&&routers.has(unknown[2]))partial=true;
        }
        const hit=route.exec(line);
        if(hit&&routers.has(hit[1])){
          const start=hit[0].length;
          const argument=start<line.length?mask[start]&&line.slice(start):positions[i+1]?.[0]&&lines[i+1];
          if(argument&&handler.test(argument)&&pathOk(hit[4]))
            registrations.push({router:hit[1],method:hit[2].toUpperCase(),path:hit[4],line:i+1});
          else partial=true;
        }
      }
    }
    // A later write can change either the instance or its factory. Check the
    // entire file, including callback bodies, before joining registrations.
    for(const [,name] of code.matchAll(assignment))if(!declared.has(name))invalid.add(name);
  }
  if(depth!==0&&registrations.length)return {routes,partial:true};
  const valid=(name:string,factory:string)=>!invalid.has(name)&&!invalid.has(factory)&&
    !(common.has(factory)&&invalid.has('require'));
  let examined=0;
  for(const {router,method,path,line} of registrations){
    const prefixes=mounts.get(router);
    if(!prefixes||!valid(router,routers.get(router)!)){partial=true;continue}
    for(const mount of prefixes){
      // Bound the join even if every candidate has an invalid prefix.
      if(++examined>limit)return {routes,partial:true};
      const full=mount.prefix.replace(/\/$/,'')+path;
      if(!valid(mount.app,apps.get(mount.app)!)||full.length>160){partial=true;continue}
      routes.push({method,path:full,line,prefixLine:mount.line});
    }
  }
  return {routes,partial};
}
