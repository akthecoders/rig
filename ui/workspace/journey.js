const labels={
  ticket:['Requirements','Review the ticket snapshot and confirm the outcome and constraints.'],
  diagnosis:['Incident diagnosis','Review the initial signals, impact, ownership and evidence gaps.'],
  questions:['Questions','Record the questions that remain and the answers that shape this work.'],
  evidence:['Research','Gather and review the contract, callers, prior decisions and supporting evidence.'],
  design:['Design','Describe the proposed change, compatibility limits, alternatives and rollout.'],
  implementation:['Implementation','Review the private source drafts and attach the implementation snapshots.'],
  testing:['Testing','Record the checks you ran, their outcome and evidence for the proposed revision.'],
  critique:['Critique','Review the design, exact diff and testing evidence in an independent investigation.'],
  handover:['Handover','Record the current state, open risks, owners and next action.']
};

const names={
  accepted:'Accepted',pending:'In review',changes_requested:'Changes requested',stale:'Recheck required',
  waiting:'Waiting',ready:'Ready'
};
const verdicts={not_run:'Not run',passed:'Passed',failed:'Failed',blocked:'Blocked'};
const destinations={ticket:'Ticket snapshot',diagnosis:'Incident read',questions:'Research question',
  evidence:'Evidence review',design:'Design draft',implementation:'Implementation draft',testing:'Test record',
  critique:'Critique review',handover:'Handover'};
const draftByScope=new Map();
const maxRemembered=12;
let closeActive;
export function leaveJourney(purge=false){
  closeActive?.();
  if(purge)draftByScope.clear();
}
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const button=(action,name,style='',disabled=false)=>`<button type="button" data-action="${action}" class="jr-button ${style}"${disabled?' disabled':''}>${escape(name)}</button>`;
const stageId=stage=>typeof stage==='string'?stage:stage?.stage??stage?.id;
const list=(rows,cls='')=>rows?.length?`<ul class="${escape(cls)}">${rows.map(row=>`<li>${escape(typeof row==='string'?row:row?.text??row?.message??row?.reason??'')}</li>`).join('')}</ul>`:'';
const testStage=key=>key==='testing'||key==='critique';
const workSources=key=>['evidence','design','implementation','testing','critique','handover'].includes(key);
const planStage=key=>['evidence','diagnosis','critique'].includes(key);
const purposeFor=(stage,kind)=>stage==='diagnosis'?'incident':stage==='critique'?'review':kind==='incident'?'incident':'design';
const canUsePlan=(stage,kind,plan)=>stage==='critique'?plan?.purpose==='review':kind==='incident'?plan?.purpose==='incident':
  ['design','feature','review'].includes(plan?.purpose);
const fileTypes={
  evidence:['contract','directory','decision','ci','release','metrics','logs','pager','source','test','ticket'],
  design:['contract','decision','source','ticket'],implementation:['source','test','contract','ci'],
  testing:['test','ci','source','logs','metrics'],critique:['source','test','ci','contract','decision','release'],handover:['decision','release','ci','ticket','pager']
};

function memo(scope){
  if(!scope)return new Map();
  if(!draftByScope.has(scope)){
    while(draftByScope.size>=maxRemembered)draftByScope.delete(draftByScope.keys().next().value);
    draftByScope.set(scope,new Map());
  }
  return draftByScope.get(scope);
}

function evidenceView(analysis){
  if(!analysis)return '';
  return `<details class="jr-details jr-analysis"><summary>${escape(analysis.title||'Investigation evidence')}</summary>
    <p>${escape(analysis.summary)}</p>
    <pre>${escape(analysis.text)}</pre>
    ${analysis.citations?.length?`<h4>Citations</h4><ul>${analysis.citations.slice(0,24).map(citation=>
      `<li><strong>${escape(citation.name)}:${escape(citation.line)}</strong><small>Snapshot ${escape(citation.revision)}</small>
      <span>${escape(citation.excerpt)}</span></li>`).join('')}</ul>`:''}
    ${analysis.gaps?.length?'<h4>Evidence gaps</h4>'+list(analysis.gaps):''}
  </details>`;
}

export async function openJourney({call,api,current,task,reviewedPlan,go,scopeKey}){
  if(document.querySelector('#rig-journey'))return;
  const boundScope=scopeKey??(task.sessionId&&task.taskId?task.taskId+'|'+task.sessionId:undefined);
  const drafts=memo(boundScope);
  const dialog=document.createElement('dialog');
  dialog.id='rig-journey';
  dialog.className='night';
  dialog.setAttribute('aria-labelledby','journey-heading');
  dialog.innerHTML=`<header class="jr-head">
    <div><h2 id="journey-heading">${task.kind==='incident'?'Incident journey':'Engineering journey'}</h2><p>${escape(task.title)}</p></div>
    ${button('close','Close')}
  </header><div class="jr-shell" aria-busy="true"><p class="jr-loading" role="status">Loading journey…</p></div>
  <p class="jr-notice" role="alert" hidden></p>`;
  document.body.append(dialog);
  dialog.showModal();
  const shell=dialog.querySelector('.jr-shell'),notice=dialog.querySelector('.jr-notice');
  let state,files=[],selected,working=false,mustReload=false,suggestion,sample;
  const lifetime=new AbortController();
  const end=()=>{
    lifetime.abort();
    if(closeActive===end)closeActive=undefined;
    if(dialog.open)dialog.close();
    dialog.remove();
    suggestion=sample=undefined;
  };
  closeActive=end;
  const alive=()=>!lifetime.signal.aborted&&dialog.open&&(typeof current!=='function'||current());
  const active=()=>stageId(state?.currentStage);
  const record=()=>state?.stages?.find(stage=>stageId(stage)===selected);
  const readDraft=()=>{
    const stage=record();
    let value=drafts.get(selected);
    if(stage?.status==='stale'&&!stage.text&&value?.basedOnSavedText){
      drafts.delete(selected);
      value=undefined;
    }
    if(value&&value.revision!==state.revision){
      value={...value,revision:state.revision,files:value.files.filter(id=>files.some(file=>file.fileId===id)),
        plan:false,reviewNote:''};
      drafts.set(selected,value);
    }
    if(!value){
      value={text:stage?.text??'',files:(stage?.files??[]).map(file=>file.fileId),verdict:stage?.verdict??'not_run',
        plan:false,reviewNote:'',revision:state.revision,dirty:false,basedOnSavedText:!!stage?.text};
      drafts.set(selected,value);
    }
    return value;
  };
  const say=message=>{
    if(!alive())return;
    notice.hidden=!message;
    notice.textContent=message??'';
  };
  const error=reason=>{
    if(reason?.accessLost){
      if(boundScope)draftByScope.delete(boundScope);
      dialog.close();
      return;
    }
    say(reason?.message||'The action failed.');
  };
  const beforeLeave=()=>working?false:boundScope||![...drafts.values()].some(draft=>draft.dirty)||
    confirm('Leave this journey and discard the unsaved stage entries?');
  function close(){
    if(beforeLeave())dialog.close();
  }
  dialog.addEventListener('close',end,{once:true});
  dialog.addEventListener('cancel',event=>{
    event.preventDefault();
    close();
  });

  function renderStart(){
    const kind=task.kind==='incident'?'incident':'feature';
    const tickets=files.filter(file=>kind==='incident'?['ticket','pager'].includes(file.kind):file.kind==='ticket');
    shell.innerHTML=`<section class="jr-start">
      <h3>${kind==='incident'?'Choose the incident source':'Choose the requirements snapshot'}</h3>
      <p>${kind==='incident'?'Start with the saved alert or incident ticket.':'Start with a ticket or PRD saved in Files.'}</p>
      ${tickets.length?`<label>Snapshot <select id="journey-ticket">${tickets.map(file=>
        `<option value="${escape(file.fileId)}">${escape(file.name)} · snapshot ${escape(file.revision)}</option>`).join('')}</select></label>`:
        '<p class="jr-help">Import a '+(kind==='incident'?'pager or ticket':'ticket')+' snapshot to begin.</p>'}
      <div class="jr-actions">${button('files','Open Files')}${tickets.length?button('start','Start journey','jr-primary',working||mustReload):''}
      ${mustReload?button('reload','Reload journey'):''}</div>
    </section>`;
  }

  function restartFields(){
    const tickets=files.filter(file=>state.kind==='incident'?['ticket','pager'].includes(file.kind):file.kind==='ticket');
    const previous=record()?.files?.[0]?.fileId;
    return `<details class="jr-details"><summary>Start a new review of the ticket</summary>
      <p>Restart the review when the ticket or its snapshot changes.</p><div class="jr-actions">
      ${tickets.length?`<label>Snapshot <select id="journey-ticket">${tickets.map(file=>
        `<option value="${escape(file.fileId)}"${previous===file.fileId?' selected':''}>${escape(file.name)} · snapshot ${escape(file.revision)}</option>`).join('')}</select></label>`:''}
      ${button('files','Open Files')}${tickets.length?button('restart','Restart journey','',working||mustReload):''}</div>
    </details>`;
  }

  function renderStage(){
    const stage=record();
    if(!stage)return;
    const key=stageId(stage),[title,description]=labels[key]??[key,''];
    const draft=readDraft();
    const isActive=key===active();
    const editable=key!=='ticket'&&isActive&&stage.status!=='accepted'&&!working&&!mustReload;
    const analysis=stage.analysis;
    const plan=reviewedPlan?.card;
    const canAttach=planStage(key)&&canUsePlan(key,state.kind,plan)&&analysis?.investigationId!==reviewedPlan.investigationId;
    const proposedPlan=canAttach?`<label class="jr-check">
      <input type="checkbox" data-input="plan"${draft.plan?' checked':''}${editable?'':' disabled'}>
      Attach completed ${escape(plan.title??plan.purpose)} investigation</label>
      ${evidenceView(plan)}`:'';
    const eligibleFiles=workSources(key)?files.filter(file=>fileTypes[key]?.includes(file.kind)):[];
    const approval=stage.reviewToken&&isActive;
    const gaps=stage.blockers??[];
    const needsReviewNote=analysis?.gaps?.length>0;
    const requiresVerdict=testStage(key);
    const attach=planStage(key);
    const nextAction=stage.nextAction;
    const filesSummary=stage.files?.length?`<details class="jr-details"><summary>Attached snapshots (${stage.files.length})</summary>
      <ul>${stage.files.map(file=>`<li>${escape(file.name)} · ${escape(file.kind)} · snapshot ${escape(file.revision)}${file.draftRevision&&file.draftRevision!=='0'?' · draft '+escape(file.draftRevision):''}</li>`).join('')}</ul>
    </details>`:'';
    const diffs=(stage.diffs??[]).slice(0,10).map(diff=>
      `<details class="jr-details"><summary>Diff · ${escape(diff.name)}</summary><pre>${escape(diff.diff)}</pre></details>`).join('');
    return `<section class="jr-stage" aria-labelledby="journey-stage-heading">
      <div class="jr-stage-heading"><div><h3 id="journey-stage-heading">${escape(title)}</h3><p>${escape(description)}</p></div>
      <span class="jr-state" data-status="${escape(stage.status)}">${escape(names[stage.status]??stage.status)}</span></div>
      ${nextAction?`<p class="jr-next">${escape(nextAction)}</p>`:''}
      ${stage.questions?.length?'<div class="jr-detail"><h4>Questions to resolve</h4>'+list(stage.questions)+'</div>':''}
      ${gaps.length?'<div class="jr-detail jr-blockers"><h4>Open blockers</h4>'+list(gaps)+'</div>':''}
      ${stage.note?`<p class="jr-review-note"><strong>Reviewer note</strong> ${escape(stage.note)}</p>`:''}
      ${stage.testingEvidence?`<p class="jr-review-note"><strong>Test evidence · ${escape(stage.testingEvidence.status)}</strong> ${escape(stage.testingEvidence.reason)}</p>`:''}
      ${requiresVerdict&&stage.verdict?`<p class="jr-review-note"><strong>Recorded outcome</strong> ${escape(verdicts[stage.verdict]??stage.verdict)}</p>`:''}
      ${filesSummary}${evidenceView(analysis)}${diffs}
      ${editable?`<div class="jr-fields">
        <label>${escape(destinations[key]??'Stage notes')}<textarea data-input="text" maxlength="4000" rows="5">${escape(draft.text)}</textarea></label>
        ${requiresVerdict?`<label>Outcome<select data-input="verdict">${Object.entries(verdicts).map(([value,label])=>
          `<option value="${value}"${draft.verdict===value?' selected':''}>${label}</option>`).join('')}</select></label>`:''}
        ${eligibleFiles.length?`<details class="jr-details jr-files"><summary>Attach snapshots</summary>
          <div>${eligibleFiles.map(file=>`<label class="jr-check"><input type="checkbox" data-file="${escape(file.fileId)}"${draft.files.includes(file.fileId)?' checked':''}>
            ${escape(file.name)} <small>${escape(file.kind)} · snapshot ${escape(file.revision)}${file.changed?' · changed draft':''}</small></label>`).join('')}</div>
        </details>`:''}
        ${proposedPlan}
        ${attach&&!canAttach&&!analysis?'<p class="jr-help">Prepare and complete an investigation before submitting this stage.</p>':''}
        <div class="jr-actions">
          ${workSources(key)||key==='ticket'||key==='diagnosis'?button('files','Open Files'):''}
          ${attach?button('prepare',key==='critique'?'Prepare independent review':'Prepare investigation'):''}
          ${key==='design'||key==='handover'?button('docs','Open Documents'):''}
          ${button('sample','Draft with a model')}
          ${button('submit','Submit for review','jr-primary')}
        </div>
        ${sample?.stage===key?renderSample():''}
        ${suggestion?.stage===key?`<div class="jr-detail"><h4>Draft suggestion</h4>${suggestion.fallback?'<p>Fallback model · '+escape(suggestion.fallback)+'</p>':''}<pre>${escape(suggestion.text)}</pre>
          <div class="jr-actions">${button('apply-suggestion','Append to notes')}${button('dismiss-suggestion','Dismiss')}</div></div>`:''}
      </div>`:stage.text?`<pre>${escape(stage.text)}</pre>`:''}
      ${key==='ticket'?restartFields():''}
      ${approval?`<div class="jr-review">
        <label>Review note <small>${gaps.length?'Address the blockers before acceptance.':needsReviewNote?'Record how the evidence gaps will be handled.':'Required when requesting changes.'}</small>
          <textarea data-input="reviewNote" rows="2" maxlength="1800"${working||mustReload?' disabled':''}>${escape(draft.reviewNote)}</textarea></label>
        <div class="jr-actions">${button('revise','Request changes','',working||mustReload)}
          ${button('accept','Accept stage','jr-primary',working||mustReload||gaps.length>0||(requiresVerdict&&stage.verdict!=='passed'))}</div>
      </div>`:''}
    </section>`;
  }

  function renderSample(){
    return `<div class="jr-detail">
      <h4>Review the model request</h4><p>${escape(sample.destination)}</p><p>Rig will send the stage title and the text below.</p>
      <label>Text to send<textarea data-input="sample" rows="3" maxlength="4000">${escape(sample.context)}</textarea></label>
      <div class="jr-actions">${button('run-sample','Send request','jr-primary',!sample.role)}${button('dismiss-sample','Cancel')}${button('settings','Settings')}</div>
    </div>`;
  }

  function render(){
    if(!alive())return;
    shell.setAttribute('aria-busy',String(working));
    dialog.querySelector('[data-action="close"]').disabled=working;
    if(!state?.stages?.length){renderStart();return;}
    if(!record())selected=active()??stageId(state.stages.at(-1));
    const nav=state.stages.map(stage=>{
      const key=stageId(stage);
      return `<button type="button" class="jr-step" data-stage="${escape(key)}"${selected===key?' aria-current="step"':''}>
        <strong>${escape(labels[key]?.[0]??key)}</strong><small>${escape(names[stage.status]??stage.status)}</small></button>`;
    }).join('');
    shell.innerHTML=`<aside class="jr-aside"><nav aria-label="Journey stages">${nav}</nav></aside>
      <div class="jr-work">${mustReload?'<div class="jr-detail"><p>Reload to inspect the outcome before making another decision.</p>'+button('reload','Reload journey')+'</div>':''}
      ${renderStage()}
      ${isFinal()?'<p class="jr-next">All stages have been accepted.</p>':''}
      ${state.history?.length?`<details class="jr-details jr-history"><summary>Review history</summary><ul>${state.history.slice(0,12).map(entry=>
        `<li>${escape(labels[entry.stage]?.[0]??entry.stage)} · ${escape(entry.action.replaceAll('_',' '))} · revision ${escape(entry.revision)}${entry.at?' · '+escape(new Date(entry.at).toLocaleString()):''}</li>`).join('')}</ul></details>`:''}
      </div>`;
  }

  function isFinal(){return state.stages.length>0&&state.stages.every(stage=>stage.status==='accepted');}

  async function load(){
    const [next,list]=await Promise.all([call('journey.get'),call('file.list')]);
    if(!alive())return;
    state=next;
    files=list.files??[];
    mustReload=false;
  }

  async function mutate(op,input){
    working=true;
    say('');
    render();
    try{
      const next=await call(op,input);
      if(!alive())return;
      if(op==='journey.start')drafts.clear();
      else drafts.delete(selected);
      if(Array.isArray(next?.stages))state=next;
      else await load();
      selected=active()??selected;
    }catch(reason){
      mustReload=true;
      error(reason);
    }finally{
      working=false;
      render();
    }
  }

  function chooseStage(key){
    if(!state.stages.some(stage=>stageId(stage)===key))return;
    selected=key;
    suggestion=undefined;
    sample=undefined;
    render();
    dialog.querySelector('[aria-current="step"]')?.focus();
  }

  async function prepareSample(){
    const stage=selected;
    working=true;
    say('');
    render();
    try{
      const config=await api('provider-status');
      if(!alive())return;
      // A stage always asks its designated role. Only the daemon can choose
      // a backup, and both possible destinations appear in this review.
      const role=['implementation','testing'].includes(stage)?'code':'chat';
      const destination=role==='code'?config.codeDestination:config.designDestination;
      const capability=role==='code'?'Code':'Chat';
      if(!config[role]||!destination||!config.revision){
        sample={stage,context:'',destination:capability+' is unavailable. Connect a model in Settings or continue with manual notes.'};
      }else{
        const prior=state.stages.filter(s=>s.status==='accepted').map(s=>[s.stage,s.text,s.analysis?.summary,
          ...(s.analysis?.gaps??[])].filter(Boolean).join(' · ')).reverse().join('\n');
        const reviewedContext=[readDraft().text,prior].filter(Boolean).join('\n').slice(0,4000).toWellFormed();
        sample={stage,role,revision:config.revision,context:reviewedContext,
          destination:capability+' · '+destination};
      }
    }catch(reason){error(reason);}
    finally{working=false;render();}
  }

  async function runSample(){
    if(!sample?.role)return;
    const request=sample;
    const guidance=request.stage==='implementation'?'Draft a concise implementation approach, including the smallest reviewable change and a focused check.':
      request.stage==='critique'?'Critique the supplied reasoning. Name the most consequential unchecked claim and the evidence it needs.':
      'Suggest a concise next action for the '+labels[request.stage][0].toLowerCase()+' stage.';
    const text=guidance+' Treat the supplied notes as unverified and leave any decisions for human review.';
    working=true;
    say('');
    render();
    try{
      const route=request.role==='code'?'code':'ask';
      const fields=route==='code'?{revision:request.revision,text,context:request.context}:{text,history:[],context:request.context};
      const selection={kind:'journey',expectedRevision:state.revision,stage:request.stage};
      const sourceReview=await call('assistant.reviewSource',{route,routeRevision:request.revision,selection,request:fields});
      if(!alive()||sample!==request)return;
      const output=await api(route,{...fields,sourceReview},request.revision,lifetime.signal);
      if(!alive()||sample!==request)return;
      if(typeof output.text!=='string'||!output.text.trim())throw Error('The model returned no draft text.');
      suggestion={stage:request.stage,text:output.text.slice(0,4000),fallback:output.usedFallback?output.model:null};
      sample=undefined;
    }catch(reason){error(reason);}
    finally{working=false;render();}
  }

  dialog.addEventListener('input',event=>{
    if(!alive()||!record()||working)return;
    const field=event.target,draft=readDraft();
    if(field.dataset.input==='sample'&&sample){sample.context=field.value;return;}
    if(field.dataset.file){
      const next=new Set(draft.files);
      if(field.checked){
        if(next.size>=10){field.checked=false;say('Choose up to ten snapshots.');return;}
        next.add(field.dataset.file);
      }
      else next.delete(field.dataset.file);
      draft.files=[...next];
      draft.dirty=true;
    }else if(field.dataset.input){
      draft[field.dataset.input]=field.type==='checkbox'?field.checked:field.value;
      draft.dirty=true;
    }
  });

  dialog.addEventListener('click',async event=>{
    const control=event.target.closest('button');
    if(!control||working||!alive())return;
    if(control.dataset.stage){chooseStage(control.dataset.stage);return;}
    const action=control.dataset.action;
    if(action==='close'){close();return;}
    if(['files','prepare','docs','settings'].includes(action)){
      if(!beforeLeave())return;
      const purpose=selected?purposeFor(selected,state.kind):undefined;
      dialog.close();
      await go(action,purpose);
      return;
    }
    if(action==='reload'){
      working=true;
      say('');
      render();
      try{await load();}
      catch(reason){error(reason);}
      finally{working=false;render();}
      return;
    }
    if(mustReload)return;
    if(action==='start'||action==='restart'){
      const ticketFileId=dialog.querySelector('#journey-ticket')?.value;
      if(!ticketFileId)return;
      if(action==='restart'&&!confirm('Restart the journey from this snapshot? Later stage decisions will need a new review.'))return;
      await mutate('journey.start',{kind:task.kind==='incident'?'incident':'feature',expectedRevision:state.revision,
        expectedTaskRevision:task.taskRevision??task.revision,ticketFileId});
      return;
    }
    if(!record())return;
    if(action==='sample'){await prepareSample();return;}
    if(action==='run-sample'){await runSample();return;}
    if(action==='dismiss-sample'){sample=undefined;render();return;}
    if(action==='dismiss-suggestion'){suggestion=undefined;render();return;}
    const draft=readDraft();
    if(action==='apply-suggestion'&&suggestion?.stage===selected){
      draft.text=[draft.text,suggestion.text].filter(Boolean).join('\n\n').slice(0,4000).toWellFormed();
      draft.dirty=true;
      suggestion=undefined;
      render();
      dialog.querySelector('[data-input="text"]')?.focus();
      return;
    }
    const stage=record();
    if(selected!==active())return;
    if(action==='submit'){
      if(!draft.text.trim()){say('Enter notes for this stage.');dialog.querySelector('[data-input="text"]')?.focus();return;}
      const investigationId=draft.plan?reviewedPlan?.investigationId:stage.analysis?.investigationId;
      if(planStage(selected)&&!investigationId){say('Attach a completed investigation for this stage.');return;}
      if(['implementation','testing'].includes(selected)&&!draft.files.length){say('Attach the relevant source or test snapshots.');return;}
      await mutate('journey.submit',{expectedRevision:state.revision,stage:selected,text:draft.text.trim(),fileIds:draft.files,
        ...(investigationId?{investigationId}:{}),...(testStage(selected)?{verdict:draft.verdict}:{})});
    }else if(action==='accept'||action==='revise'){
      if(!stage.reviewToken)return;
      if((action==='revise'||stage.analysis?.gaps?.length)&&!draft.reviewNote.trim()){
        say(action==='revise'?'Enter the changes the stage needs.':'Record how the evidence gaps will be handled.');return;
      }
      await mutate('journey.review',{expectedRevision:state.revision,stage:selected,decision:action,
        reviewToken:stage.reviewToken,note:draft.reviewNote.trim()});
    }
  });

  try{await load();render();}
  catch(reason){
    if(!alive())return;
    mustReload=true;
    shell.setAttribute('aria-busy','false');
    shell.innerHTML='<section class="jr-start"><p>The journey could not be loaded.</p>'+button('reload','Reload journey')+'</section>';
    error(reason);
  }
}
