// Reviewed command routing for the offline inventory. Keep this registry
// independent of both runtime dispatch and generated evidence.
type Mapping = {operations:string[]; boundary:string; effect:string; reconciliation:string};
const bindings=new Map<string,Mapping>();
const local={
  workerReview:['private offline operator','inspect a build or prepare and verify signed evidence without enrolling trust','compare subject, control reports, epoch and signatures before reusing evidence'],
  job:['exclusive private operator and a matching delivery reference','read or coordinate a job under its separate installation and per-step grants','reopen the same attempt and reconcile the durable receipts before continuing'],
  tree:['exclusive disposable Linux boundary and current checkout stamp','inspect or transition one signed checkout journal','preserve the journal and compare the observed tree before any signed recovery'],
  publish:['scoped provider and per-request permission','compare or conditionally submit one reviewed change','read the original operation key and never repeat an uncertain submission'],
  failover:['stopped controlled service and independent durable witness','inspect or conditionally transition a fenced service incarnation','retain both copies and compare their exact position before resuming writes'],
  view:['current client window','change the displayed selection or panel','inspect the current selection or return to its parent'],
  patchCopy:['current private review and explicit export','offer the exact Git patch as a local copy','check the copy against the displayed SHA-256 before using it'],
  journeyRead:['reviewed private loopback or exact operator-pinned origin','perform only the displayed bounded GET sequence without browser credentials','stop on a changed page and review a new route'],
  pageRead:['reviewed loopback URL and one-use local page consent','request one HTML document without cookies or redirects','discard the projection and confirm a fresh read after any change'],
  form:['current client window','edit or review pending input','cancel the form or inspect the unsent values'],
  workCode:['foreground voice session and explicitly selected Code destinations','allow a separate review for each source proposal or correction','end the session or change the route to clear consent'],
  workChat:['foreground voice session and selected chat revision','allow otherwise unanswered questions to be sent as text','close the session or change the route to clear consent'],
  playback:['selected device audio route','start or stop playback or recording','stop the device session and check the visible microphone state'],
  provider:['explicit provider route','request the selected model or change its settings','check the selected route and its current status before resubmission'],
  managed:['authenticated service endpoint','apply endpoint-specific authorization and conditional updates','consult the server state or event receipt before resubmission'],
  device:['local device or CLI service','dispatch the named device command','inspect its reported status and reconcile ambiguous changes'],
  legacyRead:['private device database','read the requested legacy device record','repeat the read with the same project or claim identity'],
  legacyWrite:['private device database','change the selected legacy device record','read the resulting revision before considering another write'],
  sharing:['linked tenant and enrolled device','exchange only enrolled synchronization events','check the device cursor and server receipt'],
  worker:['tenant-scoped job API','apply the named job lifecycle transition','read the current job and its lease before repeating'],
  protocol:['validated RPC envelope','dispatch the explicitly named registered operation','use the operation receipt and current authorized state'],
  value:['current client parser','select a recognized value or display a usage example','inspect the enclosing command']
} as const;
type Local=keyof typeof local;

function group(scope:string, specification:string){
  for(const line of specification.trim().split('\n')){
    const [rawNames,rawTargets]=line.trim().split(' = ');
    if(!rawNames||!rawTargets)throw Error('Invalid reviewed binding: '+line);
    const tokens=rawTargets.split(' ');
    const roles=tokens.filter(t=>t.startsWith('@')).map(t=>t.slice(1) as Local);
    const operations=tokens.filter(t=>!t.startsWith('@'));
    if(roles.some(r=>!Object.hasOwn(local,r)))throw Error('Unknown binding boundary: '+line);
    const descriptions=roles.map(role=>local[role]);
    const entry={operations,
      boundary:[...descriptions.map(d=>d[0]),...(operations.length?['current authority for each operation']:[])].join(' and '),
      effect:[...descriptions.map(d=>d[1]),...operations].join('; '),
      reconciliation:[...descriptions.map(d=>d[2]),...(operations.length?['check the classified postcondition and recovery path for each operation']:[])].join('; ')};
    for(const name of rawNames.split(' ')){
      const key=scope+' '+name;
      if(bindings.has(key))throw Error('Duplicate reviewed binding '+key);
      bindings.set(key,entry);
    }
  }
}
group('Rig for Mac',String.raw`
rig.teamConnection.open rig.teamConnection.close = @view
rig.teamConnection.compare rig.teamConnection.limit = @form
rig.teamConnection.observe = sync.status @managed
rig.team.onboardingBlocked rig.team.onboardingFormat rig.team.onboardingWithheld = @view
rig.team.focusBrief = team.list @managed
rig.team.research.start = @view
rig.team.research.question rig.team.research.dataset = @form
rig.team.research.ask = research.open research.ask research.stage @managed
rig.team.research.widen = research.stage @managed
rig.team.research.end = research.stop research.stage @managed
rig.goal.editChecks rig.goal.resourceFilter = @form
rig.playbook.list = playbook.list
rig.playbook.new rig.playbook.adapt rig.playbook.add rig.playbook.import rig.playbook.reason = @form
rig.playbook.copy = @view
rig.playbook.get rig.playbook.history = playbook.get
rig.playbook.preview = playbook.preview
rig.playbook.save = playbook.save playbook.list
rig.playbook.remove = playbook.remove playbook.list
rig.playbook.start = playbook.start playbook.list
rig.playbook.decide = playbook.decide playbook.list
rig.playbook.stop = playbook.stop playbook.list
rig.goal.saveChecks = goal.open goal.revise goal.list file.list goal.get
rig.goal.findOptions rig.goal.compareMCPNames = goal.options
rig.goal.intakeOpen = goal.open goal.list file.list goal.get
rig.goal.resourcePreview = goal.resourcePreview
rig.goal.resourceSave = goal.resourceSave goal.get goal.list file.list
rig.goal.resourceForget = goal.resourceForget goal.get goal.list file.list
rig.knowledge.open = @view
rig.knowledge.list rig.knowledge.answer = onboarding.list
rig.knowledge.file rig.team.knowledgeAudience = @form
rig.knowledge.preview = onboarding.preview
rig.knowledge.get rig.knowledge.citation = onboarding.get
rig.knowledge.save = onboarding.save
rig.knowledge.withdraw = onboarding.withdraw
rig.knowledge.brief = onboarding.brief
rig.knowledge.adviceReview rig.knowledge.orderReview = onboarding.adviceReview
rig.knowledge.advice = onboarding.advice @provider
rig.knowledge.compareQuestion rig.knowledge.compareSection = @form
rig.knowledge.compareReview = onboarding.compareReview
rig.knowledge.compareSend = onboarding.compare @provider
rig.knowledge.compareResult rig.knowledge.compareCancel rig.knowledge.compareOpen = @view
rig.knowledge.playbook = onboarding.playbook
rig.discovery.open = @view
rig.discovery.decision rig.discovery.location = @form
rig.discovery.list rig.discovery.rank = discovery.list
rig.discovery.scan = discovery.list discovery.scan
rig.discovery.inspect = discovery.inspect
rig.discovery.save = discovery.save
rig.discovery.forget = discovery.forget discovery.list
rig.discovery.lessUseful rig.discovery.useful = discovery.feedback discovery.list
rig.journey.prefix rig.journey.cancelPrefix = @view
rig.journey.open = work.get project.get guide.template.list
rig.journey.end rig.journey.presentation rig.journey.outline rig.journey.eligible = @view
rig.journey.revision rig.journey.promote rig.journey.input rig.journey.url rig.journey.procedure rig.journey.reviewStart rig.journey.consent rig.journey.filter rig.journey.repeat rig.journey.replacement rig.journey.name rig.journey.remove rig.journey.route rig.journey.link rig.journey.outline.review = @form
rig.journey.policy = work.get project.get guide.template.list guide.journeyPolicy
rig.journey.read = work.get project.get guide.template.list guide.journeyPolicy guide.journeyRead @journeyRead
rig.journey.heading rig.journey.outline.heading rig.journey.finish rig.journey.restore rig.journey.reteach rig.journey.fixedRoute rig.journey.confirmPrefix = work.get project.get guide.template.list guide.journeyPolicy
rig.journey.confirmPromotion rig.journey.save = work.get project.get guide.template.list guide.template.save guide.journeyPolicy
rig.journey.confirmRemove = work.get project.get guide.template.list guide.template.remove guide.journeyPolicy
rig.pairing.show = context.pairing
rig.pairing.hide = @view
rig.forge.review = context.forgeReview
rig.forge.read = context.forgeRead
rig.forge.apply = context.forgeApply context.list
rig.context.revisionPreview = context.revisionPreview
rig.context.revisionApply = context.revisionApply context.revisionStatus context.list graph.neighbors file.list
rig.context.revisionStatus = context.revisionStatus
rig.context.revisionStop = context.revisionStop
rig.checkpoint.evidenceSuggestion = @view preference.list work.get
rig.checkpoint.nextStepSuggestion = @view preference.list work.get
rig.checkpoint.dismissNextStep = preference.dismiss preference.list work.get
rig.preferences.nextStepLearning = @form preference.configure
rig.research.directTarget rig.research.fillDirect = @form
rig.research.reviewDirect = research.directReview research.check
rig.research.readDirect = research.directRead research.check
rig.research.clearDirect = @view
rig.research.reviewResources rig.research.listResources = research.resources research.check
rig.research.readResource = research.resourceRead research.check
rig.research.clearResources = @view
rig.research.answer rig.research.shortlist = research.review research.check
rig.research.sendAnswer = @provider research.answer research.check
rig.research.sendSelection = @provider research.select research.check
rig.research.abstention rig.research.synthesis = @view
rig.research.cancel = research.cancel
rig.delivery.chooseRanges rig.delivery.snapshotRoot = @form
rig.delivery.applyRanges = delivery.changeOpen
rig.delivery.reviewTypeRepair = delivery.changeOpen
rig.delivery.reviewRepair = delivery.repairPreview
rig.delivery.sendRepair = @provider delivery.repairSuggest
rig.delivery.recordReview rig.delivery.checkReview = delivery.review delivery.list file.list delivery.get
rig.delivery.patchRehearsal rig.delivery.operatorReference = @view
rig.delivery.runner = delivery.runnerPacket
rig.delivery.runnerHandoff = @form
rig.task.addRelated = project.get task.create inbox.list session.open work.get flow.list document.list
rig.skills.fixture.select = @form
rig.skills.fixture.copy = skill.list skill.teach
rig.skills.fixture.approve = skill.review skill.list
rig.skills.correct = skill.correct skill.list
rig.delivery.runnerReconcile rig.delivery.runnerResume = delivery.runnerReconcile
rig.delivery.runnerSave = delivery.runnerSave
rig.delivery.runnerHistory = delivery.runnerReconcile
rig.delivery.runnerConflict = @form
rig.delivery.runnerInspect = delivery.assessChecks
rig.delivery.runnerReview = delivery.review delivery.list file.list delivery.get
rig.delivery.reversalPreview = delivery.reversalPreview
rig.delivery.reversalReview = delivery.reversalReview
rig.delivery.reversalApply = delivery.reversalApply delivery.get delivery.list file.list file.open
rig.delivery.reversalStatus = delivery.reversalStatus delivery.get delivery.list file.list file.open
rig.delivery.patchForward rig.delivery.patchReverse = delivery.patch
rig.delivery.patchSave = @patchCopy delivery.patch delivery.recoveryPatch
rig.delivery.finishPartial rig.delivery.reversePartial = delivery.recoveryPatch
rig.delivery.checkoutConsent rig.delivery.checkoutRead = delivery.checkoutPreview
rig.delivery.checkoutVerify rig.delivery.readbackVerify = delivery.checkoutVerify
rig.delivery.readbackConsent rig.delivery.readbackRead = delivery.checkoutPreview
rig.delivery.checkoutDismiss = @view
rig.delivery.correlation = @view
rig.delivery.correlate = delivery.correlate
rig.delivery.compareFiles rig.delivery.compareConfirm = delivery.compareFiles
rig.delivery.designList = delivery.designList
rig.delivery.designRead = delivery.designRead
rig.delivery.sendChange = @provider delivery.changeSuggest
rig.voiceWork.panels rig.commands.panels = @view
rig.commands.clear rig.commands.close = assistant.endDrive
rig.commands.submit = assistant.command discovery.list onboarding.brief assistant.commandConfirm assistant.endDrive project.get project.list work.get inbox.list session.open session.resume flow.list document.list assistant.chart file.list file.open file.diff document.get document.getDraft thread.list thread.get suggestion.get
rig.commands.input = @form
rig.workspace.privateCommands rig.commands.review rig.commands.summary rig.commands.detail rig.voiceWork.localCommands = @view
rig.voiceWork.connectedConsent = @workChat
rig.voiceWork.codeConsent = @workCode
rig.voiceWork.panelConsent rig.voiceWork.panelInteraction = @form
rig.panelVoice.destinations = assistant.panelGuide @view
rig.panelVoice rig.panelVoice.finish rig.panelVoice.describe rig.panelPreview.ask = @playback assistant.panelGuide playbook.get delivery.get research.check
rig.panelVoice.disclose = @playback assistant.panelGuide playbook.get delivery.get
rig.panelVoice.highlight = @playback assistant.panelGuide research.check
rig.delivery.changeDisclosure rig.playbook.promptDisclosure = @view
rig.panelPreview.open rig.panelPreview.refresh = @view playbook.get delivery.get research.check
rig.panelPreview.close rig.panelPreview.row = @view
rig.assistant.progressDetails rig.panelVoice.orientation rig.research.highlight rig.research.clearHighlight = @view
rig.panelVoice.stop = @playback
rig.voiceWork.start = @playback @provider assistant.drive discovery.list onboarding.brief assistant.voiceConfirm assistant.endDrive project.get project.list work.get inbox.list session.open session.resume flow.list document.list assistant.chart file.list file.open file.diff document.get document.getDraft thread.list thread.get suggestion.get
rig.voiceWork.end = @playback assistant.endDrive
rig.voiceWork.openProposal = @playback assistant.endDrive project.get delivery.changeOpen delivery.changePreview
rig.workspace.actOnce rig.workspace.guideOnce rig.fixture.replay.confirm = guide.authorize
rig.fixture.replay.service.\(replacement.rawValue) = @form
rig.incident.intake rig.incident.providerHistory rig.incident.trends rig.incident.investigation rig.delivery.githubActions = @view
rig.imported.page = @view work.get project.get guide.template.list
rig.incident.metric.compare rig.incident.metric.target rig.incident.metric.confirm rig.delivery.pullPort = @form
rig.incident.metric.windows rig.incident.metric.clear rig.incident.metric.samples rig.delivery.pullDismiss = @view
rig.incident.log.target rig.incident.log.confirm rig.delivery.readbackKind rig.delivery.actionsPort rig.delivery.branchPort = @form
rig.incident.log.clear rig.incident.log.count rig.delivery.actionsDismiss rig.delivery.branchDismiss = @view
rig.incident.pager.port rig.incident.pager.service rig.incident.pager.incident rig.incident.pager.instance rig.incident.pager.confirm = @form
rig.incident.pager.clear = @view
rig.incident.pager.review = incident.pagerReview
rig.incident.pager.read = incident.pagerRead
rig.incident.log.review = incident.logReview
rig.incident.log.read = incident.logRead
rig.delivery.branchReview = delivery.branchReview
rig.delivery.branchRead = delivery.branchRead
rig.delivery.actionsReview = delivery.actionsReview
rig.delivery.actionsRead = delivery.actionsRead
rig.incident.metric.review = incident.metricReview
rig.incident.metric.read = incident.metricRead
rig.delivery.pullReview = delivery.pullReview
rig.delivery.pullRead = delivery.pullRead
rig.incident.updates = incident.updates
rig.incident.updateDetails rig.incident.updateCitations = @view
rig.incident.refresh = work.get project.get
rig.imported.localPage rig.imported.cancelRead = @view
rig.imported.localAddress rig.imported.reviewRead rig.imported.choosePages rig.imported.reviewPages = @form
rig.imported.usePages rig.imported.highlightMapped rig.imported.verifyMapped = work.get project.get guide.template.list
rig.imported.stopMapped rig.imported.outcome.cancel = @view
rig.imported.outcome.edit rig.imported.outcome.step rig.imported.outcome.page rig.imported.outcome.target rig.imported.outcome.expected rig.imported.outcome.add rig.imported.outcome.remove = @form
rig.imported.outcome.show rig.imported.outcome.verify = work.get project.get guide.template.list
rig.imported.readOnce = @pageRead
rig.imported.recheck = guide.template.list
rig.imported.table.open = work.get project.get guide.template.list
rig.imported.table.teach rig.imported.table.revise rig.imported.table.review rig.imported.correctStep = @form
rig.imported.table.close = @view
rig.imported.table.lookup rig.imported.checkSave = work.get project.get guide.template.list
rig.imported.table.save rig.imported.reteach.save = work.get project.get guide.template.list guide.template.save
rig.imported.reteach = @form
rig.imported.reteach.check rig.imported.reteach.reviewCurrent = work.get project.get guide.template.list
rig.imported.table.remove = work.get project.get guide.template.remove
rig.imported.voice = @view
rig.imported.voice.record rig.imported.voice.finish = @playback work.get project.get guide.template.list
rig.imported.voice.stop = @playback
rig.workspace.askRig rig.workspace.switchReview rig.workspace.workByVoice rig.webGuide.route.\(route.rawValue) = @view
`);
group('incident-updates.js',`
incident-details incident-citations = @view
`);
group('observations.js',`
relay-review = incident.pagerReview incident.metricReview incident.logReview delivery.pullReview delivery.actionsReview delivery.branchReview
relay-read = incident.pagerRead incident.metricRead incident.logRead delivery.pullRead delivery.actionsRead delivery.branchRead
relay-clear = @view
`);
group('Web',`
onboard = @view
discover-tools = @view discovery.list
pairing-show = context.pairing
pairing-hide = @view
forge-review = context.forgeReview
forge-read = context.forgeRead
forge-apply = context.forgeApply context.list
adaptive-context = context.list
adaptive-research = @view
adaptive-delivery = delivery.list
adaptive-goals = goal.list
adaptive-playbooks = playbook.list
adaptive-skills = skill.list
all attach inbox = inbox.list
brief triage send = assistant.route assistant.focus @provider
ask-side = @view
clear workspace assistant harbor checks discuss back-doc body-mode checkpoint docs focus threads filter jump locate less more policy range theme panels recall replay scope guide-help voice-help private-command motion = @view
preview = work.get
append apply = @form
area = @view work.get session.open session.resume project.add work.create task.create
layout pin-panel = home.save
choose = assistant.select
select = task.create session.open session.resume
attach-task jump-task open preview-open preview-attach session-new session-select = session.open session.resume work.get
private-end = assistant.endDrive
close cancel = @view assistant.endDrive
private-run = assistant.command discovery.list onboarding.brief assistant.commandConfirm assistant.endDrive project.get project.list inbox.list preference.list work.get work.list session.open session.resume file.open document.list document.get document.getDraft thread.list thread.get suggestion.get context.list goal.list delivery.list skill.list playbook.list @provider
settings providers = @view @provider
sync-status = sync.status @managed
project = project.add
feature task incident design = project.add work.create task.create
incident-refresh = work.get
related-task = task.create project.list work.list session.open session.resume work.get
directory = @managed
launch-project = home.save
project-open scope-set = project.list inbox.list preference.list work.list
relay = lab.seed
journey = journey.get file.list
engineering engineering-new = assistant.prepare file.list finding.list
engineering-card = assistant.card
engineering-citation = file.open
engineering-start start-reads = investigation.start
engineering-progress read-progress = investigation.get
engineering-cancel cancel-reads = investigation.cancel
engineering-save create-doc = document.create
doc = document.get thread.list
source = @view
seen = work.review
inbound-open = session.resume work.get
inbound-review = goal.get journey.get file.list
inbound-plan = goal.get
history = @view
sessions = work.get
companion tab = @view
metrics = @view
preferences = preference.list @view
knowledge = knowledge.search knowledge.local
open-hit = work.get session.open session.resume document.get document.getDraft thread.list thread.get
mcp = work.get project.get discovery.task @provider @device
plan-reads = assistant.plan
rfc = assistant.preview document.create
prepare = assistant.preview flow.saveDraft
simulate = flow.saveDraft flow.simulate
update-save = flow.saveDraft
keep-checkpoint = work.saveDraft
keep-document = document.saveDraft
checkpoint-draft checkpoint-drafts document-drafts = @view
document-draft = document.getDraft
discard-checkpoint = work.discardDraft
discard-document = document.discardDraft
rebase-checkpoint = work.rebaseDraft
discard = session.resume
save = work.save
save-doc = document.saveDraft document.save
propose = suggestion.prepare
rewrite = suggestion.prepare assistant.reviewSource @provider
inspect = suggestion.get suggestion.decide
private-compare = suggestion.get assistant.command assistant.commandConfirm @form
comment-selected comment = thread.create
reply = thread.reply
resolve = thread.resolve
reopen = thread.reopen
record conversation = @playback @provider assistant.route assistant.focus
listen = @playback @provider
silence = @playback
stop = @device
evidence-forget preference-forget = preference.forget
evidence-style = preference.observe
evidence-keep preference-apply = assistant.keep
preference-configure = preference.configure
preference-dismiss = preference.dismiss
preference-dismiss-next-step = preference.list preference.dismiss work.get
research-direct-review = research.directReview research.check
research-direct-read = research.directRead research.check
research-direct-dismiss research-direct-cancel = @view
research-sources research-discover = research.resources research.check
research-resource-read = research.resourceRead research.check
research-resource-dismiss research-resource-cancel = @view
research-answer = research.review research.check
research-answer-confirm = @provider research.answer research.check
research-review = research.review research.check
research-select = @provider research.select research.check
research-cancel = research.cancel
research-ask = research.open research.ask research.check
research-compare = research.compare
research-compare-stop research-stop = research.stop
research-widen = research.widen research.check
research-team = research.check @managed
research-open-hit = work.get session.open session.resume document.get document.getDraft thread.list thread.get
map-mode impact-open impact-close impact-path intake-open source-add scan-open remove-open = @view
sources = @view context.list
source-preview = context.preview
source-apply = context.apply context.list
source-remove = context.remove context.list
intake-import = trigger.import
intake-inbox = inbox.list
scan-preview = context.scanPreview
scan-apply = context.scanApply context.list
tracking-stop = context.trackStop context.list
revision-open revision-edit = @view
revision-preview = context.revisionPreview
revision-apply = context.revisionApply context.list
revision-status = context.revisionStatus context.list
revision-stop = context.revisionStop context.list
import-open = file.list
import-apply = context.import context.list
graph = context.list graph.neighbors
graph-more graph-direction graph-neighbor-more = graph.neighbors
graph-edge = graph.detail
graph-node = graph.detail graph.neighbors
impact-preview = impact.preview
impact-run = impact.start
impact-more = impact.get impact.preview
impact-cancel = impact.cancel
priority-clear = @view
priority-review = @provider
priority-send = @provider goal.get
priority-preview = @provider goal.get goal.preview
goal-list = goal.list
goal-open goal-refresh = goal.get
goal-options goal-connectors = goal.options
goal-resource-remove goal-resource-dismiss = @view
goal-intake-open = goal.open
goal-resource-read = goal.resourcePreview
goal-resource-save = goal.resourceSave goal.get
goal-resource-forget = goal.resourceForget goal.get
goal-brief-list = file.list
goal-brief = goal.brief file.list
goal-new goal-edit = @form file.list
goal-edit-cancel goal-add-criterion goal-remove-criterion goal-decision-open goal-decision-close goal-stop-prompt goal-stop-cancel goal-report-close = @form
goal-save = goal.open goal.revise
goal-preview = goal.preview
goal-start = goal.start
goal-pause = goal.pause
goal-resume = goal.resume
goal-stop = goal.stop
goal-decide = goal.decide
goal-report goal-design = goal.report
goal-design-dismiss = @form
goal-design-review = @provider
goal-design-send = @provider goal.get goal.report
goal-report-save = document.create
goal-report-open = document.get
skill-list = skill.list
skill-open skill-refresh = skill.get
skill-add-parameter skill-add-step skill-back-procedure skill-correct skill-demonstration skill-edit-cancel skill-new skill-procedure skill-remove-parameter skill-remove-step skill-review-open skill-use-open skill-withdraw-open = @form
skill-review = skill.review
skill-save = skill.teach skill.correct
skill-use = skill.use
skill-withdraw = skill.withdraw
change-start = file.list
change-design-list = delivery.designList
change-design-read = delivery.designRead
change-design-clear = @form
change-focus change-focus-cancel = @form
change-open change-focus-open change-unfocus = delivery.changeOpen
change-model change-type-repair = @provider delivery.changeOpen
change-preview = delivery.changePreview
change-send = @provider delivery.changeOpen delivery.changeSuggest
change-save = delivery.changeSave file.list
change-close change-edit change-cancel-request tap-start tap-close = @form
tap-preview = delivery.tapPreview
tap-save = delivery.tapSave file.list delivery.assessChecks
delivery-list = delivery.list
delivery-open delivery-refresh = delivery.get
delivery-edit-cancel delivery-manifest-close delivery-review-close delivery-review-open delivery-manifest-open = @form
delivery-edit delivery-new = @form file.list
delivery-review delivery-checked-save = delivery.review delivery.get
delivery-checked-open delivery-checked-close = @view
delivery-patch-forward delivery-patch-reverse = delivery.patch
delivery-patch-download = @patchCopy delivery.patch delivery.recoveryPatch
delivery-finish-partial delivery-reverse-partial = delivery.recoveryPatch
delivery-patch-close delivery-compare-close = @view
delivery-git-open delivery-git-confirm delivery-git-readback = delivery.checkoutPreview
delivery-git-recheck = delivery.checkoutVerify
delivery-git-close = @view
delivery-compare-files delivery-compare-confirm = delivery.compareFiles
delivery-save = delivery.prepare delivery.update
delivery-manifest = delivery.manifest
delivery-simulate = delivery.simulate
delivery-checks-open = file.list delivery.list delivery.assessChecks
delivery-assess-checks = delivery.assessChecks
delivery-retest = delivery.manifest file.list delivery.list delivery.assessChecks
delivery-repair-open delivery-repair-preview = delivery.repairPreview
delivery-repair-model = @provider delivery.repairPreview
delivery-repair-send = @provider delivery.repairPreview delivery.repairSuggest
delivery-repair-edit delivery-repair-close = @form
delivery-repair-save = delivery.repairSave delivery.get
prep-mode = file.list delivery.runnerPacket @view
prep-reversal-open = delivery.reversalPreview
prep-reversal-review = delivery.reversalReview delivery.reversalStatus
prep-reversal-apply = delivery.reversalApply delivery.reversalStatus
prep-reversal-status = delivery.reversalStatus
prep-runner = delivery.runnerPacket
prep-runner-reconcile prep-runner-resume prep-runner-pick prep-runner-inspect = delivery.runnerReconcile
prep-runner-conflict = @form
delivery-runner-assess = delivery.runnerReconcile delivery.manifest delivery.assessChecks
prep-runner-save = delivery.runnerSave delivery.get
prep-correlate = delivery.correlate
pane = @view context.list goal.list goal.get skill.list delivery.list playbook.list
`);
group('onboarding.js',`
add edit choose more new = @form
close later done skip playbook cancel replace withdraw = @view
library reload back = onboarding.list onboarding.brief @view
tools = discovery.list
citation inspect open = onboarding.get
answer = onboarding.list @form
brief find next = onboarding.brief
preview = onboarding.preview
save = onboarding.save onboarding.playbook
confirm = onboarding.withdraw
chat prioritize = onboarding.adviceReview
send = onboarding.advice @provider
compare = onboarding.compareReview
measure = onboarding.compare @provider
`);
group('discovery.js',`
choose locations previous next close settings knowledge back summary prepare = @view
keep ignore clear = @form
saved = discovery.list
scan = discovery.list discovery.scan
inspect = discovery.inspect
save = discovery.save discovery.list
feedback less = discovery.feedback discovery.list
forget cancel-decision discard-choices = @view
confirm-forget = discovery.forget discovery.list
`);
group('settings.js',`
answer route speak connect disable disconnect navigate = @provider @form
`);
group('settings.intake.js',`
intake-pair = project.list feed.status @device
`);
group('provider-relay.ts',`
preview = @device
relay-start relay-loopback = @device @provider
`);
group('mcp-gateway.ts',`
pins = @device
gateway-demo gateway-pair = @device @provider
`);
group('settings.html',`
tool-catalog = project.list discovery.list
configuration save discover refresh refresh-observations = @provider
add-provider timeout add-connector add-direct diagnostic-role diagnostic-text diagnostic-context diagnostic-file assist-text dismiss-suggestion apply-suggestion = @form
intake-form = project.list feed.start feed.status @device
intake-refresh = project.list feed.status @device
intake-stop = project.list feed.stop feed.status @device
intake-confirm = project.list feed.start feed.status @device
intake-cancel = @view @device
assist-form ask-assistant diagnostic-form run-diagnostic = @provider
`);
group('Document editor',`
format insert title message comment cancel = @form
post = thread.create thread.reattach
save = document.saveDraft document.save
`);
group('playbooks.js',`
home paste edit review detail archive run decision discard stop remove recheck = @value
load = playbook.list
playbook-history playbook-run = playbook.get
playbook-refresh = playbook.list playbook.get
playbook-clear-input playbook-home playbook-copy playbook-open = @view
playbook-new playbook-edit playbook-import playbook-step playbook-add playbook-up playbook-down playbook-remove-step playbook-cancel playbook-discard playbook-continue playbook-remove = @form
playbook-paste playbook-review = playbook.preview
playbook-save = playbook.save
playbook-remove-confirm = playbook.remove
playbook-start = playbook.start
playbook-record playbook-skip playbook-reopen playbook-stop = playbook.get
playbook-stop-confirm = playbook.get playbook.stop
playbook-decide = playbook.get playbook.decide
`);
group('adaptive-knowledge.js','load = context.list graph.neighbors');
group('adaptive.js','review_checks review_repair review_budget within_window expired future = @value');
group('adaptive-work.js',`
load = goal.list goal.get delivery.list skill.list
review_checks = @value
`);
group('board.js',`
assign handoff withdraw propose promote pattern pattern-promote pattern-withdraw catalog catalog-withdraw = @form
commit = team.assign team.handoff team.propose team.promote team.withdraw team.pattern
team-board reload = team.list research.stage @managed
brief-task = team.list @managed
research-start = @form
widen check = research.stage @managed
research-next research-end = research.stage research.open research.ask research.stop @managed
close = research.stop research.stage @view
back search-detail = @view
`);
group('files.js',`
cancel edit import replace = @form
compare use-merge = @form file.diff
open close-tab = file.open
diff = file.open file.diff
discard = file.discardDraft file.list file.open
save resolve = file.saveDraft file.list
refresh = file.list file.open
folder-allow = folder.grant folder.list folder.revoke
folder-prompt = folder.prompt
folder-list = folder.list
folder-preview = folder.preview file.list file.open
folder-import = folder.import folder.revoke file.list file.open
folder-close = folder.revoke
model-feedback = @form work.get file.open
model-back model-start model-review model-revise model-critique = @form work.get file.open @provider
model-cancel = @form
model-send = @provider work.get file.open assistant.reviewSource file.previewEdit
model-check = @provider work.get file.open assistant.reviewSource
model-apply = @form work.get file.open @provider
`);
group('journey.js',`
reload = journey.get file.list
start restart = journey.start
accept revise = journey.review
submit = journey.submit
prepare = assistant.prepare file.list finding.list
run-sample = @provider assistant.reviewSource
sample = @provider @view
settings dismiss-sample dismiss-suggestion apply-suggestion docs files close = @view
`);
group('Studio',`
/absolute /rig = @value
/help /focus /go /draft-view /close-panel /voice = @view
/quit /q = @view assistant.endDrive
/clear = @view assistant.clear research.stop
/attention /home /unseen /build /page /work /review = inbox.list work.list
/projects = project.list assistant.endDrive
/project = project.list
/new = work.create task.create
/related = project.get task.create work.list session.open work.get flow.list
/task /signals /incident = work.get
/updates = incident.updates
/observe = work.get delivery.get delivery.correlate file.list incident.pagerReview incident.pagerRead incident.metricReview incident.metricRead incident.logReview incident.logRead delivery.pullReview delivery.pullRead delivery.actionsReview delivery.actionsRead delivery.branchReview delivery.branchRead
/open = work.get session.open session.resume assistant.endDrive
/resume = work.get session.resume assistant.endDrive
/stop = assistant.endDrive
/brief = assistant.brief
/ask = assistant.route
/do = assistant.command discovery.list onboarding.brief assistant.commandConfirm assistant.endDrive project.get project.list inbox.list session.open session.resume work.get context.list goal.list skill.list delivery.list playbook.list
/capabilities = assistant.capabilities
/lab = lab.seed
/fence = request.fenceLocal
/pending /unresolved = request.status
/settings /team /model /models /assist = @provider @device
/mcp = work.get project.get discovery.task @provider @device
/sync-status = sync.status @managed
/catalog = catalog.discover
/find = knowledge.search
/who = identity.resolve
/rank = catalog.rank
/rate = catalog.feedback
/read /sources = evidence.read lab.read
/reviewed = work.review
/refresh /drafts /compare = work.get
/checkpoint-drafts = work.get flow.list
/document-drafts = document.get document.getDraft thread.list
/save = work.save
/rebase = work.rebaseDraft
/note /tried /objective /blocker = work.saveDraft
/check = flow.simulate
/try /delay /strategy /message = flow.saveDraft
/design /update = assistant.preview
/confirm = document.create flow.saveDraft
/prepare = assistant.prepare
/plan = assistant.plan
/start = investigation.start
/progress = investigation.get
/cancel = investigation.cancel
/proposal = assistant.card preference.list preference.observe
/save-proposal = document.create
/journey = journey.get journey.start journey.review journey.submit
/preferences = preference.list preference.configure preference.dismiss preference.forget assistant.keep
/blank = document.create
/doc = document.get
/docs = document.list
/add-figure /figure /append /edit = document.saveDraft
/history = document.history
/publish-local = document.save
/discard-edit = document.discardDraft
/comment = thread.create
/reattach = thread.reattach
/thread = thread.get
/resolve = thread.resolve
/reopen = thread.reopen
/reply = thread.reply
/draft-ai = document.get thread.get assistant.reviewSource @provider
/suggest = suggestion.prepare
/inspect = suggestion.get
/accept /reject = suggestion.decide
/adaptive = @view @protocol
/goal = work.get document.create goal.options goal.resourcePreview goal.resourceSave goal.resourceForget goal.get goal.brief goal.open goal.preview goal.revise goal.start goal.stop goal.resume goal.pause goal.decide goal.report
/goals = goal.list
/playbooks = work.get playbook.list
/playbook = work.get playbook.list playbook.get playbook.preview playbook.save playbook.remove playbook.start playbook.decide playbook.stop
/onboard = onboarding.list onboarding.get onboarding.brief onboarding.preview onboarding.save onboarding.playbook onboarding.adviceReview onboarding.advice @provider
/library = onboarding.list onboarding.get onboarding.preview onboarding.withdraw onboarding.compareReview onboarding.compare @provider
/tools = discovery.list discovery.scan discovery.inspect discovery.save discovery.forget discovery.feedback
/git /repos = @value
/pairing = context.list context.pairing
/context-map = context.forgeReview context.forgeRead context.forgeApply context.revisionPreview context.revisionApply context.revisionStatus context.revisionStop context.list context.preview context.apply context.scanPreview context.scanApply context.import context.trackStop context.remove
/graph = graph.detail graph.neighbors
/impact = impact.preview impact.start impact.get impact.cancel
/deliveries = delivery.list
/delivery = @provider @patchCopy work.get delivery.checkoutPreview delivery.checkoutVerify delivery.review delivery.patch delivery.compareFiles delivery.recoveryPatch delivery.runnerPacket delivery.runnerReconcile delivery.runnerSave delivery.correlate delivery.reversalPreview delivery.reversalReview delivery.reversalApply delivery.reversalStatus delivery.designList delivery.designRead delivery.changeOpen delivery.changeSuggest delivery.changePreview delivery.changeSave delivery.tapPreview delivery.tapSave delivery.get delivery.manifest delivery.simulate delivery.assessChecks delivery.repairPreview delivery.repairSuggest delivery.repairSave
/research = @provider research.directReview research.directRead research.resources research.resourceRead research.open research.ask research.widen research.stop research.compare research.review research.cancel research.select research.answer
/proposal-files /files = file.list
/file /file-text = file.open
/file-compare = work.get file.open file.diff
/file-edit /file-save = work.get file.saveDraft file.open
/file-rebase = work.get file.open file.saveDraft
/file-model /file-model-correct = @form work.get file.open @provider
/file-model-check = @form work.get file.open assistant.reviewSource @provider
/file-model-send = @provider work.get file.open assistant.reviewSource file.previewEdit
/file-model-keep = @provider work.get file.open file.saveDraft
/file-model-cancel = @form
/file-discard = file.discardDraft file.open
/file-diff = file.open file.diff
/file-import = file.import file.open
/file-remove = file.remove file.list
/file-replace = file.replace file.open
/folder = folder.prompt folder.revoke
/folder-allow = folder.grant folder.list folder.revoke
/folder-up /folder-list = folder.list
/folder-open = folder.list folder.preview file.list file.open
/folder-import /folder-replace = folder.import folder.revoke file.open
/folder-close = folder.revoke
`);
group('CLI',`
rpc = @protocol
get knowledge list synced = @legacyRead
projects = @legacyRead @legacyWrite @sharing
add approve archive evidence-policy link observe relink resume share = @legacyWrite
sync = @sharing
sync-status = project.list sync.status @managed
lab compare isolation = @device
studio = @view
settings voice = @provider
`);
group('worker-review.ts',`
identify manifest prepare verify = @workerReview
`);
group('build-checkout-operator.ts',`
build = @workerReview
`);
group('delivery-operator.ts',`
close = @job
string = @value
`);
group('storage.ts',`
provision provision.receipt = @job
`);
group('session.ts',`
approve cancel identify open prepare provision provision.receipt reconcile run status = @job
`);
group('effects.ts',`
checkout.create checkout.created checkout.history checkout.position checkout.permit checkout.recover checkout.review apply cleanup finish inspect journal reverse = @tree
publication.compare publication.history publication.review = @publish
`);
group('failover.ts',`
install = @failover
`);
group('failover-authority.ts',`
install = @failover
`);
group('failover-operator.ts',`
execute inspect install interruption pending position prepare = @failover
`);
group('Managed',`
cancel claim heartbeat submit = @worker
runs/submit runs/claim runs/status runs/recover runs/cancel runs/list runs/resume runs/heartbeat runs/fail runs/chunk runs/publish = @worker
reviews/get reviews/decide actions/begin actions/resolve actions/status actions/reserve actions/uncertain actions/receipt = @managed
list = @managed
intake/enroll intake/withdraw intake/deliver intake/status = @managed
work/list work/pattern work/assign work/handoff work/propose work/promote work/withdraw = @managed
project.archived project.registered sync/browse sync/fenceRegistration sync/lifecycle sync/pull sync/push sync/receipt sync/resolutions sync/snapshot sync/open withdraw propose = @managed
catalog organization personal team fact oncall procedure runbook task duration_ms error_count queue_depth = @value
`);
group('Provider',`
ask assist code configure discover media probe rewrite settings speak status transcribe warm /api/media /api/provider-status /api/speak /api/transcribe /api/warm = @provider
/api/mcp = work.get project.get discovery.task @provider @device
/api/intake = project.list feed.status feed.start feed.stop @device
/api/settings /api/configure /api/probe /api/discover /api/assist /api/code /api/ask /api/rewrite = @provider
/api/status /api/stop /report preview rank rate refresh observe cancel = @device
start = feed.start @device
stop = feed.stop @device
/api/workspace = @protocol
string = @value
`);
export function clientBinding(client:string,path:string,name:string){
  const key=path.split('/').at(-1)+' '+name;
  const result=bindings.get(key)??bindings.get(client+' '+name);
  if(!result)throw Error('Unclassified client action '+path+' '+name);
  return {name, ...result, effect:name+' · '+result.effect};
}

// Controls without stable names, keyboard callbacks and state transitions
// share the enclosing component's scope. Each reviewed source file must be
// explicitly assigned a purpose. Runtime permissions still belong to the RPC.
const componentPolicies=[
  ['worker-review.ts build-checkout-operator.ts','Prepare or inspect an inert installation','private operator and pinned source inputs','compare all reviewed artifact identities and signatures'],
  ['delivery-operator.ts session.ts storage.ts','Coordinate a private verification session','exclusive local account and exact reviewed delivery','check the original attempt, journal and witness before continuing'],
  ['effects.ts','Request an exact checkout or publication transition','matching operator selection, approval and current witness','compare the same journal or operation key after an interruption'],
  ['failover-operator.ts failover-session.ts failover-authority.ts','Inspect a stopped controlled service or authorize one transition','fenced database and independent witness','reconcile the signed position with the retained service state'],
  ['KnowledgeLibrary.swift onboarding.js','Review a manual, correction, cited brief or private playbook','private library, current revisions and separate one-time Chat review','reload the library and review the current source before a new decision'],
  ['ToolDiscovery.swift discovery.js','Review locations, connector metadata, saved entries and usefulness','local account, selected locations and explicitly reviewed connector identity','refresh the catalog and inspect changed permissions before saving'],
  ['ForgeMapReview.swift','Compare reviewed Git references and save local service observations','project generation, checkout identity and current operator-paired service bindings','reload the map after a change or an uncertain update'],
  ['GuideJourneyBrowser.swift GuideJourneyView.swift GuideJourneyPage.swift GuideJourneyPolicy.swift GuideJourneySession.swift','Review a static site route or a private procedure','current task, bounded URL selection, one-use review and optional pinned grant','end the session on access loss and review changed steps before explicitly saving'],
  ['mcp-gateway.ts provider-relay.ts private-pipe.ts','Review and pair a local private input pipe','one issuer, bounded destinations, approved reads and a short-lived session','discard a changed review and obtain fresh authorization'],
  ['failover.ts','Reconcile an authorized team service recovery','separately witnessed service state, fencing and current revocations','compare both members to the witness before authorizing a new writer'],
  ['IncidentTrends.swift IncidentReview.swift','Inspect or refresh reported metric windows','current local intake and project revision','refresh the existing intake or reopen the selected item'],
  ['DirectResearch.swift','Review a ticket, pull request or Confluence page','private question and one approved loopback GET for the exact displayed record','clear the excerpt and review a new request'],
  ['ResearchResources.swift','Review configured connectors or read one selected resource','current private search and explicit one-use catalog and read permissions','discard the excerpt and review the current endpoints again'],
  ['SelectedCheckout.swift','Read the reviewed paths and required Git data once','private reviewed patch with current checkout and fresh consent','review paths and Git metadata again for each new comparison'],
  ['IncidentNotifications.swift incident-updates.js','Review unread incidents and source references without acknowledging them','current private project and unexpired evidence','close on scope change, expiry or loss of focus'],
  ['PagerRead.swift PrometheusRead.swift PullReadback.swift BranchReadback.swift observations.js studio-observations.ts','Review an exact query before one local relay observation','selected session, live evidence and one-use destination','open a new review after an error or expiry'],
  ['AdaptiveDelivery.swift RunnerRuntime.swift AdaptiveReversal.swift AdaptiveCoordinatedChange.swift ChangeLineRanges.swift DeliveryCorrelation.swift RolloutDetails.swift evidence-summary.js','Review a private patch and reconcile supplied delivery observations','private task, selected snapshots and explicitly reviewed Code route','check the delivery revision or reconciliation status'],
  ['AdaptiveMap.swift','Explore project sources and review bounded revision observations','authorized snapshots, local source grants, selected loopback bridge and reviewed Chat evidence','recheck source revisions and review excerpts before a new selection'],
  ['AdaptiveSkills.swift adaptive-knowledge.js','Inspect private evidence and reviewed procedures','current actor, authorized source revisions and reviewed loopback Chat, discovery and single-use reads','repeat the scoped search or refresh the skill'],
  ['PrivatePlaybooks.swift playbooks.js studio-playbooks.ts','Set up and review a private playbook','current private project, task session, frozen steps and checked evidence','inspect the latest decisions and explicitly reopen stale steps'],
  ['AdaptiveWorkspace.swift GoalCriteriaEditor.swift adaptive-change.js adaptive-work.js adaptive.js studio-adaptive.ts','Review goals, selected MCP text, context sources, skills and deliveries','selected project, work session, reviewed local resource or provider input','reopen the selected item and reconcile its revision'],
  ['AssistantHome.swift PrivateCommands.swift WorkspaceShell.swift Desktop.swift RigWorkspace.swift Workbench.swift app.js views.js studio.ts','Select work, display evidence or review a scoped command','current device, profile and selected work','read the selected identity and reconcile the receipt before another change'],
  ['EngineeringJourney.swift EngineeringProposal.swift engineering.js journey.js studio-journey.ts','Review an engineering stage or a proposed change','current work session and approved inputs','read stage status and saved draft revision'],
  ['ImportedPageVoice.swift','Orient or highlight a matching step on a saved page','one local recording, current document ticket and reviewed steps','stop recording or replay and inspect the highlighted control'],
  ['GuidePageRead.swift GuidePageReadReview.swift','Review one loopback page and display its offline projection','active private session, exact displayed URL and single-use consent','revoke the read or check the projection before continuing'],
  ['ImportedTableLookupView.swift ImportedLessonOutcome.swift ImportedLessonReplay.swift WebGuideImportedPage.swift WebGuideImportedCanvas.swift WebGuideImportedTeaching.swift WebGuideImportedReview.swift','Inspect a sanitized page, teach a selection or review a replacement step','explicitly selected file or reviewed loopback page in the current private task','reopen the page and verify the saved procedure revision'],
  ['FixtureTeaching.swift NativeGuide.swift','Authorize one visible navigation or revise a saved procedure','active Mac window, attachment and current template','inspect the verified destination or revoke navigation'],
  ['FolderSourceView.swift SourceFiles.swift SourceCodeDraft.swift files.js studio-files.ts','Review a local import, selected text or draft diff','session file and optional folder grant or reviewed model route','compare snapshot and draft revisions'],
  ['LabDiscoveryPanel.swift sources.js','Rank permitted sources or inspect authorized reads','current catalog and source grant','refresh the scoped inventory and run status'],
  ['TeamConnection.swift','Describe the client observation window','one explicit authenticated team status request','close on loss of scope or foreground and check again deliberately'],
  ['ManagedTeamBoard.swift ManagedResearch.swift ResolutionPanel.swift board.js TransientMetric.swift','Read a leased projection or submit an authorized team operation','current tenant, member and source permissions','clear on access loss and reconcile against the service'],
  ['NativeSettings.swift settings.html settings.js adaptive-priority.js','Review provider settings or request a scoped model result','saved route and explicit sample or labels','inspect the active configuration and revision'],
  ['settings.intake.js','Review a subscription or import supplied evidence','current local project and one reviewed request','inspect intake status and refresh the inbox'],
  ['PersonalPresentation.swift preferences.js','Review local presentation and learning choices','current person and selected scope','reload preferences and revision'],
  ['ReviewScreen.swift review.js index.html','Navigate, edit or review a document and its discussions','current document, thread and session revisions','reopen draft or check the document and discussion history'],
  ['AdaptivePanelVoice.swift PanelEvidence.swift PanelSelection.swift PanelOrientation.swift PanelRegionPreview.swift','Describe visible Rig panel roles or acknowledge a local selection','single foreground sheet, current local audio route and explicit panel opt-in','end guidance and reopen from the active view'],
  ['VoiceWorkspace.swift VoiceCodeProposal.swift speech.js voice-service.ts voice-client.ts','Control a local conversation or invoke a selected voice route','opted-in session and current input route','check microphone, cancel and inspect the current receipt'],
  ['reports.js','Inspect selected evidence','authorized project snapshots','refresh the report and its citations'],
  ['studio-terminal.ts cli.ts daemon.ts web.ts','Route a device command or render a result','authenticated local session with operation-specific authority','use the original request ID or reopen the current view'],
  ['pattern-catalog.ts tasks.ts team-access.ts team-intake.ts team-investigation.ts team-runs.ts team-work.ts teams.ts','Validate, project or transition scoped service state','tenant, actor and operation-specific permission','inspect durable state, current grant and event or request ID']
] as const;
export function componentBinding(path:string){
  const name=path.split('/').at(-1)!;
  const candidates=componentPolicies.filter(([names])=>names.split(' ').includes(name));
  if(candidates.length!==1)throw Error('Review the component for '+path);
  const [,intent,authority,recovery]=candidates[0];
  return {intent,authority,recovery,automaticReplay:false};
}
