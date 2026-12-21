import {digest,isRecord,only,type Data} from '../contracts.ts';
import {incidentInstant,millisecondsToNs} from '../incident-time.ts';
import type {Policy,ProviderContext} from './service.ts';

type Revision={version:2;taskUpdatedAt:string;pageVersion:number;pageUpdatedAt:string};
export type AssignmentScope=Readonly<Revision&{taskId:string;taskProjectId:string|null;pageCreatedAt:string}>;
export type AssignmentPin=Readonly<Revision&{stamp:string}>;
export type AssignmentGrant={expected:AssignmentScope;pin:AssignmentPin};

function requirePin(valid:unknown):asserts valid{
  if(!valid)throw Error('Invalid assignment enrollment.');
}
function time(raw:unknown){
  const instant=incidentInstant(raw);
  requirePin(instant.text===raw&&instant.ns>0n&&instant.ns<=millisecondsToNs(Date.now()));
  return instant.ns;
}
function revision(raw:Data):Revision{
  const {version,taskUpdatedAt,pageVersion,pageUpdatedAt}=raw;
  requirePin(version===2&&Number.isSafeInteger(pageVersion)&&pageVersion>0);
  time(taskUpdatedAt);time(pageUpdatedAt);
  return {version,taskUpdatedAt,pageVersion,pageUpdatedAt};
}
export function assignmentPin(value:unknown):AssignmentPin{
  requirePin(isRecord(value));
  only(value,'version taskUpdatedAt pageVersion pageUpdatedAt stamp');
  requirePin(typeof value.stamp==='string'&&/^[a-f0-9]{64}$/.test(value.stamp));
  return {...revision(value),stamp:value.stamp};
}

// External IDs and page birth are independently enrolled. The digest of
// the exact pair excludes only local aliases, listener and session details.
export function assignmentGrant(context:ProviderContext,policy:Policy,value:unknown,https:boolean):AssignmentGrant|undefined{
  if(value===undefined)return;
  const {feed}=policy;
  requirePin(isRecord(value)&&feed?.kind==='assignment');
  only(value,'version taskUpdatedAt pageVersion pageUpdatedAt taskId taskProjectId pageCreatedAt');
  const {taskId,taskProjectId,pageCreatedAt}=value,rev=revision(value);
  const task=policy.selected.get(feed.task),page=policy.selected.get(feed.requirement);
  const validId=(id:unknown)=>typeof id==='string'&&/^[1-9]\d{0,15}$/.test(id)&&Number.isSafeInteger(Number(id));
  requirePin(task&&page&&validId(taskId)&&(validId(taskProjectId)||taskProjectId===null&&task.provider==='github_issue')&&
    (task.provider!=='gitlab_issue'||task.project===taskProjectId)&&time(pageCreatedAt)<=time(rev.pageUpdatedAt));
  const route=({provider,project,number,tenant}:NonNullable<typeof task>)=>[provider,tenant??null,
    provider.startsWith('github_')?project.toLowerCase():project,number];
  const stamp=digest(['rig.assignment-pair.v2',https?'https':'controlled',context.organization,context.subject,
    feed.instance,feed.assignee,route(task),taskId,taskProjectId,route(page),pageCreatedAt]);
  return {expected:{...rev,taskId,taskProjectId,pageCreatedAt},pin:{...rev,stamp}};
}

export const assignmentCondition=(pin:AssignmentPin,source:string)=>digest(['rig.assignment-condition.v2',pin,source]);
export const assignmentEventId=(pin:AssignmentPin)=>digest(['rig.assignment-event.v2',pin]);
export const assignmentTitle='Review assigned work and requirement';
export const assignmentReference=(pin:AssignmentPin)=>'TASK-'+pin.stamp.slice(0,20);
export const ticketPrefix=(at:string)=>'Task supplied at revision '+at+'.\n';
export const contractPrefix=(version:number,at:string)=>'Requirement version '+version+' dated '+at+'.\n';

export function matchesAssignment(event:Data,source:string,pin:AssignmentPin){
  const data=event.data,inputs=data?.inputs;
  const entry=(row:Data,kind:string,prefix:string)=>row?.kind===kind&&typeof row.text==='string'&&
    row.text.startsWith(prefix)&&!!row.text.slice(prefix.length).trim();
  return event.specversion==='1.0'&&event.source===source&&event.type==='task.assigned'&&event.id===assignmentEventId(pin)&&
    data?.reference===assignmentReference(pin)&&data.title===assignmentTitle&&Array.isArray(inputs)&&inputs.length===2&&
    entry(inputs[0],'ticket',ticketPrefix(pin.taskUpdatedAt))&&entry(inputs[1],'contract',contractPrefix(pin.pageVersion,pin.pageUpdatedAt));
}
