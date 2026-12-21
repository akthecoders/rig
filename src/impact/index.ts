import {edgeSummary,nodeSummary,type Citation,type Direction,type Edge,type Node} from '../context/model.ts';

type OneDirection=Exclude<Direction,'both'>;
type EvidenceState='current'|'stale'|'unknown';
type Classification='confirmed incompatibility'|'potential impact'|'compatible under checked conditions'|'unknown';
type Step={edge:Edge;from:Node;to:Node;state:EvidenceState};
type Path={service:Node;direction:OneDirection;steps:Step[];seen:Set<string>};
type ImpactInput={
  origins:Node[];
  direction:Direction;
  depth:number;
  change:string|null;
  node:(id:string)=>Node|null;
  edges:(id:string,direction:OneDirection,limit:number)=>Edge[];
  state:(citation:Citation)=>EvidenceState;
};

const maxServices=100,maxRelationships=400,maxAlternates=2;

function classify(steps:Step[],change:string|null):Classification{
  if(steps.some(step=>step.edge.certainty==='conflicting'||step.edge.httpMatch==='host_only'||step.state!=='current'))return 'unknown';
  const last=steps.at(-1)!;
  if(change&&last.edge.certainty==='observed'&&last.edge.change===change){
    if(last.edge.propagation==='stops')return 'compatible under checked conditions';
    if(last.edge.propagation==='incompatible'&&steps.slice(0,-1).every(step=>step.edge.certainty==='observed'&&step.edge.propagation==='supports'&&step.edge.change===change))
      return 'confirmed incompatibility';
  }
  return 'potential impact';
}

export function inspectImpact(input:ImpactInput){
  const relationships=new Set<string>(),services=new Set(input.origins.map(node=>node.id));
  const paths:{path:Path;classification:Classification}[]=[];
  const directions:OneDirection[]=input.direction==='both'?['incoming','outgoing']:[input.direction];
  let truncated=false;
  for(const direction of directions){
    const pending:Path[]=input.origins.map(service=>({service,direction,steps:[],seen:new Set([service.id])}));
    const visits=new Map(input.origins.map(node=>[node.id,{depth:0,count:1}]));
    for(let cursor=0;cursor<pending.length;cursor++){
      const path=pending[cursor];
      if(path.steps.length>=input.depth)continue;
      const edges=input.edges(path.service.id,direction,maxRelationships+1);
      if(edges.length>maxRelationships)truncated=true;
      for(const edge of edges.slice(0,maxRelationships)){
        const targetId=direction==='incoming'?edge.from:edge.to;
        if(path.seen.has(targetId))continue;
        if(!relationships.has(edge.id)){
          if(relationships.size>=maxRelationships){truncated=true;break}
          relationships.add(edge.id);
        }
        const to=input.node(targetId);
        if(!to)continue;
        const hop=path.steps.length+1;
        const prior=visits.get(to.id);
        if(prior&&(prior.depth<hop||prior.count>=maxAlternates))continue;
        if(!services.has(to.id)&&services.size>=maxServices){truncated=true;continue}
        services.add(to.id);
        visits.set(to.id,{depth:hop,count:(prior?.count??0)+1});
        const evidence=edge.citations.map(input.state);
        const state:EvidenceState=evidence.includes('stale')?'stale':evidence.length&&evidence.every(s=>s==='current')?'current':'unknown';
        const steps=[...path.steps,{edge,from:path.service,to,state}];
        const next={service:to,direction,steps,seen:new Set([...path.seen,to.id])};
        const classification=classify(steps,input.change);
        paths.push({path:next,classification});
        if(classification!=='compatible under checked conditions')pending.push(next);
      }
    }
  }
  paths.sort((a,b)=>a.path.steps.length-b.path.steps.length);
  return {paths,truncated,services:services.size,relationships:relationships.size};
}

export function impactPath(path:Path,classification:Classification,evidence:(citation:Citation)=>unknown){
  return {service:nodeSummary(path.service),hops:path.steps.length,direction:path.direction,classification,
    transitions:path.steps.map(step=>({from:nodeSummary(step.from),to:nodeSummary(step.to),edge:edgeSummary(step.edge),
      evidence:step.edge.citations.slice(0,8).map(evidence),freshness:step.state,
      flow:step.edge.kind==='event'?'producer to consumer':'dependent to provider'}))};
}
