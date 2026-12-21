import {createServer,type IncomingMessage} from 'node:http';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {adaptiveFields} from '../src/adaptive-operations.ts';
import {onboardingFields} from '../src/operations.ts';
import {invoke,transientBoard} from '../src/client.ts';
import {stateDir} from '../src/config.ts';
import {decode,digest,id,isRecord,only,textField,type Data} from '../src/contracts.ts';
import {createTaskDiscovery,manifestStamp} from '../src/lab/manifest.ts';
import {connectorPauseText} from '../src/connector-pacing.ts';
import {localVoice} from '../src/voice-client.ts';
import {providerFeedFormat} from '../src/provider-intake.ts';
import {teams,people,tasks} from '../fixtures/org/people.ts';

// The embedded Settings session shares the catalog UI, never the full
// workspace or its session. Do not expand either list by prefix.
const settingsAssets=new Set(['/settings.html','/settings.js','/settings.css','/settings.intake.js',
  '/discovery.js','/discovery.css','/onboarding.css','/views.js','/art.js']);
const settingsDiscovery=new Set(['discovery.list','discovery.scan','discovery.inspect','discovery.save',
  'discovery.feedback','discovery.forget']);
const staticFiles=new Map(Object.entries({
  '/private-panels.js':'private-panels.js',
  '/adaptive-change.js':'adaptive-change.js','/adaptive-priority.js':'adaptive-priority.js','/adaptive.js':'adaptive.js','/adaptive-knowledge.js':'adaptive-knowledge.js','/adaptive-work.js':'adaptive-work.js','/adaptive.css':'adaptive.css',
  '/onboarding.js':'onboarding.js','/onboarding.css':'onboarding.css','/discovery.js':'discovery.js','/discovery.css':'discovery.css',
  '/evidence-summary.js':'evidence-summary.js',
  '/playbooks.js':'playbooks.js','/playbooks.css':'playbooks.css',
  '/checkout-readback.js':'checkout-readback.js','/team.html':'index.html','/observations.js':'observations.js','/incident-updates.js':'incident-updates.js',
  '/journey.js':'journey.js','/journey.css':'journey.css',
  '/settings.intake.js':'settings.intake.js','/settings.html':'settings.html','/settings.js':'settings.js','/settings.css':'settings.css',
  '/preferences.js':'preferences.js','/board.js':'board.js','/board.css':'board.css','/engineering.js':'engineering.js','/files.js':'files.js','/files.css':'files.css','/':'index.html','/app.js':'app.js','/style.css':'style.css','/reports.js':'reports.js',
  '/art.js':'art.js','/sources.js':'sources.js','/views.js':'views.js','/study.css':'study.css','/reports.css':'reports.css','/speech.js':'speech.js','/capture.js':'capture.js','/interruption.js':'interruption.js'
}));
const reports={incident:'harbor-incident',knowledge:'harbor-knowledge',lifecycle:'harbor-lifecycle',
  scale:'model-scale-2026-12-20',comparison:'private-comparison-2026-12-20',gate:'worker-isolation-gate'};
function report(){
  const result:Data={directory:{people,teams,tasks}};
  for(const [name,file] of Object.entries(reports))
    result[name]=JSON.parse(readFileSync(new URL('../docs/evidence/'+file+'.json',import.meta.url),'utf8'));
  return result;
}
const permitted=new Set(['incident.pagerReview','incident.pagerRead','incident.logReview','incident.logRead','delivery.actionsReview','delivery.actionsRead','delivery.branchReview','delivery.branchRead','incident.updates','incident.metricReview','incident.metricRead','delivery.pullReview','delivery.pullRead',...Object.keys(adaptiveFields),'journey.get','journey.start','journey.submit','journey.review','folder.prompt','folder.grant','folder.list','folder.preview','folder.import','folder.revoke','finding.list','preference.list','preference.dismiss','preference.forget','preference.configure','preference.observe','assistant.keep',
  'file.list','file.open','file.previewEdit','file.diff','file.import','file.replace','file.remove','file.saveDraft','file.discardDraft',
  'home.save','session.resume','work.discardDraft','work.rebaseDraft','flow.get','flow.discardDraft',
  'document.getDraft','document.discardDraft','document.history','project.get','knowledge.local','work.list','work.get','work.create','task.create','session.open','work.saveDraft','work.save',
  'work.review','assistant.focus','assistant.select','assistant.reviewSource','flow.list','flow.saveDraft','flow.simulate','assistant.preview',
  'document.create','document.list','document.get','document.saveDraft','document.save',
  'thread.list','thread.get','thread.create','thread.reply','thread.resolve','thread.reopen','suggestion.prepare','suggestion.get','suggestion.decide']);
async function rpc(q:Data,central:boolean,signal?:AbortSignal){
  only(q,'op input projectId');
  const {op,projectId,input={}}=q;
  if(!isRecord(input))throw Error();
  if(op==='project.list')return invoke(op);
  if(typeof op==='string'&&Object.hasOwn(onboardingFields,op)&&(!central||!op.startsWith('discovery.')))
    return invoke(op,input,projectId,signal);
  if(op==='research.stage'){
    if(!central||typeof projectId!=='string')throw Error('Operation unavailable.');
    return transientBoard(input,projectId,true);
  }
  if(typeof op==='string'&&op.startsWith('research.')&&Object.hasOwn(adaptiveFields,op))return invoke(op,input,projectId,signal);
  if(['assistant.command','assistant.commandConfirm','assistant.endDrive','assistant.capabilities'].includes(op))return invoke(op,input,projectId);
  if(op==='inbox.list'||op==='assistant.route'||op==='assistant.brief')return invoke(op,input,projectId);
  if(op==='lab.seed'&&!central){
    only(input,'contextId');
    return invoke(op,{contextId:input.contextId,route:'mixed'});
  }
  if(op==='lab.read'&&!central&&typeof projectId==='string'&&input.dataset==='relay'&&['feature','incident'].includes(input.case))
    return invoke(op,input,projectId);
  if(typeof projectId==='string'&&((!central&&op==='assistant.plan')||
    ['assistant.prepare','assistant.card','investigation.start','investigation.get','investigation.cancel'].includes(op)))
    return invoke(op,input,projectId);
  if(central&&projectId===undefined&&op==='team.directory')return transientBoard(input);
  if(central&&typeof projectId==='string'&&op==='team.list')return transientBoard(input,projectId);
  if(central&&typeof projectId==='string'&&['team.assign','team.handoff','team.propose','team.promote','team.withdraw','team.pattern'].includes(op))
    return invoke(op,input,projectId);
  if(op==='sync.status'&&central&&projectId===undefined){
    only(input,'contextId report limitMs');
    if(input.report!=='recovery')throw Error('Select the connection report.');
    // The unrestricted device status includes a private journal. This
    // bridge returns only the explicit, identity-free diagnostic view.
    const result=await invoke(op,input,undefined,signal);
    only(result,'version source heading lines');
    if(result.version!==1||result.source!=='sync/open'||typeof result.heading!=='string'||
      !Array.isArray(result.lines)||!result.lines.every(item=>typeof item==='string'))throw Error('Report unavailable.');
    return result;
  }
  if(op==='sync.start'&&central)return invoke(op,input);
  if(op==='project.add'){
    only(input,'name root contextId');
    const name=textField(input.name,120);
    const root=input.root||realpathSync(mkdtempSync(join(stateDir,'space-')));
    return invoke(op,{name,root,contextId:input.contextId});
  }
  if(op==='suggestion.prepare')textField(input.replacement,1500);
  if(!permitted.has(op)||typeof projectId!=='string')throw Error('Operation unavailable.');
  return invoke(op,input,projectId,signal);
}
async function read(req:IncomingMessage,max:number){
  let length=0;
  const buffers:Buffer[]=[];
  for await(const chunk of req){
    length+=chunk.length;
    if(length>max)throw Error('Request too large.');
    buffers.push(chunk);
  }
  return Buffer.concat(buffers);
}
// The web client never selects a file, command or endpoint. The launcher
// pins a reviewed manifest. Permissions are checked on either side of each read.
function browserCatalog(path:string){
  const stamp=manifestStamp(path);
  let current:{key:string;reader:ReturnType<typeof createTaskDiscovery>}|undefined;
  return async (query:Data,signal:AbortSignal)=>{
    only(query,'contextId projectId workItemId taskId sessionId operation version index helpful query');
    const {contextId,projectId,workItemId,taskId,sessionId,operation}=query;
    if([contextId,projectId,workItemId,taskId,sessionId].some(id=>typeof id!=='string'||!id))throw Error('Choose a task.');
    const key=JSON.stringify([contextId,projectId,workItemId,taskId,sessionId]);
    if(operation==='discover'){
      current?.reader.clear();
      const reader=createTaskDiscovery({contextId,projectId,workItemId,taskId,sessionId});
      current={key,reader};
      return reader.discover(path,stamp,signal);
    }
    if(!current||current.key!==key)throw Error('Reopen discovery for this task.');
    const {reader}=current;
    if(operation==='rank'&&typeof query.query==='string')return reader.rank(query.query,signal);
    if(operation==='rate')return reader.rate(query.version,query.index,query.helpful,signal);
    if(operation==='observe')return reader.observe(query.version,signal);
    if(operation==='refresh')return reader.refresh(signal);
    throw Error('Unknown discovery operation.');
  };
}

function intakeConfig(input:unknown){
  if(!isRecord(input))throw Error('Enter the local event bridge settings.');
  only(input,'url interval subscription format resume pairId');
  const {url,interval,subscription}=input;
  const address=typeof url==='string'?/^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/rig\/v1\/events$/u.exec(url):null;
  if(!address||Number(address[1])>65535)throw Error('Enter the IPv4 loopback event bridge address and port.');
  const bounded=(value:unknown,min:number,max:number):value is number=>
    typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max;
  if(!bounded(interval,5,300))throw Error('Choose a polling interval from 5 to 300 seconds.');
  if(subscription===undefined){
    if(input.format!==undefined||input.resume!==undefined||input.pairId!==undefined)throw Error('A provider format or restart recovery requires a scoped subscription.');
    return {url:url as string,interval};
  }
  if(!isRecord(subscription))throw Error('Enter the enrolled event scope.');
  only(subscription,'source type types instance purpose events seconds evidence maxIncidents');
  const {source,type,types,instance,purpose,events,seconds,evidence,maxIncidents}=subscription;
  if(typeof source!=='string'||!/^(?:urn:|\/)[a-zA-Z0-9.:/_-]{1,155}$/u.test(source)||
     type!==undefined&&(typeof type!=='string'||!/^[a-zA-Z][a-zA-Z0-9_.-]{0,119}$/u.test(type)))
    throw Error('Enter an exact CloudEvent source and type.');
  if(purpose!=='goal'&&purpose!=='incident'&&purpose!=='feature')throw Error('Choose a local work purpose.');
  if(!bounded(events,1,1000)||!bounded(seconds,5,900))
    throw Error('Choose 1 to 1000 events and a lease of 5 to 900 seconds.');
  const scope={source,...(types===undefined?{}:{types}),...(type===undefined?{}:{type}),
    ...(instance===undefined?{}:{instance}),...(evidence===undefined?{}:{evidence}),purpose};
  const format=providerFeedFormat(input.format,scope);
  if(input.resume!==undefined&&(input.resume!==true||!format||!scope.instance))throw Error('Choose a labeled provider feed for restart recovery.');
  const pairId=input.pairId===undefined?undefined:id(input.pairId);
  if(maxIncidents!==undefined&&(!pairId||format!=='pagerduty-v3'||input.resume!==undefined||
    !scope.instance||!scope.types||events>64||!bounded(maxIncidents,1,8)))
    throw Error('Review the approved page pairing and its incident limit.');
  return {url:url as string,interval,...(pairId?{pairId}:{}),...(format?{format}:{}),...(input.resume===true?{resume:true}:{}),
    subscription:{...scope,events,seconds,...(maxIncidents!==undefined&&{maxIncidents})}};
}

export async function startWeb({central,voice,port,stop,manifest,settingsOnly=false}:{settingsOnly?:boolean;manifest?:string;central:boolean;voice:boolean;port:number;stop:()=>Promise<void>}){
  const key=randomBytes(32).toString('hex');
  const catalog=!central&&manifest?browserCatalog(manifest):undefined;
  const configured=configuredCatalog();
  const modelState=async()=>decode((await localVoice('status',Buffer.from('{}'))).toString());
  const intakeBinding=(account:Data,project:Data)=>JSON.stringify([
    account.profileId,account.generation,account.deviceId,project.id,project.name,project.checkoutGeneration,project.localRevision
  ]);
  let intakeReview:{id:string;projectId:string;binding:string;expires:number;config:ReturnType<typeof intakeConfig>}|undefined;
  let intakeEpoch=0;
  let origin='';
  const server=createServer(async(req,res)=>{
    res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; media-src 'self' blob:; img-src 'self'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader('Permissions-Policy','microphone='+(settingsOnly?'()':'(self)')+', camera=(), geolocation=()');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cache-Control','no-store');
    const send=(code:number,body:unknown,mime='application/json')=>{
      if(res.destroyed)return;
      res.writeHead(code,{'Content-Type':mime});
      res.end(Buffer.isBuffer(body)?body:JSON.stringify(body));
    };
    async function requestBound<T>(run:(signal:AbortSignal)=>Promise<T>){
      const controller=new AbortController();
      const disconnected=()=>{if(!res.writableEnded)controller.abort()};
      res.once('close',disconnected);
      if(res.destroyed)disconnected();
      try{return await run(controller.signal)}
      finally{res.off('close',disconnected)}
    }
    const providerRequest=(action:string,body:Buffer,revision?:string)=>
      requestBound(signal=>localVoice(action,body,revision,signal));
    const path=req.url??'';
    try{
      if(!origin||'http://'+req.headers.host!==origin||(req.headers.origin&&req.headers.origin!==origin))
        return send(403,{error:'Access denied.'});
      if(req.method==='GET'){
        if(settingsOnly&&!settingsAssets.has(path))return send(404,{error:'Page unavailable.'});
        if(path==='/report')return send(200,report());
        const file=staticFiles.get(path);
        if(!file)return send(404,{error:'Page unavailable.'});
        return send(200,readFileSync(new URL('../ui/workspace/'+file,import.meta.url)),
          (file.endsWith('.css')?'text/css':file.endsWith('.js')?'text/javascript':'text/html')+'; charset=utf-8');
      }
      if(req.method!=='POST'||req.headers.origin!==origin||req.headers['x-rig-session']!==key||
         (req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin'))
        return send(403,{error:'Open the current private link from your Rig terminal.'});
      const audio=path==='/api/transcribe';
      if(req.headers['content-type']!==(audio?'audio/wav':'application/json'))return send(415,{error:'Unsupported format.'});
      const body=await read(req,audio?960044:path==='/api/media'?12*1024*1024:262144);
      const q=audio?{}:decode(new TextDecoder('utf8',{fatal:true}).decode(body));
      if(path==='/api/intake'){
        if(q.action==='cancel'){
          only(q,'action reviewId');
          if(intakeReview&&intakeReview.id===q.reviewId){intakeReview=undefined;intakeEpoch++}
          return send(200,{cancelled:true});
        }
        const review=q.action==='start'?intakeReview:undefined;
        if(q.action==='start'&&(!review||review.id!==q.reviewId))throw Error('Review the current event feed settings before starting.');
        const changesReview=['preview','start','stop'].includes(q.action);
        if(changesReview){intakeReview=undefined;intakeEpoch++}
        const epoch=intakeEpoch;
        if(q.action==='preview')only(q,'action projectId config');
        else if(q.action==='start')only(q,'action reviewId token');
        else if(q.action==='stop'||q.action==='status')only(q,'action');
        else throw Error('Unknown feed action.');
        const account=await invoke('project.list');
        if(res.destroyed)return;
        if(changesReview&&epoch!==intakeEpoch)throw Error('Review the current event feed settings.');
        const {contextId,projects,capabilities}=account;
        if(central||capabilities.includes('teamBoard.v1'))return send(200,{unavailable:true});
        const available:Data[]=projects.filter((p:Data)=>!p.detached&&p.available&&!p.lab&&p.authority==='local');
        if(q.action==='preview'){
          const project=available.find(p=>p.id===q.projectId);
          if(!project)throw Error('Choose a private project.');
          const config=intakeConfig(q.config);
          let assignmentScope:Data|undefined;
          if('pairId' in config&&config.pairId){
            const feed=await invoke('feed.status',{contextId});
            const enrolled=feed.pairings?.find((pair:Data)=>
              pair.projectId===project.id&&pair.expiresAt>Date.now()&&digest(pair.config)===digest(config));
            if(res.destroyed||epoch!==intakeEpoch||!enrolled)
              throw Error('Refresh the approved connections before reviewing this feed.');
            assignmentScope=enrolled.assignmentScope;
          }
          const id=randomBytes(24).toString('hex');
          intakeReview={id,config,projectId:project.id,binding:intakeBinding(account,project),expires:performance.now()+60_000};
          return send(200,{reviewId:id,projectName:project.name,config,...(assignmentScope&&{assignmentScope})});
        }
        if(q.action==='start'&&review){
          const project=available.find(p=>p.id===review.projectId);
          if(performance.now()>=review.expires||!project||intakeBinding(account,project)!==review.binding)
            throw Error('The event feed review expired or the private project changed.');
          const {token}=q;
          if(token!==undefined&&'pairId' in review.config&&review.config.pairId)throw Error('Paired feeds use only their private session.');
          if(token!==undefined&&'resume' in review.config&&review.config.resume)throw Error('Restart recovery requires a token-free bridge.');
          if(token!==undefined&&(typeof token!=='string'||!/^[a-zA-Z0-9._~+/=-]{1,256}$/u.test(token)))
            throw Error('Enter a valid local bridge token.');
          await invoke('feed.start',{contextId,checkoutGeneration:project.checkoutGeneration,expectedRevision:project.localRevision,
            config:{...review.config,...(token===undefined?{}:{token})}},review.projectId);
        }else if(q.action==='stop'){
          await invoke('feed.stop',{contextId});
        }
        return send(200,{projects:available.map((p:Data)=>({id:p.id,name:p.name})),feed:await invoke('feed.status',{contextId})});
      }
      if(path==='/api/provider-status')return send(200,await modelState());
      if(['/api/settings','/api/configure','/api/probe','/api/discover','/api/assist','/api/media','/api/code'].includes(path)){
        const action=path.slice(5);
        const revision=action==='code'?req.headers['x-rig-revision']:undefined;
        if(action==='code'&&q.sourceReview!==undefined&&(typeof revision!=='string'||q.revision!==revision))
          return send(409,{error:'Review the current coding route before sending.'});
        const reply=action==='configure'?await localVoice(action,body):
          await providerRequest(action,body,typeof revision==='string'?revision:undefined);
        return send(200,decode(reply.toString()));
      }
      if(settingsOnly&&path==='/api/workspace'){
        if(!central&&q.op==='project.list'){
          only(q,'op');
          const account=await invoke('project.list');
          return send(200,{contextId:account.contextId,
            capabilities:account.capabilities?.includes('toolCatalog.v1')?['toolCatalog.v1']:[]});
        }
        if(central||!settingsDiscovery.has(q.op))return send(404,{error:'Settings only.'});
        only(q,'op input');
        return send(200,await requestBound(signal=>rpc(q,false,signal)));
      }
      if(settingsOnly&&!['/api/transcribe','/api/ask','/api/rewrite','/api/speak'].includes(path))
        return send(404,{error:'Settings only.'});
      if(path==='/api/stop'){
        res.once('finish',()=>void stop());
        return send(200,{stopped:true});
      }
      if(path==='/api/status')return send(200,{central,voice,...(catalog?{mcp:true}:{})});
      if(path==='/api/mcp'&&!central)return send(200,await requestBound(signal=>(catalog??configured)(q,signal)));
      if(path==='/api/workspace')return send(200,await requestBound(signal=>rpc(q,central,signal)));

      if(path==='/api/warm'){
        const revision=req.headers['x-rig-revision'];
        if(typeof revision!=='string')return send(409,{error:'Refresh before starting local voice.'});
        return send(200,await providerRequest('warm',body,revision));
      }
      if(!['/api/transcribe','/api/ask','/api/rewrite','/api/speak'].includes(path))return send(404,{error:'Unknown action.'});
      const routing=await modelState();
      const role=audio?'transcribe':path==='/api/speak'?'speak':'chat';
      if(!routing[role])return send(403,{error:'Choose an active model for this role in Settings.'});
      const version=req.headers['x-rig-revision'];
      if((version&&version!==routing.revision)||(!version&&decode((await localVoice('settings',Buffer.from('{}'))).toString()).active.length))return send(409,{error:'Model settings changed. Refresh before sending.'});
      const result=await providerRequest(path.slice(5),body,routing.revision);
      send(200,result,path==='/api/speak'?'audio/wav':'application/json');
    }catch(e){
      const code=(e as {code?:unknown})?.code;
      if((path==='/api/workspace'||path==='/api/mcp')&&['INVALID_CONTEXT','ACCESS_DENIED','NOT_AVAILABLE','UNAUTHENTICATED','PROFILE_MISMATCH'].includes(String(code))){
        return send(403,{code:'ACCESS_LOST',error:'Workspace access changed. Reopen a current task.'});
      }
      if(central&&path==='/api/workspace'&&code==='ONBOARDING_FORMAT')
        return send(409,{code,error:'Onboarding requires a plain title and complete, readable text.'});
      const message=e instanceof Error?e.message:'';
      if(code==='CONNECTOR_RATE_LIMIT'&&['/api/workspace','/api/mcp','/api/discover'].includes(path))
        return send(429,{code,error:connectorPauseText(message)});
      // Avoid leaking local paths, stacks, tokens and subprocess diagnostics.
      const safe=message.length<=220&&/^[\p{L}\d .,():’'?!_-]+$/u.test(message)&&!message.startsWith('Command');
      send(400,{error:safe?message:'Could not complete that action. Check the input and refresh before retrying.'});
    }
  });
  server.requestTimeout=15000;
  server.headersTimeout=10000;
  server.listen(port,'127.0.0.1');
  try{await once(server,'listening')}catch{throw Error('Unable to bind the local web port. Choose another --port.')}
  const address=server.address();
  if(!address||typeof address==='string')throw Error('Unable to start the web workspace.');
  origin='http://127.0.0.1:'+address.port;
  return {link:origin+(settingsOnly?'/settings.html':'/')+'#key='+key,async close(){
    intakeReview=undefined;
    server.close();
    server.closeAllConnections();
  }};
}

// New settings replace the set atomically. Revoke an in-flight discovery on
// every revision change, including changes from another client.
function configuredCatalog(){
  let active:{key:string;reader:ReturnType<typeof createTaskDiscovery>}|undefined;
  const settings=async(signal:AbortSignal)=>decode((await localVoice('settings',Buffer.from('{}'),undefined,signal)).toString());
  return async(query:Data,signal:AbortSignal)=>{
    only(query,'contextId projectId workItemId taskId sessionId operation version index helpful query');
    const {contextId,projectId,workItemId,taskId,sessionId,operation}=query;
    const binding={contextId,projectId,workItemId,taskId,sessionId};
    const config=await settings(signal);
    signal.throwIfAborted();
    const key=JSON.stringify([binding,config.revision]);
    if(operation==='discover'){
      active?.reader.clear();
      const reader=createTaskDiscovery(binding,async current=>{
        if((await settings(current)).revision!==config.revision)throw Error();
      },config.revision);
      active={key,reader};
      return reader.configured(config.config.connectors,signal);
    }
    if(!active||active.key!==key)throw Error('Refresh the configured connectors.');
    if(operation==='rank')return active.reader.rank(textField(query.query,200,true),signal);
    if(operation==='rate')return active.reader.rate(query.version,query.index,query.helpful,signal);
    if(operation==='observe')return active.reader.observe(query.version,signal);
    if(operation==='refresh')return active.reader.refresh(signal);
    throw Error('Unknown discovery operation.');
  };
}

// Desktop holds this pipe only while the ephemeral settings view is visible.
export async function settingsPipe(){
  if(process.stdin.isTTY||process.stdout.isTTY)throw Error('Settings requires private pipes.');
  const page=await startWeb({central:false,voice:false,settingsOnly:true,port:0,stop:async()=>{}});
  try{
    process.stdout.write(JSON.stringify({link:page.link})+'\n');
    process.stdin.resume();
    if(!process.stdin.readableEnded)await once(process.stdin,'end');
  }finally{await page.close()}
}
