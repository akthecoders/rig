import type {DatabaseSync} from 'node:sqlite';
import type {Data} from './contracts.ts';
import {attention} from './task-context.ts';
import {sources} from './assistant.ts';

const reasons=[
  'Checkpoint conflict','Stale review','Suggestion awaiting review','Open discussion',
  'Review changed file base','Document draft','Incident','Blocked','Unstable checks','Failed checks','Missing checks',
  'Handover preview','Assignment received','Unfinished checkpoint','Unfinished workflow','Resume saved file draft','Checkpoint updated','Available'
] as const;
type Reason=typeof reasons[number];

// Called in the same read transaction as workList. Each task gets the most
// urgent visible reason. No contact with providers, marking read or changing focus.
export function briefing(db:DatabaseSync,p:string|undefined,items:Data[],inbox?:string,usable:(project:string)=>boolean=()=>false,
  intakeAllowed:(project:string)=>boolean=()=>false){
  const principal=db.prepare('SELECT principal_id FROM store_identity').get()?.principal_id;
  if(typeof principal!=='string')return {items:[],summary:'No available tasks'};
  const task='project_id=? AND work_item_id=? AND task_id=?';
  const keys='project_id,work_item_id,task_id';
  const doc=keys+',document_id';
  const checkpoints=db.prepare(`SELECT t.head,
    count(d.draft_id) AS drafts, max(d.base<>t.head) AS conflict,
    max(CASE WHEN d.base<>t.head THEN d.updated END) AS conflictAt,max(d.updated) AS updated
    FROM tasks t JOIN projects p ON p.id=t.project_id
    LEFT JOIN (SELECT * FROM drafts JOIN sessions USING(${keys},session_id)
      WHERE principal_id=? AND state='open') d USING(${keys})
    WHERE ${task} AND p.archived=0 GROUP BY ${keys}`);
  const reviews=db.prepare(`SELECT document_id,head,t.original_revision,t.attachment,t.updated_at,
      (SELECT s.state FROM document_suggestions s
        WHERE s.project_id=t.project_id AND s.work_item_id=t.work_item_id AND s.task_id=t.task_id
        AND s.document_id=t.document_id AND s.thread_id=t.thread_id ORDER BY s.rowid DESC LIMIT 1) AS proposal
    FROM documents d JOIN document_threads t USING(${doc})
    WHERE ${task} AND d.owner=? AND d.state='active' AND d.audience='private'
      AND t.status='open' AND t.owner=d.owner AND t.body_revision=d.head`);
  const edits=db.prepare(`SELECT document_id,head,session_id,draft_id,base_revision,b.updated_at
    FROM documents d JOIN document_drafts b USING(${doc}) JOIN sessions USING(${keys},session_id)
    WHERE ${task} AND d.owner=? AND d.state='active' AND d.audience='private'
      AND principal_id=d.owner AND b.state='open'`);
  const bodyLinks=db.prepare('SELECT source_json FROM document_sources WHERE '+task+' AND document_id=? AND revision=?');
  const editLinks=db.prepare('SELECT source_json FROM document_draft_sources WHERE '+task+
    ' AND document_id=? AND session_id=? AND draft_id=?');
  const flows=db.prepare(`SELECT basis,updated FROM flow_draft JOIN sessions USING(${keys},session_id)
    WHERE ${task} AND principal_id=? AND state='open'`);
  const fileDrafts=db.prepare(`SELECT
    max(CASE WHEN d.base_digest<>f.base_digest THEN 1 ELSE 0 END) AS conflict,
    max(CASE WHEN d.content<>f.content THEN 1 ELSE 0 END) AS edited
    FROM source_drafts d JOIN source_entries f USING(project_id,file_id)
    JOIN sessions s USING(${keys},session_id)
    LEFT JOIN root_identity g USING(project_id)
    WHERE d.project_id=? AND d.work_item_id=? AND d.task_id=? AND d.content IS NOT NULL
      AND f.principal_id=? AND s.principal_id=f.principal_id AND f.generation=COALESCE(g.generation,0)
      AND NOT EXISTS(SELECT 1 FROM incoming_inputs i WHERE i.project_id=f.project_id AND i.file_id=f.file_id
        AND (i.work_item_id<>d.work_item_id OR i.task_id<>d.task_id))`);
  const blocked=db.prepare(`SELECT length(trim(json_extract(body,'$.blocker'))) AS n,saved_at
    FROM checkpoints JOIN sessions USING(${keys},session_id) WHERE ${task} AND revision=? AND principal_id=?`);
  const schedule=db.prepare('SELECT schedule FROM private_preferences WHERE project_id=? AND principal=?');
  const onCall=new Map<string,boolean>(),hour=new Date(Date.now()).getHours();
  const access=new Map<string,boolean>();
  const onDuty=(projectId:string)=>{
    const cached=onCall.get(projectId);
    if(cached!==undefined)return cached;
    const raw=schedule.get(projectId,principal)?.schedule;
    let active=false;
    if(typeof raw==='string'){
      const {onCall,quietStart,quietEnd}=JSON.parse(raw);
      const quiet=quietStart<=quietEnd
        ?hour>=quietStart&&hour<quietEnd:hour>=quietStart||hour<quietEnd;
      active=onCall===true&&!quiet;
    }
    onCall.set(projectId,active);
    return active;
  }
  const seen=new Set<string>();
  const candidates:{item:Data,priority:number,at:number,key:string}[]=[];
  for(const row of items){
    const {projectId,workItemId,taskId}=row;
    if(!taskId||(p!==undefined&&projectId!==p))continue;
    const ids:[string,string,string]=[projectId,workItemId,taskId],key=JSON.stringify(ids);
    if(seen.has(key))continue;
    seen.add(key);
    const state=checkpoints.get(principal,...ids);
    if(!state)continue;
    const privateSources=usable(projectId);
    if(!access.has(projectId))access.set(projectId,privateSources&&intakeAllowed(projectId));
    const checkpoint=blocked.get(...ids,state.head,principal);
    const {active,checkpointPending,intake}=attention(db,ids,checkpoint?Number(state.head):0,principal,access.get(projectId));
    const {sourceAllowed,resolveSource}=sources(db,projectId,()=>privateSources);
    const allowed=(s:Data,current=false)=>s&&typeof s.routeId==='string'&&s.routeId.length>0&&sourceAllowed(s,current);
    const permits=(links:Data[],current=false)=>links.every(link=>allowed(JSON.parse(link.source_json),current));
    let priority=reasons.length-1,at=0,selected:Reason='Available';
    function offer(reason:Reason,time:number){
      // An explicit on-call schedule may promote an incident ahead of routine
      // draft retrieval while preserving priority for unresolved reviews.
      let index=reasons.indexOf(reason);
      if(reason==='Incident'&&intake){
        // Seen pages remain in attention without permanently pushing
        // unseen assignments or unresolved checkpoints off the brief.
        if(!intake.unreviewed)index=reasons.indexOf('Checkpoint updated')+0.5;
        else index=onDuty(projectId)?reasons.indexOf('Document draft')-0.5:index-0.5;
      }
      if(index<priority||index===priority&&time>at){
        priority=index;
        at=time;
        selected=reason;
      }
    }
    const visible=active.filter(signal=>{
      try{
        return signal.refs.length>0&&signal.refs.every(ref=>{
          const source=resolveSource(ref);
          return source.grantRevision===signal.grantRevision&&sourceAllowed(source,true);
        });
      }catch{return false}
    });
    const pending=checkpointPending&&!!(checkpoint||visible.length);
    const unreviewed=pending||!!intake?.unreviewed;
    if(checkpoint?.n)offer('Blocked',Number(checkpoint.saved_at));
    if(pending){
      if(checkpoint)offer('Checkpoint updated',Number(checkpoint.saved_at));
      for(const s of visible)if(reasons.includes(s.reason as Reason))offer(s.reason as Reason,0);
    }
    if(state.conflict)offer('Checkpoint conflict',Number(state.conflictAt));
    if(state.drafts)offer('Unfinished checkpoint',Number(state.updated));
    if(row.kind==='incident')offer('Incident',intake?.at??0);
    else if(intake?.unreviewed)offer('Assignment received',intake.at);
    for(const r of reviews.all(...ids,principal)){
      const docIds=[...ids,r.document_id];
      const links=bodyLinks.all(...docIds,r.head);
      if(!permits(links)||!permits(bodyLinks.all(...docIds,r.original_revision)))continue;
      const stale=r.attachment==='detached'||r.proposal==='stale'||!permits(links,true);
      offer(stale?'Stale review':r.proposal==='pending'?'Suggestion awaiting review':'Open discussion',
        Date.parse(String(r.updated_at)));
    }
    for(const d of edits.all(...ids,principal)){
      const docIds=[...ids,d.document_id];
      if(!permits(bodyLinks.all(...docIds,d.head))||!permits(bodyLinks.all(...docIds,d.base_revision))||
         !permits(editLinks.all(...docIds,d.session_id,d.draft_id)))continue;
      offer('Document draft',Date.parse(String(d.updated_at)));
    }
    for(const f of flows.all(...ids,principal)){
      const basis=JSON.parse(String(f.basis));
      if(Array.isArray(basis)&&basis.every(s=>allowed(s)))offer('Unfinished workflow',Number(f.updated));
    }
    if(privateSources){
      const draft=fileDrafts.get(...ids,principal);
      if(draft?.conflict)offer('Review changed file base',0);
      else if(draft?.edited)offer('Resume saved file draft',0);
    }
    const item={...row,draftCount:Number(state.drafts),reason:selected,unreviewed};
    if(inbox==='unreviewed'&&!unreviewed||inbox==='attention'&&item.reason==='Available'&&!unreviewed)continue;
    candidates.push({item,priority,at,key});
  }
  if(inbox==='all')return {items:candidates.map(c=>c.item),summary:''};
  candidates.sort((a,b)=>a.priority-b.priority||b.at-a.at||a.key.localeCompare(b.key,'en'));
  if(inbox)return {items:candidates.map(c=>c.item),summary:''};
  const count=candidates.length;
  const summary=count>5?'Showing 5 of '+count+' tasks · Open the inbox for all tasks':
    count===0?'No available tasks':count===1?'1 task':count+' tasks';
  return {items:candidates.slice(0,5).map(c=>c.item),summary};
}
