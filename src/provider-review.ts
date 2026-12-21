import type {DatabaseSync} from 'node:sqlite';
import {digest,expected,fail,id,isRecord,only,stale,textField,type Data} from './contracts.ts';
import {documents} from './documents.ts';
import {journey} from './journey.ts';
import {sourceWorkspace} from './source-files.ts';
import {sensitiveModelInput} from './source-checks.ts';
import {comparisonFits,connectedComparison} from './model/replacement.ts';

function guardText(text:unknown,max:number,empty=false){
  const value=textField(text,max,empty);
  if(sensitiveModelInput(value))fail(400,'Keep sensitive values out of model requests.');
  return value;
}

// Selection descriptors stay within the local RPC. Never hand their IDs,
// file paths or review keys to a provider. Each call reconstructs its basis
// from current, principal-scoped data, including references and prior stages.
export function providerBasis(db:DatabaseSync,ctx:Data,route:string,selection:Data,request:Data){
  if(!isRecord(selection)||!isRecord(request))fail(400,'Review the selected inputs.');
  const {projectId:p,sessionId,workItemId,taskId,contextId,taskRevision}=ctx;
  const fields={sessionId,workItemId,taskId,contextId};
  const common=[p,ctx.principalId,fields,taskRevision,route,selection,request];
  if(route==='rewrite'){
    only(selection,'kind documentId threadId expectedRevision expectedThreadRevision');
    only(request,'passage review');
    if(selection.kind!=='thread')stale();
    const doc={...fields,documentId:id(selection.documentId)};
    const paper=documents(db,'document.get',doc,ctx);
    expected(selection.expectedRevision,paper.headRevision);
    if(paper.sourcesCurrent===false)stale();
    const threadId=id(selection.threadId),passage=guardText(request.passage,3000),review=guardText(request.review,1000);
    // Read all pages. A long or partially visible discussion cannot be
    // silently truncated to what happened to fit in the client's first page.
    let cursor:string|undefined,paragraph=false;
    const lines:string[]=[];
    do{
      const thread=documents(db,'thread.get',{...doc,threadId,...(cursor&&{cursor})},ctx);
      expected(selection.expectedThreadRevision,thread.threadRevision);
      if(thread.status!=='open'||thread.attachment!=='attached'||thread.pendingSuggestionId||thread.anchor?.quote!==passage)stale();
      // Only the daemon knows whether soft line wrapping is safe to undo.
      // A visible selection can also come from a code block or a list.
      paragraph=paper.blocks.some((block:Data)=>block.id===thread.anchor.blockId&&block.type==='paragraph');
      for(const row of thread.messages)lines.push(row.message);
      if(lines.length>1000||lines.join('\n').length>review.length)stale();
      cursor=thread.nextCursor;
    }while(cursor);
    if(lines.join('\n')!==review)stale();
    return {stamp:digest([...common,paper.digest]),paragraph};
  }
  if(route!=='code'&&route!=='ask')stale();
  guardText(request.text,1000);
  const original=guardText(request.context,6000,true);
  if(selection.kind==='journey'){
    only(selection,'kind expectedRevision stage');
    only(request,route==='ask'?'text history context':'text context revision');
    if(route==='ask'&&(!Array.isArray(request.history)||request.history.length))stale();
    const saved=journey(db,'journey.get',ctx,{}) as Data;
    expected(selection.expectedRevision,saved.revision);
    const stage=saved.stages.find((s:Data)=>s.stage===selection.stage);
    if(!stage||saved.stages.some((s:Data)=>s.status==='stale'))stale();
    return {stamp:digest([...common,saved.stages.map((s:Data)=>[s.stage,s.status,s.text,s.files,s.analysis])]),paragraph:false};
  }
  if(route!=='code'||selection.kind!=='file'||ctx.target!=='checkout')stale();
  only(selection,'kind expectedTaskRevision target references correction');
  only(request,'revision text context pairVersion references critique');
  expected(selection.expectedTaskRevision,taskRevision);
  if(selection.correction!==undefined&&selection.correction!==true)stale();
  const files=sourceWorkspace(db,p,ctx);
  const seen=new Set<string>();
  const read=(pin:Data)=>{
    only(pin,'fileId revision draftRevision baseDigest');
    const file=files.open(id(pin.fileId));
    if(seen.has(file.fileId)||file.conflict||file.revision!==pin.revision||
       file.draftRevision!==pin.draftRevision||file.baseDigest!==pin.baseDigest)stale();
    seen.add(file.fileId);
    return {kind:file.kind,text:file.text};
  };
  const target=read(selection.target);
  if(!['source','test','contract'].includes(target.kind)||!target.text.trim()||target.text.length>5400)stale();
  if(!selection.correction&&target.text!==original||selection.correction&&request.critique)stale();
  const refs=selection.references??[];
  if(!Array.isArray(refs)||refs.length>4)stale();
  const values=refs.map(read);
  if(!request.critique&&digest(values)!==digest(request.references??[]))stale();
  if(request.critique){
    const critique=request.critique;
    if(!isRecord(critique)||![1,connectedComparison.version].includes(critique.version))stale();
    only(critique,'version candidate');
    const extended=critique.version===connectedComparison.version;
    const candidate=guardText(critique.candidate,extended?connectedComparison.candidate:6000);
    if(candidate===original||request.pairVersion!==undefined||request.references!==undefined||
      !comparisonFits(original,candidate,extended))stale();
  }
  for(const ref of values)guardText(ref.text,6000);
  return {stamp:digest([...common,target,values]),paragraph:false};
}
