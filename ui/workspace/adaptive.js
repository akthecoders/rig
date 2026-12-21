import {esc} from './views.js';
import {ic} from './art.js';
import {knowledgeView,knowledgeAction} from './adaptive-knowledge.js';
import {workView,workAction} from './adaptive-work.js';

const navigation={
  context:['Project knowledge','stack'],research:['Research','search'],goals:['Goals','list'],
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

function revisionView(s){
  const sources=s.list?.sources??[],comparisons=s.list?.revisionComparisons??[];
  const repositories=sources.filter(source=>source.checkout);
  if(!repositories.length&&!comparisons.length)return '';
  const names=new Map(sources.map(source=>[source.id,source.name]));
  return `<details class="ad-section ad-card" open><summary>Source revisions</summary>
    ${repositories.map(({name,checkout})=>`<p class="ad-wrap"><strong>${esc(name)}</strong>
      · local HEAD · ${esc(checkout.branch??'Detached')} · <code>${esc(checkout.commit)}</code></p>`).join('')}
    ${comparisons.map(row=>`<div class="ad-card">
      <div class="ad-row"><strong>${esc(names.get(row.repositorySourceId))} · ${row.kind==='deployment'?'Reported deployment':'Reported remote ref'}</strong>
        <span class="ad-status">${esc(phrase(row.status))}</span></div>
      <p class="ad-wrap">${esc(row.reported.service??row.reported.ref)}${row.reported.environment?' · '+esc(row.reported.environment):''} ·
        <code>${esc(row.reported.commit)}</code></p>
      ${row.reported.artifact?`<small class="ad-wrap">${esc(row.reported.deploymentId)} · ${esc(row.reported.artifact)}</small>`:''}
    </div>`).join('')}</details>`;
}

function evidenceInput(form){
  const {branchPolicyFileId,pipelineFileId,releaseFileId,forgeFileId,forgeLedgerFileId}=Object.fromEntries(form);
  return {branchPolicyFileId,pipelineFileId,releaseFileId:releaseFileId||undefined,
    forgeFileId:forgeFileId||undefined,forgeLedgerFileId:forgeLedgerFileId||undefined,metricFileIds:form.getAll('metricFileIds')};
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
      ${name==='CI'?branchReadbackView(output):''}
      ${row.reason?`<p>${esc(row.reason)}</p>`:''}
      ${row.checks?.length?tool.lineList(row.checks.map(check=>check.name+' · '+phrase(check.status)+' · '+check.attempts.length+' attempts')):''}
      ${row.lineage?`<details><summary>Exact lineage</summary><pre tabindex="0">${esc(tool.json(row.lineage))}</pre></details>`:''}
      ${row.intent?`<details><summary>Forge witness identifiers</summary><pre tabindex="0">${esc(tool.json(row.intent))}</pre></details>`:''}
    </article>`).join('')}</div>`:''}`;
}

function preparationView(s){
  const {area,btn,submit,json}=tool,record=s.delivery;
  if(!record?.bundle||s.deliveryEdit||record.status==='stale'&&!s.prepReview?.receipt)return '';
  const preview=s.prepReversal,review=s.prepReview,packet=s.prepPacket,reconciled=s.prepReconciled;
  return `<section class="ad-section">
    <h3>Prepare delivery</h3><div class="ad-actions">
      ${record.status!=='stale'?btn('prep-mode','Runner packet',{id:'runner',selected:s.prepMode==='runner'})+
        btn('prep-mode','Correlate evidence',{id:'evidence',selected:s.prepMode==='evidence'})+
        btn('prep-reversal-open','Review private reversal',{selected:s.prepMode==='reversal'}):''}
    </div>
    ${s.prepMode==='runner'?`<form class="ad-card ad-fields" data-ad-form="prep-runner-resume">
      ${area('checkpointFileId','Private rehearsal checkpoint ID','','required maxlength="64"')}
      <div class="ad-actions">${submit('Resume checkpoint')}</div></form>
      <form class="ad-card ad-fields" data-ad-form="prep-runner">
      <h3>Disabled runner</h3><p>Review exact inputs, resource limits and the recorded isolation gate.</p>
      ${area('policy','Verification policy JSON',json(s.prepRunnerPolicy??s.delivery?.repair?.policy??defaultRunnerPolicy),'required maxlength="8000"')}
      ${area('evidenceFileIds','Saved check report IDs, one per line (optional)',(s.prepPacket?.evidenceFileIds??s.checkIds??[]).join('\n'),'maxlength="2400"')}
      <div class="ad-actions">${submit('Prepare packet')}</div></form>
      ${packet?`<article class="ad-card" data-runner-packet><strong>${esc(packet.admission.reason)}</strong>
        <p>${esc(packet.runtime.gate.reason)}</p><small class="ad-wrap">Packet ${esc(packet.packetDigest)}</small>
        <p>${esc(packet.next?.message??'')}</p>
        ${packet.producerPacket?`<details><summary>Portable check packet · v2</summary>
          <p>Compare an independently supplied result with <code>./rig producer-result</code>. This identifies the checks and revision. It carries no authority to run tests.</p>
          <pre tabindex="0">${esc(json(packet.producerPacket))}</pre></details>`:''}
        <details><summary>Recorded isolation and resource policy</summary><pre tabindex="0">${esc(json({runtime:packet.runtime,recipe:packet.recipe}))}</pre></details>
        <form class="ad-fields" data-ad-form="prep-runner-reconcile">
          <p>Supply an attempt and its observations, or resume from a private checkpoint ID. New observations can be added to a checkpoint.</p>
          ${area('observations','Supplied records as JSON',s.prepRunnerObservation??'','required maxlength="24000" placeholder=\'{"checkpointFileId":"…"}\'')}
          <div class="ad-actions">${submit('Reconcile supplied observations')}</div>
        </form>${reconciled?`<div data-runner-result><p>Supplied rehearsal · ${esc(phrase(reconciled.reportedStatus))}</p>
          <p>${esc(reconciled.next.message)}</p>
          ${reconciled.legacyCheckpoint?'<p>Legacy checkpoint · read-only comparison. Use a new packet for new commitments.</p>':''}
          ${reconciled.expectedResultDigest?`<small class="ad-wrap">Expected result digest ${esc(reconciled.expectedResultDigest)}</small>`:''}
          <details><summary>Records for this checkpoint</summary><pre tabindex="0">${esc(json({attempt:reconciled.attempt,observations:reconciled.observations,evidenceFileIds:reconciled.evidenceFileIds}))}</pre></details>
          <p>Saving keeps these supplied records in your private project Files, accessible to your other tasks. No tests run.</p>
          ${reconciled.checkpointUnchanged?'These records are already saved.':btn('prep-runner-save','Save private rehearsal checkpoint')}</div>`:''}
          ${s.prepSaved?`<p class="ad-wrap" data-runner-saved>Saved checkpoint · ${esc(s.prepSaved)}</p>`:''}</article>`:''}`:
      s.prepMode==='evidence'?evidenceForm(s):
      s.prepMode==='reversal'&&preview?`<article class="ad-card ad-accent">
        <h3>Private draft reversal</h3><p>Discard the exact selected drafts and restore their imported snapshot contents.</p>
        ${preview.files.map(file=>`<details open><summary>${esc(file.path)}</summary><pre tabindex="0">${esc(file.diff)}</pre></details>`).join('')}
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
  for(const key of ['prepMode','prepFiles','prepEvidenceInput','prepCorrelation','prepPacket','prepRunnerPolicy','prepRunnerObservation',
    'prepReconciled','prepSaved','prepReversal','prepReview','prepApplying'])delete s[key];
}

async function preparationAction(s,action,id,form,call,binding){
  const record=s.delivery;
  if(!record?.bundle||record.status==='stale'&&action!=='prep-reversal-status')throw Error('Refresh the current delivery before opening preparation.');
  const {deliveryId,revision}=record,base={deliveryId,expectedRevision:revision,expectedTaskRevision:binding.taskRevision};
  const showReversal=result=>{
    s.prepReview=result;s.prepApplying=false;
    if(result.receipt){s.delivery={...record,status:'stale',reviewDigest:undefined};s.deliveryReview=false;}
  };
  const readStatus=reviewId=>call('delivery.reversalStatus',{deliveryId,reviewId});
  if(action==='prep-mode'&&['runner','evidence'].includes(id)){
    if(id==='evidence')s.prepFiles=(await call('file.list')).files.filter(row=>!row.hasDraft&&!row.conflict);
    s.prepMode=id;return;
  }
  if(action==='prep-runner-resume'){
    s.prepPacket=s.prepReconciled=s.prepSaved=undefined;
    const checkpointFileId=String(form.get('checkpointFileId')).trim();
    const result=await call('delivery.runnerReconcile',{...base,checkpointFileId});
    s.prepRunnerObservation=JSON.stringify({checkpointFileId},null,2);
    s.prepRunnerPolicy=result.policy;
    s.prepPacket=s.prepReconciled=result;
    return;
  }
  if(action==='prep-runner'){
    s.prepPacket=s.prepReconciled=s.prepSaved=undefined;
    const policy=tool.parse(form.get('policy'),'the verification policy');
    const ids=String(form.get('evidenceFileIds')??'').split(/\s+/).filter(Boolean);
    s.prepPacket=await call('delivery.runnerPacket',{...base,policy,evidenceFileIds:ids.length?ids:undefined});
    s.prepRunnerPolicy=policy;s.prepReconciled=undefined;return;
  }
  if(action==='prep-runner-reconcile'){
    s.prepReconciled=s.prepSaved=undefined;
    s.prepRunnerObservation=form.get('observations');
    const packet=s.prepPacket;
    s.prepReconciled=await call('delivery.runnerReconcile',{...base,policy:s.prepRunnerPolicy,
      packetDigest:packet.packetDigest,evidenceFileIds:packet.evidenceFileIds,record:s.prepRunnerObservation});
    return;
  }
  if(action==='prep-runner-save'){
    const reviewed=s.prepReconciled,packet=s.prepPacket;
    s.prepReconciled=undefined;
    if(!reviewed?.checkpointDigest||reviewed.checkpointUnchanged||!packet||reviewed.packetDigest!==packet.packetDigest)
      throw Error('Review the current supplied records first.');
    const saved=await call('delivery.runnerSave',{...base,policy:s.prepRunnerPolicy,packetDigest:packet.packetDigest,
      evidenceFileIds:packet.evidenceFileIds,record:s.prepRunnerObservation,checkpointDigest:reviewed.checkpointDigest});
    if(saved.status!=='saved'||saved.checkpointDigest!==reviewed.checkpointDigest||!saved.fileId)
      throw Error('Check project Files before trying another save.');
    s.prepSaved=saved.fileId;
    s.prepRunnerObservation=JSON.stringify({checkpointFileId:saved.fileId},null,2);
    return;
  }
  if(action==='prep-correlate'){
    const options=s.prepEvidenceInput=evidenceInput(form);
    if(!options.branchPolicyFileId||!options.pipelineFileId)throw Error('Choose the branch policy and CI inventory snapshots.');
    if(options.metricFileIds.length>3)throw Error('Choose up to three metrics snapshots.');
    try{
      const result=await call('delivery.correlate',{...base,...options});
      if(s.prepEvidenceInput===options)s.prepCorrelation=result;
    }catch(error){if(error.accessLost||s.prepEvidenceInput===options)throw error}
    return;
  }
  if(action==='prep-reversal-open'){
    if(s.prepApplying)throw Error('Check the receipt for the previous confirmation first.');
    s.prepReversal=await call('delivery.reversalPreview',base);
    s.prepReview=undefined;s.prepMode='reversal';return;
  }
  if(action==='prep-reversal-review'&&s.prepReversal&&!s.prepReview){
    const result=await call('delivery.reversalReview',{...base,previewDigest:s.prepReversal.previewDigest});
    showReversal(result.recovered?await readStatus(result.reviewId):result);return;
  }
  if(action==='prep-reversal-apply'&&s.prepReview?.status==='reviewed'){
    if(s.prepApplying)throw Error('Check the receipt for the previous confirmation before trying again.');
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
  #goalExpiry;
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
    dialog.addEventListener('cancel',event=>{event.preventDefault();this.close()});
    dialog.addEventListener('click',event=>{
      const button=event.target.closest('[data-ad-action]');
      if(!button)return;
      const action=button.dataset.adAction,id=button.dataset.id;
      if(action==='close')return this.close();
      if(action==='pane')return this.#switch(id);
      const form=button.closest('form');
      void this.#run(action,id,form?new FormData(form):null,form);
    });
    dialog.addEventListener('submit',event=>{
      event.preventDefault();
      const form=event.target;
      const operation=form.getAttribute('data-ad-form');
      if(operation)void this.#run(operation,'',new FormData(form),form);
    });
    dialog.addEventListener('input',event=>{
      const form=event.target.closest('[data-ad-form]')?.dataset.adForm;
      if(!form?.startsWith('prep-runner'))return;
      const state=this.#state;
      state.prepReconciled=state.prepSaved=undefined;
      dialog.querySelector('[data-runner-result]')?.remove();
      dialog.querySelector('[data-runner-saved]')?.remove();
      if(form!=='prep-runner-reconcile'){
        state.prepPacket=undefined;
        dialog.querySelector('[data-runner-packet]')?.remove();
      }
    });
    dialog.addEventListener('change',event=>{
      if(event.target.closest('[data-ad-form="delivery-assess-checks"]')){
        delete this.#state.checkReport;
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
    this.#cancelResearchLease();
    clearTimeout(this.#goalExpiry);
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
    if(this.#busy||!this.#binding?.panes.includes(pane))return;
    this.#cancelResearchLease();
    clearTimeout(this.#goalExpiry);
    this.#pane=pane;
    this.#state={};
    this.#message=undefined;
    this.#paint();
    void this.#run('load','',null);
  }

  #paint(researchDraft){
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
    body.innerHTML=(pane==='context'||pane==='research'?knowledgeView:workView)(pane,state,tool)+
      (pane==='context'&&state.mode!=='graph'?revisionView(state):pane==='delivery'&&!state.change&&!state.tap?preparationView(state):'');
    if(pane==='goals'&&state.goalOptions){
      const options=state.goalOptions;
      this.#goalExpiry=setTimeout(()=>{
        if(this.#state!==state||state.goalOptions!==options)return;
        delete state.goalOptions;
        this.#removeGoalOptions();
      },Math.max(0,options.expiresAt-Date.now()));
    }
    if(active){
      const control=[...body.querySelectorAll('[data-ad-action]')].find(e=>e.dataset.adAction===active.action&&e.dataset.id===active.id);
      const replacement=active.action==='change-design-list'?body.querySelector('[name=designDocumentId]'):
        active.action==='change-design-read'?body.querySelector('[name=designBlockIds]'):
        active.action==='change-design-clear'?body.querySelector('[data-ad-action="change-design-list"]'):
        ['research-review','research-answer'].includes(active.action)?body.querySelector('[data-research-preview]'):
        active.action==='research-cancel'?body.querySelector('[data-ad-action="research-answer"], [data-ad-action="research-review"]'):null;
      if(active.action?.startsWith('change-design-')&&replacement)replacement.focus();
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

  #removeResearchHits(){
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
    const lease={turnId,until:start+privateLeaseMs,wallUntil:wall+privateLeaseMs};
    const remaining=this.#researchRemaining(lease);
    if(remaining<=0){
      this.#purgeResearch('Private evidence expired. Search again.');
      return;
    }
    this.#researchLease=lease;
    this.#researchExpiry=setTimeout(()=>{
      if(this.#researchLease===lease)this.#purgeResearch('Private evidence expired. Search again.');
    },remaining);
    this.#researchRenewal=setTimeout(()=>void this.#checkResearch(lease),Math.max(1,Math.floor(remaining*.6)));
  }

  async #checkResearch(lease){
    if(this.#researchLease!==lease)return;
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
    if(this.#busy||!this.#dialog)return;
    if(!this.#binding.current()){this.close();return}
    const sequence=this.#sequence,binding=this.#binding,pane=this.#pane;
    if(pane==='goals'&&this.#state.goalOptions)this.#removeGoalOptions();
    if(pane==='delivery'&&(action==='prep-correlate'||action==='prep-mode'&&id==='evidence'))this.#clearEvidenceResult();
    if(pane==='delivery'&&['delivery-retest','delivery-checks-open','delivery-assess-checks'].includes(action)){
      delete this.#state.checkReport;
      this.#dialog.querySelector('[data-check-report]')?.remove();
    }
    const freeze=pane==='context'&&action==='revision-preview'||pane==='delivery'&&['change-design-list','change-design-read','change-open','change-focus-open','change-unfocus','change-preview','change-model','tap-preview',
      'delivery-checks-open','delivery-assess-checks','delivery-repair-preview','delivery-repair-model','prep-runner','prep-runner-resume','prep-runner-reconcile'].includes(action);
    const fields=action.startsWith('prep-runner')?[...this.#dialog.querySelectorAll('[data-ad-form^=prep-runner] textarea')]:freeze&&form?[...form.querySelectorAll('input:enabled,select:enabled,textarea:enabled:not([readonly])')]:[];
    for(const field of fields){
      if(field.tagName==='TEXTAREA')field.readOnly=true;
      else field.disabled=true;
    }
    this.#busy=true;this.#message=undefined;this.#banner();
    const start=performance.now(),wall=Date.now();
    const privateSearch=pane==='research'&&(action==='research-ask'||action==='research-widen');
    const sending=action==='research-select'||action==='research-answer-confirm';
    const reviewing=pane==='research'&&(sending||['research-review','research-answer','research-cancel'].includes(action));
    const turn=reviewing?this.#state.research:undefined;
    if(pane==='research'&&['research-ask','research-widen','research-stop','research-compare'].includes(action)){
      this.#cancelResearchLease();
      this.#removeResearchHits();
      if(this.#state.research)this.#state.research={...this.#state.research,results:[],answer:undefined};
    }
    const requireCurrent=()=>{
      if(sequence!==this.#sequence||!binding.current())throw Error('The workspace changed. Reopen the current view.');
      // Renewal can replace the lease while Chat is responding. A lost turn
      // or a gap in its lease must invalidate both the preview and the reply.
      if(reviewing){
        const lease=this.#researchLease;
        if(!this.active||this.#pane!=='research'||document.hidden||!document.hasFocus()||
          !turn||this.#state.research!==turn||!lease||lease.turnId!==turn.turnId||this.#researchRemaining(lease)<=0)
          throw Error('Private evidence expired. Search again.');
      }
    };
    const call=async(op,input={})=>{
      requireCurrent();
      const controller=op==='research.select'||op==='research.answer'||op==='goal.options'||op==='goal.resourcePreview'||op==='context.revisionPreview'||op==='delivery.changeSuggest'||op==='delivery.repairSuggest'?new AbortController():undefined;
      if(controller)this.#selectionController=controller;
      try{
        const scope=pane==='research'&&!action.startsWith('research-compare')?this.#state.researchScope:undefined;
        const result=await binding.call(op,input,controller?.signal,scope);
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
        await (pane==='context'||pane==='research'?knowledgeAction:workAction)(pane,state,action,id,data,call,tool,binding);
        if(reviewing){
          if(action!=='research-cancel'&&(await call('research.check',{turnId:turn.turnId})).current!==true)
            throw Error('Evidence could not be verified.');
          requireCurrent();
        }
        if(pane==='delivery'&&state.delivery!==previous)clearPreparation(state);
      }
      if(privateSearch&&state.research?.turnId&&state.research.results?.length)this.#leaseResearch(state.research.turnId,start,wall);
      repaint=true;
    }catch(error){
      if(sequence!==this.#sequence)return;
      if(error.accessLost){this.close(false);binding.accessLost(error);return}
      if(pane==='delivery'&&['prep-runner-save','delivery-compare-confirm','delivery-patch-download','delivery-finish-partial','delivery-reverse-partial','change-send','change-save','tap-save','delivery-repair-send','delivery-repair-save','delivery-retest','delivery-checks-open','delivery-assess-checks'].includes(action))repaint=true;
      if(pane==='delivery'&&action.startsWith('prep-runner')){
        this.#dialog.querySelector(['prep-runner','prep-runner-resume'].includes(action)?'[data-runner-packet]':'[data-runner-result]')?.remove();
      }
      if(pane==='context'&&action.startsWith('revision-')||pane==='goals'&&action.startsWith('goal-resource-'))repaint=true;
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
        this.#busy=false;
        if(!binding.current())this.close();
        else if(repaint){
          const input=pane==='research'?this.#dialog.querySelector('[data-ad-form="research-ask"] [name="question"]'):null;
          const submitted=action==='research-ask'?data?.get('question'):undefined;
          const draft=input&&action!=='research-stop'&&(this.#message||input.value!==submitted)?
            {value:input.value,mode:reviewing?input.form.elements.mode.value:undefined,
              focused:document.activeElement===input,start:input.selectionStart,end:input.selectionEnd}:undefined;
          this.#paint(draft);
        }
        else this.#banner();
      }
    }
  }
}
