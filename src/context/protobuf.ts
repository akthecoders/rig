// Only the selected snapshots participate. Never load an import or run protoc.
type Token={text:string;line:number};
type Shape='unary_unary'|'unary_stream'|'stream_unary'|'stream_stream';
type MessageType={name:string;line:number;stream:boolean};
export type Rpc={path:string;line:number;input:MessageType;output:MessageType;shape:Shape};
type Declaration={kind:'message'|'enum'|'service';name:string;line:number;rpcs:Rpc[]};
export type ProtoSchema={packageName:string;packageLine?:number;declarations:Declaration[]};
type ProtoImport={kind:'imports';protoImport:true;target:string;line:number};
type Parsed={proto?:ProtoSchema;references:ProtoImport[];partial:boolean};
const identifier=/^[A-Za-z_]\w*$/;
const lex=/\s+|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|[a-zA-Z_]\w*|\S/g;

export function protobufFacts(source:string,limit:number):Parsed{
  const incomplete:Parsed={references:[],partial:true};
  const tokens:Token[]=[];
  let line=1;
  for(const [text] of source.matchAll(lex)){
    const start=line;
    for(const c of text)if(c==='\n')line++;
    if(text.startsWith('/*')&&(text.length<4||!text.endsWith('*/'))||text==='"'||text==="'")return incomplete;
    if(/^\s|^\/\/|^\/\*/.test(text))continue;
    if(tokens.length===8192)return incomplete;
    tokens.push({text,line:start});
  }
  const proto:ProtoSchema={packageName:'',declarations:[]};
  const references:ProtoImport[]=[];
  let cursor=0,count=0;
  const at=()=>tokens[cursor]?.text;
  function eat(word:string){
    if(at()!==word)return false;
    cursor++;
    return true;
  }
  function name(){
    if(identifier.test(at()??''))return tokens[cursor++].text;
  }
  function qualified(){
    let value=name();
    if(!value)return;
    while(eat('.')){
      const next=name();
      if(!next)return;
      value+='.'+next;
    }
    if(value.length<=160)return value;
  }
  // Skip message/enum bodies, custom options and RPC annotations as balanced
  // units. In particular, nested declarations never become top-level types.
  function skip(end:'}'|';'){
    let depth=0;
    while(cursor<tokens.length){
      const word=tokens[cursor++].text;
      if(depth===0&&word===end)return true;
      if(word==='{')depth++;
      if(word==='}'&&--depth<0)return false;
      if(depth>64)return false;
    }
    return false;
  }
  function messageType():MessageType|undefined{
    if(!eat('('))return;
    const stream=eat('stream'),line=tokens[cursor]?.line;
    const absolute=eat('.'),type=qualified();
    if(type&&eat(')'))return {name:(absolute?'.':'')+type,line,stream};
  }
  while(cursor<tokens.length){
    const line=tokens[cursor].line;
    if(eat(';'))continue;
    if(eat('syntax')||eat('edition')||eat('option')){
      if(!skip(';'))return incomplete;
      continue;
    }
    if(eat('package')){
      const value=qualified();
      if(!value||!eat(';')||proto.packageName||proto.declarations.length)return incomplete;
      proto.packageName=value;
      proto.packageLine=line;
      continue;
    }
    if(eat('import')){
      if(!eat('public'))eat('weak');
      const literal=tokens[cursor++]?.text;
      if(!literal||!eat(';')||!/^["']/.test(literal))return incomplete;
      const target=literal.slice(1,-1);
      if(target.length>300||!/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.proto$/.test(target)||references.length>=limit)return incomplete;
      references.push({kind:'imports',protoImport:true,target,line});
      continue;
    }
    const kind=at();
    if(kind!=='message'&&kind!=='enum'&&kind!=='service')return incomplete;
    cursor++;
    const local=name();
    if(!local||!eat('{')||++count>limit)return incomplete;
    const full=proto.packageName?proto.packageName+'.'+local:local;
    if(full.length>160)return incomplete;
    const rpcs:Rpc[]=[];
    proto.declarations.push({kind,name:full,line,rpcs});
    if(kind!=='service'){
      if(!skip('}'))return incomplete;
      continue;
    }
    while(!eat('}')){
      if(eat(';'))continue;
      if(eat('option')){
        if(!skip(';'))return incomplete;
        continue;
      }
      const line=tokens[cursor]?.line;
      if(!eat('rpc')||++count>limit)return incomplete;
      const method=name(),input=messageType();
      if(!method||!input||!eat('returns'))return incomplete;
      const output=messageType(),path='/'+full+'/'+method;
      if(!output||path.length>180||!eat(';')&&!(eat('{')&&skip('}')))return incomplete;
      const shape:Shape=input.stream?(output.stream?'stream_stream':'stream_unary'):
        (output.stream?'unary_stream':'unary_unary');
      rpcs.push({path,line,input,output,shape});
    }
  }
  return {proto,references,partial:false};
}

type GrpcCall={target:string;kind:'calls';grpc:Shape|'any';line:number;constructionLine?:number};
const nodeShapes=new Map<string,Shape>([
  ['makeUnaryRequest','unary_unary'],['makeClientStreamRequest','stream_unary'],
  ['makeServerStreamRequest','unary_stream'],['makeBidiStreamRequest','stream_stream']
]);
const nodeCall=/(?<![\w$.])(?:grpcClient|[\w$]+\.(make(?:Unary|ClientStream|ServerStream|BidiStream)Request))\s*\(\s*/g;
const pythonCall=/(?<![\w.])channel\.((?:unary|stream)_(?:unary|stream))\s*\(\s*/g;
const methodPath=/^(["'])(\/[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*\/[A-Za-z_]\w*)\1\s*(?=[,)])/;

// Match only the literal first argument. Generated Python stubs commonly
// wrap the RPC path onto a separate line. Reuse the HTTP lexer for comments,
// docstrings and templates instead of scanning strings for embedded calls.
export function grpcCalls(lines:string[],positions:Uint8Array[],python:boolean,limit:number){
  const calls:GrpcCall[]=[];
  for(const [i,raw] of lines.entries()){
    const line=raw.trimStart();
    for(const match of line.matchAll(python?pythonCall:nodeCall)){
      if(!positions[i][match.index])continue;
      const tail=line.slice(match.index+match[0].length);
      const path=methodPath.exec(tail||lines[i+1]?.trimStart()||'')?.[2];
      if(!path||path.length>180)continue;
      if(calls.length===limit)return {calls,partial:true};
      const grpc=python?match[1] as Shape:nodeShapes.get(match[1])??'any';
      calls.push({target:path,kind:'calls',grpc,line:i+1,...(!tail&&{constructionLine:i+2})});
    }
  }
  return {calls,partial:false};
}
