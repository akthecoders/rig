import {stale,type Data} from '../contracts.ts';
import {briefKnowledge,taskSearch,type KnowledgeSource} from './knowledge.ts';
import {audienceIndex} from './sections.ts';

// Managed source and team IDs follow team-access.validId. They need not
// be private-library UUIDv4s. No authority is derived from these strings.
const managedId=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);

// The server has already checked organization membership, team membership,
// exact source grants and the independent publisher. Build the view only
// inside the same expiring projection. Never copy it into a private library.
export function boardBrief(board:Data,asOf:number,briefTaskId?:string){
  const focus=briefTaskId===undefined?[]:board.tasks.filter((task:Data)=>task.taskId===briefTaskId);
  if(briefTaskId!==undefined&&(!managedId(briefTaskId)||focus.length!==1))stale();
  const published=board.knowledge.filter((entry:Data)=>entry.status==='published'&&entry.audience!==undefined);
  if(!published.length||published.length>160){if(briefTaskId!==undefined)stale();return}
  const teams=new Map<string,string>();
  const sources:KnowledgeSource[]=[],citations=new Map<string,{title:string;sourceId:string;revision:string}>();
  for(const entry of published){
    try{
      const {level,purpose,teamId,version}=entry.audience;
      if(version!==1||!['policy','practice'].includes(purpose)||!['team','organization'].includes(level)||
        entry.authorId===entry.reviewerId||!managedId(entry.reviewerId)||!managedId(entry.authorId)||
        !managedId(entry.knowledgeId)||!managedId(entry.sourceId)||typeof entry.sourceRevision!=='string'||
        !/^[1-9]\d{0,18}$/.test(entry.sourceRevision)||BigInt(entry.sourceRevision)>9223372036854775807n||
        (level==='team'?!managedId(teamId):teamId!==undefined))continue;
      const key=entry.knowledgeId,sourceId=entry.sourceId;
      if(citations.has(key))return;
      const index=audienceIndex(entry.title,entry.text,key);
      if(!index)continue;
      const publication=board.audit.find((e:Data)=>e.action==='promote'&&e.knowledgeId===key&&e.actorId===entry.reviewerId);
      const updatedAt=Number.isSafeInteger(publication?.at)&&publication.at>=0?Math.min(asOf,publication.at):0;
      if(level==='team'&&!teams.has(teamId))teams.set(teamId,'Team '+(teams.size+1));
      const group=level==='team'?teams.get(teamId):undefined;
      sources.push({sourceId:key,revision:entry.sourceRevision,title:entry.title,scope:level,purpose,group,index,updatedAt,
        reviewedFactIds:index.sections.flatMap(s=>s.facts.map(f=>f.factId))});
      citations.set(key,{title:entry.title,sourceId,revision:entry.sourceRevision});
    }catch{/* Exclude unusable records without echoing protected input. */}
  }
  // Never present a settled result from only a prefix. The board itself
  // permits up to 160 items, including conflicting late contributions.
  if(sources.length!==published.length)return {version:1,...(briefTaskId&&{briefTaskId}),sourceCount:sources.length,
    omitted:published.length-sources.length,points:[],questions:[]};
  // Derive the assignment and related publications from this exact leased
  // view. Never send private task text or persist the selected assignment.
  const linked=briefTaskId===undefined?undefined:new Set<string>(published
    .filter((entry:Data)=>entry.taskId===briefTaskId).map((entry:Data)=>entry.knowledgeId));
  const {brief,questions}=briefKnowledge(sources,taskSearch(focus[0]?.title),asOf,linked);
  const cite=(c:{sourceId:string;line:number})=>({...citations.get(c.sourceId)!,knowledgeId:c.sourceId,line:c.line});
  return {version:1,...(briefTaskId&&{briefTaskId}),sourceCount:sources.length,omitted:published.length-sources.length,
    points:brief.map(b=>({text:b.text,citations:b.citations.map(cite)})),
    questions:questions.map(q=>({text:q.prompt,citations:q.citations.map(cite)}))};
}
