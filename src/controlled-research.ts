import {digest,fail,textField,type Data} from './contracts.ts';
import {lexicalTerms,relatedKinds} from './lab/intents.ts';
import {sensitive} from './local-search.ts';
import {researchAnchors,researchAnchorMatches,type ResearchAnchor} from './research.ts';

async function fixture(dataset:unknown){
  if(dataset!=='relay'&&dataset!=='work'&&dataset!=='media')fail(400,'Choose a fictional dataset.');
  const {seed,sourceFor}=await import('../fixtures/lab/seeds.ts');
  const {readSources,protocol}=await import('./lab/broker.ts');
  const state=seed(dataset,dataset==='work'?'me':dataset==='media'?'diagnosis':'journey');
  // Keep outbound capability order independent of private query terms.
  const ordered=[...state.allowed()].sort();
  const authority={organization:state.org,account:state.caller,project:state.project,generation:state.generation,
    asOf:state.asOf,schema:'service.v1',destination:'private display',protocols:[protocol.current,protocol.direct]};
  const key=(source:string,{id,revision,kind,project,value}:Data)=>digest([source,id,revision,kind,project,value]);
  const native=ordered.flatMap(source=>state.read(source).map(row=>key(source,row))).sort();
  return {state,sourceFor,readSources,ordered,authority,key,native,basis:digest([authority,ordered,native])};
}

// Revalidate the local fictional source version without claiming to poll its two adapters.
export async function controlledEvidenceBasis(dataset:unknown,checkAccess:()=>void){
  checkAccess();
  const {basis}=await fixture(dataset);
  checkAccess();
  return basis;
}

// The transports receive only the fictional capabilities and coordinates. The
// question, explicit constraints and private project data stay in the daemon.
export async function compareServiceEvidence(a:Data,checkAccess:()=>void,until=Infinity,carried:ResearchAnchor[]=[]){
  const question=textField(a.question,300);
  if(sensitive(question))fail(400,'Choose a fictional dataset and a short question.');
  const terms=lexicalTerms(question);
  const anchors=[...new Map([...researchAnchors(question),...carried].map(anchor=>[anchor.type+'\0'+anchor.text,anchor])).values()];
  if(!terms.length||anchors.length>8)fail(400,'Name a service or use up to eight explicit search constraints.');
  checkAccess();
  const {state,sourceFor,readSources,ordered,authority,key,native,basis}=await fixture(a.dataset);
  const topics=new Set(relatedKinds(question).map(sourceFor));
  const deadline=Math.min(until,performance.now()+8000);
  checkAccess();
  const poll=async(route:'current'|'direct')=>{
    try{return await readSources(state,route,ordered,{checkAccess,deadline})}
    catch{checkAccess();fail(503,'Fictional service read unavailable. No results retained.')}
  };
  const [mcpRead,directRead]=await Promise.allSettled([poll('current'),poll('direct')]);
  checkAccess();
  if(mcpRead.status==='rejected')throw mcpRead.reason;
  if(directRead.status==='rejected')throw directRead.reason;
  const mcp=mcpRead.value,direct=directRead.value;
  const recordsDigest=digest(native);
  if([mcp,direct].some(r=>digest(r.observations.map(row=>key(row.source,row)).sort())!==recordsDigest))fail(409,'The three readings disagree.');
  const references=anchors.filter(anchor=>anchor.type==='reference');
  const constraints=anchors.filter(anchor=>anchor.type!=='reference');
  const ranked=mcp.observations.flatMap(row=>{
    const body=row.id+' '+row.kind+' '+JSON.stringify(row.value),excerpt=body.slice(0,400).toWellFormed();
    const visible=(anchor:ResearchAnchor)=>researchAnchorMatches(anchor,body)&&researchAnchorMatches(anchor,excerpt);
    if(references.length&&!references.some(visible)||constraints.some(anchor=>!visible(anchor)))return [];
    const tokens=new Set(excerpt.toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]);
    const exact=references.some(anchor=>researchAnchorMatches(anchor,row.id));
    const matches=terms.filter(t=>tokens.has(t)).length;
    const score=exact||matches?(exact?30:0)+(topics.has(row.source)?2:0)+matches:0;
    return score?[{title:row.kind+' · '+row.id,projectName:'Fictional '+state.project,revision:row.revision,
      excerpt,tier:'fictional',sourceId:row.evidenceId,capability:row.source+'.read',
      observedAt:row.observedAt,score}]:[];
  }).sort((a,b)=>b.score-a.score||a.title.localeCompare(b.title));
  const coverage='Compared '+native.length+' permitted fictional records across MCP, direct and fixture storage at '+state.asOf+'.';
  const reason=(ranked.length?'These excerpts are possible matches and do not establish an answer.':'No fictional passage matched the search constraints.')+
    ' '+coverage+' No private inputs were sent.';
  checkAccess();
  if(performance.now()>=deadline)fail(503,'Fictional service comparison expired. No results retained.');
  return {basis,result:{status:ranked.length?'partial':'unknown',reason,
    checked:['MCP','Direct','Fixture storage'],authority,terms,results:ranked.slice(0,16),truncated:ranked.length>16,
    canWiden:false,externalReads:0,fixtureCalls:mcp.calls+direct.calls}};
}

export async function compareServices(a:Data,checkAccess:()=>void){
  return (await compareServiceEvidence(a,checkAccess)).result;
}
