import type {HttpCall,RouteFact} from './http.ts';

type Token={text:string;line:number;literal?:string};
type Binding={kind:'mux'|'client'}|{kind:'request';target:string;method:string;line:number};
const identifier=/^[A-Za-z_]\w*$/;
const methods=new Set(['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS','CONNECT','TRACE']);
const lex=/\s+|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|`[^`]*(?:`|$)|"(?:\\.|[^"\\\n])*(?:"|(?=\n)|$)|'(?:\\.|[^'\\\n])*(?:'|(?=\n)|$)|[\p{L}_][\p{L}\p{N}_]*|:=|[^\s]/gu;

function tokenize(source:string){
  const tokens:Token[]=[];
  let line=1;
  for(const [text] of source.matchAll(lex)){
    const start=line;
    for(const ch of text)if(ch==='\n')line++;
    if(/^\s|^\/\/|^\/\*/.test(text))continue;
    if(/^["'`]/.test(text)){
      const literal=text[0]!=="'"&&text.length>1&&text.at(-1)===text[0]&&!text.includes('\\')&&line===start?
        text.slice(1,-1):undefined;
      tokens.push({text:'<literal>',literal,line:start});
    }else tokens.push({text,line:start});
  }
  return tokens;
}

function standardImport(tokens:Token[]){
  const names=new Set<string>();
  const declared=new Set<number>();
  for(let i=0;i<tokens.length;i++){
    if(tokens[i].text!=='import')continue;
    const group=tokens[i+1]?.text==='(';
    let j=i+(group?2:1);
    while(j<tokens.length&&tokens[j].text!==')'){
      if(tokens[j].text===';'){j++;continue}
      const alias=tokens[j].text==='<literal>'?undefined:j++;
      const path=tokens[j++];
      if(path?.text!=='<literal>')break;
      if(path.literal==='net/http'){
        const name=alias===undefined?'http':tokens[alias].text;
        if(name==='_'||!identifier.test(name))return;
        names.add(name);
        if(alias!==undefined)declared.add(alias);
      }
      if(!group)break;
    }
  }
  if(names.size!==1)return;
  const [name]=names;
  // A package name in a valid Go expression is a selector. A parameter or
  // local binding with the same name makes unqualified inference ambiguous.
  if(tokens.some((token,i)=>token.text===name&&!declared.has(i)&&tokens[i+1]?.text!=='.'))return;
  return name;
}

function argumentsOf(tokens:Token[],open:number){
  if(tokens[open]?.text!=='(')return;
  const args:Token[][]=[];
  let start=open+1,depth=0;
  for(let i=start;i<Math.min(tokens.length,open+160);i++){
    const word=tokens[i].text;
    if(word===')'&&depth===0){
      if(start<i)args.push(tokens.slice(start,i));
      return {args,end:i};
    }
    if(word===','&&depth===0){
      args.push(tokens.slice(start,i));start=i+1;
    }else if(['(','[','{'].includes(word))depth++;
    else if([')',']','}'].includes(word))depth--;
    if(depth<0)return;
  }
}
const literal=(arg?:Token[])=>arg?.length===1?arg[0].literal:undefined;
function methodValue(arg:Token[],alias:string){
  const value=literal(arg);
  if(value!==undefined)return methods.has(value)?value:undefined;
  if(arg.length===3&&arg[0].text===alias&&arg[1].text==='.'&&/^Method[A-Z][a-z]+$/.test(arg[2].text)){
    const method=arg[2].text.slice(6).toUpperCase();
    if(methods.has(method))return method;
  }
}
function urlOf(arg:Token[]){
  const raw=literal(arg);
  if(!raw||raw.length>180||!/^https?:\/\/[^\s]+$/.test(raw))return;
  try{
    const url=new URL(raw);
    if(!url.username&&!url.password)return raw;
  }catch{/* Invalid literals stay unresolved. */}
}

export function goHttpFacts(lines:string[],limit:number){
  const calls:HttpCall[]=[],routes:RouteFact[]=[];
  const tokens=tokenize(lines.join('\n'));
  if(tokens.length>8192)return {calls,routes,partial:true};
  const alias=standardImport(tokens);
  let partial=false;
  if(!alias)return {calls,routes,partial};

  const scopes:Map<string,Binding>[]=[new Map()];
  function binding(name:string){
    for(let i=scopes.length-1;i>=0;i--)if(scopes[i].has(name))return scopes[i];
  }
  const at=(i:number)=>tokens[i]?.text;
  const statementStart=(i:number)=>i===0||tokens[i-1].line<tokens[i].line||['{',';'].includes(at(i-1));
  const statementEnd=(i:number)=>!tokens[i+1]||tokens[i+1].line>tokens[i].line||['}',';'].includes(at(i+1));
  function lhs(receiver:number,request:boolean){
    const assign=receiver-1;
    if(at(assign)!==':='&&!(at(assign)==='='&&at(assign-2)==='var'&&!request))return;
    const first=request?assign-3:assign-1;
    if(!tokens[first]||!identifier.test(at(first))||at(first)==='_'||!(statementStart(first)||at(first-1)==='var'&&statementStart(first-1)))return;
    if(request&&(at(first+1)!==','||!identifier.test(at(first+2))))return;
    return at(first);
  }
  const admittedUses=new Set<number>();
  function call(method:string,target:string,line:number,constructionLine?:number){
    if(calls.length===limit){partial=true;return}
    calls.push({kind:'calls',method,target,line,...(constructionLine!==undefined&&{constructionLine})});
  }
  for(const [i,token] of tokens.entries()){
    const name=token.text;
    if(name==='{'){
      if(scopes.length>=64){partial=true;break}
      scopes.push(new Map());continue;
    }
    if(name==='}'){if(scopes.length>1)scopes.pop();continue}
    if(!identifier.test(name)||at(i-1)==='.')continue;
    const local=binding(name),value=local?.get(name);
    const packageRef=name===alias;
    if(!packageRef&&!value)continue;
    if(at(i+1)!=='.'){
      // Discard a request after passing it elsewhere, reassigning it, taking
      // its address, etc. Keep shadows from reusing the previous identity.
      if(!admittedUses.has(i))local?.delete(name);
      continue;
    }
    let member=at(i+2),open=i+3;
    const defaultClient=packageRef&&member==='DefaultClient'&&at(i+3)==='.';
    const defaultMux=packageRef&&member==='DefaultServeMux'&&at(i+3)==='.';
    if(defaultClient||defaultMux){member=at(i+4);open=i+5}
    if(value?.kind==='request'){local?.delete(name);continue}
    if(value?.kind==='client'&&member==='Transport'){local?.delete(name);continue}
    if(packageRef&&!defaultClient&&!defaultMux){
      if((member==='DefaultClient'||member==='DefaultServeMux')&&statementEnd(i+2)){
        const assigned=lhs(i,false);
        if(assigned)scopes.at(-1)!.set(assigned,{kind:member==='DefaultClient'?'client':'mux'});
        continue;
      }
      if(member==='Client'||member==='ServeMux'){
        const kind=member==='Client'?'client':'mux';
        if(at(i-2)==='var'&&identifier.test(at(i-1))&&statementEnd(i+2)){
          scopes.at(-1)!.set(at(i-1),{kind});continue;
        }
        if(at(open)!=='{')continue;
        let close=open+1;
        if(kind==='client'&&at(close)==='Timeout'&&at(close+1)===':'){
          close+=2;
          while(close<tokens.length&&close<open+32&&!['}',',','{'].includes(at(close)))close++;
          if(at(close)===',')close++;
        }
        if(at(close)==='}'&&statementEnd(close)){
          const assigned=lhs(at(i-1)==='&'?i-1:i,false);
          if(assigned)scopes.at(-1)!.set(assigned,{kind});
        }
        continue;
      }
    }
    if((packageRef&&!defaultClient||value?.kind==='mux')&&(member==='Handle'||member==='HandleFunc')){
      // Only the registration prefix is needed. An inline handler can span
      // many lines and contain other calls which get their own citations.
      if(at(open)!=='('||at(open+2)!==','||!tokens[open+3]||!identifier.test(at(open+3))||at(open+3)==='nil')continue;
      const pattern=tokens[open+1].literal;
      const match=pattern&&/^(?:([A-Z]+) )?(\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*)$/.exec(pattern);
      if(!match||match[2].length>160||match[1]&&!methods.has(match[1]))continue;
      if(routes.length===limit)partial=true;
      else routes.push({method:match[1]??'*',path:match[2],line:token.line});
      continue;
    }
    const invocation=argumentsOf(tokens,open);
    if(!invocation)continue;
    const {args,end}=invocation;
    if(packageRef&&!defaultClient&&!defaultMux&&member==='NewServeMux'&&!args.length&&statementEnd(end)){
      const assigned=lhs(i,false);
      if(assigned)scopes.at(-1)!.set(assigned,{kind:'mux'});
    }else if(packageRef&&!defaultClient&&!defaultMux&&(member==='NewRequest'||member==='NewRequestWithContext')&&statementEnd(end)){
      const pos=member==='NewRequest'?0:1;
      if(args.length!==pos+3)continue;
      const assigned=lhs(i,true),method=methodValue(args[pos],alias),target=urlOf(args[pos+1]);
      if(assigned&&method&&target)scopes.at(-1)!.set(assigned,{kind:'request',method,target,line:token.line});
    }else if((defaultClient||value?.kind==='client')&&member==='Do'&&args.length===1&&args[0].length===1){
      const arg=args[0][0],request=binding(arg.text)?.get(arg.text);
      if(request?.kind==='request'){
        call(request.method,request.target,token.line,request.line);
        admittedUses.add(open+1);
      }
    }else if((packageRef&&!defaultMux||value?.kind==='client')&&
      ((member==='Get'||member==='Head')&&args.length===1||member==='Post'&&args.length===3)){
      const target=urlOf(args[0]);
      if(target)call(member.toUpperCase(),target,token.line);
    }
  }
  return {calls,routes,partial};
}
