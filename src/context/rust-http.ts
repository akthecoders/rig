import type {HttpCall,RouteFact} from './http.ts';

type Token={word:string;line:number;end:number;literal?:string};
const ident=/^[a-zA-Z_]\w*$/;
const routing=/^axum::routing::(get|post|put|delete|patch|head|options|trace)$/;
const verb=/^(get|post|put|delete|patch|head)$/;
const close=new Map([['(',')'],['[',']'],['{','}']]);

// Retain offsets for quoted arguments, never treat their contents as Rust.
// Record matching delimiters so a skipped argument cannot start another route.
function lex(source:string){
  const tokens:Token[]=[],stack:number[]=[];
  const word=/[\p{L}_][\p{L}\p{M}\p{N}_]*|::/uy,quote=/(?:[bc])?(?:r(#{0,255}))?"/y;
  const character=/'(?:\\(?:x[a-fA-F0-9]{2}|u\{[a-fA-F0-9_]+\}|.)|[^'\\\n])'/uy;
  let i=0,line=1;
  function advance(){if(source[i++]==='\n')line++}
  while(i<source.length){
    if(tokens.length>=8192)return;
    if(/\s/.test(source[i])){advance();continue}
    if(source.startsWith('//',i)){while(i<source.length&&source[i]!=='\n')i++;continue}
    if(source.startsWith('/*',i)){
      let depth=1;i+=2;
      while(depth&&i<source.length){
        if(source.startsWith('/*',i)){depth++;i+=2}
        else if(source.startsWith('*/',i)){depth--;i+=2}
        else advance();
      }
      if(depth)return;
      continue;
    }
    const index=tokens.length,token:Token={word:'<literal>',line,end:index};
    tokens.push(token);
    quote.lastIndex=character.lastIndex=word.lastIndex=i;
    const start=quote.exec(source);
    if(start){
      const raw=start[1]!==undefined,stop='"'+(start[1]??''),from=i+start[0].length;
      i=from;
      while(i<source.length&&!source.startsWith(stop,i)){
        if(!raw&&source[i]==='\\')advance();
        advance();
      }
      if(i>=source.length)return;
      const text=source.slice(from,i);
      if(!/^[bc]/.test(start[0])&&line===token.line&&!text.includes('\\'))token.literal=text;
      i+=stop.length;continue;
    }
    if(character.test(source)){i=character.lastIndex;continue}
    token.word=word.exec(source)?.[0]??source[i];
    i+=token.word.length;
    if(close.has(token.word)){
      if(stack.length>=64)return;
      stack.push(index);
    }else if([')',']','}'].includes(token.word)){
      const open=stack.pop();
      if(open===undefined||close.get(tokens[open].word)!==token.word)return;
      tokens[open].end=index;
    }
  }
  if(!stack.length)return tokens;
}

function path(value?:string){
  return !!value&&value.length<=160&&/^\/(?:[\w.~-]+\/)*[\w.~-]*$/.test(value)&&
    !value.split('/').some(segment=>segment==='.'||segment==='..');
}
function url(value?:string){
  if(!value||value.length>180)return;
  const match=/^https?:\/\/[a-zA-Z0-9.-]+(?::\d{1,5})?(\/.*)?$/.exec(value);
  if(!match||!path(match[1]??'/'))return;
  try{new URL(value);return value}catch{return}
}

export function rustHttpFacts(source:string,limit:number){
  const routes:RouteFact[]=[],calls:HttpCall[]=[];
  if(source.length>48000)return {routes,calls,partial:true};
  if(!source.includes('reqwest')&&!source.includes('axum'))return {routes,calls,partial:false};
  const parsed=lex(source.replace(/\r\n?/g,'\n'));
  if(!parsed)return {routes,calls,partial:true};
  const tokens=parsed;
  const at=(i:number)=>tokens[i]?.word;
  const names=new Map([['axum','axum'],['reqwest','reqwest']]);
  const blocked=new Set<string>(),skip=new Set<number>();
  let depth=0,partial=false;
  // Only unambiguous file-scope imports are bindings. Grouped paths are common
  // in axum. Scoped imports and declarations can shadow an imported identifier.
  for(let i=0;i<tokens.length;i++){
    const w=at(i);
    // The snapshot carries no compiler configuration. An attribute on a
    // function or test module controls the item, not just the attribute.
    if(w==='#'&&(at(i+1)==='['||at(i+1)==='!'&&at(i+2)==='[')){
      const attr=at(i+1)==='['?i+1:i+2;
      const end=tokens[attr].end;
      if(['cfg','cfg_attr','test'].includes(at(attr+1))||at(attr+2)==='::'&&at(attr+3)==='test'){
        partial=true;
        if(attr!==i+1)return {routes:[],calls:[],partial};
        let item=end+1;
        while(at(item)==='#'&&at(item+1)==='[')item=tokens[item+1].end+1;
        if(at(item)==='pub'){
          item++;
          if(at(item)==='(')item=tokens[item].end+1;
        }
        while(['async','unsafe','const'].includes(at(item)))item++;
        // Arbitrary conditional bindings could shadow imports. Withhold
        // inference if a single bounded item cannot safely be isolated.
        if(!['fn','mod'].includes(at(item)))return {routes:[],calls:[],partial};
        let body=item+1;
        while(body<tokens.length&&at(body)!=='{'&&at(body)!==';')body=tokens[body].end+1;
        if(body>=tokens.length)return {routes:[],calls:[],partial};
        const last=tokens[body].end;
        for(;i<=last;i++)skip.add(i);
        i--;continue;
      }
    }
    if(close.has(w)&&(at(i-1)==='!'||at(i-1)==='#'||at(i-3)==='macro_rules'&&at(i-2)==='!')){
      skip.add(i);i=tokens[i].end;continue;
    }
    if(w==='{'&&at(i-2)==='mod'){
      // A child module has its own item namespace. Never inherit its imports
      // into the parent or use parent bindings to interpret its source.
      skip.add(i);i=tokens[i].end;partial=true;continue;
    }
    if(w==='use'&&at(i+1)!=='<'){
      const stack:string[]=[];
      let part='',alias='';
      for(;i<tokens.length;i++){
        skip.add(i);
        const item=at(i);
        if(item==='use')continue;
        if(item==='{'){stack.push(part);part='';continue}
        if(item==='as'&&ident.test(at(i+1))){alias=at(++i);skip.add(i);continue}
        if(![',','}',';'].includes(item)){
          if(!ident.test(item)&&item!=='::'&&item!=='*')return {routes,calls,partial:true};
          part+=item;continue;
        }
        if(part){
          const full=(stack.join('')+part).replace(/^::/,'').replace(/::self$/,'');
          const name=alias||full.split('::').at(-1)!;
          if(name==='*'){blocked.add('*');partial=true}
          else if(depth||names.has(name)&&names.get(name)!==full)blocked.add(name);
          else if(/^(axum|reqwest)(::|$)/.test(full))names.set(name,full);
          else blocked.add(name);
        }
        part=alias='';
        if(item==='}'&&stack.pop()===undefined)return {routes,calls,partial:true};
        if(item===';')break;
      }
      if(stack.length||i>=tokens.length)return {routes,calls,partial:true};
      continue;
    }
    if(w==='{')depth++;
    if(w==='}')depth--;
    if(['let','mut','fn','struct','enum','trait','type','mod','const','static','as','for'].includes(at(i-1))||
       ['(', '[', ','].includes(at(i-1))&&[')',']',',','='].includes(at(i+1))||
       at(i+1)===':'||at(i-1)==='|'||at(i+1)==='|')blocked.add(w);
  }
  function reference(i:number){
    const name=at(i);
    if(!names.has(name)||blocked.has(name)||blocked.has('*')||
       ['.','::','#'].includes(at(i-1)))return;
    let full=names.get(name)!;
    while(at(i+1)==='::'&&ident.test(at(i+2))&&full.length<96){full+='::'+at(i+2);i+=2}
    return {full,open:i+1};
  }
  function constructor(i:number){
    const ref=reference(i);
    if(ref&&at(ref.open)==='('&&at(ref.open+1)===')'&&
       /^(?:axum::Router|reqwest::(?:blocking::)?Client)::new$/.test(ref.full))return ref;
  }
  // A router mounted under an unknown prefix cannot establish a root path.
  // Inline child routers are excluded by the argument depth check below.
  let indirectNest=false;
  for(let i=0;i<tokens.length;i++){
    if(skip.has(i)){i=tokens[i].end;continue}
    if(at(i)==='.'&&['nest','nest_service'].includes(at(i+1))&&at(i+2)==='('){
      partial=true;
      if(at(i+4)!==','||constructor(i+5)?.full!=='axum::Router::new')indirectNest=true;
    }
  }
  function registration(i:number){
    const open=i+1,end=tokens[open].end,literal=tokens[open+1]?.literal;
    if(!literal||!path(literal)||at(open+2)!==',')return false;
    const first=reference(open+3);
    if(!first)return false;
    const verbs:string[]=[];
    let pos=first.open,method=routing.exec(first.full)?.[1];
    while(method&&at(pos)==='('&&tokens[pos].end<end){
      const next=tokens[pos].end+1;
      if(next===pos+2||verbs.includes(method))return false;
      verbs.push(method);
      if(next===end||next+1===end&&at(next)===','){
        for(const name of verbs){
          if(routes.length>=limit)partial=true;
          else routes.push({method:name.toUpperCase(),path:literal,line:tokens[i].line});
        }
        return true;
      }
      if(at(next)!=='.')return false;
      method=routing.exec('axum::routing::'+at(next+1))?.[1];pos=next+2;
    }
    return false;
  }
  function call(i:number,blocking:boolean,direct:boolean){
    const target=url(tokens[i+2]?.literal);
    if(!target||at(i+1)!=='(')return false;
    let next=i+3;
    if(at(next)===',')next++;
    if(at(next++)!==')')return false;
    let sent=i;
    if(!direct){
      while(at(next)==='.'&&/^(?:json|body|form|header|headers|timeout)$/.test(at(next+1))&&at(next+2)==='(')
        next=tokens[next+2].end+1;
      if(at(next)!=='.'||at(next+1)!=='send'||at(next+2)!=='('||at(next+3)!==')')return false;
      sent=next+1;next+=4;
    }
    if(!blocking&&(at(next)!=='.'||at(next+1)!=='await'))return false;
    if(calls.length>=limit)partial=true;
    else calls.push({kind:'calls',target,method:direct?'GET':at(i).toUpperCase(),line:tokens[sent].line,
      ...(tokens[sent].line!==tokens[i].line&&{constructionLine:tokens[i].line})});
    return true;
  }

  const scopes:Map<string,boolean>[]=[new Map()];
  let argumentsDepth=0;
  for(let i=0;i<tokens.length;i++){
    if(skip.has(i)){i=tokens[i].end;continue}
    const w=at(i);
    if(w==='{'){scopes.push(new Map());continue}
    if(w==='}'){
      if(scopes.length===1)return {routes:[],calls:[],partial:true};
      scopes.pop();continue;
    }
    if(w==='('||w==='[')argumentsDepth++;
    if(w===')'||w===']')argumentsDepth--;
    if(!ident.test(w)||at(i-1)==='.'||at(i-1)==='::')continue;
    const local=scopes.findLast(scope=>scope.has(w));
    if(local){
      if(at(i+1)!=='.')local.delete(w);
      else if(verb.test(at(i+2))&&!call(i+2,local.get(w)!,false))partial=true;
      continue;
    }
    const ref=reference(i);
    if(!ref)continue;
    const blocking=ref.full.startsWith('reqwest::blocking::');
    if(/^reqwest::(?:blocking::)?get$/.test(ref.full)){
      if(!call(ref.open-1,blocking,true))partial=true;
      continue;
    }
    if(!constructor(i))continue;
    let pos=ref.open+2;
    if(ref.full==='axum::Router::new'){
      if(argumentsDepth||indirectNest){partial=true;continue}
      while(at(pos)==='.'&&at(pos+2)==='('){
        if(at(pos+1)==='route'&&!registration(pos+1))partial=true;
        else if(!['route','nest','layer','with_state'].includes(at(pos+1)))break;
        pos=tokens[pos+2].end+1;
      }
    }else if(at(pos)==='.'&&verb.test(at(pos+1))){
      if(!call(pos+1,blocking,false))partial=true;
    }else if(at(pos)===';'&&at(i-1)==='='&&at(i-3)==='let'&&ident.test(at(i-2))){
      scopes.at(-1)!.set(at(i-2),blocking);
    }
  }
  return {routes,calls,partial};
}
