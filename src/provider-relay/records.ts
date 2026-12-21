import {decodeIntegerRecord,digest,isRecord,type Data} from '../contracts.ts';
import {directEndpoint,type DirectTarget} from '../direct/index.ts';
import {directDrift,type DirectRevision} from '../direct/catalog.ts';
import {projectRecord} from '../direct/record.ts';
import {validateInbound} from '../incident-feed.ts';
import {assignmentEventId,assignmentReference,assignmentTitle,contractPrefix,ticketPrefix,type AssignmentGrant} from './assignment.ts';
import {AccessLost,ensure,type AssignmentFeed,type Policy,type ProviderRead} from './service.ts';

export type Read=(provider:ProviderRead['provider'],path:string)=>Promise<string>;
export class Withdrawn extends Error {}
export const localPath=(endpoint:string)=>endpoint.slice(endpoint.indexOf('/',8));
function fields(value:Data,names:string){
  return Object.fromEntries(names.split(' ').filter(name=>Object.hasOwn(value,name)).map(name=>[name,value[name]]));
}
// Rebuild only the supported, plain ADF subset. Paragraph metadata
// (including local IDs) is not needed for either text or revision checks.
function document(value:Data|null){
  if(value===null)return null;
  return {type:'doc',version:1,content:value.content.map((row:Data)=>({type:'paragraph',content:row.content??[]}))};
}
function assigned(target:DirectTarget,raw:Data,who:string){
  if(target.provider==='jira_issue'){
    const holder=raw.fields?.assignee;
    return isRecord(holder)&&holder.accountId===who&&(holder.active===undefined||holder.active===true);
  }
  const {assignee,assignees}=raw;
  if(!Array.isArray(assignees)||!assignees.length||assignees.length>32||
     assignees.some(row=>!isRecord(row)||!Number.isSafeInteger(row.id)||row.id<1))return false;
  const ids=new Set(assignees.map(row=>String(row.id)));
  return ids.size===assignees.length&&ids.has(who)&&
    (assignee===undefined||isRecord(assignee)&&Number.isSafeInteger(assignee.id)&&ids.has(String(assignee.id)));
}
export function recordPath(target:DirectTarget){
  if(target.provider==='confluence_page')return '/wiki/api/v2/pages/'+target.number+'?body-format=atlas_doc_format';
  const path=localPath(directEndpoint(target));
  return path+(target.provider==='jira_issue'?'?fields=project,security,assignee,summary,description,status,created,updated':'');
}

// The exact grant for a Confluence target must separately certify public
// visibility. A page's 'current' field alone is not visibility evidence.
function confluence(target:DirectTarget,raw:Data){
  if(raw.version===1&&raw.page)return raw;
  ensure(raw.visibility==='public'&&!('error' in raw||'errors' in raw)&&
    raw.private!==true&&raw.confidential!==true&&isRecord(raw.version)&&isRecord(raw.body?.atlas_doc_format)&&
    raw._links?.base==='https://'+target.tenant+'.atlassian.net/wiki');
  return {version:1,tenant:target.tenant,visibility:'public',page:{
    ...fields(raw,'id spaceId status title createdAt'),version:fields(raw.version,'number createdAt'),
    body:{atlas_doc_format:fields(raw.body.atlas_doc_format,'value representation')},_links:{base:raw._links.base}}};
}
function minimal(target:DirectTarget,record:Data):Data{
  if(target.provider==='confluence_page'){
    const adf=record.page.body.atlas_doc_format;
    return {...record,page:{...record.page,body:{atlas_doc_format:{representation:adf.representation,
      value:JSON.stringify(document(decodeIntegerRecord(adf.value)))}}}};
  }
  if(target.provider==='jira_issue'){
    const f=record.fields,key=f.status?.statusCategory?.key;
    return {...fields(record,'id key self'),fields:{...fields(f,'summary created updated'),
      project:fields(f.project,'key id self'),description:document(f.description),
      ...(['new','indeterminate','done'].includes(key)&&{status:{statusCategory:{key}}})}};
  }
  const common=fields(record,'id title updated_at created_at');
  const state=record.state==='closed'||record.state===(target.provider==='gitlab_issue'?'opened':'open');
  if(state)Object.assign(common,fields(record,'state closed_at'));
  if(target.provider==='gitlab_issue')return {...common,...fields(record,'project_id iid issue_type confidential description'),
    _links:fields(record._links,'self project')};
  const repo=(r:Data)=>fields(r,'id full_name url name private visibility');
  const pull=target.provider==='github_pull';
  return {...common,...fields(record,'number url repository_url body'),
    ...(record.repository&&{repository:repo(record.repository)}),
    ...(pull&&{base:{repo:repo(record.base.repo)},...(state&&fields(record,'merged merged_at'))})};
}

export function records(policy:Policy,subject:string,grant?:AssignmentGrant){
  const seen=new Map<string,DirectRevision>(),blocked=new Set<string>();
  let pin:string|undefined;
  const paths=new Map(Array.from(policy.selected,([key,target])=>[localPath(directEndpoint(target)),key]));
  function binding(feed:AssignmentFeed){
    return digest([seen.get(feed.task)?.stamp,seen.get(feed.requirement)?.stamp]);
  }
  async function get(key:string,read:Read){
    const target=policy.selected.get(key);
    ensure(target&&!blocked.has(key));
    const raw=decodeIntegerRecord(await read(target.provider,recordPath(target)));
    const data=target.provider==='confluence_page'?confluence(target,raw):raw;
    const page=projectRecord(target,data);
    const feed=policy.feed;
    if(feed?.kind==='assignment'&&feed.task===key&&(!assigned(target,raw,feed.assignee)||
       !page.recordState||!['open','opened','to_do','in_progress'].includes(page.recordState)))throw new Withdrawn();
    if(grant&&feed?.kind==='assignment'){
      const expected=grant.expected;
      if(key===feed.task&&(page.recordId!==expected.taskId||page.projectId!==expected.taskProjectId||
        page.updatedAt!==expected.taskUpdatedAt))throw new Withdrawn();
      if(key===feed.requirement&&(page.pageCreatedAt!==expected.pageCreatedAt||page.pageVersion!==expected.pageVersion||
        page.updatedAt!==expected.pageUpdatedAt))throw new Withdrawn();
    }
    const body=minimal(target,data);
    ensure(digest(projectRecord(target,body))===digest(page));
    const {recordId,projectId,updatedAt,pageVersion,pageCreatedAt}=page;
    const stamp=digest(page);
    const current={recordId,updatedAt,pageVersion,stamp,projectPin:digest([projectId,pageCreatedAt])};
    const drift=directDrift(seen.get(key),current);
    if(drift==='replaced'||drift==='conflict'){blocked.add(key);throw new AccessLost()}
    ensure(drift!=='older');
    seen.set(key,current);
    // Direct reads and polling share a single permission and revision
    // history. Never serve changed content under an admitted assignment.
    if(feed?.kind==='assignment'&&pin&&binding(feed)!==pin)throw new Withdrawn();
    return {body,page,stamp};
  }
  async function assignment(feed:AssignmentFeed,read:Read){
    // Recheck the assignment around the requirement. A changed record
    // cannot silently broaden an existing task or spawn a duplicate task.
    const a=await get(feed.task,read),b=await get(feed.requirement,read);
    const verified=await get(feed.task,read);
    const snapshot=digest([a.stamp,b.stamp]);
    if(verified.stamp!==a.stamp||snapshot!==binding(feed)||pin&&snapshot!==pin)throw new Withdrawn();
    const source='urn:rig:assignment:'+feed.instance;
    const key=grant?assignmentEventId(grant.pin):digest(['rig.assignment.v1',subject,source,feed.task,a.page.recordId,a.page.projectId]);
    const event=validateInbound({specversion:'1.0',source,id:key,type:'task.assigned',data:{
      reference:grant?assignmentReference(grant.pin):'TASK-'+key.slice(0,20),title:assignmentTitle,inputs:[
        {kind:'ticket',text:ticketPrefix(a.page.updatedAt)+a.page.text},
        {kind:'contract',text:contractPrefix(b.page.pageVersion!,b.page.updatedAt)+b.page.text}
      ]}});
    pin=snapshot;
    return event;
  }
  async function direct(key:string,read:Read){
    // A reviewed requirement may also be opened while polling is off.
    // Its assignment is still required on both sides of the page read.
    const feed=policy.feed;
    if(feed?.kind!=='assignment'||key!==feed.requirement)return get(key,read);
    const before=await get(feed.task,read);
    const page=await get(key,read);
    const after=await get(feed.task,read);
    if(before.stamp!==after.stamp||seen.get(key)?.stamp!==page.stamp)throw new Withdrawn();
    return page;
  }
  return {paths,direct,assignment};
}
