import type {HttpCall,RouteFact} from './http.ts';
import {feignBase,springClients} from './spring-clients.ts';
import {appendPath,literalBase} from './literal-url.ts';

type Token={word:string;line:number;literal?:string};
type Mapping={path:string;method:string;line:number};
const namespace='org.springframework.web.bind.annotation.';
const rest='org.springframework.web.client.RestTemplate';
const feign='org.springframework.cloud.openfeign.FeignClient';
const routeNames=/^(Get|Post|Put|Patch|Delete|Request)Mapping$/;
const safePath=/^\/?(?:[\w.~-]+\/)*[\w.~-]*$/;
// Only a literal contract can be joined to an exact URL. Avoid treating a
// prefix of an expression, path matcher, escape or text block as a path.
function pathLiteral(value:string|undefined){
  return value!==undefined&&value.length<=160&&safePath.test(value)&&
    !value.split('/').some(segment=>segment==='.'||segment==='..');
}

function lex(text:string,kotlin:boolean){
  const tokens:Token[]=[];
  let i=0,line=1;
  function advance(){
    if(text[i++]==='\n')line++;
  }
  while(i<text.length){
    if(/\s/.test(text[i])){advance();continue}
    if(text.startsWith('//',i)){while(i<text.length&&text[i]!=='\n')advance();continue}
    if(text.startsWith('/*',i)){
      let depth=1;i+=2;
      while(i<text.length&&depth){
        if(text.startsWith('*/',i)){i+=2;depth--}
        else if(kotlin&&text.startsWith('/*',i)){depth++;i+=2}
        else advance();
      }
      if(depth)return;
      continue;
    }
    const start=i,at=line;
    if(text[i]==='"'||text[i]==="'"||text[i]==='\x60'){
      const quote=text.startsWith('"""',i)?'"""':text[i];
      i+=quote.length;
      while(i<text.length&&!text.startsWith(quote,i)){
        if(text[i]==='\\'&&!(kotlin&&quote.length===3))advance();
        if(i<text.length)advance();
      }
      if(i>=text.length)return;
      const body=text.slice(start+quote.length,i);
      if(kotlin&&body.includes('$'+'{'))return; // nested expressions may contain quotes
      const literal=quote==='"'&&at===line&&!/[\\$]/.test(body)?body:undefined;
      tokens.push({word:'<literal>',line:at,literal});i+=quote.length;continue;
    }
    if(/[a-zA-Z_$]/.test(text[i]))while(i<text.length&&/[\w$]/.test(text[i]))i++;
    else i++;
    tokens.push({word:text.slice(start,i),line});
  }
  return tokens;
}

function mapping(name:string,body:Token[],line:number):Mapping|undefined{
  const verb=routeNames.exec(name)?.[1];
  if(!verb)return;
  let path:string|undefined,method=verb==='Request'?undefined:verb.toUpperCase();
  for(let i=0;i<body.length;){
    if(i&&body[i++].word!==',')return;
    const label=body[i+1]?.word==='='?body[i].word:'';
    if(label)i+=2;
    if(label==='method'&&verb==='Request'&&!method){
      if(body[i]?.word!=='RequestMethod'||body[i+1]?.word!=='.')return;
      method=body[i+2]?.word;
      if(!method||!/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|TRACE)$/.test(method))return;
      i+=3;
    }else{
      if(path!==undefined||!['','value','path'].includes(label)||!pathLiteral(body[i]?.literal))return;
      path=body[i++].literal;
    }
  }
  return {method:method??'*',path:path??'',line};
}

// Recognize imported Spring annotations on one top-level controller, with a
// literal class prefix. Decline ambiguous scopes, conditional mappings and
// nonliteral paths instead of guessing a route from a method name.
export function springHttpFacts(text:string,kotlin:boolean,limit:number){
  const routes:RouteFact[]=[],calls:HttpCall[]=[];
  const empty={routes,calls,partial:true};
  if(!text.includes('org.springframework.'))return {routes,calls,partial:false};
  if(!kotlin&&/\\u+[0-9a-fA-F]{4}/.test(text))return empty;
  const t=lex(text,kotlin);
  if(!t||t.length>8192)return empty;
  const imports=new Set<string>();
  const word=(i:number)=>t[i]?.word;
  const has=(name:string)=>imports.has(namespace+name)||imports.has(namespace+'*');
  let partial=false,depth=0,controllers=0,prefix:string|undefined;
  let controller=false,pending:Mapping|undefined,prefixLine:number|undefined,invalid=false;
  let clientAnnotation:{base?:string;line:number}|undefined;
  let remote:typeof clientAnnotation;
  const clients=new Set<string>(),ambiguous=new Set<string>();
  for(let i=0;i<t.length;i++){
    const token=t[i],w=token.word;
    if(w==='import'&&!depth){
      let path=word(++i);
      while(word(i+1)==='.'&&word(i+2)){path+='.'+word(i+2);i+=2}
      if(word(i+1)!=='as')imports.add(path);
      continue;
    }
    if(w==='{'||w==='}'){
      depth+=w==='{'?1:-1;
      if(depth<0)return {routes:[],calls:[],partial:true};
      if(!depth){prefix=undefined;prefixLine=undefined;controller=false;remote=undefined;clients.clear();ambiguous.clear()}
      continue;
    }
    if(w==='@'&&depth<=1){
      let name=word(++i);
      while(word(i+1)==='.'&&word(i+2)){name+='.'+word(i+2);i+=2}
      if(!name)break;
      const full=name.startsWith(namespace);
      if(full)name=name.slice(namespace.length);
      let body:Token[]=[];
      if(word(i+1)==='('){
        const from=i+2;
        let count=1;i++;
        while(count&&++i<t.length){
          if(word(i)==='(')count++;
          if(word(i)===')')count--;
        }
        if(count)return {routes:[],calls:[],partial:true};
        body=t.slice(from,i);
      }
      if(!depth&&((name==='RestController'&&(full||has(name)))||
        (name==='Controller'&&imports.has('org.springframework.stereotype.Controller'))))controller=true;
      if(!depth&&(name===feign||name==='FeignClient'&&imports.has(feign))){
        if(clientAnnotation)invalid=partial=true;
        clientAnnotation={base:feignBase(body),line:token.line};
        if(!clientAnnotation.base)partial=true;
        continue;
      }
      if(!routeNames.test(name))continue;
      const mapped=full||has(name)?mapping(name,body,token.line):undefined;
      if(!depth){
        if(pending||!mapped||name!=='RequestMapping'||mapped.method!=='*')invalid=partial=true;
        pending=mapped;continue;
      }
      if(remote){
        const target=mapped&&remote.base&&mapped.path?appendPath(remote.base,mapped.path):undefined;
        if(!target||!mapped||mapped.method==='*'||calls.length>=limit){partial=true;continue}
        // A declarative Feign interface establishes a dependency. The file
        // does not demonstrate whether anyone invokes that method.
        calls.push({kind:'calls',dependency:true,method:mapped.method,target,line:mapped.line,constructionLine:remote.line});
        continue;
      }
      if(prefix===undefined||!mapped){partial=true;continue}
      const path=(prefix&&mapped.path?prefix.replace(/\/$/,'')+'/':'')+
        (mapped.path?mapped.path.replace(/^\//,''):prefix);
      const normalized=path.startsWith('/')?path:'/'+path;
      if(normalized.length>160||routes.length>=limit){partial=true;continue}
      routes.push({method:mapped.method,path:normalized,line:mapped.line,prefixLine});
      continue;
    }
    if((w==='class'||w==='interface')&&!depth&&word(i-1)!=='.'){
      if(clientAnnotation){
        if(w==='interface'&&!controller&&!pending&&!invalid)remote=clientAnnotation;
        else partial=true;
        clientAnnotation=undefined;
      }else if(controller&&w==='class'){
        if(++controllers>1)return {routes:[],calls:[],partial:true};
        if(!invalid){prefix=pending?.path??'';prefixLine=pending?.line}
      }
      invalid=controller=false;pending=undefined;
    }
    if(!imports.has(rest))continue;
    if(w==='RestTemplate'){
      const name=kotlin&&word(i-1)===':'?word(i-2):!kotlin?word(i+1):undefined;
      if(name&&/^[a-zA-Z_]\w*$/.test(name)){
        if(clients.has(name))ambiguous.add(name);
        clients.add(name);
      }
    }
    // A second binding or assignment may change the receiver's type.
    if(clients.has(w)&&(kotlin?word(i+1)===':'&&word(i+2)!=='RestTemplate':
      /^[a-zA-Z_][\w$]*$/.test(word(i-1)??'')&&!['return','RestTemplate','throw'].includes(word(i-1))))ambiguous.add(w);
    if(w!=='.'||word(i+2)!=='(')continue;
    let method=({'getForObject':'GET','getForEntity':'GET','postForObject':'POST','postForEntity':'POST',
      'postForLocation':'POST','put':'PUT','delete':'DELETE','patchForObject':'PATCH'} as Record<string,string>)[word(i+1)];
    if(word(i+1)==='exchange'&&imports.has('org.springframework.http.HttpMethod')&&word(i+4)===','&&
      word(i+5)==='HttpMethod'&&word(i+6)==='.'&&/^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS|TRACE)$/.test(word(i+7))&&
      word(i+8)===',')method=word(i+7);
    if(typeof method!=='string')continue;
    const inline=word(i-1)===')'&&word(i-2)==='('&&word(i-3)==='RestTemplate'&&(kotlin||word(i-4)==='new');
    if(!inline&&(!clients.has(word(i-1))||ambiguous.has(word(i-1))||word(i-2)==='.'&&word(i-3)!=='this'))continue;
    const target=t[i+3]?.literal;
    if(!literalBase(target)||![',',')'].includes(word(i+4))||calls.length>=limit){partial=true;continue}
    calls.push({method,kind:'calls',target,line:t[i+1].line});
  }
  if(depth)return {routes:[],calls:[],partial:true};
  const fluent=springClients(t,imports,kotlin,limit-calls.length);
  return {routes,calls:calls.concat(fluent.calls).sort((a,b)=>a.line-b.line),partial:partial||fluent.partial};
}
