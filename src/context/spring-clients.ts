import type {HttpCall} from './http.ts';
import {appendPath,literalBase,plainPath} from './literal-url.ts';

type Token={word:string;line:number;literal?:string};
const clients=new Map([
  ['RestClient','org.springframework.web.client.RestClient'],
  ['WebClient','org.springframework.web.reactive.function.client.WebClient']
]);
const identifier=/^[a-zA-Z_]\w*$/;
const verb=/^(get|post|put|patch|delete|head|options)$/;
type Client={type:string;base:string;line:number;end:number};

// A discovery name alone does not identify an HTTP authority. Require an
// explicit literal URL and only the request annotations supported by Spring.
export function feignBase(body:Token[]){
  let name:string|undefined,base:string|undefined,path:string|undefined;
  for(let i=0;i<body.length;){
    if(i&&body[i++].word!==',')return;
    const label=body[i+1]?.word==='='?body[i].word:'value';
    if(body[i+1]?.word==='=')i+=2;
    const value=body[i++]?.literal;
    if(!value)return;
    if((label==='name'||label==='value')&&!name&&/^[\w.-]{1,100}$/.test(value))name=value;
    else if(label==='url'&&!base&&literalBase(value))base=value;
    else if(label==='path'&&!path&&plainPath(value))path=value;
    else return;
  }
  if(name&&base)return path?appendPath(base,path):base;
}

// A fluent builder alone does not issue a request. Follow a small set of
// complete call chains, with a single literal URI and a terminal operation.
export function springClients(t:Token[],imports:Set<string>,kotlin:boolean,limit:number){
  const calls:HttpCall[]=[];
  const types=new Set([...clients].filter(([,path])=>imports.has(path)).map(([type])=>type));
  if(!types.size)return {calls,partial:false};
  const word=(i:number)=>t[i]?.word;
  const method=(i:number,name:string)=>word(i)==='.'&&word(i+1)===name&&word(i+2)==='(';
  const empty=(i:number,name:string)=>method(i,name)&&word(i+3)===')';
  function factory(i:number):Client|undefined{
    const type=word(i);
    if(!types.has(type)||word(i-1)==='.')return;
    let next=i+1;
    if(empty(next,'create'))return {type,base:'',line:t[i].line,end:next+4};
    const builder=empty(next,'builder');
    if(builder)next+=4;
    if(!method(next,builder?'baseUrl':'create')||word(next+4)!==')')return;
    const base=t[next+3]?.literal;
    if(!literalBase(base))return;
    const line=t[next+3].line;
    next+=5;
    if(builder){
      if(!empty(next,'build'))return;
      next+=4;
    }
    return {type,base,line,end:next};
  }
  // Resolve a receiver only within its declaration block and descendants.
  // A second binding, escape or unknown use invalidates that name.
  const scopes:number[]=[],stack:number[]=[-1],parent=new Map<number,number>();
  const bindings=new Map<string,{client:Client;nameAt:number;scope:number}>();
  const ambiguous=new Set<string>();
  let partial=false;
  for(let i=0;i<t.length;i++){
    const w=word(i),scope=stack.at(-1)!;
    scopes.push(scope);
    if(w==='{'){
      if(stack.length>=64)return {calls,partial:true};
      parent.set(i,scope);stack.push(i);
    }else if(w==='}')stack.pop();
    if(types.has(w)&&['class','interface','object','val','var','fun'].includes(word(i-1)))return {calls,partial:true};
    if(!identifier.test(w))continue;
    const typed=kotlin&&word(i+1)===':'&&types.has(word(i+2));
    const assign=typed?i+3:i+1;
    const declared=kotlin?word(i-1)==='val':word(i-1)==='var'||types.has(word(i-1));
    if(declared&&word(assign)==='='){
      const client=factory(assign+1);
      if(client&&(word(client.end)===';'||kotlin&&(!t[client.end]||
          t[client.end].line>t[client.end-1].line&&word(client.end)!=='.'))){
        if(bindings.has(w))ambiguous.add(w);
        bindings.set(w,{client,nameAt:i,scope});
        continue;
      }
    }
    if(word(i+1)!=='.'||!verb.test(word(i+2))||word(i-1)==='.'&&word(i-2)!=='this')ambiguous.add(w);
  }
  function bound(i:number){
    const entry=bindings.get(word(i));
    if(!entry||entry.nameAt>=i||ambiguous.has(word(i)))return;
    let at:number|undefined=scopes[i];
    while(at!==undefined&&at!==entry.scope)at=parent.get(at);
    if(at!==undefined)return entry.client;
  }
  function afterCall(start:number,names:string[]){
    if(!names.includes(word(start+1))||!method(start,word(start+1)))return;
    let i=start+3;
    let depth=1;
    while(depth&&i<t.length&&i<start+40){
      if([';','{','}'].includes(word(i)))return;
      if(word(i)==='(')depth++;
      if(word(i)===')')depth--;
      i++;
    }
    if(!depth)return i;
  }
  function terminal(start:number,type:string){
    const retrieve=afterCall(start,[type==='RestClient'?'body':'bodyValue'])??start;
    if(!empty(retrieve,'retrieve'))return false;
    const result=retrieve+4;
    if(type==='RestClient')return afterCall(result,['body','toEntity','toBodilessEntity'])!==undefined;
    if(kotlin&&empty(result,'awaitBody'))return true;
    const end=afterCall(result,['bodyToMono','toEntity','toBodilessEntity']);
    return end!==undefined&&afterCall(end,kotlin?['block','subscribe','awaitSingle','awaitSingleOrNull']:['block','subscribe'])!==undefined;
  }
  for(let i=0;i<t.length;i++){
    const inline=factory(i),client=inline??bound(i);
    if(!client)continue;
    const next=inline?inline.end:i+1,action=word(next+1);
    if(!verb.test(action)||!empty(next,action))continue;
    const uri=next+4;
    if(!method(uri,'uri')||word(uri+4)!==')'){partial=true;continue}
    const path=t[uri+3]?.literal;
    const target=client.base?path?.startsWith('/')&&appendPath(client.base,path):path;
    if(!target||!literalBase(target)||!terminal(uri+5,client.type)){partial=true;continue}
    if(calls.length>=limit){partial=true;break}
    calls.push({kind:'calls',target,method:action.toUpperCase(),line:t[uri+3].line,constructionLine:client.line});
  }
  return {calls,partial};
}
