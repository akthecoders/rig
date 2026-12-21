import {fail,only,textField,type Data} from '../contracts.ts';
import type {Assignment,Provider} from './routes.ts';
import type {Observation} from './route-history.ts';

export const roleNames=['chat','code','control','transcribe','speak','image','video','embed'] as const;
export type Role=typeof roleNames[number];
type Transport='on-device'|'loopback'|'https'|'disabled';
type State='ready'|'inactive'|'unavailable'|'disabled';
type PolicyConfig={providers:Provider[];routes:Record<Role,Assignment|null>;controlFallback?:boolean;fallbacks?:Partial<Record<Role,Assignment|null>>};
const payload:Record<Role,string>={
  chat:'Questions, approved task context, and selected passages',
  code:'Instructions and explicitly selected source context',
  control:'Assistant requests and permitted control choices',
  transcribe:'Recorded audio',
  speak:'Text selected for playback',
  image:'Selected image and prompt',
  video:'Selected video and prompt',
  embed:'A comparison question and explicitly reviewed passages from one source'
};

export function effectiveRole(config:PolicyConfig,role:Role):Role{
  return role==='control'&&!config.routes.control&&config.controlFallback===true?'chat':role;
}

function transport(provider:Provider):Transport{
  const url=new URL(provider.url);
  return ['127.0.0.1','[::1]','localhost'].includes(url.hostname)?'loopback':'https';
}

export function localRoleAvailable(role:Role,builtin:boolean,audioOnly=false){
  if(role==='image'||role==='video'||role==='embed')return false;
  return builtin||audioOnly&&(role==='transcribe'||role==='speak');
}

export function routeSummary(config:PolicyConfig,role:Role,active:ReadonlySet<string>,builtin:boolean,natural:boolean,audioOnly=false){
  const via=effectiveRole(config,role);
  const assignment=config.routes[via];
  const provider=assignment&&config.providers.find(candidate=>candidate.id===assignment.provider);
  const local=assignment?.provider==='builtin';
  let state:State;
  if(!assignment)state='disabled';
  else if(local)state=localRoleAvailable(via,builtin,audioOnly)&&(assignment.model!=='Kokoro'||natural)?'ready':'unavailable';
  else state=provider&&active.has(provider.id)?'ready':'inactive';
  return {role,via,provider:assignment?.provider??null,model:assignment?.model??null,voice:assignment?.voice??null,
    ...(assignment?.pin&&{pin:{...assignment.pin}}),
    label:local?'On-device':provider?.label??'Disabled',
    transport:local?'on-device' as const:provider?transport(provider):'disabled' as const,
    destination:provider?.url??null,state,inputs:payload[role]};
}

function mode(local:boolean,external:boolean){
  return local?(external?'mixed':'local-only'):external?'provider-only':'model-free';
}

export function summarizeRoutes(config:PolicyConfig,active:ReadonlySet<string>,builtin:boolean,natural:boolean,audioOnly=false){
  const roles=roleNames.map(role=>{
    const {destination,...item}=routeSummary(config,role,active,builtin,natural,audioOnly);
    const fallback=config.fallbacks?.[role];
    if(!fallback)return item;
    const backup=routeSummary({...config,routes:{...config.routes,[role]:fallback}},role,active,builtin,natural,audioOnly);
    const {destination:_,...alternate}=backup;
    return {...item,fallback:alternate};
  });
  const ready=roles.filter(item=>item.state==='ready'||'fallback' in item&&item.fallback?.state==='ready');
  const local=(item:typeof roles[number])=>item.transport==='on-device';
  const provider=(item:typeof roles[number])=>item.transport==='loopback'||item.transport==='https';
  return {
    configuredMode:mode(roles.some(local),roles.some(provider)),
    activeMode:mode(ready.some(local),ready.some(provider)),
    providers:config.providers.map(item=>({id:item.id,label:item.label,kind:item.kind,transport:transport(item),active:active.has(item.id)})),
    roles
  };
}

export function alternateRoutes(config:PolicyConfig,active:ReadonlySet<string>,builtin:boolean,natural:boolean,
  audioOnly:boolean,observations:Observation[]){
  const same=(left:Assignment,right:Assignment)=>left.provider===right.provider&&left.model===right.model&&left.voice===right.voice&&
    left.pin?.reportedModel===right.pin?.reportedModel&&left.pin?.deploymentRevision===right.pin?.deploymentRevision;
  return roleNames.flatMap(role=>{
    const current=routeSummary(config,role,active,builtin,natural,audioOnly);
    const assignment=config.routes[current.via];
    if(!assignment||assignment.pin)return [];
    const last=observations.find(o=>o.role===role&&o.via===current.via&&same(o.assignment,assignment));
    if(current.state==='ready'&&(!last||last.lastOutcome==='succeeded'))return [];
    const choices=observations.filter(o=>{
      // A control request passed to chat can use a different adapter payload.
      // Require an actual successful call through the candidate's direct role.
      if(o.role!==role||o.via!==role||!o.lastValidated||o.identityChanges||o.pinFailures||same(o.assignment,assignment))return false;
      const candidate=routeSummary({...config,routes:{...config.routes,[role]:o.assignment}},role,active,builtin,natural,audioOnly);
      if(candidate.state!=='ready')return false;
      return candidate.transport==='on-device'||candidate.transport==='loopback'&&current.transport!=='on-device'||
        candidate.provider===current.provider&&candidate.destination!==null&&candidate.destination===current.destination;
    });
    choices.sort((a,b)=>(b.validated*a.count-a.validated*b.count)||b.validated-a.validated||
      b.lastAt-a.lastAt||a.assignment.provider.localeCompare(b.assignment.provider));
    const choice=choices[0];
    if(!choice)return [];
    const reason=current.state!=='ready'?'unavailable':last?.lastOutcome==='timed_out'?'timed_out':'failed';
    return [{role,reason,assignment:{...choice.assignment},lastAt:choice.lastAt,succeeded:choice.succeeded,
      validated:choice.validated,count:choice.count}];
  });
}

export function readRouteChange(input:Data){
  only(input,'revision role provider model voice fallback');
  if(input.fallback!==undefined&&input.fallback!==true)fail(400,'Unknown route slot.');
  if(!roleNames.includes(input.role))fail(400,'Choose a supported model role.');
  const role=input.role as Role;
  const provider=input.provider;
  if(provider===undefined){
    if(input.model!==undefined||input.voice!==undefined)fail(400,'Choose a provider for the model or voice.');
    return {role,assignment:null};
  }
  if(typeof provider!=='string'||!/^[a-z][a-z0-9-]{0,31}$/u.test(provider))fail(400,'Choose a configured provider ID.');
  const model=textField(input.model,160).trim();
  const voice=input.voice===undefined?undefined:textField(input.voice,160).trim();
  return {role,assignment:{provider,model,...(voice===undefined?{}:{voice})}};
}
