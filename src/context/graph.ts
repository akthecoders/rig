import {posix} from 'node:path';
import {citation,compare,mapId,type Citation,type Edge,type EntityKind,type MapGraph,type MappedFile,type Node,type Relation,type Snapshot} from './model.ts';
import {matchingPathCandidates,moduleCandidates,npmVersionMatches,staticFactRole,type DependencyScope,type StaticFacts,type StaticModule,type StaticReference} from './static.ts';
import type {ProtoSchema,Rpc} from './protobuf.ts';

const maxNodes=5000,maxEdges=8000,maxProposals=32000;
const serviceKinds=new Set(['calls','depends','imports','uses','implements','publishes','subscribes','event']);
type Scoped={snapshot:Snapshot;anchor:Node;keys:Map<string,Set<string>>;files:Map<string,Node>;defaultService:Node|null;
  serviceDirectories:Map<string,Node|null>;modules:Map<string,DependencyScope>};
type Link=Pick<Relation,'kind'|'certainty'|'environment'|'propagation'|'change'>&Pick<Edge,'httpMatch'>;
type Ownership={node:Node;scope:Scoped;service:string|null;environment:string|null;path:string|null};
const under=(directory:string,path:string)=>directory==='.'||path===directory||path.startsWith(directory+'/');
const specificity=(directory:string)=>directory==='.'?0:directory.length;

function index<K,V>(map:Map<K,Set<V>>,key:K,value:V){
  const set=map.get(key)??new Set<V>();
  set.add(value);
  map.set(key,set);
}
function registerUnique<T>(map:Map<string,T|null>,key:string,value:T){
  map.set(key,map.has(key)?null:value);
}
function mergeCitations(a:Citation[],b:Citation[]){
  // Repeated references in one file must not crowd out an independent
  // source. Keep one citation per binding (at most 24), then extra detail.
  const sources=new Set<string>(),basis:Citation[]=[],detail:Citation[]=[];
  for(const cite of new Map([...a,...b].map(c=>[c.id,c])).values()){
    (sources.has(cite.sourceId)?detail:basis).push(cite);
    sources.add(cite.sourceId);
  }
  return [...basis,...detail.slice(0,Math.max(0,20-basis.length))];
}

export function buildGraph(project:string,principal:string,snapshots:Snapshot[]):MapGraph{
  const nodes=new Map<string,Node>(),edges=new Map<string,Edge>();
  const keys=new Map<string,Set<string>>(),aliases=new Map<string,Set<string>>();
  const packageNames=new Map<string,Set<string>>();
  const httpRoutes:{node:Node;method:string;path:string}[]=[];
  const endpointIndex=new Map<string,Set<string>>();
  const protoFiles=new Map<string,Node|null>(),protoServices=new Map<string,Node|null>();
  const messages=new Map<string,Map<string,Node|null>>();
  const grpcRoutes=new Map<string,{endpoint:Node;service:Node;rpc:Rpc}|null>();
  const rpcTypes=new Map<string,{endpoint:Node;rpc:Rpc}[]>();
  const scopes:Scoped[]=[],ownership:Ownership[]=[];
  let unresolved=0,proposals=0,truncated=false;

  function addNode(node:Node,scope?:Scoped,named=true):Node|null{
    const old=nodes.get(node.id);
    if(old){
      old.sourceIds=[...new Set([...old.sourceIds,...node.sourceIds])];
      old.aliases=[...new Set([...old.aliases,...node.aliases])].slice(0,40);
      old.citations=mergeCitations(old.citations,node.citations);
    }else if(nodes.size>=maxNodes){
      truncated=true;
      return null;
    }else nodes.set(node.id,node);
    const target=old??node;
    if(scope)index(scope.keys,node.key,node.id);
    index(keys,node.key,node.id);
    if(named&&node.kind!=='file'){
      for(const alias of [node.name,...node.aliases])index(aliases,alias,node.id);
    }
    return target;
  }

  function resolve(scope:Scoped,key:string,environment:string|null=null,serviceOnly=false):Node|null{
    const eligible=(set?:Set<string>)=>{
      const found=[...(set??[])].map(id=>nodes.get(id)!)
        .filter(n=>(!serviceOnly||n.kind==='service')&&(!environment||!n.environment||environment===n.environment));
      const specific=environment?found.filter(n=>n.environment===environment):[];
      return specific.length?specific:found;
    };
    const local=eligible(scope.keys.get(key));
    if(local.length)return local.length===1?local[0]:null;
    const exact=eligible(keys.get(key));
    if(exact.length)return exact.length===1?exact[0]:null;
    const named=eligible(aliases.get(key));
    return named.length===1?named[0]:null;
  }

  function addEdge(from:Node,to:Node,relation:Link,citations:Citation[],transition=false,viaEndpoint?:string,via:Node[]=[]){
    if(from.id===to.id)return;
    const environment=relation.environment??from.environment??to.environment;
    if(from.environment&&from.environment!==environment||to.environment&&to.environment!==environment){
      unresolved++;
      return;
    }
    const propagation=relation.certainty==='observed'&&relation.change&&citations.some(cite=>cite.artifact&&cite.line)
      ?relation.propagation:'unknown';
    // Service ownership collapses intermediate entities out of the path,
    // not out of its evidence. Their definitions affect freshness, but
    // cannot establish an observation of the claimed change by themselves.
    if(via.length){
      const definitions=via.flatMap(node=>node.kind==='service'?[]:node.citations.filter(cite=>
        node.kind!=='file'||!citations.some(c=>c.sourceId===cite.sourceId&&c.path===cite.path)));
      if(definitions.length)citations=mergeCitations(citations,definitions);
    }
    const change=propagation==='unknown'?null:relation.change??null;
    const id=mapId(project,principal,from.id,to.id,relation.kind,environment,transition,change,...(viaEndpoint?[viaEndpoint]:[]),
      ...(relation.httpMatch==='host_only'?['host_only']:[]));
    const old=edges.get(id);
    if(old){
      old.citations=mergeCitations(old.citations,citations);
      const next=relation.certainty;
      const rank={inferred:0,declared:1,observed:2,conflicting:3};
      if(rank[next]>rank[old.certainty])old.certainty=next;
      if(old.propagation==='unknown')old.propagation=propagation;
      else if(propagation!=='unknown'&&old.propagation!==propagation)old.certainty='conflicting';
      return;
    }
    if(edges.size>=maxEdges){
      truncated=true;
      return;
    }
    edges.set(id,{id,from:from.id,to:to.id,kind:relation.kind,certainty:relation.certainty,
      propagation,change,environment,citations,serviceTransition:transition,...(relation.httpMatch&&{httpMatch:relation.httpMatch}),...(viaEndpoint&&{viaEndpoint})});
  }

  const contains={kind:'contains',certainty:'declared',environment:null,propagation:'unknown'} as const;
  const inferredContains={...contains,certainty:'inferred'} as const;
  const sourceKind:Record<Snapshot['binding']['kind'],EntityKind>={repo:'repository',folder:'folder',link:'link',service:'service-source'};
  const base=(id:string,key:string,name:string,kind:EntityKind,sourceId:string,citations:Citation[]):Node=>
    ({id,key,name,kind,sourceIds:[sourceId],citations,aliases:[],serviceIds:[],environment:null,version:null});

  function addProto(scope:Scoped,file:MappedFile,source:Node,proto:ProtoSchema){
    const binding=scope.snapshot.binding.id;
    const types=new Map<string,Node|null>(),methods:{endpoint:Node;rpc:Rpc}[]=[];
    messages.set(source.id,types);
    rpcTypes.set(source.id,methods);
    const occurrences=new Map<string,number>();
    function declare(key:string,name:string,kind:'schema'|'endpoint',lines:(number|undefined)[]){
      const occurrence=occurrences.get(key)??0;
      occurrences.set(key,occurrence+1);
      const id=mapId(project,principal,binding,'protobuf',file.path,key,occurrence);
      const evidence=[...new Set(lines)].flatMap(line=>line?[citation(binding,file.path,line,null,file.blobId)]:[]);
      // Protocol names are not generic aliases. A fetch path or a package
      // with the same spelling is not evidence of a gRPC dependency.
      const node=addNode(base(id,key,name,kind,binding,evidence),scope,false);
      if(node){
        ownership.push({node,scope,service:file.service,environment:null,path:file.path});
        addEdge(source,node,contains,evidence);
      }
      return node;
    }
    for(const {kind,name,line,rpcs} of proto.declarations){
      const schema=declare('proto-'+kind+':'+name,name,'schema',[line,proto.packageLine]);
      if(!schema)continue;
      if(kind==='message')registerUnique(types,name,schema);
      else types.set(name,null);
      if(kind!=='service')continue;
      registerUnique(protoServices,name,schema);
      for(const rpc of rpcs){
        const endpoint=declare('grpc-route:'+rpc.path,rpc.path,'endpoint',[rpc.line,line,proto.packageLine,rpc.input.line,rpc.output.line]);
        if(!endpoint)continue;
        addEdge(schema,endpoint,contains,endpoint.citations);
        registerUnique(grpcRoutes,rpc.path,{endpoint,service:schema,rpc});
        methods.push({endpoint,rpc});
      }
    }
  }

  for(const snapshot of snapshots){
    const {binding}=snapshot;
    const id=mapId(project,principal,binding.id,'source');
    const anchor=addNode(base(id,'source:'+binding.id,binding.name,sourceKind[binding.kind],binding.id,[citation(binding.id)]));
    if(!anchor)continue;
    const scope:Scoped={snapshot,anchor,keys:new Map(),files:new Map(),defaultService:null,serviceDirectories:new Map(),modules:new Map()};
    scopes.push(scope);
    const artifacts=new Map(snapshot.files.map(file=>[file.path,file.blobId]));
    const services=snapshot.entities.filter(e=>e.kind==='service');
    if(binding.mode==='snapshot'&&binding.kind!=='link'&&services.length===0){
      const fallback=base(mapId(project,principal,binding.id,'default-service'),binding.name,binding.name,'service',binding.id,[citation(binding.id)]);
      scope.defaultService=addNode(fallback,scope);
      if(scope.defaultService){
        anchor.serviceIds.push(scope.defaultService.id);
        addEdge(anchor,scope.defaultService,inferredContains,[citation(binding.id)]);
      }
    }
    for(const entity of snapshot.entities){
      const {key,name,kind,path,line,environment,version}=entity;
      const id=kind==='service'?mapId(project,principal,'service',key,environment,version):mapId(project,principal,binding.id,'entity',key);
      const declared=base(id,key,name,kind,binding.id,[citation(binding.id,path,line,null,path?artifacts.get(path):null)]);
      const node=addNode({...declared,environment,version,aliases:entity.aliases},scope);
      if(node){
        addEdge(anchor,node,contains,declared.citations);
        if(kind!=='service')ownership.push({node,scope,service:entity.service,environment,path});
        else{
          anchor.serviceIds.push(node.id);
          if(path){
            const directory=posix.dirname(path);
            const prior=scope.serviceDirectories.get(directory);
            if(prior===undefined||prior?.id===node.id)scope.serviceDirectories.set(directory,node);
            else{
              scope.serviceDirectories.set(directory,null);
              unresolved++;
            }
          }
        }
        if(services.length===1&&kind==='service')scope.defaultService=node;
      }
    }
    for(const file of snapshot.files){
      const id=mapId(project,principal,binding.id,'file',file.path);
      const node=addNode(base(id,'file:'+file.path,file.path,'file',binding.id,[citation(binding.id,file.path,null,null,file.blobId)]),scope);
      if(!node)continue;
      scope.files.set(file.path,node);
      ownership.push({node,scope,service:file.service,environment:null,path:file.path});
      addEdge(anchor,node,contains,node.citations);
      if(file.path.endsWith('.proto'))registerUnique(protoFiles,file.path,node);
      const proto=(file.facts as StaticFacts).proto;
      if(proto)addProto(scope,file,node,proto);
      const registrations=new Map<string,number>();
      for(const route of (file.facts as StaticFacts).routes??[]){
        const name=route.method+' '+route.path;
        const occurrence=registrations.get(name)??0;
        registrations.set(name,occurrence+1);
        const id=mapId(project,principal,binding.id,'http-route',file.path,name,occurrence);
        const evidence=[citation(binding.id,file.path,route.line,null,file.blobId)];
        for(const line of new Set([route.prefixLine,route.mountLine])){
          if(line&&line!==route.line)evidence.push(citation(binding.id,file.path,line,null,file.blobId));
        }
        const endpoint=addNode({...base(id,'http-route:'+name,name,'endpoint',binding.id,evidence),
          httpRoute:{method:route.method,path:route.path}},scope);
        if(!endpoint)continue;
        ownership.push({node:endpoint,scope,service:file.service,environment:null,path:file.path});
        addEdge(node,endpoint,inferredContains,evidence);
        httpRoutes.push({node:endpoint,method:route.method,path:route.path});
      }
    }
    const knownPythonRoots=new Set<string>();
    function addModule(file:MappedFile,module:StaticModule,basis?:MappedFile){
      const directory=posix.dirname(file.path);
      const moduleCitation=citation(binding.id,file.path,module.line,null,file.blobId);
      const citations=basis?[moduleCitation,citation(binding.id,basis.path,1,null,basis.blobId)]:[moduleCitation];
      if(!services.length&&/^(?:apps|services)\/[^/]+$/.test(directory)&&!scope.serviceDirectories.has(directory)){
        const id=mapId(project,principal,binding.id,'service-directory',directory);
        const derived=base(id,'service-directory:'+directory,posix.basename(directory),'service',binding.id,citations);
        const owner=addNode(derived,scope);
        if(owner){
          scope.serviceDirectories.set(directory,owner);
          scope.anchor.serviceIds.push(owner.id);
          addEdge(scope.anchor,owner,inferredContains,citations);
        }
      }
      const moduleKey=module.ecosystem+':'+module.name;
      const moduleId=mapId(project,principal,binding.id,'module',file.path,moduleKey);
      const node=addNode({...base(moduleId,moduleKey,module.name,'package',binding.id,citations),version:module.version??null},scope);
      if(node){
        index(packageNames,moduleKey,node.id);
        ownership.push({node,scope,service:file.service,environment:null,path:file.path});
        addEdge(scope.anchor,node,inferredContains,citations);
        const manifest=scope.files.get(file.path);
        if(manifest)addEdge(manifest,node,inferredContains,citations);
      }
    }
    const filesByPath=new Map(snapshot.files.map(file=>[file.path,file]));
    for(const file of snapshot.files){
      const facts=file.facts as StaticFacts;
      // Private applications need no package name. Their manifest must
      // still shadow a parent directory's pins and replacement rules.
      const manifest=posix.basename(file.path);
      const ecosystem=manifest==='package.json'?'npm':manifest==='go.mod'?'go':null;
      if(ecosystem){
        const controls=facts.dependencyScope??facts.modules?.find(m=>m.ecosystem===ecosystem);
        scope.modules.set(ecosystem+':'+posix.dirname(file.path),controls??{replacementsIncomplete:true});
      }
      for(const module of facts.modules??[]){
        if(module.ecosystem!=='python'){addModule(file,module);continue}
        const dir=posix.dirname(file.path),paths=[posix.join(dir,module.name),posix.join(dir,'src',module.name)];
        const markers=paths.flatMap(root=>[root+'.py',root+'/__init__.py']).map(path=>filesByPath.get(path))
          .filter((row):row is MappedFile=>!!row&&staticFactRole(row.path,row.language)==='py');
        if(markers.length!==1){unresolved++;continue}
        if(knownPythonRoots.has(markers[0].path))continue;
        knownPythonRoots.add(markers[0].path);
        addModule(file,module,markers[0]);
      }
    }
    for(const file of snapshot.files){
      const path=/^(?:src\/)?([a-zA-Z_][\w]*)\/__init__\.py$/.exec(file.path);
      if(path&&staticFactRole(file.path,file.language)==='py'&&!knownPythonRoots.has(file.path))
        addModule(file,{ecosystem:'python',name:path[1],line:1});
    }
  }
  for(const {node,scope,service,environment,path} of ownership){
    const directory=[...scope.serviceDirectories.keys()].filter(dir=>path&&under(dir,path))
      .sort((a,b)=>specificity(b)-specificity(a))[0];
    const owner=service?resolve(scope,service,environment,true):(directory===undefined?scope.defaultService:scope.serviceDirectories.get(directory));
    if(owner&&environment&&owner.environment&&environment!==owner.environment){unresolved++;continue}
    if(owner){
      node.serviceIds=[owner.id];
      addEdge(owner,node,service?contains:inferredContains,node.citations);
    }else if(service)unresolved++;
  }
  for(const route of httpRoutes){
    const owner=route.node.serviceIds[0];
    if(owner)index(endpointIndex,JSON.stringify([owner,route.method,route.path]),route.node.id);
  }
  function connect(from:Node,to:Node,relation:Link,citations:Citation[]){
    const isService=serviceKinds.has(relation.kind);
    const direct=isService&&from.kind==='service'&&to.kind==='service';
    const origin=from.kind==='service'?from:nodes.get(from.serviceIds[0]??'');
    const target=to.kind==='service'?to:nodes.get(to.serviceIds[0]??'');
    if(isService){
      const environments=new Set([relation.environment,from.environment,to.environment,origin?.environment,target?.environment].filter(Boolean));
      if(environments.size>1){unresolved++;return}
      const environment=relation.environment??from.environment??to.environment??origin?.environment??target?.environment??null;
      relation={...relation,environment};
    }
    addEdge(from,to,relation,citations,direct);
    if(!isService||direct||from.kind==='topic'||to.kind==='topic')return;
    if(origin&&target)addEdge(origin,target,relation,citations,true,to.kind==='endpoint'?to.id:undefined,[from,to]);
  }
  function resolveStatic(scope:Scoped,from:string,ref:StaticReference):Node|null{
    const {target,ecosystem}=ref;
    // Exact projected paths only. No guessed include roots or suffixes.
    if(ref.protoImport)return nodes.size<maxNodes&&from!==target?protoFiles.get(target)??null:null;
    if(ref.grpc){
      const route=grpcRoutes.get(target);
      if(nodes.size>=maxNodes||!route||protoServices.get(route.service.name)!==route.service)return null;
      return ref.grpc==='any'||ref.grpc===route.rpc.shape?route.endpoint:null;
    }
    if(target.startsWith('./')||target.startsWith('../')||ecosystem==='python'&&target.startsWith('.')){
      const relative=matchingPathCandidates(from,target,ecosystem);
      const candidates=[...new Set(relative.map(path=>scope.files.get(path)).filter((n):n is Node=>!!n))];
      return candidates.length===1?candidates[0]:null;
    }
    if(ref.method||ref.kind==='calls'&&/^https?:\/\//i.test(target)){
      try{
        const url=new URL(target);
        if(url.username||url.password)return null;
        const owner=resolve(scope,url.host,null,true);
        if(!owner)return null;
        if(!ref.method){unresolved++;return owner}
        const exact=endpointIndex.get(JSON.stringify([owner.id,ref.method,url.pathname]));
        const wildcard=endpointIndex.get(JSON.stringify([owner.id,'*',url.pathname]));
        // Without a verified mount, registrations in different muxes may
        // share a service. Competing contracts remain ambiguous.
        const candidates=exact&&wildcard?undefined:exact??wildcard;
        if(candidates?.size===1)return nodes.get([...candidates][0])!;
        // The literal host is still evidence of a service dependency.
        // Track the unverified contract separately from that weaker edge.
        unresolved++;
        return owner;
      }catch{return null}
    }
    if(ecosystem){
      let requested:Record<string,string>|undefined;
      if(ecosystem==='go'||ecosystem==='npm'){
        const prefix=ecosystem+':';
        const nearest=[...scope.modules].filter(([dir])=>dir.startsWith(prefix)&&under(dir.slice(prefix.length),from))
          .sort(([a],[b])=>specificity(b.slice(prefix.length))-specificity(a.slice(prefix.length)))[0]?.[1];
        if(nearest?.replacementsIncomplete||nearest?.replaced?.some(module=>target===module||target.startsWith(module+'/')))return null;
        requested=nearest?.requires;
      }
      for(const name of moduleCandidates(ecosystem,target)){
        const matching=packageNames.get(ecosystem+':'+name);
        if(matching){
          const spec=typeof requested?.[name]==='string'?requested[name]:null;
          const candidates=[...matching].map(id=>nodes.get(id)!).filter(node=>{
            if(!spec)return true;
            if(ecosystem!=='npm')return node.version===spec;
            if(!spec.startsWith('workspace:'))return npmVersionMatches(spec,node.version);
            return node.sourceIds.includes(scope.snapshot.binding.id)&&
              (spec==='workspace:*'||npmVersionMatches(spec.slice('workspace:'.length),node.version));
          });
          return candidates.length===1?candidates[0]:null;
        }
      }
      // An import cannot fall through to a similarly named service,
      // file in another repository or package from another ecosystem.
      return null;
    }
    const exact=resolve(scope,target);
    if(exact)return exact;
    if(/^https?:\/\//.test(target)){
      try{
        const url=new URL(target);
        if(!url.username&&!url.password)return resolve(scope,url.hostname,null,true);
      }catch{/* Invalid URL-like tokens stay unresolved. */}
    }
    return null;
  }
  function linkRpcTypes(from:Node,proto:ProtoSchema,imports:Map<string,Citation>){
    const methods=rpcTypes.get(from.id);
    if(!methods?.length||nodes.size>=maxNodes)return;
    const visible=new Map<string,{node:Node;basis:Citation[]}|null>();
    for(const id of [from.id,...imports.keys()]){
      for(const [name,node] of messages.get(id)??[]){
        if(!node)visible.set(name,null);
        else registerUnique(visible,name,{node,basis:id===from.id?[]:[imports.get(id)!]});
      }
    }
    function lookup(name:string){
      if(name.startsWith('.'))return visible.get(name.slice(1));
      if(!proto.packageName)return visible.get(name);
      if(!name.includes('.'))return visible.get(proto.packageName+'.'+name);
      // A relative qualified name can denote a nested package. Refuse
      // multiple interpretations instead of preferring a global match.
      let candidate=visible.get(name),prefix=proto.packageName;
      while(prefix){
        const found=visible.get(prefix+'.'+name);
        if(found!==undefined){
          if(candidate!==undefined)return null;
          candidate=found;
        }
        prefix=prefix.slice(0,Math.max(0,prefix.lastIndexOf('.')));
      }
      return candidate;
    }
    for(const {endpoint,rpc} of methods){
      for(const type of [rpc.input,rpc.output]){
        if(++proposals>maxProposals){truncated=true;return}
        const target=lookup(type.name);
        if(!target){unresolved++;continue}
        // The file import already accounts for any service transition.
        addEdge(endpoint,target.node,{...inferredContains,kind:'uses'},
          mergeCitations(endpoint.citations,[...target.basis,...target.node.citations]));
      }
    }
  }
  for(const scope of scopes){
    const {snapshot}=scope,{binding}=snapshot;
    const artifacts=new Map(snapshot.files.map(file=>[file.path,file.blobId]));
    for(const def of snapshot.relations){
      const from=scope.files.get(def.from)??resolve(scope,def.from,def.environment);
      const to=scope.files.get(def.to)??resolve(scope,def.to,def.environment);
      if(!from||!to){unresolved++;continue}
      connect(from,to,def,[citation(binding.id,def.path,def.line,def.note,def.path?artifacts.get(def.path):null)]);
    }
    for(const file of snapshot.files){
      const from=scope.files.get(file.path);
      if(!from)continue;
      if(file.facts.partial)truncated=true;
      const {references,proto}=file.facts as StaticFacts;
      const imports=new Map<string,Citation>();
      for(const ref of references){
        if(++proposals>maxProposals){truncated=true;break}
        const to=resolveStatic(scope,file.path,ref);
        if(!to){unresolved++;continue}
        const origins=[citation(binding.id,file.path,ref.line,null,file.blobId)];
        if(ref.protoImport)imports.set(to.id,origins[0]);
        if(ref.constructionLine&&ref.constructionLine!==ref.line)
          origins.push(citation(binding.id,file.path,ref.constructionLine,null,file.blobId));
        connect(from,to,{kind:ref.dependency?'depends':ref.kind,certainty:'inferred',environment:null,propagation:'unknown',
          ...(ref.kind==='calls'&&/^https?:\/\//i.test(ref.target)&&{httpMatch:to.kind==='endpoint'?'route':'host_only'})},
          ref.protoImport||to.kind==='package'||to.kind==='endpoint'||to.kind==='service'?mergeCitations(origins,to.citations):origins);
      }
      if(proto)linkRpcTypes(from,proto,imports);
    }
  }

  // Collapse producer → topic → consumer into one service transition.
  const publishers=new Map<string,Set<Edge>>(),subscribers=new Map<string,Set<Edge>>();
  for(const edge of edges.values()){
    if(edge.kind==='publishes'&&nodes.get(edge.to)?.kind==='topic')index(publishers,edge.to,edge);
    if(edge.kind==='subscribes'&&nodes.get(edge.from)?.kind==='topic')index(subscribers,edge.from,edge);
  }
  topicLinks: for(const [topic,incoming] of publishers){
    for(const publish of incoming){
      for(const subscribe of subscribers.get(topic)??[]){
        if(++proposals>maxProposals){truncated=true;break topicLinks}
        if(publish.environment&&subscribe.environment&&publish.environment!==subscribe.environment)continue;
        const producer=nodes.get(publish.from)!,consumer=nodes.get(subscribe.to)!;
        const from=producer.kind==='service'?producer:nodes.get(producer.serviceIds[0]??'');
        const to=consumer.kind==='service'?consumer:nodes.get(consumer.serviceIds[0]??'');
        if(!from||!to)continue;
        const certainty=publish.certainty==='conflicting'||subscribe.certainty==='conflicting'?'conflicting':
          publish.certainty==='inferred'||subscribe.certainty==='inferred'?'inferred':
          publish.certainty==='observed'&&subscribe.certainty==='observed'?'observed':'declared';
        addEdge(from,to,{kind:'event',certainty,environment:publish.environment??subscribe.environment,
          propagation:subscribe.propagation,change:subscribe.change},mergeCitations(publish.citations,subscribe.citations),
          true,undefined,[producer,nodes.get(topic)!,consumer]);
      }
    }
  }
  return {nodes:[...nodes.values()].sort((a,b)=>compare(a.id,b.id)),edges:[...edges.values()].sort((a,b)=>compare(a.id,b.id)),unresolved,truncated};
}
