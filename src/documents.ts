import type {DatabaseSync,SQLInputValue} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {blocks,changeMap,check,describe,digest,fail,fields,hidden,reanchor,retry,rev,selection,source,stale,text,validateCandidate} from './documents/model.ts';
import type {Block,Edit,Fields,Source} from './documents/model.ts';
import {documentGoals} from './documents/goal.ts';
export {installDocuments} from './documents/schema.ts';

const task='project_id=? AND work_item_id=? AND task_id=?';
const doc=task+' AND document_id=?';
const thread=doc+' AND thread_id=?';
const draft=doc+' AND session_id=? AND draft_id=?';

// Ephemeral capabilities bind inspection and page continuity to one daemon lifetime.
type Handle={key:string,deadline:number,offset:number};
const handles=new WeakMap<DatabaseSync,Map<string,Handle>>();
function bind(db:DatabaseSync,key:string,offset=0,validMs=60000){
  const table=handles.get(db)??new Map<string,Handle>();
  handles.set(db,table);
  const token=randomUUID();
  if(table.size>=2048)table.delete(table.keys().next().value!);
  table.set(token,{key,offset,deadline:performance.now()+Math.min(validMs,60000)});
  return token;
}
function lookup(db:DatabaseSync,token:unknown,key:string) {
  const result=handles.get(db)?.get(text(token));
  if(!result||result.key!==key||!(result.deadline>performance.now()))return stale();
  return result.offset;
}

function threadSummary(t:Fields) {
  return {threadId:t.thread_id,threadRevision:String(t.revision),revision:String(t.body_revision),
    originalRevision:String(t.original_revision),originalAnchor:JSON.parse(t.original_anchor),
    anchor:JSON.parse(t.anchor),attachment:t.attachment,status:t.status,updatedAt:t.updated_at,
    ...(t.pending?{pendingSuggestionId:t.pending}:{})};
}

function replacementFor(body:Block[],anchor:Fields) {
  const figure=body.find(b=>b.type==='retry');
  if(!figure||anchor.quote!=='Retry server errors twice with exponential backoff.')
    return fail(409,'NO_SUGGESTION','Provide your own replacement for this passage.');
  const {first,second,wait,budget}=retry(figure);
  return `After a 5xx response, wait ${first} seconds before the first retry and ${second} seconds before the second. The waits total ${wait} seconds against a ${budget}-second budget, excluding network time.`;
}

// Filter the complete task using exactly the grants used by the document
// list. A progress request must neither stop at the first page nor create
// cursor handles that could evict someone's outstanding inspection.
function visibleHeads<T>(db:DatabaseSync,ctx:Fields,project:(head:Fields,links:Source[])=>T){
  const keys=[text(ctx.projectId),text(ctx.workItemId),text(ctx.taskId)];
  const query=db.prepare(`SELECT d.document_id,title,head,d.updated_at FROM documents d
      JOIN document_revisions USING(project_id,work_item_id,task_id,document_id)
      WHERE ${task} AND owner=? AND state='active' AND revision=head ORDER BY d.updated_at DESC,d.document_id`);
  query.setReadBigInts(true);
  const sources=db.prepare('SELECT source_json FROM document_sources WHERE '+doc+' AND revision=? ORDER BY evidence_id,route_id');
  return query.all(...keys,text(ctx.principalId)).flatMap(head=>{
    const links=sources.all(...keys,head.document_id,head.head).map(row=>JSON.parse(String(row.source_json)) as Source);
    return links.every(link=>ctx.sourceAllowed?.(link,false)===true)?[project(head,links)]:[];
  });
}

export function taskDiscussionCounts(db:DatabaseSync,ctx:Fields){
  const keys=visibleHeads(db,ctx,row=>text(row.document_id));
  const counts=db.prepare(`SELECT count(*) FILTER (WHERE t.status='open') AS threads,
    count(s.suggestion_id) AS pending FROM document_threads t
    LEFT JOIN document_suggestions s ON s.project_id=t.project_id AND s.work_item_id=t.work_item_id
    AND s.task_id=t.task_id AND s.document_id=t.document_id AND s.thread_id=t.thread_id AND s.state='pending'
    WHERE t.project_id=? AND t.work_item_id=? AND t.task_id=?
    AND t.document_id IN (SELECT value FROM json_each(?))`).get(ctx.projectId,ctx.workItemId,ctx.taskId,JSON.stringify(keys))!;
  return {total:keys.length,openThreads:Number(counts.threads),pendingSuggestions:Number(counts.pending)};
}

// Called inside the daemon writer transaction. The caller owns parent scope,
// preview consumption, request deduplication, recording receipts and events.
export function documents(db:DatabaseSync,op:string,input:Fields,ctx:Fields,origins=documentGoals(db,ctx)):any {
  const now=new Date().toISOString();
  const actor=text(ctx.principalId);
  const sessionId=text(ctx.sessionId);
  const T=[text(ctx.projectId),text(ctx.workItemId),text(ctx.taskId)];
  const all=(sql:string,...values:SQLInputValue[]):Fields[]=>{
    const q=db.prepare(sql);
    q.setReadBigInts(true);
    return q.all(...values);
  };
  const one=(sql:string,...values:SQLInputValue[]):Fields=>all(sql,...values)[0]??hidden();
  const write=(sql:string,...values:SQLInputValue[])=>db.prepare(sql).run(...values);
  const accept=(keys:string)=>fields(input,'contextId workItemId taskId sessionId documentId '+keys);
  const binding=[ctx.contextId,actor,ctx.deviceId,...T,sessionId,ctx.policyVersion??'local',ctx.visibilityVersion??'local'];
  const allowed=(s:Source,current=false)=>ctx.sourceAllowed?.(s,current)===true;
  const sourceStatus=(sources:Source[],key:string=input.documentId)=>{
    const origin=origins.status(key);
    return sources.length||origin?{sourcesCurrent:origin?.current!==false&&sources.every(s=>allowed(s,true))}:{};
  };
  const authorize=(sources:Source[],current=false)=>{
    if(!sources.every(s=>allowed(s)))hidden();
    if(current&&op!=='document.create'&&origins.status(input.documentId)?.current===false)
      fail(409,'STALE_EVIDENCE','Review the updated goal and prepare a fresh report.');
    if(current&&!sources.every(s=>allowed(s,true)))fail(409,'STALE_EVIDENCE','Revalidate the underlying sources.');
  };
  function page(rows:Fields[],key:string,cap=25) {
    const scope=digest([...binding,op,input.documentId??'',input.threadId??'',rows]);
    const start=input.cursor===undefined?0:lookup(db,input.cursor,scope);
    const limit=input.limit??cap;
    check(Number.isSafeInteger(limit)&&limit>=1&&limit<=100);
    const end=start+Math.min(limit,cap);
    return {[key]:rows.slice(start,end),...(end<rows.length?{nextCursor:bind(db,scope,end)}:{})};
  }
  const committedSources=(keys:(string|bigint)[])=>all(
    'SELECT source_json FROM document_sources WHERE '+doc+' AND revision=? ORDER BY evidence_id,route_id',
    ...keys).map(r=>JSON.parse(r.source_json) as Source);
  if(op==='document.list'){
    accept('cursor limit');
    return page(visibleHeads(db,ctx,(r,links)=>({
      documentId:r.document_id,title:r.title,revision:String(r.head),updatedAt:r.updated_at,...sourceStatus(links,r.document_id)
    })),'documents');
  }

  const create=op==='document.create';
  const documentId=create?randomUUID():text(input.documentId);
  const D=[...T,documentId];
  const head:bigint=create?0n:one(`SELECT head FROM documents WHERE ${doc} AND owner=? AND state='active'`,...D,actor).head;
  const revision=String(head);
  const sources=create?[]:committedSources([...D,head]);
  authorize(sources);
  const at=(n:bigint)=>one(`SELECT * FROM document_revisions WHERE ${doc} AND revision=?`,...D,n);
  const body:Block[]=create?[]:JSON.parse(at(head).blocks);
  const nextHead=head+1n;
  const anchorLog=(threadId:string,version:bigint,n:bigint,a:Fields,action:string)=>{
    write('INSERT INTO document_anchor_history VALUES(?,?,?,?,?,?,?,?,?,?,?)',...D,threadId,version,n,JSON.stringify(a),actor,now,action);
  };
  function staleProposals(threadId?:string) {
    write(`UPDATE document_suggestions SET state='stale',revision=revision+1 WHERE ${threadId?thread:doc}
      AND state='pending'`,...D,...(threadId?[threadId]:[]));
  }
  function addSources(links:Source[],key:(string|bigint)[],draftOnly=false) {
    for(const s of links){
      const vals=[...key,s.evidenceId,s.routeId,s.grantId,s.grantRevision,JSON.stringify(s)];
      if(draftOnly)write('INSERT OR IGNORE INTO document_draft_sources VALUES(?,?,?,?,?,?,?,?,?,?,?)',...vals);
      else write('INSERT INTO document_sources VALUES(?,?,?,?,?,?,?,?,?,?)',...vals);
    }
  }
  function commit(title:string,next:Block[],links:Source[],kind:string,accepted?:{threadId:string,edit:Edit,blockId:string}) {
    validateCandidate(title,next,links);
    const map=changeMap(body,next);
    if(accepted)map[accepted.blockId]=accepted.edit;
    const hash=digest({documentVersion:1,title,blocks:next,sources:links});
    if(create){
      write(`INSERT INTO documents(project_id,work_item_id,task_id,document_id,owner,head,updated_at)
        VALUES(?,?,?,?,?,?,?)`,...D,actor,nextHead,now);
    }else{
      if(!write(`UPDATE documents SET head=?,updated_at=? WHERE ${doc} AND head=?`,nextHead,now,...D,head).changes)stale();
    }
    write('INSERT INTO document_revisions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
      ...D,nextHead,head||null,actor,now,kind,title,JSON.stringify(next),JSON.stringify(map),hash);
    addSources(links,[...D,nextHead]);
    for(const t of all('SELECT * FROM document_threads WHERE '+doc,...D)){
      const original=JSON.parse(t.anchor);
      const target=t.thread_id===accepted?.threadId;
      const moved=t.attachment==='attached'?reanchor(original,next,map,target):null;
      if(target&&!moved)fail(400,'INVALID_INPUT','Replacement would split a grapheme.');
      write(`UPDATE document_threads SET revision=revision+1,body_revision=?,anchor=?,attachment=?,updated_at=? WHERE ${thread}`,
        nextHead,JSON.stringify(moved??original),moved?'attached':'detached',now,...D,t.thread_id);
      anchorLog(t.thread_id,t.revision+1n,nextHead,moved??original,moved?(target?'accepted':'mapped'):'detached');
    }
    staleProposals();
    return {documentId,revision:String(nextHead),digest:hash};
  }

  if(create){
    accept('expectedRevision title previewId previewDigest');
    if(rev(input.expectedRevision)!==0n)stale();
    const p=ctx.preview;
    if(!p){
      if(input.previewId!==undefined||input.previewDigest!==undefined)stale();
      return commit(text(input.title),[],[],'manual');
    }
    check(input.title===undefined&&text(input.previewId)&&text(input.previewDigest)&&Array.isArray(p.sources));
    const links:Source[]=p.sources.map(source);
    authorize(links,true);
    const result=commit(text(p.title),blocks(p.blocks,[]),links,'assistant');
    if(p.goalId!==undefined||p.goalBasis!==undefined)origins.bind(documentId,p);
    return result;
  }
  const draftLinks=(key:string[])=>all('SELECT source_json FROM document_draft_sources WHERE '+draft+' ORDER BY evidence_id,route_id',...key)
    .map(r=>JSON.parse(r.source_json) as Source);
  if(op==='document.get'){
    accept('revision');
    const n=input.revision===undefined?head:rev(input.revision),r=at(n);
    const links=committedSources([...D,n]);
    authorize(links);
    const tree:Block[]=JSON.parse(r.blocks);
    const drafts=all(`SELECT session_id,draft_id,revision,base_revision FROM document_drafts JOIN sessions USING(project_id,work_item_id,task_id,session_id) WHERE ${doc} AND principal_id=? AND state='open'`,...D,actor)
      .filter(d=>draftLinks([...D,d.session_id,d.draft_id]).every(s=>allowed(s)))
      .map(d=>({draftId:d.draft_id,sessionId:d.session_id,revision:String(d.revision),baseRevision:String(d.base_revision)}));
    return {documentId,documentVersion:1,revision:String(n),headRevision:revision,title:r.title,blocks:tree,digest:r.digest,
      drafts,sources:links,...sourceStatus(links),summaries:tree.map(describe),savedAt:r.created_at};
  }
  if(op==='document.history'){
    accept('cursor limit');
    const rows=all(`SELECT revision,title,digest,created_at,kind FROM document_revisions WHERE ${doc} ORDER BY revision DESC`,...D);
    return page(rows.flatMap(r=>{
      const links=committedSources([...D,r.revision]);
      return links.every(s=>allowed(s))?
        [{revision:String(r.revision),title:r.title,digest:r.digest,kind:r.kind,savedAt:r.created_at,...sourceStatus(links)}]:[];
    }),'history');
  }

  if(['document.getDraft','document.saveDraft','document.discardDraft','document.save'].includes(op)){
    const fresh=input.draftId===undefined&&op==='document.saveDraft';
    const draftId=fresh?randomUUID():text(input.draftId);
    const key=[...D,sessionId,draftId];
    const row=fresh?undefined:one(`SELECT * FROM document_drafts WHERE ${draft} AND state='open'`,...key);
    const extra=fresh?[]:draftLinks(key);
    authorize(extra);
    const dr:bigint=row?.revision??0n;
    if(op==='document.getDraft'&&row){
      accept('draftId');
      return {documentId,draftId,revision:String(dr),baseRevision:String(row.base_revision),
        title:row.title,blocks:JSON.parse(row.blocks),sources:extra,...sourceStatus(extra),...(row.selection?{selection:JSON.parse(row.selection)}:{})};
    }
    const consume=(state:string)=>{
      write(`UPDATE document_drafts SET state=?,revision=revision+1,title=NULL,selection=NULL,blocks=NULL WHERE ${draft}`,state,...key);
      write(`DELETE FROM document_draft_sources WHERE ${draft}`,...key);
    };
    if(op==='document.save'&&row){
      accept('draftId draftRevision expectedRevision');
      if(head!==rev(input.expectedRevision)||dr!==rev(input.draftRevision)||row.base_revision!==head)stale();
      authorize(extra,true);
      const result=commit(row.title,JSON.parse(row.blocks),extra,'manual');
      consume('consumed');
      return result;
    }
    if(dr!==rev(input.expectedRevision))stale();
    if(op==='document.discardDraft'){
      accept('draftId expectedRevision');
      consume('discarded');
      return {documentId,draftId,revision:String(dr+1n)};
    }
    accept('draftId baseRevision expectedRevision title blocks selection evidenceIds restoreRevision mergeDraftId');
    const base=rev(input.baseRevision);
    if(row&&base!==row.base_revision)stale();
    const origin=at(base);
    const prior:Block[]=row?JSON.parse(row.blocks):JSON.parse(origin.blocks);
    const inherited=committedSources([...D,base]);
    if(input.restoreRevision!==undefined){
      check(fresh);
      const old=rev(input.restoreRevision);
      prior.push(...JSON.parse(at(old).blocks));
      inherited.push(...committedSources([...D,old]));
    }
    if(input.mergeDraftId!==undefined){
      check(fresh);
      const parent=[...D,sessionId,text(input.mergeDraftId)];
      const other=one(`SELECT blocks FROM document_drafts WHERE ${draft} AND state='open'`,...parent);
      prior.push(...JSON.parse(other.blocks));
      inherited.push(...draftLinks(parent));
    }
    const links=new Map<string,Source>();
    for(const s of [...inherited,...extra])links.set(JSON.stringify([s.evidenceId,s.routeId]),s);
    if(input.evidenceIds!==undefined){
      check(Array.isArray(input.evidenceIds)&&input.evidenceIds.length<=64);
      for(const id of input.evidenceIds){
        const s=source(ctx.resolveSource?.(text(id,256))??hidden());
        authorize([s],true);
        const k=JSON.stringify([s.evidenceId,s.routeId]);
        if(links.has(k)&&digest(links.get(k))!==digest(s))stale();
        links.set(k,s);
      }
    }
    const refs=[...links.values()];
    authorize(refs);
    const next=blocks(input.blocks,prior);
    const title=text(input.title);
    validateCandidate(title,next,refs);
    let cursor=input.selection;
    // A new block has no client-minted identity. Translate the position
    // exactly once, against this write, before ordinary range validation.
    if(cursor?.blockIndex!==undefined){
      fields(cursor,'blockIndex from to');
      const i=cursor.blockIndex;
      check(Number.isSafeInteger(i)&&i>=0&&i<next.length&&input.blocks[i].id===undefined);
      cursor={blockId:next[i].id,from:cursor.from,to:cursor.to};
    }
    const pos=cursor===undefined?null:JSON.stringify(selection(cursor,next,true));
    if(fresh){
      write(`INSERT INTO document_drafts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'open')`,...key,base,1n,now,title,JSON.stringify(next),pos);
    }else{
      write(`UPDATE document_drafts SET revision=revision+1,updated_at=?,title=?,blocks=?,selection=? WHERE ${draft}`,
        now,title,JSON.stringify(next),pos,...key);
    }
    addSources(refs,key,true);
    return {documentId,draftId,revision:String(dr+1n),blocks:next};
  }

  const selectThreads=`SELECT t.*,(SELECT suggestion_id FROM document_suggestions s
    WHERE s.project_id=t.project_id AND s.work_item_id=t.work_item_id AND s.task_id=t.task_id
      AND s.document_id=t.document_id AND s.thread_id=t.thread_id AND s.state='pending') AS pending
    FROM document_threads t`;
  if(op==='thread.list'){
    accept('cursor limit');
    const rows=all(`${selectThreads} WHERE ${doc} ORDER BY updated_at DESC,thread_id`,...D);
    return page(rows.map(threadSummary),'threads',5);
  }

  const discussion='threadId expectedRevision expectedThreadRevision';
  function message(threadId:string,version:bigint) {
    write('INSERT INTO document_messages VALUES(?,?,?,?,?,?,?,?,?,?)',...D,threadId,randomUUID(),version,actor,now,text(input.message,2000));
  }
  if(op==='thread.create'){
    accept('expectedRevision expectedThreadRevision message anchor');
    if(rev(input.expectedRevision)!==head||rev(input.expectedThreadRevision)!==0n)stale();
    const threadId=randomUUID(),anchor=selection(input.anchor,body);
    write(`INSERT INTO document_threads VALUES(?,?,?,?,?,1,?,?,?,?,'attached','open',?,?)`,
      ...D,threadId,head,JSON.stringify(anchor),head,JSON.stringify(anchor),actor,now);
    anchorLog(threadId,1n,head,anchor,'created');
    message(threadId,1n);
    return {documentId,threadId,threadRevision:'1',revision,anchor,attachment:'attached',status:'open'};
  }

  const threadId=text(input.threadId);
  const K=[...D,threadId];
  const t=one(`${selectThreads} WHERE ${thread}`,...K);
  const summary=threadSummary(t);
  const {anchor}=summary;
  if(op==='thread.get'){
    accept('threadId cursor limit');
    const rows=all(`SELECT * FROM document_messages WHERE ${thread} ORDER BY thread_revision`,...K);
    return {...summary,...page(rows.map(r=>({message:r.message,messageId:r.message_id,author:r.actor,
      createdAt:r.created_at,threadRevision:String(r.thread_revision)})),'messages')};
  }
  if(op!=='suggestion.get'&&(rev(input.expectedRevision)!==head||rev(input.expectedThreadRevision)!==t.revision))stale();
  if(['thread.reply','thread.resolve','thread.reopen','thread.reattach'].includes(op)){
    const next=t.revision+1n;
    accept(discussion+(op==='thread.reply'?' message':op==='thread.reattach'?' anchor confirmed':''));
    if((op==='thread.reopen')!==(t.status==='resolved'))stale();
    if(op==='thread.reply')message(threadId,next);
    let updated=anchor;
    if(op==='thread.reattach'){
      check(input.confirmed===true);
      updated=selection(input.anchor,body);
      anchorLog(threadId,next,head,updated,'reattached');
    }
    const status=op==='thread.resolve'?'resolved':'open';
    const attachment=op==='thread.reattach'?'attached':t.attachment;
    write(`UPDATE document_threads SET revision=?,anchor=?,status=?,attachment=?,updated_at=? WHERE ${thread}`,
      next,JSON.stringify(updated),status,attachment,now,...K);
    staleProposals(threadId);
    return {documentId,threadId,threadRevision:String(next),revision,status,attachment,anchor:updated};
  }

  if(op==='suggestion.prepare'){
    accept(discussion+' replacement');
    if(t.attachment!=='attached'||t.status!=='open'||!anchor.quote)stale();
    authorize(sources,true);
    const suggestionId=randomUUID();
    const manual=input.replacement!==undefined;
    const after=text(manual?input.replacement:replacementFor(body,anchor),1500);
    check(after!==anchor.quote&&!/[\r\n]/.test(after));
    const payload={version:1,projectId:T[0],workItemId:T[1],taskId:T[2],documentId,revision,threadId,
      threadRevision:String(t.revision),suggestionId,anchor,before:anchor.quote,after,sources,
      audience:'private',author:manual?actor:'script:retry:v1',policyVersion:ctx.policyVersion??'local',
      visibilityVersion:ctx.visibilityVersion??'local',rationale:manual?'Proposed wording':'Clarify the waits and the retry budget.'};
    staleProposals(threadId);
    const proposalDigest=digest(payload);
    write(`INSERT INTO document_suggestions VALUES(?,?,?,?,?,?,?,?,1,'pending',NULL,NULL,NULL)`,
      ...K,suggestionId,JSON.stringify(payload),proposalDigest);
    return {documentId,threadId,suggestionId,revision,threadRevision:String(t.revision),suggestionRevision:'1'};
  }
  if(op!=='suggestion.get'&&op!=='suggestion.decide')return fail(400,'INVALID_INPUT','Unknown document operation.');
  const suggestionId=text(input.suggestionId);
  const s=one('SELECT * FROM document_suggestions WHERE '+thread+' AND suggestion_id=?',...K,suggestionId);
  const payload=JSON.parse(s.payload),proposalDigest=digest(payload);
  const key=digest([...binding,documentId,threadId,suggestionId,revision,String(t.revision),String(s.revision),proposalDigest]);
  const matches=s.state==='pending'&&s.proposal_digest===proposalDigest&&payload.revision===revision&&
    payload.threadRevision===String(t.revision)&&t.status==='open'&&t.attachment==='attached'&&
    payload.policyVersion===(ctx.policyVersion??'local')&&payload.visibilityVersion===(ctx.visibilityVersion??'local')&&
    digest(anchor)===digest(payload.anchor)&&digest(sources)===digest(payload.sources);
  if(op==='suggestion.get'){
    accept('threadId suggestionId');
    const result={...payload,proposalDigest,state:s.state,suggestionRevision:String(s.revision)};
    if(!matches)return {...result,state:s.state==='pending'?'stale':s.state};
    authorize(sources,true);
    return {...result,inspectionToken:bind(db,key,0,ctx.validForMs??60000)};
  }

  accept(discussion+' suggestionId expectedSuggestionRevision inspectionToken decision proposalDigest');
  if(!matches||rev(input.expectedSuggestionRevision)!==s.revision||input.proposalDigest!==proposalDigest)stale();
  lookup(db,input.inspectionToken,key);
  authorize(sources,true);
  check(input.decision==='accept'||input.decision==='reject');
  const approved=input.decision==='accept';
  const decided={documentId,threadId,suggestionId,suggestionRevision:String(s.revision+1n),state:approved?'accepted':'rejected'};
  if(approved&&all(`SELECT 1 FROM document_drafts WHERE ${doc} AND state='open' LIMIT 1`,...D).length)
    fail(409,'DRAFT_PENDING','Save or discard the outstanding document draft.');
  write(`UPDATE document_suggestions SET revision=revision+1,state=?,decided_by=?,decided_at=?,result_revision=?
    WHERE ${thread} AND suggestion_id=?`,decided.state,actor,now,approved?nextHead:null,...K,suggestionId);
  if(!approved)return {...decided,revision,threadRevision:String(t.revision)};
  const {blockId,from,to}=anchor;
  const target=body.find(b=>b.id===blockId);
  if(!target||typeof target.text!=='string')return stale();
  const chars=Array.from(target.text);
  if(chars.slice(from,to).join('')!==payload.before)stale();
  const replacement=text(payload.after,1500);
  const changed=text(chars.slice(0,from).join('')+replacement+chars.slice(to).join(''),8192);
  const tree=body.map(b=>b===target?{...b,text:changed}:b);
  const result=commit(at(head).title,tree,sources,'suggestion',{threadId,blockId,
    edit:{from,to,inserted:Array.from(replacement).length}});
  return {...decided,...result,threadRevision:String(t.revision+1n)};
}
