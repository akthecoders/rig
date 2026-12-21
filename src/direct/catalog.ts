// A catalog entry is a local routing hint. It never carries a record, an
// access token or permission to contact the relay.
import {digest,fail,isRecord,only} from '../contracts.ts';
import {incidentInstant} from '../incident-time.ts';
import {sensitive} from '../retrieval/runtime-rank.ts';
import {sensitiveModelInput} from '../source-checks.ts';
import {directTarget,type DirectTarget} from './index.ts';

export type DirectSource={id:string;port:number;project:string}&(
  {provider:'jira_issue'|'confluence_page';tenant:string}|
  {provider:'github_issue'|'github_pull'|'gitlab_issue';tenant?:never}
);
export type DirectSuggestion=DirectSource&{
  match:'reference'|'alias'|'project'|'provider'|'configured';reason:string;number?:number;
};
function invalid():never{
  fail(400,'Choose up to eight distinct local issue, pull request or page sources with unique, nonsecret aliases.');
}

export function directSources(input:unknown,connectors:readonly unknown[]=[]):DirectSource[]{
  if(!Array.isArray(input)||input.length>8)invalid();
  const aliases=new Set<string>(),routes=new Set<string>(),result:DirectSource[]=[];
  for(const source of connectors){
    if(!isRecord(source)||typeof source.id!=='string')invalid();
    aliases.add(source.id);
  }
  for(const source of input){
    if(!isRecord(source))invalid();
    only(source,'id provider port project tenant');
    const {id,...route}=source;
    if(typeof id!=='string'||!/^[a-z][a-z0-9-]{0,31}$/.test(id)||sensitive(id)||sensitiveModelInput(id)||
      aliases.has(id))invalid();
    // Validate every component using the actual adapter. The temporary
    // number is never accepted from settings or included in the result.
    const {number,...target}=directTarget({...route,number:1});
    // Jira uses tenant to verify the reply, but its local relay path contains
    // only the project key. Two tenants cannot share that exact route.
    const key=JSON.stringify([target.provider,target.port,target.project.toLowerCase(),
      target.provider==='confluence_page'?target.tenant:null]);
    if(routes.has(key))invalid();
    routes.add(key);
    aliases.add(id);
    result.push({id,...target});
  }
  return result;
}

export function directSourceTarget(source:DirectSource,number:number):DirectTarget{
  const {provider,port,project,tenant}=source;
  return directTarget({provider,port,project,number,...(tenant===undefined?{}:{tenant})});
}

type Reference={name:string;number:number;jira:boolean};
function references(words:string[],aliases:Set<string>){
  const found=new Map<string,Reference>(),tenants=new Set<string>();
  let ambiguous=false;
  for(let i=0;i<words.length;i++){
    const word=words[i];
    // Explicit qualifiers must match the entire tenant, even when a slug
    // ends in a number and could otherwise look like a Jira issue key.
    if(word==='tenant'||/^tenant[=:]/.test(word)){
      const slug=word==='tenant'?words[++i]:word.slice(7);
      if(!slug)ambiguous=true;
      else tenants.add(slug.replace(/\.atlassian\.net$/,''));
      continue;
    }
    const host=/^([a-z0-9-]+)\.atlassian\.net$/.exec(word);
    if(host){tenants.add(host[1]);continue}
    if(word.includes('.atlassian.net'))ambiguous=true;
    const hash=/^([a-z0-9_./-]+)#([1-9]\d{0,15})$/.exec(word);
    const key=/^(?:([a-z0-9-]+)[:/])?([a-z][a-z0-9]{1,31})-([1-9]\d{0,15})$/.exec(word);
    if(!hash&&!key){
      // Don't select one half of a range, malformed reference or list.
      if(word.includes('#')||/(?:^|[:/])[a-z][a-z0-9]{1,31}-\d/.test(word))ambiguous=true;
      continue;
    }
    const number=Number(hash?hash[2]:key![3]);
    if(!Number.isSafeInteger(number)){ambiguous=true;continue}
    if(key?.[1])tenants.add(key[1]);
    if(aliases.has(word))ambiguous=true;
    found.set(word,{name:hash?hash[1]:key![2],number,jira:!!key});
  }
  return {refs:[...found.values()],tenants,ambiguous:ambiguous||found.size!==1||tenants.size>1};
}

function matches(source:DirectSource,ref:Reference,tenants:Set<string>){
  if(tenants.size&&(!source.tenant||!tenants.has(source.tenant)))return false;
  if(ref.jira)return source.provider==='jira_issue'&&source.project.toLowerCase()===ref.name;
  return source.id===ref.name||source.provider!=='jira_issue'&&source.project.toLowerCase()===ref.name;
}

function directQuestion(catalog:readonly DirectSource[],question:string){
  if(typeof question!=='string'||question.length>600||[...question].length>300||sensitive(question)||sensitiveModelInput(question))return;
  const words=question.split(/[\s()[\]{}"'“”‘’`]+/u).filter(Boolean).map(word=>
    word.replace(/[.,?!;:]+$/,'').replace(/[A-Z]/g,c=>c.toLowerCase()));
  const {refs,tenants,ambiguous}=references(words,new Set(catalog.map(source=>source.id))),tokens=new Set(words);
  const families=['github','gitlab','jira','confluence'].filter(name=>tokens.has(name));
  const pull=tokens.has('pr')||words.some((word,i)=>word==='pull'&&words[i+1]==='request');
  const issue=tokens.has('issue'),page=tokens.has('page');
  const hits=catalog.filter(source=>refs.some(ref=>matches(source,ref,tenants)));
  return {words,refs,tenants,ambiguous,tokens,families,pull,issue,page,hits};
}

// Match complete ASCII identifiers. No fuzzy search, path suffix matching,
// word substitution or inference from a previous question or model output.
export function rankDirectSources(sources:readonly DirectSource[],question:string,preferences?:ReadonlyMap<string,number>):DirectSuggestion[]{
  const catalog=directSources(sources);
  const parsed=directQuestion(catalog,question);
  return parsed?rank(catalog,parsed,preferences):[];
}

function rank(catalog:readonly DirectSource[],parsed:NonNullable<ReturnType<typeof directQuestion>>,preferences?:ReadonlyMap<string,number>){
  const {words,refs,tenants,ambiguous,tokens,families,pull,issue,page,hits}=parsed;
  const rows=catalog.map(source=>{
    const family=source.provider.split('_')[0],provider=families.includes(family);
    const exact=hits.includes(source),alias=tokens.has(source.id);
    const tenant=!!source.tenant&&tenants.size===1&&tenants.has(source.tenant);
    const qualified=!tenants.size||tenant;
    const project=qualified&&tokens.has(source.project.toLowerCase());
    const isPage=source.provider==='confluence_page',isIssue=!isPage&&source.provider!=='github_pull';
    const typeHint=pull&&source.provider==='github_pull'||issue&&isIssue||page&&isPage;
    const compatible=(!families.length||families.length===1&&provider)&&
      (!pull||source.provider==='github_pull')&&(!issue||isIssue)&&(!page||isPage)&&
      // A bare numeric space ID could also be a project on another
      // system. Require the alias or a named provider for a page hint.
      (!isPage||(provider||refs[0]?.name===source.id)&&!words.some((word,i)=>
        /^\d/.test(word)&&!word.includes('#')&&
        !(words[i-1]==='space'&&word===source.project)&&!(words[i-1]==='page'&&word===String(refs[0]?.number))));
    const select=exact&&!ambiguous&&hits.length===1&&compatible;
    const match:DirectSuggestion['match']=exact?'reference':alias&&qualified?'alias':
      project||tenant&&!refs.length?'project':provider&&qualified?'provider':'configured';
    // Rationale is controlled text. Never reflect a question, record body,
    // unmatched project, tenant or partial reference into the catalog.
    const reason=match==='reference'?(select?'Exact configured reference. Review the source and number.':
      'Reference needs clarification. Choose the source and enter the number.'):
      match==='alias'?'Exact source alias in the question.':
      match==='project'?(project?(isPage?'Exact configured space in the question.':'Exact configured project in the question.'):
        isPage?'Exact Confluence tenant in the question.':'Exact Jira tenant in the question.'):
      match==='provider'?'Provider named in the question.':'Configured local source.';
    const score=({reference:40,alias:30,project:20,provider:10,configured:0})[match]+
      (provider?2:0)+(typeHint&&match!=='configured'?1:0);
    const suggestion:DirectSuggestion={...source,match,reason,...(select?{number:refs[0].number}:{})};
    // Use the complete normalized route, never just the alias. Reference
    // selection and ambiguity checks above are independent of this order.
    return {suggestion,score,preference:preferences?.get(digest(source))??0};
  });
  return rows.sort((a,b)=>b.score-a.score||b.preference-a.preference||(a.suggestion.id<b.suggestion.id?-1:a.suggestion.id>b.suggestion.id?1:0))
    .map(row=>row.suggestion);
}

// Only after a successful, identity-checked read. A Jira record has an
// independently verified key. An alias has meaning only via this turn's
// unambiguous saved association, including the exact reviewed route.
export function reviewedRecordReference(catalog:readonly DirectSource[],question:string,target:DirectTarget){
  const parsed=directQuestion(catalog,question);
  if(!parsed||parsed.ambiguous)return;
  const {refs:[ref],hits,tenants,families,pull,page}=parsed;
  if(ref.number!==target.number)return;
  if(hits.length){
    const selected=rank(catalog,parsed).find(row=>row.number===target.number);
    if(!selected||selected.provider!==target.provider||selected.port!==target.port||
       selected.project!==target.project||selected.tenant!==target.tenant)return;
    if(!ref.jira)return selected.id===ref.name?selected.id:undefined;
  }
  if(ref.jira&&target.provider==='jira_issue'&&target.project.toLowerCase()===ref.name&&
     (!tenants.size||tenants.has(target.tenant))&&!pull&&!page&&families.every(name=>name==='jira'))
    return ref.name+'-'+ref.number;
}

export type DirectRevision={recordId:string;updatedAt:string;stamp:string;projectPin:string;pageVersion?:number};
export type DirectDrift='first'|'replaced'|'unchanged'|'conflict'|'updated'|'older';
// The caller keys receipts by record identity within one approved turn. These
// comparisons need no retained text and confer no authority to read again.
export function directDrift(previous:DirectRevision|undefined,current:DirectRevision):DirectDrift{
  if(!previous)return 'first';
  if(previous.recordId!==current.recordId||previous.projectPin!==current.projectPin)return 'replaced';
  const before=incidentInstant(previous.updatedAt),after=incidentInstant(current.updatedAt);
  if(previous.pageVersion!==undefined||current.pageVersion!==undefined){
    if(previous.pageVersion===undefined||current.pageVersion===undefined)return 'replaced';
    if(previous.pageVersion===current.pageVersion)
      return before.ns===after.ns&&previous.stamp===current.stamp?'unchanged':'conflict';
    if(before.ns===after.ns||previous.stamp===current.stamp||
       (before.ns<after.ns)!==(previous.pageVersion<current.pageVersion))return 'conflict';
  }
  if(previous.stamp===current.stamp)return before.ns===after.ns?'unchanged':'conflict';
  if(before.ns===after.ns)return 'conflict';
  return before.ns<after.ns?'updated':'older';
}
