import {allowed,changes} from './operations.ts';
import {fail} from './contracts.ts';

// This independent inventory deliberately requires a decision when a new
// method enters the wire protocol. A registered method is never a grant.
const classes={
  inspect:'context.pairing guide.journeyPolicy onboarding.list onboarding.get onboarding.brief discovery.list playbook.get playbook.list assistant.focus assistant.panelGuide incident.updates context.revisionStatus goal.list goal.get goal.brief goal.report context.list graph.neighbors graph.detail impact.get skill.list skill.get delivery.list delivery.get delivery.designList delivery.designRead delivery.changeOpen delivery.reversalStatus feed.status file.list file.open file.diff context.get project.list project.get work.list inbox.list session.resume work.get flow.list flow.get assistant.capabilities assistant.brief assistant.chart finding.list preference.list journey.get guide.template.list sync.status events.read request.status document.list document.get document.history document.getDraft thread.list thread.get suggestion.get',
  advisor:'onboarding.compare onboarding.advice research.select research.answer delivery.changeSuggest delivery.repairSuggest',
  preview:'context.forgeReview onboarding.compareReview onboarding.adviceReview onboarding.preview playbook.preview research.review context.preview impact.preview skill.use delivery.manifest delivery.patch delivery.changePreview delivery.tapPreview delivery.assessChecks delivery.repairPreview delivery.simulate delivery.reversalPreview delivery.runnerPacket delivery.runnerReconcile delivery.correlate file.previewEdit project.deletePreview flow.simulate assistant.preview assistant.prepare assistant.card assistant.plan sync.preview',
  grant:'folder.prompt folder.grant folder.revoke guide.authorize',
  filesystem:'discovery.scan folder.list folder.preview context.scanPreview delivery.compareFiles delivery.recoveryPatch delivery.checkoutPreview delivery.checkoutVerify',
  session:'context.revisionStop impact.start impact.cancel research.open research.ask research.widen research.check research.cancel research.stop assistant.reviewSource assistant.drive assistant.command assistant.endDrive assistant.route assistant.clear assistant.select investigation.start investigation.get investigation.cancel feed.start feed.stop',
  source:'context.forgeRead guide.journeyRead discovery.inspect discovery.task incident.pagerReview incident.pagerRead incident.logReview incident.logRead delivery.actionsReview delivery.actionsRead delivery.branchReview delivery.branchRead incident.metricReview incident.metricRead delivery.pullReview delivery.pullRead research.directReview research.directRead research.resources research.resourceRead context.revisionPreview goal.options goal.resourcePreview research.compare identity.resolve knowledge.search knowledge.local catalog.rank catalog.discover evidence.read',
  managed:'research.stage team.pattern team.list team.assign team.handoff team.propose team.promote team.withdraw sync.share sync.recover sync.start sync.lifecycle',
  recovery:'request.fenceLocal',
  commit:'context.forgeApply onboarding.save onboarding.withdraw onboarding.playbook discovery.save discovery.forget discovery.feedback playbook.save playbook.remove playbook.start playbook.stop playbook.decide context.revisionApply goal.open goal.resourceSave goal.resourceForget goal.preview goal.revise goal.start goal.pause goal.resume goal.stop goal.decide trigger.import context.apply context.remove context.refresh context.import context.scanApply context.trackStop skill.teach skill.correct skill.review skill.withdraw delivery.prepare delivery.changeSave delivery.tapSave delivery.runnerSave delivery.repairSave delivery.update delivery.review delivery.reversalReview delivery.reversalApply assistant.voiceConfirm assistant.commandConfirm preference.dismiss preference.forget preference.configure preference.observe assistant.keep journey.start journey.review journey.submit guide.template.save guide.template.remove folder.import file.import file.replace file.remove file.saveDraft file.discardDraft home.save sync.link sync.unlink catalog.feedback lab.seed lab.read lab.access work.create task.create session.open work.saveDraft work.rebaseDraft work.review work.save work.discardDraft flow.saveDraft flow.discardDraft document.create document.saveDraft document.save document.discardDraft thread.create thread.reply thread.resolve thread.reopen thread.reattach suggestion.prepare suggestion.decide project.add project.relink project.archive project.delete knowledge.decide'
};
type Effect=keyof typeof classes;
const requirements:Record<Effect,[string,string,string,string]>={
  inspect:['current access','scoped view','current revision or absence','reopen the current scope'],
  advisor:['single-use private excerpt review','explicitly reviewed Chat, Code or embedding destinations','check attribution and current source revisions','review again before another model request'],
  preview:['current access and input scope','private preview','compare inputs and digest','regenerate after a change'],
  grant:['explicit scoped request','ephemeral device grant','check scope and expiration','revoke or request a fresh grant'],
  filesystem:['pinned local grant','device only','revalidate file identities','obtain a new preview'],
  session:['current session','bounded session state','check active selection or run status','cancel or resume by identity'],
  source:['eligible source and scope','source projection','check provenance and freshness','refresh authorized sources'],
  managed:['current managed authority','approved shared fields','read authorized server state','reconcile by event or request ID'],
  recovery:['original principal and request','local receipt','inspect terminal receipt','query status before proceeding'],
  commit:['validated operation and scope','local transaction','verify receipt and resulting revision','request.status with original ID']
};
export const documentOps=new Set('document.list document.get document.history document.getDraft document.create document.saveDraft document.save document.discardDraft thread.list thread.get thread.create thread.reply thread.resolve thread.reopen thread.reattach suggestion.prepare suggestion.get suggestion.decide'.split(' '));
export const reads=new Set('onboarding.brief discovery.list playbook.list work.get assistant.route assistant.brief assistant.chart file.list file.open file.diff file.previewEdit document.list document.get document.getDraft thread.list thread.get suggestion.get journey.get goal.list goal.get goal.options goal.brief assistant.prepare assistant.card graph.neighbors impact.preview research.cancel research.stop research.check goal.report research.open research.ask research.widen delivery.list delivery.get delivery.changeOpen delivery.changePreview investigation.get finding.list flow.list context.list feed.status skill.list skill.get knowledge.local guide.template.list'.split(' '));
export const reviewed=new Set('playbook.start playbook.decide playbook.stop voice.newProject voice.newTask voice.routeChange investigation.start file.import file.saveDraft document.create document.saveDraft thread.create thread.reply suggestion.prepare suggestion.decide document.save work.saveDraft work.save goal.preview goal.open goal.start goal.pause goal.resume goal.revise goal.stop goal.decide context.trackStop delivery.review delivery.changeSave'.split(' '));
export function inventory(fields=allowed,mutations=changes){
  const entries=new Map<string,Effect>();
  for(const [kind,ops] of Object.entries(classes))for(const name of ops.split(' ')){
    if(entries.has(name)||(!Object.hasOwn(fields,name)&&!documentOps.has(name))||(kind==='commit')!==mutations.has(name))
      throw Error('Action classification disagrees with the protocol for '+name);
    entries.set(name,kind as Effect);
  }
  for(const name of [...Object.keys(fields),...documentOps,...mutations,...reads,...reviewed]){
    if(name==='voice.newProject'||name==='voice.newTask'||name==='voice.routeChange')continue;
    if(!entries.has(name)||reads.has(name)&&(mutations.has(name)||reviewed.has(name)))throw Error('Unclassified action '+name);
  }
  return [...entries].sort(([a],[b])=>a.localeCompare(b)).map(([operation,effect])=>{
    const [authority,boundary,postcondition,recovery]=requirements[effect];
    return {operation,effect,authority,boundary,postcondition,recovery,
      scope:documentOps.has(operation)||fields[operation]?.includes('sessionId')?'task session':'operation-specific',
      assistant:reviewed.has(operation)?'review':reads.has(operation)?'read':'manual',automaticRetry:false};
  });
}
export const capabilities=inventory();
const known=new Set(capabilities.map(c=>c.operation));
export function classify(operation:string){
  if(!known.has(operation))fail(400,'Unknown operation.');
  return documentOps.has(operation);
}
