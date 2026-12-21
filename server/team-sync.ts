import {binding,Denied,digest,fields,object,requireThat,role,validId,validLabel,type Data,type Identity} from './team-access.ts';
import {bump,cursor,stamped,versions,type State,type Project} from './team-state.ts';
import {cancelProject} from './team-runs.ts';

export function visible(p:Project|undefined,a:Identity):p is Project{
  return !!p&&p.state!=='deleted'&&(p.admin===a.principalId||role(a,p.projectId,'view'));
}
// The projection is a set of exact public project revisions. No label,
// credential, grant, team membership data or hidden project enters the pin.
export function offlineProjection(s:State,a:Identity){
  const {incarnation,policyVersion,visibilityVersion}=versions(s,a);
  const rows=Object.values(s.projects).filter(p=>p.offline===true&&p.state==='active'&&visible(p,a))
    .map(p=>[p.projectId,p.revision]).sort(([x],[y])=>x<y?-1:x===y?0:1);
  return digest(['team-offline-view.v1',a.orgId,a.principalId,a.deviceId,incarnation,policyVersion,visibilityVersion,rows]);
}
const publicProject=(p:Project)=>({projectId:p.projectId,revision:p.revision,state:p.state,shareLabel:p.shareLabel});
const day=86_400_000;
const labelFields=['eventVersion','eventId','projectId','type','expectedRevision','sourceTime','payload'];
function event(s:State,a:Identity,item:Data,now:number,archive=false){
  const {projectId:id,eventId,type,expectedRevision,payload}=item;
  requireThat(validId(id)&&validId(eventId));
  const key='e:'+eventId;
  const previous=s.receipts[key],project=s.projects[id];
  if(previous){
    requireThat(previous.binding===binding(a)&&previous.hash===digest(item)&&previous.projectId===id,'REVISION_CONFLICT',409);
    requireThat(visible(project,a)&&previous.at>now-30*day,'OUTCOME_UNKNOWN',409);
    return previous.value;
  }
  fields(item,labelFields);
  requireThat(item.eventVersion===1&&typeof item.sourceTime==='string'&&Number.isFinite(Date.parse(item.sourceTime))&&
    item.sourceTime.endsWith('Z')&&object(payload));
  if(type==='project.registered'){
    fields(payload,['shareLabel','offline']);
    requireThat(validLabel(payload.shareLabel)&&(payload.offline===undefined||typeof payload.offline==='boolean'));
    requireThat(a.canCreateProject===true,'ACCESS_DENIED',403);
    requireThat(!project&&expectedRevision==='0','REVISION_CONFLICT',409);
    s.projects[id]={admin:a.principalId,projectId:id,state:'active',revision:'1',shareLabel:payload.shareLabel,offline:payload.offline===true};
  }else{
    requireThat(visible(project,a)&&project.state==='active'&&(project.admin===a.principalId||role(a,id,'admin')),'NOT_AVAILABLE',404);
    requireThat(expectedRevision===project.revision,'REVISION_CONFLICT',409);
    if(archive&&type==='project.archived'){
      project.state='archived';
      s.visibility=bump(s.visibility);
      cancelProject(s,id,now);
      s.cursors={};
    }else{
      fields(payload,['shareLabel']);requireThat(type==='project.labelUpdated'&&validLabel(payload.shareLabel));
      project.shareLabel=payload.shareLabel;
    }
    project.revision=bump(project.revision);
  }
  const p=s.projects[id];
  s.events.push({...publicProject(p),eventId,type,eventVersion:1,expectedRevision,sourceTime:item.sourceTime});
  const value={eventId,status:'accepted',revision:p.revision};
  s.receipts[key]={projectId:id,binding:binding(a),hash:digest(item),at:now,value};
  return value;
}
// A restore can leave proof of a send without its task or project. Only an
// explicit resolver grant can make that case visible. Keep labels and proof out.
export function resolutionSnapshot(s:State,a:Identity){
  return Object.entries(s.actions).flatMap(([key,action])=>{
    const {projectId,actionId,orgId}=action.item;
    if(action.state!=='needs_reconciliation'||orgId!==s.orgId||!validId(projectId)||!validId(actionId)||
       actionId!==key||!role(a,projectId,'resolve'))return [];
    const lifecycle=s.projects[projectId]?.state;
    return [{projectId,actionId,revision:action.revision,
      lifecycle:lifecycle==='active'||lifecycle==='archived'?lifecycle:'retained'}];
  }).sort((x,y)=>x.projectId.localeCompare(y.projectId)||x.actionId.localeCompare(y.actionId));
}

export function syncOperation(s:State,a:Identity,path:string,input:Data,now:number):Data{
  const scope=digest(stamped(s,a));
  // A live directory is separate from the offline projection. Never issue a
  // pull cursor or persist the combined rows on the device.
  if(path==='sync/browse'){
    fields(input,['after','revision']);
    const rows=Object.values(s.projects).filter(p=>visible(p,a)&&p.state==='active')
      .sort((x,y)=>x.projectId<y.projectId?-1:x.projectId===y.projectId?0:1)
      .map(p=>({projectId:p.projectId,shareLabel:p.shareLabel,revision:p.revision}));
    const revision=digest([scope,rows]);
    const offset=input.after===undefined?0:1+rows.findIndex(r=>r.projectId===input.after);
    requireThat(input.after===undefined?input.revision===undefined:offset>0&&input.revision===revision,'RESYNC_REQUIRED',409);
    return {projects:rows.slice(offset,offset+50),hasMore:offset+50<rows.length,revision,validForMs:Math.min(5000,a.expiresAt-now)};
  }
  if(path==='sync/resolutions'){
    fields(input,['cursor','check','projectId','actionId','revision']);
    requireThat(input.check===undefined||input.check===true&&input.cursor===undefined);
    const rows=resolutionSnapshot(s,a),key=digest([scope,rows]);
    if('projectId' in input||'actionId' in input||'revision' in input){
      requireThat(input.check===true&&rows.some(row=>row.projectId===input.projectId&&
        row.actionId===input.actionId&&row.revision===input.revision),'NOT_AVAILABLE',404);
    }
    const scopeInfo={snapshotId:key,validForMs:Math.min(12000,a.expiresAt-now)};
    if(input.check)return {...scopeInfo,cases:[]};
    const prior=validId(input.cursor)?s.cursors[input.cursor]:undefined;
    requireThat(input.cursor===undefined||prior&&prior.mode===path&&prior.principal===binding(a)&&
      prior.scope===key&&prior.expires>now,'RESYNC_REQUIRED',409);
    const offset=prior?.offset??0,end=offset+5,expires=prior?.expires??Math.min(a.expiresAt,now+60000);
    return {...scopeInfo,cases:rows.slice(offset,end),
      ...(end<rows.length?{nextCursor:cursor(s,{principal:binding(a),scope:key,mode:path,
        offset:end,watermark:0,expires})}:{})};
  }
  if(path==='sync/push'){
    fields(input,['events']);
    const events=input.events;
    requireThat(Array.isArray(events)&&events.length>0&&events.length<=40&&
      events.every(item=>object(item)&&validId(item.eventId)&&validId(item.projectId))&&
      new Set(events.map(item=>item.eventId)).size===events.length);
    const blocked=new Set<string>();
    return {receipts:events.map(item=>{
      try{
        requireThat(!blocked.has(item.projectId),'REVISION_CONFLICT',409);
        return event(s,a,item,now);
      }catch(error){
        if(!(error instanceof Denied))throw error;
        blocked.add(item.projectId);
        return {eventId:item.eventId,status:error.status===409?'conflict':'rejected',code:error.message};
      }
    })};
  }
  const archive=path.match(/^projects\/([a-f0-9-]+)\/archive$/);
  if(archive){
    fields(input,['eventId','expectedRevision','sourceTime']);
    return event(s,a,{...input,projectId:archive[1],type:'project.archived',eventVersion:1,payload:{}},now,true);
  }
  if(path==='sync/receipt'||path==='sync/fenceRegistration'){
    fields(input,['projectId','eventId']);
    const {projectId,eventId}=input;requireThat(validId(projectId)&&validId(eventId));
    const key='e:'+eventId,receipt=s.receipts[key];
    if(receipt){
      requireThat(receipt.at>now-30*day||receipt.value.status==='fenced'||
        s.events.some(e=>e.eventId===eventId&&e.type==='project.registered'),'OUTCOME_UNKNOWN',409);
      requireThat(receipt.binding===binding(a)&&receipt.projectId===projectId,'OUTCOME_UNKNOWN',409);
      requireThat(receipt.value.status==='fenced'||visible(s.projects[projectId],a),'NOT_AVAILABLE',404);
      return receipt.value;
    }
    requireThat(path==='sync/fenceRegistration'&&a.canCreateProject&&!s.projects[projectId],'OUTCOME_UNKNOWN',409);
    const value={eventId,status:'fenced'};
    s.receipts[key]={projectId,hash:digest(input),binding:binding(a),at:now,value};return value;
  }
  if(path==='sync/lifecycle'){
    fields(input,['projectIds']);
    const ids=input.projectIds;requireThat(Array.isArray(ids)&&ids.length<=40&&ids.every(validId));
    return {projects:ids.map(projectId=>{
      const p=s.projects[projectId];
      return visible(p,a)?{projectId,state:p.state,revision:p.revision}:{projectId,state:'NOT_AVAILABLE'};
    })};
  }
  requireThat(['sync/pull','sync/directory','sync/snapshot'].includes(path),'NOT_AVAILABLE',404);
  fields(input,['cursor']);
  const old=validId(input.cursor)?s.cursors[input.cursor]:undefined;
  requireThat(input.cursor===undefined&&path!=='sync/pull'||old&&old.expires>now&&old.mode===path&&
    old.scope===scope&&old.principal===binding(a),'RESYNC_REQUIRED',409);
  const base={scope,principal:binding(a),expires:now+7*day};
  const offset=old?.offset??0;
  const watermark=old&&old.offset<old.watermark?old.watermark:s.events.length;
  if(path==='sync/pull'){
    requireThat(old&&offset<=watermark&&watermark<=s.events.length,'RESYNC_REQUIRED',409);
    const events:Data[]=[];
    let end=offset;
    while(end<watermark&&events.length<50){
      const entry=s.events[end++],p=s.projects[String(entry.projectId)];
      if(visible(p,a)&&p.offline===true)events.push({...entry,offline:true});
    }
    return {events,hasMore:end<watermark,cursor:cursor(s,{...base,mode:path,offset:end,watermark})};
  }
  const offline=path==='sync/snapshot';
  const eligible=(p:Project)=>visible(p,a)&&p.state==='active'&&p.offline===offline;
  const rows=old?.rows??Object.values(s.projects).filter(eligible)
    .sort((a,b)=>a.projectId.localeCompare(b.projectId)).map(publicProject);
  const page=rows.slice(offset,offset+50),end=offset+page.length,hasMore=end<rows.length;
  requireThat(page.every(p=>eligible(s.projects[String(p.projectId)])),'RESYNC_REQUIRED',409);
  const projects=page.map(p=>({...p,offline}));
  if(hasMore)return {projects,hasMore,cursor:cursor(s,{...base,mode:path,offset:end,rows,watermark:old?.watermark??s.events.length,expires:old?.expires??now+300000})};
  if(!offline)return {projects,hasMore};
  const head=old?.watermark??s.events.length;
  return {projects,hasMore,cursor:cursor(s,{...base,mode:'sync/pull',offset:head,watermark:head})};
}
