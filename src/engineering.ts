import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {digest,expected,fail,id,missing,stale,type Data} from './contracts.ts';
import {sourceWorkspace,unified} from './source-files.ts';
import {proposal} from './proposal.ts';
import {currentFinding,findingEvidenceAllowed,findingEvidenceRef,readFindingExcerpt} from './findings.ts';
import {resolveSnapshotEvidence,snapshotEvidenceId} from './snapshot-evidence.ts';
import {serviceInputs} from './service-inputs.ts';
import {rank,readPurposes} from './read-ranking.ts';
import {type Route,type Seed,type Source} from '../fixtures/lab/seeds.ts';

// Each input is an explicit private snapshot. Only a lab project can ask to
// exercise a synthetic transport. No endpoint or path is supplied by a plan.
const kinds:Record<string,string>={source:'caller',test:'commit',contract:'contract',ticket:'workitem',
  ci:'ci',release:'deployment',metrics:'metric',logs:'log',pager:'incident',directory:'person',decision:'review'};
export function prepareWork(db:DatabaseSync,p:string,ctx:Data,input:Data,authorize:()=>boolean){
  const purpose=input.purpose;
  if(!readPurposes.includes(purpose)||typeof purpose!=='string')fail(400,'Unknown purpose.');
  expected(input.expectedTaskRevision,ctx.taskRevision);
  const entries=sourceWorkspace(db,p,ctx);
  const files=entries.list();
  const selected=input.fileIds;
  if(selected!==undefined&&(!Array.isArray(selected)||selected.length>10||new Set(selected).size!==selected.length||
    !selected.every(k=>files.some(f=>f.fileId===id(k)))))fail(400,'Check the source selection.');
  const task=()=>db.prepare(`SELECT w.title,w.reference,t.objective,t.revision,t.head,checkpoint.body,
    l.grant_revision,l.variant FROM work_items w JOIN tasks t USING(project_id,work_item_id)
    JOIN projects p ON p.id=t.project_id AND p.archived=0
    LEFT JOIN lab_projects l USING(project_id)
    LEFT JOIN checkpoints checkpoint USING(project_id,work_item_id,task_id)
    WHERE t.project_id=? AND t.work_item_id=? AND t.task_id=? AND (checkpoint.revision=t.head OR t.head=0)
    AND EXISTS(SELECT 1 FROM sessions s WHERE s.project_id=t.project_id AND s.work_item_id=t.work_item_id
    AND s.task_id=t.task_id AND s.session_id=? AND s.principal_id=?)`).get(p,ctx.workItemId,ctx.taskId,ctx.sessionId,ctx.principalId);
  const item=task();
  if(!item||!authorize())missing();
  const route=input.transport??'local';
  if(route!=='local'&&(!item.grant_revision||!['direct','legacy','current','mixed'].includes(route)))missing();
  const brief={...item,...JSON.parse(String(item.body??'{}'))};
  const ranking=()=>rank(db,p,brief,purpose,files,selected,route);
  const services=input.serviceSet===undefined?undefined:serviceInputs(db,p,brief,purpose,route==='local'?'mixed':route,input.serviceSet);
  const {items:candidates,binding}=ranking();
  const slots=10-(services?Math.min(services.steps.length,selected?.length?10-selected.length:files.length?7:10):0);
  const chosen=candidates.slice(0,slots);
  if(chosen.some(f=>f.conflict))fail(409,'Compare conflicting drafts first.');
  const manifestDigest=entries.manifest(files);
  const finding=input.findingId===undefined?undefined:currentFinding(db,p,ctx,input.findingId,authorize());
  if(input.findingId!==undefined&&!finding)missing();
  const reference=finding?findingEvidenceRef(p,finding):undefined;
  const signature=digest(['snapshots.v1',binding,manifestDigest,item,purpose,chosen.map(f=>f.fileId),route,reference??null,finding?.sources??[]]);
  const valid=()=>authorize()&&digest(task()??null)===digest(item)&&sourceWorkspace(db,p,ctx).manifest()===manifestDigest&&ranking().binding===binding&&
    (!reference||findingEvidenceAllowed(db,p,reference,true,authorize()));

  const steps:Data[]=chosen.map(f=>{
    const {source,capability,mappingVersion}=f;
    return {source,capability,mappingVersion,stepId:randomUUID(),name:f.name,fileId:f.fileId,kind:f.kind,
      revision:f.revision,baseDigest:f.baseDigest,reason:f.reason,
      after:[] as number[],state:'waiting'};
  });
  if(services){
    if(steps.length===10)fail(400,'Leave room for at least one independent service.');
    steps.push(...services.steps.slice(0,10-steps.length));
  }
  if(finding)steps.push({source:'private finding',capability:'finding.read',stepId:randomUUID(),
    name:finding.title,findingId:finding.findingId,kind:'finding',revision:finding.revision,
    reason:'Reuse the reviewed finding from '+finding.taskTitle,after:[],state:'waiting'});
  const omitted=candidates.length-chosen.length+(services?Math.max(0,services.steps.length+chosen.length-10):0);
  async function read(step:Data,deadline:number,check:()=>void){
    check();
    if(step.kind==='service'&&services)return services.read(step.source,deadline,check);
    if(step.kind==='finding'){
      if(!reference||!finding||step.findingId!==finding.findingId)stale();
      const excerpt=readFindingExcerpt(db,p,reference,authorize());
      if(excerpt===undefined)stale();
      check();
      return {id:finding.findingId,revision:finding.revision,name:finding.title,kind:'finding',
        route:'private finding',evidenceId:reference.evidenceId,excerpt};
    }
    const file=entries.open(step.fileId);
    let text=file.text;
    let channel='private snapshot';
    if(route!=='local'){
      // The approved synthetic service is constructed per step and can see
      // only the selected snapshot. The transport is always loopback-only.
      const {readSources}=await import('./lab/broker.ts');
      check();
      const source=step.source as Source;
      const state:Seed={dataset:'work',org:'private-fixture',caller:'reviewer',project:p,
        asOf:new Date().toISOString().replace('.000Z','Z'),generation:1,allowed:()=>[source],
        revoke:()=>{},read:s=>s===source?[{id:step.fileId,kind:kinds[file.kind],project:p,
          revision:file.revision,value:{text,...(file.kind==='metrics'?{unit:'ms'}:{})}}]:[]};
      const result=await readSources(state,route as Route,[source],{deadline,checkAccess:check});
      check();
      const row=result.observations[0];
      if(result.observations.length!==1||row.id!==step.fileId||row.revision!==file.revision||row.value.text!==text)stale();
      text=row.value.text;channel=row.route;
    }else await new Promise<void>(r=>setImmediate(r));
    check();
    return {id:step.fileId,revision:file.revision,name:file.name,kind:file.kind,route:channel,
      evidenceId:snapshotEvidenceId(file,ctx.sessionId),text};
  }
  function card(job:Data){
    if(!valid()||!['complete','partial'].includes(job.status))stale();
    const used:Data[]=[],remote:Data[]=[];
    let excluded=0;
    let reused:Data|undefined;
    for(const step of job.steps){
      if(step.state!=='complete')continue;
      if(step.kind==='service'&&services){
        const obs=step.observations[0];
        excluded+=obs.omitted;
        remote.push(...services.project(obs));
        continue;
      }
      if(step.kind==='finding'){
        if(!finding||!reference)stale();
        const observation=step.observations[0];
        if(observation?.evidenceId!==reference.evidenceId||typeof observation.excerpt!=='string')stale();
        reused={findingId:finding.findingId,title:finding.title,revision:finding.revision,taskTitle:finding.taskTitle,excerpt:observation.excerpt};
        continue;
      }
      const row=entries.open(step.fileId);
      const obs=step.observations[0];
      if(obs.text!==row.text||row.conflict)stale();
      used.push({...row,diff:row.changed?unified(row.name,row.base,row.text):undefined});
    }
    const result=proposal(purpose,brief,[...used,...remote]);
    const gaps=[...result.gaps,...job.steps.filter((s:Data)=>s.state!=='complete').map((s:Data)=>s.name+' unavailable')];
    if(excluded)gaps.push(excluded+' additional service records outside the per-source ranking limit');
    if(omitted)gaps.push(omitted+' additional inputs not examined');
    const title=Array.from(result.title).slice(0,160).join('');
    const citation=reused?[
      'Reused reviewed finding · '+reused.title+' · '+reused.taskTitle+' · document '+reused.findingId+' · revision '+reused.revision,
      reused.excerpt||'The prior proposal contains no concise finding excerpt. Review the cited document for context.'
    ]:[];
    const text=[result.text,...citation,...gaps.filter(g=>!result.text.includes(g)).map(g=>'Missing evidence · '+g)].join('\n').toWellFormed();
    // Preserve line and source boundaries without injecting HTML or tool calls.
    const blocks=text.split(/\r?\n/).filter(s=>s.trim()).map(s=>({type:'paragraph',text:s}));
    const sources=used.map(file=>{
      const ref=resolveSnapshotEvidence(db,p,snapshotEvidenceId(file,ctx.sessionId),authorize());
      if(!ref)stale();
      return ref;
    });
    const links=[...sources,...remote.map(f=>f.sourceRef),...(reused&&reference&&finding?[reference,...finding.sources]:[])];
    return {...result,serviceRecords:remote.map(f=>({fileId:f.fileId,revision:f.revision,name:f.name,text:f.text})),title,text,gaps,blocks,sources:links,manifestDigest,purpose,...(reused?{finding:reused}:{}),
      reviewed:used.map(f=>({fileId:f.fileId,revision:f.revision,baseDigest:f.baseDigest,draftRevision:f.draftRevision,name:f.name}))};
  }
  return {signature,manifestDigest,steps,valid,read,card,omitted,route};
}
