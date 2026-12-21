import type {DatabaseSync} from 'node:sqlite';
import {digest,fail,missing,only,stale,textField,type Data} from '../contracts.ts';
import {directSources} from '../direct/catalog.ts';
import {connectorManifest,type discoverGoalNames} from '../lab/manifest.ts';
import {directIdentity,discoveryRoutes,scanTools,inspectConnector,rankTools,type ToolScan,type DiscoverySettings,type ConnectorInspection} from './discovery.ts';
import {capability,usageWeight,withOverlap,type ToolCandidate,type ToolUsage} from './tools.ts';

export const toolsSchema=`
CREATE TABLE private_tool_catalog(
 principal TEXT PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL, stamp TEXT NOT NULL
) STRICT;
`;
type Saved=ToolCandidate & ToolUsage & {
 decision:'kept'|'ignored'; verifiedAt:number; proven:boolean; routes?:string;parent?:string;
};
type Review={
 principal:string;started:number;until:number;expiresAt:number;basis:string;scan:ToolScan;routes?:string;settingsRevision?:string;
 inspections:Map<string,ConnectorInspection>;
};
type Access={
 principal:string;settings:()=>DiscoverySettings|undefined;
 verify:(context:string)=>void;
 issue:(type:string,context:string,value:Data,ttl:number)=>string;
 resolve:(key:string,type:string,context:string)=>Data;
 drop:(key:string)=>void;
};
const ttl=600_000;
type Routes=ReturnType<typeof discoveryRoutes>;
const toolKey=(e:Pick<ToolCandidate,'id'|'stamp'>)=>e.id+'.'+e.stamp;
const children=(r:Review)=>[...r.inspections.values()].flatMap(row=>row.entries);
const within=(r:Review)=>performance.now()<r.until&&Date.now()>=r.started&&Date.now()<r.expiresAt;
const changedRelay=(e:ToolCandidate,routes:Routes)=>e.kind==='direct'&&routes.direct.get(e.id)!==e.stamp;

// This journal contains display-safe metadata and bounded votes. It never
// grants access, submits a tool call, stores a URI or retains a task/query.
export function toolCatalog(db:DatabaseSync,access:Access,roots?:{home?:string;system?:string}){
 const {principal}=access;
 const seen=new Map<string,Set<string>>();
 function read(){
   const row=db.prepare('SELECT * FROM private_tool_catalog WHERE principal=?').get(principal);
   const entries:Saved[]=row?JSON.parse(String(row.body)):[];
   const revision=Number(row?.revision??0);
   const basis=digest(['tool.catalog.v1',principal,revision,entries]);
   if(row&&basis!==row.stamp)stale();
   return {entries,revision,basis};
 }
 function commit(entries:Saved[],prior:number){
   if(entries.length>256)fail(413,'Keep or ignore up to 256 entries across all locations. Forget older entries to make room.');
   const revision=prior+1,stamp=digest(['tool.catalog.v1',principal,revision,entries]);
   if(db.prepare(`INSERT INTO private_tool_catalog VALUES(?,?,?,?)
     ON CONFLICT(principal) DO UPDATE SET revision=excluded.revision,body=excluded.body,stamp=excluded.stamp
     WHERE private_tool_catalog.revision=?`).run(principal,revision,JSON.stringify(entries),stamp,prior).changes!==1)stale();
   return {revision:String(revision)};
 }
 function observe(scan:ToolScan){
   for(const row of scan.locations){
     seen.set(row.location,new Set(scan.entries.filter(e=>e.location===row.location).map(toolKey)));
     if(row.location==='rig')for(const key of seen.keys())if(key.startsWith('rig.'))seen.delete(key);
   }
 }
 function outOfDate(row:Saved,routes:Routes,now:number){
   if(row.verifiedAt>now||now-row.verifiedAt>86_400_000||changedRelay(row,routes)||
     row.location==='rig'&&(row.routes!==routes.stamp||routes.blocked.has(row.parent??row.id)))return true;
   if(row.parent&&!seen.get('rig.'+row.parent)?.has(toolKey(row)))return true;
   return !row.parent&&seen.has(row.location)&&!seen.get(row.location)!.has(toolKey(row));
 }
 function offer(context:string,r:Review,routes:Routes){
   if(!within(r)||r.scan.entries.some(e=>changedRelay(e,routes)))stale();
   const entries=withOverlap([...r.scan.entries,...children(r)]);
   if(new Set(entries.map(e=>e.id)).size!==entries.length)fail(409,'Duplicate tool identities. Review fewer locations.');
   if(Buffer.byteLength(JSON.stringify(entries))>768*1024)fail(413,'Review fewer locations or connectors at a time.');
   const review=access.issue('discovery-preview',context,r,r.until-performance.now());
   const inspections=[...r.inspections].map(([id,{status,withheld}])=>({id,status,withheld}));
   return {...r.scan,review,basis:r.basis,inspections,entries,expiresAt:r.expiresAt,
     connections:routes.connections.filter(c=>r.scan.entries.some(row=>row.id===c.id))};
 }
 function check(r:Review,context:string,checkFiles=false){
   access.verify(context);
   if(r.principal!==principal||!within(r)||r.basis!==read().basis)stale();
   const settings=r.routes===undefined?undefined:access.settings(),selected=r.scan.locations.map(row=>row.location);
   if(checkFiles&&scanTools(selected,settings,roots).stamp!==r.scan.stamp)stale();
   const routes=discoveryRoutes(settings);
   if(!within(r)||r.routes!==undefined&&(routes.stamp!==r.routes||settings?.revision!==r.settingsRevision||
     r.scan.entries.some(e=>changedRelay(e,routes))))stale();
   return {settings,routes};
 }
 function scan(a:Data){
   access.verify(a.contextId);
   const settings=access.settings(),scan=scanTools(a.locations,settings,roots);
   const rig=scan.locations.some(row=>row.location==='rig');
   const routes=discoveryRoutes(rig?settings:undefined);
   const started=Date.now(),expiresAt=Math.min(started+ttl,...routes.connections.flatMap(c=>
     c.pairing==='paired'&&c.expiresAt!==undefined?[c.expiresAt]:[]));
   observe(scan);
   return offer(a.contextId,{principal,started,expiresAt,until:performance.now()+(expiresAt-started),
     basis:read().basis,scan,inspections:new Map(),...(rig&&{routes:routes.stamp,settingsRevision:settings?.revision})},routes);
 }
 async function inspect(a:Data,signal?:AbortSignal){
   const {review,contextId}=a;
   const r=access.resolve(review,'discovery-preview',contextId) as Review;
   const {settings}=check(r,contextId,true);
   const row=r.scan.entries.find(row=>row.id===a.id);
   if(!settings||row?.location!=='rig'||row.kind!=='connector'||row.connectorIndex===undefined)missing();
   access.drop(review);
   const live=async(s:AbortSignal)=>{
     s.throwIfAborted();
     check(r,contextId);
   };
   const result=await inspectConnector(settings,row.connectorIndex,live,signal);
   const {routes}=check(r,contextId,true);
   r.inspections.set(row.id,result);
   seen.set('rig.'+row.id,new Set(result.entries.map(toolKey)));
   return offer(contextId,r,routes);
 }
 function local(op:string,a:Data){
   const {contextId}=a;
   access.verify(contextId);
   const {entries,basis,revision}=read(),now=Date.now();
   if(op==='discovery.list'){
     const routes=discoveryRoutes(access.settings());
     const usable=entries.filter(e=>e.decision==='kept'&&!outOfDate(e,routes,now));
     const rank=rankTools(usable,textField(a.query??'',500,true),usable);
     const byKey=new Map(rank.map(e=>[toolKey(e),e]));
     const visible=entries.map(row=>{
       const {routes:_,parent,...display}=row,stale=outOfDate(row,routes,now);
       const fit=byKey.get(toolKey(row));
       if(changedRelay(row,routes)){
         display.proven=false;
         display.useful=display.lessUseful=0;
         delete display.cost;
       }
       return {...display,stale,matched:fit?.matched===true,score:fit?.score??-1000,reason:fit?.reason??(stale?'Rescan to verify':row.decision==='ignored'?'Ignored':'Outside the task scope')};
     }).sort((a,b)=>b.score-a.score||a.label.localeCompare(b.label));
     return {basis,entries:visible,locations:[...new Set(entries.map(e=>e.location))]};
   }
   if(op==='discovery.save'){
     const r=access.resolve(a.review,'discovery-preview',contextId) as Review;
     const {routes}=check(r,contextId,true);
     const choices=a.decisions;
     if(!Array.isArray(choices)||choices.length>256)fail(400,'Choose up to 256 tools.');
     const old=new Map(entries.map(e=>[toolKey(e),e]));
     const locations=new Set(r.scan.locations.map(row=>row.location));
     const next=entries.filter(row=>!locations.has(row.location));
     const offered=new Map([...r.scan.entries,...children(r)].map(e=>[e.id,e]));
     const parents=new Map<string,string>();
     for(const [id,inspection] of r.inspections)for(const child of inspection.entries)parents.set(child.id,id);
     for(const choice of choices){
       only(choice,'id stamp decision');
       const e=offered.get(choice.id);
       if(!e||choice.stamp!==e.stamp||!['kept','ignored'].includes(choice.decision))stale();
       offered.delete(choice.id);
       const parent=parents.get(e.id);
       if(parent&&!seen.get('rig.'+parent)?.has(toolKey(e)))stale();
       const prior=old.get(toolKey(e)),keep=choice.decision==='kept'&&prior?.decision==='kept'&&
         (e.location!=='rig'||prior.routes===routes.stamp&&!routes.blocked.has(parent??e.id));
       next.push({...e,decision:choice.decision,verifiedAt:r.started,...(parent&&{parent}),...(e.location==='rig'&&{routes:routes.stamp}),
          useful:keep?prior!.useful:0,lessUseful:keep?prior!.lessUseful:0,proven:!!keep&&prior!.proven,
          ...(keep&&prior!.cost&&{cost:prior!.cost})});
     }
     if(!within(r))stale();
     const result=commit(withOverlap(next) as Saved[],revision);
     access.drop(a.review);
     return result;
   }
   if(a.basis!==basis)stale();
   const entry=entries.find(e=>e.id===a.id&&e.stamp===a.stamp);
   if(!entry)missing();
   if(op==='discovery.forget')return commit(withOverlap(entries.filter(e=>e!==entry&&e.parent!==entry.id)) as Saved[],revision);
   if(op!=='discovery.feedback'||typeof a.useful!=='boolean'||entry.decision!=='kept'||outOfDate(entry,discoveryRoutes(access.settings()),now))stale();
   const key=a.useful?'useful':'lessUseful';
   entry[key]=Math.min(20,entry[key]+1);
   return commit(entries,revision);
 }
 // Private tie-breaks only. Never use a label, a connector's rating or a
 // previous configuration as evidence about a particular capability.
 function weights(settings:DiscoverySettings){
   const routes=discoveryRoutes(settings),now=Date.now();
   const scores=new Map<string,number>();
   for(const row of read().entries){
     if(row.location!=='rig'||row.decision!=='kept'||outOfDate(row,routes,now))continue;
     const {feedback,cost}=usageWeight(row);
     if(feedback+cost)scores.set(toolKey(row),feedback+cost);
   }
   return scores;
 }
 function directPreferences(context:string){
   access.verify(context);
   const settings=access.settings(),result=new Map<string,number>();
   if(settings?.directSources?.length){
     const scores=weights(settings);
     for(const source of directSources(settings.directSources,settings.connectors)){
       const score=scores.get(toolKey(directIdentity(source)));
       if(score)result.set(digest(source),score);
     }
   }
   return result;
 }
 // Other authorized listings can invalidate an earlier inspection, never
 // approve new capabilities. Only compare the endpoints actually listed.
 function listed(context:string,sources:readonly unknown[],listing:Awaited<ReturnType<typeof discoverGoalNames>>){
   access.verify(context);
   const settings=access.settings();
   if(!settings?.connectors.length||!sources.length)return;
   const endpoints=connectorManifest({version:1,sources:settings.connectors}).sources;
   const rig=scanTools(['rig'],settings).entries;
   const scores=weights(settings),preferences=new Map<object,number>();
   for(const source of sources){
     const index=endpoints.findIndex(e=>'url' in e&&digest(e)===digest(source));
     if(index<0)continue;
     const connector=rig.find(row=>row.connectorIndex===index);
     if(!connector)continue;
     const inspected=seen.get('rig.'+connector.id);
     if(!inspected?.size)continue;
     const current=new Set<string>();
     for(const [i,row] of listing.entries.entries()){
       if(row.source!==endpoints[index].id)continue;
       const entry=capability(row,connector,i+1);
       if(!entry)continue;
       const key=toolKey(entry);
       current.add(key);
       const score=scores.get(key);
       if(score&&inspected.has(key))preferences.set(row,score);
     }
     for(const key of inspected)if(!current.has(key))inspected.delete(key);
   }
   // Object identity pins these weights to this listing alone. The ranking
   // functions never receive saved rows, votes or private endpoint stamps.
   return preferences;
 }
 // Only called after a successful, independently authorized Research read.
 // A vote or an advertised capability is never proof of actual use.
 function observed(context:string,result:Data,elapsed:number){
   access.verify(context);
   const settings=access.settings();
   if(!settings||result.limited||!Array.isArray(result.passages)||!result.passages.length)return;
   const routes=discoveryRoutes(settings),now=Date.now(),matches=new Set<string>();
   if(result.target){
     const sources=directSources(settings.directSources??[],settings.connectors);
     for(const source of sources){
       const {id,...fields}=source;
       const {number,...actual}=result.target;
       if(digest(fields)!==digest(actual))continue;
       const identity=directIdentity(source);
       if(!identity.ended&&routes.direct.get(identity.id)===identity.stamp)matches.add(identity.id);
     }
   }else if(result.source&&result.stamp){
     const rig=scanTools(['rig'],settings).entries;
     const endpoints=connectorManifest({version:1,sources:settings.connectors}).sources;
     const index=endpoints.findIndex(e=>e.id===result.source&&'url' in e&&e.url===result.endpoint);
     const connector=rig.find(e=>e.connectorIndex===index);
     if(!connector)return;
     matches.add(connector.id);
     const {entries}=read();
     for(const row of entries)if(row.readable&&row.parent===connector.id&&
       row.stamp===digest(['rig.tool.metadata.v1',row.id,[connector.stamp,result.stamp,true]]))matches.add(row.id);
   }
   if(!matches.size)return;
   const {entries,revision}=read();
   let modified=false;
   for(const row of entries){
     if(!matches.has(row.id)||row.decision!=='kept'||outOfDate(row,routes,now))continue;
     row.proven=true;
     row.cost=elapsed>3000?'high':'low';
     modified=true;
   }
   if(modified)commit(entries,revision);
 }
 return {local,scan,inspect,observed,listed,directPreferences};
}
