import {fail,only,textField,type Data} from '../contracts.ts';
import type {Assignment,Provider} from './routes.ts';

export const roleNames=['chat','code','control','transcribe','speak','image','video'] as const;
export type Role=typeof roleNames[number];
type Transport='on-device'|'loopback'|'https'|'disabled';
type State='ready'|'inactive'|'unavailable'|'disabled';
type PolicyConfig={providers:Provider[];routes:Record<Role,Assignment|null>;controlFallback?:boolean};
const payload:Record<Role,string>={
  chat:'Questions, approved task context, and selected passages',
  code:'Instructions and explicitly selected source context',
  control:'Assistant requests and permitted control choices',
  transcribe:'Recorded audio',
  speak:'Text selected for playback',
  image:'Selected image and prompt',
  video:'Selected video and prompt'
};

export function effectiveRole(config:PolicyConfig,role:Role):Role{
  return role==='control'&&!config.routes.control&&config.controlFallback!==false?'chat':role;
}

function transport(provider:Provider):Transport{
  const url=new URL(provider.url);
  return ['127.0.0.1','[::1]','localhost'].includes(url.hostname)?'loopback':'https';
}

export function localRoleAvailable(role:Role,builtin:boolean,audioOnly=false){
  if(role==='image'||role==='video')return false;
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
    return item;
  });
  const ready=roles.filter(item=>item.state==='ready');
  const local=(item:typeof roles[number])=>item.transport==='on-device';
  const provider=(item:typeof roles[number])=>item.transport==='loopback'||item.transport==='https';
  return {
    configuredMode:mode(roles.some(local),roles.some(provider)),
    activeMode:mode(ready.some(local),ready.some(provider)),
    providers:config.providers.map(item=>({id:item.id,label:item.label,kind:item.kind,transport:transport(item),active:active.has(item.id)})),
    roles
  };
}

export function readRouteChange(input:Data){
  only(input,'revision role provider model voice');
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
