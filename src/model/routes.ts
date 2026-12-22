import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import {existsSync,readFileSync,renameSync,writeFileSync,unlinkSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {stateDir} from '../config.ts';
import {decode,digest,fail,isRecord,only,stale,textField,type Data} from '../contracts.ts';
import {connectorManifest,createDiscovery} from '../lab/manifest.ts';
import {directSources,type DirectSource} from '../direct/catalog.ts';
import {contact,ProviderIdentityError,ProviderUnavailable,type ResponseObserver,type TransportTiming} from './transport.ts';
import {alternateRoutes,effectiveRole,localRoleAvailable,readRouteChange,roleNames,routeSummary,summarizeRoutes,type Role} from './route-policy.ts';
import {pinLabel} from './identity.ts';
import {routeHistory} from './route-history.ts';
import {sensitiveModelInput} from '../source-checks.ts';

const identifier=z.string().regex(/^[a-z][a-z0-9-]{0,31}$/).refine(v=>!['builtin','constructor','prototype'].includes(v));
const name=z.string().trim().min(1).max(160).regex(/^[^\p{Cc}\p{Cf}]+$/u);
const deploymentRevision=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
// Do not retain arbitrary response fields as provider identifiers. An
// unrecognized alias remains usable without a pin, with no reported ID.
const reportedModel=z.string().max(160).regex(/^[\p{L}\p{N}][\p{L}\p{N}._:/@+-]*(?: [\p{L}\p{N}._:/@+-]+)*$/u)
  .refine(value=>!value.includes('://'));
const assignmentPin=z.strictObject({reportedModel:reportedModel.optional(),deploymentRevision:deploymentRevision.optional()})
  .refine(value=>!!(value.reportedModel||value.deploymentRevision));
export type ProviderIdentity={reportedModel:string|null;deploymentRevision:string|null};
type OutputValidator=(output:Data|Buffer,receipt:{model:string;usedFallback:boolean;identity:ProviderIdentity})=>
  void|boolean|Promise<void|boolean>;

// A caller may need an asynchronous scope check. Cancellation releases the
// route immediately and a late validator cannot publish or record success.
async function validationResult(result:ReturnType<OutputValidator>,signal:AbortSignal){
  if(!result||result===true)return result;
  let cancel:()=>void;
  const stopped=new Promise<never>((_,reject)=>{
    cancel=()=>reject(signal.reason);
    if(signal.aborted)cancel();
    else signal.addEventListener('abort',cancel,{once:true});
  });
  try{return await Promise.race([result,stopped])}
  finally{signal.removeEventListener('abort',cancel!)}
}
const deploymentPin=z.strictObject({
  routeRevision:z.string().uuid(),
  deploymentRevision,
  reportedModel:name.optional()
});
type DeploymentPin=z.infer<typeof deploymentPin>;
export type {Role} from './route-policy.ts';
const provider=z.strictObject({id:identifier,label:name,kind:z.enum(['ollama','compatible','gateway']),
  url:z.string().max(512).transform((value,ctx)=>{
    try{
      const u=new URL(value);
      if(!/^https?:\/\/[^\\?#@\s]+$/.test(value)||u.username||u.password||u.search||u.hash||
        !(u.protocol==='https:'||u.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(u.hostname)))throw Error();
      if(u.protocol==='http:'&&u.hostname==='localhost')u.hostname='127.0.0.1';
      return u.href;
    }catch{ctx.addIssue({code:'custom',message:'Use HTTPS or local loopback HTTP.'});return z.NEVER}
  })});
const assignment=z.strictObject({provider:z.union([identifier,z.literal('builtin')]),model:name,voice:name.optional(),pin:assignmentPin.optional()});
const schema=z.strictObject({
  providers:z.array(provider).max(8),timeout:z.number().int().min(5).max(55),
  routes:z.record(z.enum(roleNames),assignment.nullable()),connectors:z.array(z.unknown()).max(8),
  directSources:z.array(z.unknown()).max(8).optional(),
  controlFallback:z.boolean().optional(),fallbacks:z.partialRecord(z.enum(roleNames),assignment.nullable()).optional()
});
export type Provider=z.infer<typeof provider>;
export type Assignment=z.infer<typeof assignment>;
type Config=Omit<z.infer<typeof schema>,'directSources'>&{directSources?:DirectSource[]};
function validate(input:unknown):Config{
  // Version 1 settings written before the comparison role require no migration.
  if(isRecord(input)&&isRecord(input.routes)&&!Object.hasOwn(input.routes,'embed'))
    input={...input,routes:{...input.routes,embed:null}};
  const {directSources:catalog,...next}=schema.parse(input);
  for(const p of next.providers){
    if(p.kind!=='gateway')p.url=p.url.replace(/\/+$/,'');
    if(p.kind==='compatible'&&!new URL(p.url).pathname.endsWith('/v1'))throw Error();
  }
  const byId=new Map(next.providers.map(p=>[p.id,p]));
  if(byId.size!==next.providers.length)throw Error();
  if(next.connectors.length)next.connectors=connectorManifest({version:1,sources:next.connectors}).sources;
  for(const role of roleNames){
    const primary=next.routes[role],backup=next.fallbacks?.[role];
    if(role==='embed'&&(backup||primary?.provider==='builtin'))
      throw Error('Use one explicit embedding provider for each comparison.');
    if(backup&&(!primary||primary.provider==='builtin'||backup.provider==='builtin'||
      (primary.model===backup.model&&primary.voice===backup.voice&&
        byId.get(primary.provider)?.url===byId.get(backup.provider)?.url)))throw Error('Choose two distinct provider assignments.');
    for(const r of [primary,backup]){
      if(!r)continue;
      const kind=r.provider==='builtin'?'builtin':byId.get(r.provider)?.kind;
      if(kind==='builtin'){
        if(r.pin)throw Error('Provider identity pins require a connected route.');
        if(role==='speak'&&r.model==='Kokoro'){
          if(!['af_heart','am_michael'].includes(r.voice??'af_heart'))throw Error();
        }else if(r.voice||r.model!==(role==='transcribe'?'Whisper':role==='speak'?'macOS':'Qwen'))throw Error();
      }
      if(!kind||role==='video'&&kind!=='gateway'||role==='image'&&kind==='builtin'||
        ['speak','transcribe'].includes(role)&&kind==='ollama'||r.voice&&role!=='speak')throw Error();
    }
  }
  return catalog===undefined?next:{...next,directSources:directSources(catalog,next.connectors)};
}
function defaults(builtin:boolean,natural:boolean,audioOnly:boolean):Config{
  const local=builtin?{provider:'builtin',model:'Qwen'}:null;
  return {providers:[],connectors:[],timeout:45,controlFallback:false,routes:{chat:local,control:local,code:local,image:null,video:null,embed:null,
    transcribe:builtin||audioOnly?{provider:'builtin',model:'Whisper'}:null,speak:builtin||audioOnly?{provider:'builtin',model:natural?'Kokoro':'macOS'}:null}};
}
const targets=['checkpoint','documents','files','signals','investigate','sources','activity','attached.overview','attached.history','attached.logs'] as const;
const suggestion=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('navigate'),target:z.enum(targets)}),
  z.strictObject({action:z.literal('route'),role:z.enum(roleNames),provider:z.union([identifier,z.literal('builtin')]),model:name}),
  z.strictObject({action:z.literal('disable'),role:z.enum(roleNames)}),
  z.strictObject({action:z.literal('connect'),id:identifier,protocol:z.enum(['current','legacy']),fixture:z.enum(['work','media','relay'])}),
  z.strictObject({action:z.literal('disconnect'),id:identifier})
]);

// A model can suggest a typed navigation or an edit to an unsaved form.
// No authority, endpoints, tokens, write handles or approval controls in its output.
export function proposedAction(raw:string,config:Config){
  try{
    const parsed=suggestion.parse(decode(raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/```$/,'')));
    if(parsed.action==='route')validate({...config,routes:{...config.routes,[parsed.role]:{provider:parsed.provider,model:parsed.model}}});
    return parsed;
  }catch{return {action:'answer' as const,text:raw.slice(0,1600)}}
}

export class PrivateModelInput extends Error {
  constructor(){super('Remove credentials from the model input and try again.')}
}

export function modelRoutes(builtin:boolean,dir=stateDir,natural=false,audioOnly=false){
  if(builtin&&audioOnly)throw Error('Select one local runtime mode.');
  const localRoles=roleNames.filter(role=>localRoleAvailable(role,builtin,audioOnly));
  const path=join(dir,'model-settings.v1.json');
  let config=defaults(builtin,natural,audioOnly),revision=randomUUID();
  let lastChange:{proof:string;role:Role}|undefined;
  if(existsSync(path)){
    const stat=lstatSync(path);
    if(!stat.isFile()||stat.nlink!==1||stat.size>65536||stat.uid!==process.getuid?.()||stat.mode&0o077)throw Error('Unsafe model settings file.');
    const saved=decode(readFileSync(path,'utf8'));
    if(saved.version!==1)throw Error('Unknown model settings version.');
    config=validate(saved.config);
    if(saved.lastChange!==undefined){
      const item=saved.lastChange;
      if(!isRecord(item)||typeof item.proof!=='string'||!/^[a-f0-9]{64}$/u.test(item.proof)||!roleNames.includes(item.role))
        throw Error('Invalid model settings receipt.');
      lastChange={proof:item.proof,role:item.role};
    }
  }
  // No automatic reconnection, including after restore. Tokens live only in this daemon.
  let connections=new Map<string,string>(),lifetime=new AbortController();
  const history=routeHistory();
  const currentConnections=()=>new Set(connections.keys());
  const routeState=()=>({revision,...summarizeRoutes(config,currentConnections(),builtin,natural,audioOnly),lastChange});
  const settings=()=>{
    const observations=history.observations();
    return {version:1,revision,builtin,natural,audioOnly,localRoles:[...localRoles],config:structuredClone(config),active:[...connections.keys()],
      authenticated:[...connections].filter(([,token])=>token).map(([id])=>id),routing:routeState(),
      routeHistory:{version:1,observations,recommendations:alternateRoutes(config,currentConnections(),builtin,natural,audioOnly,observations)}};
  };
  const ready=(role:Role,r?:Assignment|null)=>!!r&&(r.provider==='builtin'?
    localRoles.includes(role)&&(r.model!=='Kokoro'||natural):connections.has(r.provider));
  function enabled(role:Role){
    const via=effectiveRole(config,role);
    return ready(via,config.routes[via])||ready(role,config.fallbacks?.[role]);
  }
  function providerPlan(role:Role){
    const assignment=config.routes[effectiveRole(config,role)],backup=config.fallbacks?.[role];
    if(!assignment||assignment.provider==='builtin'||!enabled(role))return;
    const endpoint=(slot:Assignment)=>({model:slot.model,destination:config.providers.find(p=>p.id===slot.provider)!.url,
      ...(slot.pin&&{pin:{...slot.pin}})});
    return {...endpoint(assignment),...(backup&&ready(role,backup)&&{fallback:endpoint(backup)})};
  }
  function destination(role:Role){
    const plan=providerPlan(role);
    if(!plan)return;
    const main=plan.destination+pinLabel(plan.pin);
    return plan.fallback?main+' · '+plan.model+' → fallback '+plan.fallback.destination+' · '+
      plan.fallback.model+pinLabel(plan.fallback.pin):main;
  }
  function status(){
    const ids=new Set(roleNames.flatMap(role=>[config.routes[effectiveRole(config,role)],config.fallbacks?.[role]]
      .filter((r):r is Assignment=>!!r&&ready(effectiveRole(config,role),r)).map(r=>r.provider)));
    const names=config.providers.filter(p=>ids.has(p.id)).map(p=>p.label);
    const remote=config.providers.some(p=>ids.has(p.id)&&new URL(p.url).protocol==='https:');
    const code=config.routes.code;
    const codeDestination=code&&enabled('code')?((code.provider==='builtin'?'On-device':destination('code'))+
      (providerPlan('code')?.fallback?'':' · '+code.model)):'Disabled';
    const chat=config.routes.chat;
    const chatDestination=chat&&chat.provider!=='builtin'?destination('chat')??config.providers.find(p=>p.id===chat.provider)?.url:undefined;
    const talkRoles=['transcribe','chat','speak'] as const;
    const talkLocal=talkRoles.every(role=>enabled(role)&&config.routes[role]?.provider==='builtin');
    const talkDestinations=talkRoles.map(role=>{
      const r=config.routes[role];
      if(!r||!enabled(role))return 'Disabled';
      if(r.provider==='builtin')return 'On device · '+(r.model==='Kokoro'?'Kokoro '+(r.voice==='am_michael'?'Michael':'Heart'):r.model);
      const plan=providerPlan(role)!;
      const describe=(target:typeof plan|NonNullable<typeof plan.fallback>,voice?:string)=>
        target.destination+' · '+target.model+(voice?' · voice '+voice:'')+pinLabel(target.pin);
      return describe(plan,r.voice)+(plan.fallback?' → fallback '+describe(plan.fallback,config.fallbacks?.[role]?.voice):'');
    });
    return {revision,codeDestination,chatDestination,talkLocal,talkDestinations,enabled:roleNames.some(enabled),chat:enabled('chat'),speak:enabled('speak'),transcribe:enabled('transcribe'),
      image:enabled('image'),video:enabled('video'),embed:enabled('embed'),rewrite:enabled('chat'),code:enabled('code'),control:enabled('control'),remote,connectors:config.connectors.length,
      description:[...(ids.has('builtin')?['On-device']:[]),...names].join(' · ')||'No model connected'};
  }
  function check(q:Data){if(q.revision!==revision)throw Error('Refresh settings.')}
  function configure(q:Data,receipt?:{proof:string;role:Role}){
    only(q,'revision config tokens active');check(q);
    // Older clients rebuild the known settings fields. Omission keeps the
    // source catalog unchanged. An explicit empty list removes all entries.
    const next=validate(isRecord(q.config)?{...q.config,
      ...(isRecord(q.config.routes)&&!Object.hasOwn(q.config.routes,'embed')&&{routes:{...q.config.routes,embed:config.routes.embed}}),
      ...(q.config.controlFallback===undefined&&config.controlFallback!==undefined&&{controlFallback:config.controlFallback}),
      ...(q.config.directSources===undefined&&config.directSources!==undefined&&{directSources:config.directSources})
    }:q.config);
    // Preserve unavailable saved assignments on an unrelated settings edit.
    // They cannot run or be newly selected under a reduced local runtime.
    for(const role of roleNames){
      const chosen=next.routes[role];
      if(chosen?.provider==='builtin'&&!localRoles.includes(role)&&digest(chosen)!==digest(config.routes[role]))
        throw Error('This on-device role is unavailable.');
    }
    const output=next.routes.speak;
    if(output?.provider==='builtin'&&output.model==='Kokoro'&&!natural&&digest(output)!==digest(config.routes.speak))throw Error();
    const active=z.array(identifier).max(8).parse(q.active);
    const tokens=z.record(identifier,z.string().max(4096).regex(/^[!-~]*$/)).parse(q.tokens??{});
    const nextConnections=new Map<string,string>();
    if(Object.keys(tokens).some(id=>!active.includes(id)&&tokens[id]))throw Error();
    for(const id of active){
      const dest=next.providers.find(p=>p.id===id),old=config.providers.find(p=>p.id===id);
      if(!dest||nextConnections.has(id))throw Error();
      const same=dest.url===old?.url&&dest.kind===old?.kind;
      nextConnections.set(id,tokens[id]??(same?connections.get(id):undefined)??'');
    }
    const tmp=join(dir,'.providers-'+randomUUID());
    const settingsBody=JSON.stringify({version:1,config:next,lastChange:receipt});
    if(Buffer.byteLength(settingsBody)>65536)throw Error('The model settings exceed the saved profile limit.');
    try{
      writeFileSync(tmp,settingsBody,{flag:'wx',mode:0o600,flush:true});
      renameSync(tmp,path);
    }finally{try{unlinkSync(tmp)}catch{}}
    lifetime.abort();lifetime=new AbortController();
    for(const old of config.providers){
      const dest=next.providers.find(p=>p.id===old.id);
      if(!dest||!nextConnections.has(old.id)||dest.url!==old.url||dest.kind!==old.kind||
        connections.get(old.id)!==nextConnections.get(old.id)||config.timeout!==next.timeout)history.forget(old.id);
    }
    config=next;connections.clear();connections=nextConnections;revision=randomUUID();lastChange=receipt;
    return settings();
  }
  function pendingRoute(q:Data){
    if(q.revision!==revision)stale();
    const {role,assignment}=readRouteChange(q);
    const alternate=q.fallback===true,oldBackup=config.fallbacks?.[role];
    const replacing=alternate?oldBackup:config.routes[role];
    // A command carrying only provider/model names cannot review a change
    // to the identity constraints. Keep those changes in Settings.
    if(assignment&&replacing?.pin)fail(409,'Review the pinned assignment in Settings.');
    const proposed=alternate?{...config,fallbacks:{...config.fallbacks,[role]:assignment}}:
      {...config,routes:{...config.routes,[role]:assignment},
        ...(oldBackup&&digest(config.routes[role])!==digest(assignment)&&{fallbacks:{...config.fallbacks,[role]:null}}),
        ...(role==='control'?{controlFallback:false}:{})};
    let next:Config;
    try{next=validate(proposed);}
    catch{fail(400,'Choose a configured provider and a model that supports this role.');}
    if(assignment?.provider==='builtin'&&(!localRoles.includes(role)||assignment.model==='Kokoro'&&!natural))
      fail(409,'This on-device runtime is unavailable.');
    const active=currentConnections();
    const summaryFor=(cfg:Config)=>{
      const direct=routeSummary(cfg,role,active,builtin,natural,audioOnly);
      const backup=cfg.fallbacks?.[role];
      const fallback=backup?routeSummary({...cfg,routes:{...cfg.routes,[role]:backup}},role,active,builtin,natural,audioOnly):null;
      return {...direct,...((alternate||oldBackup)&&{fallback})};
    };
    const before=summaryFor(config),after=summaryFor(next);
    const changed=digest(before)!==digest(after);
    const proof=digest(['model-route.v2',revision,role,alternate,before,after,next.controlFallback??null]);
    const target=alternate?after.fallback:after,slot=role+(alternate?' fallback':'');
    const summary=(target?.provider?
      'Set '+slot+' to '+target.label+' with '+target.model+'.'+(target.state==='inactive'?' The provider is disabled for this session.':''):
      'Disable the '+slot+' route.')+(replacing?.pin?' This removes its provider pin.':'')+
      (!alternate&&oldBackup&&!after.fallback?' This also clears the previous fallback'+(oldBackup.pin?' and its provider pin.':'.'):'');
    return {next,preview:{revision,role,before,after,changed,proof,summary}};
  }
  const workSettings={
    status:routeState,
    preview:(q:Data)=>pendingRoute(q).preview,
    apply(q:Data){
      only(q,'revision role provider model voice fallback proof');
      const {proof,...request}=q;
      const {next,preview}=pendingRoute(request);
      if(proof!==preview.proof||!preview.changed)stale();
      configure({revision,config:next,active:[...connections.keys()]},{proof,role:preview.role});
      return {...routeState(),summary:preview.summary,changed:true};
    }
  };
  // This check belongs at the last shared boundary. It covers the actual
  // history suffix, assembled context, prompts and embedding batches, even
  // when the selected provider is an explicit fallback. Binary media is
  // separately reviewed and bounded. These checks cannot inspect its content.
  function holdsToken(value:string){
    for(const secret of connections.values())
      if(secret&&(value===secret||secret.length>=8&&value.includes(secret)))return true;
    return false;
  }
  function checkText(value:unknown){
    if(typeof value==='string'){
      if(sensitiveModelInput(value)||holdsToken(value))throw new PrivateModelInput();
    }else if(value&&typeof value==='object'){
      for(const field of Object.values(value))checkText(field);
    }
  }
  async function send(id:string,role:Role|'probe',input:Data,r?:Assignment,request?:AbortSignal,observe?:ResponseObserver,deadline?:AbortSignal){
    const p=config.providers.find(p=>p.id===id),token=connections.get(id);
    if(!p||token===undefined)throw Error();
    const current=revision;
    const signal=AbortSignal.any([lifetime.signal,deadline??AbortSignal.timeout(config.timeout*1000),...(request?[request]:[])]);
    signal.throwIfAborted();
    for(const [field,value] of Object.entries(input)){
      if(field==='data'&&(role==='transcribe'||role==='image'||role==='video'))continue;
      checkText(value);
    }
    checkText(r?.model);
    checkText(r?.voice);
    function checkEcho(...values:unknown[]){
      if(values.some(v=>typeof v==='string'&&holdsToken(v)))throw new ProviderIdentityError('Invalid provider response.');
    }
    const metadata=(headers:Headers,bodyModel?:unknown)=>
      checkEcho(headers.get('Rig-Model'),headers.get('Rig-Deployment-Revision'),bodyModel);
    const output=await contact(p,role,input,token,signal,r,observe&&{...observe,
      checkHeaders(headers,mayFollow){metadata(headers);observe.checkHeaders?.(headers,mayFollow)},
      accept(headers,model){metadata(headers,model);observe.accept(headers,model)},
      availability(headers){metadata(headers);observe.availability?.(headers)}
    });
    if(current!==revision||signal.aborted)throw Error();
    if(!Buffer.isBuffer(output)){
      checkEcho(output.text);
      if(Array.isArray(output.models))checkEcho(...output.models);
    }
    return output;
  }
  async function runTracked(role:Role,input:Data,local:()=>Promise<Data|Buffer>,signal?:AbortSignal,recheckFallback?:()=>void,
    validateOutput?:OutputValidator){
    const requestStarted=performance.now();
    const via=effectiveRole(config,role),primary=config.routes[via],backup=config.fallbacks?.[role];
    const current=revision,authority=lifetime.signal;
    if(!primary||!enabled(role))throw Error('No active route for this role.');
    const deadline=primary.provider==='builtin'?undefined:AbortSignal.timeout(config.timeout*1000);
    const expires=deadline?requestStarted+config.timeout*1000:Infinity;
    const timedOut=()=>!!deadline?.aborted||performance.now()>=expires;
    function checkRequest(){
      signal?.throwIfAborted();
      deadline?.throwIfAborted();
      if(timedOut())throw Error('The model request timed out.');
      if(current!==revision||authority.aborted)throw Error('Settings changed during the request.');
    }
    async function attempt(assignment:Assignment,usedFallback:boolean){
      checkRequest();
      const started=performance.now();
      const identity:ProviderIdentity={reportedModel:null,deploymentRevision:null};
      const timing:TransportTiming={};
      const details={identity,usedFallback,requestStarted,validated:false,rejected:false,pinFailure:false,timing};
      const observe=(headers:Headers,bodyModel?:unknown)=>{
        identity.reportedModel=reportedModel.safeParse(headers.get('Rig-Model')??bodyModel).data??null;
        identity.deploymentRevision=deploymentRevision.safeParse(headers.get('Rig-Deployment-Revision')).data??null;
        const pin=assignment.pin;
        if(pin?.reportedModel&&pin.reportedModel!==identity.reportedModel||
          pin?.deploymentRevision&&pin.deploymentRevision!==identity.deploymentRevision)
          throw new ProviderIdentityError('Missing or mismatched provider identity.');
      };
      const checkHeaders=(headers:Headers,modelMayFollow:boolean)=>{
        const pin=assignment.pin;
        if(!pin)return;
        const model=headers.get('Rig-Model');
        // Only deployment revision is header-only. Do not record a partially
        // identified success or mistake a model alias for a required pin.
        if(pin.deploymentRevision&&headers.get('Rig-Deployment-Revision')!==pin.deploymentRevision||
          pin.reportedModel&&(model!==null||!modelMayFollow)&&model!==pin.reportedModel)observe(headers);
      };
      try{
        const output=assignment.provider==='builtin'?await local():
          await send(assignment.provider,via,input,assignment,signal,{timing,checkHeaders,accept:observe,availability:observe},deadline);
        checkRequest();
        if(validateOutput){
          try{
            const stop=AbortSignal.any([authority,...(deadline?[deadline]:[]),...(signal?[signal]:[])]);
            const ok=await validationResult(validateOutput(output,{model:assignment.model,usedFallback,identity:{...identity}}),stop);
            if(ok!==true&&ok!==undefined)throw Error('The provider output failed validation.');
            details.validated=true;
          }catch(error){
            details.rejected=!timedOut();
            // Once a response exists even a validator's availability error
            // must not disclose the request to a second provider.
            if(error instanceof ProviderUnavailable)throw Error('The provider output failed validation.');
            throw error;
          }
          checkRequest();
        }
        history.record(role,via,assignment,'succeeded',started,details);
        return {output,usedFallback,model:assignment.model,identity};
      }catch(error){
        details.pinFailure=!!assignment.pin&&error instanceof ProviderIdentityError;
        if(current===revision&&!authority.aborted&&!signal?.aborted)
          history.record(role,via,assignment,timedOut()?'timed_out':'failed',started,details);
        throw error;
      }
    }
    if(ready(via,primary)){
      try{return await attempt(primary,false)}
      catch(error){if(!(error instanceof ProviderUnavailable)||!backup||!ready(role,backup))throw error}
    }
    // At most one separate, explicitly configured provider. Local inference,
    // inferred preferences and a different role never serve as substitutes.
    if(!backup||!ready(role,backup))throw Error('The selected model is unavailable.');
    checkRequest();
    recheckFallback?.();
    return attempt(backup,true);
  }
  async function run(role:Role,input:Data,local:()=>Promise<Data|Buffer>,signal?:AbortSignal,recheckFallback?:()=>void,
    validateOutput?:OutputValidator){
    const {output,usedFallback,model}=await runTracked(role,input,local,signal,recheckFallback,validateOutput);
    return usedFallback&&!Buffer.isBuffer(output)?{...output,usedFallback,model}:output;
  }
  // Exercise one reviewed settings role without access to project context,
  // provider configuration or any control handler. Keep the vectors private.
  async function sample(q:Data,localControl:(prompt:string)=>Promise<string>,signal?:AbortSignal){
    only(q,'version revision role text');
    check(q);
    const {role}=q;
    if(q.version!==1||role!=='embed'&&role!=='control')throw Error('Unknown sample role.');
    const text=textField(q.text,role==='embed'?800:550).trim();
    checkText(text);
    const prompt='Suggest one navigation target for this sample. Do not take any action. '+
      'Return only a JSON object {"action":"navigate","target":"..."} using one of '+
      targets.join(', ')+'. Sample: '+text;
    const payload=role==='control'?{text:prompt}:{texts:[text]};
    let sample:{target:string}|{dimensions:number}|undefined;
    const {usedFallback,model,identity}=await runTracked(role,payload,async()=>{
      if(role!=='control')throw Error();
      return {text:await localControl(prompt)};
    },signal,undefined,output=>{
      if(Buffer.isBuffer(output))throw Error();
      if(role==='control'){
        const value=proposedAction(textField(output.text,1600),config);
        if(value.action!=='navigate')throw Error('No navigation target.');
        sample={target:value.target};
      }else{
        // The embedding adapter has already checked count, dimensions and values.
        sample={dimensions:output.vectors[0].length};
      }
    });
    check(q);
    signal?.throwIfAborted();
    if(!sample)throw Error();
    return {version:1,role,usedFallback,model,identity,...sample};
  }
  // Controlled evidence callers must select an active, explicit loopback
  // assignment. The revision is checked on the same response as the output.
  async function runVerified(role:Role,input:Data,expected:DeploymentPin,signal?:AbortSignal){
    const pin=deploymentPin.parse(expected);
    check({revision:pin.routeRevision});
    const assignment=config.routes[role];
    const provider=config.providers.find(p=>p.id===assignment?.provider);
    if(!roleNames.includes(role)||!assignment||!provider||!connections.has(provider.id)||
      !['127.0.0.1','[::1]'].includes(new URL(provider.url).hostname))
      throw Error('Choose an active loopback provider assigned directly to this role.');
    const expectedModel=pin.reportedModel??assignment.pin?.reportedModel??assignment.model;
    if(assignment.pin?.reportedModel&&assignment.pin.reportedModel!==expectedModel||
      assignment.pin?.deploymentRevision&&assignment.pin.deploymentRevision!==pin.deploymentRevision)
      throw Error('Trial and configured provider pins disagree.');

    const requestId=randomUUID();
    const started=performance.now();
    const observation:{revision?:string;model?:string|null;costMicroUsd?:number}={};
    const observe:ResponseObserver={requestId,checkHeaders(headers,modelMayFollow){
      if(headers.get('Rig-Request-Id')!==requestId)throw Error('Provider request ID did not match.');
      const cost=headers.get('Rig-Cost-Micro-USD');
      if(cost!==null){
        if(!/^(0|[1-9][0-9]{0,15})$/.test(cost)||!Number.isSafeInteger(Number(cost)))
          throw Error('Invalid provider cost.');
        observation.costMicroUsd=Number(cost);
      }
      const deployment=headers.get('Rig-Deployment-Revision');
      if(deployment!==pin.deploymentRevision)throw Error('Provider deployment revision did not match.');
      const model=headers.get('Rig-Model');
      if((model!==null||!modelMayFollow)&&model!==expectedModel)throw Error('Provider model did not match.');
      observation.revision=deployment;
    },accept(headers,bodyModel){
      const headerModel=headers.get('Rig-Model');
      if(headerModel!==null&&headerModel!==expectedModel || bodyModel!==undefined&&bodyModel!==expectedModel ||
          headerModel===null&&bodyModel===undefined)
        throw Error('Provider model did not match.');
      observation.model=headerModel??(typeof bodyModel==='string'?bodyModel:null);
    }};
    const output=await send(provider.id,role,input,assignment,signal,observe);
    check({revision:pin.routeRevision});
    signal?.throwIfAborted();
    if(observation.revision===undefined||observation.model!==expectedModel)throw Error('Missing provider observation.');
    const receipt={schemaVersion:2,source:'provider_reported' as const,requestId,provider:provider.id,role,
      elapsedMs:Math.ceil(performance.now()-started),costMicroUsd:observation.costMicroUsd??null,
      endpointDigest:digest(provider.url),model:assignment.model,reportedModel:observation.model??null,
      routeRevision:pin.routeRevision,deploymentRevision:observation.revision};
    return {output,receipt};
  }
  async function discover(q:Data,signal?:AbortSignal){
    only(q,'revision');check(q);
    signal?.throwIfAborted();
    const reader=createDiscovery(async()=>{check(q);signal?.throwIfAborted()});
    const cancel=()=>reader.clear();
    signal?.addEventListener('abort',cancel,{once:true});
    try{return await reader.configured(config.connectors)}finally{
      signal?.removeEventListener('abort',cancel);
      reader.clear();
    }
  }
  function control(text:string){
    text=textField(text,550);
    checkText(text);
    const catalog=config.providers.map(({id})=>id);
    const options=localRoles.map(role=>role+'='+(
      role==='transcribe'?'Whisper':role==='speak'?(natural?'macOS or Kokoro':'macOS'):'Qwen'));
    const local=options.length?' For provider builtin use only these role and model pairs: '+options.join(', ')+'.':'';
    if(options.length)catalog.push('builtin');
    return 'Suggest exactly one JSON object for the request.'+local+' Allowed forms: {"action":"navigate","target":"files"} (target one of '+
      targets.join(', ')+'), {"action":"route","role":"chat","provider":"id","model":"name"} (role one of '+roleNames.join(', ')+
      ', provider one of '+catalog.join(', ')+'), {"action":"disable","role":"code"}, {"action":"connect","id":"demo","fixture":"work","protocol":"current"} (fixture work/media/relay), {"action":"disconnect","id":"demo"}. Never execute commands. If ambiguous ask for clarification. Request: '+text;
  }
  return {settings,configure,enabled,status,providerPlan,run,runTracked,runVerified,check,discover,control,workSettings,
    result(raw:string){
      const action=proposedAction(raw,config);
      if(action.action==='route'&&action.provider==='builtin'&&
         (!localRoles.includes(action.role)||action.model==='Kokoro'&&!natural))
        return {action:'answer' as const,text:'This on-device model is unavailable for that role.'};
      return action;
    },
    sample,
    probe(q:Data,signal?:AbortSignal){only(q,'revision provider');check(q);return send(identifier.parse(q.provider),'probe',{},undefined,signal)},
    close(){lifetime.abort();connections.clear();history.clear()}};
}
