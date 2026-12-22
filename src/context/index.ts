import {createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {canonical,fail,id,missing,only,stale,textField,type Data} from '../contracts.ts';
import {impactPath,inspectImpact} from '../impact/index.ts';
import {sensitive} from '../retrieval/runtime-rank.ts';
import {sensitiveModelInput} from '../source-checks.ts';
import {
  choice,directions,edgeSummary,fileRecipe,hash,mapId,nodeSummary,numberField,opaqueId,optText,pathField,recipe,sourceRecipe,relationKinds,snapshotInput,
  sourceKinds,type Binding,type Citation,type Edge,type Entity,type Facts,type LocalCheckout,type MappedFile,type Node,type NodeSummary,type Relation,type Snapshot
} from './model.ts';
import {buildGraph} from './graph.ts';
import {deploymentObservation, remoteObservation, revisionComparisons} from './revisions.ts';
import {contextSchema as mapSchema,impactRunSchema} from './schema.ts';
import {extractFacts,staticFactRole,type StaticFacts} from './static.ts';

export const contextSchema=mapSchema+impactRunSchema;
const cursorKey=randomBytes(32);
const signed=(body:string)=>createHmac('sha256',cursorKey).update(body).digest();
const tokenTtl=5*60_000,maxSources=24;
const keyWhere='project_id=? AND principal=?';

type SourceRow={binding:string;fingerprint:string|null;entities:string;relations:string};
type NodeRow=NodeSummary&{body?:string};
type EdgeRow={id:string;from:string;to:string;kind:Edge['kind'];certainty:Edge['certainty']};

function evidenceRevision(source:Binding,path:string,evidenceId:string,blobId:string){
  // The file ID already pins its first admission, including after withdrawal.
  // Retain those existing citations. When the same ID spans later admissions,
  // bind the current version too, even if the reported ref and bytes match.
  return evidenceId===mapId(source.id,path,source.version)?hash(source.revision,blobId):
    hash('map.file.v2',source.version,source.revision,blobId);
}

// A local display handle for the binding, independent of its changing
// contents. Never expose its root, reference, checkout or tracking grant.
function snapshotRefs(project:string,sources:Binding[]){
  const pins=sources.filter(s=>s.mode==='snapshot').map(s=>({id:s.id,pin:hash('snapshot.source.v1',project,s.id)}));
  return Object.fromEntries(pins.map(({id,pin})=>{
    let length=12;
    while(pins.some(other=>other.id!==id&&other.pin.startsWith(pin.slice(0,length)))){
      if(length>=pin.length)stale();
      length+=4;
    }
    return [id,pin.slice(0,length)];
  }));
}
function snapshotLabel(source:Binding){
  const kind={repo:'Repository',folder:'Folder',link:'Link',service:'Service'}[source.kind];
  const name=source.name;
  return /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._()-]{0,79}$/u.test(name)&&name===name.trim()&&
    !sensitive(name)&&!sensitiveModelInput(name)?kind+' · '+name:kind;
}

function safeReference(value:unknown):string|null{
  const ref=optText(value,360);
  if(ref===null)return null;
  if(/^[\w@.-][\w@./:#-]*$/.test(ref)&&!ref.includes('://')&&!ref.split('/').includes('..')&&!/^[A-Za-z]:/.test(ref))return ref;
  try{
    const url=new URL(ref);
    if(url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash)return url.href;
  }catch{/* An invalid reference is rejected below. */}
  return fail(400,'Use an opaque identifier or a credential-free HTTPS reference.');
}

// Old maps remain dormant across a relink, just like private source drafts.
// No prior checkout view, admission or citation is valid in a new epoch.
export function mapAuthority(db:DatabaseSync,p:string,actor:string){
  const generation=db.prepare('SELECT generation FROM root_identity WHERE project_id=?').get(p)?.generation;
  if(!generation)missing();
  return actor+'@'+String(generation);
}
export function projectContext(db:DatabaseSync,p:string,actor:string,contextId='local'){
  return mapForAuthority(db,p,mapAuthority(db,p,actor),contextId,actor);
}

// A confirmed authority change may have already advanced the checkout epoch.
// Withdraw only evidence covered by this actor's own stored tracking grants.
export function withdrawTrackedProject(db:DatabaseSync,p:string,actor:string,grantId?:string){
  const rows=db.prepare('SELECT principal,source_id FROM adaptive_map_tracking WHERE project_id=? AND owner=?'+
    (grantId?' AND grant_id=?':'')).all(p,actor,...(grantId?[grantId]:[]));
  const byAuthority=new Map<string,string[]>();
  for(const row of rows){
    const key=String(row.principal),ids=byAuthority.get(key)??[];
    ids.push(String(row.source_id));byAuthority.set(key,ids);
  }
  for(const [principal,ids] of byAuthority)mapForAuthority(db,p,principal,'local').invalidateTracked(ids);
}
function mapForAuthority(db:DatabaseSync,p:string,principal:string,contextId:string,actor?:string){
  const scoped=[p,principal];
  const readGeneration=()=>Number(db.prepare('SELECT generation FROM adaptive_map_heads WHERE '+keyWhere).get(...scoped)?.generation??0);
  function pin(candidate:unknown,current:number,required=false){
    if(candidate===undefined&&!required)return;
    if(numberField(candidate,0,Number.MAX_SAFE_INTEGER)!==current)stale();
  }
  function sourceRows():SourceRow[]{
    return db.prepare('SELECT binding,fingerprint,entities,relations FROM adaptive_map_sources WHERE '+keyWhere+' ORDER BY id').all(...scoped) as SourceRow[];
  }
  function sourceRow(sourceId:string):SourceRow{
    const row=db.prepare('SELECT binding,fingerprint,entities,relations FROM adaptive_map_sources WHERE '+keyWhere+' AND id=?').get(...scoped,sourceId) as SourceRow|undefined;
    if(!row)missing();
    return row;
  }
  const bindingOf=(row:SourceRow):Binding=>JSON.parse(row.binding);
  function bindings(){return sourceRows().map(bindingOf)}
  // A failed tracked read withdraws its bytes. Only a still-authorized
  // selection awaiting another check can leave a gap in a fresh search.
  // A stopped, expired or untracked reference is outside that search.
  const withdrawn=(s:Binding)=>s.kind==='repo'&&s.mode==='reference'&&s.revision===null&&!!s.checkoutFence;
  function waitingSelections(admitted:Binding[]){
    const waiting=new Map<string,string>();
    if(!actor||!admitted.some(withdrawn))return waiting;
    const rows=db.prepare(`SELECT source_id,grant_id FROM adaptive_map_tracking
      WHERE ${keyWhere} AND owner=? AND status='waiting'`).all(...scoped,actor);
    for(const row of rows){
      if(admitted.some(s=>withdrawn(s)&&s.id===row.source_id))waiting.set(String(row.source_id),String(row.grant_id));
    }
    return waiting;
  }
  function fileRows(sourceId:string):MappedFile[]{
    return db.prepare(`SELECT f.path,f.language,f.service,f.blob_id AS blobId,b.facts
      FROM adaptive_map_files f JOIN adaptive_map_blobs b
      ON b.project_id=f.project_id AND b.principal=f.principal AND b.source_id=f.source_id AND b.id=f.blob_id
      WHERE f.project_id=? AND f.principal=? AND f.source_id=? ORDER BY f.path`).all(...scoped,sourceId)
      .map(r=>{
        const path=String(r.path),language=String(r.language);
        let facts:StaticFacts=JSON.parse(String(r.facts));
        // A different source may trigger the first graph rebuild after an
        // upgrade. Do not carry a legacy manifest without its resolution
        // controls, or code references from a document, into the new graph.
        const role=staticFactRole(path,language);
        if(role==='unsupported')facts=extractFacts('',path,language);
        else if((role==='package.json'||role==='go.mod')&&!facts.dependencyScope)facts={references:[],partial:true};
        else if(/^(?:json|ya?ml|toml|graphql)$/.test(role))facts.references=facts.references.filter(ref=>ref.kind==='uses');
        return {path,language,service:r.service===null?null:String(r.service),blobId:String(r.blobId),facts};
      });
  }

  function publish(previous:number){
    const snapshots:Snapshot[]=sourceRows().map(row=>{
      const binding=bindingOf(row);
      return {binding,entities:JSON.parse(row.entities) as Entity[],relations:JSON.parse(row.relations) as Relation[],files:fileRows(binding.id)};
    });
    const graph=buildGraph(p,principal,snapshots);
    const priorNodes=new Map(db.prepare('SELECT id,body FROM adaptive_map_nodes WHERE '+keyWhere).all(...scoped)
      .map(row=>[String(row.id),String(row.body)]));
    const priorEdges=new Map(db.prepare('SELECT id,body FROM adaptive_map_edges WHERE '+keyWhere).all(...scoped)
      .map(row=>[String(row.id),String(row.body)]));
    const currentNodes=new Set(graph.nodes.map(n=>n.id)),currentEdges=new Set(graph.edges.map(e=>e.id));
    const dropEdge=db.prepare('DELETE FROM adaptive_map_edges WHERE '+keyWhere+' AND id=?');
    const dropNode=db.prepare('DELETE FROM adaptive_map_nodes WHERE '+keyWhere+' AND id=?');
    const putNode=db.prepare(`INSERT INTO adaptive_map_nodes VALUES(?,?,?,?,?,?) ON CONFLICT(project_id,principal,id)
      DO UPDATE SET kind=excluded.kind,name=excluded.name,body=excluded.body`);
    const putEdge=db.prepare(`INSERT INTO adaptive_map_edges VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id,principal,id)
      DO UPDATE SET certainty=excluded.certainty,body=excluded.body`);
    let invalidated=0;
    for(const key of priorEdges.keys())if(!currentEdges.has(key)){dropEdge.run(...scoped,key);invalidated++}
    for(const key of priorNodes.keys())if(!currentNodes.has(key)){dropNode.run(...scoped,key);invalidated++}
    for(const node of graph.nodes){
      const body=JSON.stringify(node),prior=priorNodes.get(node.id);
      if(body!==prior){
        if(prior!==undefined)invalidated++;
        putNode.run(...scoped,node.id,node.kind,node.name,body);
      }
    }
    for(const edge of graph.edges){
      const body=JSON.stringify(edge),prior=priorEdges.get(edge.id);
      if(body!==prior){
        if(prior!==undefined)invalidated++;
        putEdge.run(...scoped,edge.id,edge.from,edge.to,edge.kind,edge.certainty,edge.environment,Number(edge.serviceTransition),body);
      }
    }
    const generation=previous+1;
    db.prepare(`INSERT INTO adaptive_map_heads VALUES(?,?,?,?,?) ON CONFLICT(project_id,principal)
      DO UPDATE SET generation=excluded.generation,unresolved=excluded.unresolved,truncated=excluded.truncated`)
      .run(...scoped,generation,graph.unresolved,Number(graph.truncated));
    const manifest=snapshots.map(({binding,files,entities,relations})=>({
      sourceId:binding.id,revision:binding.revision,checkedAt:binding.checkedAt,expiresAt:binding.expiresAt,
      artifacts:files.map(file=>({path:file.path,id:file.blobId,language:file.language,service:file.service})),
      semantics:hash(entities,relations),gaps:binding.gaps,
      checkout:binding.checkout,remote:binding.remote,deployment:binding.deployment
    }));
    db.prepare('INSERT INTO adaptive_map_generations VALUES(?,?,?,?,?,?)').run(...scoped,generation,recipe,JSON.stringify(manifest),Date.now());
    db.prepare('DELETE FROM adaptive_map_generations WHERE '+keyWhere+' AND generation<?').run(...scoped,generation-15);
    db.prepare('DELETE FROM adaptive_map_impacts WHERE '+keyWhere).run(...scoped);
    return {generation,invalidated};
  }

  function makeCursor(generation:number,query:string,offset:number){
    const body=Buffer.from(JSON.stringify({generation,query,offset,expires:Date.now()+tokenTtl})).toString('base64url');
    return body+'.'+signed(body).toString('base64url');
  }
  function offsetOf(value:unknown,generation:number,query:string){
    if(value===undefined||value===null)return 0;
    if(typeof value!=='string'||value.length>768||!/^[-_\w]+\.[-_\w]+$/.test(value))fail(400,'Invalid context cursor.');
    const [body,signature]=value.split('.');
    const incoming=Buffer.from(signature,'base64url'),valid=signed(body);
    if(incoming.length!==valid.length||!timingSafeEqual(incoming,valid))stale();
    const token=JSON.parse(Buffer.from(body,'base64url').toString('utf8'));
    if(token.generation!==generation||token.query!==query||token.expires<=Date.now())stale();
    return numberField(token.offset,0,8000);
  }

  function nodeAt(id:string):Node|null{
    const row=db.prepare('SELECT body FROM adaptive_map_nodes WHERE '+keyWhere+' AND id=?').get(...scoped,id);
    return row?JSON.parse(String(row.body)):null;
  }
  function edgeAt(id:string):Edge|null{
    const row=db.prepare('SELECT body FROM adaptive_map_edges WHERE '+keyWhere+' AND id=?').get(...scoped,id);
    return row?JSON.parse(String(row.body)):null;
  }
  function nodePage(limit:number,offset:number,environment:string|null,edgeKind:string|null){
    const filter=environment?" AND json_extract(body,'$.environment')=?":'';
    const edge= edgeKind?' AND kind=?':'';
    return db.prepare('SELECT id,name,kind FROM adaptive_map_nodes WHERE '+keyWhere+filter+edge+
      " ORDER BY (kind='service') DESC,kind,name,id LIMIT ? OFFSET ?").all(...scoped,...(environment?[environment]:[]),...(edgeKind?[edgeKind]:[]),limit,offset) as NodeRow[];
  }
  function neighbors(a:Data,generation:number){
    only(a,'nodeId generation direction kind environment limit cursor');
    pin(a.generation,generation);
    const nodeId=a.nodeId===undefined?null:opaqueId(a.nodeId),kind=optText(a.kind,60),environment=optText(a.environment,60);
    const direction=a.direction===undefined?'both':choice(a.direction,directions);
    const limit=a.limit===undefined?20:numberField(a.limit,1,20);
    const query=hash(p,principal,contextId,'neighbors',nodeId,kind,environment,direction,limit);
    const offset=offsetOf(a.cursor,generation,query);
    let nodes:NodeSummary[],edges:EdgeRow[]=[],more:boolean;
    if(nodeId){
      if(!nodeAt(nodeId))missing();
      if(kind)choice(kind,relationKinds);
      const side=direction==='incoming'?'to_id=?':direction==='outgoing'?'from_id=?':'(from_id=? OR to_id=?)';
      const sql=`SELECT id,from_id AS "from",to_id AS "to",kind,certainty FROM adaptive_map_edges WHERE ${keyWhere}
        AND ${side}${kind?' AND kind=?':''}${environment?' AND environment=?':''} ORDER BY id LIMIT ? OFFSET ?`;
      const result=db.prepare(sql).all(...scoped,nodeId,...(direction==='both'?[nodeId]:[]),...(kind?[kind]:[]),
        ...(environment?[environment]:[]),limit+1,offset) as EdgeRow[];
      more=result.length>limit;
      edges=result.slice(0,limit);
      const ids=new Set(edges.map(edge=>edge.from===nodeId?edge.to:edge.from));
      const label=db.prepare('SELECT id,name,kind FROM adaptive_map_nodes WHERE '+keyWhere+' AND id=?');
      nodes=[...ids].map(neighborId=>label.get(...scoped,neighborId) as NodeSummary);
    }else{
      const result=nodePage(limit+1,offset,environment,kind);
      more=result.length>limit;
      nodes=result.slice(0,limit);
    }
    return {generation,nodes,edges,cursor:more?makeCursor(generation,query,offset+limit):null};
  }

  function evidenceFor(cite:Citation,sources:Map<string,Binding>,excerpt=false,asOf=Date.now()){
    const {sourceId,path,line,note}=cite;
    const source=sources.get(sourceId);
    if(!source)missing();
    const expired=source.expiresAt!==null&&source.expiresAt<=asOf;
    // Identical bytes can be withdrawn and later re-admitted. Keep graph
    // addresses stable while binding displayed citations to this admission.
    const meta={id:mapId('citation.v2',cite.id,source.version),sourceId,path,line,note:excerpt&&!expired?note:null,revision:source.revision,checkedAt:source.checkedAt,
      freshness:expired?'stale':source.mode==='snapshot'&&source.revision?'snapshot':'reference'};
    if(!excerpt||!path||!cite.artifact||expired)return meta;
    const row=db.prepare(`SELECT b.content FROM adaptive_map_files f JOIN adaptive_map_blobs b
      ON b.project_id=f.project_id AND b.principal=f.principal AND b.source_id=f.source_id AND b.id=f.blob_id
      WHERE f.project_id=? AND f.principal=? AND f.source_id=? AND f.path=? AND b.id=?`).get(...scoped,sourceId,path,cite.artifact);
    if(!row)return meta;
    const lines=String(row.content).split(/\r\n|\n|\r/);
    const index=(line??1)-1;
    if(index>=lines.length)return meta;
    const selected=lines.slice(Math.max(0,index-1),index+2).join('\n');
    // A minified preceding line must never displace the cited line.
    const focus=selected.length<=1200?selected:lines[index];
    return {...meta,excerpt:focus.length<=1200?focus:focus.slice(0,1199).toWellFormed()+'…'};
  }
  function detail(a:Data,generation:number){
    only(a,'nodeId edgeId generation');
    pin(a.generation,generation);
    if((a.nodeId===undefined)===(a.edgeId===undefined))fail(400,'Choose one graph item.');
    const now=Date.now(),sources=new Map(bindings().map(b=>[b.id,b]));
    if(a.edgeId!==undefined){
      const edge=edgeAt(opaqueId(a.edgeId));
      if(!edge)missing();
      const {citations,...fields}=edge;
      return {generation,edge:fields,evidence:citations.map(cite=>evidenceFor(cite,sources,true,now))};
    }
    const node=nodeAt(opaqueId(a.nodeId));
    if(!node)missing();
    const {citations,...fields}=node;
    return {generation,node:fields,evidence:citations.map(cite=>evidenceFor(cite,sources,true,now))};
  }

  function impact(a:Data,generation:number){
    only(a,'nodeId generation direction depth change baseline candidate environment limit cursor');
    pin(a.generation,generation);
    const selected=nodeAt(opaqueId(a.nodeId));
    if(!selected)missing();
    const direction=a.direction===undefined?'both':choice(a.direction,directions);
    const depth=a.depth===undefined?1:numberField(a.depth,1,3),limit=a.limit===undefined?20:numberField(a.limit,1,20);
    const environment=optText(a.environment,60),change=optText(a.change,1800);
    const baseline=optText(a.baseline,160),candidate=optText(a.candidate,160);
    const now=Date.now(),sources=new Map(bindings().map(b=>[b.id,b]));
    const staleSources=[...sources.values()].filter(b=>b.expiresAt!==null&&b.expiresAt<=now).map(b=>b.id);
    const expired=new Set(staleSources);
    const query=hash(p,principal,contextId,'impact',selected.id,direction,depth,environment,change,baseline,candidate,limit,staleSources);
    const offset=offsetOf(a.cursor,generation,query);
    const effectiveEnvironment=environment??selected.environment;
    const cachedNodes=new Map<string,Node|null>([[selected.id,selected]]);
    const node=(id:string)=>{
      if(!cachedNodes.has(id))cachedNodes.set(id,nodeAt(id));
      const found=cachedNodes.get(id);
      return found&&(!effectiveEnvironment||!found.environment||found.environment===effectiveEnvironment)?found:null;
    };
    const isRoute=!!selected.httpRoute||selected.kind==='endpoint'&&selected.key.startsWith('grpc-route:/');
    const origins=(selected.kind==='service'?[selected.id]:selected.serviceIds).map(node).filter((n):n is Node=>n!==null);
    const adjacency=new Map<string,Edge[]>();
    const compiled=db.prepare('SELECT recipe FROM adaptive_map_generations WHERE '+keyWhere+' AND generation=?').get(...scoped,generation);
    const oldRecipe=compiled?.recipe!==recipe;
    function sourceState(id:string):'current'|'stale'|'unknown'{
      const source=sources.get(id);
      if(expired.has(id))return 'stale';
      return !oldRecipe&&source?.revision&&source.mode==='snapshot'?'current':'unknown';
    }
    let remainingRows=800, adjacencyLimited=false;
    const impactResult=inspectImpact({origins:origins.slice(0,20),direction,depth,change,node,environment:effectiveEnvironment,
      edges(id,direction,limit){
        // For a route's callers the first leg must actually use that route.
        // Later legs follow the callers' service dependencies as usual.
        const endpoint=isRoute&&
          direction==='incoming'&&selected.serviceIds.includes(id)?selected.id:null;
        const key=direction+':'+id;
        const saved=adjacency.get(key);
        if(saved)return saved;
        if(remainingRows===0){adjacencyLimited=true;return []}
        const side=direction==='incoming'?'to_id':'from_id',environmentClause=effectiveEnvironment?' AND (environment=? OR environment IS NULL)':'';
        const rows=db.prepare(`SELECT body FROM adaptive_map_edges WHERE ${keyWhere} AND service_transition=1
          AND ${side}=?${environmentClause}${endpoint?" AND json_extract(body,'$.viaEndpoint')=?":''}
          ORDER BY (json_extract(body,'$.change')=?) DESC,id LIMIT ?`).all(...scoped,id,...(effectiveEnvironment?[effectiveEnvironment]:[]),
          ...(endpoint?[endpoint]:[]),change,Math.min(limit,remainingRows+1));
        if(rows.length>remainingRows)adjacencyLimited=true;
        const edges=rows.slice(0,remainingRows).map(r=>JSON.parse(String(r.body)) as Edge);
        remainingRows-=edges.length;
        adjacency.set(key,edges);
        return edges;
      },
      state:cite=>sourceState(cite.sourceId),
      nodeState(service){
        const states=service.sourceIds.map(sourceState);
        if(selected.serviceIds.includes(service.id))states.push(...selected.sourceIds.map(sourceState));
        return states.includes('stale')?'stale':states.length&&states.every(s=>s==='current')?'current':'unknown';
      }
    });
    const head=db.prepare('SELECT unresolved,truncated FROM adaptive_map_heads WHERE '+keyWhere).get(...scoped);
    const sourceGaps=[...sources.values()].flatMap(source=>source.gaps.slice(0,3).map(gap=>({sourceId:source.id,gap}))).slice(0,20);
    const referenceSources=[...sources.values()].filter(b=>b.mode==='reference').map(b=>b.id);
    const paths=impactResult.paths.slice(offset,offset+limit).map(({path,classification})=>{
      const ownerLevel=isRoute&&path.direction==='outgoing';
      const verdict=oldRecipe?'unknown':ownerLevel&&classification!=='unknown'?'potential impact':classification;
      const result=impactPath(path,verdict,cite=>evidenceFor(cite,sources,false,now));
      if(!isRoute)return result;
      return {...result,originBasis:ownerLevel?'owning_service':'matched_route_caller'};
    });
    let reason='Reachability is limited to relationships found in these snapshots.';
    if(!origins.length)reason='No permitted service ownership was established for this entity.';
    else if(isRoute){
      const descriptions=[];
      if(direction!=='outgoing')descriptions.push('Incoming paths start with callers matched to this route.');
      if(direction!=='incoming')descriptions.push('Outgoing paths show dependencies of the owning service. Linking them to this handler requires further evidence.');
      reason=descriptions.join(' ');
    }
    if(paths.some(path=>path.transitions.some(step=>step.edge.httpMatch==='host_only')))
      reason+=' At least one HTTP call matches only the service host. Verify its method and path against the current routes.';
    if(oldRecipe)reason+=' This map used an older dependency reader. Refresh the selected snapshots to recheck the paths.';
    return {generation,node:nodeSummary(selected),change,baseline,candidate,depth,direction,environment:effectiveEnvironment,paths,
      ...(isRoute&&{originServices:origins.slice(0,20).map(nodeSummary)}),
      coverage:{basis:'authorized local snapshots',serviceCount:impactResult.services,relationshipsChecked:impactResult.relationships,
        unresolved:Number(head?.unresolved??0),sourceGaps,staleSources,referenceSources,
        truncated:oldRecipe||origins.length>20||impactResult.truncated||adjacencyLimited||head?.truncated===1,
        status:origins.length===0?'unknown':'partial',
        reason},
      cursor:offset+limit<impactResult.paths.length?makeCursor(generation,query,offset+limit):null};
  }

  function preview(a:Data,generation:number){
    only(a,'kind name reference scope generation');
    pin(a.generation,generation);
    const source:Binding={id:randomUUID(),kind:choice(a.kind,sourceKinds),name:textField(a.name,160),reference:safeReference(a.reference),
      scope:a.scope===undefined||a.scope===null?null:pathField(a.scope),version:1,revision:null,mode:'reference',
      checkedAt:null,changedAt:null,expiresAt:null,gaps:[]};
    if(bindings().some(b=>b.kind===source.kind&&b.name===source.name&&b.reference===source.reference&&b.scope===source.scope))
      fail(409,'This source is already bound.','DUPLICATE_SOURCE');
    const now=Date.now(),previewId=randomUUID();
    db.prepare('DELETE FROM adaptive_map_previews WHERE '+keyWhere+' AND (expires<=? OR generation<>?)').run(...scoped,now,generation);
    const count=db.prepare('SELECT count(*) AS count FROM adaptive_map_previews WHERE '+keyWhere).get(...scoped);
    if(Number(count?.count)>=32)fail(413,'Too many pending source previews.');
    db.prepare('INSERT INTO adaptive_map_previews VALUES(?,?,?,?,?,?,?)')
      .run(...scoped,previewId,contextId,generation,now+tokenTtl,JSON.stringify(source));
    return {generation,previewId,source};
  }
  function apply(a:Data,generation:number){
    only(a,'previewId generation');
    pin(a.generation,generation);
    const previewId=id(a.previewId);
    const row=db.prepare('SELECT * FROM adaptive_map_previews WHERE '+keyWhere+' AND id=? AND session=?').get(...scoped,previewId,contextId);
    if(!row)missing();
    if(row.generation!==generation||Number(row.expires)<=Date.now())stale();
    if(sourceRows().length>=maxSources)fail(413,'Project context source limit reached.');
    const source=JSON.parse(String(row.binding)) as Binding;
    db.prepare('INSERT INTO adaptive_map_sources VALUES(?,?,?,?,?,?,?)').run(...scoped,source.id,JSON.stringify(source),null,'[]','[]');
    db.prepare('DELETE FROM adaptive_map_previews WHERE '+keyWhere+' AND id=?').run(...scoped,previewId);
    const published=publish(generation);
    return {generation:published.generation,source};
  }
  function refresh(a:Data,generation:number,checkout?:LocalCheckout,recordCheck=true){
    only(a,'sourceId version generation revision files entities relations gaps expiresAt remote deployment');
    pin(a.generation,generation,true);
    const sourceId=id(a.sourceId),row=sourceRow(sourceId),current=bindingOf(row);
    pin(a.version,current.version,true);
    const revision=textField(a.revision,160);
    const now=Date.now();
    const expiresAt=a.expiresAt===undefined?current.expiresAt:a.expiresAt===null?null:numberField(a.expiresAt,1,Number.MAX_SAFE_INTEGER);
    const supplied=a.files!==undefined||a.entities!==undefined||a.relations!==undefined;
    const source:Binding={...current,checkedAt:now,expiresAt};
    if(checkout){
      const instance=current.checkout?.instance??current.checkoutFence;
      if(current.kind!=='repo'||instance&&instance!==checkout.instance)stale();
      delete source.checkoutFence;
      source.checkout=checkout;
    }
    if(a.remote!==undefined||a.deployment!==undefined){
      if(current.kind!=='service')fail(400,'Attach remote ref and deployment observations to a reviewed service source.');
      if(a.remote!==undefined)source.remote=remoteObservation(a.remote);
      if(a.deployment!==undefined)source.deployment=deploymentObservation(a.deployment);
      // An old export can be the first observation, but a delayed replay
      // cannot roll a stream back or silently resolve a same-time conflict.
      for(const kind of ['remote','deployment'] as const){
        const next=source[kind],prior=current[kind];
        if(a[kind]===undefined||!next)continue;
        if(next.observedAt>now)fail(400,'The supplied observation is ahead of the local clock.');
        if(!prior)continue;
        const sameStream='ref' in next?'ref' in prior&&prior.ref===next.ref:
          'service' in prior&&prior.service===next.service&&prior.environment===next.environment;
        // Each slot retains one stream's latest observation. Switching it
        // silently would let a delayed export displace an unrelated stream.
        if(prior.repositorySourceId!==next.repositorySourceId||!sameStream)
          fail(409,'Clear the existing '+(kind==='remote'?'remote ref':'deployment')+' observation before changing its scope.','STALE_REVISION');
        if(next.observedAt<=prior.observedAt&&canonical(next)!==canonical(prior))stale();
      }
      for(const item of [source.remote,source.deployment]){
        if(item&&bindingOf(sourceRow(item.repositorySourceId)).kind!=='repo')fail(400,'Link the observation to a reviewed repository source.');
      }
    }
    const revisionMetadata=({checkout,remote,deployment}:Binding)=>({checkout,remote,deployment});
    const metadataChanged=expiresAt!==current.expiresAt||canonical(revisionMetadata(source))!==canonical(revisionMetadata(current));
    let parsed=0,reused=0,invalidated=0;
    const saveMetadata=(reused:number,fingerprint=row.fingerprint)=>{
      const gapsChanged=canonical(source.gaps)!==canonical(current.gaps);
      if(metadataChanged||gapsChanged){
        source.version++;
        source.changedAt=now;
      }
      if(gapsChanged)fingerprint=null;
      if(recordCheck||source.version!==current.version||fingerprint!==row.fingerprint)
        db.prepare('UPDATE adaptive_map_sources SET binding=?,fingerprint=? WHERE '+keyWhere+' AND id=?')
          .run(JSON.stringify(source),fingerprint,...scoped,sourceId);
      const compiled=db.prepare('SELECT recipe FROM adaptive_map_generations WHERE '+keyWhere+' AND generation=?').get(...scoped,generation);
      if(source.version!==current.version||compiled?.recipe!==recipe)({generation,invalidated}=publish(generation));
      return {generation,source,stats:{parsed,reused,invalidated}};
    };
    if(!supplied&&revision===current.revision&&a.gaps===undefined){
      return saveMetadata(fileRows(sourceId).length);
    }
    if(!supplied&&current.mode==='snapshot'&&revision!==current.revision)
      fail(400,'A new revision requires a complete authorized snapshot.');
    if(!supplied&&current.mode==='snapshot'){
      source.gaps=snapshotInput({gaps:a.gaps}).gaps;
      return saveMetadata(fileRows(sourceId).length);
    }
    const input=snapshotInput(a);
    if(current.scope&&input.files.some(file=>!file.path.startsWith(current.scope+'/')))
      fail(403,'A file is outside this source subdirectory.');
    // A user can report an observation. Only an independently checked
    // adapter may promote it to an observed incompatibility or a safe stop.
    for(const relation of input.relations)if(relation.certainty==='observed')relation.certainty='declared';
    const parser=input.files.some(f=>staticFactRole(f.path,f.language)==='unsupported')?fileRecipe:sourceRecipe(input.files.map(f=>f.path));
    const fingerprint=hash(parser,revision,supplied,input);
    if(fingerprint===row.fingerprint){
      return saveMetadata(input.files.length);
    }
    const previous=new Map(db.prepare('SELECT path,blob_id,language,service FROM adaptive_map_files WHERE '+keyWhere+' AND source_id=?')
      .all(...scoped,sourceId).map(row=>[String(row.path),row]));
    const files=input.files.map(file=>{
      const role=staticFactRole(file.path,file.language);
      const blobId=hash(role==='unsupported'?fileRecipe:sourceRecipe([file.path]),file.language,role,file.text);
      const prior=previous.get(file.path);
      return {file,blobId,same:prior&&prior.blob_id===blobId&&prior.language===file.language&&prior.service===file.service};
    });
    // A gaps-only update clears the aggregate fingerprint. An equivalent
    // full scan can restore it without advancing the admission a second time.
    if(row.fingerprint===null&&current.mode==='snapshot'&&supplied&&revision===current.revision&&
       files.length===previous.size&&files.every(f=>f.same)&&canonical(input.gaps)===canonical(current.gaps)&&
       JSON.stringify(input.entities)===row.entities&&JSON.stringify(input.relations)===row.relations)
      return saveMetadata(files.length,fingerprint);
    Object.assign(source,{revision,mode:supplied?'snapshot':'reference',version:current.version+1,changedAt:now,gaps:input.gaps});
    db.prepare('UPDATE adaptive_map_sources SET binding=?,fingerprint=?,entities=?,relations=? WHERE '+keyWhere+' AND id=?')
      .run(JSON.stringify(source),fingerprint,JSON.stringify(input.entities),JSON.stringify(input.relations),...scoped,sourceId);
    const remaining=new Set(previous.keys());
    const blob=db.prepare('SELECT 1 FROM adaptive_map_blobs WHERE '+keyWhere+' AND source_id=? AND id=?');
    const putBlob=db.prepare('INSERT INTO adaptive_map_blobs VALUES(?,?,?,?,?,?)');
    const putFile=db.prepare(`INSERT INTO adaptive_map_files VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(project_id,principal,source_id,path)
      DO UPDATE SET blob_id=excluded.blob_id,language=excluded.language,service=excluded.service`);
    for(const {file,blobId,same} of files){
      remaining.delete(file.path);
      if(same){reused++;continue}
      if(blob.get(...scoped,sourceId,blobId))reused++;
      else{
        const facts:Facts=extractFacts(file.text,file.path,file.language);
        putBlob.run(...scoped,sourceId,blobId,file.text,JSON.stringify(facts));
        parsed++;
      }
      // An UPDATE preserves the file's existing identity. After withdrawal
      // even an identical path and blob require a fresh citation.
      putFile.run(...scoped,sourceId,file.path,blobId,file.language,file.service,mapId(sourceId,file.path,source.version));
    }
    const dropFile=db.prepare('DELETE FROM adaptive_map_files WHERE '+keyWhere+' AND source_id=? AND path=?');
    for(const path of remaining)dropFile.run(...scoped,sourceId,path);
    db.prepare(`DELETE FROM adaptive_map_blobs AS b WHERE ${keyWhere} AND source_id=?
      AND NOT EXISTS(SELECT 1 FROM adaptive_map_files f
        WHERE f.project_id=b.project_id AND f.principal=b.principal AND f.source_id=b.source_id AND f.blob_id=b.id)`)
      .run(...scoped,sourceId);
    ({generation,invalidated}=publish(generation));
    return {generation,source,stats:{parsed,reused,invalidated}};
  }
  function remove(a:Data,generation:number){
    only(a,'sourceId version generation');
    pin(a.generation,generation,true);
    const sourceId=id(a.sourceId),source=bindingOf(sourceRow(sourceId));
    pin(a.version,source.version,true);
    db.prepare('DELETE FROM adaptive_map_sources WHERE '+keyWhere+' AND id=?').run(...scoped,sourceId);
    db.prepare('DELETE FROM adaptive_map_generations WHERE '+keyWhere).run(...scoped);
    db.prepare('DELETE FROM adaptive_map_previews WHERE '+keyWhere).run(...scoped);
    return {generation:publish(generation).generation};
  }

  function startImpact(a:Data,generation:number){
    if(a.cursor!==undefined)fail(400,'Start a new impact inspection at its first page.');
    const result=impact(a,generation),runId=randomUUID(),now=Date.now();
    db.prepare('DELETE FROM adaptive_map_impacts WHERE '+keyWhere+' AND expires<=?').run(...scoped,now);
    const count=db.prepare('SELECT count(*) AS count FROM adaptive_map_impacts WHERE '+keyWhere).get(...scoped);
    if(Number(count?.count)>=24)fail(413,'Too many active impact inspections.');
    db.prepare('INSERT INTO adaptive_map_impacts VALUES(?,?,?,?,?,?,?)')
      .run(...scoped,runId,contextId,generation,now+tokenTtl,JSON.stringify(a));
    return {...result,runId};
  }
  function readImpact(a:Data,generation:number,cancel:boolean){
    only(a,cancel?'runId generation':'runId generation cursor');
    pin(a.generation,generation);
    const runId=id(a.runId);
    const row=db.prepare('SELECT * FROM adaptive_map_impacts WHERE '+keyWhere+' AND id=? AND session=?').get(...scoped,runId,contextId);
    if(!row)missing();
    if(row.generation!==generation||Number(row.expires)<=Date.now())stale();
    if(!cancel)return {...impact({...JSON.parse(String(row.request)),cursor:a.cursor},generation),runId};
    db.prepare('DELETE FROM adaptive_map_impacts WHERE '+keyWhere+' AND id=?').run(...scoped,runId);
    return {generation,runId,status:'cancelled'};
  }
  function handle(op:string,a:Data):Data{
    const generation=readGeneration();
    switch(op){
      case 'context.list': {
        only(a,'generation');
        pin(a.generation,generation);
        const nodes=nodePage(21,0,null,null);
        const now=Date.now(),sources=bindings();
        const admitted=sources.filter(s=>s.expiresAt===null||s.expiresAt>now);
        const sourceRefs=snapshotRefs(p,admitted),waiting=waitingSelections(admitted);
        return {generation,sources:sources.map(source=>{
          if(!admitted.includes(source))return {...source,checkout:undefined,remote:undefined,deployment:undefined};
          if(!withdrawn(source))return source;
          const note=waiting.has(source.id)?
            'Tracking is waiting for a successful read. Research that includes project snapshots has incomplete coverage.':
            'This reference is outside project snapshot research. Review a new selection to include it again.';
          return {...source,gaps:[...source.gaps,note]};
        }),
          ...(Object.keys(sourceRefs).length&&{sourceRefs}),
          revisionComparisons:revisionComparisons(sources,now),nodes:nodes.slice(0,20),moreNodes:nodes.length>20};
      }
      case 'context.preview':return preview(a,generation);
      case 'context.apply':return apply(a,generation);
      case 'context.refresh':return refresh(a,generation);
      case 'context.remove':return remove(a,generation);
      case 'graph.neighbors':return neighbors(a,generation);
      case 'graph.detail':return detail(a,generation);
      case 'impact.preview':return impact(a,generation);
      case 'impact.start':return startImpact(a,generation);
      case 'impact.get':return readImpact(a,generation,false);
      case 'impact.cancel':return readImpact(a,generation,true);
      default:return fail(400,'Unknown project context operation.');
    }
  }
  function evidence(metadataOnly=false,researchCoverage=false):Data[]{
    const current=bindings();
    const admitted=current.filter(binding=>binding.expiresAt===null||binding.expiresAt>Date.now());
    const sources=new Map(admitted.map(b=>[b.id,b]));
    const refs=metadataOnly&&researchCoverage?snapshotRefs(p,admitted):undefined;
    const labels=refs&&new Map(admitted.filter(s=>s.mode==='snapshot').map(s=>[s.id,snapshotLabel(s)]));
    const files=db.prepare(`SELECT f.source_id,f.path,f.evidence_id,b.id,
      CASE WHEN ? THEN '' ELSE substr(b.content,1,3600) END AS snippet,
      length(CAST(b.content AS BLOB)) AS bytes FROM adaptive_map_files f JOIN adaptive_map_blobs b
      ON b.project_id=f.project_id AND b.principal=f.principal AND b.source_id=f.source_id AND b.id=f.blob_id
      WHERE f.project_id=? AND f.principal=? ORDER BY f.source_id,f.path`).all(Number(metadataOnly),...scoped);
    const rows:Data[]=files.flatMap(file=>{
      const source=sources.get(String(file.source_id));
      if(!source||source.mode!=='snapshot')return [];
      return [{id:String(file.evidence_id),name:String(file.path),sourceId:source.id,kind:'file',text:String(file.snippet),
        ...(refs&&{sourceVersion:source.version,expiresAt:source.expiresAt,sourceRef:refs[source.id],sourceLabel:labels?.get(source.id)}),
        revision:evidenceRevision(source,String(file.path),String(file.evidence_id),String(file.id)),bytes:Number(file.bytes),partial:source.gaps.length!==0}];
    });
    // A snapshot with gaps can have zero readable files. Research needs
    // that coverage signal even though there is no passage to retrieve.
    if(metadataOnly&&researchCoverage){
      const present=new Set(rows.map(row=>row.sourceId));
      const waiting=waitingSelections(admitted);
      for(const source of admitted){
        const pending=waiting.get(source.id);
        if(!pending&&(source.mode!=='snapshot'||!source.gaps.length||present.has(source.id)))continue;
        rows.push({id:source.id,name:'',sourceId:source.id,kind:'coverage',text:'',bytes:0,
          sourceVersion:source.version,expiresAt:source.expiresAt,
          revision:hash(source.revision,source.version,source.gaps,...(pending?[pending]:[])),partial:true,coverageOnly:true});
      }
    }
    return rows;
  }
  function read(evidenceId:string):Data|null{
    const file=db.prepare(`SELECT f.source_id,f.path,b.id,b.content,s.binding
      FROM adaptive_map_files f JOIN adaptive_map_blobs b
        ON b.project_id=f.project_id AND b.principal=f.principal AND b.source_id=f.source_id AND b.id=f.blob_id
      JOIN adaptive_map_sources s ON s.project_id=f.project_id AND s.principal=f.principal AND s.id=f.source_id
      WHERE f.project_id=? AND f.principal=? AND f.evidence_id=?`).get(...scoped,evidenceId);
    if(!file)return null;
    const source=JSON.parse(String(file.binding)) as Binding;
    if(source.mode!=='snapshot'||(source.expiresAt!==null&&source.expiresAt<=Date.now()))return null;
    const text=String(file.content);
    return {id:evidenceId,name:String(file.path),sourceId:source.id,kind:'file',text,
      revision:evidenceRevision(source,String(file.path),evidenceId,String(file.id)),bytes:Buffer.byteLength(text),partial:source.gaps.length!==0};
  }
  function invalidateTracked(ids:string[]){
    let changed=false;
    for(const sourceId of ids){
      const current=bindingOf(sourceRow(sourceId));
      if(current.mode==='reference'&&current.revision===null)continue;
      const source:Binding={...current,mode:'reference',revision:null,checkedAt:null,changedAt:Date.now(),
        checkout:undefined,checkoutFence:current.checkout?.instance??current.checkoutFence,version:current.version+1,
        gaps:['The tracked repository selection could not be verified. Its mapped evidence was withdrawn.']};
      db.prepare("UPDATE adaptive_map_sources SET binding=?,fingerprint=NULL,entities='[]',relations='[]' WHERE "+keyWhere+' AND id=?')
        .run(JSON.stringify(source),...scoped,sourceId);
      db.prepare('DELETE FROM adaptive_map_blobs WHERE '+keyWhere+' AND source_id=?').run(...scoped,sourceId);
      changed=true;
    }
    if(changed){
      db.prepare('DELETE FROM adaptive_map_generations WHERE '+keyWhere).run(...scoped);
      publish(readGeneration());
    }
  }
  return {handle,evidence,read,invalidateTracked,refreshLocal(a:Data,checkout?:LocalCheckout,recordCheck=true){return refresh(a,readGeneration(),checkout,recordCheck);}};
}
