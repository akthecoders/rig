// RPC v2. One allowlist for the daemon, loopback web transport and Studio.
const scope='workItemId taskId sessionId ';
const edit=scope+'expectedTaskRevision ';
const change=edit+'fileIds requirementFileId instruction design focus';
const tap=edit+'deliveryId expectedRevision policy evidenceFileIds previousDeliveryId selection raw';
const repairBasis=edit+'deliveryId expectedRevision policy evidenceFileIds receiptId assessmentDigest runner';
const repair=repairBasis+' text';
const runner=edit+'deliveryId expectedRevision policy packetDigest attempt observations evidenceFileIds checkpointFileId record handoff handoffText';
const goal=scope+'goalId expectedRevision';
const impact='nodeId generation direction depth change baseline candidate environment limit cursor';
export const adaptiveFields:Record<string,string>={
  'playbook.list':scope,'playbook.get':scope+'runId','playbook.preview':scope+'definition',
  'playbook.save':edit+'templateId expectedRevision definition','playbook.remove':edit+'templateId expectedRevision',
  'playbook.start':edit+'templateId expectedRevision','playbook.stop':edit+'runId expectedRevision reviewToken',
  'playbook.decide':edit+'runId expectedRevision reviewToken stepId decision reason goalId',
  'goal.list':scope,'goal.get':scope+'goalId','goal.brief':scope+'fileId','goal.open':edit+'outcome criteria budget brief intakeBasis',
  'goal.resourcePreview':goal+' reviewToken resourceToken resourceFilter readMethod',
  'goal.resourceSave':goal+' reviewToken expectedTaskRevision previewId previewDigest',
  'goal.resourceForget':goal+' reviewToken expectedTaskRevision resourceId resourceRevision',
  'goal.options':goal+' reviewToken connectorToken resourceFilter','goal.report':goal+' format advice','goal.revise':goal+' outcome criteria brief reviewToken','goal.preview':goal+' proposal','goal.start':goal+' previewId',
  'goal.decide':goal+' criterionId verdict reason reviewToken','goal.pause':goal,'goal.resume':goal,'goal.stop':goal,
  'trigger.import':'event','context.list':'generation','context.preview':'kind name reference scope generation','context.apply':'previewId generation',
  'context.refresh':'sourceId version generation revision files entities relations gaps expiresAt remote deployment',
  'context.remove':'sourceId version generation',
  'context.scanPreview':'sourceId version generation root','context.scanApply':'previewId files track',
  'context.pairing':'generation workItemId taskId sessionId',
  'context.forgeReview':'generation','context.forgeRead':'reviewId','context.forgeApply':'previewId',
  'context.revisionPreview':'sourceId version generation repositorySourceId port ref service environment watch',
  'context.revisionApply':'previewId','context.revisionStatus':'','context.revisionStop':'watchId',
  'context.trackStop':'sourceId version generation trackingId',
  'context.import':scope+'sourceId version generation fileIds',
  'graph.neighbors':'nodeId generation direction kind environment limit cursor','graph.detail':'nodeId edgeId generation',
  'impact.preview':impact,'impact.start':impact,'impact.get':'runId generation cursor','impact.cancel':'runId generation',
  'research.directReview':'turnId target','research.directRead':'turnId directToken',
  'research.resources':'turnId connectorToken resourceFilter','research.resourceRead':'turnId resourceToken resourceFilter readMethod',
  'research.compare':'question dataset','research.open':'question mode','research.ask':'turnId question mode','research.widen':'turnId','research.check':'turnId','research.review':'turnId purpose','research.cancel':'turnId previewId','research.answer':'turnId previewId previewDigest','research.select':'turnId previewId previewDigest','research.stop':'turnId',
  'skill.list':scope,'skill.get':scope+'skillId','skill.teach':edit+'lesson demonstration',
  'skill.correct':edit+'skillId expectedRevision lesson reason','skill.review':edit+'skillId expectedRevision reviewDigest cases',
  'skill.use':edit+'skillId revision input','skill.withdraw':edit+'skillId expectedRevision',
  'delivery.designList':scope,'delivery.designRead':scope+'documentId documentRevision',
  'delivery.list':scope,'delivery.get':scope+'deliveryId',
  'delivery.changeOpen':change+' repairKey routeRevision',
  'delivery.changeSuggest':change+' basis repairKey routeRevision sendKey',
  'delivery.changePreview':change+' basis edits proposal repairKey',
  'delivery.changeSave':change+' basis edits previewDigest',
  'delivery.tapPreview':tap,'delivery.tapSave':tap+' previewDigest',
  'delivery.prepare':edit+'fileIds draftPins snapshotRoot repository base head plan critique pr',
  'delivery.update':edit+'deliveryId expectedRevision plan critique pr ciFileId policyFileId releaseFileId metricFileIds',
  'delivery.manifest':edit+'deliveryId expectedRevision policy',
  'delivery.assessChecks':edit+'deliveryId expectedRevision policy evidenceFileIds previousDeliveryId',
  'delivery.repairSuggest':repairBasis+' routeRevision sendKey',
  'delivery.repairPreview':repair+' routeRevision','delivery.repairSave':repair+' previewDigest',
  'delivery.simulate':edit+'deliveryId expectedRevision policy manifestDigest receipts repairAttempts',
  'delivery.review':edit+'deliveryId expectedRevision reviewDigest checkReview',
  'delivery.recoveryPatch':edit+'deliveryId expectedRevision proofId comparisonId direction confirmId previewDigest',
  'delivery.compareFiles':edit+'deliveryId expectedRevision proofId consentId',
  'delivery.patch':edit+'deliveryId expectedRevision proofId direction previewDigest',
  'delivery.checkoutPreview':edit+'deliveryId expectedRevision grantId files proofId selection consentId readGit',
  'delivery.checkoutVerify':edit+'deliveryId expectedRevision grantId files previewDigest proofId selection verifyId readGit',
  'delivery.reversalPreview':edit+'deliveryId expectedRevision',
  'delivery.reversalReview':edit+'deliveryId expectedRevision previewDigest',
  'delivery.reversalApply':edit+'deliveryId expectedRevision reviewId',
  'delivery.reversalStatus':scope+'deliveryId reviewId',
  'delivery.runnerPacket':edit+'deliveryId expectedRevision policy evidenceFileIds',
  'delivery.runnerReconcile':runner,'delivery.runnerSave':runner+' checkpointDigest conflictDigest',
  'delivery.correlate':edit+'deliveryId expectedRevision branchPolicyFileId pipelineFileId releaseFileId metricFileIds forgeFileId forgeLedgerFileId'
};
export const adaptiveChanges=new Set([
  'playbook.save','playbook.remove','playbook.start','playbook.stop','playbook.decide',
  'goal.resourceSave','goal.resourceForget','goal.open','goal.preview','goal.revise','goal.start','goal.pause','goal.resume','goal.stop','goal.decide',
  'trigger.import','context.apply','context.remove','context.refresh','context.import','context.scanApply','context.trackStop','context.revisionApply','context.forgeApply',
  'skill.teach','skill.correct','skill.review','skill.withdraw',
  'delivery.prepare','delivery.changeSave','delivery.tapSave','delivery.runnerSave','delivery.repairSave','delivery.update','delivery.review','delivery.reversalReview','delivery.reversalApply'
]);
export const adaptiveCapabilities=['playbooks.v1','adaptiveGoals.v1','goalOptions.v1','goalResources.v1','projectContext.v1','revisionMonitor.v1','research.v1','skills.v1','delivery.v1'];
