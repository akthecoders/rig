import {closeSync,constants,fstatSync,lstatSync,openSync,readSync,realpathSync,type BigIntStats} from 'node:fs';
import {userInfo} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {preserveConnectorPause} from '../connector-pacing.ts';
import {decodeProvider,digest,fail,isRecord,only,stale} from '../contracts.ts';
import {directSources,type DirectSource} from '../direct/catalog.ts';
import {relayDiscovery} from '../direct/relay.ts';
import {connectorManifest,discoverGoalNames} from '../lab/manifest.ts';
import {gatewayBinding} from '../lab/manifest-gateway.ts';
import {candidate,capability,commands,discoveryLocations,product,toolIdentity,withOverlap,type DiscoveryLocation,type ToolCandidate} from './tools.ts';
export {discoveryLocations,rankTools,type ToolCandidate,type DiscoveryLocation,type RankedTool,type ToolUsage} from './tools.ts';

export type DiscoverySettings={revision:string;connectors:unknown[];directSources?:unknown[]};
export type DiscoveryStatus='complete'|'partial'|'missing'|'denied'|'unavailable';
export type LocationReport={location:DiscoveryLocation;status:DiscoveryStatus;count:number;withheld:number};
export type ToolScan={version:1;stamp:string;locations:LocationReport[];entries:ToolCandidate[]};
export type ConnectorInspection={status:Exclude<DiscoveryStatus,'missing'>;stamp:string;entries:ToolCandidate[];withheld:number};
type Result={entries:ToolCandidate[];status:DiscoveryStatus;withheld:number};
type Roots={home?:string;system?:string};
const locations={
  claude:['Claude Desktop','Library/Application Support/Claude/claude_desktop_config.json'],
  cursor:['Cursor','.cursor/mcp.json'],
  vscode:['VS Code','Library/Application Support/Code/User/mcp.json'],
  codex:['Codex','.codex/config.toml'],
  organization:['Operator inventory','.config/rig/tools.json']
} as const;

function invalid():never{throw Error('Unrecognized local tool metadata.')}
function denied():never{throw Object.assign(Error('Location unavailable.'),{code:'EACCES'})}
function failure(error:unknown):Result{
  const code=(error as NodeJS.ErrnoException)?.code;
  const status=code==='ENOENT'?'missing':code==='EACCES'||code==='EPERM'||code==='ELOOP'?'denied':'unavailable';
  return {status,entries:[],withheld:0};
}
function result(entries:ToolCandidate[],withheld=0):Result{
  return {entries,withheld,status:withheld?'partial':'complete'};
}

// All relative names come from fixed tables below. Never follow symlinks,
// directory listings, PATH, app-supplied executables or config includes.
function inspect(base:string|undefined,relative:string,cli:boolean){
  const uid=process.getuid?.();
  if(uid===undefined||!base||!isAbsolute(base)||lstatSync(base).isSymbolicLink())denied();
  const root=realpathSync(base);
  let path=root;
  const owned=(s:BigIntStats)=>s.uid===BigInt(uid)||cli&&s.uid===0n;
  for(const part of relative.split('/')){
    const parent=lstatSync(path,{bigint:true});
    if(!parent.isDirectory()||!owned(parent)||(parent.mode&0o022n)!==0n)denied();
    path=join(path,part);
  }
  const file=lstatSync(path,{bigint:true});
  if(!file.isFile()||!owned(file)||file.nlink!==1n||(file.mode&0o022n)!==0n||realpathSync(path)!==path)denied();
  const version=(s:BigIntStats)=>digest([s.dev,s.ino,s.ctimeNs,s.mtimeNs,s.mode,s.size,s.uid,s.nlink].map(String));
  const stamp=version(file);
  if(cli){
    if(!(file.mode&(file.uid===BigInt(uid)?0o100n:0o001n)))denied();
    return {stamp};
  }
  if(file.size<1n||file.size>262144n)invalid();
  const fd=openSync(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
  try{
    const unchanged=()=>version(fstatSync(fd,{bigint:true}))===stamp&&
      version(lstatSync(path,{bigint:true}))===stamp&&realpathSync(path)===path;
    if(!unchanged())denied();
    const bytes=Buffer.alloc(Number(file.size)+1);
    if(readSync(fd,bytes)!==bytes.length-1||!unchanged())invalid();
    return {stamp,text:new TextDecoder('utf8',{fatal:true}).decode(bytes.subarray(0,-1))};
  }finally{closeSync(fd)}
}

function installed(base?:string):Result{
  const entries:ToolCandidate[]=[];
  let withheld=0,status:DiscoveryStatus='missing';
  for(const name of commands){
    const seen:string[]=[];
    for(const folder of ['usr/bin','usr/local/bin','opt/homebrew/bin']){
      try{seen.push(inspect(base,folder+'/'+name,true).stamp)}
      catch(error){
        const outcome=failure(error).status;
        if(outcome!=='missing'){withheld++;if(status!=='denied')status=outcome}
      }
    }
    if(!seen.length)continue;
    const [label,category]=product(name)!;
    entries.push(candidate(name,seen,{location:'cli',kind:'cli',state:'installed',label,category,risk:'unknown',
      description:'An executable with this name exists in a standard location. Its identity and access are unverified.'}));
  }
  return entries.length?result(entries,withheld):{entries,status,withheld};
}

// A small subset of Codex TOML. Only direct server tables and single-line
// connection declarations are recognized. Never interpret a table header
// hidden in a string, array or inline table as a real configured server.
function codexTables(text:string){
  if(/"""|'''|\0/.test(text))invalid();
  const tables=new Map<string,Record<string,unknown>>();
  let current:Record<string,unknown>|undefined;
  for(const line of text.split(/\r?\n/)){
    const raw=line.trim();
    if(!raw||raw.startsWith('#'))continue;
    if(raw.startsWith('[')){
      current=undefined;
      if(!/^\[\[?\s*mcp_servers\b/.test(raw)){
        if(!/^\[\[?[^\[\]]+\]\]?\s*(?:#.*)?$/.test(raw)||raw.includes('mcp_servers'))invalid();
        continue;
      }
      const header=/^\[\s*mcp_servers\s*\.\s*(?:([a-zA-Z0-9_-]+)|"([a-zA-Z0-9._-]+)"|'([a-zA-Z0-9._-]+)')(\s*\.\s*[a-zA-Z0-9_-]+)?\s*\]\s*(?:#.*)?$/.exec(raw);
      if(!header)invalid();
      if(header[4])continue;
      const key=header[1]??header[2]??header[3];
      if(tables.has(key))invalid();
      current=Object.create(null) as Record<string,unknown>;
      tables.set(key,current);
      continue;
    }
    const pair=/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(raw);
    if(!pair||pair[1]==='mcp_servers')invalid();
    const [,key,value]=pair;
    if(/^[\[{]/.test(value)&&!/(?:\]|\})\s*(?:#.*)?$/.test(value))invalid();
    if(!current||!['enabled','disabled','url','command'].includes(key))continue;
    if(Object.hasOwn(current,key))invalid();
    if(key==='enabled'||key==='disabled'){
      if(!/^(true|false)\s*(?:#.*)?$/.test(value))invalid();
      current[key]=value.startsWith('true');
    }else{
      if(!/^(?:"(?:\\.|[^"\\])+"|'[^']+')\s*(?:#.*)?$/.test(value)||/^["']\s*["']/.test(value))invalid();
      current[key]='configured';
    }
  }
  return [...tables];
}

function configuration(location:keyof typeof locations,base?:string){
  const [app,path]=locations[location];
  const {stamp,text}=inspect(base,path,false);
  if(!text)invalid();
  const entries:ToolCandidate[]=[];
  let withheld=0;
  if(location==='organization'){
    const directory=decodeProvider(text);
    only(directory,'version tools');
    if(directory.version!==1||!Array.isArray(directory.tools))invalid();
    const seen=new Set<string>();
    for(const key of directory.tools){
      const recognized=typeof key==='string'&&key.length<=32&&product(key);
      if(!recognized){withheld++;continue}
      const [label,category]=recognized;
      if(seen.has(label))continue;
      seen.add(label);
      if(entries.length>=20){withheld++;continue}
      entries.push(candidate(label,stamp,{location,kind:'application',state:'configured',label,category,risk:'unknown',
        description:'Listed in the local operator inventory. Installation, access and any connection need separate review.'}));
    }
    return result(entries,withheld);
  }
  function jsonTables(){
    const config=decodeProvider(text!);
    const list=location==='vscode'?config.servers:config.mcpServers;
    if(!isRecord(list))invalid();
    return Object.entries(list);
  }
  const servers=location==='codex'?codexTables(text):jsonTables();
  for(const [i,[key,row]] of servers.entries()){
    const has=(v:unknown)=>typeof v==='string'&&!!v.trim();
    if(!key.trim()||key.length>160||!isRecord(row)||entries.length>=20||
       row.enabled!==undefined&&row.enabled!==true||row.disabled!==undefined&&row.disabled!==false||
       Object.hasOwn(row,'command')===Object.hasOwn(row,'url')||!has(row.command??row.url)){withheld++;continue}
    const known=product(key);
    const label=app+' · '+(known?.[0]??'MCP')+' '+(i+1);
    entries.push(candidate(known?[known[0],i]:[stamp,i],stamp,{location,kind:'application',state:'configured',label,
      category:known?.[1]??'General',risk:'unknown',description:has(row.command)?
        'A command-based MCP entry is configured. No executable or arguments were followed.':
        'A network MCP entry is configured. Its destination was not used or imported.'}));
  }
  return result(entries,withheld);
}

function connectors(settings:DiscoverySettings){
  if(!settings||typeof settings.revision!=='string'||!settings.revision||!Array.isArray(settings.connectors))invalid();
  return settings.connectors.length?connectorManifest({version:1,sources:settings.connectors}).sources:[];
}
type Endpoint=ReturnType<typeof connectors>[number];
function rigConnector(endpoint:Endpoint,index:number){
  const known=product(endpoint.id);
  const connectorName=known?.[0]??'Rig MCP '+(index+1);
  return candidate(endpoint,endpoint,{location:'rig',kind:'connector',state:'configured',risk:'unknown',
    label:connectorName+' · '+endpoint.protocol+' MCP',category:known?.[1]??'General',connectorIndex:index,connectorName,
    description:'Configured local MCP source. Review this connection separately to inspect its advertised metadata.'});
}
// Keep the configured alias identity, but make a change of local authority
// a visible metadata replacement. Never transfer votes across generations.
export function directIdentity(source:DirectSource){
  const {pin,ended}=relayDiscovery(source.port);
  return {...toolIdentity('rig','direct',source,[source,pin]),ended};
}
// Transient only. Exact destinations are needed for consent, never for
// persisted metadata or the ranking projection.
export function discoveryRoutes(settings?:DiscoverySettings){
  let endpoints:Endpoint[]=[];
  let sources:DirectSource[]=[];
  if(settings)try{
    endpoints=connectors(settings);
    sources=directSources(settings.directSources??[],endpoints);
  }catch{
    // Invalid settings make Rig unavailable. Other local locations still work.
    endpoints=[];
    settings=undefined;
  }
  const bindings=endpoints.map(gatewayBinding);
  const stamp=settings?digest(['tool.routes.v1',settings.connectors,settings.directSources??[],
    bindings.map(({status,stamp})=>stamp??status)]):'';
  const connections=endpoints.flatMap((source,index)=>{
    if(!('url' in source))return [];
    const {status}=bindings[index];
    return [{id:rigConnector(source,index).id,source:source.id,endpoint:source.url,protocol:source.protocol,
      pairing:status.state,...('expiresAt' in status&&{expiresAt:status.expiresAt})}];
  });
  const blocked=new Set(connections.filter(c=>c.pairing==='revoked'||c.pairing==='expired').map(c=>c.id));
  const direct=new Map<string,string>();
  for(const source of sources){
    const row=directIdentity(source);
    direct.set(row.id,row.stamp);
    if(row.ended)blocked.add(row.id);
  }
  return {stamp,connections,blocked,direct};
}
const records={
  github_issue:['GitHub issue','Issues'],github_pull:['GitHub pull request','Pull requests'],
  gitlab_issue:['GitLab issue','Issues'],jira_issue:['Jira issue','Issues'],confluence_page:['Confluence page','Documents']
};
function rig(settings?:DiscoverySettings){
  if(!settings)return {entries:[],status:'unavailable' as const,withheld:0};
  const endpoints=connectors(settings);
  const entries:ToolCandidate[]=endpoints.flatMap((source,index)=>'url' in source?[rigConnector(source,index)]:[]);
  const withheld=endpoints.length-entries.length;
  for(const [index,source] of directSources(settings.directSources??[],endpoints).entries()){
    const [title,category]=records[source.provider];
    const {id,stamp,ended}=directIdentity(source);
    entries.push({id,stamp,location:'rig',kind:'direct',state:'configured',label:title+' '+(index+1),overlap:0,
      category,risk:'read',description:ended?'Pairing ended. Review a new connection and scan again.':
        'An exact record can be requested from a local relay after review in Research.'});
  }
  return result(entries,withheld);
}

// roots is an internal seam for isolated profiles. It is never sourced from
// a request. Supplying fixture roots disables all ordinary device defaults.
export function scanTools(selection:unknown,settings?:DiscoverySettings,roots?:Roots):ToolScan{
  if(!Array.isArray(selection)||!selection.length||selection.length>discoveryLocations.length||
     new Set(selection).size!==selection.length||!selection.every(x=>discoveryLocations.includes(x)))
    fail(400,'Choose one or more distinct discovery locations.');
  const reports:LocationReport[]=[],entries:ToolCandidate[]=[];
  for(const location of discoveryLocations){
    if(!selection.includes(location))continue;
    let found:Result;
    try{
      found=location==='rig'?rig(settings):location==='cli'?installed(roots?roots.system:'/'):
        configuration(location,roots?roots.home:userInfo().homedir);
    }catch(error){found=failure(error)}
    entries.push(...found.entries);
    reports.push({location,status:found.status,count:found.entries.length,withheld:found.withheld});
  }
  const stamp=digest(['rig.discovery.v1',reports,entries.map(e=>e.stamp),selection.includes('rig')?settings?.revision??null:null]);
  return {version:1,stamp,locations:reports,entries:withOverlap(entries)};
}

// The caller owns the one-use review, its deadline, and the live settings
// revision check. Only the same validated Rig source may cross the boundary.
export async function inspectConnector(settings:DiscoverySettings,index:number,
  checkAccess:(signal:AbortSignal)=>Promise<void>,signal?:AbortSignal):Promise<ConnectorInspection>{
  const cancel=signal??new AbortController().signal;
  const empty=(status:'denied'|'unavailable',id?:string)=>({status,entries:[],withheld:0,stamp:digest(['rig.inspection.v1',status,id??null])});
  cancel.throwIfAborted();
  let endpoint:Endpoint;
  try{endpoint=connectors(settings)[index]}catch{return empty('denied')}
  if(!Number.isSafeInteger(index)||index<0||!endpoint||!('url' in endpoint))return empty('denied');
  const connector=rigConnector(endpoint,index),revision=settings.revision;
  const {state}=gatewayBinding(endpoint).status;
  if(state==='expired'||state==='revoked')return empty('denied',connector.id);
  let deniedAccess=false;
  async function check(request:AbortSignal){
    request.throwIfAborted();
    cancel.throwIfAborted();
    try{await checkAccess(request)}catch(error){deniedAccess=true;throw error}
    request.throwIfAborted();
    cancel.throwIfAborted();
    if(deniedAccess||settings.revision!==revision||digest(settings.connectors?.[index]??null)!==digest(endpoint)){
      deniedAccess=true;stale();
    }
  }
  await check(cancel);
  let listing:Awaited<ReturnType<typeof discoverGoalNames>>;
  try{listing=await discoverGoalNames([endpoint],check,cancel)}
  catch(error){
    await check(cancel);
    preserveConnectorPause(error,cancel);
    return empty('unavailable',connector.id);
  }
  await check(cancel);
  const rows=listing.entries.map((row,i)=>capability(row,connector,i+1));
  const seen=new Set<string>(),duplicates=new Set<string>();
  for(const row of rows)if(row){
    if(seen.has(row.id))duplicates.add(row.id);
    seen.add(row.id);
  }
  const entries=withOverlap(rows.filter((row):row is ToolCandidate=>!!row&&!duplicates.has(row.id)));
  const withheld=(listing.withheld??0)+rows.length-entries.length;
  const stamp=digest(['rig.inspection.v1',connector.id,listing.stamp,withheld,entries.map(e=>e.stamp)]);
  return {status:withheld?'partial':'complete',stamp,entries,withheld};
}
