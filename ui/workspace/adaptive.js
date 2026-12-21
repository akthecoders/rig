import {esc} from './views.js';
import {rolloutSummary,runtimeSummary} from './evidence-summary.js';
import {mountObservation,relayScopeMessage} from './observations.js';
import {ic} from './art.js';
import {knowledgeView,knowledgeAction,directFields,directRemaining,forgeRemaining,DirectFormError,pairingPanel} from './adaptive-knowledge.js';
import {workView,workAction,gitView,deliveryPaths} from './adaptive-work.js';
import {playbookView,playbookAction,bindPlaybooks} from './playbooks.js';

const navigation={
  context:['Project knowledge','stack'],research:['Research','search'],goals:['Goals','list'],playbooks:['Playbooks','list'],
  skills:['Private skills','spark'],delivery:['Delivery review','review']
};
const tool={
  esc,
  btn:(action,text,{id='',primary=false,selected,disabled=false}={})=>
    `<button type="button" class="ad-button${primary?' ad-primary':''}" data-ad-action="${action}" data-id="${esc(id)}"
      ${selected===undefined?'':`aria-pressed="${!!selected}"`} ${disabled?'disabled':''}>${esc(text)}</button>`,
  field:(name,label,value='',properties='')=>
    `<label>${esc(label)}<input name="${name}" value="${esc(value)}" ${properties}></label>`,
  area:(name,label,value='',properties='')=>
    `<label>${esc(label)}<textarea name="${name}" rows="3" ${properties}>${esc(value)}</textarea></label>`,
  select:(name,label,choices,current='')=>
    `<label>${esc(label)}<select name="${name}">${choices.map(([value,text])=>
      `<option value="${esc(value)}" ${value===current?'selected':''}>${esc(text)}</option>`).join('')}</select></label>`,
  submit:label=>`<button type="submit" class="ad-button ad-primary">${esc(label)}</button>`,
  lineList:items=>items?.length?`<ul>${items.map(item=>`<li>${esc(item)}</li>`).join('')}</ul>`:'',
  json:value=>JSON.stringify(value,null,2),
  parse:(value,label)=>{
    try{return JSON.parse(value)}catch{throw Error('Enter valid JSON for '+label+'.')}
  },
  lines:value=>String(value??'').split(/\r?\n/).map(value=>value.trim()).filter(Boolean)
};

const phrase=value=>String(value??'').replaceAll('_',' ');
const defaultRunnerPolicy={toolchain:'node',checks:['unit'],withheld:['negative-case'],maxSteps:3,maxSeconds:60,maxOutputBytes:8192};
const privateLeaseMs=5000;
const pairingUnavailable='Pairing IDs are unavailable. Refresh project context and check the selected project and task.';

function revisionView(s){
  const sources=s.list?.sources??[],comparisons=s.list?.revisionComparisons??[];
  const repositories=sources.filter(source=>source.checkout);
  if(!repositories.length&&!comparisons.length)return '';
  const names=new Map(sources.map(source=>[source.id,source.name]));
  return `<details class="ad-section ad-card" open><summary>Source revisions</summary>
    ${repositories.map(({name,checkout})=>`<p class="ad-wrap"><strong>${esc(name)}</strong>
      · local HEAD · ${esc(checkout.branch===null?'Detached':checkout.branch||'Branch unknown')} · <code>${esc(checkout.commit??'Commit unknown')}</code></p>`).join('')}
    ${comparisons.map(row=>`<div class="ad-card">
      <strong>${esc(names.get(row.repositorySourceId))} · ${row.kind==='deployment'?'Reported deployment':'Reported remote ref'}</strong>
      <div class="ad-row">
        <span class="ad-status">Commit · ${esc(phrase(row.status??'unknown'))}</span>
        ${row.kind==='remote_ref'?`<span class="ad-status">Branch name · ${esc(phrase(row.branchStatus??'unknown'))}</span>`:''}
      </div>
      <p class="ad-wrap">${esc(row.reported.service??row.reported.ref??'Unknown ref')}${row.reported.environment?' · '+esc(row.reported.environment):''} ·
        <code>${esc(row.reported.commit??'Commit unknown')}</code></p>
      ${row.reported.artifact?`<small class="ad-wrap">${esc(row.reported.deploymentId)} · ${esc(row.reported.artifact)}</small>`:''}
    </div>`).join('')}</details>`;
}

function evidenceInput(form){
  const {branchPolicyFileId,pipelineFileId,releaseFileId,forgeFileId,forgeLedgerFileId}=Object.fromEntries(form);
  return {branchPolicyFileId,pipelineFileId,releaseFileId:releaseFileId||undefined,
    forgeFileId:forgeFileId||undefined,forgeLedgerFileId:forgeLedgerFileId||undefined,metricFileIds:form.getAll('metricFileIds')};
}

// File IDs survive a replacement. Match the citations to the picker snapshot,
// including a draft create/discard cycle, before showing any comparison.
function matchesEvidence(record,files,options,result){
  const {bundle}=record,anchor=bundle.files?.[0],grant=anchor?.source;
  const parts=grant?.evidenceId?.split(':');
  const citations=result?.citations;
  if(!citations||![2,3].includes(result.schemaVersion)||result.verification!=='supplied_snapshots_only'||
    result.executionAllowed!==false||result.applicationAllowed!==false||!Array.isArray(result.effects)||result.effects.length||
    result.forge?.submissionAllowed!==false||result.forge.retryAllowed!==undefined&&result.forge.retryAllowed!==false||
    result.deliveryId!==record.deliveryId||result.revision!==record.revision||!bundle.bundleDigest||result.bundleDigest!==bundle.bundleDigest||
    grant?.routeId!=='snapshot.v1'||!grant.grantId||!grant.grantRevision||parts?.length!==5||
    parts[0]!=='snapshot-v1'||parts[1]!==anchor.fileId||!parts[2]||parts[4]!==anchor.draftRevision)return false;
  const matches=(id,kind,citation)=>{
    if(!id)return citation===undefined;
    const file=files.find(row=>row.fileId===id),source=citation?.source;
    return file?.kind===kind&&!file.hasDraft&&!file.conflict&&!file.changed&&citation?.fileId===id&&
      source?.routeId===grant.routeId&&source.grantId===grant.grantId&&source.grantRevision===grant.grantRevision&&
      source.revision===file.revision&&source.evidenceId===['snapshot-v1',id,parts[2],file.baseDigest,file.draftRevision].join(':');
  };
  const ids=options.metricFileIds,rollout=result.release?.rollout;
  if(rollout!==undefined&&(!options.releaseFileId||!ids.length||rollout?.version!==1||
    rollout.declaredStage!=='staging'||rollout.independentVerification!==false||rollout.deploymentAllowed!==false||
    rollout.rollbackAllowed!==false||!Array.isArray(rollout.effects)||rollout.effects.length||
    result.release.ciStatus!==result.ci?.status||!Array.isArray(rollout.reports)||rollout.reports.length!==ids.length||
    rollout.reports.some((report,index)=>report?.fileId!==ids[index])))return false;
  return matches(options.branchPolicyFileId,'decision',citations.policy)&&matches(options.pipelineFileId,'ci',citations.pipeline)&&
    matches(options.releaseFileId,'release',citations.release)&&matches(options.forgeFileId,'decision',citations.provider)&&
    matches(options.forgeLedgerFileId,'decision',citations.ledger)&&Array.isArray(citations.metrics)&&
    citations.metrics.length===ids.length&&ids.every((id,index)=>matches(id,'metrics',citations.metrics[index]));
}

function branchReadbackView(output){
  const tips=output.ci.branchTips;
  if(!tips)return output.schemaVersion===3
    ?'<p>Independent branch ref comparison unavailable for this target.</p>'
    :'<p>This policy supplies no independent branch ref observations.</p>';
  return `<p>Supplied branch ref observations · ${esc(phrase(tips.status))}</p>
    <p>Base observed ${esc(new Date(tips.baseObservedAt).toLocaleString())} · Head observed ${esc(new Date(tips.headObservedAt).toLocaleString())}</p>`;
}

function evidenceForm(s){
  const {select,submit}=tool,form=s.prepEvidenceInput??{};
  const choices=(kind,optional)=>[...(optional?[['','Choose if available']]:[['','Choose a snapshot']]),
    ...s.prepFiles.filter(row=>row.kind===kind).map(row=>[row.fileId,row.name])];
  const metrics=s.prepFiles.filter(row=>row.kind==='metrics');
  const output=s.prepCorrelation;
  return `<form class="ad-card ad-fields" data-ad-form="prep-correlate">
    <h3>Correlate saved evidence</h3><p>Choose the policy and CI inventory for this exact branch and patch.</p>
    <details><summary>Using a GitHub Actions export</summary>
      <p>Save one CI file as JSON. Use <code>schemaVersion</code> 1, <code>source</code> <code>github_actions</code>, the policy’s exact <code>target</code>, <code>observedAt</code> in milliseconds, the workflow <code>run</code> and <code>perPage</code>.</p>
      <p>Include every job page for that attempt in <code>jobPages</code> as <code>{page, response}</code>. Each job must report its attempt. Record independent base observations in <code>testedBases</code> as <code>{jobId, baseCommit}</code>.</p>
      <p>Use the same repository for both branches and a version 3 policy. Missing bases and a single rerun export cannot establish a pass.</p>
      <p>For a full history, use version 2 with <code>target</code>, <code>source</code>, <code>observedAt</code>, a separate <code>currentRun</code> and <code>attempts</code> starting at 1. Each attempt includes its run, page size, job pages and tested bases.</p>
      <p>To compare a release, add a <code>build</code> with <code>id, repository, repoId, workflowId, runId, attempt, jobId, commit, artifact, observedAt</code>. Identify the latest successful job and the artifact’s SHA-256 digest.</p>
    </details>
    <details><summary>Compare staging observations</summary>
      <p>Choose a release and up to three version 2 staging reports from different observers. Keep the reports separate from plain version 1 metrics.</p>
      <p>Supply <code>schemaVersion</code> 2, <code>source</code> set to <code>rollout_observation</code>, <code>stage</code> set to <code>staging</code>, <code>observer, receiptId, observedAt, repository, headDigest, commit, build, artifact, deployment</code> and <code>cohorts</code> with the available version 1 readings. Use epoch milliseconds.</p>
      <p>Run <code>./rig rollout-observation &lt; report.json</code> to add an integrity stamp, then import its output in Files as metrics. A stamp cannot verify the observer.</p>
    </details>
    <details><summary>Independent branch ref evidence</summary>
      <p>Set <code>schemaVersion</code> to 3 in the branch policy snapshot and include <code>branchTips.base</code> and <code>branchTips.head</code>. Collect the ref observations after the policy and CI inventory.</p>
      <p>Each tip supplies <code>source</code> set to <code>branch_ref</code>, <code>provider</code>, <code>accountId</code>, <code>repoId</code>, <code>repository</code>, <code>ref</code>, <code>commit</code>, and <code>observedAt</code> in epoch milliseconds.</p>
      <p>In the CI inventory, record each attempt’s tested base as its <code>baseCommit</code>.</p>
    </details>
    ${select('branchPolicyFileId','Branch policy',choices('decision'),form.branchPolicyFileId)}
    ${select('pipelineFileId','CI inventory',choices('ci'),form.pipelineFileId)}
    ${select('releaseFileId','Release record',choices('release',true),form.releaseFileId)}
    ${select('forgeFileId','Forge readback',choices('decision',true),form.forgeFileId)}
    ${select('forgeLedgerFileId','Independent forge ledger',choices('decision',true),form.forgeLedgerFileId)}
    ${metrics.length?`<fieldset class="ad-checklist"><legend>Metrics snapshots · up to 3</legend>
      ${metrics.map(row=>`<label><input type="checkbox" name="metricFileIds" value="${esc(row.fileId)}"
        ${form.metricFileIds?.includes(row.fileId)?'checked':''}><span>${esc(row.name)}</span></label>`).join('')}</fieldset>`:''}
    <div class="ad-actions">${submit('Compare evidence')}</div>
  </form>${output?`<div class="ad-cards" data-evidence-result>
    ${[['CI',output.ci],['Release',output.release],['Forge',output.forge]].map(([name,row])=>`<article class="ad-card">
      <div class="ad-row"><strong>${name}</strong><span class="ad-status">${esc(phrase(row.status))}</span></div>
      ${row.githubActions?`<p>GitHub Actions export · workflow ${esc(row.githubActions.workflowId)} · run ${esc(row.githubActions.runId)} · attempt ${esc(row.githubActions.attempt)}</p>
        <small>${esc(row.githubActions.totalCount)} jobs · ${esc(row.githubActions.suppliedTestedBases)} supplied test bases · No live readback</small>`:''}
      ${row.githubActions?.history?tool.lineList(row.githubActions.history.map(r=>'Attempt '+r.attempt+' · '+phrase(r.conclusion??r.status)+' · '+r.totalCount+' jobs · '+r.suppliedTestedBases+' reported bases · '+new Date(r.updatedAt).toLocaleString())):''}
      ${row.githubActions?.build?`<p>Build ${esc(row.githubActions.build.id)} · attempt ${esc(row.githubActions.build.attempt)} · job ${esc(row.githubActions.build.jobId)} · ${esc(phrase(row.githubActions.build.status))}</p>
        ${row.githubActions.build.reason?`<p>${esc(row.githubActions.build.reason)}</p>`:''}`:''}
      ${row.signalStatus?`<p>Release signals · ${esc(phrase(row.signalStatus))} · CI · ${esc(phrase(row.ciStatus))}</p>`:''}
      ${name==='CI'?branchReadbackView(output):''}
      ${row.reason?`<p>${esc(row.reason)}</p>`:''}
      ${name==='Release'?rolloutSummary(row):''}
      ${row.checks?.length?tool.lineList(row.checks.map(check=>check.name+' · '+phrase(check.status)+' · '+check.attempts.length+' attempts')):''}
      ${row.lineage?`<details><summary>Exact lineage</summary><pre tabindex="0">${esc(tool.json(row.lineage))}</pre></details>`:''}
      ${row.intent?`<details><summary>Forge witness identifiers</summary><pre tabindex="0">${esc(tool.json(row.intent))}</pre></details>`:''}
    </article>`).join('')}<div data-pull-window></div></div>`:''}`;
}

function checkpointWindowNote(row){
  switch(row.attemptWindow){
    case undefined: case 'within_window': return '';
    case 'expired': return 'History only. The seven-day window for this request has closed.';
    case 'future': return 'History only. A request or observation is ahead of the clock. Check the timestamps.';
    default: return 'History only. The request window is unavailable.';
  }
}

function checkpointReceipts(row){
  const counts=row.reportedReceipts,note=checkpointWindowNote(row);
  return `${counts?`<p>Supplied receipts · ${esc(counts.admissionDenied)} denials · ${esc(counts.noEffectFinal)} final fences · ${esc(counts.effectCommitted)} commitments · ${esc(counts.runtime)} runtime observations</p>`:''}
    ${row.checkpointDigest?`<small class="ad-wrap">Checkpoint digest · <code>${esc(row.checkpointDigest)}</code></small>`:''}
    ${note?`<p>${esc(note)} Inspect the saved inputs in project Files.</p>`:''}`;
}

function runnerHistoryView(s){
  const {btn}=tool,items=s.prepCheckpoints??[];
  if(!items.length)return '';
  return `<details class="ad-card" data-runner-checkpoints ${s.prepPacket?'':'open'}>
    <summary>Saved checkpoints for this revision · ${items.length}</summary>
    <ol class="ad-plan">${items.map(row=>`<li>
      <strong class="ad-wrap">Attempt ${esc(row.attemptId)} · epoch ${esc(row.epoch)}</strong>
      <small>Requested ${esc(new Date(row.requestedAt).toLocaleString())} · ${esc(phrase(row.state))} · v${esc(row.version)}</small>
      <p>${esc(row.observations)} observations · ${esc(row.selectedReports)} reports</p>
      ${checkpointReceipts(row)}
      ${checkpointWindowNote(row)?'':btn('prep-runner-pick','Resume '+row.fileId.slice(0,8),{id:row.fileId})}</li>`).join('')}</ol></details>`;
}

function runnerResultView(s){
  const {btn,lineList,json}=tool,result=s.prepReconciled;
  if(!result)return '';
  const {next,attemptHistory:history,resultStatus,conflictDigest,legacyCheckpoint,checkpointUnchanged}=result;
  const conflict=history?.status==='conflict'&&resultStatus==='conflict'&&!!conflictDigest;
  const consistent=history?.status==='consistent'&&!conflictDigest&&!['history_unavailable','conflict'].includes(resultStatus);
  const reviewing=conflict&&s.prepConflict===conflictDigest;
  const record={attempt:result.attempt,observations:result.observations,evidenceFileIds:result.evidenceFileIds,packetDigest:result.packetDigest};
  const actionable=consistent&&resultStatus==='matched'&&!result.runtimeBlock&&
    (next.action==='review_checks'&&next.review?.checkReview?.runner||next.action==='review_repair'&&next.repairs?.length);
  return `<div data-runner-result tabindex="-1"><h4>Supplied rehearsal · ${esc(phrase(resultStatus))}</h4>
    <p role="status">${esc(next.message)}</p>
    ${runtimeSummary(result)}
    ${next.action==='review_budget'&&next.repairSteps?`<p>A new comparison needs at least ${esc(next.repairSteps)} steps. Select a new limit and collect fresh reports.</p>`:''}
    <small>${esc(phrase(result.reportedStatus))} · ${esc(history?.checkpointCount??0)} readable checkpoints at comparison</small>
    ${lineList(history?.reasons?.map(phrase))}
    ${legacyCheckpoint?'<p>Legacy checkpoint · read-only comparison.</p>':''}
    ${result.expectedResultDigest?`<small class="ad-wrap">Expected result digest ${esc(result.expectedResultDigest)}</small>`:''}
    <details ${reviewing?'open':''}><summary>Records for this checkpoint</summary><pre tabindex="0">${esc(json(record))}</pre></details>
    ${actionable?btn('delivery-runner-assess',next.review?'Inspect checks for review':'Inspect failed checks for repair'):''}
    ${!consistent&&!conflict?'<p>Saving and follow-up actions are unavailable. Check the original records.</p>':
      checkpointUnchanged||s.prepSaved?'These records are already saved.':legacyCheckpoint?'':
      conflict&&!reviewing?btn('prep-runner-conflict','Review conflicting records'):
      `<p>Saving keeps these supplied records in your private project Files, accessible to your other tasks. No tests run.</p>
      <p class="ad-wrap">If the save is interrupted, look for this digest in saved checkpoints · <code>${esc(result.checkpointDigest)}</code></p>
      ${reviewing?`<article class="ad-card"><h4>Keep this unresolved conflict?</h4>
        <p>Conflicting records block reviews and repairs using this evidence. Saving preserves both accounts and leaves the conflict open.</p>
        ${history.checkpoints.map(row=>`<div class="ad-wrap">${checkpointWindowNote(row)?esc(row.fileId):btn('prep-runner-inspect','Inspect '+row.fileId.slice(0,8),{id:row.fileId})}
          · ${esc(row.observations)} observations · ${esc(row.selectedReports)} reports
          ${checkpointReceipts(row)}
          ${s.prepSibling?.fileId===row.fileId&&s.prepSibling.digest===conflictDigest?
            `<pre tabindex="0" data-runner-sibling>${esc(json(s.prepSibling.record))}</pre>`:''}</div>`).join('')}
        <div class="ad-actions">${btn('prep-runner-save','Save conflicting checkpoint')}${btn('prep-runner-conflict','Cancel')}</div></article>`:
        btn('prep-runner-save','Save private rehearsal checkpoint')}`}</div>`;
}

function canReverse(record){
  return record?.bundle&&!record.reversal?.receipt&&
    (record.canPreviewReversal===true||record.canPreviewReversal===undefined&&record.status!=='stale');
}

function preparationView(s){
  const {area,btn,submit,json}=tool,record=s.delivery;
  if(!record?.bundle||s.deliveryEdit||s.repair||record.status==='stale'&&!s.prepReview?.receipt&&!canReverse(record))return '';
  const preview=s.prepReversal,review=s.prepReview,packet=s.prepPacket;
  return `<section class="ad-section">
    <h3>Prepare delivery</h3><div class="ad-actions">
      ${record.status!=='stale'?btn('prep-mode','Runner packet',{id:'runner',selected:s.prepMode==='runner'})+
        btn('prep-mode','Correlate evidence',{id:'evidence',selected:s.prepMode==='evidence'}):''}
      ${canReverse(record)?btn('prep-reversal-open','Review private reversal',{selected:s.prepMode==='reversal'}):''}
    </div>
    ${record.status!=='stale'&&s.prepMode==='runner'?`${runnerHistoryView(s)}<form class="ad-card ad-fields" data-ad-form="prep-runner-resume">
      ${area('checkpointFileId','Private rehearsal checkpoint ID','','required maxlength="64"')}
      <div class="ad-actions">${submit('Resume checkpoint')}</div></form>
      ${s.prepSaved?`<div data-saved-result><p class="ad-wrap" data-runner-saved>Saved checkpoint · ${esc(s.prepSaved)}</p>
        ${btn('prep-runner-pick','Resume saved checkpoint',{id:s.prepSaved})}</div>`:''}
      <form class="ad-card ad-fields" data-ad-form="prep-runner">
      <h3>Disabled runner</h3><p>Review exact inputs, resource limits and the recorded isolation gate.</p>
      ${area('policy','Verification policy JSON',json(s.prepRunnerPolicy??s.delivery?.repair?.policy??defaultRunnerPolicy),'required maxlength="8000"')}
      ${area('evidenceFileIds','Saved check report IDs, one per line (optional)',(s.prepPacket?.evidenceFileIds??s.checkIds??[]).join('\n'),'maxlength="2400"')}
      <div class="ad-actions">${submit('Prepare packet')}</div></form>
      ${packet?`<article class="ad-card" data-runner-packet><strong>${esc(packet.admission.reason)}</strong>
        <p>${esc(packet.runtime.gate.reason)}</p><small class="ad-wrap">Packet ${esc(packet.packetDigest)}</small>
        ${!packet.attempt?`<p>${esc(packet.next?.message??'')}</p>`:''}
        ${packet.producerPacket?`<details><summary>Portable check packet · v2</summary>
          <p>Compare an independently supplied result with <code>./rig producer-result</code>. This identifies the checks and revision. It carries no authority to run tests.</p>
          <pre tabindex="0">${esc(json(packet.producerPacket))}</pre></details>`:''}
        <details><summary>Recorded isolation and resource policy</summary><pre tabindex="0">${esc(json({runtime:packet.runtime,recipe:packet.recipe}))}</pre></details>
        <form class="ad-fields" data-ad-form="prep-runner-reconcile">
          <details><summary>Report runtime limits and cleanup</summary>
            <p>An optional observation with <code>kind</code> set to <code>runtime</code> includes a <code>runtime</code> object with <code>version</code> 1, <code>runId</code>, <code>requestedAt</code> and <code>startedAt</code>. Use the same run ID across updates. Include <code>cancelRequestedAt</code> if available.</p>
            <p>For a stopped run, include <code>stoppedAt</code>, <code>stopReason</code> (completed, cancelled, timed_out or terminated), <code>cleanedAt</code> and <code>usage</code> with steps, outputBytes, peakMemoryBytes and peakProcesses. Report known times in epoch milliseconds. Missing evidence can block review.</p>
          </details>
          <p>Supply an attempt and its observations, or resume from a private checkpoint ID. New observations can be added to a checkpoint.</p>
          ${area('observations','Supplied records as JSON',s.prepRunnerObservation??'','required maxlength="24000" placeholder=\'{"checkpointFileId":"…"}\'')}
          ${packet.legacyCheckpoint&&packet.observations?.some(row=>row.kind==='effectCommitted')?'<p>A legacy commitment needs a separate comparison for new results.</p>':`
            ${area('handoff','Result handoff (optional)',s.prepHandoff??'','maxlength="4096" placeholder="Paste the complete output of ./rig producer-result --handoff"')}
            <small>Use the same attempt or checkpoint. Rig compares the supplied result with your selected reports. A match does not verify who ran a check.</small>`}
          <div class="ad-actions">${submit('Reconcile supplied observations')}</div>
        </form>${runnerResultView(s)}</article>`:''}`:
      record.status!=='stale'&&s.prepMode==='evidence'?evidenceForm(s):
      s.prepMode==='reversal'&&preview?`<article class="ad-card ad-accent">
        <h3>Private draft reversal</h3><p>Discard the exact selected drafts and restore their imported snapshot contents.</p>
        ${record.bundle.snapshotRoot?'<p>Private snapshot → repository path. The diff uses the private snapshot name.</p>':''}
        ${preview.files.map(file=>`<details open><summary>${esc(file.path)}${file.repositoryPath?' → '+esc(file.repositoryPath):''}</summary><pre tabindex="0">${esc(file.diff)}</pre></details>`).join('')}
        ${review?`<p>Review ${esc(review.reviewId)} · ${esc(phrase(review.status))}</p>`:''}
        ${review?.receipt?`<p>Checked ${esc(review.receipt.files.length)} restored draft result(s).</p>`:''}
        <div class="ad-actions">
          ${!review?btn('prep-reversal-review','Record review of this diff',{primary:true}):''}
          ${review?.status==='reviewed'?btn('prep-reversal-apply','Discard reviewed drafts',{primary:true,disabled:s.prepApplying}):''}
          ${review?btn('prep-reversal-status','Check reversal receipt'):''}
        </div></article>`:''}
  </section>`;
}

function clearPreparation(s){
  for(const key of ['prepMode','prepFiles','prepEvidenceInput','prepCorrelation','prepPacket','prepRunnerPolicy','prepRunnerObservation','prepHandoff',
    'prepCheckpoints','prepRunnerInput','prepConflict','prepSibling','prepReconciled','prepSaved','prepReversal','prepReview','prepApplying'])delete s[key];
}

function runnerResult(s,input,result){
  if(result.deliveryId!==input.deliveryId||result.revision!==input.expectedRevision||!result.checkpointDigest||
    result.executionAllowed!==false||result.applicationAllowed!==false||result.retryAllowed!==false||
    !result.attempt||!result.packetDigest||input.packetDigest&&result.packetDigest!==input.packetDigest)
    throw Error('Reopen the exact runner packet for this delivery.');
  const {attempt,attemptHistory}=result;
  if(attemptHistory?.status!=='consistent'||result.runtimeBlock)s.checkedPin=s.checkReport=s.repair=undefined;
  s.prepCheckpoints=[...(attemptHistory?.checkpoints??[]),...(s.prepCheckpoints??[]).filter(
    row=>row.attemptId!==attempt.attemptId||row.epoch!==attempt.epoch)];
  s.prepRunnerInput=input;s.prepReconciled=result;
}

async function preparationAction(s,action,id,form,call,binding){
  const record=s.delivery;
  const reversalAction=['prep-reversal-open','prep-reversal-review','prep-reversal-apply'].includes(action);
  if(!record?.bundle||reversalAction&&!canReverse(record)||
      record.status==='stale'&&!reversalAction&&action!=='prep-reversal-status')
    throw Error('Refresh the current delivery before opening preparation.');
  const {deliveryId,revision}=record,base={deliveryId,expectedRevision:revision,expectedTaskRevision:binding.taskRevision};
  if(action!=='prep-runner-inspect')s.prepSibling=undefined;
  const showReversal=result=>{
    if(result.deliveryId!==deliveryId||result.previewDigest!==s.prepReversal?.previewDigest||
        result.mode!=='private_snapshot_reversal'||result.applicationAllowed!==false)
      throw Error('Refresh the delivery to inspect its saved private reversal.');
    s.prepReview=result;s.prepApplying=false;
    if(result.receipt){
      s.delivery={...record,status:'stale',reviewDigest:undefined,proof:record.proof&&{...record.proof,current:false},
        reviewedChecks:undefined,canReviseEvidence:false,reversal:result};
      s.checkedPin=s.checkReport=s.match=s.portable=s.manifest=undefined;
      s.deliveryReview=s.deliveryRehearsal=false;
    }
  };
  const readStatus=reviewId=>call('delivery.reversalStatus',{deliveryId,reviewId});
  if(action==='prep-mode'&&['runner','evidence'].includes(id)){
    if(s.prepApplying)throw Error('Check the private reversal receipt before continuing.');
    if(id==='evidence')s.prepFiles=(await call('file.list')).files.filter(row=>!row.hasDraft&&!row.conflict);
    else{
      const policy=record.repair?.policy??s.manifest?.policy??defaultRunnerPolicy;
      const index=await call('delivery.runnerPacket',{...base,policy});
      s.prepCheckpoints=index.runnerCheckpoints??[];
      s.prepPacket=s.prepReconciled=s.prepSaved=s.prepRunnerInput=s.prepRunnerObservation=s.prepHandoff=s.prepConflict=undefined;
      s.prepRunnerPolicy=policy;
    }
    s.prepMode=id;return;
  }
  if(action==='prep-runner-resume'||action==='prep-runner-pick'){
    const checkpointFileId=action==='prep-runner-pick'?id:String(form.get('checkpointFileId')).trim();
    if(action==='prep-runner-pick'&&s.prepSaved!==id&&!s.prepCheckpoints?.some(row=>row.fileId===id))
      throw Error('Refresh the saved checkpoint list.');
    s.prepPacket=s.prepReconciled=s.prepSaved=s.prepRunnerInput=s.prepConflict=undefined;
    const input={...base,checkpointFileId};
    const result=await call('delivery.runnerReconcile',input);
    runnerResult(s,input,result);
    s.prepHandoff=undefined;
    s.prepRunnerObservation=JSON.stringify({checkpointFileId},null,2);
    s.prepRunnerPolicy=result.policy;
    s.prepPacket=result;
    return;
  }
  if(action==='prep-runner'){
    s.prepPacket=s.prepReconciled=s.prepSaved=s.prepRunnerInput=s.prepConflict=undefined;
    s.prepHandoff=s.prepRunnerObservation=undefined;
    const policy=tool.parse(form.get('policy'),'the verification policy');
    const ids=String(form.get('evidenceFileIds')??'').split(/\s+/).filter(Boolean);
    s.prepPacket=await call('delivery.runnerPacket',{...base,policy,evidenceFileIds:ids.length?ids:undefined});
    s.prepCheckpoints=s.prepPacket.runnerCheckpoints??[];
    s.prepRunnerPolicy=policy;s.prepReconciled=undefined;return;
  }
  if(action==='prep-runner-reconcile'){
    s.prepReconciled=s.prepSaved=s.prepRunnerInput=s.prepConflict=undefined;
    s.prepRunnerObservation=form.get('observations');
    s.prepHandoff=form.get('handoff')??'';
    if(new TextEncoder().encode(s.prepHandoff).length>4096)throw Error('The result handoff exceeds 4096 bytes.');
    const packet=s.prepPacket;
    const input={...base,policy:s.prepRunnerPolicy,packetDigest:packet.packetDigest,
      evidenceFileIds:packet.evidenceFileIds,record:s.prepRunnerObservation,...(s.prepHandoff&&{handoffText:s.prepHandoff})};
    runnerResult(s,input,await call('delivery.runnerReconcile',input));
    return;
  }
  if(action==='prep-runner-conflict'){
    const result=s.prepReconciled;
    if(!result?.conflictDigest||result.attemptHistory?.status!=='conflict'||result.resultStatus!=='conflict')
      throw Error('Reconcile the conflicting records again.');
    s.prepConflict=s.prepConflict?undefined:result.conflictDigest;
    return;
  }
  if(action==='prep-runner-inspect'){
    const selected=s.prepReconciled,digest=s.prepConflict;
    if(!digest||selected?.conflictDigest!==digest||!selected.attemptHistory.checkpoints.some(row=>row.fileId===id))
      throw Error('Review the current conflict first.');
    s.prepSibling=undefined;
    const saved=await call('delivery.runnerReconcile',{...base,checkpointFileId:id});
    if(!saved.checkpointUnchanged||saved.deliveryId!==deliveryId||saved.revision!==revision||
       saved.attempt?.attemptId!==selected.attempt.attemptId||saved.attempt?.epoch!==selected.attempt.epoch||
       saved.attemptHistory?.status==='unavailable'||saved.retryAllowed!==false||saved.executionAllowed!==false||
       saved.applicationAllowed!==false)throw Error('This checkpoint changed. Reconcile the supplied records again.');
    const {attempt,observations,evidenceFileIds,packetDigest}=saved;
    s.prepSibling={fileId:id,digest,record:{attempt,observations,evidenceFileIds,packetDigest}};
    return;
  }
  if(action==='prep-runner-save'){
    const reviewed=s.prepReconciled,packet=s.prepPacket,input=s.prepRunnerInput,conflictDigest=s.prepConflict;
    s.prepReconciled=s.prepRunnerInput=s.prepConflict=undefined;
    if(!reviewed?.checkpointDigest||s.prepSaved||reviewed.checkpointUnchanged||reviewed.legacyCheckpoint||!packet||
      input?.deliveryId!==deliveryId||input.expectedRevision!==revision||reviewed.packetDigest!==packet.packetDigest||
      input.handoffText!==(s.prepHandoff||undefined)||reviewed.conflictDigest!==conflictDigest||reviewed.resultStatus==='history_unavailable'||
      reviewed.attemptHistory?.status!==(conflictDigest?'conflict':'consistent')||
      (reviewed.resultStatus==='conflict')!==!!conflictDigest)
      throw Error('Review the current supplied records first.');
    // A saved sibling can invalidate an existing review even if the delivery
    // revision stays unchanged. Do not leave a previously reviewed action live
    // across this request or replay a write after a response goes missing.
    clearPreparation(s);
    s.delivery={deliveryId,revision};
    s.checkedPin=s.match=s.portable=s.selectedChanges=s.draftPins=s.selectionWarning=s.manifest=s.checkReport=s.simulation=s.checkFiles=
      s.checkDeliveries=s.checkIds=s.previousCheckDelivery=s.manifestDraft=s.repair=s.change=s.tap=undefined;
    s.deliveryReview=s.deliveryEdit=s.deliveryRehearsal=false;
    const saved=await call('delivery.runnerSave',{...input,checkpointDigest:reviewed.checkpointDigest,conflictDigest});
    if(saved?.version!==1||saved.status!=='saved'||saved.deliveryId!==deliveryId||saved.checkpointDigest!==reviewed.checkpointDigest||
      typeof saved.fileId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(saved.fileId))
      throw Error('Save outcome unknown. Check project Files before trying another save.');
    const fresh=await call('delivery.get',{deliveryId}).catch(error=>{
      if(error?.accessLost||!binding.current())throw error;
      // The write was acknowledged. Keep just its ID in this task's panel,
      // without restoring any previous delivery details or actions.
      s.prepSaved=saved.fileId;
      throw Error('Could not refresh the delivery. Reopen it to check the current evidence.');
    });
    if(fresh?.deliveryId!==deliveryId||fresh.revision!==revision||!fresh.bundle)
      throw Error('The delivery changed or is unavailable. Check project Files before trying another save.');
    s.delivery=fresh;
    s.prepMode='runner';
    s.prepSaved=saved.fileId;
    s.prepRunnerPolicy=reviewed.policy;
    s.checkIds=reviewed.evidenceFileIds;
    return;
  }
  if(action==='prep-correlate'){
    const options=s.prepEvidenceInput=evidenceInput(form);
    const files=s.prepFiles;
    if(!options.branchPolicyFileId||!options.pipelineFileId)throw Error('Choose the branch policy and CI inventory snapshots.');
    if(options.metricFileIds.length>3)throw Error('Choose up to three metrics snapshots.');
    if(options.metricFileIds.length&&!options.releaseFileId)throw Error('Choose the release record for the selected metrics.');
    try{
      const result=await call('delivery.correlate',{...base,...options});
      if(s.prepEvidenceInput!==options||s.prepFiles!==files||s.delivery!==record)return;
      if(!matchesEvidence(record,files,options,result))
        throw Error('The delivery or selected evidence changed. Reopen the evidence list and review the current snapshots.');
      s.prepCorrelation=result;
    }catch(error){if(error.accessLost||s.prepEvidenceInput===options)throw error}
    return;
  }
  if(action==='prep-reversal-open'){
    if(s.prepApplying)throw Error('Check the receipt for the previous confirmation first.');
    const preview=await call('delivery.reversalPreview',base),{bundle}=record;
    if(bundle.snapshotRoot&&(preview.deliveryId!==deliveryId||preview.revision!==revision||
       preview.bundleDigest!==bundle.bundleDigest||!Array.isArray(preview.files)||preview.files.length!==bundle.files.length||
       preview.files.some((row,i)=>row?.fileId!==bundle.files[i].fileId||row.repositoryPath!==bundle.files[i].name||
         row.path!==bundle.snapshotRoot+'/'+row.repositoryPath)))throw Error('Could not verify the mapped paths. Refresh the delivery.');
    s.prepReversal=preview;
    s.prepReview=undefined;s.prepMode='reversal';return;
  }
  if(action==='prep-reversal-review'&&s.prepReversal&&!s.prepReview){
    const result=await call('delivery.reversalReview',{...base,previewDigest:s.prepReversal.previewDigest});
    showReversal(result.recovered?await readStatus(result.reviewId):result);return;
  }
  if(action==='prep-reversal-apply'&&s.prepReview?.status==='reviewed'){
    if(s.prepApplying||!s.prepReversal||s.prepReversal.previewDigest!==s.prepReview.previewDigest)
      throw Error('Check the receipt for the previous confirmation before trying again.');
    const {reviewId}=s.prepReview;
    s.prepApplying=true;
    const result=await call('delivery.reversalApply',{...base,reviewId});
    showReversal(result.recovered?await readStatus(reviewId):result);return;
  }
  if(action==='prep-reversal-status'&&s.prepReview?.reviewId){
    showReversal(await readStatus(s.prepReview.reviewId));
  }
}

export class AdaptiveWorkspace {
  #dialog;
  #binding;
  #pane;
  #state;
  #busy=false;
  #sequence=0;
  #message;
  #origin;
  #researchLease;
  #selectionController;
  #researchExpiry;
  #researchRenewal;
  #resourceExpiry;
  #resourceController;
  #directExpiry;
  #directController;
  #directTurn;
  #forgeExpiry;
  #forgeController;
  #pairingController;
  #gitExpiry;
  #referenceExpiry;
  #gitTrigger;
  #goalExpiry;
  #skillExpiry;
  #providerController;

  get active(){return this.#dialog?.open===true}

  open(pane,binding){
    this.close(false);
    const {signal}=this.#providerController=new AbortController();
    this.#binding={...binding,providerCall:(path,body,revision)=>binding.providerCall(path,body,revision,signal)};
    this.#pane=pane;
    this.#state={};
    this.#origin=document.activeElement;
    const dialog=document.createElement('dialog');
    dialog.className='adaptiveDialog night';
    dialog.setAttribute('aria-labelledby','ad-heading');
    dialog.innerHTML=`<header class="ad-top"><span class="ad-mark">${ic('stack',21)}</span>
      <div><h2 id="ad-heading"></h2><span class="ad-scope"></span></div>
      <button type="button" data-ad-action="close" class="ad-close" aria-label="Close adaptive workspace">${ic('close',19)}</button>
    </header><nav class="ad-nav" aria-label="Adaptive workspace"></nav><div class="ad-banner" role="status" hidden></div>
      <div class="ad-body" tabindex="-1"></div>`;
    this.#dialog=dialog;
    document.body.append(dialog);
    window.addEventListener('pagehide',()=>this.#clearPairing(),{signal});
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden)this.#clearPairing();
      if(!document.hidden&&this.#pane==='skills')this.#checkSkillExpiry();
      if(document.hidden&&this.#pane==='research'){this.#clearResource();this.#clearDirect(true)}
      if(document.hidden&&this.#pane==='delivery'){this.#clearGit();this.#clearReference()}
      if(document.hidden&&this.#pane==='context')this.#clearForge();
    },{signal});
    window.addEventListener('blur',()=>{
      this.#clearPairing();
      if(this.#pane==='research'){this.#clearResource();this.#clearDirect(true)}
      if(this.#pane==='delivery'){this.#clearGit();this.#clearReference()}
      if(this.#pane==='context')this.#clearForge();
    },{signal});
    dialog.addEventListener('cancel',event=>{event.preventDefault();this.close()});
    dialog.addEventListener('click',event=>{
      const button=event.target.closest('[data-ad-action]');
      if(!button)return;
      const action=button.dataset.adAction,id=button.dataset.id;
      if(action==='close')return this.close();
      if(action==='pane')return this.#switch(id);
      if(action==='pairing-show')return void this.#showPairing(button);
      if(action==='pairing-hide')return this.#clearPairing();
      if(action==='research-resource-dismiss'||action==='research-resource-cancel'){
        this.#clearResource();
        dialog.querySelector('[data-ad-form="research-sources"] input')?.focus();
        return;
      }
      if(action==='research-direct-dismiss'||action==='research-direct-cancel'){
        this.#clearDirect(true);
        dialog.querySelector('[data-ad-form="research-direct-review"] select')?.focus();
        return;
      }
      const form=button.closest('form');
      void this.#run(action,id,form?new FormData(form):null,form);
    });
    dialog.addEventListener('submit',event=>{
      event.preventDefault();
      const form=event.target;
      const operation=form.getAttribute('data-ad-form');
      if(operation)void this.#run(operation,'',new FormData(form),form);
    });
    const invalidateDirect=event=>{
      if(this.#pane!=='research')return;
      const form=event.target.closest('form'),action=form?.dataset.adForm;
      if(action==='research-direct-review'){
        const picker=form.elements.recordSource,provider=form.elements.provider.value;
        const choosing=event.target===picker;
        const switched=event.target===form.elements.provider&&form.dataset.directProvider!==provider;
        const choice=choosing&&this.#state.research.directSources?.find(row=>row.id===picker.value);
        // Remove the previous target, including its form reset defaults.
        // Only an explicit alias selection can prefill a different route.
        this.#clearDirect(choosing||switched);
        if(choice){
          picker.value=choice.id;
          form.elements.provider.value=choice.provider;
          for(const key of ['port','project','number','tenant'])form.elements[key].value=choice[key]??'';
        }else if(switched)form.elements.provider.value=provider;
        directFields(form,this.#state.research.directSources);
        this.#directTurn=this.#state.research.turnId;
        this.#message=undefined;this.#banner();
      }else if(action==='research-ask'||action==='research-compare')this.#clearDirect(true);
    };
    dialog.addEventListener('input',invalidateDirect);
    dialog.addEventListener('change',invalidateDirect);
    dialog.addEventListener('input',event=>{
      const form=event.target.closest('[data-ad-form]')?.dataset.adForm;
      if(this.#pane==='research'&&form==='research-sources'&&event.target.name==='resourceFilter'){
        this.#state.researchFilter=event.target.value;
        this.#clearResource();
        this.#message=undefined;this.#banner();
        return;
      }
      if(this.#pane==='goals'&&form==='goal-options'&&event.target.name==='resourceFilter'){
        // A new selection is required even if the user changes the filter
        // back to its old spelling while catalog discovery is in flight.
        this.#state.goalFilter={text:event.target.value};
        delete this.#state.goalOptions;
        this.#selectionController?.abort();
        this.#removeGoalOptions();
        this.#message=undefined;this.#banner();
        return;
      }
      if(!form?.startsWith('prep-runner'))return;
      const state=this.#state;
      state.prepReconciled=state.prepSaved=state.prepRunnerInput=state.prepConflict=state.prepSibling=undefined;
      dialog.querySelector('[data-runner-result]')?.remove();
      dialog.querySelector('[data-saved-result]')?.remove();
      if(form!=='prep-runner-reconcile'){
        state.prepPacket=undefined;
        dialog.querySelector('[data-runner-packet]')?.remove();
      }
    });
    dialog.addEventListener('change',event=>{
      if(event.target.closest('[data-ad-form="delivery-save"]')&&['fileIds','snapshotRoot'].includes(event.target.name)){
        deliveryPaths(this.#state,event.target.form);
        return;
      }
      if(event.target.closest('[data-ad-form="delivery-assess-checks"]')){
        delete this.#state.checkReport;
        delete this.#state.checkedPin;
        dialog.querySelector('[data-check-report]')?.remove();
        return;
      }
      const form=event.target.closest('[data-ad-form="prep-correlate"]');
      if(!form)return;
      this.#state.prepEvidenceInput=evidenceInput(new FormData(form));
      this.#clearEvidenceResult();
      this.#message=undefined;
      this.#banner();
    });
    dialog.showModal();
    this.#switch(pane);
  }

  close(restore=true){
    if(!this.#dialog)return;
    this.#clearPairing();
    this.#clearForge();
    this.#clearReference();
    this.#clearGit();
    this.#clearResource();
    this.#clearDirect();
    this.#directTurn=undefined;
    this.#cancelResearchLease();
    clearTimeout(this.#goalExpiry);
    clearTimeout(this.#skillExpiry);
    this.#sequence++;
    this.#providerController?.abort();
    this.#selectionController?.abort();
    this.#dialog.close();
    this.#dialog.remove();
    if(restore&&this.#origin?.isConnected)this.#origin.focus({preventScroll:true});
    this.#dialog=this.#binding=this.#pane=this.#state=this.#message=this.#origin=undefined;
    this.#busy=false;
  }

  #switch(pane){
    if(!this.#binding?.panes.includes(pane)||this.#busy&&!this.#directController)return;
    this.#clearPairing();
    this.#clearForge();
    this.#clearReference();
    this.#clearGit();
    this.#clearResource();
    this.#clearDirect();
    this.#cancelResearchLease();
    clearTimeout(this.#goalExpiry);
    clearTimeout(this.#skillExpiry);
    this.#pane=pane;
    this.#state={};
    this.#message=undefined;
    this.#paint();
    void this.#run('load','',null);
  }

  #paint(researchDraft){
    this.#clearPairing();
    const pane=this.#pane,state=this.#state,dialog=this.#dialog,binding=this.#binding;
    const active=dialog.querySelector('.ad-body').contains(document.activeElement)?{
      action:document.activeElement.dataset.adAction,id:document.activeElement.dataset.id
    }:null;
    const title=navigation[pane][0];
    dialog.querySelector('#ad-heading').textContent=title;
    dialog.querySelector('.ad-scope').textContent=pane==='research'?(state.researchScope==='project'?binding.researchLabel:'All private projects'):binding.taskLabel||binding.projectLabel;
    dialog.querySelector('.ad-nav').innerHTML=binding.panes.length<2?'':binding.panes.map(id=>{
      const [text,glyph]=navigation[id];
      return `<button type="button" data-ad-action="pane" data-id="${id}" aria-current="${pane===id?'page':'false'}">${ic(glyph,15)}${esc(text)}</button>`;
    }).join('');
    const body=dialog.querySelector('.ad-body');
    const previous=body.querySelector('[data-ad-form="research-direct-review"]');
    if(state.researchDirect&&directRemaining(state.researchDirect)<=0)this.#clearDirect(true);
    if(pane==='context'&&state.forgeReview){
      const review=state.forgeReview,remaining=forgeRemaining(review);
      clearTimeout(this.#forgeExpiry);
      if(remaining<=0||document.hidden||!document.hasFocus()||!binding.current())this.#clearForge();
      else this.#forgeExpiry=setTimeout(()=>{
        if(this.#state!==state||state.forgeReview!==review)return;
        this.#clearForge();
        this.#message='Repository review expired. Compare tracked commits again to continue.';
        this.#banner();
      },remaining);
    }
    const presentation=pane==='context'?{...tool,pairingAvailable:!!binding.pairingScope&&!!binding.pairingCurrent}:
      pane==='delivery'&&binding.current()&&!document.hidden&&document.hasFocus()?{...tool,operatorScope:binding.operatorScope}:tool;
    body.innerHTML=(pane==='context'||pane==='research'?knowledgeView:pane==='playbooks'?playbookView:workView)(pane,state,presentation)+
      (pane==='context'&&state.mode!=='graph'?revisionView(state):pane==='delivery'&&!state.change&&!state.tap?preparationView(state):'');
    clearTimeout(this.#referenceExpiry);
    const reference=body.querySelector('[data-operator-reference]');
    if(reference){
      const expires=state.delivery.reviewedChecks?.expiresAt;
      if(expires)this.#referenceExpiry=setTimeout(()=>this.#clearReference(),Math.max(0,expires-Date.now()));
      reference.ontoggle=()=>{
        if(reference.isConnected&&(!binding.current()||document.hidden||!document.hasFocus()||expires&&expires<=Date.now()))
          this.#clearReference();
      };
    }
    if(pane==='delivery')deliveryPaths(state,body.querySelector('[data-ad-form="delivery-save"]'));
    const slot=body.querySelector('[data-pull-window]'),proof=state.delivery?.proof,output=state.prepCorrelation;
    if(slot&&binding.canReadPull&&state.delivery?.status==='reviewed'&&proof?.current&&output?.schemaVersion===3){
      const d=state.delivery,{branchPolicyFileId,pipelineFileId}=state.prepEvidenceInput;
      const fields={deliveryId:d.deliveryId,expectedRevision:d.revision,expectedTaskRevision:binding.taskRevision,
        proofId:proof.proofId,branchPolicyFileId,pipelineFileId};
      mountObservation(slot,{actions:binding.canReadActions,branch:binding.canReadBranch,pull:{fields,repository:d.bundle.repository,
        base:d.bundle.base,reviewedCount:output.ci?.checks?.length,citations:output.citations,
        evidenceAt:Math.max(output.ci?.branchTips?.baseObservedAt,output.ci?.branchTips?.headObservedAt),
        githubActions:output.ci?.githubActions},
        call:binding.call,lost:binding.accessLost,current:()=>this.#dialog===dialog&&dialog.open&&!this.#busy&&binding.current()&&
          this.#state===state&&state.delivery===d&&this.#pane==='delivery'&&state.prepCorrelation===output});
    }else slot?.remove();
    if(pane==='skills')this.#checkSkillExpiry();
    const direct=body.querySelector('[data-ad-form="research-direct-review"]');
    if(direct){
      // Keep an unsubmitted relay form in the view when the separate MCP
      // panel repaints. A reviewed request always uses its pinned fields.
      if(previous&&!state.researchDirect&&this.#directTurn===state.research.turnId){
        const manual=direct.closest('[data-manual-source]');
        if(manual&&previous.closest('[data-manual-source]')?.open)manual.open=true;
        for(const key of ['recordSource','provider','port','project','number','tenant'])
          if(direct.elements[key]&&previous.elements[key])direct.elements[key].value=previous.elements[key].value;
      }
      directFields(direct,state.research.directSources);
      if(state.researchDirect){
        clearTimeout(this.#directExpiry);
        const review=state.researchDirect;
        this.#directExpiry=setTimeout(()=>{
          if(this.#state===state&&state.researchDirect===review)this.#clearDirect(true);
        },Math.max(0,directRemaining(review)));
      }
    }
    this.#directTurn=direct?state.research.turnId:undefined;
    if(pane==='research'&&state.researchResource){
      clearTimeout(this.#resourceExpiry);
      const review=state.researchResource;
      this.#resourceExpiry=setTimeout(()=>{
        if(this.#state===state&&state.researchResource===review)this.#clearResource();
      },Math.max(0,review.expiresAt-Date.now()));
    }
    if(pane==='goals'&&state.goalOptions){
      const options=state.goalOptions;
      this.#goalExpiry=setTimeout(()=>{
        if(this.#state!==state||state.goalOptions!==options)return;
        delete state.goalOptions;
        this.#removeGoalOptions();
      },Math.max(0,options.expiresAt-Date.now()));
    }
    if(pane==='context'&&state.forgeReview){
      body.querySelector('[data-forge-review]')?.focus();
    }else if(researchDraft?.showDirect&&body.querySelector('[data-research-direct]')){
      body.querySelector('[data-research-direct]').focus();
    }else if(researchDraft?.showResource&&body.querySelector('[data-research-resources]')){
      body.querySelector('[data-research-resources]').focus();
    }else if(active){
      const control=[...body.querySelectorAll('[data-ad-action]')].find(e=>e.dataset.adAction===active.action&&e.dataset.id===active.id);
      const replacement=active.action==='change-design-list'?body.querySelector('[name=designDocumentId]'):
        active.action==='change-design-read'?body.querySelector('[name=designBlockIds]'):
        active.action==='change-design-clear'?body.querySelector('[data-ad-action="change-design-list"]'):
        active.action==='delivery-runner-assess'?body.querySelector('[data-check-report]'):
        active.action==='prep-runner-inspect'?body.querySelector('[data-runner-sibling]'):
        ['prep-runner-pick','prep-runner-conflict'].includes(active.action)?body.querySelector('[data-runner-result]'):
        ['research-review','research-answer'].includes(active.action)?body.querySelector('[data-research-preview]'):
        active.action==='research-cancel'?body.querySelector('[data-ad-action="research-answer"], [data-ad-action="research-review"]'):null;
      if((active.action?.startsWith('change-design-')||active.action?.includes('runner'))&&replacement)replacement.focus();
      else (control??replacement??body).focus({preventScroll:true});
    }
    if(researchDraft){
      const input=body.querySelector('[data-ad-form="research-ask"] [name="question"]');
      if(input){
        input.value=researchDraft.value;
        if(researchDraft.mode)input.form.elements.mode.value=researchDraft.mode;
        if(researchDraft.focused){
          input.focus({preventScroll:true});
          input.setSelectionRange(researchDraft.start,researchDraft.end);
        }
      }
    }
    if(pane==='playbooks')bindPlaybooks(body,state);
    this.#banner();
  }

  #banner(){
    const banner=this.#dialog.querySelector('.ad-banner');
    banner.hidden=!this.#busy&&!this.#message;
    banner.textContent=this.#busy?'Working…':this.#message||'';
    banner.classList.toggle('ad-fault',!!this.#message&&!this.#busy);
    this.#dialog.querySelector('.ad-body').setAttribute('aria-busy',String(this.#busy));
  }

  #clearEvidenceResult(){
    delete this.#state.prepCorrelation;
    this.#dialog.querySelector('[data-evidence-result]')?.remove();
  }

  #checkSkillExpiry(){
    clearTimeout(this.#skillExpiry);
    if(this.#pane!=='skills')return;
    const dialog=this.#dialog,now=Date.now();
    let next=Infinity;
    // An older approval and its proposed replacement expire independently.
    // Leave any unrelated review or correction form intact.
    for(const note of dialog.querySelectorAll('[data-skill-expiry]')){
      const at=Number(note.dataset.at);
      if(at>now){next=Math.min(next,at);continue}
      const active=note.dataset.skillExpiry==='active';
      const mode=active?'use':'review';
      const form=dialog.querySelector(`[data-ad-form="skill-${mode}"]`);
      const button=dialog.querySelector(`[data-ad-action="skill-${mode}-open"]`);
      const focused=form?.contains(document.activeElement)||button===document.activeElement;
      if(active){
        delete this.#state.skillResult;
        dialog.querySelector('[data-skill-result]')?.remove();
      }
      if(this.#state.skillMode===mode)delete this.#state.skillMode;
      form?.remove();button?.remove();
      note.querySelector('strong').hidden=false;
      delete note.dataset.skillExpiry;
      if(focused)dialog.querySelector('[data-ad-action="skill-correct"]')?.focus();
    }
    if(next<Infinity)this.#skillExpiry=setTimeout(()=>this.#checkSkillExpiry(),Math.min(next-now,86400000));
  }

  #removeGoalOptions(){
    clearTimeout(this.#goalExpiry);
    const panel=this.#dialog.querySelector('[data-goal-options]');
    if(panel?.contains(document.activeElement))
      this.#dialog.querySelector('[data-ad-action="goal-options"]')?.focus({preventScroll:true});
    panel?.remove();
  }

  #cancelResearchLease(){
    clearTimeout(this.#researchExpiry);
    clearTimeout(this.#researchRenewal);
    this.#researchLease=undefined;
  }

  #clearReference(){
    clearTimeout(this.#referenceExpiry);
    if(this.#state?.delivery)delete this.#state.delivery.operatorReference;
    this.#dialog?.querySelector('[data-operator-reference]')?.remove();
  }

  #clearPairing(){
    this.#pairingController?.abort();
    this.#pairingController=undefined;
  }

  async #showPairing(button){
    const dialog=this.#dialog,binding=this.#binding,map=this.#state?.list;
    const slot=dialog?.querySelector('[data-pairing-slot]');
    if(!slot||this.#busy||this.#pairingController||this.#pane!=='context'||!binding.pairingScope||!map)return;
    const controller=this.#pairingController=new AbortController();
    const start=performance.now(),wall=Date.now();
    let lifetime=60000,expires=Infinity,timer;
    const remaining=()=>Math.min(start+lifetime-performance.now(),wall+lifetime-Date.now(),expires-Date.now());
    const live=()=>this.#pairingController===controller&&dialog.open&&slot.isConnected&&
      this.#state?.list===map&&!document.hidden&&document.hasFocus()&&Date.now()>=wall&&remaining()>0&&
      binding.current()&&binding.pairingCurrent?.()===true;
    // This is a local visibility check, never a background refresh. Keep
    // the reference out of pane state and leave unfinished source forms intact.
    const guard=()=>{
      clearTimeout(timer);
      if(!live()){
        if(this.#pairingController===controller)this.#clearPairing();
        return false;
      }
      timer=setTimeout(guard,Math.min(250,Math.ceil(remaining())));
      return true;
    };
    controller.signal.addEventListener('abort',()=>{
      clearTimeout(timer);
      const restore=slot.contains(document.activeElement);
      slot.replaceChildren();
      button.dataset.adAction='pairing-show';
      button.textContent='Show private pairing IDs';
      button.setAttribute('aria-expanded','false');
      if(restore&&document.hasFocus())button.focus({preventScroll:true});
    },{once:true});
    if(!guard())return;
    button.dataset.adAction='pairing-hide';
    button.textContent='Cancel pairing ID request';
    try{
      const panel=await pairingPanel(map,binding,controller.signal,esc);
      lifetime=panel.validForMs;expires=panel.expires;
      if(!guard())return;
      button.textContent='Hide private pairing IDs';
      button.setAttribute('aria-expanded','true');
      slot.innerHTML=panel.html;
      if(this.#message===pairingUnavailable){this.#message=undefined;this.#banner()}
    }catch(error){
      if(this.#pairingController!==controller)return;
      this.#clearPairing();
      if(error?.accessLost){this.close(false);binding.accessLost(error);return}
      this.#message=pairingUnavailable;
      this.#banner();
    }
  }

  #clearForge(){
    clearTimeout(this.#forgeExpiry);
    this.#forgeController?.abort();
    this.#forgeController=undefined;
    if(this.#state){
      delete this.#state.forgeReview;
      delete this.#state.forgeObservation;
    }
    const panel=this.#dialog?.querySelector('[data-forge-review]');
    if(panel?.contains(document.activeElement)&&document.hasFocus())
      this.#dialog.querySelector('[data-ad-action="forge-review"]')?.focus({preventScroll:true});
    panel?.remove();
  }

  #clearGit(){
    clearTimeout(this.#gitExpiry);
    if(this.#state){
      delete this.#state.gitReview;
      delete this.#state.gitRequest;
    }
    const slot=this.#dialog?.querySelector('[data-git-checkout]');
    if(slot?.contains(document.activeElement)&&document.hasFocus())this.#gitTrigger?.focus({preventScroll:true});
    slot?.replaceChildren();
  }

  #paintGit(){
    const state=this.#state,review=state.gitReview;
    const slot=this.#dialog.querySelector('[data-git-checkout]');
    if(!slot||!review||review.record!==state.delivery||review.expiresAt<=Date.now()){
      this.#clearGit();
      this.#gitTrigger?.focus({preventScroll:true});
      return;
    }
    slot.innerHTML=gitView(state,tool);
    slot.firstElementChild?.focus();
    this.#gitExpiry=setTimeout(()=>{
      if(this.#state!==state||state.gitReview!==review)return;
      this.#clearGit();
      this.#message='Git comparison expired. Compare with Git again to review the current files.';
      this.#banner();
    },Math.max(0,review.expiresAt-Date.now()));
  }

  #clearResource(){
    clearTimeout(this.#resourceExpiry);
    this.#resourceController?.abort();
    if(this.#state)delete this.#state.researchResource;
    const panel=this.#dialog?.querySelector('[data-research-resources]');
    if(panel?.contains(document.activeElement))
      this.#dialog.querySelector('[data-ad-form="research-sources"] input')?.focus({preventScroll:true});
    panel?.remove();
  }

  #clearDirect(reset=false){
    clearTimeout(this.#directExpiry);
    if(this.#directController){
      // Aborting the transport can race with a completed read. Invalidate
      // the invocation immediately, including its catch and repaint paths.
      this.#sequence++;
      this.#directController.abort();
      this.#directController=undefined;
      this.#busy=false;
      const stop=this.#dialog.querySelector('[data-direct-stop]');
      if(stop)stop.hidden=true;
      this.#banner();
    }
    if(this.#state)delete this.#state.researchDirect;
    if(reset)this.#directTurn=undefined;
    const form=this.#dialog?.querySelector('[data-ad-form="research-direct-review"]');
    if(!form)return;
    form.querySelector('[aria-invalid]')?.removeAttribute('aria-invalid');
    const panel=form.querySelector('[data-research-direct]');
    if(panel?.contains(document.activeElement)&&document.hasFocus())form.elements.provider.focus({preventScroll:true});
    panel?.remove();
    if(reset){
      if(form.elements.recordSource){
        for(const option of form.elements.recordSource.options)option.defaultSelected=false;
        form.elements.recordSource.value='';
      }
      for(const option of form.elements.provider.options)option.defaultSelected=false;
      form.elements.provider.selectedIndex=0;
      for(const key of ['port','project','number','tenant'])form.elements[key].defaultValue=form.elements[key].value='';
      directFields(form);
    }
  }

  #removeResearchHits(){
    this.#clearResource();
    this.#clearDirect(true);
    delete this.#state.researchFilter;
    delete this.#state.shortlist;
    this.#dialog?.querySelector('.ad-research-result')?.remove();
    this.#dialog?.querySelector('.ad-conversation')?.remove();
    for(const control of this.#dialog?.querySelectorAll('[data-ad-action="research-widen"],[data-ad-action="research-stop"]')??[])control.remove();
    const label=this.#dialog?.querySelector('[data-ad-form="research-ask"] h3');
    if(label)label.textContent='Research';
  }

  #purgeResearch(message){
    this.#selectionController?.abort();
    this.#cancelResearchLease();
    if(!this.#dialog||this.#pane!=='research')return;
    for(const name of ['research','question','turns'])delete this.#state[name];
    this.#removeResearchHits();
    this.#message=message;
    this.#banner();
  }

  #researchRemaining(lease){
    return Math.min(lease.until-performance.now(),lease.wallUntil-Date.now());
  }

  #leaseResearch(turnId,start,wall){
    this.#cancelResearchLease();
    const expiry=this.#state.research?.knowledgeValidUntil??0;
    const lifetime=!Number.isSafeInteger(expiry)||expiry<0?0:expiry?Math.min(privateLeaseMs,expiry-wall):privateLeaseMs;
    const lease={turnId,until:start+lifetime,wallUntil:wall+lifetime};
    const remaining=this.#researchRemaining(lease);
    if(remaining<=0){
      this.#purgeResearch('Private evidence expired. Search again.');
      return;
    }
    this.#researchLease=lease;
    this.#researchExpiry=setTimeout(()=>{
      if(this.#researchLease===lease)this.#purgeResearch('Private evidence expired. Search again.');
    },remaining);
    // A fresh read cannot extend a source's own validity window.
    if(expiry&&expiry<=wall+privateLeaseMs)return;
    this.#researchRenewal=setTimeout(()=>void this.#checkResearch(lease),Math.max(1,Math.floor(remaining*.6)));
  }

  async #checkResearch(lease){
    if(this.#researchLease!==lease)return;
    if(this.#state.researchDirect&&directRemaining(this.#state.researchDirect)<=0)this.#clearDirect(true);
    const binding=this.#binding,start=performance.now(),wall=Date.now();
    const current=()=>this.#researchLease===lease&&binding?.current()&&!document.hidden&&document.hasFocus()&&
      this.#state.research?.turnId===lease.turnId&&this.#researchRemaining(lease)>0;
    try{
      if(!current())throw Error();
      const checked=await binding.call('research.check',{turnId:lease.turnId},undefined,this.#state.researchScope);
      if(this.#researchLease!==lease)return;
      if(!current()||checked.current!==true)throw Error();
      this.#leaseResearch(lease.turnId,start,wall);
    }catch(error){
      if(this.#researchLease!==lease)return;
      if(error.accessLost){this.close(false);binding.accessLost(error);return}
      this.#purgeResearch('Private evidence changed or expired. Search again.');
    }
  }

  async #run(action,id,data,form){
    this.#clearPairing();
    if(this.#directController&&['research-ask','research-widen','research-stop','research-compare'].includes(action))this.#clearDirect(true);
    if(this.#busy||!this.#dialog)return;
    if(!this.#binding.current()){this.close();return}
    const sequence=this.#sequence,binding=this.#binding,pane=this.#pane;
    if(pane==='delivery'&&['delivery-refresh','delivery-save','prep-reversal-review','prep-reversal-apply','prep-runner-save',
       'delivery-checked-save','delivery-review','delivery-repair-save','change-save','tap-save'].includes(action))this.#clearReference();
    const git=pane==='delivery'&&action.startsWith('delivery-git-');
    if(git&&['delivery-git-open','delivery-git-readback'].includes(action))
      this.#gitTrigger=this.#dialog.querySelector('[data-ad-action="'+action+'"]');
    if(git){
      clearTimeout(this.#gitExpiry);
      this.#dialog.querySelector('[data-git-checkout]')?.replaceChildren();
    }else if(pane==='delivery')this.#clearGit();
    const forgeController=pane==='context'&&['forge-review','forge-read'].includes(action)?new AbortController():undefined;
    if(pane==='context'){
      // Consume the visible review immediately. The reducer takes its
      // one-use handle synchronously, before any call can suspend.
      clearTimeout(this.#forgeExpiry);
      this.#dialog.querySelector('[data-forge-review]')?.remove();
      if(forgeController){
        this.#forgeController=forgeController;
        const remaining=action==='forge-read'?forgeRemaining(this.#state.forgeReview):60_000;
        this.#forgeExpiry=setTimeout(()=>{
          if(this.#forgeController===forgeController)this.#clearForge();
        },Math.max(0,remaining));
      }
    }
    const browsing=pane==='research'&&['research-sources','research-discover','research-resource-read'].includes(action);
    const direct=pane==='research'&&['research-direct-review','research-direct-read'].includes(action);
    const directController=direct?new AbortController():undefined;
    if(direct){
      if(form?.dataset.adForm!=='research-direct-review'||!this.#dialog.contains(form))return;
      this.#directController=directController;
      clearTimeout(this.#directExpiry);
      const remaining=action==='research-direct-read'?directRemaining(this.#state.researchDirect):60_000;
      this.#directExpiry=setTimeout(()=>{
        if(this.#directController===directController)this.#clearDirect(true);
      },Math.max(0,remaining));
      form.querySelector('[data-research-direct]')?.remove();
      form.querySelector('[data-direct-stop]').hidden=false;
    }else if(pane==='research'&&!browsing)this.#clearDirect(true);
    const browsingController=browsing?new AbortController():undefined;
    if(browsing){
      this.#resourceController=browsingController;
      clearTimeout(this.#resourceExpiry);
      this.#dialog.querySelector('[data-research-resources]')?.remove();
      this.#dialog.querySelector('[data-resource-stop]').hidden=false;
    }else if(pane==='research'&&!direct)this.#clearResource();
    const catalogRead=pane==='goals'&&['goal-options','goal-connectors','goal-resource-read'].includes(action);
    const filter=pane==='goals'&&this.#dialog.querySelector('[name=resourceFilter]');
    const query=filter?.value;
    if(pane==='goals'&&this.#state.goalOptions)this.#removeGoalOptions();
    if(pane==='skills'){
      delete this.#state.skillResult;
      this.#dialog.querySelector('[data-skill-result]')?.remove();
    }
    if(pane==='delivery'&&(action==='prep-correlate'||action==='prep-mode'&&id==='evidence'))this.#clearEvidenceResult();
    if(pane==='delivery'&&['delivery-retest','delivery-checks-open','delivery-assess-checks'].includes(action)){
      delete this.#state.checkReport;
      this.#dialog.querySelector('[data-check-report]')?.remove();
    }
    const freeze=pane==='playbooks'||pane==='context'&&action==='revision-preview'||pane==='skills'&&['skill-use','skill-review'].includes(action)||pane==='delivery'&&['change-design-list','change-design-read','change-open','change-focus-open','change-unfocus','change-preview','change-model','tap-preview',
      'delivery-save','delivery-checks-open','delivery-assess-checks','delivery-repair-preview','delivery-repair-model','prep-runner','prep-runner-resume','prep-runner-reconcile'].includes(action);
    const fields=filter&&!catalogRead?[filter]:action.startsWith('prep-runner')||action==='delivery-runner-assess'?
      [...this.#dialog.querySelectorAll('[data-ad-form^=prep-runner] textarea')]:freeze&&form?[...form.querySelectorAll('input:enabled,select:enabled,textarea:enabled:not([readonly])')]:[];
    for(const field of fields){
      if(field.tagName==='TEXTAREA')field.readOnly=true;
      else field.disabled=true;
    }
    this.#busy=true;this.#message=undefined;this.#banner();
    const start=performance.now(),wall=Date.now();
    const privateSearch=pane==='research'&&(action==='research-ask'||action==='research-widen');
    const sending=action==='research-select'||action==='research-answer-confirm';
    const reviewing=pane==='research'&&(sending||['research-review','research-answer','research-cancel'].includes(action));
    const handingOff=pane==='research'&&action==='research-team';
    const turn=reviewing||browsing||direct||handingOff?this.#state.research:undefined;
    if(pane==='research'&&['research-ask','research-widen','research-stop','research-compare'].includes(action)){
      this.#cancelResearchLease();
      this.#removeResearchHits();
      if(this.#state.research)this.#state.research={...this.#state.research,results:[],answer:undefined};
    }
    const requireCurrent=()=>{
      if(sequence!==this.#sequence||!binding.current())throw Error('The workspace changed. Reopen the current view.');
      if(forgeController&&(forgeController.signal.aborted||this.#forgeController!==forgeController||
        document.hidden||!document.hasFocus()))throw Error('Review the repository selection again.');
      // Renewal can replace the lease while Chat is responding. A lost turn
      // or a gap in its lease must invalidate both the preview and the reply.
      if(browsingController?.signal.aborted)throw Error('Source request cancelled. Review the sources before trying again.');
      if(direct&&(directController.signal.aborted||!this.#dialog.contains(form)||
        JSON.stringify([...new FormData(form)])!==JSON.stringify([...data])))
        throw Error('The local read was cancelled or changed.');
      if(handingOff&&this.#dialog.querySelector('[data-ad-form="research-ask"] textarea')?.value.trim())
        throw Error('Ask or clear the unsent follow-up before continuing.');
      if(reviewing||browsing||direct||handingOff){
        const lease=this.#researchLease;
        if(!this.active||this.#pane!=='research'||document.hidden||!document.hasFocus()||
          !turn||this.#state.research!==turn||!lease||lease.turnId!==turn.turnId||this.#researchRemaining(lease)<=0)
          throw Error('Private evidence expired. Search again.');
      }
    };
    const call=async(op,input={})=>{
      requireCurrent();
      if(op==='context.forgeApply'&&(document.hidden||!document.hasFocus()))
        throw Error('Review the repository selection again.');
      const controller=op==='research.select'||op==='research.answer'||op==='goal.options'||op==='goal.resourcePreview'||op==='context.revisionPreview'||op==='delivery.changeSuggest'||op==='delivery.repairSuggest'?new AbortController():undefined;
      if(controller)this.#selectionController=controller;
      try{
        const scope=pane==='research'&&!action.startsWith('research-compare')?this.#state.researchScope:undefined;
        const result=await binding.call(op,input,forgeController?.signal??directController?.signal??browsingController?.signal??controller?.signal,scope);
        requireCurrent();
        return result;
      }finally{
        if(controller&&controller===this.#selectionController)this.#selectionController=undefined;
      }
    };
    let repaint=false;
    try{
      const state=this.#state;
      if(pane==='delivery'&&action.startsWith('prep-'))await preparationAction(state,action,id,data,call,binding);
      else if(pane==='research'&&action==='research-open-hit'){
        const lease=this.#researchLease,hit=state.research?.results[Number(id)];
        if(!lease||this.#researchRemaining(lease)<=0||lease.turnId!==state.research?.turnId||!hit?.taskId)
          throw Error('Search again for current evidence.');
        const {projectId,workItemId,taskId,kind,documentId,revision}=hit;
        await binding.openHit({projectId,workItemId,taskId,kind,documentId,revision});
      }
      else{
        const previous=state.delivery;
        if(reviewing){
          requireCurrent();
          if(sending)this.#dialog.querySelector('[data-research-preview]')?.remove();
        }
        // Consume a direct handle before calling the daemon. Keep the new
        // handle or text out of the shared view until the turn recheck passes.
        const pending=direct?{research:turn,shortlist:state.shortlist,researchDirect:state.researchDirect}:state;
        if(direct)delete state.researchDirect;
        await (pane==='context'||pane==='research'?knowledgeAction:pane==='playbooks'?playbookAction:workAction)(pane,pending,action,id,data,call,tool,binding);
        if(browsing||forgeController)requireCurrent();
        if(direct){
          try{
            if((await call('research.check',{turnId:turn.turnId})).current!==true)throw Error();
          }catch(error){
            if(sequence===this.#sequence&&!error.accessLost)this.#purgeResearch('Private evidence changed or expired. Search again.');
            throw error;
          }
          if(directRemaining(pending.researchDirect)<=0)throw Error('The local read expired.');
          requireCurrent();
          state.researchDirect=pending.researchDirect;
        }
        if(reviewing){
          if(action!=='research-cancel'&&(await call('research.check',{turnId:turn.turnId})).current!==true)
            throw Error('Evidence could not be verified.');
          requireCurrent();
        }
        if(pane==='delivery'&&(state.delivery!==previous||action==='delivery-runner-assess'||action==='delivery-manifest'&&state.prepMode==='runner'))clearPreparation(state);
      }
      if(privateSearch&&state.research?.turnId&&(state.research.results?.length||state.research.canBrowseResources||state.research.canReadDirect===true||state.research.knowledgeSnapshot||state.teamSearch))
        this.#leaseResearch(state.research.turnId,start,wall);
      repaint=true;
    }catch(error){
      if(sequence!==this.#sequence)return;
      if(error.accessLost){this.close(false);binding.accessLost(error);return}
      if(forgeController){
        const cancelled=forgeController.signal.aborted;
        this.#clearForge();
        this.#message=cancelled?'Repository review cancelled or expired. Compare tracked commits again to continue.':
          error.message||'Could not verify the repository selection. Review it again.';
        return;
      }
      if(pane==='context'&&action==='forge-apply'){
        this.#message='The update could not be confirmed. Refresh the project map before reviewing another change.';
        return;
      }
      if(pane==='delivery')this.#clearReference();
      if(catalogRead&&filter&&filter.value!==query)return;
      if(pane==='delivery'&&['prep-runner-save','delivery-compare-confirm','delivery-patch-download','delivery-finish-partial','delivery-reverse-partial','change-send','change-save','tap-save','delivery-repair-send','delivery-repair-save','delivery-retest','delivery-checks-open','delivery-assess-checks'].includes(action))repaint=true;
      if(pane==='delivery'&&action.startsWith('prep-runner')){
        this.#state.prepReconciled=this.#state.prepConflict=this.#state.prepSibling=this.#state.prepRunnerInput=undefined;
        this.#dialog.querySelector(['prep-runner','prep-runner-resume','prep-runner-pick'].includes(action)?'[data-runner-packet]':'[data-runner-result]')?.remove();
        if(['prep-runner-pick','prep-runner-resume','prep-runner-inspect'].includes(action)){
          this.#state.prepCheckpoints=undefined;
          this.#dialog.querySelector('[data-runner-checkpoints]')?.remove();
        }
      }
      if(pane==='delivery'&&['delivery-runner-assess','delivery-checked-save','prep-reversal-apply','prep-reversal-status'].includes(action))repaint=true;
      if(pane==='playbooks'||pane==='context'&&action.startsWith('revision-')||pane==='goals'&&action.startsWith('goal-resource-'))repaint=true;
      if(browsing){
        this.#clearResource();
        this.#message=browsingController.signal.aborted&&error.name==='AbortError'?'Source request cancelled. Review the sources again.':
          error.message||'Could not verify the resource. Review the sources again.';
        return;
      }
      if(direct){
        this.#directController=undefined;
        this.#clearDirect();
        if(!this.#state.research)return;
        if(error instanceof DirectFormError){
          this.#message=error.message;
          const input=form.elements[error.field];
          input?.setAttribute('aria-invalid','true');
          input?.focus();
          return;
        }
        this.#message=error.connectorPause||relayScopeMessage(error)||(action==='research-direct-review'?'Could not review the target. Check the port, provider, project and record number.':
          'Could not verify this record. The relay may have received the GET. Review again to retry.');
        return;
      }
      if(pane==='research'){
        this.#cancelResearchLease();
        for(const name of ['research','question','turns','comparison','comparisonQuestion','shortlist'])delete this.#state[name];
        repaint=true;
      }
      this.#message=reviewing?(action==='research-answer-confirm'?
        'Could not verify the Chat answer. The request may have been sent. Search again to review a new request.':action==='research-select'?
        'Could not verify the Chat selection. The request may have been sent. Search again before retrying.':
        'The evidence preview is unavailable. Search again to review current passages.'):
        error.message||'The operation could not be completed.';
    }finally{
      for(const field of fields){
        if(field.tagName==='TEXTAREA')field.readOnly=false;
        else field.disabled=false;
      }
      if(sequence===this.#sequence&&this.#dialog){
        if(forgeController&&this.#forgeController===forgeController){
          clearTimeout(this.#forgeExpiry);
          this.#forgeController=undefined;
        }
        if(direct){
          clearTimeout(this.#directExpiry);
          this.#directController=undefined;
          const stop=this.#dialog.querySelector('[data-direct-stop]');
          if(stop)stop.hidden=true;
        }
        if(browsing){
          this.#resourceController=undefined;
          const stop=this.#dialog.querySelector('[data-resource-stop]');
          if(stop)stop.hidden=true;
        }
        this.#busy=false;
        if(!binding.current())this.close();
        else if(git){
          if(repaint)this.#paintGit();
          else this.#clearGit();
          this.#banner();
        }
        else if(repaint){
          const input=pane==='research'?this.#dialog.querySelector('[data-ad-form="research-ask"] [name="question"]'):null;
          const submitted=action==='research-ask'?data?.get('question'):undefined;
          const draft=input&&action!=='research-stop'&&(this.#message||input.value!==submitted)?
            {value:input.value,mode:reviewing||browsing||direct?input.form.elements.mode.value:undefined,showResource:browsing,showDirect:direct,
              focused:document.activeElement===input,start:input.selectionStart,end:input.selectionEnd}:undefined;
          this.#paint(draft);
        }
        else this.#banner();
      }
    }
  }
}
