import {adaptiveChanges,adaptiveFields} from './adaptive-operations.ts';
// The client and daemon must agree which long-running reads are safe to
// interrupt on disconnect. Write receipts keep their own recovery protocol.
export function cancellableTimeout(operation:string,input?:{report?:unknown}){
  switch(operation){
    case 'sync.status':return input?.report==='recovery'?8500:undefined;
    case 'guide.journeyRead':return 8800;
    case 'discovery.task':return 16000;
    case 'incident.updates':return 4600;
    case 'incident.metricReview':case 'incident.metricRead':case 'delivery.pullReview':case 'delivery.pullRead':
    case 'delivery.branchReview':case 'delivery.branchRead':
    case 'incident.pagerReview':case 'incident.pagerRead':
    case 'incident.logReview':case 'incident.logRead':case 'delivery.actionsReview':case 'delivery.actionsRead':return 8500;
    case 'delivery.changeSuggest':case 'delivery.repairSuggest':return 68_000;
    case 'onboarding.compare':case 'onboarding.advice':case 'discovery.inspect':case 'assistant.drive':case 'research.select':case 'research.answer':
    case 'research.resources':case 'research.resourceRead':case 'research.directReview':case 'research.directRead':
    case 'goal.options':case 'goal.resourcePreview':case 'context.revisionPreview':case 'context.forgeRead':case 'delivery.changePreview':return 62_000;
  }
}
// Shared by the socket client and daemon. Unknown operations are never writes.
export const changes=new Set([...adaptiveChanges,'onboarding.save','onboarding.withdraw','onboarding.playbook','discovery.save','discovery.forget','discovery.feedback','assistant.voiceConfirm','assistant.commandConfirm',
  'preference.dismiss','preference.forget','preference.configure','preference.observe','assistant.keep',
  'journey.start','journey.review','journey.submit','guide.template.save','guide.template.remove','folder.import','file.import','file.replace','file.remove','file.saveDraft','file.discardDraft',
  'home.save','sync.link','sync.unlink','catalog.feedback','lab.seed','lab.read','lab.access','work.create','task.create','session.open','work.saveDraft','work.rebaseDraft','work.review','work.save','work.discardDraft',
  'flow.saveDraft','flow.discardDraft','document.create','document.saveDraft','document.save','document.discardDraft',
  'thread.create','thread.reply','thread.resolve','thread.reopen','thread.reattach','suggestion.prepare','suggestion.decide',
  'project.add','project.relink','project.archive','project.delete','knowledge.decide'
]);
export function localOnly(op:string){return op==='assistant.commandConfirm'||op==='assistant.voiceConfirm'||adaptiveChanges.has(op)||changes.has(op)&&/^(?:sync\.(?:link|unlink)$|assistant\.keep$|(?:onboarding|discovery|journey|guide|folder|preference|file|home|work|flow|thread|document|suggestion)\.)/.test(op)}
export const scope='workItemId taskId sessionId';
const pullSelection=scope+' deliveryId expectedRevision expectedTaskRevision proofId branchPolicyFileId pipelineFileId';
export const onboardingFields:Record<string,string>={
  'onboarding.compareReview':'sourceId revision sectionId query','onboarding.compare':'sourceId revision sectionId query previewId',
  'onboarding.adviceReview':'query basis purpose','onboarding.advice':'query basis purpose previewId',
  'onboarding.list':'','onboarding.get':'sourceId revision','onboarding.preview':'entry',
  'onboarding.save':'entry review reviewedFactIds','onboarding.withdraw':'sourceId expectedRevision','onboarding.brief':'query',
  'onboarding.playbook':scope+' expectedTaskRevision query basis definition',
  'discovery.list':'query','discovery.scan':'locations','discovery.inspect':'review id',
  'discovery.save':'review decisions','discovery.forget':'basis id stamp','discovery.feedback':'basis id stamp useful'
};
export const allowed:Record<string,string>={...adaptiveFields,...onboardingFields,
  'discovery.task':scope+' sources revision pin remaining bytes count',
  'delivery.branchReview':pullSelection+' port','delivery.branchRead':pullSelection+' branchToken',
  'delivery.actionsReview':pullSelection+' port','delivery.actionsRead':pullSelection+' actionsToken',
  'incident.pagerReview':scope+' basis target','incident.pagerRead':scope+' basis pagerToken',
  'incident.logReview':scope+' basis target','incident.logRead':scope+' basis logToken',
  'delivery.pullReview':pullSelection+' port','delivery.pullRead':pullSelection+' pullToken',
  'incident.updates':'','incident.metricReview':scope+' basis target compareWindows','incident.metricRead':scope+' basis metricToken',
  'feed.status':'','feed.start':'config checkoutGeneration expectedRevision','feed.stop':'',
  'folder.prompt':scope,'folder.grant':scope+' consentId','folder.revoke':scope+' grantId',
  'folder.list':scope+' grantId directoryId','folder.preview':scope+' grantId entryId',
  'folder.import':scope+' grantId previewId version kind fileId expectedRevision baseDigest',
  'file.list':scope,'file.open':scope+' fileId','file.previewEdit':scope+' fileId baseDigest expectedRevision text','file.diff':scope+' fileId','file.import':scope+' name kind text',
  'file.replace':scope+' fileId baseDigest expectedRevision text','file.remove':scope+' fileId baseDigest expectedRevision',
  'file.saveDraft':scope+' fileId baseDigest expectedRevision expectedTaskRevision text rebase',
  'file.discardDraft':scope+' fileId baseDigest expectedRevision',
  'home.save':'expectedRevision preferred mode panels','context.get':'','project.list':'','project.get':'','project.add':'root name','project.archive':'expectedRevision authority',
  'project.relink':'root expectedRevision checkoutGeneration','project.deletePreview':'','project.delete':'previewId previewDigest',
  'lab.seed':'route','lab.access':'enabled expectedRevision','lab.read':scope+' dataset case',
  'work.list':'cursor limit','inbox.list':'cursor limit state','work.create':'title kind reference',
  'task.create':'workItemId expectedRevision objective target relatedTo','session.open':scope,'session.resume':scope,'work.get':scope,
  'work.saveDraft':scope+' draftId baseRevision expectedRevision patch',
  'work.review':scope+' reviewToken',
  'work.rebaseDraft':scope+' draftId draftRevision expectedRevision prefer',
  'work.save':scope+' expectedRevision draftId draftRevision','work.discardDraft':scope+' draftId draftRevision',
  'flow.list':scope,'flow.get':scope+' draftId','flow.simulate':scope+' draftId draftRevision',
  'flow.saveDraft':scope+' draftId kind expectedRevision expectedTaskRevision payload previewId previewDigest',
  'flow.discardDraft':scope+' draftId expectedRevision expectedTaskRevision',
  'assistant.reviewSource':scope+' selection route routeRevision request',
  'assistant.panelGuide':'revision page intent controls focus projectRevision checkoutGeneration observationId targetPage evidence position expanded',
  'assistant.drive':'stream revision text focus panel workspace screen workChatApproval workCodeApproval','assistant.endDrive':'stream',
  'assistant.voiceConfirm':'stream revision permit focus panel workspace screen workChatApproval workCodeApproval',
  'assistant.capabilities':'', 'assistant.command':'stream text focus panel workspace screen', 'assistant.commandConfirm':'stream permit focus panel workspace screen',
  'assistant.route':'text previousTurnId focus surface panel','assistant.clear':'','assistant.select':'turnId workItemId taskId',
  'assistant.chart':scope,'assistant.focus':scope+' turnId',
  'assistant.preview':scope+' purpose expectedTaskRevision draftId draftRevision',
  'finding.list':scope,
  'assistant.prepare':scope+' expectedTaskRevision purpose fileIds transport findingId serviceSet','assistant.card':scope+' investigationId',
  'assistant.plan':scope+' branches','investigation.start':scope+' planId planDigest','investigation.get':scope+' investigationId',
  'investigation.cancel':scope+' investigationId','assistant.brief':'','identity.resolve':'query dataset','knowledge.search':'dataset query',
  'knowledge.local':'query',
  'catalog.feedback':'catalogVersion capability helpful','catalog.rank':'query','catalog.discover':'dataset','evidence.read':'evidenceId routeId','knowledge.decide':'expectedRevision claim version decision note',
  'preference.list':'','preference.dismiss':'expectedRevision nextStepId','preference.forget':'expectedRevision what',
  'preference.configure':'expectedRevision learning schedule patternLearning nextStepLearning',
  'preference.observe':scope+' expectedRevision expectedTaskRevision style',
  'assistant.keep':scope+' expectedRevision expectedTaskRevision style',
  'team.pattern':'expectedView expectedRevision patternId level teamId decision',
  'research.stage':'turnId action question scope dataset',
  'team.list':'briefTaskId','team.assign':'expectedView expectedRevision title kind teamId ownerId intakeRef',
  'team.handoff':'expectedView expectedRevision taskId teamId ownerId intakeRef',
  'team.propose':'expectedView expectedRevision taskId kind title text sourceId sourceRevision replaces audience',
  'team.promote':'expectedView expectedRevision knowledgeId audienceReview','team.withdraw':'expectedView expectedRevision sourceId',
  'journey.get':scope,'journey.start':scope+' kind expectedTaskRevision ticketFileId expectedRevision',
  'journey.submit':scope+' stage text expectedRevision fileIds investigationId verdict',
  'journey.review':scope+' expectedRevision decision stage reviewToken note',
  'guide.journeyPolicy':scope,'guide.journeyRead':scope+' grantId origin path',
  'guide.template.list':scope+' kind',
  'guide.template.save':scope+' kind expectedTaskRevision name steps templateId expectedRevision',
  'guide.template.remove':scope+' kind expectedTaskRevision templateId expectedRevision',
  'guide.authorize':scope+' expectedTaskRevision windowId grantId generation mode target replay',
  'sync.link':'root name expectedRevision checkoutGeneration sharedRevision','sync.unlink':'expectedRevision checkoutGeneration',
  'sync.preview':'expectedRevision shareLabel offline','sync.share':'previewId','sync.status':'report limitMs',
  'sync.recover':'eventId cancel','sync.start':'','sync.lifecycle':'',
  'events.read':'after limit','request.status':'originalRequestId','request.fenceLocal':'originalRequestId originalOperation generation deviceId'
};
export function receipt(result:Record<string,any>,operation?:string){
  if(operation==='delivery.runnerSave'&&result.version===1&&result.status==='saved'&&
      typeof result.fileId==='string'&&typeof result.deliveryId==='string'&&
      typeof result.checkpointDigest==='string'&&/^[0-9a-f]{64}$/.test(result.checkpointDigest)){
    const {fileId,deliveryId,checkpointDigest}=result;
    return {version:1,status:'saved',fileId,deliveryId,checkpointDigest};
  }
  if(operation==='delivery.changeSave'&&result.version===1&&result.status==='saved'&&
      Array.isArray(result.files)&&result.files.length>0&&result.files.length<=6)
    return {version:1,status:'saved',files:result.files.map(({fileId,revision})=>({fileId,revision}))};
  return Object.fromEntries(Object.entries(result).filter(([k,v])=>/^(id|revision|archived|deleted|decision|[a-zA-Z]+(Id|Revision))$/.test(k)&&['boolean','string','number'].includes(typeof v)));
}
