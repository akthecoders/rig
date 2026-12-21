import {embeddingReply} from './embedding.ts';
import {decodeProvider,textField,type Data,isRecord} from '../contracts.ts';
import type {Assignment,Provider,Role} from './routes.ts';

function wav(value:Buffer){
  if(value.length<44||value.length>8388608||value.toString('ascii',0,4)!=='RIFF'||value.toString('ascii',8,12)!=='WAVE')
    throw Error('Invalid WAV response.');
  return value;
}
async function read(response:Response,max:number,availability=false){
  if((!availability&&!response.ok)||!response.body||Number(response.headers.get('content-length'))>max){
    await response.body?.cancel();throw Error();
  }
  const parts:Buffer[]=[];
  let size=0;
  for await(const part of response.body){
    size+=part.length;
    if(size>max)throw Error();
    parts.push(Buffer.from(part));
  }
  return Buffer.concat(parts);
}
const answer=(text:unknown,role:Role|'probe')=>{
  const v=textField(text,role==='code'||role==='video'||role==='image'?12000:role==='transcribe'?4000:1600);
  if(/<\/?(?:tool_call|think)|<\||[\u202a-\u202e\u2066-\u2069]/i.test(v))throw Error();
  return {text:v};
};

// Inspect the bounded JSON tree from decodeProvider, including sidecar
// wrappers a provider may append to an otherwise usable completion. Never
// decode strings here: a control suggestion or example can itself be JSON.
const hasCalls=(value:unknown)=>value!=null&&(!Array.isArray(value)||value.length>0);
function rejectProviderActions(value:unknown):void{
  if(Array.isArray(value)){
    for(const child of value)rejectProviderActions(child);
  }else if(isRecord(value)){
    if(value.function_call!=null||value.tool_call!=null||hasCalls(value.tool_calls)||
      value.action!=null||hasCalls(value.actions)||value.required_action!=null||
      value.refusal&&hasCalls(value.refusal)||value.status==='requires_action'||value.role==='tool'||
      ['tool_call','tool_use','function_call','refusal'].includes(value.type))
      throw Error('Unexpected provider action or refusal.');
    for(const child of Object.values(value))rejectProviderActions(child);
  }
}

// All requests are non-streaming. A prefix is not a usable answer, even for
// a read-only question. The gateway and audio APIs have no chat envelope.
export function requireCompletion(result:Data,format:'compatible'|'ollama'|'plain'){
  if(!isRecord(result)||result.error)throw Error('Invalid provider reply.');
  rejectProviderActions(result);
  let choice:Data|undefined,message:Data|undefined;
  if(format==='compatible'){
    if(!Array.isArray(result.choices)||result.choices.length!==1||!isRecord(result.choices[0])||
      result.choices[0].finish_reason!=='stop')throw Error('Expected one completed reply.');
    choice=result.choices[0];
  }
  if(format==='ollama'&&result.done!==true)throw Error('Incomplete provider reply.');
  if(format!=='plain'){
    const reply=choice?choice.message:result.message;
    if(!isRecord(reply)||reply.role!==undefined&&reply.role!=='assistant')throw Error('Expected an assistant reply.');
    message=reply;
  }
  for(const item of [result,choice,message]){
    if(!item)continue;
    // An empty refusal token list in logprobs is telemetry. A refusal field
    // on the reply itself still has to pass the original envelope check.
    if(item.refusal)throw Error('Unexpected provider action or refusal.');
    // Each format has one answer slot. Extra choices, parallel messages or
    // deltas would otherwise be ignored when accepting the primary text.
    if(item.choices!=null&&(item!==result||format!=='compatible')||
      item.message!=null&&item!==(format==='ollama'?result:choice)||
      item.content!=null&&(item!==message||typeof item.content!=='string')||
      item.text!=null&&(item!==result||format!=='plain'||typeof item.text!=='string')||
      item.data!=null&&(item!==result||format!=='plain'||item.text!=null||typeof item.data!=='string')||
      item.delta!=null||item.messages!=null||item.output!=null||item.output_text!=null||item.response!=null)
      throw Error('Unexpected provider reply envelope.');
    if(item.truncated!=null&&item.truncated!==false||item.done!=null&&item.done!==true||
      item.status!=null&&!['complete','completed','success','ok','done','succeeded'].includes(item.status)||
      item.done_reason!=null&&item.done_reason!=='stop'||item.finish_reason!=null&&item.finish_reason!=='stop')
      throw Error('Incomplete provider reply.');
  }
  return message;
}

// Local monotonic marks for one attempt only. No provider-reported timing.
export type TransportTiming={sent?:number;headers?:number;body?:number};
export type ResponseObserver = {
  requestId?:string;
  timing?:TransportTiming;
  checkHeaders?:(headers:Headers,modelMayFollow:boolean)=>void;
  accept:(headers:Headers, bodyModel?:unknown)=>void;
  availability?:(headers:Headers)=>void;
};

// Only explicit availability failures can hand off an inference request.
// Refusal, authentication, invalid output, cancellation and uncertain timeouts
// must never route around a provider's decision.
export class ProviderUnavailable extends Error {}
export class ProviderIdentityError extends Error {}

// An availability status may accompany a refusal, an authorization challenge
// or even a partial completion. Only accept unambiguous availability details.
// No free-form message or unknown field can override a provider decision.
const unavailable=new Set([
  'busy','server busy','model busy','unavailable','service unavailable','server unavailable','model unavailable',
  'temporarily unavailable','service temporarily unavailable','overloaded','overloaded error','server overloaded',
  'model overloaded','too many requests','rate limit','rate limited','rate limit error','rate limit exceeded',
  'rate limit reached','bad gateway','gateway timeout','gateway time out','upstream timeout','upstream unavailable',
  'resource exhausted','capacity exceeded','at capacity'
]);
function availabilityOnly(data:Data,status:number,nested=false):boolean{
  let matched=false;
  for(const [key,value] of Object.entries(data)){
    if(key==='error'&&!nested&&isRecord(value)){
      if(!availabilityOnly(value,status,true))return false;
      matched=true;
      continue;
    }
    if(key==='param'&&value===null)continue;
    if(key==='code'||key==='status'||key==='statusCode'){
      if(value===null)continue;
      if(value===status||value===String(status)){matched=true;continue}
    }else if(!['type','title','message','detail'].includes(key)&&(key!=='error'||nested))return false;
    if(typeof value!=='string'||value.length>256)return false;
    const label=value.toLowerCase().trim().replace(/[._ -]+/g,' ').trim();
    if(key==='type'&&['error','server error','requests','tokens'].includes(label))continue;
    if(!unavailable.has(label))return false;
    matched=true;
  }
  return matched;
}

async function confirmUnavailable(response:Response,signal:AbortSignal,timing?:TransportTiming):Promise<never>{
  try{
    if(response.headers.has('www-authenticate')||response.headers.has('proxy-authenticate')){
      await response.body?.cancel();
      throw Error();
    }
    // Read through the same abortable fetch, including streamed errors.
    const bytes=!response.body&&Number(response.headers.get('content-length'))===0?
      Buffer.alloc(0):await read(response,16*1024,true);
    if(timing)timing.body=performance.now();
    signal.throwIfAborted();
    if(bytes.length){
      const text=new TextDecoder('utf8',{fatal:true}).decode(bytes);
      const type=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      const json=type?.endsWith('/json')||type?.endsWith('+json')||text.trimStart().startsWith('{');
      if(!json&&type&&type!=='text/plain')throw Error();
      const error=json?decodeProvider(text):{message:text};
      if(!availabilityOnly(error,response.status))throw Error();
    }
  }catch{
    signal.throwIfAborted();
    throw Error('The provider did not confirm availability failure.');
  }
  throw new ProviderUnavailable('The provider is unavailable.');
}

// No tool handlers, URL from a model, retries, cookies or redirects. Each
// request receives only the input for the single role explicitly activated.
export async function contact(p:Provider,role:Role|'probe',input:Data,token:string,signal:AbortSignal,r?:Assignment,
  observe?:ResponseObserver):Promise<Data|Buffer>{
  const gateway=p.kind==='gateway',ollama=p.kind==='ollama';
  const headers:Record<string,string>={accept:'application/json'};
  if(token)headers.authorization='Bearer '+token;
  if(observe?.requestId)headers['Rig-Request-Id']=observe.requestId;
  let path='',body:string|FormData|undefined;
  if(role==='embed'){
    if(!r||Object.keys(input).length!==1||!Array.isArray(input.texts)||!input.texts.length||input.texts.length>13||
      input.texts.some((text:unknown)=>typeof text!=='string'||!text.trim()||text.length>800))throw Error();
    path=gateway?'':ollama?'/api/embed':'/embeddings';
    body=JSON.stringify(gateway?{version:1,task:'embed',model:r.model,input:{texts:input.texts}}:
      {model:r.model,input:input.texts,...(ollama?{truncate:false}:{encoding_format:'float'})});
  }else if(gateway){
    const {coordinatedSlots:_,...payload}=input;
    body=JSON.stringify({version:1,task:role,model:r?.model,voice:r?.voice,input:payload});
  }else if(role==='probe'){
    path=ollama?'/api/tags':'/models';
  }else if(role==='speak'){
    path='/audio/speech';
    body=JSON.stringify({model:r?.model,voice:r?.voice||'alloy',input:input.text,response_format:'wav'});
  }else if(role==='transcribe'){
    path='/audio/transcriptions';
    body=new FormData();
    body.append('file',new Blob([Uint8Array.from(Buffer.from(input.data,'base64'))],{type:'audio/wav'}),'input.wav');
    body.append('model',r!.model);
  }else{
    path=ollama?'/api/chat':'/chat/completions';
    const photo=role==='image',prompt=input.text;
    const content=photo&&!ollama?[{type:'text',text:prompt},{type:'image_url',image_url:{url:'data:'+input.mime+';base64,'+input.data}}]:prompt;
    const messages=[{role:'system',content:input.system||'Respond to the user. No tool use or claims of action.'},
      ...(input.history??[]),{role:'user',content,...(photo&&ollama?{images:[input.data]}:{})}];
    const slots=role==='code'&&ollama?input.coordinatedSlots:undefined;
    // Constrain only the coordinated Ollama request. The daemon still verifies
    // exact slot coverage, content and basis before returning a diff.
    const format=slots?{type:'object',additionalProperties:false,required:['edits'],properties:{
      edits:{type:'array',minItems:slots,maxItems:slots,items:{type:'object',additionalProperties:false,
        required:['slot','text'],properties:{slot:{type:'integer',minimum:1,maximum:slots},text:{type:'string'}}}}
    }}:undefined;
    body=JSON.stringify({model:r?.model,messages,stream:false,...(ollama?{think:false,format,
      options:{num_predict:role==='code'?2048:512,...(slots?{temperature:0}:{})}}:{})});
  }
  if(typeof body==='string')headers['content-type']='application/json';
  if(role==='speak')headers.accept='audio/wav, application/json';
  let res:Response;
  const timing=observe?.timing;
  try{
    if(timing)timing.sent=performance.now();
    res=await fetch(p.url+path,{method:body?'POST':'GET',signal,body,headers,redirect:'error',credentials:'omit',cache:'no-store'});
  }catch(error){
    signal.throwIfAborted();
    const cause=error instanceof Error?error.cause:undefined;
    if(isRecord(cause)&&['ECONNREFUSED','EHOSTUNREACH','ENETUNREACH','ENOTFOUND','EAI_AGAIN'].includes(cause.code))
      throw new ProviderUnavailable('The provider could not be reached.');
    throw error;
  }
  if(timing)timing.headers=performance.now();
  const availability=[429,502,503,504].includes(res.status);
  const binaryAudio=role==='speak'&&!res.headers.get('content-type')?.includes('json');
  try{
    // Reject a definitive mismatch before buffering a potentially stalled
    // response. A JSON reply can still identify its model in the body.
    // A partial response may still contain syntactically valid JSON or WAV.
    // It proves neither completion nor unavailability of the reviewed route.
    if(res.headers.has('content-range')||res.ok&&res.status!==200)
      throw Error('Incomplete provider response.');
    if(availability)observe?.availability?.(res.headers);
    else if(res.ok)observe?.checkHeaders?.(res.headers,!binaryAudio);
  }catch(error){
    // A cancellation failure must not change the rejection or trigger a retry.
    void res.body?.cancel().catch(()=>{});
    throw error;
  }
  if(availability)return confirmUnavailable(res,signal,timing);
  const bytes=await read(res,role==='speak'?12*1024*1024:1024*1024);
  if(timing)timing.body=performance.now();
  if(binaryAudio){
    const audio=wav(bytes);
    observe?.accept(res.headers);
    return audio;
  }
  const result=decodeProvider(new TextDecoder('utf8',{fatal:true}).decode(bytes));
  let message:Data|undefined;
  if(role!=='probe'){
    // A deployment alias can differ from the requested name, but both
    // same-response identity fields must agree about the model that replied.
    const reportedModel=res.headers.get('Rig-Model');
    if(reportedModel!==null&&result.model!==undefined&&reportedModel!==result.model)
      throw new ProviderIdentityError('Conflicting provider model identity.');
    if(role==='embed'){
      const batch=embeddingReply(result,p.kind,input.texts.length);
      observe?.accept(res.headers,result.model);
      return batch;
    }
    message=requireCompletion(result,gateway||role==='speak'||role==='transcribe'?'plain':ollama?'ollama':'compatible');
  }else if(result.error)throw Error();
  observe?.accept(res.headers,result.model);
  if(role==='probe'){
    const list=ollama||gateway?result.models:result.data;
    if(!Array.isArray(list))throw Error();
    const models=list.slice(0,256).map((item:unknown)=>textField(isRecord(item)?item.id??item.name??item.model:item,160));
    return {models,message:'Reached provider. Test each assigned capability separately.'};
  }
  if(role==='speak'){
    if(typeof result.data!=='string'||result.data.length>11200000)throw Error();
    return wav(Buffer.from(result.data,'base64'));
  }
  if(role==='transcribe'||gateway)return answer(result.text,role);
  return answer(message?.content,role);
}
