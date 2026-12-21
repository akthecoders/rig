import {appendPath,literalBase} from './literal-url.ts';
import type {HttpCall} from './http.ts';

type Client={name:string;start:number;end:number;line:number;indent:number;context:boolean;async:boolean;base:string};
type Factory={line:number;kind:'axios'|'httpx'|'Client'|'AsyncClient'};
const jsFactory=/^import\s+([a-zA-Z_$][\w$]*)\s+from\s+(['"])axios\2\s*;?$/;
const commonJs=/^const\s+([a-zA-Z_$][\w$]*)\s*=\s*require\(\s*(['"])axios\2\s*\)\s*;?$/;
const jsClient=/^(?:export\s+)?const\s+([a-zA-Z_$][\w$]*)\s*=\s*([a-zA-Z_$][\w$]*)\.create\(\s*\{\s*baseURL\s*:\s*(['"])([^"'\\\s]{1,180})\3\s*,?\s*\}\s*\)\s*;?$/;
const pyFactory=/^(?:import (httpx)|from httpx import (Client|AsyncClient))(?: as ([a-zA-Z_]\w*))?$/;
const pyClient=/^(?:((?:async )?with)\s+|([a-zA-Z_]\w*)\s*=\s*)([a-zA-Z_]\w*)(?:\.(Client|AsyncClient))?\(\s*base_url\s*=\s*(['"])([^"'\\\s]{1,180})\5\s*,?\s*\)(?:\s+as\s+([a-zA-Z_]\w*)\s*:)?$/;
const request=/^\.(get|post|put|patch|delete|head|options)\(\s*(["'])([^"'\\\s]{1,160})\2\s*(?:,\s*([^,()\n]{1,120}))?\)/;

function factory(line:string,python:boolean):[string,Factory['kind']]|undefined{
  if(python){
    const match=pyFactory.exec(line);
    if(match)return [match[3]??match[1]??match[2],(match[1]??match[2]) as Factory['kind']];
  }else{
    const match=jsFactory.exec(line)??commonJs.exec(line);
    if(match)return [match[1],'axios'];
  }
}

// Only an imported factory and a single unmodified, local receiver supply a
// base URL. The scan records all uses before emitting any calls, so a later
// alias, mutation or shadow cannot silently reuse a different configuration.
export function boundHttp(lines:string[],positions:Uint8Array[],python:boolean,limit:number){
  const calls:HttpCall[]=[],factories=new Map<string,Factory>(),clients=new Map<string,Client>();
  if(!lines.some(line=>line.includes(python?'httpx':'axios')))return {calls,partial:false};
  const uncertain=new Set<string>(),factoryUses=new Map<number,string>();
  const code=lines.map(line=>line.trim());
  const indent=lines.map(line=>line.length-line.trimStart().length);
  const depth:number[]=[],minimum:number[]=[];
  let level=0,partial=false;
  for(const [i,line] of code.entries()){
    depth.push(level);
    minimum.push(level);
    for(let j=0;j<line.length;j++)if(positions[i][j]){
      if('([{'.includes(line[j]))level++;
      if(')]}'.includes(line[j]))minimum[i]=Math.min(minimum[i],--level);
      if(level<0||level>64)return {calls,partial:true};
    }
    if(!positions[i][0]||depth[i]||python&&indent[i])continue;
    const entry=factory(line,python);
    if(!entry)continue;
    const [name,kind]=entry;
    if(factories.size>=80)return {calls,partial:true};
    if(factories.has(name))uncertain.add(name);
    factories.set(name,{line:i,kind});
  }
  if(!factories.size)return {calls,partial};
  if(level!==0)return {calls,partial:true};
  for(const [i,line] of code.entries()){
    if(python&&depth[i]||!positions[i][0]||!line||line.length>640)continue;
    let end=i;
    while(end+1<code.length&&depth[end+1]>depth[i]&&end-i<6)end++;
    const statement=code.slice(i,end+1).join(' ');
    if(statement.length>640)continue;
    const match=(python?pyClient:jsClient).exec(statement);
    if(!match)continue;
    const name=python?match[2]??match[7]:match[1],owner=match[python?3:2],base=match[python?6:4];
    const origin=factories.get(owner);
    if(!name||name===owner||!origin||origin.line>=i||!literalBase(base))continue;
    const context=python&&!!match[1],async=origin.kind==='AsyncClient'||origin.kind==='httpx'&&match[4]==='AsyncClient';
    if(python&&(context!==!!match[7]||context&&async!==(match[1]==='async with')||
      (origin.kind==='httpx')!==!!match[4]))continue;
    if(clients.size>=80)return {calls,partial:true};
    if(clients.has(name)||factories.has(name))uncertain.add(name);
    const baseAt=code.slice(i,end+1).findIndex(part=>part.includes(base));
    if(baseAt===-1)continue;
    clients.set(name,{name,start:i,end,line:i+baseAt+1,indent:indent[i],context,async,base});
    factoryUses.set(i,owner);
  }
  if(!clients.size)return {calls,partial};
  const candidates:{client:Client;call:HttpCall}[]=[];
  const active=new Set<Client>();
  for(const [i,line] of code.entries()){
    if(!line)continue;
    if(!python){
      // Ignore block locals once we have crossed their closing brace,
      // including a closing and an opening brace on the same line.
      for(const entry of active)if(minimum[i]<depth[entry.start])active.delete(entry);
    }else if(positions[i][0]&&depth[i]===0){
      for(const entry of active)if(indent[i]<entry.indent||entry.context&&indent[i]===entry.indent)active.delete(entry);
      if(/^from\s+\S+\s+import\s+\*/.test(line))return {calls,partial:true};
    }
    for(const match of line.matchAll(/[a-zA-Z_$][\w$]*/g)){
      if(!positions[i][match.index])continue;
      const name=match[0],client=clients.get(name),module=factories.get(name);
      if(module&&module.line!==i&&factoryUses.get(i)!==name&&
        !/^\.(?:get|post|put|delete|patch|head|options)\(/.test(line.slice(match.index+name.length)))uncertain.add(name);
      if(!client)continue;
      if(i>=client.start&&i<=client.end){
        active.add(client);
        continue;
      }
      const before=line.slice(0,match.index).trimEnd(),tail=line.slice(match.index+name.length);
      if(!active.has(client)||before.endsWith('.')||!/^\.(?:get|post|put|patch|delete|head|options)\(/.test(tail)){
        uncertain.add(name);
        continue;
      }
      const action=request.exec(tail);
      if(!action||before&&!/(?:[=({,;:]|=>|\b(?:return|await|yield|void))$/.test(before)){
        partial=true;continue;
      }
      const [,method,,path,body]=action;
      const target=appendPath(client.base,path);
      // Per-call configuration can override the base URL. Accept only a
      // single positional body in axios, or one explicit HTTPX body field.
      if(!target||client.async&&!/\bawait$/.test(before)||body!==undefined&&
        (!['post','put','patch'].includes(method)||!(python?/^(?:json|data|content)\s*=\s*\w+$/:/^[a-zA-Z_$][\w$]*$/).test(body.trim()))){
        partial=true;continue;
      }
      if(candidates.length===limit){partial=true;continue}
      candidates.push({client,call:{kind:'calls',target,method:method.toUpperCase(),line:i+1,constructionLine:client.line}});
    }
  }
  for(const {client,call} of candidates){
    if(uncertain.has(client.name)||uncertain.has(factoryUses.get(client.start)!))partial=true;
    else calls.push(call);
  }
  return {calls,partial};
}
