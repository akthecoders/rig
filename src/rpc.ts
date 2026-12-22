import {recoveryReport} from './service-recovery.ts';
import {localReceiptStore} from './receipt-resolution.ts';
import {providerBasis} from './provider-review.ts';
import {capabilities,classify} from './action-registry.ts';
import {compareFiles,recoveryPatch} from './delivery/compare-files.ts';
import {requireCheckoutMapping} from './delivery/patch.ts';
import {checkoutBasis} from './delivery/basis.ts';
import {reviewCheckout} from './delivery/checkout-review.ts';
import {replacement} from './model/replacement.ts';
import {pagerBasis} from './direct/pager.ts';
import {actionsBasis} from './direct/actions.ts';
import {drive,type WorkModels} from './voice-work.ts';
import {panelGuide} from './panel-guidance.ts';
import {adaptiveFields,adaptiveCapabilities} from './adaptive-operations.ts';
import {goalReport} from './goals/report.ts';
import {goals} from './goals/index.ts';
import {originalIntakeGoal} from './goals/intake.ts';
import {assignmentSummary} from './incoming-assignment.ts';
import {comparisonIndex,comparisonSections} from './onboarding/comparison.ts';
import {advise} from './onboarding/advice.ts';
import {boardBrief} from './onboarding/managed.ts';
import {library,knowledgeHeads} from './onboarding/library.ts';
import {toolCatalog} from './onboarding/catalog.ts';
import {playbook} from './playbooks.ts';
import {delivery} from './delivery/index.ts';
import {operatorGuidance} from './delivery/operator-guidance.ts';
import {matchesOperatorReview,operatorReference,type RetainedReview} from './delivery/operator-reference.ts';
import {sensitiveModelInput} from './source-checks.ts';
import {typeCheck,typeRepair} from './delivery/typecheck.ts';
import {skills,reviewedLessons} from './skills/index.ts';
import {canDiscover,goalResourceFilter,optionChecks,rankGoalResources} from './goals/options.ts';
import {connectorManifest,discoverGoalNames,readGoalResource,taskGatewaySurvey} from './lab/manifest.ts';
import {gatewayLease} from './lab/manifest-gateway.ts';
import {ConnectorRateLimit} from './connector-pacing.ts';
import {mapAuthority,projectContext} from './context/index.ts';
import {compareServices} from './controlled-research.ts';
import {privateConnectors} from './research-connectors.ts';
import {observationReviews} from './direct/observations.ts';
import {directResearch} from './direct/research.ts';
import {parseSelection} from './retrieval/selection.ts';
import {shortlist,parseResearchAnswer} from './retrieval/shortlist.ts';
import {research,verifyResearchBasis,verifyReviewedResearch,followPrivateResearch,type ResearchTurn} from './research.ts';
import {stagedResearch,isStagedResearch,type StagedResearchTurn} from './context/research-stages.ts';
import {createForgeMap} from './forge/map.ts';
import {createRevisionMonitor} from './context/revision-monitor.ts';
import {createRepoTracking} from './context/tracking.ts';
import {incidentLeaseStore} from './incident-lease.ts';
import {mapReader} from './map-reader.ts';
import {validPatternCommand} from '../server/pattern-catalog.ts';
import {deliver,providerHistory} from './incoming.ts';
import {incidentFeed,pairedFeeds} from './incident-feed.ts';
import {journeyPolicy,journeyRead} from './journey-grant.ts';
import {currentJourneyApprovals,incomingSummary,journey} from './journey.ts';
import {authorizeReplay,guideTemplate} from './guide-templates.ts';
import {createFolderGrants} from './folder-grant.ts';
import {sourceWorkspace} from './source-files.ts';
import {layout,saveLayout,sessionHints} from './home.ts';
import {randomUUID} from 'node:crypto';
import {teamRegistrationWitness,hasRegistrationWitness} from './teams/registration-witness.ts';
import {openTeamDevice,type ResolutionDetail} from './teams/device.ts';
import {teamClient} from './teams/client.ts';
import type {TeamSettings} from './teams/endpoint.ts';
import {mkdtempSync,realpathSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {Fault,type newRegistry} from './registry.ts';
import {progressRequest} from './task-progress.ts';
import {allowed,changes,localOnly,receipt} from './operations.ts';
import {decodeIntegerRecord,digest,expected,fail,id,isRecord,missing,only,stale,textField,type Data} from './contracts.ts';
import {assistantCheckpoint,assistantFocus,createWork,session,transaction,upgrade,work,workList} from './workspace.ts';
import {documents,taskDiscussionCounts} from './documents.ts';
import {expireSteps,rememberStep,nextStepSuggestion} from './next-step.ts';
import {preference,rememberPattern,privateEvidenceSuggestion,rememberAcceptedEvidence,type ReviewLookup} from './preferences.ts';
import {listFindings} from './findings.ts';
import {prepareWork} from './engineering.ts';
import {flow,grant,remember,reportFor,route,sources} from './assistant.ts';
import {contextualRoute,progressWithCheckpoint,workspaceLabel,navigationRequest,projectSwitchRequest,switchRequest} from './assistant-context.ts';
import {updateCatalog,feedback,purgeCatalog,rankCatalog,catalogCoverage} from './lab/catalog.ts';
import {consulted} from './task-context.ts';
import {briefing} from './briefing.ts';
import {incidentUpdates} from './investigation-updates.ts';
import {incidentInvestigation,investigations} from './investigations.ts';
import {localSearch} from './local-search.ts';

// Recovery is a live, installation-only callback. A serialized lookalike
// must never authorize reading private operator receipts.
const operatorRecoveries=new WeakSet<object>();
const operatorDeliveries=new WeakSet<object>();
export function isOperatorDelivery(value:unknown):boolean{
  return typeof value==='object'&&value!==null&&operatorDeliveries.has(value);
}
export function isOperatorRecovery(value:unknown):boolean{
  return typeof value==='function'&&operatorRecoveries.has(value);
}

export function newWorkspace(registry:ReturnType<typeof newRegistry>,stateDir:string,team?:TeamSettings,onIncoming?:()=>void,workModels?:WorkModels){
  const db=registry.db, owner=upgrade(db), actor=owner.principalId;
  let lastStepSweep=Date.now();
  expireSteps(db,lastStepSweep);
  const plans=investigations(db),folders=createFolderGrants(),reader=mapReader();
  const handles=new Map<string,Data>();
  function issue(type:string,ctx:string,value:Data,ttl=60_000){
    const key=randomUUID();
    if(type==='library-comparison'||type==='knowledge-advice'||type==='knowledge-preview'||type==='discovery-preview'||type==='turn'||type==='source-review'||type==='type-repair'||type==='code-review'||type==='patch-comparison'||type==='patch-recheck'){
      const history=[...handles].filter(([,h])=>h.ctx===ctx&&h.type===type);
      if(history.length>=10)handles.delete(history[0][0]);
    }
    if(handles.size>=4096)handles.delete(handles.keys().next().value!);
    handles.set(key,{type,ctx,value,expires:performance.now()+ttl});
    return key;
  }
  function resolve(key:string,type:string,ctx:string){
    const h=handles.get(id(key));
    if(!h||h.type!==type||h.ctx!==ctx||h.expires<=performance.now()){
      if(type==='context')fail(401,'Open a new local session.','INVALID_CONTEXT');
      stale();
    }
    return h.value as Data;
  }
  function clearDrive(context:Data){
    clearTimeout(context.work?.timeout);
    context.work?.questionAbort?.abort();
    delete context.work;
  }
  const sidecar=join(realpathSync(stateDir),'team.sqlite');
  const pinned=db.prepare("SELECT value FROM sync_meta WHERE key='team.journal.v1'").get();
  if(pinned&&!existsSync(sidecar)||!pinned&&hasRegistrationWitness(db))
    throw Object.assign(Error('Team journal missing. Keep the profile offline for reconciliation.'),{code:'CONTINUITY'});
  if(!team&&existsSync(sidecar))throw Error('Use the team fixture configuration for this profile.');
  const device=team?openTeamDevice({
    registrationWitness:teamRegistrationWitness(db,onIncoming),
    path:sidecar,origin:team.origin,central:team.central,client:teamClient(team),localProfileId:owner.profileId,installationId:owner.deviceId,
    project(projectId){
      const r=db.prepare('SELECT revision,archived FROM projects WHERE id=?').get(projectId);
      if(r)return {revision:String(r.revision),archived:Boolean(r.archived)};
    },
    activeContext(c){try{resolve(c,'context','');return true}catch{return false}}
  }):undefined;
  if(device){
    if(pinned&&pinned.value!==device.journalId){
      device.close();throw Error('Team journal changed. Keep the profile offline for reconciliation.');
    }
    try{
      if(!pinned)db.prepare("INSERT INTO sync_meta VALUES('team.journal.v1',?)").run(device.journalId);
      device.verifyRegistrations();
    }catch(error){device.close();throw error}
  }
  const linked=(p:string)=>!!device&&!!db.prepare('SELECT 1 FROM sync_links WHERE id=?').get(p);
  const bound=(p:string)=>!!device&&(device.isBound(p)||linked(p));
  async function sync(op:string,p:string|undefined,a:Data,requestSignal?:AbortSignal){
    if(!device)fail(409,'Team fixture unavailable.');
    try{
      if(op==='sync.status'){
        if(a.report===undefined&&a.limitMs===undefined)return await device.status();
        if(a.report!=='recovery'||a.limitMs!==undefined&&(!Number.isSafeInteger(a.limitMs)||a.limitMs<1||a.limitMs>300_000))
          fail(400,'Choose a comparison interval from 1 to 300000 ms.');
        const {recovery}=await device.connection(requestSignal);
        if(!recovery)missing();
        return recoveryReport(recovery,a.limitMs);
      }
      if(op==='sync.start')return {projects:(await device.refresh()).map(row=>({...row}))};
      if(op==='sync.lifecycle')return {projects:await device.lifecycle(db.prepare('SELECT id FROM sync_links ORDER BY id').all().map(row=>String(row.id)))};
      if(op==='sync.link'){
        const [target]=await device.lifecycle([p!],true);
        if(target?.state!=='active')missing();
        expected(a.sharedRevision,target.revision!);
        return target;
      }
      if(op==='sync.recover'){
        if(a.cancel!==undefined&&typeof a.cancel!=='boolean')fail(400,'Expected a cancellation choice.');
        return await device.recover(id(a.eventId),a.cancel===true);
      }
      if(!p)missing();
      active(p);
      if(op==='sync.preview'){
        if(shared(p))stale();
        return await device.preview({projectId:p,expectedRevision:a.expectedRevision,contextId:a.contextId,shareLabel:a.shareLabel,offline:a.offline});
      }
      return await device.confirm(id(a.previewId),a.contextId,p);
    }catch(e){
      if(e instanceof Error&&'status' in e)throw e;
      const name=e instanceof Error&&/^[A-Z_]{3,45}$/.test(e.message)?e.message:'UNAVAILABLE';
      fail(409,'Team operation unavailable. Check sync status before retrying.',name);
    }
  }
  const active=(p:string,archived=false)=>{
    if(!db.prepare('SELECT 1 FROM projects WHERE id=? AND archived=?').get(p,Number(archived)))missing();
  };
  function project(p:string){
    const r=registry.get(p);
    const lab=db.prepare('SELECT * FROM lab_projects WHERE project_id=?').get(p);
    return {id:p,name:r.name,localRevision:String(r.revision),available:r.available,lab:!!lab,
      route:lab?.route,enabled:!!lab?.enabled,grantRevision:String(lab?.grant_revision??0),
      checkoutGeneration:String(db.prepare('SELECT generation FROM root_identity WHERE project_id=?').get(p)?.generation??0),
      detached:r.root==='detached:'+p,authority:shared(p)?'shared':'local'};
  }
  function shared(p:string){return bound(p)||!!db.prepare('SELECT 1 FROM explicit_shares WHERE project_id=? UNION SELECT 1 FROM sync_links WHERE id=?').get(p,p)}
  function seed(route='mixed'){
    if(!['mixed','direct','legacy','current'].includes(route))fail(400,'Unknown fixture route.');
    let p=db.prepare('SELECT id FROM projects JOIN lab_projects ON id=project_id WHERE archived=0 AND route=?').get(route)?.id as string|undefined;
    if(!p){
      p=registry.add(mkdtempSync(join(stateDir,'relay-')),'Relay'+(route==='mixed'?'':' · '+route)).id;
      db.prepare('INSERT INTO lab_projects VALUES(?,?,1,1,?)').run(p,route,'feature');
      for(const [kind,ref,title] of [['feature','DEV-284','Retry failed webhooks'],['incident','INC-42','Delivery latency spike']]){
        const item=createWork(db,p,title,kind,ref);
        work(db,'task.create',p,{workItemId:item.workItemId,objective:title,expectedRevision:'1',target:'fixture'},actor);
      }
    }
    return {projectId:p,items:workList(db,p)};
  }
  function cleanup(p:string){
    if(shared(p))fail(409,'Resolve sharing before local deletion.');
    const row=db.prepare('SELECT revision FROM projects WHERE id=? AND archived=1').get(p);
    if(!row)missing();
    return {projectId:p,revision:String(row.revision),tasks:db.prepare('SELECT count(*) n FROM tasks WHERE project_id=?').get(p)?.n,
      documents:db.prepare('SELECT count(*) n FROM documents WHERE project_id=?').get(p)?.n};
  }
  function remove(p:string){
    purgeCatalog(db,p);
    db.prepare('DELETE FROM claim_basis WHERE claim_id IN (SELECT id FROM claims WHERE project_id=?)').run(p);
    for(const name of ['private_knowledge_sources','adaptive_goal_heads','adaptive_skill_events','adaptive_delivery_reversals','adaptive_delivery_events','incoming_inputs','incoming_receipts','private_playbook_runs','private_playbook_templates','engineering_journey_events','guide_templates','private_preferences','source_drafts','source_entries','claim_heads','documents','flow_basis','flow_draft','drafts','checkpoints','sessions','tasks','work_items','lab_evidence',
      'lab_reports','lab_projects','approvals','claims','project_knowledge','evidence_policy','git_identity','root_identity','sync_outbox','device_events'])
      db.prepare('DELETE FROM '+name+' WHERE project_id=?').run(p);
    db.prepare('DELETE FROM projects WHERE id=?').run(p);
    return {projectId:p,deleted:true};
  }
  const {status,settle}=localReceiptStore(db,actor);
  function recover(p:string|undefined,a:Data,fence:boolean){
    const prior=status(a.originalRequestId);
    if(fence&&(!p||!localOnly(a.originalOperation)||a.generation!==owner.generation||a.deviceId!==owner.deviceId))stale();
    if(prior){
      if(prior.project_id!==(p??null)||fence&&prior.operation!==a.originalOperation)missing();
      if(String(prior.hash).startsWith('settings:')){
        const readback=workModels?.settings?.status();
        if(!readback?.lastChange?.proof||prior.hash!=='settings:'+digest(readback.lastChange.proof))return {status:'unresolved'};
        const result={revision:readback.revision};
        settle(a.originalRequestId,prior.hash,digest(readback.lastChange.proof),result);
        return {status:'committed',operation:prior.operation,receipt:result};
      }
      if(String(prior.hash).startsWith('reserved:')){
        if(!fence)return {status:'unresolved'};
        settle(a.originalRequestId,prior.hash,'cancelled',{});
        return {status:'cancelled',operation:prior.operation,receipt:{}};
      }
      return {status:prior.hash==='cancelled'?'cancelled':'committed',operation:prior.operation,receipt:JSON.parse(String(prior.result))};
    }
    if(!fence)return {status:'unresolved'};
    db.prepare('INSERT INTO local_receipts VALUES(?,?,?,?,?,?,?)').run(actor,a.originalRequestId,p!,a.originalOperation,'cancelled','{}',Date.now());
    return {status:'cancelled',operation:a.originalOperation};
  }
  function page(rows:Data[],op:string,p:string|undefined,a:Data){
    const n=a.limit??25;
    if(!Number.isInteger(n)||n<1||n>100)fail(400,'Invalid limit.');
    const key=digest([p,op,a.state??'all',rows]);
    const cursor=a.cursor?resolve(a.cursor,'cursor',a.contextId):{key,offset:0};
    if(cursor.key!==key)stale();
    const end=cursor.offset+n;
    return {items:rows.slice(cursor.offset,end),nextCursor:end<rows.length?issue('cursor',a.contextId,{key,offset:end}):undefined};
  }
  function inboundHint(p:string,a:Data,rid:string,result:Data,eligible:boolean){
    if(!eligible)return result;
    const suggestion=privateEvidenceSuggestion(db,p,actor,a.workItemId,a.taskId,Date.now(),reviewLookup(p,a.contextId,rid));
    if(suggestion)result.evidenceSuggestion=suggestion;
    const nextStep=nextStepSuggestion(db,p,actor,a);
    if(nextStep)result.nextStepSuggestion=nextStep;
    const row=db.prepare('SELECT session_id FROM incoming_receipts WHERE project_id=? AND work_item_id=? AND task_id=? ORDER BY rowid LIMIT 1').get(p,a.workItemId,a.taskId);
    if(!row)return result;
    const source=result.sessions.find((s:Data)=>s.sessionId===row.session_id);
    if(!source)return result;
    source.incomingAssignment=true;
    const context=checkSession(p,{...a,sessionId:row.session_id},rid);
    if(a.sessionId!==undefined&&a.sessionId!==row.session_id){
      // Another session can navigate back, but cannot review this intake.
      result.incoming={sessionId:row.session_id,kind:context.kind,
        summary:'Resume the intake session to review its observations.',gaps:[]};
      return result;
    }
    const original=originalIntakeGoal(db,p,context);
    const incoming:Data={sessionId:row.session_id,kind:context.kind,
      summary:'Review the available assignment inputs in Files before continuing.',gaps:[]};
    result.incoming=incoming;
    if(original)incoming.goalId=original.goal_id;
    if(context.kind==='feature'&&original?.basis==='object')incoming.requirementGoalId=original.goal_id;
    if(context.kind==='local'){
      if(!original)return result;
      const current=goals(db,p,context,()=>[]).handle('goal.get',{goalId:original.goal_id});
      const matches=current.results.flatMap((r:Data)=>r.evidence.filter((e:Data)=>e.line>0));
      source.hasResearch=matches.length>0;
      incoming.summary=matches.length+' matching passages in the supplied inputs.';
      incoming.gaps=[current.reason];
      return result;
    }
    if(context.kind==='incident'){
      const investigation=incidentInvestigation(db,p,context);
      if(investigation){
        incoming.investigation=investigation;
        // The projection checks every original receipt and source. Never
        // substitute a plausible-looking subset if that inventory is torn.
        if(investigation.status==='unavailable'){
          incoming.summary=investigation.summary;
          return result;
        }
      }
    }
    const initial=incomingSummary(db,context);
    if(initial){
      source.hasResearch=true;
      incoming.summary=initial.summary;
      incoming.gaps=initial.gaps;
    }
    if(context.kind==='feature'){
      const revision=assignmentSummary(db,p,context);
      if(revision)Object.assign(incoming,revision);
    }
    if(context.kind==='incident'){
      const history=providerHistory(db,p,context);
      if(history){
        if(!initial)incoming.summary='Review the provider observations in Files.';
        incoming.providerHistory=history;
      }
    }
    return result;
  }
  function checkSession(p:string,a:Data,requestId:string):Data{
    const s=session(db,p,a,actor);
    const item=db.prepare('SELECT kind,reference,target FROM work_items JOIN tasks USING(project_id,work_item_id) WHERE project_id=? AND work_item_id=? AND task_id=?').get(p,a.workItemId,a.taskId)!;
    return {...owner,...s,...item,projectId:p,workItemId:a.workItemId,taskId:a.taskId,requestId,contextId:a.contextId,canReviewGoal:()=>!!adaptiveProject(p),...sources(db,p,()=>canUseFiles(p))};
  }
  function reviewLookup(p:string,contextId:string,rid:string):ReviewLookup{
    return (scope,stages)=>{
      const ctx=checkSession(p,{...scope,contextId},rid);
      return currentJourneyApprovals(db,ctx,stages);
    };
  }
  function canUseFiles(p:string){
    return !shared(p)&&!db.prepare("SELECT 1 FROM lab_projects WHERE project_id=? AND enabled=0").get(p);
  }
  function adaptiveProject(p:string){
    active(p);
    const info=project(p);
    if(info.lab||info.detached||info.authority!=='local'||!info.available)missing();
    return info;
  }
  function scanSource(p:string,context:string,sourceId:string,version:unknown,generation:unknown,root?:string){
    const info=projectContext(db,p,actor,context).handle('context.list',{generation});
    const source=info.sources.find((s:Data)=>s.id===id(sourceId));
    if(!source||Number(version)!==source.version||Number(generation)!==info.generation)stale();
    const prior=db.prepare('SELECT identity FROM adaptive_map_roots WHERE project_id=? AND principal=? AND source_id=?').get(p,mapAuthority(db,p,actor),sourceId);
    if(root&&prior&&prior.identity!==root)fail(409,'The mapped directory changed. Review a separate source for this location.');
    return source;
  }
  function mapped(projectId:string,contextId:string,research=false){
    const context=projectContext(db,projectId,actor,contextId);
    return context.evidence(true,research).map(row=>({...row,complete:!row.partial,read:()=>{
      const hit=context.read(row.id);
      if(!hit||hit.revision!==row.revision)stale();
      return hit.text as string;
    }}));
  }
  function eligibleResearchProjects(p?:string){
    const ids=p?[p]:db.prepare('SELECT id FROM projects WHERE archived=0 ORDER BY id').all().map(row=>String(row.id));
    return ids.flatMap(id=>{
      const r=project(id);
      return !r.lab&&!r.detached&&r.available&&r.authority==='local'?[{id,name:r.name,generation:r.checkoutGeneration}]:[];
    });
  }
  const researchAccess={
    issue,resolve,drop:(key:string)=>{handles.delete(key)},
    verify:(turn:ResearchTurn,contextId:string,p?:string)=>verifyResearchBasis(db,actor,turn,()=>eligibleResearchProjects(p),key=>mapped(key,contextId,true),false,researchLibrary(p))
  };
  const researchSources=privateConnectors({...researchAccess,listed:(context,sources,listing)=>catalog.listed(context,sources,listing),settings:()=>!team?workModels?.goalCatalog?.():undefined});
  const direct=directResearch({...researchAccess,settings:()=>!team?workModels?.goalCatalog?.():undefined,
    preferences:context=>catalog.directPreferences(context)});
  const activeResearch=new Map<string,{previewId:string;abort:AbortController;turn:ResearchTurn}>();
  function stopResearch(turnId:string){
    const old=activeResearch.get(turnId);
    if(old){
      activeResearch.delete(turnId);
      old.abort.abort();
    }
  }
  // Reconstruct the reviewed passages at preview and confirmation. Verify the
  // same heads, bounded content and route at each inference boundary.
  // The preview handle contains only a digest, never the excerpts or provider reply.
  async function reviewEvidence(op:string,p:string|undefined,a:Data,signal?:AbortSignal){
    const advisor=workModels?.research;
    if(team||!advisor)missing();
    const {contextId,turnId}=a;
    const turn=resolve(turnId,'research',contextId) as ResearchTurn&{reviewBasis?:string;answerBasis?:string;pendingReview?:string;reviewGeneration?:string};
    if(op==='research.cancel'){
      const previewId=id(a.previewId);
      if(turn.filter!==p||turn.reviewGeneration!==previewId||
         turn.pendingReview!==previewId&&activeResearch.get(turnId)?.previewId!==previewId)stale();
      stopResearch(turnId);
      handles.delete(previewId);
      delete turn.pendingReview;
      delete turn.reviewGeneration;
      return {cancelled:true};
    }
    if(a.purpose!==undefined&&a.purpose!=='answer')missing();
    const answering=op==='research.answer'||op==='research.review'&&a.purpose==='answer';
    const expectedBasis=answering?turn.answerBasis:turn.reviewBasis;
    if(!expectedBasis||turn.filter!==p||answering&&!advisor.answer)missing();
    const current=()=>{
      signal?.throwIfAborted();
      resolve(contextId,'context','');
      if(resolve(turnId,'research',contextId)!==turn)stale();
      const eligible=()=>eligibleResearchProjects(p);
      const snapshot=(key:string)=>mapped(key,contextId,true);
      // Reprojection verifies the saved heads and every previously
      // consulted map as part of the same read.
      const result=research(db,actor,'research.recheck',{mode:turn.mode},p,eligible,snapshot,turn,()=>turnId,researchLibrary(p));
      const review=shortlist(result,turn.question,advisor.route(),answering);
      if(!review||review.basis!==expectedBasis)stale();
      return review;
    };
    if(op==='research.review'){
      const {preview,basis}=current();
      stopResearch(turnId);
      if(turn.pendingReview)handles.delete(turn.pendingReview);
      const previewDigest=digest([contextId,turnId,basis,randomUUID()]);
      const previewId=issue('research-review',contextId,{turnId,previewDigest,answering},60_000);
      turn.pendingReview=turn.reviewGeneration=previewId;
      return {...preview,previewId,previewDigest};
    }
    const ticket=resolve(a.previewId,'research-review',contextId);
    if(turn.pendingReview!==a.previewId||ticket.turnId!==turnId)stale();
    handles.delete(a.previewId);
    delete turn.pendingReview;
    if(ticket.previewDigest!==a.previewDigest||ticket.answering!==answering)stale();
    const review=current();
    const routePin=digest(review.route);
    const flight={previewId:a.previewId,abort:new AbortController(),turn};
    activeResearch.set(turnId,flight);
    const outbound=signal?AbortSignal.any([signal,flight.abort.signal]):flight.abort.signal;
    const recheck=()=>{
      if(activeResearch.get(turnId)!==flight||turn.reviewGeneration!==a.previewId)stale();
      outbound.throwIfAborted();
      resolve(contextId,'context','');
      if(resolve(turnId,'research',contextId)!==turn||turn.filter!==p||
         digest(advisor.route()??null)!==routePin||(answering?turn.answerBasis:turn.reviewBasis)!==expectedBasis)stale();
      verifyReviewedResearch(db,actor,turn,()=>eligibleResearchProjects(p),key=>mapped(key,contextId,true),researchLibrary(p));
    };
    try{
      let rejected=false;
      if(answering){
        let parsed:{raw:string;result:ReturnType<typeof parseResearchAnswer>}|undefined;
        const validate=(raw:string)=>{
          if(parsed?.raw===raw)return parsed.result;
          try{
            const result=parseResearchAnswer(raw,review.visible,review.preview.question);
            parsed={raw,result};
            return result;
          }catch(e){rejected=true;throw e}
        };
        const reply=await advisor.answer!(review.route,review.input,outbound,recheck,validate).catch(()=>{
          recheck();
          if(rejected)fail(502,'The Chat reply did not cite the reviewed evidence correctly.');
          fail(503,'Chat could not answer over the reviewed routes. No further request will be made.');
        });
        recheck();
        const target=reply.usedFallback?review.route.fallback:review.route;
        if(!target||target.model!==reply.model)stale();
        try{
          return {version:1,model:reply.model,usedFallback:reply.usedFallback,...validate(reply.raw)};
        }catch{fail(502,'The Chat reply did not cite the reviewed evidence correctly.')}
      }
      let parsed:{raw:string;ordinals:number[]}|undefined;
      const validate=(raw:string)=>{
        if(parsed?.raw===raw)return parsed.ordinals;
        try{
          const ordinals=parseSelection(raw,review.visible).map(Number);
          parsed={raw,ordinals};
          return ordinals;
        }catch(e){rejected=true;throw e}
      };
      let raw:string;
      try{raw=await advisor.select(review.route,review.input,outbound,recheck,validate)}catch{
        recheck();
        if(rejected)fail(502,'Chat did not return a valid evidence selection.');
        fail(503,'The reviewed Chat route is unavailable. Review the evidence again.');
      }
      recheck();
      try{return {version:1,ordinals:validate(raw)}}
      catch{fail(502,'Chat did not return a valid evidence selection.')}
    }finally{
      // A cancelled send may settle after a replacement review has started.
      if(activeResearch.get(turnId)===flight)activeResearch.delete(turnId);
    }
  }

  function inspectGoalOptions(p:string,a:Data,rid:string,context:Data,signal?:AbortSignal){
      const {contextId,goalId}=a;
      signal?.throwIfAborted();
      if(resolve(contextId,'context','')!==context)stale();
      const info=adaptiveProject(p),ctx=checkSession(p,a,rid);
      const goal=goals(db,p,ctx,()=>mapped(p,contextId)).optionsView(goalId);
      expected(a.expectedRevision,goal.revision);
      if(a.reviewToken!==goal.reviewToken||!['open','partial','preview','blocked'].includes(goal.status))stale();
      const lessons=reviewedLessons(db,p,ctx,Date.now());
      const eligible=!team&&canUseFiles(p)&&canDiscover(goal);
      const settings=eligible?workModels?.goalCatalog?.():undefined;
      const connectors=settings?.connectors.length?connectorManifest({version:1,sources:settings.connectors}).sources:[];
      const lease=gatewayLease(connectors);
      const basis=digest([p,actor,a.workItemId,a.taskId,a.sessionId,ctx.taskRevision,info.checkoutGeneration,
        goalId,goal.revision,goal.status,goal.reviewToken,lessons,settings?.revision,connectors,...(lease?.pins??[null])]);
      return {goal,lessons,eligible:eligible&&!!lease,connectors:lease?connectors:[],basis,ctx,
        gatewayExpiry:lease?.expiresAt??Infinity};
  }
  function clearGoalCopies(context:Data){
    for(const key of context.goalResourceTokens??[])handles.delete(key);
    delete context.goalResourceTokens;
    if(context.goalCopy)handles.delete(context.goalCopy);
    delete context.goalCopy;
  }
  const resourceFilterPin=(filter?:string)=>digest(['goal-resource-filter.v1',filter??null]);
  // Discovery cannot authorize a connector call. Only a paired, explicitly
  // reviewed record can select the fixed read-only tool instead of a URI.
  async function goalOptions(p:string,a:Data,rid:string,signal?:AbortSignal){
    const {contextId,goalId,connectorToken}=a;
    const context=resolve(contextId,'context','');
    const review=connectorToken===undefined?undefined:resolve(connectorToken,'goal-options',contextId);
    if(context.goalOptionsToken)handles.delete(context.goalOptionsToken);
    delete context.goalOptionsToken;
    clearGoalCopies(context);
    delete context.goalComparison;
    // The filter is bound to the reviewed choices, never the catalog stamp,
    // the names offered for a check, the connector request or a saved copy.
    const filter=goalResourceFilter(a.resourceFilter);
    const filterPin=resourceFilterPin(filter);
    const inspect=()=>inspectGoalOptions(p,a,rid,context,signal);
    const {goal,lessons,eligible,connectors,basis,gatewayExpiry}=inspect();
    const labels=new Map(connectors.map(source=>[source.id,'fixture' in source?source.id+' (fixture)':source.id]));
    const sources=[...labels.values()];
    const expiresAt=Math.min(Date.now()+60_000,gatewayExpiry,goal.expiresAt??Infinity,...lessons.map(s=>s.expiresAt??Infinity));
    const result={version:1,goalId,revision:goal.revision,reviewToken:goal.reviewToken,expiresAt};
    if(!review){
      const catalog:Data={sources,status:!eligible?'restricted':sources.length?'available':'unconfigured'};
      if(sources.length){
        catalog.token=issue('goal-options',contextId,{basis,filterPin,expiresAt},expiresAt-Date.now());
        context.goalOptionsToken=catalog.token;
      }
      return {...result,checks:optionChecks(goal,lessons),catalog};
    }
    if(!sources.length||review.basis!==basis||review.filterPin!==filterPin||Date.now()>=review.expiresAt)stale();
    const ticket={};
    context.goalComparison=ticket;
    result.expiresAt=Math.min(expiresAt,review.expiresAt);
    const valid=()=>{
      if(context.goalComparison!==ticket||Date.now()>=result.expiresAt)stale();
    };
    const check=()=>{
      valid();
      if(inspect().basis!==basis)stale();
      valid();
    };
    const comparison=await discoverGoalNames(connectors,async request=>{
      request.throwIfAborted();
      check();
    },signal).catch(error=>{
      check();
      if(error instanceof ConnectorRateLimit)throw error;
      fail(503,'Connector discovery was incomplete. Review the sources again.');
    });
    check();
    const preferences=team?undefined:catalog.listed(contextId,connectors,comparison);
    const checks=optionChecks(goal,lessons,comparison.entries,preferences);
    for(const row of checks)for(const entry of row.connectors)entry.source=labels.get(entry.source)!;
    valid();
    const previous=context.lastGoalCatalog;
    const status=previous?.basis!==basis?'compared':previous.stamp===comparison.stamp?'unchanged':'changed';
    context.lastGoalCatalog={basis,stamp:comparison.stamp};
    const resources:Data[]=[];
    const eligibleEntries=rankGoalResources(goal,comparison.entries,filter,preferences);
    valid();
    let omittedResources=0;
    for(const entry of eligibleEntries){
      const {name,mimeType,source,identity,stamp,readMethod}=entry;
      if(!mimeType||!identity)continue;
      const connector=connectors.find(row=>row.id===source);
      if(!connector||!('url' in connector))continue;
      if(resources.length>=32){omittedResources++;continue;}
      const descriptor={name,mimeType,source,protocol:connector.protocol,endpoint:connector.url,...(readMethod&&{readMethod})};
      const permit={basis,filterPin,descriptor,identity,stamp,expiresAt:result.expiresAt,ticket};
      const resourceToken=issue('goal-resource',contextId,permit,result.expiresAt-Date.now());
      resources.push({...descriptor,resourceToken});
    }
    check();
    context.goalResourceTokens=resources.map(row=>row.resourceToken);
    return {...result,checks,catalog:{status,sources,stamp:comparison.stamp,...(resources.length&&{resources}),
      ...(filter!==undefined&&{matchedResources:resources.length+omittedResources}),...(omittedResources&&{omittedResources})}};
  }
  async function goalResourcePreview(p:string,a:Data,rid:string,signal?:AbortSignal){
    const {contextId,resourceToken}=a;
    const context=resolve(contextId,'context','');
    const permit=resolve(resourceToken,'goal-resource',contextId);
    clearGoalCopies(context);
    const ticket={};
    const filter=goalResourceFilter(a.resourceFilter);
    if(context.goalComparison!==permit.ticket||permit.filterPin!==resourceFilterPin(filter))stale();
    context.goalComparison=ticket;
    const check=()=>{
      const state=inspectGoalOptions(p,a,rid,context,signal);
      if(state.basis!==permit.basis||context.goalComparison!==ticket||Date.now()>=permit.expiresAt)stale();
      return state;
    };
    const {descriptor,identity,stamp}=permit;
    if(a.readMethod!==descriptor.readMethod)stale();
    const endpoint=check().connectors.find(row=>row.id===descriptor.source);
    if(!endpoint||!('url' in endpoint)||endpoint.url!==descriptor.endpoint)stale();
    const text=await readGoalResource(endpoint,stamp,check,signal,descriptor.readMethod).catch(error=>{
      check();
      if(error instanceof ConnectorRateLimit)throw error;
      fail(503,'The listed resource could not be verified. Review the connector again.');
    });
    const {gatewayExpiry}=check();
    const {source,name,mimeType}=descriptor;
    const copy={source,name,mimeType,observedAt:Date.now(),text,stamp,
      identity:digest(['goal-resource-address.v1',endpoint,identity])};
    const previewDigest=filter===undefined?digest(['goal-resource-preview.v1',permit.basis,copy]):
      digest(['goal-resource-preview.v2',permit.basis,permit.filterPin,copy]);
    const expiresAt=Math.min(copy.observedAt+60_000,gatewayExpiry);
    const ttl=expiresAt-Date.now();
    if(ttl<=0)stale();
    const previewId=issue('goal-resource-preview',contextId,{copy,basis:permit.basis,ticket,previewDigest,expiresAt},ttl);
    context.goalCopy=previewId;
    // Do not keep the unconfirmed text for the lifetime of the daemon.
    setTimeout(()=>handles.delete(previewId),ttl).unref();
    return {version:1,goalId:a.goalId,revision:a.expectedRevision,previewId,previewDigest,expiresAt,...descriptor,
      observedAt:copy.observedAt,text,verification:'supplied_text_only'};
  }

  function adaptive(op:string,p:string,a:Data,rid:string):Data{
    const {contextId,...args}=a;
    const map=(projectId:string)=>projectContext(db,projectId,actor,contextId);
    if(op==='goal.report'){
      const info=adaptiveProject(p),ctx=checkSession(p,a,rid);
      const preview=goalReport(db,p,ctx,a,adaptive('goal.get',p,a,rid));
      const args={...a,purpose:'goal',checkoutGeneration:info.checkoutGeneration};
      const previewDigest=digest([p,args,ctx.checkpointRevision,preview]);
      return {...preview,previewDigest,previewId:issue('preview',contextId,{p,a:args,previewDigest})};
    }
    if(op.startsWith('research.')){
      const previous=op==='research.open'?undefined:resolve(a.turnId,'research',contextId);
      if(isStagedResearch(previous)||previous?.fictional&&op!=='research.stop')fail(409,'Begin a separate private search.');
      if(op==='research.check'){
        if(!previous||previous.filter!==p)missing();
        researchSources.current(previous as ResearchTurn);
        direct.current(previous as ResearchTurn);
        verifyResearchBasis(db,actor,previous as ResearchTurn,()=>eligibleResearchProjects(p),key=>mapped(key,contextId,true),false,researchLibrary(p));
        return {current:true};
      }
      if(op==='research.review'||op==='research.select'||op==='research.answer'||op==='research.cancel')missing();
      const result:Data=research(db,actor,op,a,p,()=>eligibleResearchProjects(p),
        key=>mapped(key,contextId,true),previous as Parameters<typeof research>[7],t=>issue('research',contextId,t,15*60_000),researchLibrary(p));
      if(previous){
        stopResearch(a.turnId);
        direct.end(a.turnId,previous as ResearchTurn);
        handles.delete(a.turnId);
      }
      if(result.turnId&&!team){
        const turn=resolve(result.turnId,'research',contextId) as ResearchTurn;
        if(direct.available(turn)){
          result.canReadDirect=true;
          const list=direct.suggestions(turn,contextId);
          if(list.length)result.directSources=list;
        }
      }
      if(result.turnId&&!team&&workModels?.goalCatalog&&researchSources.available(resolve(result.turnId,'research',contextId) as ResearchTurn))
        result.canBrowseResources=true;
      if(result.turnId&&!team&&workModels?.research){
        const turn=resolve(result.turnId,'research',contextId);
        const route=workModels.research.route();
        const answer=!turn.restriction&&workModels.research.answer&&shortlist(result,turn.question,route,true);
        if(answer){
          turn.answerBasis=answer.basis;
          result.canAnswer=true;
          result.modelQuestion=turn.question;
        }
        const review=op==='research.open'&&!turn.restriction&&shortlist(result,turn.question,route);
        if(review){
          turn.reviewBasis=review.basis;
          result.canReview=true;
        }
      }
      return result;
    }
    const info=adaptiveProject(p);
    if(op==='trigger.import'){
      incidentAuthority(p,contextId);
      const received=deliver(db,p,actor,a.event,'manual',scope=>checkSession(p,{...scope,contextId},rid));
      return {received,duplicate:!received};
    }
    if(op==='context.scanPreview'){
      const source=scanSource(p,contextId,a.sourceId,a.version,a.generation);
      const pinned=db.prepare('SELECT identity FROM adaptive_map_roots WHERE project_id=? AND principal=? AND source_id=?')
        .get(p,mapAuthority(db,p,actor),source.id);
      return reader.preview(p,actor,a,info,source,registry.get(p).root,pinned?String(pinned.identity):undefined);
    }
    if(op!=='context.import'&&/^(context|graph|impact)\./.test(op)){
      if(op==='context.refresh'&&db.prepare('SELECT 1 FROM adaptive_map_roots WHERE project_id=? AND principal=? AND source_id=?').get(p,mapAuthority(db,p,actor),id(a.sourceId)))
        fail(409,'Use a new folder preview to refresh a pinned source.');
      if(op==='context.revisionApply')return revisions.apply(p,contextId,args,rid);
      if(op==='context.revisionStatus')return revisions.status(p,contextId);
      if(op==='context.revisionStop')return revisions.stop(p,contextId,args);
      if(op==='context.trackStop')return tracking.stop(p,args);
      const result=map(p).handle(op,args);
      return op==='context.list'?tracking.describe(p,result):result;
    }
    const ctx=checkSession(p,a,rid);
    if(op==='context.import'){
      const {fileIds,sourceId,version,generation}=a;
      if(!Array.isArray(fileIds)||!fileIds.length||fileIds.length>100||new Set(fileIds).size!==fileIds.length)fail(400,'Choose distinct source snapshots.');
      if(db.prepare('SELECT 1 FROM adaptive_map_roots WHERE project_id=? AND principal=? AND source_id=?').get(p,mapAuthority(db,p,actor),id(sourceId)))stale();
      const ws=sourceWorkspace(db,p,ctx);
      const files=fileIds.map(k=>{
        if(db.prepare('SELECT 1 FROM incoming_inputs WHERE project_id=? AND file_id=?').get(p,id(k)))missing();
        const row=ws.open(k);
        return {path:row.name,text:row.base};
      }).sort((a,b)=>a.path.localeCompare(b.path));
      return map(p).handle('context.refresh',{sourceId,version,generation,revision:'files-'+digest(files).slice(0,24),files,
        gaps:['Selected saved source snapshots only.']});
    }
    if(op==='goal.resourceSave'){
      const context=resolve(contextId,'context','');
      const saved=resolve(a.previewId,'goal-resource-preview',contextId);
      if(context.goalCopy!==a.previewId||saved.ticket!==context.goalComparison)stale();
      clearGoalCopies(context);
      if(a.previewDigest!==saved.previewDigest||Date.now()>=saved.expiresAt||
         inspectGoalOptions(p,a,rid,context).basis!==saved.basis)stale();
      return goals(db,p,ctx,()=>mapped(p,contextId)).changeResource(a,saved.copy);
    }
    if(op.startsWith('playbook.')){
      requireOwner();
      if(!canUseFiles(p))missing();
      return playbook(db,{...ctx,checkoutGeneration:info.checkoutGeneration},op,a,{
        goals:()=>goals(db,p,ctx,()=>mapped(p,contextId)).playbookGoals(),
        journey:stages=>currentJourneyApprovals(db,ctx,stages)
      });
    }
    if(op.startsWith('goal.'))return goals(db,p,ctx,()=>mapped(p,contextId)).handle(op,a);
    if(op.startsWith('skill.'))return skills(db,p,ctx).handle(op,a);
    if(op==='delivery.compareFiles'||op==='delivery.recoveryPatch'){
      if(!canUseFiles(p)||ctx.target!=='checkout')missing();
      const current=delivery(db,p,ctx);
      current.requireCheckout(a.deliveryId);
      const root=db.prepare('SELECT identity,generation FROM root_identity WHERE project_id=?').get(p);
      const local=registry.get(p);
      if(!root||!local.available||local.root.startsWith('detached:'))missing();
      const scope={projectId:p,contextId,workItemId:a.workItemId,taskId:a.taskId,sessionId:ctx.sessionId,
        principalId:actor,root:local.root,rootIdentity:String(root.identity),checkoutGeneration:String(root.generation)};
      const patchFor=(direction:unknown)=>current.handle('delivery.patch',{...a,direction,previewDigest:undefined}) as Parameters<typeof compareFiles>[1];
      const patch=patchFor('forward');
      requireCheckoutMapping(patch);
      const pin=digest([scope,patch.previewDigest]);
      if(op==='delivery.recoveryPatch'){
        const compared=resolve(a.comparisonId,'patch-comparison',contextId);
        if(compared.pin!==pin)stale();
        const preview=recoveryPatch(a.direction==='forward'?patch:patchFor(a.direction),compared.report,compared.observation);
        const approval=digest([pin,a.comparisonId,preview.previewDigest]);
        if(a.confirmId===undefined){
          if(a.previewDigest!==undefined)stale();
          return {...preview,root:scope.root,paths:patch.files.map(file=>file.name),
            confirmId:issue('patch-recheck',contextId,{approval},60_000)};
        }
        const confirm=resolve(a.confirmId,'patch-recheck',contextId);
        handles.delete(a.confirmId);
        if(confirm.approval!==approval||a.previewDigest!==preview.previewDigest)stale();
        // A separate, explicit second read covers even paths omitted from
        // the selected patch. A lost response must start with a new comparison.
        handles.delete(a.comparisonId);
        const latest=compareFiles(scope,patch);
        if(latest.observation!==compared.observation)stale();
        return preview;
      }
      if(a.consentId===undefined)return {version:1,root:scope.root,paths:patch.files.map((f:Data)=>f.name),
        consentId:issue('compare-files',contextId,{pin},60000)};
      const consent=resolve(a.consentId,'compare-files',contextId);
      handles.delete(a.consentId);
      if(consent.pin!==pin)stale();
      const {observation,report}=compareFiles(scope,patch);
      return report.status==='partial'?{...report,comparisonId:issue('patch-comparison',contextId,{pin,observation,report},180_000)}:report;
    }
    if(op==='delivery.checkoutPreview'||op==='delivery.checkoutVerify'){
      if(!canUseFiles(p)||ctx.target!=='checkout')missing();
      const current=delivery(db,p,ctx);
      current.requireCheckout(a.deliveryId);
      const root=db.prepare('SELECT identity,generation FROM root_identity WHERE project_id=?').get(p);
      const git=db.prepare('SELECT identity FROM git_identity WHERE project_id=?').get(p);
      if(a.selection!==undefined){
        const local=registry.get(p);
        if(!root||!git||!local.available||local.root.startsWith('detached:'))missing();
        const scope={projectId:p,contextId,workItemId:a.workItemId,taskId:a.taskId,sessionId:ctx.sessionId,
          principalId:actor,root:local.root,rootIdentity:String(root.identity),checkoutGeneration:String(root.generation)};
        // Supersede the preceding checkout prompt in this client, including
        // an unused verification after a change of project, task or proof.
        const owner=resolve(contextId,'context','');
        return reviewCheckout(op,a,ctx,scope,local.revision,String(git.identity),current,{
          issue(type,context,fields,ttl){
            handles.delete(owner.checkoutReview);
            return owner.checkoutReview=issue(type,context,fields,ttl);
          },
          consume(key,type,context){
            const permit=resolve(key,type,context);
            if(key!==owner.checkoutReview)stale();
            handles.delete(key);
            delete owner.checkoutReview;
            return permit;
          }
        });
      }
      if(a.proofId!==undefined||a.consentId!==undefined||a.verifyId!==undefined||a.readGit!==undefined)stale();
      const {gitHandle,p:local}=registry.evidenceTarget(p,'read_git_revision');
      if(!root||!git||gitHandle===undefined||local.root.startsWith('detached:'))missing();
      ctx.checkoutBasis=checkoutBasis({projectId:p,contextId,workItemId:a.workItemId,taskId:a.taskId,sessionId:ctx.sessionId,
        principalId:actor,root:local.root,rootIdentity:String(root.identity),checkoutGeneration:String(root.generation)},
        {fd:gitHandle,identity:String(git.identity)},folders);
    }
    if(op==='delivery.runnerReconcile'||op==='delivery.runnerSave'){
      const {record,handoffText,...base}=a;
      const supplied=record===undefined?{}:decodeIntegerRecord(textField(record,24000));
      only(supplied,'attempt observations checkpointFileId handoff');
      if(record!==undefined&&['attempt','observations','checkpointFileId'].some(k=>Object.hasOwn(base,k)))
        fail(400,'Use one source for the attempt and observations.');
      if([base.handoff,supplied.handoff,handoffText].filter(value=>value!==undefined).length>1)
        fail(400,'Provide the supplied handoff once.');
      if(handoffText!==undefined){
        if(Buffer.byteLength(textField(handoffText,4096))>4096)fail(400,'The handoff exceeds 4096 bytes.');
        base.handoff=decodeIntegerRecord(handoffText);
      }
      return delivery(db,p,ctx).handle(op,{...base,...supplied});
    }
    if(op.startsWith('delivery.')){
      const view=delivery(db,p,ctx).handle(op,a);
      // Only a fresh private read can display the reference. Never put it
      // into a write receipt, acquire a checkout handle or renew a grant.
      if(op==='delivery.get'&&!team&&ctx.target==='checkout'&&ctx.principalId===actor&&
        view.status==='reviewed'&&canUseFiles(p)){
        requireOwner();
        // adaptiveProject already checked availability against these identities.
        const bound=db.prepare(`SELECT 1 FROM root_identity r JOIN git_identity g USING(project_id)
          WHERE project_id=? AND r.identity<>'' AND g.identity<>'' AND r.generation=?`).get(p,info.checkoutGeneration);
        const ref=bound&&operatorReference(ctx,view);
        if(ref)return {...view,operatorReference:ref,operatorGuidance:operatorGuidance(view.bundle)};
      }
      return view;
    }
    return missing();
  }
  function incidentAuthority(p:string,contextId:string){
    resolve(contextId,'context','');
    if(team)missing();
    const info=ownedProject(p);
    return info.checkoutGeneration;
  }
  function requireOwner(){
    const actual=db.prepare('SELECT profile_id AS profileId, device_id AS deviceId, principal_id AS principalId, generation FROM store_identity').get();
    if(!actual||digest(actual)!==digest(owner))missing();
  }
  const onboardingPrincipal=digest(['profile.knowledge.v1',owner]);
  const catalog=toolCatalog(db,{principal:onboardingPrincipal,issue,resolve,drop:key=>{handles.delete(key)},
    settings:()=>!team?workModels?.goalCatalog?.():undefined,verify:context=>{
      if(team)missing();
      requireOwner();
      resolve(context,'context','');
    }});
  function ownedProject(p:string){
    requireOwner();
    return adaptiveProject(p);
  }
  const comparisons=comparisonIndex(team?undefined:workModels?.comparison);
  const projectAuthority=(id:string,generation:string)=>digest([onboardingPrincipal,id,generation]);
  function knowledgeScope(projectId?:string){
    requireOwner();
    const info=projectId?ownedProject(projectId):undefined;
    return {projectId,principal:onboardingPrincipal,projectAuthority,
      authority:info?projectAuthority(info.id,info.checkoutGeneration):onboardingPrincipal};
  }
  function researchLibrary(p?:string){
    return team?undefined:()=>knowledgeHeads(db,knowledgeScope(p));
  }
  function currentPrivateProject(p:string){
    try{return !!ownedProject(p)}catch{return false}
  }
  const observations=observationReviews((p,a,rid,kind,retained)=>transaction(db,()=>{
    const generation=incidentAuthority(p,a.contextId);
    const ctx=checkSession(p,a,rid);
    if(!canUseFiles(p)||ctx.target!=='checkout')missing();
    const authority=digest([owner,generation,project(p).localRevision,ctx.taskRevision,ctx.checkpointRevision]);
    if(kind==='pull'||kind==='branch'||kind==='actions'){
      const {pull,pipelineText}=delivery(db,p,ctx).pullReview(a);
      return {authority,pull:kind==='actions'?actionsBasis(pull,pipelineText):pull};
    }
    if(kind==='pager'){
      const pager=pagerBasis(db,p,ctx,retained??a.target);
      return {authority,metric:pager.basis,validUntil:pager.validUntil,pager};
    }
    const view=incidentInvestigation(db,p,ctx);
    if(!view||view.status==='unavailable')missing();
    return {authority,metric:view.basis,validUntil:view.validUntil};
  }));
  const tracking=createRepoTracking(db,actor,ownedProject);
  const revisionAuthority=(p:string,contextId:string)=>{
    if(!canUseFiles(p))missing();
    return digest([incidentAuthority(p,contextId),ownedProject(p).localRevision]);
  };
  const revisions=createRevisionMonitor(db,actor,revisionAuthority);
  const forgeMap=createForgeMap(db,actor,revisionAuthority);
  function clearTracking(p:string){tracking.clear(p);revisions.clear(p);forgeMap.clear(p)}
  const leases=team?undefined:incidentLeaseStore(db,p=>{
    const info=ownedProject(p);
    return digest([owner.profileId,owner.deviceId,owner.generation,actor,p,info.checkoutGeneration,info.localRevision]);
  },onIncoming);
  let watch:{p:string;contextId:string;generation:string}|undefined;
  const feed=incidentFeed((p,contextId,event,origin,enrollment)=>{
    const changed=transaction(db,()=>{
      if(!watch||watch.p!==p||watch.contextId!==contextId||incidentAuthority(p,contextId)!==watch.generation)missing();
      return deliver(db,p,actor,event,origin,a=>checkSession(p,{...a,contextId},randomUUID()),enrollment);
    });
    if(changed)onIncoming?.();
    return changed;
  },(p,contextId)=>{
    try{return !!watch&&watch.p===p&&watch.contextId===contextId&&incidentAuthority(p,contextId)===watch.generation}
    catch{return false}
  },leases);
  if(leases)feed.recover((p,remainingMs)=>{
    const contextId=issue('context','',{},remainingMs);
    const generation=incidentAuthority(p,contextId);
    watch={p,contextId,generation};
    return contextId;
  });
  // Only metadata from the active, owner-bound session reaches this response.
  // Committed documents are shared by sessions on the same task. Their source
  // grants must pass the normal document list filter before counting threads.
  function focusedProgress(focus:{projectId:string;workItemId:string;taskId:string;sessionId:string},contextId:string,rid:string){
    const {projectId:p,...session}=focus;
    const info=ownedProject(p),scope={...session,contextId},ctx=checkSession(p,scope,rid);
    if(ctx.target!=='checkout'||!canUseFiles(p))return;
    const gaps:string[]=[];
    function read<T>(category:string,query:()=>T){
      try{return query()}catch(error){
        // A domain record may be unavailable. Do not swallow authorization
        // loss, invalid context, unexpected errors or revision conflicts.
        if(!(error instanceof Fault)||error.status!==404)throw error;
        gaps.push(category);
      }
    }
    const plans=goals(db,p,ctx,()=>mapped(p,contextId));
    const goalRows=read('goals',()=>plans.playbookGoals());
    const run=read('playbook',()=>playbook(db,{...ctx,checkoutGeneration:info.checkoutGeneration},'playbook.list',{},{
      goals:()=>goalRows??missing(),journey:stages=>currentJourneyApprovals(db,ctx,stages)
    }).run);
    const stages=read('journey',()=>journey(db,'journey.get',ctx,{}));
    const papers=read('documents',()=>taskDiscussionCounts(db,ctx));
    const shipments=read('deliveries',()=>{
      const reader=delivery(db,p,ctx),items=reader.listItems();
      return {total:items.length,...(items.length&&{latest:reader.handle('delivery.get',{deliveryId:items[0].deliveryId})})};
    });
    return {goals:goalRows,run,journey:stages,documents:papers,deliveries:shipments,gaps};
  }
  function internal(op:string,p:string,a:Data,rid:string):Data{
    const context=a.contextId;
    if(op.startsWith('discovery.')){
      if(p||team)missing();
      return catalog.local(op,a);
    }
    if(op.startsWith('onboarding.')){
      const result=library(db,{...knowledgeScope(p),contextId:context,issue,resolve,
        saveTemplate:definition=>adaptive('playbook.save',p,{...a,definition},rid)},op,a);
      if(op==='onboarding.withdraw')comparisons.clear();
      if(!team&&(op==='onboarding.save'||op==='onboarding.get')){
        const source=knowledgeHeads(db,knowledgeScope(p)).sources.find(s=>s.sourceId===(op==='onboarding.get'?a.sourceId:result.sourceId));
        if(op==='onboarding.save')comparisons.prune(source);
        else if(source){
          const choices=comparisonSections(source).map(({sectionId,line})=>({sectionId,line}));
          if(choices.length)result.comparison={choices,enabled:!!workModels?.comparison?.route()};
        }
      }
      if(op==='onboarding.brief'&&!team&&workModels?.research?.answer&&workModels.research.route())result.advisor=true;
      return result;
    }
    if(Object.hasOwn(adaptiveFields,op))return adaptive(op,p,a,rid);
    if(op==='lab.seed')return seed(a.route);
    if(op==='work.create'&&typeof a.reference==='string'&&['DEV-284','INC-42','RFC-12'].includes(a.reference.toUpperCase())
      &&db.prepare('SELECT 1 FROM lab_projects WHERE project_id=?').get(p))fail(409,'This reference belongs to the Relay fixture.');
    if(op==='sync.link'||op==='sync.unlink'){
      if(!device)missing();
      const existing=db.prepare('SELECT 1 FROM projects WHERE id=?').get(p);
      if(existing){
        if(!linked(p)&&!device.installed(p))missing();
        const current=project(p);
        expected(a.expectedRevision,current.localRevision);
        expected(a.checkoutGeneration,current.checkoutGeneration);
      }else{
        if(op!=='sync.link'||bound(p))missing();
        expected(a.expectedRevision,0);expected(a.checkoutGeneration,0);
      }
      if(op==='sync.unlink')registry.unlinkTeam(p);
      else registry.linkTeam(p,a.root,a.name);
      const {id,localRevision,checkoutGeneration,detached}=project(p);
      return {projectId:id,localRevision,checkoutGeneration,detached};
    }
    if(op==='project.add')return project(registry.add(a.root,a.name).id);
    if(op==='project.get')return project(p);
    if(op.startsWith('preference.')||op==='assistant.keep'){
      if(!canUseFiles(p)||db.prepare('SELECT 1 FROM lab_projects WHERE project_id=?').get(p))missing();
      const eligible=currentPrivateProject(p);
      return preference(db,p,actor,op,a,op==='preference.observe'||op==='assistant.keep'?checkSession(p,a,rid):undefined,
        Date.now(),eligible?reviewLookup(p,a.contextId,rid):undefined,eligible);
    }
    if(op==='home.save')return saveLayout(db,p,actor,a);
    if(op==='project.archive'){
      if(shared(p)||a.authority!=='local')fail(409,'Local authority required.');
      expected(a.expectedRevision,registry.get(p).revision);
      db.prepare("UPDATE local_home SET project_id=NULL,revision=revision+1 WHERE project_id=?").run(p);
      return registry.archive(p,Number(a.expectedRevision));
    }
    if(op==='project.relink'){
      if(bound(p))fail(409,'Team binding active.');
      const r=project(p);
      expected(a.checkoutGeneration,r.checkoutGeneration);expected(a.expectedRevision,r.localRevision);
      registry.relink(p,Number(a.expectedRevision),a.root);return project(p);
    }
    if(op==='project.deletePreview'||op==='project.delete'){
      const scope=cleanup(p),previewDigest=digest(scope);
      if(op==='project.deletePreview')return {...scope,previewId:issue('delete',context,{previewDigest}),previewDigest};
      if(resolve(a.previewId,'delete',context).previewDigest!==previewDigest||a.previewDigest!==previewDigest)stale();
      return remove(p);
    }
    if(op==='lab.access'){
      const r=project(p);
      if(!r.lab||typeof a.enabled!=='boolean'||a.enabled===r.enabled)stale();
      expected(a.expectedRevision,r.grantRevision);
      db.prepare('UPDATE lab_projects SET enabled=?,grant_revision=grant_revision+1 WHERE project_id=?').run(Number(a.enabled),p);
      purgeCatalog(db,p);
      db.prepare('DELETE FROM task_signals WHERE project_id=?').run(p);
      db.prepare('UPDATE checkpoint_context SET signals=NULL WHERE project_id=?').run(p);
      db.prepare('DELETE FROM lab_reports WHERE project_id=?').run(p);
      db.prepare('DELETE FROM lab_evidence WHERE project_id=?').run(p);
      db.prepare("UPDATE flow_draft SET payload=NULL,state='withdrawn' WHERE project_id=? AND basis<>'[]'").run(p);
      return project(p);
    }
    if(op==='catalog.rank'||op==='catalog.feedback'){
      const g=grant(db,p);
      const catalogVersion=digest([p,g.grant_revision,db.prepare('SELECT discovered,snapshot FROM lab_catalog WHERE project_id=? AND grant_revision=?').get(p,g.grant_revision)??null]);
      if(op==='catalog.rank')return {catalogVersion,coverage:catalogCoverage(db,p,g.grant_revision),items:rankCatalog(db,p,g.grant_revision,a.query===undefined?'':textField(a.query,200,true))};
      if(a.catalogVersion!==catalogVersion)stale();
      try{return feedback(db,p,g.grant_revision,a.capability,a.helpful)}
      catch(e){if(e instanceof Error&&e.message==='NOT_AVAILABLE')missing();throw e}
    }
    if(op==='events.read'){
      const n=a.limit??25,after=a.after??'0';
      if(!Number.isSafeInteger(n)||n<1||n>100||!Number.isSafeInteger(Number(after)))fail(400,'Invalid event range.');
      expected(after,Number(after));
      return {events:db.prepare('SELECT CAST(seq AS TEXT) seq,kind,subject,revision FROM device_events WHERE project_id=? AND seq>? ORDER BY seq LIMIT ?').all(p,Number(after),n)};
    }
    if(op==='assistant.clear'){
      for(const [k,v] of handles)if(v.ctx===context)handles.delete(k);
      const current=resolve(context,'context','');
      delete current.goalComparison;
      delete current.lastGoalCatalog;
      clearDrive(current);
      plans.clear(context);return {cleared:true};
    }
    if(op==='assistant.route'){
      const text=textField(a.text);
      if(a.surface!==undefined&&a.surface!=='mac'&&a.surface!=='web')fail(400,'Unknown assistant surface.');
      const projects=new Map<string,ReturnType<typeof project>>();
      const info=(id:string)=>{
        const known=projects.get(id);
        if(known)return known;
        const current=project(id);
        projects.set(id,current);
        return current;
      };
      const privateAccess=(projectId:string)=>{
        const current=info(projectId);
        return current.authority==='local'&&current.available&&!current.detached&&(!current.lab||current.enabled);
      };
      const navigation=a.surface&&navigationRequest(text,a.surface);
      const projectSwitch=projectSwitchRequest(text);
      const namedProjects=()=>{
        if(!projectSwitch)return [];
        return db.prepare('SELECT id,name FROM projects WHERE archived=0').all().flatMap(row=>{
          const {id,name}=row;
          return typeof id==='string'&&typeof name==='string'&&projectSwitch.matches(name)&&privateAccess(id)?[id]:[];
        });
      };
      const rows=workList(db,p).filter(row=>row.taskId);
      if(a.previousTurnId!==undefined)id(a.previousTurnId);
      let focus:{projectId:string; workItemId:string; taskId:string; sessionId:string}|undefined,focusProof:string|null=null;
      if(a.focus!==undefined){
        only(a.focus,'projectId workItemId taskId sessionId');
        focus={projectId:id(a.focus.projectId),workItemId:id(a.focus.workItemId),taskId:id(a.focus.taskId),sessionId:id(a.focus.sessionId)};
        if(p&&p!==focus.projectId)stale();
        active(focus.projectId);
        const selected=session(db,focus.projectId,focus,actor);
        focusProof=digest([focus,selected,info(focus.projectId)]);
      }
      const key=(row:Data)=>[row.projectId,row.workItemId,row.taskId].join('/');
      const current=new Map(rows.map(row=>[key(row),row]));
      const proof=(row:Data)=>digest([row,info(row.projectId)]);
      const previous=()=>{
        if(a.previousTurnId===undefined)return;
        const earlier=resolve(a.previousTurnId,'turn',context);
        if(earlier.scope!==(p??null)||earlier.focus!==focusProof||!Array.isArray(earlier.ordered))stale();
        return earlier.ordered.map((item:Data)=>{
          const row=current.get(item.key);
          if(!row||item.proof!==proof(row))stale();
          return row;
        });
      };
      // A client can describe its current view by name only. This label has
      // no authority to authorize navigation, reveal a file, or fetch a URL.
      const panel=a.panel;
      if(panel!==undefined&&(!focus||!['overview','checkpoint','documents','files','activity','sources','signals',
        'investigate','update','behavior','code','checks','offline overview','offline history','offline logs'].includes(panel)))
        fail(400,'Unknown workspace panel.');
      const switching=switchRequest(text);
      if(switching)return switching;
      if(projectSwitch?.explicit)return projectSwitch.reply(namedProjects());
      if(projectSwitch&&!navigation){
        const choices=namedProjects();
        if(choices.length)return projectSwitch.reply(choices);
      }
      if(navigation&&(!focus||!privateAccess(focus.projectId)||a.surface==='web'&&navigation.startsWith('attached.')))return {
        intent:'context',status:'answered',summary:'Open a local task in Workspace and choose Ask Rig alongside task to request navigation.',
        contextual:true,choices:[],chat:'never'};
      const target=navigation;
      if(target)return {intent:'navigation',status:'proposal',summary:'Review the navigation request in this window.',
        target,contextual:true,choices:[],chat:'never'};
      const progress=focus&&current.has(key(focus))&&privateAccess(focus.projectId)&&!info(focus.projectId).lab&&progressRequest(text)
        ?focusedProgress(focus,context,rid):undefined;
      const scoped={db,actor,rows,focus,panel,project:p?info(p):undefined,previous,privateAccess};
      // Retain saved next steps, blockers and open questions in a recap.
      // This lookup is always about the one focused task, even after a list.
      const contextual=progress?progressWithCheckpoint(progress,scoped):contextualRoute(text,scoped);
      const result=contextual??route(db,p,text,rows);
      const brief=result.intent==='brief'?briefing(db,p,rows,undefined,canUseFiles,currentPrivateProject):undefined;
      const choices:Data[]=brief?.items??result.choices;
      const shown=choices.map(choice=>current.get(key(choice))??missing());
      const attachment=focus&&privateAccess(focus.projectId)&&['general','question'].includes(result.chat)?
        {scope:focus,question:digest(text)}:undefined;
      const turnId=issue('turn',context,{scope:p??null,focus:focusProof,attachment,choices:shown.map(digest),
        ordered:shown.map(row=>({key:key(row),proof:proof(row)}))});
      const selected=focus&&current.get(key(focus));
      const workspace=selected&&privateAccess(selected.projectId)?
        workspaceLabel(selected,panel):undefined;
      return {...result,summary:brief?.summary??result.summary,choices,turnId,...(workspace?{workspace}:{})};
    }
    if(op==='assistant.focus'){
      // One round trip checks the actual question binding, without including
      // notes, task or project names, other sessions, drafts or model input.
      requireOwner();
      const turn=resolve(a.turnId,'turn',context),scope=turn.attachment?.scope;
      if(!scope||scope.projectId!==p||scope.taskId!==a.taskId||scope.sessionId!==a.sessionId||
        scope.workItemId!==a.workItemId)stale();
      const info=project(p);
      if(!info.available||info.detached||info.authority!=='local'||info.lab&&!info.enabled)missing();
      const {workItemId,taskId,...current}=assistantFocus(db,p,a,actor);
      if(digest([scope,current,info])!==turn.focus)stale();
      const {id,localRevision,available,lab,enabled,grantRevision,checkoutGeneration,detached,authority}=info;
      return {version:1,workItemId,taskId,...current,
        project:{id,localRevision,available,lab,enabled,grantRevision,checkoutGeneration,detached,authority}};
    }
    if(op==='assistant.select'){
      const turn=resolve(a.turnId,'turn',context);
      const choice=workList(db,p).find(t=>t.taskId===a.taskId&&t.workItemId===a.workItemId);
      if(!choice||!turn.choices.includes(digest(choice)))missing();
      handles.delete(a.turnId);return choice;
    }
    if(op==='assistant.brief')return briefing(db,p,workList(db,p),undefined,canUseFiles,currentPrivateProject);
    if(op==='inbox.list'){
      if(a.state!==undefined&&!['all','attention','unreviewed'].includes(a.state))fail(400,'Invalid inbox state.');
      const {items}=briefing(db,p,workList(db,p),a.state??'all',canUseFiles,currentPrivateProject);
      // Navigation only. No lookup, count or evidence of a remote case.
      return {...page(items,op,p,a),...(device&&!p?{resolutionView:'team.resolutions'}:{})};
    }
    if(op==='work.list')return page(workList(db,p),op,p,a);
    if(op==='knowledge.local'){
      const current=project(p);
      if(current.authority!=='local'||!current.available||current.detached)missing();
      if(current.lab)grant(db,p);
      return localSearch(db,p,actor,a.query);
    }
    if(op==='knowledge.decide'){
      expected(a.expectedRevision,registry.get(p).revision);
      return registry.approve(p,Number(a.expectedRevision),a.claim,a.version,a.decision,a.note);
    }
    if(op==='evidence.read'){
      const s=sources(db,p).resolveSource(textField(a.evidenceId,256),a.routeId===undefined?undefined:textField(a.routeId,100));
      const row=db.prepare('SELECT body,observed FROM lab_evidence WHERE project_id=? AND id=? AND route=? AND grant_revision=?').get(p,s.evidenceId,s.routeId,s.grantRevision)!;
      return {...s,observed:row.observed,value:JSON.parse(String(row.body)),current:sources(db,p).sourceAllowed(s,true)};
    }
    if(op.startsWith('work.')||op==='task.create'||op==='session.open'){
      if(op==='work.get'&&a.sessionId!==undefined)session(db,p,a,actor);
      if(op==='task.create'&&a.relatedTo!==undefined){
        only(a.relatedTo,'taskId sessionId checkoutGeneration');
        const {taskId,sessionId,checkoutGeneration}=a.relatedTo;
        const parent=checkSession(p,{workItemId:a.workItemId,taskId,sessionId,contextId:a.contextId},rid);
        if(adaptiveProject(p).checkoutGeneration!==checkoutGeneration||parent.target!=='checkout'||a.target!=='checkout')stale();
      }
      const eligible=(op==='work.get'||op==='work.review')&&currentPrivateProject(p);
      const result=work(db,op,p,a,actor,registry.lastHead,eligible);
      return op==='work.get'?inboundHint(p,a,rid,sessionHints(db,p,a,result,sources(db,p,()=>canUseFiles(p)).sourceAllowed,canUseFiles(p)),eligible):result;
    }
    const ctx=checkSession(p,a,rid);
    if(op==='assistant.reviewSource'){
      const {contextId,sessionId,taskId,workItemId,route,selection,request}=a;
      const routeRevision=id(a.routeRevision);
      const scope={contextId,sessionId,taskId,workItemId};
      const {basis}=sourceBasis(p,scope,rid,route,selection,request);
      // Keep only the selection and a digest. Prompt and model context do
      // not belong in a long-lived daemon handle or a mutation receipt.
      const reviewId=issue('source-review',contextId,{p,scope,rid,route,routeRevision,selection,basis},90_000);
      return {version:1,contextId,reviewId};
    }
    if(op.startsWith('folder.')){
      if(!canUseFiles(p)||ctx.target!=='checkout'||db.prepare('SELECT 1 FROM lab_projects WHERE project_id=?').get(p))missing();
      const info=registry.get(p);
      const root=db.prepare('SELECT identity,generation FROM root_identity WHERE project_id=?').get(p);
      if(!info.available||!root||info.root.startsWith('detached:'))missing();
      const scope={projectId:p,contextId:context,workItemId:a.workItemId,taskId:a.taskId,sessionId:ctx.sessionId,principalId:actor,
        root:info.root,rootIdentity:String(root.identity),checkoutGeneration:String(root.generation)};
      if(op==='folder.prompt'){
        return {root:info.root,consentId:issue('folder',context,{scope:digest(scope)},60000)};
      }
      if(op==='folder.grant'){
        if(resolve(a.consentId,'folder',context).scope!==digest(scope))stale();
        handles.delete(a.consentId);
        return folders.grant(scope);
      }
      const grantId=id(a.grantId);
      if(op==='folder.revoke')return folders.revoke(scope,{grantId});
      if(op==='folder.list')return folders.list(scope,{grantId,directoryId:id(a.directoryId)});
      if(op==='folder.preview')return folders.preview(scope,{grantId,entryId:id(a.entryId)});
      if(op!=='folder.import')missing();
      const entry=folders.prepareImport(scope,{grantId,previewId:id(a.previewId),version:textField(a.version,100)});
      const workspace=sourceWorkspace(db,p,ctx);
      if(a.fileId!==undefined){
        const before=workspace.open(id(a.fileId));
        if(before.name!==entry.name||before.kind!==a.kind)stale();
        return workspace.handle('file.replace',{...a,text:entry.text});
      }
      if(a.expectedRevision!==undefined||a.baseDigest!==undefined)stale();
      return workspace.handle('file.import',{...entry,kind:a.kind});
    }
    if(op.startsWith('file.')){
      if(!canUseFiles(p))missing();
      return sourceWorkspace(db,p,ctx).handle(op,a,true);
    }
    if(op==='session.resume'){
      // A single consistent read of an existing authorized session. Never
      // open a session, acquire a grant or recall a provider on this path.
      const eligible=currentPrivateProject(p);
      const checkpoint=inboundHint(p,a,rid,sessionHints(db,p,a,work(db,'work.get',p,a,actor,registry.lastHead,eligible),ctx.sourceAllowed,canUseFiles(p)),eligible);
      const flows=flow(db,p,'flow.list',a,ctx);
      const listing=documents(db,'document.list',a,ctx);
      return {sessionId:ctx.sessionId,taskRevision:ctx.taskRevision,checkpointRevision:ctx.checkpointRevision,
        checkpoint,flows,listing,...(canUseFiles(p)?{files:sourceWorkspace(db,p,ctx).list()}: {})};
    }
    if(op==='finding.list'){
      if(!canUseFiles(p))missing();
      return {findings:listFindings(db,p,ctx,true)};
    }
    if(op.startsWith('journey.')){
      if(!canUseFiles(p))missing();
      const trusted=op==='journey.submit'&&a.investigationId!==undefined?{card:plans.handle(p,'assistant.card',a)}:undefined;
      const state=journey(db,op,ctx,a,trusted);
      if(op==='journey.review'&&a.decision==='accept'&&currentPrivateProject(p)){
        const selected=(state.stages as Data[]).find(row=>row.stage===a.stage);
        if(selected)rememberAcceptedEvidence(db,ctx,a.stage,selected);
      }
      return state;
    }
    if(op.startsWith('guide.template.')){
      if(!canUseFiles(p))missing();
      if(a.kind==='imported'||a.kind==='importedTable'||a.kind==='localJourney')ownedProject(p);
      const entry=guideTemplate(db,op,ctx,a);
      if((a.kind===undefined||a.kind==='fixture')&&op!=='guide.template.list'&&!db.prepare('SELECT 1 FROM lab_projects WHERE project_id=?').get(p)){
        const logs=db.prepare(`SELECT 1 FROM guide_templates t,
            json_each(CASE WHEN json_type(t.steps)='array' THEN t.steps ELSE '[]' END) step
          WHERE t.project_id=? AND t.task_id=? AND t.principal_id=? AND json_extract(step.value,'$.target')='attached.logs'
          LIMIT 1`).get(p,ctx.taskId,ctx.principalId);
        rememberPattern(db,ctx,'guide.query-logs',!logs);
      }
      return entry;
    }
    if(op==='guide.authorize'){
      if(process.platform!=='darwin'||!canUseFiles(p))missing();
      const {mode,target,generation}=a;
      expected(a.expectedTaskRevision,ctx.taskRevision);
      if(!['guide','act'].includes(mode)||!Number.isSafeInteger(generation)||generation<1||
        !['checkpoint','documents','files','signals','investigate','sources','activity','attached.overview','attached.history','attached.logs'].includes(target))missing();
      if(['signals','investigate'].includes(target)&&ctx.kind!=='incident')missing();
      if(a.replay!==undefined){
        if(mode!=='act')missing();
        authorizeReplay(db,ctx,a.replay,target);
      }
      return {windowId:id(a.windowId),grantId:id(a.grantId),mode,target,generation,allowed:true,validForMs:1500,...(a.replay?{replay:a.replay}:{})};
    }
    if(op==='assistant.prepare'){
      if(!canUseFiles(p))missing();
      const prepared=prepareWork(db,p,ctx,a,()=>{resolve(context,'context','');return canUseFiles(p)});
      return plans.handle(p,op,a,prepared);
    }
    if(op==='assistant.chart'){
      if(ctx.target!=='fixture'||ctx.kind!=='incident'||ctx.reference!=='INC-42')missing();
      const {incident}=reportFor(db,p,'incident');
      if(!incident||![incident.p95Ms,incident.baselineMs].every(Number.isFinite)||!incident.sampleTime)missing();
      return {synthetic:true,p95Ms:incident.p95Ms,baselineMs:incident.baselineMs,sampleTime:incident.sampleTime};
    }
    if(op==='assistant.card'){
      const preview=plans.handle(p,op,a);
      const args={...a,purpose:'engineering'};
      const previewDigest=digest([p,args,ctx.checkpointRevision,preview]);
      return {...preview,previewDigest,previewId:issue('preview',context,{p,a:args,previewDigest})};
    }
    if(op==='assistant.plan'||op.startsWith('investigation.'))return plans.handle(p,op,a);
    if(op==='assistant.preview'){
      const preview=flow(db,p,op,a,ctx);
      const previewDigest=digest([p,a,ctx.checkpointRevision,preview]);
      return {...preview,previewDigest,previewId:issue('preview',context,{p,a,previewDigest})};
    }
    if(a.previewId!==undefined||a.previewDigest!==undefined){
      const saved=resolve(a.previewId,'preview',context),args=saved.a;
      if(saved.p!==p||args.sessionId!==a.sessionId||args.workItemId!==a.workItemId||args.taskId!==a.taskId||
        (['design','engineering','goal'].includes(args.purpose)?op!=='document.create':op!=='flow.saveDraft'||a.kind!=='incident')||
        db.prepare('SELECT 1 FROM preview_consumption WHERE preview_id=?').get(a.previewId))stale();
      if(args.purpose==='goal'&&adaptiveProject(p).checkoutGeneration!==args.checkoutGeneration)stale();
      ctx.preview=args.purpose==='goal'?goalReport(db,p,ctx,args,adaptive('goal.get',p,args,rid)):args.purpose==='engineering'?plans.handle(p,'assistant.card',args):flow(db,p,'assistant.preview',args,ctx);
      if(a.previewDigest!==saved.previewDigest||digest([p,args,ctx.checkpointRevision,ctx.preview])!==saved.previewDigest)stale();
      db.prepare('INSERT INTO preview_consumption VALUES(?,?)').run(a.previewId,rid);
    }
    if(op.startsWith('flow.'))return flow(db,p,op,a,ctx);
    return documents(db,op,a,ctx);
  }
  const commandRevision=randomUUID();
  async function dispatch(q:Data,voiceReceipt?:{operation:string;projectId?:string;check:()=>void},requestSignal?:AbortSignal):Promise<Data>{
    only(q,'version requestId operation projectId input');
    if(q.version!==2||!isRecord(q.input))fail(400,'Expected a v2 request.');
    const rid=id(q.requestId),op=textField(q.operation,80),a:Data={...q.input};
    const p=q.projectId===undefined?undefined:id(q.projectId);
    // Reclaim old history on active daemons as well as at startup. Reads
    // always enforce expiry even between sweeps. No timer or idle writer.
    const clock=Date.now();
    if(clock<lastStepSweep||clock-lastStepSweep>=3600000){
      expireSteps(db,clock);
      lastStepSweep=clock;
    }
    const doc=classify(op);
    if(!doc){
      if(!Object.hasOwn(allowed,op))fail(400,'Unknown operation.');
      only(a,'contextId '+allowed[op]);
    }
    if(op==='project.list'){
      if(p)fail(400,'No project filter expected.');
      only(a,'');
      return {...owner,contextId:issue('context','',{},8*3600_000),projects:db.prepare('SELECT id FROM projects WHERE archived=0 ORDER BY name,id').all().map(r=>project(String(r.id))),
        home:layout(db,actor),capabilities:['onboarding.v1',...(!team?['toolCatalog.v1','connectionReference.v1']:[]),'assistant.v1','assistantCommands.v1',...(workModels?['voiceWork.v1',...(!team?['panelVoice.v1','panelInteraction.v1','panelEvidence.v1','panelSelection.v1','panelDisclosure.v1']:[])]:[]),'flow.v1','assistantPlans.v1','documents.v1','home.v1','resume.v1','fileDraft.v1','adaptiveAssistant.v1','preference.v1','findingReuse.v1',...adaptiveCapabilities,...(!team?['incidentMetrics.v1','incidentLogs.v1','incidentPager.v1','incidentUpdates.v1','deliveryReadback.v1','deliveryBranchReadback.v1','deliveryActionsReadback.v1']:[]),
          ...(existsSync(new URL('../build/folder-helper.node',import.meta.url))?['folder.v1']:[]),'services.v1',...(device?['teamBoard.v1','serviceRecovery.v1']:[]),...(team?.central?['macTeamBoard.v1','centralBoard.v1']:[]),...(process.platform==='darwin'?['macGuide.v1','macWebGuide.v1']:[])]};
    }
    // A journey checks the context inside its grant so a failed refresh can
    // retire that selection and cancel a read already in progress.
    if(op!=='guide.journeyPolicy'&&op!=='guide.journeyRead')resolve(a.contextId,'context','');
    if(op==='context.pairing'){
      if(!p||team||voiceReceipt)missing();
      const {checkoutGeneration}=ownedProject(p);
      const scope=['workItemId','taskId','sessionId'].some(k=>Object.hasOwn(a,k))?
        session(db,p,a,actor):undefined;
      return {version:1,profileId:owner.profileId,projectId:p,checkoutGeneration,
        ...forgeMap.pairing(p,checkoutGeneration,a.generation),
        ...(scope&&{journey:{projectId:p,workItemId:id(a.workItemId),taskId:id(a.taskId),sessionId:scope.sessionId}})};
    }
    if(op==='guide.journeyPolicy'||op==='guide.journeyRead'){
      if(!p||team||voiceReceipt||process.platform!=='darwin')missing();
      const scope=()=>{
        resolve(a.contextId,'context','');
        const info=ownedProject(p);
        const ctx=checkSession(p,a,rid);
        if(!canUseFiles(p))missing();
        return {projectId:p,workItemId:ctx.workItemId,taskId:ctx.taskId,sessionId:ctx.sessionId,
          authority:digest([owner,info.checkoutGeneration,info.localRevision,ctx.taskRevision,ctx.checkpointRevision])};
      };
      return op==='guide.journeyPolicy'?journeyPolicy(scope,{projectId:p,workItemId:a.workItemId,
        taskId:a.taskId,sessionId:a.sessionId}):journeyRead(a,scope,requestSignal);
    }
    if(op==='discovery.task'){
      if(!p||team||voiceReceipt)missing();
      const scope=()=>{
        requireOwner();
        resolve(a.contextId,'context','');
        const info=project(p);
        if(!info.available||info.detached||info.authority!=='local'||info.lab&&!info.enabled)missing();
        const work=session(db,p,a,actor);
        if(a.revision!==undefined){
          const config=workModels?.goalCatalog?.();
          if(!config||config.revision!==a.revision||digest(config.connectors)!==digest(a.sources))stale();
        }
        return digest([owner,a.contextId,p,info.localRevision,info.grantRevision,info.checkoutGeneration,
          a.workItemId,a.taskId,work,a.revision??null]);
      };
      try{return await taskGatewaySurvey(a,scope,requestSignal)}
      catch(error){
        if(error instanceof Fault)throw error;
        fail(409,'The selected MCP metadata is no longer available. Review the current task and pairing.','ACCESS_DENIED');
      }
    }
    if(op.startsWith('discovery.')&&(voiceReceipt||p||team))missing();
    if(op.startsWith('onboarding.')&&voiceReceipt)missing();
    if(op==='onboarding.compareReview'||op==='onboarding.compare'){
      if(team)missing();
      return comparisons.compare({contextId:a.contextId,issue,
        consume(key,type,ctx){const grant=resolve(key,type,ctx);handles.delete(key);return grant},
        read(){resolve(a.contextId,'context','');return knowledgeHeads(db,knowledgeScope(p))}
      },a,op==='onboarding.compareReview',requestSignal);
    }
    if(op==='onboarding.adviceReview'||op==='onboarding.advice'){
      if(team||!workModels?.research?.answer)missing();
      return advise({advisor:workModels.research,contextId:a.contextId,issue,
        consume(key,type,ctx){const grant=resolve(key,type,ctx);handles.delete(key);return grant},
        load(query){
          resolve(a.contextId,'context','');
          return internal('onboarding.brief',p!,{contextId:a.contextId,query},rid) as import('./onboarding/knowledge.ts').KnowledgeBrief;
        }},op,a,requestSignal);
    }
    if(op==='discovery.scan')return catalog.scan(a);
    if(op==='discovery.inspect')return catalog.inspect(a,requestSignal);
    if(op==='assistant.capabilities'){
      if(p)active(p);
      return {version:1,actions:capabilities,scope:'Discovery only. Each operation checks current authority.'};
    }
    if(op==='assistant.panelGuide'){
      if(voiceReceipt||team||!workModels||workModels.deterministic)missing();
      const current=resolve(a.contextId,'context','');
      requestSignal?.throwIfAborted();
      if(current.work||!workModels.available(id(a.revision)))stale();
      if(p){
        const project=ownedProject(p);
        expected(a.projectRevision,project.localRevision);
        expected(a.checkoutGeneration,project.checkoutGeneration);
        if(a.focus!==undefined){
          only(a.focus,'workItemId taskId sessionId taskRevision');
          const selected=session(db,p,a.focus,actor);
          expected(a.focus.taskRevision,selected.taskRevision);
        }
      }else{
        if(a.projectRevision!==undefined||a.checkoutGeneration!==undefined||a.focus!==undefined)missing();
        requireOwner();
      }
      const result=panelGuide(a,!!p,!!a.focus);
      if(a.observationId!==undefined){
        const observed:Map<string,number>=current.panelObservations??=new Map();
        const now=performance.now();
        for(const [key,until] of observed)if(until<=now)observed.delete(key);
        if(observed.size>=32||observed.has(a.observationId))stale();
        observed.set(a.observationId,now+90_000);
      }
      return result;
    }
    const typed=op==='assistant.command'||op==='assistant.commandConfirm';
    if(typed||op==='assistant.endDrive'||op==='assistant.drive'||op==='assistant.voiceConfirm'){
      if(voiceReceipt)missing();
      const models:WorkModels|undefined=typed?{deterministic:true,settings:workModels?.settings,
        available:r=>r===commandRevision,generate:async()=>{throw Error('Inference disabled in private commands.')}}:workModels;
      if(typed)a.revision=commandRevision;
      const current=resolve(a.contextId,'context','');
      if(op==='assistant.endDrive'){
        if(current.work?.stream===id(a.stream))clearDrive(current);
        return {ended:true};
      }
      if(!models)missing();
      const confirming=op==='assistant.voiceConfirm'||op==='assistant.commandConfirm';
      if(confirming!==!!a.permit||confirming&&status(rid))stale();
      if(!confirming)textField(a.text,1000);
      if(p)active(p);
      const projects=db.prepare('SELECT id FROM projects WHERE archived=0 ORDER BY name,id').all()
        .map(r=>project(String(r.id))).filter(x=>x.available&&!x.detached&&x.authority==='local'&&(!x.lab||x.enabled));
      const allowed=new Set(projects.map(x=>x.id));
      if(p&&!allowed.has(p)||a.focus&&!p)missing();
      const assignments=db.prepare(`SELECT DISTINCT r.project_id,r.work_item_id,r.task_id,r.session_id
        FROM incoming_receipts r JOIN sessions s USING(project_id,work_item_id,task_id,session_id)
        WHERE s.principal_id=?`).all(actor);
      const assigned=new Map(assignments.map(row=>[[row.project_id,row.work_item_id,row.task_id].join('/'),String(row.session_id)]));
      const rows=workList(db).filter(t=>t.taskId&&allowed.has(t.projectId)).map(task=>{
        const intakeSessionId=assigned.get([task.projectId,task.workItemId,task.taskId].join('/'));
        return {...task,incomingAssignment:!!intakeSessionId,...(intakeSessionId&&{intakeSessionId})};
      });
      const version=()=>digest([p&&project(p),a.focus&&session(db,p!,a.focus,actor)]);
      let baseline=version();
      let appliedSetting=false;
      const signal=op==='assistant.drive'?requestSignal:undefined;
      const selected:WorkModels={...models,available:(r,approval,code)=>appliedSetting||models.available(r,approval,code)};
      const check=()=>{
        signal?.throwIfAborted();
        if(resolve(a.contextId,'context','')!==current||!selected.available(a.revision,a.workChatApproval,a.workCodeApproval))stale();
        if(p)active(p);
        if(version()!==baseline)stale();
      };
      const reviewedId=confirming?current.work?.pending?.proposalId:undefined;
      let executed:string|undefined;
      const readEpoch=()=>digest([db.prepare('SELECT total_changes()-? AS changes').get(leases?.schedulingWrites()??0),db.prepare('PRAGMA data_version').get(),projects,rows]);
      const answer=await drive({toolCatalog:!team,readEpoch,session:current,input:a,projectId:p??'',models:selected,rows,projects,check,taskVersion:baseline,signal,
        async execute(operation,fields,write,live){
          if(write&&!confirming||/^(goal\.resource|context\.revision)/.test(operation)||operation==='goal.options'&&fields.connectorToken!==undefined)stale();
          if(write)executed=operation;
          if(operation==='voice.routeChange'){
            if(!models.settings||!confirming||status(rid)||!fields.proof)stale();
            const hash='settings:'+digest(fields.proof);
            check();
            db.prepare('INSERT INTO local_receipts VALUES(?,?,?,?,?,?,?)').run(actor,rid,p??null,op,hash,'{}',Date.now());
            const updated=models.settings.apply(fields);
            appliedSetting=true;
            const readback=models.settings.status();
            if(readback.lastChange?.proof!==fields.proof)stale();
            settle(rid,hash,digest(fields.proof),{revision:readback.revision});
            return updated;
          }
          if(operation==='voice.newTask'||operation==='voice.newProject'){
            return transaction(db,()=>{
              check();
              if(status(rid))stale();
              let result:Data;
              if(operation==='voice.newProject'){
                const name=textField(fields.name,120);
                if(db.prepare('SELECT 1 FROM projects WHERE archived=0 AND lower(name)=lower(?)').get(name))stale();
                result=project(registry.add(mkdtempSync(join(stateDir,'workspace-')),name).id);
              }else if(fields.workItemId!==undefined){
                only(fields,'title expectedRevision workItemId taskId sessionId');
                if(!p||!a.focus||['workItemId','taskId','sessionId'].some(key=>a.focus[key]!==fields[key]))stale();
                adaptiveProject(p);
                if(checkSession(p,{...a.focus,contextId:a.contextId},rid).target!=='checkout')stale();
                result=work(db,'task.create',p,{workItemId:fields.workItemId,expectedRevision:fields.expectedRevision,
                  objective:fields.title,target:'checkout'},actor);
              }else{
                only(fields,'title kind');
                if(!p)missing();
                const item=createWork(db,p,fields.title,fields.kind);
                result=work(db,'task.create',p,{...item,expectedRevision:'1',objective:fields.title,target:project(p).lab?'fixture':'checkout'},actor);
              }
              db.prepare('INSERT INTO local_receipts VALUES(?,?,?,?,?,?,?)').run(actor,rid,p??null,op,digest([operation,fields]),JSON.stringify(receipt(result)),Date.now());
              db.prepare('INSERT INTO device_events(project_id,kind,subject,revision,created) VALUES(?,?,?,?,?)').run(
                result.id??p,operation,result.taskId??null,'1',Date.now());
              return result;
            });
          }
          // Saved tools are private to this device account. Check the
          // selected project's epoch before and after the local read but
          // do not treat the project as an authority to scan or call tools.
          const requestProject=operation==='discovery.list'&&!write?undefined:p;
          const result=await dispatch({operation,version:2,requestId:write?rid:randomUUID(),projectId:requestProject,input:{...fields,contextId:a.contextId}},
            write?{operation:op,projectId:p,check:live}:undefined,operation==='delivery.changePreview'?signal:undefined);
          if(write&&operation==='work.save')baseline=version();
          return result;
        }
      });
      const pending=current.work?.pending;
      const phase=confirming?'committed':answer.permit?'permitted':answer.review?'proposed':
        answer.selectTask||answer.selectProject||answer.tab||answer.display||answer.workspace||answer.home||answer.focusMode!==undefined?'display_requested':'answered';
      if(confirming&&(!executed||!reviewedId||status(rid)?.operation!==op))stale();
      return {...answer,action:{version:1,phase,automaticRetry:false,
        ...((answer.permit||answer.review)&&pending?{proposalId:pending.proposalId,remainingMs:Math.max(0,Math.floor(pending.expires-performance.now()))}:{}),
        ...(confirming?{proposalId:reviewedId,operation:executed,receiptId:rid}:{}),
        ...(answer.selectTask||answer.selectProject||answer.tab||answer.display||answer.focusMode!==undefined?{verifyInClient:true}:{})}};
    }
    if(op==='research.stage')missing();
    if(op==='incident.updates'){
      if(voiceReceipt||team||!p)missing();
      requestSignal?.throwIfAborted();
      return transaction(db,()=>{
        const generation=incidentAuthority(p,a.contextId);
        if(!canUseFiles(p))missing();
        const result=incidentUpdates(db,p,actor,scope=>checkSession(p,{...scope,contextId:a.contextId},rid));
        if(!canUseFiles(p)||generation!==incidentAuthority(p,a.contextId)||Date.now()>=result.asOf+result.validForMs)stale();
        return result;
      });
    }
    if(op==='incident.pagerReview'||op==='incident.pagerRead'||op==='incident.metricReview'||op==='incident.metricRead'||op==='incident.logReview'||op==='incident.logRead'||
       op==='delivery.branchReview'||op==='delivery.branchRead'||
       op==='delivery.pullReview'||op==='delivery.pullRead'||op==='delivery.actionsReview'||op==='delivery.actionsRead'){
      if(voiceReceipt||team||!p)missing();
      return observations.request(op,p,a,rid,requestSignal);
    }
    if(op==='research.directReview'||op==='research.directRead'){
      if(voiceReceipt||team)missing();
      const turn=resolve(a.turnId,'research',a.contextId);
      if(isStagedResearch(turn)||turn.fictional)missing();
      const start=performance.now();
      const result=await direct.request(op==='research.directRead',p,a,requestSignal);
      if(op==='research.directRead')catalog.observed(a.contextId,result,performance.now()-start);
      return result;
    }
    if(op==='research.resources'||op==='research.resourceRead'){
      if(voiceReceipt||team||!workModels?.goalCatalog)missing();
      const turn=resolve(a.turnId,'research',a.contextId);
      if(isStagedResearch(turn)||turn.fictional)missing();
      const start=performance.now();
      const result=await researchSources.request(op,p,a,requestSignal);
      if(op==='research.resourceRead')catalog.observed(a.contextId,result,performance.now()-start);
      return result;
    }
    if(op==='research.review'||op==='research.select'||op==='research.answer'||op==='research.cancel'){
      if(voiceReceipt)missing();
      return reviewEvidence(op,p,a,requestSignal);
    }
    if(op==='research.compare'){
      if(p||team)missing();
      const check=()=>{resolve(a.contextId,'context','')};
      const result=await compareServices(a,check);
      check();
      return {...result,turnId:issue('research',a.contextId,{fictional:true},60000)};
    }
    if(op==='context.get'){
      if(p)fail(400,'No project filter expected.');
      return {...owner,contextId:a.contextId};
    }
    if((op==='project.add'||op==='lab.seed')&&p)fail(400,'Unexpected project.');
    if(op.startsWith('feed.')){
      if(team)missing();
      if(op==='feed.status'&&!p){
        const pairings=voiceReceipt?[]:pairedFeeds(currentPrivateProject);
        return {...feed.status(),projectId:watch?.p,...(pairings.length?{pairings}:{})};
      }
      if(op==='feed.stop'&&!p){watch=undefined;return feed.stop()}
      if(op!=='feed.start'||!p||watch&&feed.status().running)fail(409,'Stop the previous feed first.');
      const generation=incidentAuthority(p,a.contextId);
      if(a.checkoutGeneration!==undefined||a.expectedRevision!==undefined){
        expected(a.checkoutGeneration,generation);expected(a.expectedRevision,project(p).localRevision);
      }
      watch={p,contextId:a.contextId,generation};
      try{return feed.start(p,a.contextId,a.config)}catch{watch=undefined;fail(400,'Check the local feed settings.')}
    }
    if(op.startsWith('team.')){
      if(!device||!p||op==='team.list'||op==='team.pattern'&&typeof a.expectedView!=='string')missing();
      const {contextId,...fields}=a;
      if(op==='team.pattern'&&!validPatternCommand(fields))fail(400,'Select a reviewed procedure and audience.');
      try{
        return await device.board(p,op.slice(5),fields,rid,contextId);
      }catch(e){
        const code=e instanceof Error&&/^[A-Z_]{3,45}$/.test(e.message)?e.message:'UNAVAILABLE';
        fail(409,'Check the shared board before taking another action.',code);
      }
    }
    if(p&&['project.archive','project.relink','project.delete','sync.link','sync.share'].includes(op)){
      direct.interrupt(p);observations.interrupt(p);
      for(const [key,{turn}] of activeResearch)if(turn.basis.some(project=>project.id===p))stopResearch(key);
      folders.revokeProject(p);reader.clear(p);
      if(watch?.p===p){feed.stop();watch=undefined}
    }
    const linking=op==='sync.link';
    if(op.startsWith('sync.')&&!linking&&op!=='sync.unlink'){
      if(!!p!==['sync.preview','sync.share'].includes(op))missing();
      const result=await sync(op,p,a,requestSignal);
      if(p&&op==='sync.share'&&shared(p))transaction(db,()=>clearTracking(p));
      resolve(a.contextId,'context','');
      return result;
    }
    if(op==='request.status'||op==='request.fenceLocal')return transaction(db,()=>recover(p,a,op==='request.fenceLocal'));
    const archived=op==='project.deletePreview'||op==='project.delete';
    if(p){if(!linking)active(p,archived)}
    else if(!op.startsWith('research.')&&!op.startsWith('onboarding.')&&!op.startsWith('discovery.')&&!['inbox.list','assistant.route','assistant.clear','assistant.brief','lab.seed','project.add'].includes(op))missing();
    const {contextId,inspectionToken,...business}=a;
    const hash=digest([op,p,business]),mutation=!!voiceReceipt||changes.has(op);
    let reservation:string|undefined;
    function existing():Data|undefined{
      const old=status(rid);
      if(reservation&&!old)stale();
      if(!old)return;
      if(reservation&&old.hash===reservation)return;
      if(old.hash!==hash||old.operation!==op||old.project_id!==(p??null))fail(409,'This request ID is already reserved.','REQUEST_CONFLICT');
      return {...JSON.parse(String(old.result)),recovered:true};
    }
    if(p&&Object.hasOwn(adaptiveFields,op))adaptiveProject(p);
    const prior=existing();
    if(prior)return prior;
    let finishForge:((rid:string)=>Data)|undefined;
    if(op.startsWith('context.forge')){
      if(!p||team||voiceReceipt)missing();
      const {contextId,...args}=a;
      if(op==='context.forgeReview')return forgeMap.review(p,contextId,args);
      if(op==='context.forgeRead')return forgeMap.read(p,contextId,args,requestSignal);
      if(op==='context.forgeApply')finishForge=await forgeMap.apply(p,contextId,args,requestSignal);
      else missing();
    }
    if(op==='context.revisionPreview'){
      const {contextId,...args}=a;
      return revisions.preview(p!,contextId,args,requestSignal);
    }
    if(op==='goal.options')return goalOptions(p!,a,rid,requestSignal);
    if(op==='goal.resourcePreview')return goalResourcePreview(p!,a,rid,requestSignal);
    const diagnostic=op==='delivery.repairSuggest'||op==='delivery.repairPreview'&&a.routeRevision!==undefined;
    if(diagnostic||op==='delivery.changePreview'||op==='delivery.changeSuggest'||
       op==='delivery.changeOpen'&&(a.repairKey!==undefined||a.routeRevision!==undefined)){
      // Never hold a database transaction across the compiler. Re-read the
      // exact selected bytes, project generation and task after it returns.
      if(voiceReceipt)missing();
      if(diagnostic&&a.text!==undefined)fail(400,'Review the current failure before proposing a repair.');
      const generation=adaptiveProject(p!).checkoutGeneration;
      const read=()=>{
        requestSignal?.throwIfAborted();
        resolve(contextId,'context','');
        if(adaptiveProject(p!).checkoutGeneration!==generation||existing())stale();
        return adaptive(diagnostic?'delivery.repairPreview':'delivery.changeOpen',p!,a,rid);
      };
      const opened=read();
      const fingerprint=(value:Data)=>diagnostic?digest([a.workItemId,a.taskId,a.sessionId,a.expectedTaskRevision,value]):value.basis;
      const binding=digest([p,generation,fingerprint(opened)]);
      let verifyGrant:(()=>void)|undefined;
      const repair=a.repairKey===undefined?undefined:resolve(a.repairKey,'type-repair',contextId);
      if(repair&&repair.binding!==binding)stale();
      const requestForReview=repair?.request??opened.modelRequest;
      const code=workModels?.manualCode;
      const send=op==='delivery.changeSuggest'||op==='delivery.repairSuggest';
      if(send||a.routeRevision!==undefined){
        const revision=id(a.routeRevision);
        if(!requestForReview||!code?.current(revision))stale();
        const proof=digest([diagnostic?'repair-suggest.v1':'change-suggest.v1',binding,requestForReview,revision,a.repairKey??null]);
        if(!send){
          const sendKey=issue('code-review',contextId,{proof},180_000);
          return {...opened,modelRequest:requestForReview,sendKey};
        }
        const permit=resolve(a.sendKey,'code-review',contextId);
        const expires=Math.min(handles.get(a.sendKey)!.expires,repair?handles.get(a.repairKey)!.expires:Infinity);
        if(permit.proof!==proof||(!diagnostic&&a.basis!==opened.basis))stale();
        // Spend both grants before the first possible disclosure. A lost reply
        // cannot make the same approval valid for a second attempt.
        handles.delete(a.sendKey);
        if(repair)handles.delete(a.repairKey);
        const check=()=>{
          if(performance.now()>=expires||!code.current(revision)||fingerprint(read())!==fingerprint(opened))stale();
        };
        verifyGrant=check;
        const signal=AbortSignal.timeout(56_000);
        const payload=diagnostic?{...requestForReview,format:'diagnostic-v1'}:requestForReview;
        const answer=await code.propose(revision,payload,requestSignal?
          AbortSignal.any([signal,requestSignal]):signal,check).catch(()=>{
            check();
            fail(409,'No coding proposal returned. Review the request again before sending.','MODEL_UNAVAILABLE');
          });
        check();
        if(diagnostic){
          const text=replacement(answer.text);
          const preview=adaptive('delivery.repairPreview',p!,{...a,text},rid);
          return {...preview,text,...(answer.usedFallback&&{usedFallback:true})};
        }
        a.proposal=answer.text;
        if(answer.usedFallback)opened.usedFallback=true;
      }
      if(op==='delivery.changeOpen')return {...opened,modelRequest:requestForReview};
      if(repair&&!send){
        if(!a.proposal||a.edits!==undefined)stale();
        handles.delete(a.repairKey);
      }
      const preview=adaptive('delivery.changePreview',p!,a,rid);
      if(opened.usedFallback)preview.usedFallback=true;
      if(repair&&preview.previewDigest===repair.previewDigest)fail(409,'The repair repeated the previous change. Edit the selected files.');
      const check=await typeCheck(opened,preview,requestSignal);
      if(verifyGrant)verifyGrant();
      else if(read().basis!==opened.basis)stale();
      if(!check)return preview;
      const request=!repair&&!opened.focus&&typeRepair(opened,preview,check);
      const key=request&&issue('type-repair',contextId,{binding,request,previewDigest:preview.previewDigest},180_000);
      return {...preview,typeCheck:{...check,...(key&&{repair:{key,request,expiresAt:Date.now()+180_000}})}};
    }
    let finishGoal:(()=>Data)|undefined;
    if(op==='goal.start'){
      const generation=adaptiveProject(p!).checkoutGeneration,ctx=checkSession(p!,a,rid);
      const check=()=>{
        resolve(contextId,'context','');
        voiceReceipt?.check();
        if(adaptiveProject(p!).checkoutGeneration!==generation||checkSession(p!,a,rid).taskRevision!==ctx.taskRevision)stale();
        if(existing())stale();
      };
      const run=transaction(db,()=>{
        const admitted=goals(db,p!,ctx,()=>mapped(p!,contextId)).admit(a);
        reservation='reserved:'+randomUUID();
        db.prepare('INSERT INTO local_receipts VALUES(?,?,?,?,?,?,?)').run(actor,rid,p!,voiceReceipt?.operation??op,reservation,'{}',Date.now());
        return admitted;
      });
      try{await run.read(check)}catch(e){
        if(status(rid)?.hash===reservation)settle(rid,reservation!,'cancelled',{});
        throw e;
      }
      finishGoal=()=>{
        check();
        return run.finish();
      };
    }
    const captured=op==='context.scanApply'?await reader.capture(p!,a,s=>{
      resolve(contextId,'context','');
      if(adaptiveProject(p!).checkoutGeneration!==s.scope.checkoutGeneration)stale();
      scanSource(p!,contextId,s.source.id,s.source.version,s.generation,s.scope.rootIdentity);
    }):undefined;
    let report:Data|undefined,g:Data|undefined;
    const deadline=performance.now()+5000;
    if(linking)await sync(op,p,a);
    if(['lab.read','identity.resolve','catalog.discover','knowledge.search'].includes(op)){
      g=grant(db,p!);
      const dataset=a.dataset??(op==='identity.resolve'?'work':'relay');
      if(op==='lab.read'){
        const ctx=checkSession(p!,a,rid);
        if(ctx.target!=='fixture'||dataset==='relay'&&((['feature','changed'].includes(a.case)&&ctx.reference!=='DEV-284')||
          (a.case==='incident'&&ctx.reference!=='INC-42')||!['feature','changed','incident'].includes(a.case)))missing();
      }
      const variant=a.case==='feature'&&g.variant==='changed'?'changed':a.case;
      const operation=op==='identity.resolve'?'people':op==='knowledge.search'?'search':op==='catalog.discover'?'capabilities':'query';
      const {labQuery}=await import('./lab/index.ts');
      const checkAccess=()=>{
        resolve(contextId,'context','');
        active(p!);
        const current=grant(db,p!);
        if(current.grant_revision!==g!.grant_revision||current.variant!==g!.variant)stale();
      };
      try{report=await labQuery({dataset,case:variant,route:g.route,operation,query:a.query},{deadline,checkAccess})}
      catch(e){
        checkAccess();
        const code=e instanceof Error?e.message:'';
        if(['INVALID_ARGUMENT','UNKNOWN_CASE'].includes(code))fail(400,'Invalid fixture request.');
        if(code==='RESULT_TOO_LARGE')fail(413,'Source exceeded the size limit.',code);
        if(code==='ACCESS_DENIED')fail(403,'Fictional source unavailable.',code);
        if(['SOURCE_TIMEOUT','SCHEMA_CHANGED','PARTIAL_RESULT'].includes(code))fail(503,'Fictional source unavailable.',code);
        fail(503,'Fictional source unavailable.');
      }
    }
    return transaction(db,()=>{
      resolve(contextId,'context','');
      if(p&&!linking)active(p,archived);
      if(linking&&performance.now()>=deadline)stale();
      const duplicate=existing();
      if(duplicate)return duplicate;
      if(report&&g){
        if(performance.now()>=deadline)fail(503,'Fictional source timed out.','SOURCE_TIMEOUT');
        const now=grant(db,p!);
        if(g.grant_revision!==now.grant_revision||g.variant!==now.variant)stale();
        updateCatalog(db,p!,g.grant_revision,report);
        if(op==='lab.read'&&report.dataset==='relay')remember(db,p!,g,report);
        if(op==='lab.read'&&report.dataset==='work')consulted(db,p!,a,g.grant_revision,report);
      }
      if(captured){
        if(adaptiveProject(p!).checkoutGeneration!==captured.checkoutGeneration)stale();
        const {sourceId,version,generation}=captured.snapshot;
        scanSource(p!,contextId,sourceId,version,generation,captured.rootIdentity);
        report=projectContext(db,p!,actor,contextId).refreshLocal(captured.snapshot,captured.checkout);
        db.prepare('INSERT OR IGNORE INTO adaptive_map_roots VALUES(?,?,?,?)').run(p!,mapAuthority(db,p!,actor),sourceId,captured.rootIdentity);
        tracking.record(p!,sourceId,captured.trackingGrant);
      }
      voiceReceipt?.check();
      let result=report??finishGoal?.()??finishForge?.(rid)??internal(op,p!,a,rid);
      // Clients invalidate just the hint. No client needs to know which
      // combination of operations the learner recognized, or the history.
      if(mutation&&p&&rememberStep(db,p,actor,a,op,()=>{
        const info=project(p);
        return !info.lab&&!info.detached&&info.available&&info.authority==='local';
      }))result={...result,privateHintsChanged:true};
      if(p&&['project.archive','project.relink','project.delete','sync.link'].includes(op))clearTracking(p);
      if(Buffer.byteLength(JSON.stringify({version:2,requestId:rid,ok:true,result}))>1048576)
        fail(413,'Result exceeds the maximum size.','RESULT_TOO_LARGE');
      if(mutation){
        const saved=receipt(result,op);
        if(reservation)settle(rid,reservation,hash,saved);
        else db.prepare('INSERT INTO local_receipts VALUES(?,?,?,?,?,?,?)').run(actor,rid,p??null,voiceReceipt?.operation??op,hash,JSON.stringify(saved),Date.now());
        db.prepare('INSERT INTO device_events(project_id,kind,subject,revision,created) VALUES(?,?,?,?,?)').run(
          p??result.projectId??result.id??null,op,result.documentId??a.documentId??result.taskId??a.taskId??null,result.revision??null,Date.now());
      }
      return result;
    });
  }
  // The disposable Mac view is deliberately absent from the ordinary RPC
  // allowlist. A view read cannot be replayed as a stored receipt or printed
  // by the CLI. A project ID is unique to one incarnation of this fixture.
  type Decision={id:string;detail:ResolutionDetail;generation:string;until:number};
  const decisions=new Map<string,Decision>();
  const activeContext=(key:string)=>handles.get(key)?.type==='context'&&handles.get(key)!.expires>performance.now();
  function forgetList(contextId:string,context:Data){
    decisions.delete(contextId);
    delete context.listGeneration;
    delete context.listUntil;
    delete context.review;
  }
  const viewLifetime=(key:string,start:number,duration:number)=>{
    resolve(key,'context','');
    const validForMs=Math.min(duration,Math.floor(handles.get(key)!.expires-start));
    if(performance.now()-start>=Math.min(5000,validForMs))stale();
    return validForMs;
  };

  // Separate confirmation channel. One pending decision per context, bound
  // to the evidence actually presented. Never repeat a possibly sent write.
  async function confirmResolution(q:Data) {
    only(q,'version requestId operation input');
    if(!device||q.version!==2||q.operation!=='team.resolve'||!isRecord(q.input))missing();
    const rid=id(q.requestId);
    only(q.input,'contextId decisionId confirm');
    const {contextId,decisionId,confirm}=q.input;
    const started=performance.now(),context=resolve(contextId,'context','');
    const decision=decisions.get(contextId);
    if(!decision||decision.id!==decisionId||confirm!==true||decision.until<=performance.now())missing();
    decisions.delete(contextId);
    const review=context.review;
    const active=()=>!!review&&context.review===review&&activeContext(contextId)&&
      performance.now()<Math.min(decision.until,context.listUntil,started+5000);
    try{
      await device.resolveCase(decision.detail,decision.generation,rid,active);
      if(active())return {resolved:true};
    }catch{
      // Keep both remote failures and credential material off the client.
    }finally{
      if(context.review===review)forgetList(contextId,context);
    }
    fail(409,'Resolution unconfirmed. Recheck the current holds.','OUTCOME_UNKNOWN');
  }

  async function transient(q:Data) {
    only(q,'version requestId operation projectId input');
    if(q.version!==2||!isRecord(q.input))missing();
    if(q.operation==='research.stage'){
      if(!device||!team?.central)missing();
      only(q.input,'contextId turnId action question scope dataset');
      const projectId=id(q.projectId),contextId=id(q.input.contextId),turnId=id(q.input.turnId);
      id(q.requestId);
      const prior=resolve(turnId,'research',contextId);
      if(prior.fictional)missing();
      const checkAccess=()=>{
        resolve(contextId,'context','');
        if(resolve(turnId,'research',contextId)!==prior)stale();
      };
      if(isStagedResearch(prior)&&prior.projectId!==projectId)missing();
      const {result,next}=await stagedResearch(q.input,projectId,prior as ResearchTurn|StagedResearchTurn,{
        readBoard:()=>device.board(projectId,'list',{},randomUUID(),contextId,false,checkAccess),
        checkPrivate:seed=>verifyResearchBasis(db,actor,seed,()=>eligibleResearchProjects(seed.filter),key=>mapped(key,contextId,true),true),
        searchPrivate:(seed,request)=>followPrivateResearch(db,actor,seed,request,
          ()=>eligibleResearchProjects(seed.filter),key=>mapped(key,contextId,true)),
        checkAccess
      }).catch(error=>{
        if(error?.code==='STALE_REVISION'||error?.code==='NOT_AVAILABLE')handles.delete(turnId);
        throw error;
      });
      checkAccess();
      const remaining=Math.floor(Math.min(handles.get(contextId)!.expires,handles.get(turnId)!.expires)-performance.now());
      if(remaining<1)stale();
      result.validForMs=result.managedView.validForMs=Math.min(result.validForMs,remaining);
      if(q.input.action==='check')return {...result,turnId};
      handles.delete(turnId);
      return next?{...result,turnId:issue('research',contextId,next,5*60_000)}:result;
    }
    if(q.operation==='team.directory'){
      if(!device||q.projectId!==undefined)missing();
      id(q.requestId);
      only(q.input,'contextId');
      const {contextId}=q.input,started=performance.now();
      resolve(contextId,'context','');
      const page=await device.directory(contextId).catch(()=>missing());
      const validForMs=viewLifetime(contextId,started,page.validForMs);
      const {projects,revision,incarnation,policyVersion,visibilityVersion}=page;
      return {projects,revision,validForMs,managedView:{contextId,scopeId:'directory',validForMs,incarnation,policyVersion,visibilityVersion}};
    }
    if(q.operation==='team.list'){
      if(!device)missing();
      only(q.input,'contextId briefTaskId');
      const briefTaskId=q.input.briefTaskId===undefined?undefined:id(q.input.briefTaskId);
      const {contextId}=q.input,projectId=id(q.projectId),rid=id(q.requestId),started=performance.now();
      resolve(contextId,'context','');
      const board=await device.board(projectId,'list',{},rid,contextId).catch(()=>missing());
      if(typeof board.validForMs!=='number'||!Number.isSafeInteger(board.validForMs)||board.validForMs<=0||board.validForMs>5000)missing();
      const onboarding=boardBrief(board,Date.now(),briefTaskId);
      const validForMs=viewLifetime(contextId,started,board.validForMs);
      const {incarnation,policyVersion,visibilityVersion,...content}=board;
      return {...content,...(onboarding&&{onboarding}),validForMs,managedView:{contextId,scopeId:projectId,validForMs,incarnation,policyVersion,visibilityVersion}};
    }
    if(q.operation==='team.resolutionDetail'){
      if(!device||q.projectId!==undefined)missing();
      id(q.requestId);
      only(q.input,'contextId projectId actionId revision generation');
      const {contextId,projectId,actionId,revision,generation}=q.input,started=performance.now();
      const context=resolve(contextId,'context','');
      if(context.listGeneration!==generation||!(started<context.listUntil))missing();
      const review=randomUUID();
      context.review=review;
      decisions.delete(contextId);
      const {detail,managedView}=await device.resolutionDetail(projectId,actionId,revision,generation).catch(()=>missing());
      if(context.review!==review)missing();
      const validForMs=viewLifetime(contextId,started,Math.min(managedView.validForMs,Math.floor(context.listUntil-started)));
      const decisionId=detail.proof?randomUUID():undefined;
      if(decisionId){
        decisions.set(contextId,{id:decisionId,detail,generation,until:started+validForMs});
        setTimeout(()=>{
          if(decisions.get(contextId)?.id===decisionId)decisions.delete(contextId);
        },Math.ceil(started+validForMs-performance.now())).unref();
      }
      return {synthetic:true,detail,decisionId,managedView:{...managedView,contextId,validForMs}};
    }
    if(q.operation==='team.resolutions'){
      if(!device||q.projectId!==undefined)missing();
      id(q.requestId);
      const {contextId,cursor,check}=q.input,started=performance.now();
      only(q.input,'contextId cursor check');
      const context=resolve(contextId,'context','');
      if(!check){decisions.delete(contextId);delete context.review;}
      try{
        const page=await device.resolutions(cursor,check).catch(()=>missing());
        const validForMs=viewLifetime(contextId,started,page.managedView.validForMs);
        if(!check&&!cursor){
          context.listGeneration=page.managedView.generation;
          context.listUntil=started+validForMs;
        }else if(context.listGeneration===page.managedView.generation&&context.listUntil>performance.now()){
          context.listUntil=Math.min(context.listUntil,started+validForMs);
        }else forgetList(contextId,context);
        return {synthetic:true,...page,managedView:{...page.managedView,contextId,validForMs}};
      }catch(error){
        forgetList(contextId,context);
        throw error;
      }
    }
    if(q.operation!=='lab.transientMetric')missing();
    const rid=id(q.requestId),p=id(q.projectId),a=q.input;
    only(a,'contextId workItemId taskId sessionId expectedRevision');
    const started=performance.now(),validForMs=1200;
    const check=()=>{
      resolve(a.contextId,'context','');
      active(p);
      const ctx=checkSession(p,a,rid);
      if(ctx.target!=='fixture'||ctx.kind!=='incident'||ctx.reference!=='INC-42')missing();
      const g=grant(db,p);
      expected(a.expectedRevision,g.grant_revision);
      if(performance.now()-started>=validForMs)stale();
      return g;
    };
    const current=check();
    const {transientMetric}=await import('./lab/transient.ts');
    let metricMs:number;
    try{metricMs=await transientMetric(current.route,check)}
    catch{check();fail(503,'Fictional measurement unavailable.')}
    check();
    return {synthetic:true,metricMs,managedView:{scopeId:p,contextId:a.contextId,generation:a.expectedRevision,
      incarnation:p,policyVersion:'1',visibilityVersion:a.expectedRevision,
      validForMs:viewLifetime(a.contextId,started,validForMs)}};
  }
  function sourceBasis(p:string,scope:Data,rid:string,route:string,selection:Data,request:Data){
    resolve(scope.contextId,'context','');
    active(p);
    const info=project(p);
    if(!info.available||info.detached||info.authority!=='local'||info.lab&&!info.enabled)missing();
    const ctx=checkSession(p,scope,rid);
    const {stamp,paragraph}=providerBasis(db,ctx,route,selection,request);
    return {basis:digest([info,stamp]),paragraph};
  }
  // Installation code can bind a reviewed private delivery without exposing
  // an execution operation, a root path or a customer-supplied view over RPC.
  function selectionFor(input:Data,recover:boolean){
    only(input,'version contextId projectId workItemId taskId sessionId deliveryId'+(recover?'':' expectedTaskRevision expectedRevision proofId'));
    if(team||input.version!==1)missing();
    const contextId=id(input.contextId),p=id(input.projectId),workItemId=id(input.workItemId),
      taskId=id(input.taskId),sessionId=id(input.sessionId),deliveryId=id(input.deliveryId),proofId=recover?undefined:id(input.proofId);
    const {expectedTaskRevision,expectedRevision}=input;
    const scope=Object.freeze([p,workItemId,taskId,sessionId,actor]),args={contextId,workItemId,taskId,sessionId};
    const rid=randomUUID();
    function authorized(){
      resolve(contextId,'context','');
      const local=ownedProject(p),ctx=checkSession(p,args,rid);
      if(ctx.target!=='checkout'||!canUseFiles(p)||ctx.principalId!==actor||ctx.sessionId!==sessionId)missing();
      const root=db.prepare('SELECT identity FROM root_identity WHERE project_id=?').get(p);
      const git=db.prepare('SELECT identity FROM git_identity WHERE project_id=?').get(p);
      if(!root||!git||!registry.operatorCheckoutBound(p))missing();
      const checkoutGeneration=local.checkoutGeneration,checkoutIdentity=String(root.identity),gitIdentity=String(git.identity);
      const authority=digest(['rig.installation.delivery.v1',owner,scope,checkoutGeneration,checkoutIdentity,gitIdentity]);
      return {ctx,authority,checkoutGeneration,checkoutIdentity,gitIdentity,checkoutRoot:registry.get(p).root,localRevision:local.localRevision};
    }
    const {authority,checkoutGeneration,checkoutIdentity,gitIdentity,localRevision}=authorized();
    function recoveryScope(){
      const state=authorized();
      if(state.authority!==authority)stale();
      return Object.freeze({scope,deliveryId,authority,checkoutGeneration,checkoutIdentity,gitIdentity,...(recover&&{checkoutRoot:state.checkoutRoot})});
    }
    function priorReview(pin?:RetainedReview){
      const state=authorized();
      if(!recover||state.authority!==authority)stale();
      const records=delivery(db,p,state.ctx);
      const view=pin===undefined?records.handle('delivery.get',{deliveryId}):records.retainedReview(deliveryId,pin);
      if(!['reviewed','stale'].includes(view.status)||!view.proof||view.proof.reviewedBy!==actor||
        !view.bundle||view.evidenceBlock||view.links?.requirementCurrent!==true||
        view.links?.priorCurrent!==true||view.bundle.designs&&view.links?.designCurrent!==true)missing();
      // Only reconstruct a privately recorded, spent attempt. No actionable
      // status or current review can be derived from this projection.
      return structuredClone({deliveryId,revision:view.revision,proof:{...view.proof,current:false},bundle:view.bundle});
    }
    function currentView(){
      const state=authorized();
      if(recover||state.authority!==authority||state.localRevision!==localRevision)stale();
      expected(expectedTaskRevision,state.ctx.taskRevision);
      const view=delivery(db,p,state.ctx).handle('delivery.get',{deliveryId});
      expected(expectedRevision,view.revision);
      if(!proofId||!matchesOperatorReview(view,actor,proofId))stale();
      return structuredClone(view);
    }
    if(!recover)currentView();
    return Object.freeze({scope,deliveryId,authority,checkoutGeneration,checkoutIdentity,gitIdentity,currentView,recoveryScope,priorReview});
  }
  const bindOperatorDelivery=(input:Data)=>{
    const selection=selectionFor(input,false);
    operatorDeliveries.add(selection);
    return selection;
  };
  const bindOperatorRecovery=(input:Data)=>{
    const {recoveryScope:recover,priorReview}=selectionFor(input,true);
    const inspect=()=>{
      const record=recover();
      if(!record.checkoutRoot)missing();
      return Object.freeze({...record,checkoutRoot:record.checkoutRoot});
    };
    const history=Object.freeze(Object.assign(inspect,{priorReview}));
    operatorRecoveries.add(history);
    return history;
  };
  function bindProviderSource(pin:Data,route:string,routeRevision:string,request:Data){
    only(pin,'version contextId reviewId');
    const {contextId,reviewId}=pin;
    const grant=resolve(reviewId,'source-review',contextId);
    if(pin.version!==1||grant.used||route!==grant.route||grant.routeRevision!==routeRevision)stale();
    grant.used=true;
    return ()=>{
      if(resolve(reviewId,'source-review',contextId)!==grant)stale();
      const current=sourceBasis(grant.p,grant.scope,grant.rid,route,grant.selection,request);
      if(current.basis!==grant.basis)stale();
      return current.paragraph;
    };
  }
  // Resolve a single explicitly attached checkpoint from a live private
  // question. The caller cannot substitute draft bytes, a different question
  // or another task. Recheck on every provider handoff and on return.
  function bindCheckpoint(input:Data,text:string){
    only(input,'contextId turnId checkpointRevision');
    const contextId=id(input.contextId),turnId=id(input.turnId);
    const turn=resolve(turnId,'turn',contextId),attachment=turn.attachment;
    if(!attachment||attachment.question!==digest(text)||attachment.used)stale();
    attachment.used=true;
    const scope=attachment.scope,p=scope.projectId;
    const read=()=>{
      resolve(contextId,'context','');
      if(resolve(turnId,'turn',contextId)!==turn)stale();
      active(p);
      requireOwner();
      const info=project(p),{current,values}=assistantCheckpoint(db,p,scope,actor);
      if(info.authority!=='local'||!info.available||info.detached||info.lab&&!info.enabled||
          digest([scope,current,info])!==turn.focus)stale();
      expected(input.checkpointRevision,current.checkpointRevision);
      if(Object.values(values).some(value=>typeof value!=='string'||sensitiveModelInput(value)))
        fail(400,'Review sensitive text before sharing this checkpoint.');
      return textField(JSON.stringify(values),6000);
    };
    const context=read();
    return {context,recheck(){if(read()!==context)stale()}};
  }
  return Object.assign(dispatch,{bound,transient,confirmResolution,bindCheckpoint,bindProviderSource,bindOperatorDelivery,bindOperatorRecovery,close(){comparisons.clear();direct.interrupt();observations.interrupt();for(const key of activeResearch.keys())stopResearch(key);feed.suspend();tracking.close();revisions.close();forgeMap.close();decisions.clear();folders.close();reader.close();plans.close();device?.close()}});
}
