import {digest,fail,id,isRecord,only,stale,type Data} from '../contracts.ts';
import {sensitive} from '../retrieval/runtime-rank.ts';
import {sensitiveModelInput} from '../source-checks.ts';

export type Brief={fileId:string;revision:string;draftRevision:string;baseDigest:string};
function pin(file:Data):Brief{
  if(!['ticket','contract','decision'].includes(file.kind)||file.conflict)fail(409,'Choose a current ticket, contract or decision snapshot.');
  return {fileId:file.fileId,revision:file.revision,draftRevision:file.draftRevision,baseDigest:file.baseDigest};
}
export function verifyBrief(value:unknown,open:(key:string)=>Data){
  if(!isRecord(value))fail(400,'Select a requirement snapshot first.');
  only(value,'fileId revision draftRevision baseDigest');
  const basis=pin(open(id(value.fileId)));
  if(digest(value)!==digest(basis))stale();
  return basis;
}

// Parse a selected private requirement as inert text. Never turn file names,
// URLs, imperatives or checkboxes into tool calls, effects or source grants.
export function proposeBrief(file:Data){
  const brief=pin(file);
  const items=new Map<string,{query:string;score:number}>();
  let title='',inCriteria=false,fence='',skipped=0;
  for(const raw of String(file.text).split(/\r\n|\r|\n/)){
    const text=raw.trim();
    const marker=/^(\x60{3,}|~{3,})/.exec(text)?.[1];
    if(fence){
      if(marker?.startsWith(fence)&&text===marker)fence='';
      continue;
    }
    if(marker){fence=marker;continue;}
    if(!text)continue;
    const heading=/^#{1,6}\s+(.+)$/.exec(text)?.[1]??(text.endsWith(':')?text.slice(0,-1):'');
    const list=/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;
    const query=text.replace(list,'').trim();
    if(sensitive(text)||sensitiveModelInput(text)||query.length>400||/[<>]/.test(text)){skipped++;if(heading)inCriteria=false;continue;}
    if(heading){
      inCriteria=/\b(?:acceptance|criteria|constraints|specification|requirements|expected behavior|success|non[- ]?goals)\b/i.test(heading);
      if(!title&&!inCriteria)title=heading;
      continue;
    }
    if(query.length<4)continue;
    const score=(inCriteria?8:0)+(/\b(?:must|shall|should|required|given|when|then|expected|cannot|never|without|only)\b/i.test(query)?4:0)+(list.test(text)?2:0);
    const key=query.toLowerCase();
    if(!items.has(key)||items.get(key)!.score<score)items.set(key,{query,score});
  }
  const ordered=[...items.values()].sort((a,b)=>b.score-a.score);
  const chosen=ordered.filter(r=>r.score>0).slice(0,6);
  if(!chosen.length&&ordered.length)chosen.push(ordered[0]);
  if(!chosen.length)fail(400,'No usable requirement text. Create a goal manually.');
  return {version:1,brief,name:file.name,outcome:title||chosen[0].query,omitted:skipped+ordered.length-chosen.length,
    criteria:chosen.map(({query})=>({type:'research' as const,query,crossCheck:true as const}))};
}
