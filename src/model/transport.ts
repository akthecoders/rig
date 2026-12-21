import {decodeProvider,textField,type Data,isRecord} from '../contracts.ts';
import type {Assignment,Provider,Role} from './routes.ts';

function wav(value:Buffer){
  if(value.length<44||value.length>8388608||value.toString('ascii',0,4)!=='RIFF'||value.toString('ascii',8,12)!=='WAVE')
    throw Error('Invalid WAV response.');
  return value;
}
async function read(response:Response,max:number){
  if(!response.ok||!response.body||Number(response.headers.get('content-length'))>max){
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
  if(/<tool_call|<think|<\||[\u202a-\u202e\u2066-\u2069]/i.test(v))throw Error();
  return {text:v};
};
export type ResponseObserver = {requestId:string; accept:(headers:Headers, bodyModel?:unknown)=>void};

// Only explicit availability failures can hand off an inference request.
// Refusal, authentication, invalid output, cancellation and uncertain timeouts
// must never route around a provider's decision.
export class ProviderUnavailable extends Error {}

// No tool handlers, URL from a model, retries, cookies or redirects. Each
// request receives only the input for the single role explicitly activated.
export async function contact(p:Provider,role:Role|'probe',input:Data,token:string,signal:AbortSignal,r?:Assignment,
  observe?:ResponseObserver):Promise<Data|Buffer>{
  const gateway=p.kind==='gateway',ollama=p.kind==='ollama';
  const headers:Record<string,string>={accept:'application/json'};
  if(token)headers.authorization='Bearer '+token;
  if(observe)headers['Rig-Request-Id']=observe.requestId;
  let path='',body:string|FormData|undefined;
  if(gateway){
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
  try{
    res=await fetch(p.url+path,{method:body?'POST':'GET',signal,body,headers,redirect:'error',credentials:'omit',cache:'no-store'});
  }catch(error){
    signal.throwIfAborted();
    const cause=error instanceof Error?error.cause:undefined;
    if(isRecord(cause)&&['ECONNREFUSED','EHOSTUNREACH','ENETUNREACH','ENOTFOUND','EAI_AGAIN'].includes(cause.code))
      throw new ProviderUnavailable('The provider could not be reached.');
    throw error;
  }
  if([429,502,503,504].includes(res.status)){
    await res.body?.cancel();
    throw new ProviderUnavailable('The provider is unavailable.');
  }
  const bytes=await read(res,role==='speak'?12*1024*1024:1024*1024);
  if(role==='speak'&&!res.headers.get('content-type')?.includes('json')){
    const audio=wav(bytes);
    observe?.accept(res.headers);
    return audio;
  }
  const result=decodeProvider(new TextDecoder('utf8',{fatal:true}).decode(bytes));
  if(result.error)throw Error();
  if(role!=='probe'){
    // A deployment alias can differ from the requested name, but both
    // same-response identity fields must agree about the model that replied.
    const reportedModel=res.headers.get('Rig-Model');
    if(reportedModel!==null&&result.model!==undefined&&reportedModel!==result.model)
      throw Error('Conflicting provider model identity.');
    // Never treat a refusal, tool request or partial answer as usable text.
    const choice=!gateway&&!ollama?result.choices?.[0]:undefined;
    const message=ollama?result.message:choice?.message;
    for(const item of [result,choice,message]){
      if(!item)continue;
      if(item.function_call||item.refusal||item.tool_calls!=null&&
        (!Array.isArray(item.tool_calls)||item.tool_calls.length))throw Error('Unexpected provider action or refusal.');
      if(item.truncated===true||item.status==='incomplete'||item.finish_reason!=null&&item.finish_reason!=='stop')
        throw Error('Incomplete provider reply.');
    }
    if(ollama&&(result.done===false||result.done_reason!=null&&result.done_reason!=='stop'))
      throw Error('Incomplete provider reply.');
    if(role==='code'&&!gateway&&(ollama?result.done!==true:choice?.finish_reason!=='stop'))
      throw Error('Unconfirmed code completion.');
    if(choice&&(result.choices.length!==1||!Array.isArray(result.choices)))
      throw Error('Ambiguous provider reply.');
  }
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
  const message=ollama?result.message:result.choices?.[0]?.message;
  return answer(message?.content,role);
}
