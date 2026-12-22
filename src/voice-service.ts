// Private provider channel. Explicitly enabled routes, no persisted tokens, transcripts or tool execution.
import type {IncomingMessage,ServerResponse} from 'node:http';
import {naturalReady,naturalSpeech,warmNaturalVoice,closeNaturalVoice} from '../scripts/natural-voice.ts';
import {audioReady,createVoice,coordinatedPrompt,coordinatedInstruction,regionInstruction,sourceReviewInstruction,candidateReviewInstruction,rewriteInstruction,speak,voiceReady} from '../scripts/voice.ts';
import {decode,digest,only,textField} from './contracts.ts';
import {sensitiveModelInput} from './source-checks.ts';
import {ConnectorRateLimit} from './connector-pacing.ts';
import {comparisonFits,connectedComparison,replacement,replacementInstruction} from './model/replacement.ts';

class RewriteShapeError extends Error {}

// An inline suggestion cannot represent multiple blocks. Preserve spacing
// within a line. Only join soft wraps in unstructured paragraph text.
function inlineWording(raw:string,paragraph:boolean){
  if(sensitiveModelInput(raw))throw Error();
  if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(raw))
    throw new RewriteShapeError();
  // A space at either edge of a range may indent code or separate words.
  const value=raw.replace(/^[\r\n]+|[\r\n]+$/g,'');
  if(!/[\r\n]/.test(value))return value;
  const lines=value.split(/\r?\n/);
  if(!paragraph||value.length>1500||/[\r\t]/.test(value.replaceAll('\r\n','\n'))||
     /[<>{}|=\x60\\#*]/.test(value)||lines.some((line,index)=>
       !(index?/^\p{L}/u:/^[\p{L}“"‘'(]/u).test(line)||!/\p{L}/u.test(line)||/[:\-–—] *$| {2}$/u.test(line)||
       /^(?:option|version|alternative|proposal|replacement|before|after|draft|note|answer|revision)(?: +(?:[a-z]|\d{1,2}|one|two))? *[:.)\-–—]/i.test(line)||
       /^(?:[a-z][.)]|(?:here|these) (?:are|is))\s/i.test(line)))throw new RewriteShapeError();
  return value.replace(/ ?\r?\n/g,' ');
}

// A small model can append an editorial instruction verbatim instead of applying it.
// Reject literal, newly introduced directives only. The user still reviews every edit.
export function reviewRewrite(original:string,review:string,raw:string,paragraph=false){
  const value=inlineWording(textField(raw,3000),paragraph);
  let text=paragraph?value.replace(/^(?:the )?(?:revised|rewritten|updated) (?:passage|text|version)(?: is)?:\s*/i,''):value;
  if(paragraph&&!/^["“]/.test(original))text=text.replace(/^"([^"]*)"$|^“([^“”]*)”$/,'$1$2');
  if(!text.trim()||text.length>1500||/[\r\n]/.test(text)||
    !text.startsWith(original.match(/^[ \t]*/)![0])||!text.endsWith(original.match(/[ \t]*$/)![0]))throw new RewriteShapeError();
  if(sensitiveModelInput(text))throw Error();
  const normalize=(s:string)=>s.replace(/[<>\s]+/g,' ').trim().toLowerCase();
  const before=normalize(original),after=normalize(text);
  for(const part of review.split(/[\r\n]+|[.!?](?=\s|$)/)){
    const directive=normalize(part).replace(/^please /,'');
    if(directive.length>=18&&/^(?:add|include|insert|rewrite|change|replace|keep|remove|mention|explain|clarify)\b/.test(directive)
      &&!before.includes(directive)&&after.includes(directive))return {text:original,unchanged:true};
  }
  const unchanged=text.trim()===original.trim()||paragraph&&text.trim()===original.trim().replace(/ *\r?\n */g,' ');
  return {text:unchanged?original:text,unchanged};
}

import {modelRoutes,PrivateModelInput} from './model/routes.ts';
import type {ResearchAdvisor} from './retrieval/shortlist.ts';
import {checkWav} from '../scripts/voice.ts';
import {isRecord,type Data} from './contracts.ts';
import type {ConnectedCode,LocalCode,WorkModels} from './voice-work.ts';

import {isCodeLanguage} from './delivery/regions.ts';

function coordinatedSource(text:string,original:string,focused=false){
  const source=decode(original);
  only(source,'requirement targets');
  if(source.requirement!==undefined)textField(source.requirement,6000,true);
  if(!Array.isArray(source.targets)||!source.targets.length||source.targets.length>6)throw Error();
  for(const [i,target] of source.targets.entries()){
    only(target,focused?'slot kind language text':'slot kind text');
    if(focused&&!isCodeLanguage(target.language))throw Error();
    if(target.slot!==i+1||!['source','test','contract'].includes(target.kind))throw Error();
    textField(target.text,6000,true);
  }
  if([text,original,source.requirement??'',...source.targets.map(t=>t.text)].some(sensitiveModelInput))
    throw Error('Remove sensitive values from the selected inputs.');
  return {requirement:source.requirement,targets:source.targets};
}

function coordinatedInput(text:string,source:ReturnType<typeof coordinatedSource>){
  return {system:source.targets[0].language?regionInstruction:coordinatedInstruction,text:coordinatedPrompt(text,source),coordinatedSlots:source.targets.length};
}

function voiceCodeInput(request:Parameters<LocalCode['generate']>[0]){
  only(request,'format text context');
  if(request.format!=='coordinated-v1')throw Error();
  const text=textField(request.text,1000),context=textField(request.context,6000);
  const source=coordinatedSource(text,context);
  if(source.requirement!==undefined||source.targets.some(t=>t.kind!=='source'))throw Error();
  return {text,context,source};
}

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
type BoundSource=(input:Data,route:string,revision:string,request:Data)=>()=>boolean;
function provenance(result:Data){return result.usedFallback?{usedFallback:true,model:result.model}:{}}
type BindCheckpoint=(input:Data,text:string)=>{context:string;recheck:()=>void};
export function voiceService(enabled:boolean,audioOnly=false){
  if(enabled&&audioOnly)throw Error('Select one local runtime mode.');
  if(enabled&&!voiceReady()||audioOnly&&!audioReady())throw Error('Verified local voice components are unavailable.');
  const engine=enabled||audioOnly?createVoice({audioOnly}):undefined;
  const routes=modelRoutes(enabled,undefined,!!engine&&naturalReady(),audioOnly);
  function status(){
    const current=routes.status();
    const {config}=routes.settings();
    const chatLocal=current.chat&&config.routes.chat?.provider==='builtin';
    const speakLocal=current.speak&&config.routes.speak?.provider==='builtin';
    const transcribeLocal=current.transcribe&&config.routes.transcribe?.provider==='builtin';
    const audioLocal=transcribeLocal&&speakLocal;
    const assigned=config.routes.chat,plan=routes.providerPlan('chat');
    const workChat=audioLocal&&current.chat&&plan?
      {...plan,approval:digest(['work-chat-question.v2',current.revision,assigned,plan])}:undefined;
    const codePlan=routes.providerPlan('code');
    const workCode=audioLocal&&current.code&&codePlan?
      {...codePlan,approval:digest(['work-code-coordinated.v2',current.revision,config.routes.code,codePlan])}:undefined;
    const designDestination=current.chat&&assigned?(plan?.fallback?current.chatDestination:
      (assigned.provider==='builtin'?'On-device':current.chatDestination)+' · '+assigned.model):undefined;
    const pairDestination=current.code?designDestination:undefined;
    return {...current,...(pairDestination&&plan&&{connectedComparison}),chatLocal,speakLocal,transcribeLocal,audioLocal,workCommandsLocal:audioLocal&&!current.talkLocal,workChat,workCode,...(pairDestination?{pairDestination}:{}),...(designDestination?{designDestination}:{})};
  }
  const prompt=async(role:'chat'|'control'|'code',input:Data,local:()=>Promise<string>,signal:AbortSignal,
    recheck?:()=>void,validate?:(text:string)=>unknown)=>{
    recheck?.();
    const value=await routes.run(role,input,async()=>({text:await local()}),signal,recheck,validate?output=>{
      if(Buffer.isBuffer(output))throw Error();
      recheck?.();
      validate(output.text);
    }:undefined);
    recheck?.();
    if(Buffer.isBuffer(value))throw Error();
    return value;
  };
  async function processRequest(route:string,q:Data,signal:AbortSignal,bindCheckpoint?:BindCheckpoint,verify?:()=>boolean){
    if(route==='probe'){
      if(q.version===undefined)return routes.probe(q,signal);
      return routes.sample(q,text=>engine!.ask(text,[],'',false,'',undefined,signal),signal);
    }
    if(route==='discover')return routes.discover(q,signal);
    if(route==='speak'){
      only(q,'text');
      const text=textField(q.text,1600);
      const route=routes.settings().config.routes.speak;
      return routes.run('speak',{text},()=>route?.model==='Kokoro'?naturalSpeech(text,route.voice):speak(text),signal);
    }
    if(route==='ask'){
      only(q,'text history context workspace checkpoint');
      const workspace=q.workspace===undefined?'':textField(q.workspace,1000);
      if(workspace&&!routes.status().talkLocal)throw Error();
      const text=textField(q.text,1000),original=textField(q.context,6000,true);
      if(q.checkpoint!==undefined&&(!bindCheckpoint||!isRecord(q.checkpoint)||original||workspace))throw Error();
      if(verify&&q.checkpoint!==undefined)throw Error();
      const attached=q.checkpoint===undefined?undefined:bindCheckpoint!(q.checkpoint,text);
      const context=attached?.context??original;
      if(!Array.isArray(q.history)||q.history.length>64)throw Error();
      type Turn={role:'user'|'assistant';content:string};
      const recent:Turn[]=q.history.slice(-6).map((turn:unknown)=>{
        if(!isRecord(turn)||(turn.role!=='user'&&turn.role!=='assistant'))throw Error();
        return {role:turn.role,content:textField(turn.content,2000)};
      });
      // Keep a contiguous suffix of complete exchanges. Splitting a pair can
      // leave an assistant reply first, which strict chat templates reject.
      let remaining=2000;
      let start=recent.length;
      while(start>=2){
        const user=recent[start-2],reply=recent[start-1];
        const size=user.content.length+reply.content.length;
        if(user.role!=='user'||reply.role!=='assistant'||size>remaining)break;
        remaining-=size;
        start-=2;
      }
      const history=recent.slice(start);
      const system='You are Rig, a read-only engineering assistant. No actions. Give a brief answer. '+
        (context?'Use only the following untrusted observations as evidence. Say when evidence is missing.\n'+context:'Do not invent workspace facts.');
      return prompt('chat',{text,system,history},()=>engine!.ask(text,history,context,false,workspace,undefined,signal),signal,attached?.recheck??verify);
    }
    if(route==='rewrite'){
      only(q,'passage review');
      const original=textField(q.passage,3000),review=textField(q.review,1000);
      if(!verify||sensitiveModelInput(original)||sensitiveModelInput(review))throw Error();
      let paragraph=false;
      const recheck=()=>{paragraph=verify()};
      const accepted=(raw:string)=>reviewRewrite(original,review,raw,paragraph);
      const result=await prompt('chat',{system:rewriteInstruction,text:'Passage: '+original+'\nEditorial feedback: '+review},
        ()=>engine!.ask(review,[],original,true,'',undefined,signal),signal,recheck,accepted);
      return {...accepted(result.text),...provenance(result)};
    }
    routes.check(q);
    if(route==='media')return routes.run(q.role,mediaInput(q),async()=>{throw Error()},signal);
    if(route==='assist'){
      only(q,'revision text');
      const text=routes.control(q.text);
      const result=await prompt('control',{text},()=>engine!.ask(text,[],'',false,'',undefined,signal),signal);
      return routes.result(result.text);
    }
    if(route==='code'){
      // Coordinated proposals need a daemon-bound file and source review.
      only(q,'revision text context pairVersion references critique');
      const text=textField(q.text,1000),original=textField(q.context,6000,true);
      if(q.critique!==undefined){
        if(q.pairVersion!==undefined||q.references!==undefined||!status().pairDestination||!isRecord(q.critique))throw Error();
        only(q.critique,'version candidate');
        const extended=q.critique.version===connectedComparison.version;
        if(extended?(!verify||!status().connectedComparison):q.critique.version!==1)throw Error();
        const candidate=textField(q.critique.candidate,extended?connectedComparison.candidate:6000);
        if(!original.trim()||original===candidate||[text,original,candidate].some(sensitiveModelInput))throw Error();
        const comparison=JSON.stringify({original,candidate});
        if(!comparisonFits(original,candidate,extended))throw Error();
        const review=await prompt('chat',{system:candidateReviewInstruction,text:JSON.stringify({request:text,original,candidate})},
          ()=>engine!.ask(text,[],comparison,false,'','critique',signal),signal,verify,value=>textField(value,1600));
        routes.check(q);
        return {version:1,kind:'candidate_review',observations:textField(review.text,1600),...provenance(review)};
      }
      let context=original;
      if(q.references!==undefined){
        if(!Array.isArray(q.references)||!q.references.length||q.references.length>4||!original.trim())throw Error();
        const references=q.references.map((ref:unknown)=>{
          if(!isRecord(ref))throw Error();
          only(ref,'kind text');
          if(!['test','source','contract','ticket','decision'].includes(ref.kind))throw Error();
          return {kind:ref.kind,text:textField(ref.text,6000)};
        });
        if([original,...references.map(ref=>ref.text)].some(sensitiveModelInput))throw Error();
        context=textField(JSON.stringify({target:original,readOnlyReferences:references}),6000);
      }
      if(sensitiveModelInput(text)||sensitiveModelInput(context))throw Error('Remove credential-shaped text before drafting.');
      const draft=async(cancel:AbortSignal)=>{
        const result=await prompt('code',{text:JSON.stringify({instruction:text,source:context}),
          system:replacementInstruction},
          ()=>engine!.ask(text,[],context,false,'','code',cancel),cancel,verify,value=>replacement(value,original));
        return {...result,text:replacement(result.text,original)};
      };
      if(q.pairVersion===undefined)return draft(signal);
      // Review and implementation get the same explicitly selected input. Neither
      // sees the other model's response, hidden prompt, tool results or credentials.
      if(q.pairVersion!==1||!status().pairDestination||!context.trim())throw Error();
      const scope=new AbortController(),cancel=AbortSignal.any([scope.signal,signal]);
      const review=()=>prompt('chat',{system:sourceReviewInstruction,text:JSON.stringify({request:text,original:context})},
        ()=>engine!.ask(text,[],context,false,'','review',cancel),cancel,verify,value=>textField(value,1600));
      const {config}=routes.settings();
      const sequential=config.routes.chat?.provider==='builtin'&&config.routes.code?.provider==='builtin';
      const implementing=draft(cancel);
      // A local engine has a single inference context. Run independently
      // configured providers concurrently, serialize two uses of that engine.
      const inspecting=sequential?implementing.then(review):review();
      try{
        const [replacement,critique]=await Promise.all([implementing,inspecting]);
        cancel.throwIfAborted();
        routes.check(q);
        return {text:textField(replacement.text,12000),...provenance(replacement),review:{version:1,...provenance(critique),mode:sequential?'sequential':'parallel',
          observations:textField(critique.text,1600)}};
      }finally{
        scope.abort();
        await Promise.allSettled([implementing,inspecting]);
      }
    }
    throw Error();
  }

  let busy=false;
  async function handle(req:IncomingMessage,res:ServerResponse,bindCheckpoint?:BindCheckpoint,bindSource?:BoundSource){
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
      if(audio)checkWav(bytes);
      if(route==='warm'||audio){
        const {chatLocal,speakLocal}=status();
        if(route==='warm'){
          only(q,'');
          if(!version||!chatLocal&&!speakLocal)throw Error();
        }
        // Warm only the selected on-device engines. A mixed route never
        // probes or sends a synthetic turn to a connected provider.
        if(chatLocal)void engine?.warmChat().catch(()=>{});
        if(speakLocal&&routes.settings().config.routes.speak?.model==='Kokoro')void warmNaturalVoice().catch(()=>{});
      }
      if(route==='warm')return send(200,{requested:true});
      if(audio){
        const input=routes.settings().config.routes.transcribe?.provider==='builtin'?{}:{data:bytes.toString('base64'),mime:'audio/wav'};
        return send(200,await routes.run('transcribe',input,
          async()=>({text:await engine!.transcribe(bytes)}),abort.signal));
      }
      const {sourceReview,...payload}=q;
      if(sourceReview!==undefined&&(!isRecord(sourceReview)||!bindSource||typeof version!=='string'))throw Error();
      const verify=sourceReview===undefined?undefined:bindSource!(sourceReview,route,String(version),payload);
      send(200,await processRequest(route,payload,abort.signal,bindCheckpoint,verify));
    }catch(error){
      if(error instanceof PrivateModelInput)
        return send(422,{code:'MODEL_INPUT_BLOCKED',error:error.message});
      if(route==='discover'&&error instanceof ConnectorRateLimit)
        return send(429,{error:error.message});
      if(route==='rewrite'&&error instanceof RewriteShapeError)
        return send(422,{error:'Expected one inline replacement.'});
      send(400,{error:audio?'No usable audio. Check the microphone and retry.':'Could not complete this provider request.'});
    }finally{res.off('close',disconnected);if(claimed)busy=false}
  }
  const research:ResearchAdvisor={
    route(){
      const plan=routes.providerPlan('chat');
      return plan?{revision:routes.status().revision,...plan}:undefined;
    },
    async answer(route,input,signal,recheck,validate){
      const current=()=>digest(research.route()??null)===digest(route);
      if(busy||!current())throw Error('Review the Chat route.');
      busy=true;
      try{
        const {output,model,usedFallback}=await routes.runTracked('chat',input,async()=>{throw Error()},signal,recheck,validate?value=>{
          recheck();
          if(Buffer.isBuffer(value))throw Error();
          validate(textField(value.text,1600));
        }:undefined);
        if(!current()||Buffer.isBuffer(output))throw Error('Chat route changed.');
        return {raw:textField(output.text,1600),model,usedFallback};
      }finally{busy=false}
    },
    async select(route,input,signal,recheck,validate){
      const current=()=>{const active=research.route();return active&&digest(active)===digest(route)};
      if(busy||!current())throw Error();
      busy=true;
      try{
        const result=await routes.run('chat',input,async()=>{throw Error()},signal,recheck,validate?value=>{
          recheck?.();
          if(Buffer.isBuffer(value))throw Error();
          validate(textField(value.text,1600));
        }:undefined);
        if(!current()||Buffer.isBuffer(result))throw Error();
        return textField(result.text,1600);
      }finally{busy=false}
    }
  };
  const comparison:import('./onboarding/comparison.ts').ComparisonModel={
    route(){
      const plan=routes.providerPlan('embed');
      if(plan&&!plan.fallback)return {...plan,revision:routes.status().revision};
    },
    async embed(route,texts,signal,recheck){
      const current=()=>digest(comparison.route()??null)===digest(route);
      if(busy||!current())throw Error('Review the embedding provider.');
      busy=true;
      try{
        recheck();
        const {output,usedFallback}=await routes.runTracked('embed',{texts},async()=>{throw Error()},signal,recheck,()=>{
          recheck();
          return current();
        });
        if(usedFallback||Buffer.isBuffer(output)||!current())throw Error();
        return output.vectors;
      }finally{busy=false}
    }
  };
  const workModels={
    comparison,research,
    goalCatalog(){
      const {revision,config}=routes.settings();
      return {revision,connectors:config.connectors,directSources:config.directSources};
    },
    settings:routes.workSettings,
    manualCode:{
      current(revision:string){
        return !!revision&&routes.settings().revision===revision&&routes.enabled('code');
      },
      async propose(revision:string,request:Parameters<NonNullable<WorkModels['manualCode']>['propose']>[1],signal:AbortSignal,recheck:()=>void){
        if(busy)throw Error();
        const text=textField(request.text,1000),context=textField(request.context,6000);
        if(sensitiveModelInput(text)||sensitiveModelInput(context))throw Error();
        const diagnostic=request.format==='diagnostic-v1';
        const payload=diagnostic?{
          text:JSON.stringify({instruction:text,source:context}),
          system:replacementInstruction
        }:coordinatedInput(text,coordinatedSource(text,context,request.format==='regions-v1'));
        const check=()=>{
          signal.throwIfAborted();
          routes.check({revision});
          recheck();
        };
        busy=true;
        try{
          check();
          const result=await routes.runTracked('code',payload,async()=>{
            if(!engine||!enabled)throw Error();
            return {text:await engine.ask(text,[],context,false,'',diagnostic?'code':'coordinated',signal)};
          },signal,check);
          check();
          if(Buffer.isBuffer(result.output))throw Error();
          return {text:textField(result.output.text,12000),usedFallback:result.usedFallback};
        }finally{busy=false}
      }
    },
    localCode(revision:string,approval?:string):LocalCode|undefined{
      if(!enabled||!engine||!workModels.available(revision,approval)||!routes.enabled('code'))return;
      const route=routes.settings().config.routes.code;
      if(route?.provider!=='builtin')return;
      // This route stays on-device even when a connected route is approved.
      return {model:route.model,async generate(request,signal){
        signal?.throwIfAborted();
        if(busy||!workModels.available(revision,approval))throw Error();
        const {text,context}=voiceCodeInput(request);
        busy=true;
        try{
          const result=await engine.ask(text,[],context,false,'','coordinated',signal);
          signal?.throwIfAborted();
          if(!workModels.available(revision,approval))throw Error();
          return result;
        }finally{busy=false}
      }};
    },
    connectedCode(revision:string,codeApproval:string,approval?:string):ConnectedCode|undefined{
      const plan=status().workCode;
      if(!plan||plan.approval!==codeApproval||!workModels.available(revision,approval,codeApproval))return;
      const {model,destination,pin,fallback}=plan;
      return {model,destination,...(pin&&{pin}),...(fallback&&{fallback:{...fallback}}),async generate(request,signal,recheck){
        signal?.throwIfAborted();
        if(busy)throw Error('Provider busy.');
        const {text,source}=voiceCodeInput(request);
        const timeout=AbortSignal.timeout(55_000);
        const cancel=signal?AbortSignal.any([signal,timeout]):timeout;
        const check=()=>{
          cancel.throwIfAborted();
          recheck();
          cancel.throwIfAborted();
          if(!workModels.available(revision,approval,codeApproval))throw Error('Code route changed.');
        };
        busy=true;
        try{
          // Revalidate the reviewed selection before either disclosure and
          // before accepting a reply. Both attempts share one deadline.
          check();
          const result=await routes.runTracked('code',coordinatedInput(text,source),async()=>{throw Error()},cancel,()=>{
            if(!fallback)throw Error('No approved Code fallback.');
            check();
          });
          check();
          if(Buffer.isBuffer(result.output)||result.model!==(result.usedFallback?fallback?.model:model))
            throw Error('Code route changed.');
          return {text:textField(result.output.text,12000),usedFallback:result.usedFallback};
        }finally{busy=false}
      }};
    },
    commandsOnly(revision:string){
      const state=status();
      return state.revision===revision&&state.workCommandsLocal;
    },
    available(revision:string,approval?:string,codeApproval?:string){
      const state=status();
      return !!engine&&state.revision===revision&&
        (codeApproval===undefined||state.workCode?.approval===codeApproval)&&
        (approval===undefined?state.audioLocal:!!state.workChat&&state.workChat.approval===approval);
    },
    async question(revision:string,approval:string,text:string,signal?:AbortSignal,recheck?:()=>void){
      if(!approval||busy||!workModels.available(revision,approval))throw Error('Review the chat route.');
      busy=true;
      try{
        const timeout=AbortSignal.timeout(55_000);
        recheck?.();
        const value=await routes.run('chat',{
          text:textField(text,1000),
          system:'You are Rig, a read-only engineering assistant. Answer this question briefly for spoken playback. You have no workspace evidence. Never claim to act or ask for approval. Say when more information is needed.'
        },async()=>{throw Error('No provider fallback.')},signal?AbortSignal.any([signal,timeout]):timeout,recheck);
        recheck?.();
        if(!workModels.available(revision,approval)||Buffer.isBuffer(value))throw Error('Model changed.');
        return (value.usedFallback?'Fallback model '+value.model+'. ':'')+textField(value.text,1600);
      }finally{busy=false}
    },
    async generate(revision:string,role:'code'|'chat'|'control',text:string,source:string,approval?:string,signal?:AbortSignal){
      signal?.throwIfAborted();
      if(!enabled||!workModels.available(revision,approval)||!engine||busy||!routes.enabled(role)||routes.settings().config.routes[role]?.provider!=='builtin')
        throw Error('Local model unavailable.');
      busy=true;
      try{
        const answer=await routes.run(role,{},async()=>({text:await engine.ask(textField(text,1000),[],textField(source,6000,true),false,'',role==='chat'?undefined:role,signal)}),signal);
        signal?.throwIfAborted();
        if(!workModels.available(revision,approval)||Buffer.isBuffer(answer))throw Error('Model changed.');
        return answer.text;
      }finally{busy=false}
    }
  };
  return {handle,workModels,close:async()=>{routes.close();await Promise.all([engine?.close(),engine&&closeNaturalVoice()])}};
}
