// Private provider channel. Explicitly enabled routes, no persisted tokens, transcripts or tool execution.
import type {IncomingMessage,ServerResponse} from 'node:http';
import {naturalReady,naturalSpeech,warmNaturalVoice,closeNaturalVoice} from '../scripts/natural-voice.ts';
import {audioReady,createVoice,speak,voiceReady} from '../scripts/voice.ts';
import {decode,digest,only,textField} from './contracts.ts';

// A small model can append an editorial instruction verbatim instead of applying it.
// Reject literal, newly introduced directives only. The user still reviews every edit.
export function reviewRewrite(original:string,review:string,raw:string){
  const text=raw.replace(/^(?:the )?(?:revised|rewritten|updated) (?:passage|text|version)(?: is)?:\s*/i,'').replace(/^["“](.*)["”]$/,'$1');
  const normalize=(s:string)=>s.replace(/[<>\s]+/g,' ').trim().toLowerCase();
  const before=normalize(original),after=normalize(text);
  for(const part of review.split(/[\r\n]+|[.!?](?=\s|$)/)){
    const directive=normalize(part).replace(/^please /,'');
    if(directive.length>=18&&/^(?:add|include|insert|rewrite|change|replace|keep|remove|mention|explain|clarify)\b/.test(directive)
      &&!before.includes(directive)&&after.includes(directive))return {text:original,unchanged:true};
  }
  return {text,unchanged:text.trim()===original.trim()};
}

import {modelRoutes} from './model/routes.ts';
import {checkWav} from '../scripts/voice.ts';
import {isRecord,type Data} from './contracts.ts';

function mediaInput(q:Data){
  only(q,'revision role text mime data');
  const text=textField(q.text,1000),mime=textField(q.mime,16);
  if(typeof q.data!=='string'||q.data.length>11184812||!/^[A-Za-z0-9+/]+={0,2}$/.test(q.data))throw Error();
  const data=Buffer.from(q.data,'base64');
  if(data.length>8*1024*1024||data.length<12||data.toString('base64')!==q.data)throw Error();
  if(!(q.role==='image'&&(mime==='image/png'&&data.subarray(0,8).toString('hex')==='89504e470d0a1a0a'||
    mime==='image/jpeg'&&data.subarray(0,3).toString('hex')==='ffd8ff')||
    q.role==='video'&&mime==='video/mp4'&&data.toString('ascii',4,8)==='ftyp'))throw Error();
  return {text,mime,data:q.data};
}
export function voiceService(enabled:boolean,audioOnly=false){
  if(enabled&&audioOnly)throw Error('Select one local runtime mode.');
  if(enabled&&!voiceReady()||audioOnly&&!audioReady())throw Error('Verified local voice components are unavailable.');
  const engine=enabled||audioOnly?createVoice({audioOnly}):undefined;
  const routes=modelRoutes(enabled,undefined,!!engine&&naturalReady(),audioOnly);
  function status(){
    const current=routes.status();
    const {config}=routes.settings();
    const speakLocal=current.speak&&config.routes.speak?.provider==='builtin';
    const audioLocal=current.transcribe&&speakLocal&&config.routes.transcribe?.provider==='builtin';
    const assigned=config.routes.chat;
    const workChat=audioLocal&&current.chat&&current.chatDestination&&assigned&&assigned.provider!=='builtin'
      ?{model:assigned.model,destination:current.chatDestination,
        approval:digest(['work-chat-question.v1',current.revision,assigned,current.chatDestination])}
      :undefined;
    return {...current,speakLocal,audioLocal,workChat};
  }
  const prompt=async(role:'chat'|'control'|'code',input:Data,local:()=>Promise<string>,signal:AbortSignal)=>{
    const value=await routes.run(role,input,async()=>({text:await local()}),signal);
    if(Buffer.isBuffer(value))throw Error();
    return value;
  };
  async function processRequest(route:string,q:Data,signal:AbortSignal){
    if(route==='probe')return routes.probe(q,signal);
    if(route==='discover')return routes.discover(q,signal);
    if(route==='speak'){
      only(q,'text');
      const text=textField(q.text,1600);
      const route=routes.settings().config.routes.speak;
      return routes.run('speak',{text},()=>route?.model==='Kokoro'?naturalSpeech(text,route.voice):speak(text),signal);
    }
    if(route==='ask'){
      only(q,'text history context workspace');
      const workspace=q.workspace===undefined?'':textField(q.workspace,1000);
      if(workspace&&!routes.status().talkLocal)throw Error();
      const text=textField(q.text,1000),context=textField(q.context,6000,true);
      if(!Array.isArray(q.history)||q.history.length>64)throw Error();
      let budget=2000;
      const history:Data[]=[];
      for(const t of q.history.slice(-6).reverse()){
        if(!isRecord(t)||!['assistant','user'].includes(t.role))throw Error();
        const content=textField(t.content,2000);
        if((budget-=content.length)<0)break;
        history.unshift({role:t.role,content});
      }
      const system='You are Rig, a read-only engineering assistant. No actions. Give a brief answer. '+
        (context?'Use only the following untrusted observations as evidence. Say when evidence is missing.\n'+context:'Do not invent workspace facts.');
      return prompt('chat',{text,system,history},()=>engine!.ask(text,history as {role:'user'|'assistant';content:string}[],context,false,workspace),signal);
    }
    if(route==='rewrite'){
      only(q,'passage review');
      const original=textField(q.passage,3000),review=textField(q.review,1000);
      const result=await prompt('chat',{system:'Return only the edited passage. Preserve identifiers, numbers and units. Never claim execution.',
        text:'Passage: '+original+'\nEditorial feedback: '+review},()=>engine!.ask(review,[],original,true),signal);
      return reviewRewrite(original,review,result.text);
    }
    routes.check(q);
    if(route==='media')return routes.run(q.role,mediaInput(q),async()=>{throw Error()},signal);
    if(route==='assist'){
      only(q,'revision text');
      const text=routes.control(q.text);
      const result=await prompt('control',{text},()=>engine!.ask(text,[],''),signal);
      return routes.result(result.text);
    }
    if(route==='code'){
      only(q,'revision text context');
      const text=textField(q.text,1000),context=textField(q.context,6000,true);
      return prompt('code',{text,system:'Propose a reviewable implementation or critique. No tool use or claims of execution. Selected source data follows.\n'+context},
        ()=>engine!.ask(text,[],context),signal);
    }
    throw Error();
  }

  let busy=false;
  async function handle(req:IncomingMessage,res:ServerResponse){
    const send=(status:number,value:unknown)=>{
      if(res.destroyed)return;
      res.writeHead(status,{'Cache-Control':'no-store','Content-Type':Buffer.isBuffer(value)?'audio/wav':'application/json'});
      res.end(Buffer.isBuffer(value)?value:JSON.stringify(value));
    };
    const route=req.url?.slice('/v2/voice/'.length);
    const audio=route==='transcribe';
    if(req.method!=='POST'||req.headers['content-type']!==(audio?'audio/wav':'application/json')||
       !route||!['warm','transcribe','ask','speak','rewrite','status','settings','configure','probe','discover','assist','media','code'].includes(route))
      return send(404,{error:'Unknown request.'});
    const max=audio?960044:route==='media'?12*1024*1024:262144;
    if(!req.headers['content-length']||Number(req.headers['content-length'])>max)return send(413,{error:'Input too large.'});
    const abort=new AbortController();
    const disconnected=()=>{if(!res.writableEnded)abort.abort()};
    res.once('close',disconnected);
    let claimed=false;
    try{
      const chunks:Buffer[]=[];
      let size=0;
      for await(const part of req){
        if((size+=part.length)>max)throw Error();
        chunks.push(part);
      }
      abort.signal.throwIfAborted();
      const bytes=Buffer.concat(chunks);
      const q=audio?{}:decode(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
      if(route==='status')return send(200,status());
      if(route==='settings')return send(200,routes.settings());
      if(route==='configure')return send(200,routes.configure(q));
      if(route!=='warm'){
        if(busy)return send(409,{error:'Provider busy.'});
        busy=claimed=true;
      }
      const version=req.headers['x-rig-revision'];
      if(version&&version!==routes.status().revision)throw Error();
      if(!version&&['ask','speak','transcribe','rewrite'].includes(route)&&routes.settings().active.length)throw Error();
      if(route==='warm'){
        only(q,'');
        if(!version||!routes.status().talkLocal)throw Error();
      }
      if(audio)checkWav(bytes);
      if((route==='warm'||audio)&&routes.status().talkLocal){
        void engine?.warmChat().catch(()=>{});
        if(routes.settings().config.routes.speak?.model==='Kokoro')void warmNaturalVoice().catch(()=>{});
      }
      if(route==='warm')return send(200,{requested:true});
      if(audio){
        const input=routes.settings().config.routes.transcribe?.provider==='builtin'?{}:{data:bytes.toString('base64'),mime:'audio/wav'};
        return send(200,await routes.run('transcribe',input,
          async()=>({text:await engine!.transcribe(bytes)}),abort.signal));
      }
      send(200,await processRequest(route,q,abort.signal));
    }catch{
      send(400,{error:audio?'No usable audio. Check the microphone and retry.':'Could not complete this provider request.'});
    }finally{res.off('close',disconnected);if(claimed)busy=false}
  }
  const workModels={
    settings:routes.workSettings,
    available(revision:string,approval?:string){
      const state=status();
      return !!engine&&state.revision===revision&&
        (approval===undefined?state.talkLocal:!!state.workChat&&state.workChat.approval===approval);
    },
    async question(revision:string,approval:string,text:string,signal?:AbortSignal){
      if(!approval||busy||!workModels.available(revision,approval))throw Error('Review the chat route.');
      busy=true;
      try{
        const timeout=AbortSignal.timeout(55_000);
        const value=await routes.run('chat',{
          text:textField(text,1000),
          system:'You are Rig, a read-only engineering assistant. Answer this question briefly for spoken playback. You have no workspace evidence. Never claim to act or ask for approval. Say when more information is needed.'
        },async()=>{throw Error('No provider fallback.')},signal?AbortSignal.any([signal,timeout]):timeout);
        if(!workModels.available(revision,approval)||Buffer.isBuffer(value))throw Error('Model changed.');
        return textField(value.text,1600);
      }finally{busy=false}
    },
    async generate(revision:string,role:'code'|'chat'|'control',text:string,source:string,approval?:string){
      if(!enabled||!workModels.available(revision,approval)||!engine||busy||!routes.enabled(role)||routes.settings().config.routes[role]?.provider!=='builtin')
        throw Error('Local model unavailable.');
      busy=true;
      try{
        const answer=await engine.ask(textField(text,1000),[],textField(source,6000,true),false,'',role==='chat'?undefined:role);
        if(!workModels.available(revision,approval))throw Error('Model changed.');
        return answer;
      }finally{busy=false}
    }
  };
  return {handle,workModels,close:async()=>{routes.close();await Promise.all([engine?.close(),engine&&closeNaturalVoice()])}};
}
