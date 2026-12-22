import {changeView,changeAction,deliveryChoices,tapView,tapAction,testReportFormats} from './adaptive-change.js';
import {updateBytes} from './files.js';
import {priorityView,priorityAction} from './adaptive-priority.js';
import {resourceMethod} from './adaptive-knowledge.js';
import {readbackMatches,readbackTitle,comparisonLine,patchRehearsalSummary,operatorReferenceText} from './checkout-readback.js';

const criterionTypes=[['research','Research question'],['human','Engineer decision'],['contains','Exact text present'],['absent','Exact text absent']];
const checkStatus=value=>({reported_passed:'Passed',reported_failed:'Failed',reported_pending:'Pending',reported_cancelled:'Cancelled'})[value]??pretty(value);
const parameterTypes=[['text','Text'],['integer','Integer'],['boolean','Yes or no'],['choice','Choice']];
const stepActions=[['read','Read'],['compare','Compare'],['record','Record']];
const pretty=value=>String(value??'').replaceAll('_',' ').replace(/^./,letter=>letter.toUpperCase());
const options=(files,kind)=>[['','No attachment'],...files.filter(file=>file.kind===kind&&!file.hasDraft).map(file=>[file.fileId,file.name])];
const lines=value=>value?.join('\n')??'';
const integer=value=>value===''||value===null?undefined:Number(value);
const list=(value,t)=>t.lines(String(value??'').replaceAll(',','\n'));
const required='required maxlength="2000"';

function skillSummary(row){
  if(row.withdrawn)return 'Withdrawn';
  if(!row.activeRevision)return 'Review pending · Candidate revision '+row.candidateRevision;
  if(row.activeRevision===row.candidateRevision)return 'Approved · Active revision '+row.activeRevision;
  return 'Correction pending review · Candidate revision '+row.candidateRevision+
    ' · Active revision '+row.activeRevision+(row.activeTitle?' · '+row.activeTitle:'');
}

function entrySummary(row,key){
  if(key==='skillId')return skillSummary(row);
  // The compact goal list has no criterion types. Describe only the verdict.
  const label=key==='goalId'&&row.status==='verified'?'Criteria satisfied':pretty(row.status??row.lastAction??'Draft');
  return label+' · Revision '+row.revision;
}

function sectionList(title,action,rows,key,name,t){
  return `<div class="ad-section"><div class="ad-row"><h3>${title}</h3>${t.btn(action,'New '+name,{primary:true})}</div>
    <div class="ad-cards">${rows?.map(row=>`<article class="ad-card ad-row"><div>
      <strong>${t.esc(row.title??row.outcome??(key==='skillId'?'Skill ':'Bundle ')+String(row[key]).slice(0,8))}</strong>
      <small>${t.esc(entrySummary(row,key))}</small></div>
      ${t.btn(key==='goalId'?'goal-open':key==='skillId'?'skill-open':'delivery-open','Open',{id:row[key]})}</article>`).join('')||'<p class="ad-empty">No entries in this workspace yet.</p>'}</div></div>`;
}

function goalForm(s,t){
  const {field,area,select,btn,submit,esc}=t;
  const draft=s.goalForm;
  return `<form data-ad-form="goal-save" class="ad-section ad-fields">
    <h3>${s.goal?'Revise goal':'Open a goal'}</h3>${area('outcome','Desired outcome',draft.outcome,required)}
    ${draft.brief?`<p class="ad-card">Requirement · ${esc(draft.name)} · revision ${esc(draft.brief.revision)} · draft ${esc(draft.brief.draftRevision)}.
      This snapshot is excluded from supporting evidence. Review each proposed check before saving.
      ${draft.omitted?esc(draft.omitted)+' other lines were omitted.':''}</p>`:''}
    <div class="ad-row"><h4>Acceptance criteria</h4>${btn('goal-add-criterion','Add criterion',{disabled:draft.criteria.length>=6})}</div>
    ${draft.criteria.map((row,i)=>`<fieldset class="ad-card ad-fields"><legend>Criterion ${i+1}</legend>
      ${select('type'+i,'Type',criterionTypes,row.type)}${area('query'+i,'Question, decision or exact text',row.query,
        draft.criteria.length===1?'maxlength="2000" placeholder="For research, leave blank to use the desired outcome"':required)}
      ${i?select('after'+i,'Start after',[['','No prerequisite'],...draft.criteria.slice(0,i).map((_,j)=>[String(j+1),'Check '+(j+1)+' is satisfied'])],String(row.after??'')):''}
      <label><input type="checkbox" name="compare${i}" ${row.crossCheck?'checked':''}> Research · Look for a second distinct passage</label>
      ${field('kind'+i,'Limit to source kind',row.sourceKind??'','maxlength="60"')}
      ${field('age'+i,'Maximum evidence age in seconds',row.maxAgeSeconds??'','type="number" min="1" max="2592000"')}
      ${s.files?.length?`<details><summary>Choose exact snapshots</summary><div class="ad-checklist">${s.files.map(file=>
        `<label><input type="checkbox" name="source${i}" value="${esc(file.fileId)}" ${row.sourceIds?.includes(file.fileId)?'checked':''}><span>${esc(file.name)}</span></label>`).join('')}</div></details>`:''}
      ${row.sourceIds?.some(id=>!s.files.some(file=>file.fileId===id))?'<small>Source selections outside this file list are retained.</small>':''}
      ${draft.criteria.length>1?btn('goal-remove-criterion','Remove criterion',{id:i}):''}
    </fieldset>`).join('')}
    ${s.goal?'':`<details class="ad-card"><summary>Read budget</summary><div class="ad-fields">
      ${field('calls','Maximum snapshot reads',draft.calls??12,'type="number" min="1" max="12" required')}
      ${field('bytes','Maximum bytes',draft.bytes??2097152,'type="number" min="1" max="2097152" required')}</div></details>`}
    <div class="ad-actions">${submit('Save goal')}${btn('goal-edit-cancel','Cancel')}</div>
  </form>`;
}

const canFindOptions=goal=>!!goal?.reviewToken&&['open','preview','partial','blocked'].includes(goal.status);
const currentOptions=(goal,result)=>canFindOptions(goal)&&result?.version===1&&result.goalId===goal.goalId&&
  result.revision===goal.revision&&result.reviewToken===goal.reviewToken&&
  Number.isSafeInteger(result.expiresAt)&&result.expiresAt>Date.now();
const canCompareNames=result=>!result.compared&&typeof result.catalog.token==='string'&&
  !!result.catalog.token.trim()&&result.catalog.sources.length>0;

function filterFields(filter){
  const resourceFilter=filter?.text.trim()??'';
  if(!resourceFilter)return {};
  if(resourceFilter.length>96||!/^[\p{L}\p{N} ._-]+$/u.test(resourceFilter)||!/[\p{L}\p{N}]/u.test(resourceFilter))
    throw Error('Use up to 96 characters with at least one letter or number. Spaces, dots, hyphens and underscores are allowed.');
  return {resourceFilter};
}

function goalOptionsView(s,{esc,btn}){
  const result=s.goalOptions;
  if(!currentOptions(s.goal,result))return '';
  const {catalog,checks,preview}=result;
  if(preview)return `<section class="ad-card ad-fields" data-goal-options>
    <h3>Review supplied text · ${esc(preview.name)}</h3>
    <small>${esc(preview.source)} · ${esc(preview.endpoint)} · ${esc(preview.mimeType)} · ${esc(resourceMethod(preview))}</small>
    <p>Treat the text as untrusted. Keeping it stores a private copy for this goal, replaces any earlier copy, and resets affected decisions. The text stays out of design requests and reports.</p>
    <pre class="ad-wrap" tabindex="0">${esc(preview.text)}</pre>
    <div class="ad-actions">${btn('goal-resource-save','Keep private copy',{primary:true})}${btn('goal-resource-dismiss','Discard preview')}</div>
  </section>`;
  return `<section class="ad-card ad-fields" data-goal-options>
    <div class="ad-row"><h3>Options for this goal</h3><small>MCP · ${esc(pretty(catalog.status))}</small></div>
    <p>Suggestions grant no access, run no tools and add no evidence.</p>
    ${checks.map(check=>`<article class="ad-card">
      <h4>Check ${esc(check.number)} · ${esc(s.goal.criteria[check.number-1].query)}</h4>
      <p>${esc(check.advice)}</p>
      ${check.skills.length?`<p>Recheck these conditions in Private skills before using a skill.</p>
        <ul>${check.skills.map(skill=>`<li><strong>${esc(skill.title)}</strong> · Revision ${esc(skill.revision)}
          ${skill.requires.length?'<small>Requires '+esc(skill.requires.join(', '))+'</small>':''}
          ${skill.excludes.length?'<small>Excludes '+esc(skill.excludes.join(', '))+'</small>':''}</li>`).join('')}</ul>`:''}
      ${result.compared&&check.connectors.length?`<p>Advertised MCP names</p>
        <ul>${check.connectors.map(item=>`<li>${esc(item.name)} · ${esc(item.kind)} · ${esc(item.source)}</li>`).join('')}</ul>`:''}
    </article>`).join('')||'<p>No open checks to compare.</p>'}
    ${catalog.sources.length?'<small>MCP sources · '+esc(catalog.sources.join(', '))+'</small>':''}
    ${canCompareNames(result)?`<p>Request metadata from these sources and compare names locally. Your goal text stays in Rig.</p>
      <div class="ad-actions">${btn('goal-connectors','Compare MCP names')}</div>`:''}
    ${result.compared&&catalog.matchedResources===0?'<p role="status">No matching text resources. Try fewer terms or clear the filter and find options again.</p>':''}
    ${result.compared&&catalog.resources?.length?`<h4>Available text resources</h4>
      ${catalog.matchedResources!==undefined?`<p role="status">Showing ${catalog.resources.length} of ${esc(catalog.matchedResources)} matches, with exact titles first.${catalog.omittedResources?' Add another term to narrow the list.':''}</p>`:
        catalog.omittedResources?`<p>Showing the first ${catalog.resources.length}, with goal matches first. Filter by source or title to find ${esc(catalog.omittedResources)} more.</p>`:''}
      <p>Preview rechecks the catalog and uses the displayed method once for the selected record. Your goal stays in Rig.</p>
      ${catalog.resources.map((item,i)=>`<article class="ad-card"><strong>${esc(item.name)}</strong>
        <small>${esc(item.source)} · ${esc(item.endpoint)} · ${esc(item.mimeType)}</small>
        <p>Method · ${esc(resourceMethod(item))}</p>
        ${btn('goal-resource-read',item.readMethod?'Call rig_read_record once for '+item.name:'Preview '+item.name,{id:String(i)})}</article>`).join('')}`:''}
  </section>`;
}

function savedResources(s,{esc,btn}){
  if(!s.goal.resources?.length)return '';
  return `<section class="ad-card ad-fields"><h3>Private copies in this goal</h3>
    ${s.goal.resources.map(item=>`<article><strong>${esc(item.name)}</strong>
      <small>${esc(item.source)} · ${esc(new Date(item.observedAt).toLocaleString())} · ${esc(item.bytes)} bytes</small>
      ${s.forgetCopy===item?`<p>Remove the private text and invalidate its evidence and related decisions?</p>
        <div class="ad-actions">${btn('goal-resource-forget','Remove copy',{id:item.resourceId})}${btn('goal-resource-dismiss','Cancel')}</div>`:
        btn('goal-resource-remove','Review removal',{id:item.resourceId})}</article>`).join('')}
  </section>`;
}

function intakeView(plan,{btn,esc},goal){
  if(!plan||plan.version!==1||!plan.inputs?.length)return '';
  const date=value=>new Date(value).toISOString();
  const expired=plan.validUntil!==undefined&&Date.now()>=plan.validUntil;
  const title=!goal?'Review incident follow-up':goal.status==='cancelled'?'Stopped incident follow-up':
    goal.status==='stale'||expired?'Previous incident review':'Reviewed incident evidence';
  const checks=goal?.criteria??plan.criteria;
  return `<section class="ad-card ad-fields">
    <h3>${title}</h3>
    ${goal?'':`<p>${esc(plan.outcome)}</p>`}
    <p>Provider snapshots · All times in UTC. Recent means reported within 15 minutes of review.</p>
    <ol class="ad-plan">${plan.inputs.map(input=>`<li>
      <strong>${esc(input.transition)} · ${esc(pretty(input.freshness))} at review</strong>
      <small>Reported ${esc(input.reportedAt)} · Received ${esc(date(input.receivedAt))}</small></li>`).join('')}</ol>
    ${plan.omitted?`<small>Other receipts outside this review · ${esc(plan.omitted)}</small>`:''}
    <h4>Checks by snapshot type</h4>
    ${checks.map(check=>`<p><strong>${esc(pretty(check.sourceKind))}</strong> · ${esc(check.query)}</p>`).join('')}
    ${plan.gaps.map(gap=>`<small>${esc(gap)}</small>`).join('')}
    ${plan.validUntil!==undefined?`<small>Review expires ${esc(date(plan.validUntil))}</small>`:''}
    ${goal?'':`<p>This creates a separate private goal. Review and confirm reads separately. Nothing goes to a model.</p>
      <div class="ad-actions">${expired?'':btn('goal-intake-open','Open reviewed follow-up',{id:plan.basis,primary:true})}
      ${btn('goal-list',expired?'Review expired · Refresh':'Refresh evidence')}</div>`}
  </section>`;
}

function goalDetail(s,t){
  const {esc,btn,area,select,submit}=t;
  const goal=s.goal,budget=goal.budget;
  const stopped=goal.status==='cancelled',paused=goal.status==='paused',stale=goal.status==='stale',active=!stopped&&!paused&&!stale;
  const decision=s.goalDecision;
  const report=s.report;
  const textOnly=goal.criteria.length>0&&goal.criteria.every(c=>c.type==='contains'||c.type==='absent');
  const textSatisfied=textOnly&&goal.status==='verified';
  return `<section class="ad-section"><div class="ad-actions">${btn('goal-list',goal.intake&&(stopped||stale)?'All goals and latest evidence':'All goals')}${btn('goal-refresh','Refresh')}</div>
    <div class="ad-card ad-accent"><div class="ad-row"><small>Revision ${esc(goal.revision)}</small><span class="ad-status">${textSatisfied?'Text checks satisfied':esc(pretty(goal.status))}</span></div>
      <h3>${esc(goal.outcome)}</h3>${textSatisfied?'':`<p>${esc(goal.reason)}</p>`}
      ${textOnly?'<p>These checks cover only exact text in snapshots. They do not verify behavior. Rig did not run code or tests for this goal.</p>':''}
      <small>${budget.spentCalls} of ${budget.calls} reads · ${budget.spentBytes.toLocaleString()} of ${budget.bytes.toLocaleString()} bytes</small>
      <div class="ad-actions">${active&&!goal.intake?btn('goal-edit','Revise goal'):''}${active?btn('goal-pause','Pause'):''}
        ${paused?btn('goal-resume','Resume',{primary:true}):''}${!stopped?btn('goal-stop-prompt','Stop goal'):''}
        ${stale&&goal.brief?btn('goal-brief','Review updated requirement',{id:goal.brief.fileId}):stopped||stale?'':btn('goal-report','Prepare report')+btn('goal-design','Draft design')}</div>
      ${canFindOptions(goal)&&!decision&&!s.stopGoal?`<form class="ad-fields" data-ad-form="goal-options">
        ${t.field('resourceFilter','Filter MCP text resources by source or title (optional)',s.goalFilter?.text??'',
          'autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="payments runbook"')}
        <small>Each term must match. Rig filters names on this device. Editing clears the current options and preview.</small>
        <div class="ad-actions">${btn('goal-options','Find options')}</div>
      </form>`:''}
    </div>${intakeView(goal.intake,t,goal)}${goalOptionsView(s,t)}${savedResources(s,t)}${priorityView(s,t)}
    ${s.stopGoal?`<section class="ad-card"><h3>Stop this goal?</h3><p>Keep the recorded observations and close the goal to further reads.</p>
      <div class="ad-actions">${btn('goal-stop','Stop and keep history',{primary:true})}${btn('goal-stop-cancel','Continue goal')}</div></section>`:''}
    ${report?`<section class="ad-card ad-accent"><h3>${esc(report.title)}</h3>
      ${report.draftRequest?s.designRoute?`<div class="ad-card"><h4>Review optional model request</h4>
        <p>Chat · ${esc(s.designRoute.destination)}</p>
        <p>Only the instruction and passages below will be sent. This can include private source text.</p>
        <p>${esc(report.draftRequest.text)}</p><pre class="ad-wrap" tabindex="0">${esc(report.draftRequest.context)}</pre>
        <div class="ad-actions">${btn('goal-design-send','Send displayed request')}${btn('goal-design-dismiss','Keep local draft')}</div></div>`:
        btn('goal-design-review','Review optional Chat proposal'):''}
      ${report.blocks.map(block=>`<p class="ad-wrap">${esc(block.text)}</p>`).join('')}
      <div class="ad-actions">${btn('goal-report-save','Create private document',{primary:true})}${btn('goal-report-close','Close preview')}</div></section>`:''}
    ${s.document?`<section class="ad-card"><p>Private report saved.</p>${btn('goal-report-open','Open in Documents',{primary:true})}</section>`:''}
    <div class="ad-stack"><h3>Criteria and evidence</h3>
      ${goal.results.map((result,index)=>{
        const criterion=goal.criteria[index];
        const condition=textOnly?(criterion.type==='contains'?'Text must be present':'Text must be absent')+' · ':'';
        return `<article class="ad-card"><div class="ad-row"><strong>Check ${index+1} · ${condition}${esc(criterion.query)}</strong><span class="ad-status">${esc(pretty(result.status))}</span></div>
          ${criterion.after?'<small>Requires check '+esc(criterion.after)+'</small>':''}
          ${criterion.sourceKind||criterion.sourceIds||criterion.maxAgeSeconds?`<small>${[
            criterion.sourceKind&&'Source kind · '+criterion.sourceKind,criterion.sourceIds&&'Named snapshots · '+criterion.sourceIds.length,
            criterion.maxAgeSeconds&&'Maximum age · '+criterion.maxAgeSeconds+' seconds'].filter(Boolean).map(esc).join(' · ')}</small>`:''}
          <p>${esc(result.reason)}</p>
          ${result.evidence.length?`<details><summary>${result.evidence.length} cited ${result.evidence.length===1?'observation':'observations'}</summary>
            ${result.evidence.map((cite,i)=>`<div class="ad-card"><strong>${i+1} · ${esc(cite.name)}</strong>
              <small>Revision ${esc(cite.revision)}${cite.line?' · line '+esc(cite.line):''} · ${esc(cite.coverage)}</small>
              ${cite.excerpt?`<pre tabindex="0">${esc(cite.excerpt)}</pre>`:''}</div>`).join('')}</details>`:''}
          ${active&&!result.waiting&&['human','research'].includes(criterion.type)?btn('goal-decision-open','Record decision',{id:result.criterionId}):''}
          ${decision===result.criterionId?`<form data-ad-form="goal-decide" class="ad-fields">
            ${select('verdict','Finding',[['satisfied','Satisfied'],['disproved','Disproved']],'satisfied')}
            ${area('reason','Decision reason','','required maxlength="600"')}<div class="ad-actions">${submit('Record decision')}${btn('goal-decision-close','Cancel')}</div></form>`:''}
        </article>`;
      }).join('')}</div>
    ${active&&goal.nodes.length?`<div class="ad-card"><h3>${goal.previewId?'Reviewed read plan':'Proposed reads'}</h3>
      <ol class="ad-plan">${goal.nodes.map(node=>`<li><strong>${esc(node.name)}</strong><small>${esc(node.bytes)} bytes · Revision ${esc(node.revision)}</small><p>${esc(node.reason)}</p></li>`).join('')}</ol>
      ${goal.previewId?btn('goal-start','Read these snapshots',{primary:true}):btn('goal-preview','Review read plan',{primary:true})}</div>`:''}
    ${goal.history.length?`<details class="ad-card"><summary>History</summary><ol class="ad-plan">
      ${goal.history.map(event=>`<li><strong>${esc(pretty(event.operation.replace(/^goal\./,'')))}</strong>
        <small>Revision ${esc(event.revision)} · ${esc(new Date(event.at).toLocaleString())}</small>
        ${event.added||event.kept||event.superseded?`<p>${event.added?.length??0} added · ${event.kept?.length??0} kept · ${event.superseded?.length??0} superseded</p>`:''}</li>`).join('')}</ol></details>`:''}
  </section>`;
}

function expiryDate(expiresAt){
  return expiresAt&&expiresAt<=8640000000000000?new Date(expiresAt).toISOString().split('T')[0]:'';
}

function skillProcedure(s,t){
  const {field,area,select,btn,submit}=t,form=s.skillForm;
  const expires=expiryDate(form.expiresAt);
  return `<form data-ad-form="skill-procedure" class="ad-section ad-fields">
    <h3>${s.skill?'Propose a correction':'Teach a private skill'}</h3>
    ${field('title','Title',form.title,'required maxlength="120"')}${area('intent','What does this procedure accomplish?',form.intent,'required maxlength="600"')}
    ${s.skill?area('reason','What changed?',form.reason??'','required maxlength="600"'):''}
    <div class="ad-form-grid">
      ${area('kinds','Applicable task kinds',lines(form.applicability.taskKinds),'required placeholder="One identifier per line"')}
      ${area('requires','Required facts',lines(form.applicability.requires),'placeholder="One identifier per line"')}
      ${area('excludes','Facts that rule it out',lines(form.applicability.excludes),'placeholder="One identifier per line"')}
    </div>
    ${field('expires','Review expiry date (UTC)',expires,'type="date"')}
    <div class="ad-row"><h4>Parameters</h4>${btn('skill-add-parameter','Add parameter',{disabled:form.parameters.length>=12})}</div>
    ${form.parameters.map((entry,i)=>`<fieldset class="ad-card ad-fields"><legend>Parameter ${i+1}</legend>
      <div class="ad-form-grid">${field('parameter-name'+i,'Name',entry.name,'required maxlength="80"')}
        ${select('parameter-type'+i,'Value type',parameterTypes,entry.type)}</div>
      <div class="ad-form-grid">${field('parameter-choices'+i,'Choices for a choice parameter',entry.choices?.join(', ')??'','placeholder="Comma-separated identifiers"')}
        ${field('parameter-min'+i,'Minimum for text length or integer',entry.min??'','type="number"')}
        ${field('parameter-max'+i,'Maximum for text length or integer',entry.max??'','type="number"')}</div>
      ${btn('skill-remove-parameter','Remove parameter',{id:i})}
    </fieldset>`).join('')}
    <div class="ad-row"><h4>Procedure steps</h4>${btn('skill-add-step','Add step',{disabled:form.steps.length>=12})}</div>
    ${form.steps.map((step,i)=>`<fieldset class="ad-card ad-fields"><legend>Step ${i+1}</legend>
      ${select('step-action'+i,'Operation',stepActions,step.action)}${area('step-instruction'+i,'Instruction',step.instruction,'required maxlength="600"')}
      <div class="ad-form-grid">${field('step-control'+i,'Semantic control',step.control,'required maxlength="80" placeholder="For example, results.table"')}
        ${field('step-version'+i,'Expected control revision',step.controlRevision,'required maxlength="80"')}
        ${field('step-outcome'+i,'Expected outcome identifier',step.expectedOutcome,'required maxlength="80"')}</div>
      ${field('step-parameters'+i,'Parameter names used',step.parameterNames.join(', '),'placeholder="Comma-separated names"')}
      ${form.steps.length>1?btn('skill-remove-step','Remove step',{id:i}):''}
    </fieldset>`).join('')}
    <div class="ad-actions">${submit('Describe demonstration')}${btn('skill-edit-cancel','Cancel')}</div>
  </form>`;
}

function inputFields(lesson,input,prefix,t,{blank=false,fixedKind=false}={}){
  const {field,area,select}=t;
  const parameters=lesson.parameters.map((entry,index)=>{
    const name=prefix+'value'+index,label=entry.name,value=blank?'':input?.values?.[entry.name]??'';
    if(entry.type==='boolean')return select(name,label,[['','Choose'],['true','Yes'],['false','No']],String(value));
    if(entry.type==='choice')return select(name,label,[['','Choose'],...entry.choices.map(key=>[key,key])],value);
    return field(name,label,value,entry.type==='integer'?'type="number"':'maxlength="320"');
  });
  return `<div class="ad-fields">
    ${field(prefix+'kind','Task kind',input?.taskKind??'',fixedKind?'readonly':'required maxlength="80" list="ad-task-kinds"')}
    ${area(prefix+'facts','Observed facts',lines(input?.facts),'placeholder="One identifier per line"')}
    ${parameters.length?`<div class="ad-form-grid">${parameters.join('')}</div>`:''}
    ${controlSteps(lesson).map((step,i)=>`<div class="ad-form-grid">
      ${field(prefix+'control'+i,step.control+' revision',input?.controls?.[step.control]??'','maxlength="80" placeholder="Leave blank if absent"')}
      ${field(prefix+'outcome'+i,step.control+' observed outcome',input?.observedOutcomes?.[step.control]??'','maxlength="80" placeholder="Optional identifier"')}
    </div>`).join('')}
  </div>`;
}

const controlSteps=lesson=>[...new Map(lesson.steps.map(step=>[step.control,step])).values()];
const seedInput=lesson=>({taskKind:lesson.applicability.taskKinds[0]??'',facts:lesson.applicability.requires,values:{},
  controls:Object.fromEntries(controlSteps(lesson).map(step=>[step.control,step.controlRevision]))});
const skillStep=()=>({action:'read',instruction:'',control:'',controlRevision:'',expectedOutcome:'',parameterNames:[]});

function skillForm(s,t){
  if(s.skillMode==='procedure')return skillProcedure(s,t);
  const {btn,submit}=t;
  return `<form class="ad-section ad-fields" data-ad-form="skill-save">
    <h3>Record the demonstrated inputs</h3>
    ${s.templateSource?'<p>Based on your saved demonstration, revision '+t.esc(s.templateSource.revision)+'. If the recording changes, reopen it before saving. The draft only provides guidance after review.</p>':''}<p>Use values from the completed task and the control revisions you observed.</p>
    <datalist id="ad-task-kinds">${s.skillForm.applicability.taskKinds.map(kind=>`<option value="${t.esc(kind)}"></option>`).join('')}</datalist>
    ${inputFields(s.skillForm,s.skillDemo??seedInput(s.skillForm),'demo',t)}
    <div class="ad-actions">${submit('Save skill draft')}${btn('skill-back-procedure','Back to procedure')}</div>
  </form>`;
}

function skillDetail(s,t){
  const {esc,btn,submit}=t,skill=s.skill;
  if(skill.withdrawn)return `<div class="ad-section"><h3>Skill withdrawn</h3>
    <p>This skill is unavailable for reuse.</p>${btn('skill-list','All skills')}</div>`;
  const candidate=skill.candidate.lesson;
  const approved=skill.activeRevision===skill.candidate.revision;
  const active=approved?skill.candidate:skill.previous?.revision===skill.activeRevision?skill.previous:undefined;
  const activeLesson=active?.lesson;
  const deadline=(role,lesson)=>{
    const at=lesson?.expiresAt;
    if(at===undefined)return '';
    const date=expiryDate(at)?new Date(at).toUTCString():at+' ms since epoch';
    return `<p data-skill-expiry="${role}" data-at="${esc(at)}" role="status">
      ${role==='active'?'Active review':'Candidate'} expiry · ${esc(date)}
      <strong hidden>Expired. Propose a correction with a future expiry and review the new revision.</strong></p>`;
  };
  const cases=[
    ['fresh','Fresh task','Change a parameter or apply the same steps in a different eligible context.',
      {...candidate.demonstration},true],
    ['negative','Incompatible task','Choose an out-of-scope task kind or vary an applicability fact.',
      {...candidate.demonstration,taskKind:''},false],
    ['drift','Changed control or outcome','Remove or change a control revision, or provide an unexpected outcome.',candidate.demonstration,false]
  ];
  return `<section class="ad-section">
    <div class="ad-actions">${btn('skill-list','All skills')}${btn('skill-refresh','Refresh')}</div>
    <article class="ad-card ad-accent"><div class="ad-row"><h3>${esc(candidate.title)}</h3>
      <span class="ad-status">${approved?'Approved':active?'Correction pending review':'Review pending'}</span></div>
      <p>${esc(candidate.intent)}</p>
      ${skill.candidate.origin?.demonstration?'<p>'+(skill.candidate.origin.demonstration.adapted?'Adapted':'Copied')+' from demonstration revision '+esc(skill.candidate.origin.demonstration.revision)+'</p>':''}
      <small>Candidate revision ${esc(skill.candidate.revision)}${skill.activeRevision?' · Active revision '+esc(skill.activeRevision):''}</small>
      ${!approved&&active?'<small>Trying this skill uses the active version of '+esc(active.lesson.title)+'.</small>':''}
      ${approved?'':deadline('candidate',candidate)}${deadline('active',activeLesson)}
      ${skill.candidate.reason?`<p>${esc(skill.candidate.reason)}</p>`:''}
      <div class="ad-actions">${skill.reviewDigest?btn('skill-review-open','Review skill',{primary:true}):''}
        ${active?btn('skill-use-open',approved?'Try in this task':'Try active revision '+active.revision,{primary:approved}):''}
        ${btn('skill-correct','Propose correction')}${btn('skill-withdraw-open','Withdraw')}</div>
    </article>
    ${s.skillMode==='withdraw'?`<section class="ad-card"><h3>Withdraw this skill?</h3><p>Remove every version from private reuse.</p>
      <div class="ad-actions">${btn('skill-withdraw','Withdraw skill',{primary:true})}${btn('skill-edit-cancel','Cancel')}</div></section>`:''}
    <article class="ad-card"><h3>Applicability and procedure</h3>
      <p>${esc(candidate.applicability.taskKinds.join(', '))}</p>
      ${candidate.applicability.requires.length?`<small>Requires ${esc(candidate.applicability.requires.join(', '))}</small>`:''}
      ${candidate.applicability.excludes.length?`<small>Excludes ${esc(candidate.applicability.excludes.join(', '))}</small>`:''}
      <ol class="ad-plan">${candidate.steps.map(step=>`<li><strong>${esc(step.instruction)}</strong>
        <small>${esc(step.control)} · ${esc(step.controlRevision)} · ${esc(step.expectedOutcome)}</small></li>`).join('')}</ol>
    </article>
    ${skill.previous?`<details class="ad-card"><summary>Compare with active revision ${esc(skill.previous.revision)}</summary>
      ${t.lineList(skill.previous.lesson.steps.map(step=>step.instruction+' · '+step.controlRevision+' · '+step.expectedOutcome))}</details>`:''}
    ${s.skillMode==='review'?`<form data-ad-form="skill-review" class="ad-card ad-fields"><h3>Compare supplied examples</h3>
      <datalist id="ad-task-kinds">${candidate.applicability.taskKinds.map(kind=>`<option value="${esc(kind)}"></option>`).join('')}</datalist>
      ${cases.map(([id,title,note,input,blank])=>`<fieldset class="ad-card"><legend>${title}</legend><p>${note}</p>${inputFields(candidate,input,id,t,{blank})}</fieldset>`).join('')}
      <div class="ad-actions">${submit('Review examples and approve')}${btn('skill-edit-cancel','Cancel')}</div></form>`:''}
    ${s.skillMode==='use'&&activeLesson?`<form data-ad-form="skill-use" class="ad-card ad-fields"><h3>Check applicability in this task</h3>
      <datalist id="ad-task-kinds">${activeLesson.applicability.taskKinds.map(kind=>`<option value="${esc(kind)}"></option>`).join('')}</datalist>
      ${inputFields(activeLesson,{taskKind:s.taskKind},'use',t,{fixedKind:true})}
      <div class="ad-actions">${submit('Check and show steps')}${btn('skill-edit-cancel','Cancel')}</div></form>`:''}
    ${active&&s.skillResult?.skillId===skill.skillId&&s.skillResult.revision===active.revision?`<section class="ad-card" data-skill-result><h3>${esc(pretty(s.skillResult.status))}</h3>${t.lineList(s.skillResult.reasons)}
      ${s.skillResult.steps?`<p>Guidance for the supplied observations.</p><ol class="ad-plan">${s.skillResult.steps.map(step=>
        `<li><strong>${esc(step.instruction)}</strong><small>${esc(step.expectedOutcome)}</small>
          ${Object.keys(step.parameters).length?`<p>${esc(Object.entries(step.parameters).map(([key,val])=>key+' = '+val).join(' · '))}</p>`:''}</li>`).join('')}</ol>`:''}</section>`:''}
    ${skill.review?`<details class="ad-card"><summary>Reviewed comparisons</summary><ul>${skill.review.comparisons.map(record=>
      `<li>${esc(pretty(record.kind))} · ${esc(record.candidate.status)}${record.previous?' · Previous '+esc(record.previous.status):''}</li>`).join('')}</ul></details>`:''}
  </section>`;
}

function deliveryRequirements(s){
  return (s.files??[]).filter(file=>['ticket','decision'].includes(file.kind)&&!file.hasDraft&&!file.conflict&&
    typeof file.revision==='string'&&file.revision);
}

function deliveryLinks(record,{esc}){
  const {requirement,after,repository}=record.bundle;
  if(!requirement&&!after)return '';
  return `<article class="ad-card" data-delivery-links><h4>Fixed review links</h4>
    ${requirement?`<p class="ad-wrap">Requirement snapshot · ${esc(requirement.fileId)} · Revision ${esc(requirement.source.revision)}</p>`:''}
    ${after?`<p class="ad-wrap">Review ${esc(repository)} after ${esc(after.repository)} · Revision ${esc(after.revision)}</p>
      <details><summary>Private review order and receipt</summary>
        <ol class="ad-wrap">${[...after.order,record.deliveryId].map(id=>`<li>${esc(id)}</li>`).join('')}</ol>
        <small class="ad-wrap">Earlier review receipt · ${esc(after.proofId)}</small>
      </details>`:''}
    <small>These links stay with this bundle. Prepare a new bundle to change them.</small>
  </article>`;
}

function snapshotRoots(names){
  if(!names.length||names.length>10)return [];
  const parts=names[0].split('/').slice(0,-1);
  return parts.map((_,i)=>parts.slice(0,i+1).join('/')).filter(root=>names.every(name=>name.startsWith(root+'/')));
}

// Only names already shown in the draft picker can supply the prefix. A
// different selection may make a previous mapping impossible. Require an
// explicit replacement in that case, even when only full paths remain.
export function deliveryPaths(s,form){
  const picker=form?.elements.snapshotRoot;
  if(!picker)return;
  const ids=Array.from(form.querySelectorAll('[name=fileIds]:enabled:checked'),input=>input.value);
  const names=ids.map(id=>s.files.find(f=>f.fileId===id)?.name);
  const roots=names.every(Boolean)?snapshotRoots(names):[];
  const value=picker.value,invalid=value!==''&&!roots.includes(value);
  if(invalid||picker.options.length!==roots.length+1||roots.some((root,i)=>picker.options[i+1].value!==root)){
    picker.replaceChildren(new Option('Keep full snapshot names',''),
      ...roots.map(root=>new Option('Remove '+root+'/',root)));
    if(invalid)picker.add(new Option('Choose paths again','/'),0);
    picker.value=invalid?'/':value;
  }
  picker.setCustomValidity(invalid?'Choose a path mapping for the current drafts.':'');
  const paths=form.querySelector('[data-delivery-paths]');
  paths.textContent=invalid?'The selected files no longer share this directory. Choose paths again.':
    ids.length>10?'Choose up to ten drafts.':!ids.length?'Choose drafts to see the patch paths.':
    (value?'Mapped bundles support portable patch export. Checkout comparisons are unavailable.':'Patch paths match the snapshot names.');
  s.displayedPaths=undefined;
  if(invalid||!ids.length||ids.length>10||!names.every(Boolean))return;
  const list=document.createElement('ul');
  for(const name of names){
    const item=document.createElement('li');
    item.textContent=value?name+' → '+name.slice(value.length+1):name;
    list.append(item);
  }
  paths.append(list);
  s.displayedPaths={ids,root:value};
}

function pathMapping(bundle,t){
  if(!bundle?.snapshotRoot)return '';
  return `<div class="ad-wrap" data-delivery-mapping><strong>Private snapshot → repository path</strong>
    ${t.lineList(bundle.files.map(file=>bundle.snapshotRoot+'/'+file.name+' → '+file.name))}
    <small>Portable patches use repository paths. Checkout comparisons are unavailable for mapped bundles.</small></div>`;
}

function deliveryForm(s,t){
  const {btn,field,area,select,submit,esc}=t;
  const current=s.delivery;
  const files=s.files??[];
  const patches=files.filter(file=>file.hasDraft&&file.changed&&!file.conflict&&['source','test','contract','ci'].includes(file.kind));
  const metrics=files.filter(file=>file.kind==='metrics'&&!file.hasDraft);
  const editable=`<div class="ad-card ad-fields"><h4>Plan</h4>
      ${area('summary','Approach',current?.plan.summary??'',required)}
      ${area('risks','Risks',lines(current?.plan.risks),'placeholder="One risk per line"')}
      ${area('checks','Verification plan',lines(current?.plan.checks),'placeholder="One check per line"')}</div>
    <div class="ad-card ad-fields"><h4>Critique</h4>
      ${area('findings','Review findings',lines(current?.critique.findings),'placeholder="One finding per line"')}
      ${area('questions','Open questions',lines(current?.critique.openQuestions),'placeholder="One question per line"')}</div>
    <div class="ad-card ad-fields"><h4>Pull request draft</h4>
      ${field('title','Title',current?.pr.title??'','required maxlength="160"')}
      ${area('body','Description',current?.pr.body??'','required maxlength="10000"')}
      ${area('rollback','Rollback proposal',current?.pr.rollback??'',required)}</div>`;
  return `<form class="ad-section ad-fields" data-ad-form="delivery-save">
    <h3>${current?'Edit delivery review':'Prepare delivery review'}</h3>
    ${current?`${deliveryLinks(current,t)}${pathMapping(current.bundle,t)}<div class="ad-card ad-fields"><h4>Attach supplied evidence</h4>
      ${select('policyFileId','Branch policy snapshot',options(files,'decision'),current.ci.policy?.fileId??'')}
      ${select('ciFileId','CI snapshot',options(files,'ci'),current.ci.source?.fileId??'')}
      ${select('releaseFileId','Release record',options(files,'release'),current.release.source?.fileId??'')}
      ${metrics.length?`<details><summary>Telemetry snapshots</summary><div class="ad-checklist">${metrics.map(file=>
        `<label><input type="checkbox" name="metricFileIds" value="${esc(file.fileId)}"
        ${current.release.metrics?.some(cite=>cite.fileId===file.fileId)?'checked':''}><span>${esc(file.name)}</span></label>`).join('')}</div></details>`:''}
      <p>Import versioned decision, CI, release and metrics records through Files.</p>
    </div>`:`<div class="ad-card ad-fields"><h4>Change scope</h4>
      ${field('repository','Repository label','','required maxlength="120" placeholder="owner/repository"')}
      <div class="ad-form-grid">${field('base','Base ref','','required maxlength="120"')}${field('head','Proposed head ref','','required maxlength="120"')}</div>
      ${s.selectionWarning?`<p class="ad-caution" data-delivery-selection-warning>${esc(s.selectionWarning)}</p>`:''}
      ${patches.length?`<div class="ad-checklist" aria-label="Changed private drafts">${patches.map(file=>
        `<label><input type="checkbox" name="fileIds" value="${esc(file.fileId)}" ${s.draftPins?'':'disabled'} ${s.selectedChanges?.includes(file.fileId)?'checked':''}>
          <span>${esc(file.name)}<small>Snapshot ${esc(file.revision)} · Draft ${esc(file.draftRevision)}</small></span></label>`).join('')}</div>`:
        '<p>Save changed drafts in Files to prepare a bundle.</p>'}
      ${patches.length&&s.draftPins?`${select('snapshotRoot','Repository paths',[['','Keep full snapshot names']])}
        <div class="ad-wrap" aria-live="polite" data-delivery-paths></div>`:''}</div>
      <div class="ad-card ad-fields"><h4>Private review links</h4>
        ${select('requirementFileId','Requirement snapshot (optional)',[['','Use draft requirement if linked'],
          ...deliveryRequirements(s).map(file=>[file.fileId,file.name+' · '+file.kind+' · Revision '+file.revision])],'')}
        ${select('afterDeliveryId','Follow an earlier review (optional)',[['','Independent review'],
          ...(s.predecessors??[]).map(row=>[row.deliveryId,row.repository+' · Revision '+row.revision+' · '+row.deliveryId])],'')}
        <small>You can link both a saved ticket or decision without a draft and an earlier review from another repository in this work item.
          Creating the bundle fixes these links. Review order does not apply changes.</small>
      </div>`}
    ${editable}<div class="ad-actions">${current||patches.length&&s.draftPins?submit(current?'Save review edits':'Create patch bundle'):''}${btn('delivery-edit-cancel','Cancel')}</div>
  </form>`;
}

function repairView(s,t){
  const {esc,btn,submit}=t,{failure,preview,route,text,uncertain}=s.repair;
  const intro=`<h3>Repair · ${esc(failure.name)}</h3>
    ${pathMapping(s.delivery?.bundle,t)}
    <p>${esc(failure.stage)} · ${esc(failure.checkId)} · line ${failure.line}</p>
    <pre tabindex="0">${esc(failure.diagnostic)}</pre>`;
  const cancel=btn('delivery-repair-close','Back to evidence');
  if(uncertain)return `<section class="ad-card">${intro}<p>The save outcome is unknown. Check the delivery list before making another change.</p>${btn('delivery-list','Check deliveries')}</section>`;
  if(route)return `<section class="ad-card ad-fields">${intro}<h4>Send this request to ${esc(route.destination)}?</h4>
    <p>Only this file and failure detail are included. The model cannot save or run the repair.</p>
    <pre tabindex="0">${esc(failure.modelRequest.text)}</pre><pre tabindex="0">${esc(failure.modelRequest.context)}</pre>
    <div class="ad-actions">${btn('delivery-repair-send','Send to coding model',{primary:true})}${btn('delivery-repair-edit','Edit manually')}${cancel}</div></section>`;
  if(preview)return `<section class="ad-card ad-fields">${intro}<h4>Review the change from the failed candidate</h4>
    ${preview.usedFallback?'<p>The configured fallback Code model returned this proposal.</p>':''}
    <pre tabindex="0">${esc(preview.diff)}</pre>
    <p>${esc(preview.checks.summary)}</p>${t.lineList(preview.checks.issues)}
    <p>This updates the private draft and creates a separate delivery with the same plan and PR text. The old bundle stays in history. Review the text again and supply new results. No tests or checkout changes run here.</p>
    <div class="ad-actions">${preview.checks.issues.length?'':btn('delivery-repair-save','Save draft and new delivery',{primary:true})}
      ${btn('delivery-repair-edit','Edit repair')}${cancel}</div></section>`;
  return `<section class="ad-card ad-fields">${intro}
    <form data-ad-form="delivery-repair-preview" class="ad-fields">
    ${failure.modelRequest&&text===failure.original?btn('delivery-repair-model','Review coding model request'):'<p>Use a manual repair. Independent check details and larger inputs stay local.</p>'}
    <label>Replacement file · review before saving
      <textarea name="text" rows="16" autocapitalize="off" spellcheck="false" required>\n${esc(text)}</textarea></label>
      <div class="ad-actions">${submit('Preview repair')}${cancel}</div>
    </form></section>`;
}

function reversalHistory(record,t){
  const reversal=record.reversal;
  if(!reversal||reversal.deliveryId!==record.deliveryId||reversal.mode!=='private_snapshot_reversal')return '';
  const {status,reviewId,receipt,draftsCurrent,expiresAt}=reversal;
  const message=receipt?(draftsCurrent===true?'The restored drafts still match this receipt.':
    draftsCurrent===false?'The task or drafts have since changed. This is a historical receipt.':'Refresh to check the restored drafts.'):
    status==='reviewed'?'Review expires '+new Date(expiresAt).toLocaleString()+'. Open the private reversal again to inspect the exact diff.':
    'This review can no longer be applied. Inspect the current delivery before opening another reversal.';
  return `<article class="ad-card" data-reversal-history>
    <h3>Private reversal · ${t.esc(pretty(status))}</h3>
    ${receipt?`<p>Restored ${receipt.files.length} private snapshots on ${t.esc(new Date(receipt.reversedAt).toLocaleString())}. The checkout was untouched.</p>`:''}
    <p>${t.esc(message)}</p><small class="ad-wrap">Review ${t.esc(reviewId)}</small>
    ${receipt?`<details><summary>Reversal receipt</summary><pre tabindex="0">${t.esc(t.json(receipt))}</pre></details>`:''}
  </article>`;
}

// All checkout details live in this one removable panel. Updating it must
// leave any unsent evidence text elsewhere on the delivery page untouched.
export function gitView(s,{esc,btn}){
  const review=s.gitReview;
  if(!review||review.record!==s.delivery)return '';
  const {root,paths,report,expiresAt,readback}=review;
  const safe=text=>esc(text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu,c=>
    c==='\n'||c==='\t'?c:c.split('').map(unit=>'\\u'+unit.charCodeAt(0).toString(16).padStart(4,'0')).join('')));
  const exact=text=>safe(JSON.stringify(text));
  const {cleanliness,target,status}=report??{};
  const state=row=>esc((row.status==='verified_clean'?'Matches Git':row.status==='dirty'?'Differs from Git':'Git status unknown')+
    (row.reason?' · '+pretty(row.reason):''));
  const title=readback?(report?readbackTitle(report.readback):'Compare on-disk files with the reviewed proposal'):
    !report?'Review a local Git read':status==='blocked'?'Comparison blocked':
    status==='preview'?'Selected files match the imported base':'Same selected basis observed again';
  return `<section class="ad-card" tabindex="-1" aria-label="Local Git comparison">
    <div class="ad-row"><h4>${title}</h4>${btn('delivery-git-close','Dismiss')}</div>
    <p class="ad-wrap">Root · <code>${exact(root)}</code></p>
    ${report?`<p class="ad-wrap">Observed HEAD · ${target.observedBranch===null?'Detached':target.observedBranch===undefined?'Branch unknown':exact(target.observedBranch)} · <code>${esc(target.observedCommit)}</code></p>
      <p>Selected paths · ${state(cleanliness)}${cleanliness.status==='verified_clean'?'. Selected bytes and executable modes match the Git index and HEAD.':''}</p>
      ${status==='blocked'?`<p>Reason · ${esc(pretty(report.reason))}. Review the affected paths before preparing another patch.</p>`:''}`:''}
    <ul>${paths.map((path,i)=>`<li class="ad-wrap"><code>${exact(path)}</code>${report?' · '+state(cleanliness.paths[i]):''}${report?.paths?.includes(path)?' · <strong>Conflict</strong>':''}
      ${report&&readback?`<br>${esc(comparisonLine(report.files[i]))}`:''}</li>`).join('')}</ul>
    ${readback?`<p>${status==='basis_rechecked'?'Same selected files and Git evidence observed again. ':''}A match cannot establish who made a change or whether it was approved.</p>`:''}
    <p>Only these paths are covered. Other paths and Git filters are unchecked. Rig makes no changes and runs no tests.</p>
    ${report?.files&&!readback?`<details><summary>Proposed patch and reverse diff</summary>
      ${report.files.map(file=>`<h4 class="ad-wrap">${exact(file.path)}</h4>
        <pre class="ad-patch" tabindex="0">${safe(file.diff)}</pre>
        <h4>Reverse</h4><pre class="ad-patch" tabindex="0">${safe(file.reversalDiff)}</pre>`).join('')}</details>`:''}
    ${!report||status==='preview'?`<p>Allow one local read of the listed files and modes, Git HEAD and refs, index, commit trees and selected blobs${report?' to recheck this comparison':''}?</p>
      <div class="ad-actions">${report?btn('delivery-git-recheck','Read again and recheck'):btn('delivery-git-confirm','Read once and compare')}</div>`:''}
    <small>Review expires at ${esc(new Date(expiresAt).toLocaleTimeString())}</small>
  </section>`;
}

function diffLines(text,esc){
  return text.split('\n').map(line=>{
    const type=line.startsWith('+')?'added':line.startsWith('-')?'removed':line.startsWith('@@')?'hunk':'plain';
    return type==='plain'?esc(line):`<span class="${type}">${esc(line)}</span>`;
  }).join('\n');
}

// The daemon supplies the stage order and the disposition. Keep earlier
// failures visible beside the repair, including when a check ID recurs.
function checkHistory(rows,{esc},action=()=>''){
  const groups=new Map();
  for(const row of rows){
    if(!groups.has(row.trial))groups.set(row.trial,[]);
    groups.get(row.trial).push(row);
  }
  return `<div class="ad-trials">${[...groups].map(([trial,items])=>{
    const name=trial==='original'?'Original change':trial==='current'?
      (groups.has('original')?'Revised change':'Current change'):pretty(trial);
    return `<section class="ad-trial" data-reported-trial="${esc(trial)}"><h4>${esc(name)}</h4>
      <ul role="list">${items.map(row=>{
        const counts=row.testReport;
        return `<li><div class="ad-row"><strong>${esc(pretty(row.stage))} · ${esc(row.checkId)}</strong>
          <span class="ad-status" data-outcome="${esc(row.outcome)}">${esc(pretty(row.outcome))}</span></div>
          ${counts?`<p>${esc(counts.total)} total · ${esc(counts.passed)} passed · ${esc(counts.failed)} failed · ${esc(counts.skipped)} skipped</p>`:''}
          ${row.receiptId?`<small>${[counts?.format,row.observer,row.receiptId].filter(Boolean).map(value=>esc(value)).join(' · ')}</small>`:''}
          ${row.diagnostic?`<p>${esc(row.diagnostic.name)} · Line ${esc(row.diagnostic.line)} · ${esc(row.diagnostic.message)}</p>`:''}
          ${action(row)}</li>`;
      }).join('')}</ul></section>`;
  }).join('')}</div>`;
}

function deliveryDetail(s,t){
  if(s.repair)return repairView(s,t);
  const {esc,btn,lineList}=t,record=s.delivery;
  const saved=s.prepSaved&&(!record.bundle||record.status==='stale')?
    `<div data-saved-result><p class="ad-wrap" data-runner-saved>Saved checkpoint · ${esc(s.prepSaved)}</p></div>`:'';
  if(record.reviewReceipt)return `<section class="ad-section" data-review-receipt>
    <h3>Private review recorded · Revision ${esc(record.revision)}</h3>
    ${record.proofId?`<p class="ad-wrap">Receipt · ${esc(record.proofId)}</p>`:''}
    <p>Rig could not confirm the current delivery. Refresh to check the latest evidence and any operator guidance. No need to submit the review again.</p>
    <div class="ad-actions">${btn('delivery-refresh','Refresh')}${btn('delivery-list','All delivery reviews')}</div>
  </section>`;
  if(!record.bundle)return `<div class="ad-section"><h3>Delivery bundle unavailable</h3>${saved}<p>Confirm source access before reopening the bundle.</p>${btn('delivery-list','All delivery reviews')}</div>`;
  const {bundle,plan,critique,pr,ci,release,proof}=record;
  const rehearsal=patchRehearsalSummary(s.portable);
  const reference=operatorReferenceText(record,t.operatorScope);
  return `<section class="ad-section"><div class="ad-actions">${btn('delivery-list','All delivery reviews')}${btn('delivery-refresh','Refresh')}</div>
    <article class="ad-card ad-accent"><div class="ad-row"><h3>${esc(pr.title)}</h3><span class="ad-status">${esc(pretty(record.status))}</span></div>
      <p>${esc(bundle.repository)} · ${esc(bundle.base)} ← ${esc(bundle.head)}</p>
      <small>${bundle.files.length} changed ${bundle.files.length===1?'file':'files'} · Revision ${esc(record.revision)}</small>
      ${saved}
      ${pathMapping(bundle,t)}
      ${record.evidenceBlock?`<p>${record.evidenceBlock==='conflict'?'Saved runner records conflict.':record.evidenceBlock==='runtime'?
        'Saved runtime or cleanup evidence is unresolved. Inspect the original receipts before continuing. Do not retry the attempt.':
        'The saved runner history is unavailable.'} The affected review is stale.</p>`:''}
      ${record.status==='stale'&&!record.reversal?.receipt?'<p>'+(record.canReviseEvidence?'Update evidence in Edit review. Saving a revision requires a fresh review.':'Prepare a new bundle from current drafts.')+'</p>':''}
      <div class="ad-actions">${record.canReviseEvidence?btn('delivery-edit','Edit review'):''}${record.status!=='stale'&&!record.repair?btn('delivery-manifest-open','Check evidence and rehearsal'):''}
      ${record.repair&&record.status!=='stale'?btn('delivery-retest','Compare with failed delivery'):''}
      ${record.reviewDigest?btn('delivery-review-open','Record review',{primary:true}):''}</div></article>
    ${reversalHistory(record,t)}
    ${deliveryLinks(record,t)}
    ${proof?.current&&record.status==='reviewed'?`<article class="ad-card" data-patch-panel>
      <h3>Git patch</h3>
      <p>Review the private code and paths before saving a copy. A patch includes surrounding lines. Rig leaves your checkout untouched.</p>
      <div class="ad-actions">${btn('delivery-patch-forward','Preview patch')}${btn('delivery-patch-reverse','Preview reverse patch')}${bundle.snapshotRoot?'':btn('delivery-compare-files','Compare project files')+btn('delivery-git-open','Compare with Git')+btn('delivery-git-readback','Compare with proposal')}</div>
      ${bundle.snapshotRoot?'':`<div data-git-checkout>${gitView(s,t)}</div>`}
      ${!bundle.snapshotRoot&&s.match?.consentId?`<h4>Read these files once?</h4><p class="ad-wrap">${esc(s.match.root)}</p>${lineList(s.match.paths)}
        <p>Rig compares the contents on this device. Permission expires in one minute.</p>
        <div class="ad-actions">${btn('delivery-compare-confirm','Read and compare')}${btn('delivery-compare-close','Cancel')}</div>`:''}
      ${!bundle.snapshotRoot&&s.match?.files?`<h4>File contents at ${esc(new Date(s.match.comparedAt).toLocaleTimeString())}</h4>
        <p>${esc(s.match.message)}</p>
        ${lineList(s.match.files.map(f=>f.name+' · '+f.state))}
        ${s.match.comparisonId?`<div class="ad-actions">${btn('delivery-finish-partial','Preview remaining changes')}${btn('delivery-reverse-partial','Preview partial reversal')}</div>`:''}
        <p>Different means other edits are present. Git history, file modes and unselected files were outside this check.</p>
        ${btn('delivery-compare-close','Dismiss comparison')}`:''}
      ${s.portable?`<h4>${s.portable.direction==='reverse'?'Reverse change':'Proposed change'} · ${esc(s.portable.repository)}</h4>
        ${pathMapping(bundle,t)}
        <p>${s.portable.files.length} ${s.portable.files.length===1?'file':'files'} · ${s.portable.byteLength} bytes</p>
        <small class="ad-wrap">SHA-256 · ${esc(s.portable.sha256)}</small>
        ${rehearsal?`<p data-patch-rehearsal>${esc(rehearsal)}</p>`:''}
        <pre class="ad-patch" tabindex="0" aria-label="Git patch">${diffLines(s.portable.text,esc)}</pre>
        ${s.portable.recovery?`<p>Before downloading this partial patch, allow Rig to recheck all reviewed files once within a minute. A changed file cancels the export.</p>
          <p class="ad-wrap">${esc(s.portable.root)}</p>${lineList(s.portable.paths)}`:''}
        <div class="ad-actions">${btn('delivery-patch-download',s.portable.recovery?'Recheck files and download .patch':'Download .patch',{primary:true})}${btn('delivery-patch-close','Close preview')}</div>`:''}
    </article>`:''}
    ${record.repair?`<p>Repair for ${esc(record.repair.checkId)} at line ${record.repair.line} · Original delivery ${esc(record.repair.previousDeliveryId)}. Review the new bundle and check the retest evidence.</p>`:''}
    ${s.deliveryReview?`<article class="ad-card"><h3>Record this exact review?</h3>
      <p>This saves a private review of the bundle, CI attachments and pull request draft. To include selected test reports, record the review from the completed assessment instead.</p>
      <div class="ad-actions">${btn('delivery-review','Confirm private review',{primary:true})}${btn('delivery-review-close','Cancel')}</div>
    </article>`:''}
    ${proof?`<article class="ad-card"><h3>Private review receipt</h3><p>${esc(new Date(proof.reviewedAt).toLocaleString())} · Reviewed revision ${esc(proof.reviewedRevision)}${proof.current?'':' · Superseded approval'}</p>
      <small class="ad-wrap">${esc(proof.proofId)}</small>
      ${reference?`<details data-operator-reference><summary>Private operator reference</summary>
        <p>Keep these identifiers on this device. The operator must recheck this selection. This fragment grants no execution or checkout access.</p>
        ${(record.operatorGuidance??[]).map(line=>'<p>'+esc(line)+'</p>').join('')}
        <textarea aria-label="Private operator reference JSON" rows="15" readonly wrap="off" spellcheck="false" autocomplete="off">${esc(reference)}</textarea>
      </details>`:''}</article>`:''}
    ${record.reviewedChecks?`<article class="ad-card" data-reviewed-checks>
      <h3>Supplied checks in this review</h3>
      <p>${esc(record.reviewedChecks.toolchain)} · Valid until ${esc(new Date(record.reviewedChecks.expiresAt).toLocaleString())} unless a source changes. Rig ran no tests.</p>
      ${checkHistory(record.reviewedChecks.observations,t)}
      </article>`:''}
    ${s.deliveryRehearsal?deliveryRehearsal(s,t):''}
    <div class="ad-cards">
      <article class="ad-card"><h3>Plan</h3><p class="ad-wrap">${esc(plan.summary)}</p>${lineList(plan.risks)}${lineList(plan.checks)}</article>
      <article class="ad-card"><h3>Critique</h3>${lineList(critique.findings)}${lineList(critique.openQuestions)}${lineList(critique.assessment)}</article>
      <article class="ad-card"><h3>Pull request draft</h3><p class="ad-wrap">${esc(pr.body)}</p><h4>Rollback proposal</h4><p class="ad-wrap">${esc(pr.rollback)}</p></article>
    </div>
    <div class="ad-form-grid">
      <article class="ad-card"><div class="ad-row"><h3>CI evidence</h3><span class="ad-status" data-result="${esc(ci.status)}">${esc(pretty(ci.status))}</span></div>
        <small>Supplied snapshots</small>${ci.reason?`<p>${esc(ci.reason)}</p>`:''}
        ${lineList(ci.checks?.map(check=>check.name+' · '+checkStatus(check.status)))}</article>
      <article class="ad-card"><div class="ad-row"><h3>Release health</h3><span class="ad-status" data-result="${esc(release.status)}">${esc(pretty(release.status))}</span></div>
        <small>Supplied snapshots</small>${release.reason?`<p>${esc(release.reason)}</p>`:''}
        ${release.correlation?`<p>${esc(release.correlation.service)} · ${esc(release.correlation.environment)}</p>
          <details><summary>Release identifiers</summary><dl class="ad-digests">
            <dt>Commit</dt><dd>${esc(release.correlation.commit)}</dd><dt>Build</dt><dd>${esc(release.correlation.build)}</dd>
            <dt>Artifact</dt><dd>${esc(release.correlation.candidate.artifact)}</dd>
            <dt>Deployment</dt><dd>${esc(release.correlation.candidate.deployment)}</dd></dl></details>`:''}
        ${lineList(release.objectives?.map(result=>result.objective.name+' · '+pretty(result.status)+' · '+(result.objective.direction==='atMost'?'≤ ':'≥ ')+
          result.objective.limit+' · Maximum regression '+result.objective.maxRegression+' · '+[
          result.values.candidate?.value??'missing',result.values.baseline?.value??'missing',result.values.control?.value??'missing'
        ].join(' / ')))}
        ${release.objectives?.length?'<small>Values shown as candidate / baseline / control.</small>':''}</article>
    </div>
    <div class="ad-stack"><h3>Exact patch bundle</h3>
      <details class="ad-card"><summary>Snapshot identifiers</summary><dl class="ad-digests">
        <dt>Bundle</dt><dd>${esc(bundle.bundleDigest)}</dd><dt>Base</dt><dd>${esc(bundle.baseDigest)}</dd>
        <dt>Head</dt><dd>${esc(bundle.headDigest)}</dd></dl></details>
      ${bundle.files.map(file=>`<details class="ad-card"><summary>${esc(bundle.snapshotRoot?bundle.snapshotRoot+'/'+file.name+' → '+file.name:file.name)}</summary>
        <pre class="ad-patch" tabindex="0" aria-label="Unified diff">${diffLines(file.diff,esc)}</pre></details>`).join('')}</div>
  </section>`;
}

const verificationStages=['baseline','candidate','withheld'];
const simulatedOutcomes=[['','Missing'],['passed','Reported pass'],['failed','Reported fail'],['unavailable','Unavailable']];
const manifestRows=policy=>verificationStages.flatMap(stage=>(stage==='withheld'?policy.withheld:policy.checks).map(checkId=>({stage,checkId})));

function deliveryChecks(s,t){
  const {esc,select,btn,submit}=t,report=s.checkReport;
  if(!s.checkFiles&&!report?.runner)return btn('delivery-checks-open','Assess saved check evidence');
  const pin=s.delivery.repair;
  const overBudget=report?.repairSteps>s.manifest.policy.maxSteps;
  const choices=(s.checkFiles??[]).filter(file=>file.kind==='ci'&&!file.hasDraft&&!file.conflict);
  const available=new Set(choices.map(file=>file.fileId));
  for(const fileId of s.checkIds??[]){
    if(available.has(fileId))continue;
    const unavailable=s.checkFiles?.find(file=>file.fileId===fileId);
    choices.push({fileId,name:(unavailable?.name??fileId)+' · Unavailable'});
  }
  const earlier=(s.checkDeliveries??[]).filter(d=>d.deliveryId!==s.delivery.deliveryId)
    .map(d=>[d.deliveryId,d.deliveryId+' · Revision '+d.revision]);
  if(s.previousCheckDelivery&&!earlier.some(([id])=>id===s.previousCheckDelivery))
    earlier.push([s.previousCheckDelivery,s.previousCheckDelivery+' · Unavailable']);
  return `<section class="ad-card ad-fields"><h4>Check evidence for this patch</h4>
    ${report?.runner?`<p class="ad-wrap">Attempt ${esc(report.runner.attempt.attemptId)} · epoch ${esc(report.runner.attempt.epoch)}</p>
      <p>${esc(report.runner.next.message)}</p>`:`<form data-ad-form="delivery-assess-checks" class="ad-fields">
      ${pin?`<p>Original failure · ${esc(pin.previousDeliveryId)} · ${esc(pin.checkId)}</p>`:select('previousDeliveryId','Earlier failed delivery for a repair',[
        ['','Assess this candidate'],...earlier],s.previousCheckDelivery??'')}
      <fieldset class="ad-checklist"><legend>Saved CI reports</legend>
        ${choices.length?choices.map(f=>`<label><input type="checkbox" name="evidenceFileIds" value="${esc(f.fileId)}"
          ${pin?.evidenceFileIds.includes(f.fileId)?'checked disabled':s.checkIds?.includes(f.fileId)?'checked':''}><span>${esc(f.name)}</span></label>`).join(''):
          '<p>Import a CI snapshot in Files to add supplied evidence.</p>'}</fieldset>
      <div class="ad-actions">${submit('Assess selected reports')}${btn('delivery-checks-open','Refresh reports')}</div></form>`}
    ${report?`<div data-check-report tabindex="-1"><h4>${esc(pretty(report.status))}</h4><p>Results and observer names come from saved reports. Test execution is disabled in Rig.</p>
      ${!report.runner&&!report.evidenceBlock&&testReportFormats[s.manifest.policy.toolchain]?btn('tap-start','Import '+testReportFormats[s.manifest.policy.toolchain]+(['swift','jvm'].includes(s.manifest.policy.toolchain)?'':' or JUnit XML')):''}
      ${t.lineList(report.gaps)}
      ${overBudget?`<p>With these failures, a repair needs at least ${esc(report.repairSteps)} steps.
        The limit is ${esc(s.manifest.policy.maxSteps)}. Change the manifest and supply fresh reports for a new comparison.</p>`:''}
      ${!report.evidenceBlock&&report.checkReview&&s.delivery.reviewDigest?(s.checkedPin===report.checkReview.pin?`<article class="ad-card">
        <h4>Record the private review with these reports?</h4>
        <p>${esc(s.delivery.bundle.repository)} · Revision ${esc(s.delivery.revision)} · ${report.observations.length} supplied observations. Any change or expiry invalidates this review.</p>
        <div class="ad-actions">${btn('delivery-checked-save','Confirm review with reports')}${btn('delivery-checked-close','Cancel')}</div></article>`:
        btn('delivery-checked-open','Review with supplied checks')):''}
      ${report.repair.changedFiles.length?`<h4>Changes since the failed candidate</h4>${t.lineList(report.repair.changedFiles.map(f=>
        f.name+' · Draft revision '+f.fromRevision+' → '+f.toRevision))}`:''}
      ${checkHistory(report.observations,t,row=>
        !overBudget&&!report.evidenceBlock&&(!report.runner||report.runner.next.repairs?.some(r=>r.receiptId===row.receiptId))&&
        row.diagnostic&&row.outcome==='failed'&&['candidate','withheld'].includes(row.stage)&&!s.previousCheckDelivery&&!s.delivery.repair?
        btn('delivery-repair-open','Prepare repair',{id:row.receiptId}):'')}
      <details><summary>Report format and exact patch digests</summary>
        <p>Save one JSON report per stage and observer as a CI snapshot in Files. Copy the matching header below. Set observer to a short identifier.
        Each checks entry needs checkId, checkDigest (the 64-character lowercase digest of the check definition and fixtures),
        outcome (passed, failed or unavailable), receiptId and observedAt (Unix milliseconds).
        A failed check can include diagnostic with fileId, line and message. Use a distinct receipt for each observation.
        Receipts must follow the delivery revision and fall within the last seven days.</p>
        ${t.lineList(s.delivery.bundle.files.map(f=>f.name+' · '+f.fileId))}
        ${report.reportTargets.map(({checks,...header})=>`<h4>${esc(header.stage+' · '+header.deliveryId)}</h4>
          <small>${esc(checks.join(', '))}</small><pre tabindex="0">${esc(JSON.stringify({...header,observer:'',checks:[]},null,2))}</pre>`).join('')}</details></div>`:''}
  </section>`;
}

function deliveryRehearsal(s,t){
  const {esc,field,select,btn,submit}=t;
  const manifest=s.manifest;
  const simulation=s.simulation;
  if(!manifest){
    const draft=s.manifestDraft;
    const choices=(name,entries)=>entries.map(([key,label])=>{
      const selected=draft?.[name].some(id=>key==='toolchain'?['build','typecheck'].includes(id):id===key);
      return `<label><input type="checkbox" name="${name}" value="${key}" ${selected?'checked':''}><span>${label}</span></label>`;
    }).join('');
    return `<form class="ad-card ad-accent ad-fields" data-ad-form="delivery-manifest"><h3>Verification plan</h3>
      <p>Choose the checks for this patch to compare saved evidence or rehearse outcomes.</p>
      ${select('toolchain','Toolchain',[['node','Node'],['go','Go'],['python','Python'],['swift','Swift'],['jvm','JVM']],draft?.toolchain??'node')}
      <fieldset class="ad-checklist"><legend>Baseline and candidate checks</legend>
        ${choices('checks',[['toolchain','Toolchain validation'],['unit','Unit'],['contract','Contract']])}</fieldset>
      <fieldset class="ad-checklist"><legend>Independent cases</legend>
        ${choices('withheld',[['independent-unit','Independent unit'],['independent-contract','Independent contract'],['negative-case','Negative case']])}</fieldset>
      <p id="ad-step-help">Leave the step limit blank to use the minimum. Each check takes two steps, one for the baseline and one for the candidate.
        Each independent case costs one. A repair repeats the candidate and independent checks and retests every failure.
        With one check and one independent case, the minimum is 3. Choose 4 to cover both failing.</p>
      <div class="ad-form-grid">
        ${field('maxSteps','Step limit (up to 12)',draft?.maxSteps??'','type="number" min="3" max="12" step="1" placeholder="Minimum" aria-describedby="ad-step-help"')}
        ${field('maxSeconds','Time limit in seconds',draft?.maxSeconds??'60','type="number" min="1" max="180" required')}
        ${field('maxOutputBytes','Output budget in bytes',draft?.maxOutputBytes??'16384','type="number" min="1024" max="65536" required')}</div>
      <div class="ad-actions">${submit('Review manifest')}${btn('delivery-manifest-close','Cancel')}</div>
    </form>`;
  }
  return `<div class="ad-card ad-accent ad-fields"><div class="ad-row"><div><h3>Verification plan</h3><small>Private offline assessment</small></div>
      <div class="ad-actions">${s.delivery.repair?'':btn('delivery-manifest-open','Change manifest')}${btn('delivery-manifest-close','Close rehearsal')}</div></div>
    <p>${esc(pretty(manifest.runtime.toolchain))} · ${esc(manifest.runtime.state)} runtime · ${esc(manifest.policy.maxSteps)} steps
      · ${esc(manifest.policy.maxSeconds)} seconds · ${esc(manifest.policy.maxOutputBytes)} bytes</p>
    <small class="ad-wrap">${esc(manifest.manifestDigest)}</small>
    <details class="ad-card"><summary>Exact reversal preview</summary>
      ${manifest.reversal.files.map(file=>`<details><summary>${esc(file.path)}</summary><pre tabindex="0">${esc(file.diff)}</pre></details>`).join('')}</details>
    ${deliveryChecks(s,t)}
    <form data-ad-form="delivery-simulate" class="ad-fields">
      <h4>Rehearse simulated outcomes</h4>
      <div class="ad-form-grid">${manifestRows(manifest.policy).map((row,index)=>{
        const previous=simulation?.observations.find(item=>item.stage===row.stage&&item.checkId===row.checkId);
        return select('result'+index,pretty(row.stage)+' · '+pretty(row.checkId),simulatedOutcomes,previous?.outcome??'');
      }).join('')}</div>
      ${select('repairAttempts','Recorded repair attempts',[['0','0'],['1','1']],String(simulation?.repair.attempts??0))}
      <div class="ad-actions">${submit('Compare supplied outcomes')}</div>
    </form>
    ${simulation?`<section class="ad-card"><h4>${esc(pretty(simulation.status))}</h4>${t.lineList(simulation.gaps)}
      ${simulation.simulatedFixes.length?`<p>Simulated fixes · ${esc(simulation.simulatedFixes.join(', '))}</p>`:''}
      <small>Repair recommendation · ${esc(pretty(simulation.repair.recommendation))}</small></section>`:''}
  </div>`;
}

export function workView(pane,s,t){
  if(pane==='goals')return s.goalForm?goalForm(s,t):s.goal?goalDetail(s,t):
    intakeView(s.intakePlan,t)+sectionList('Task goals','goal-new',s.items,'goalId','goal',t)+
      '<section class="ad-card ad-fields"><h3>From a requirement</h3>'+
      (s.briefs?s.briefs.map(f=>t.btn('goal-brief',f.name+' · '+f.kind,{id:f.fileId})).join('')||
        '<p>Save a ticket, contract or decision in Files to start from its text.</p>':t.btn('goal-brief-list','Choose a saved requirement'))+'</section>';
  if(pane==='skills')return ['procedure','demo'].includes(s.skillMode)?skillForm(s,t):
    s.skill?skillDetail(s,t):sectionList('Private skills','skill-new',s.items,'skillId','skill',t)+
      (s.demonstrations?.length?'<section class="ad-card ad-fields"><h3>From your saved tab demonstrations</h3>'+
        '<p>Review the recorded controls, parameters and expected outcomes before teaching a new private skill.</p>'+
        s.demonstrations.map((d,i)=>t.btn('skill-demonstration',d.lesson.title+' · revision '+d.revision,{id:i})).join('')+'</section>':'');
  if(s.change)return changeView(s,t);
  if(s.tap)return tapView(s,t);
  return s.deliveryEdit?deliveryForm(s,t):s.delivery?deliveryDetail(s,t):
    sectionList('Delivery reviews','delivery-new',s.items,'deliveryId','review',t)+t.btn('change-start','Coordinate file changes');
}

function goalDraft(s,form){
  const fields=s.goalForm;
  return {
    ...fields,outcome:form.get('outcome'),calls:integer(form.get('calls')),bytes:integer(form.get('bytes')),
    criteria:fields.criteria.map((prior,i)=>{
      const sourceIds=form.getAll('source'+i);
      for(const id of prior.sourceIds??[])if(!s.files.some(file=>file.fileId===id))sourceIds.push(id);
      return {after:integer(form.get('after'+i)),crossCheck:form.get('type'+i)==='research'&&form.has('compare'+i)?true:undefined,
        type:form.get('type'+i),query:form.get('query'+i),sourceKind:form.get('kind'+i)||undefined,
        maxAgeSeconds:integer(form.get('age'+i)),sourceIds:sourceIds.length?sourceIds:undefined};
    })
  };
}

function sameCriteria(left,right){
  const fields=rows=>rows.map(row=>[row.type,row.query,row.sourceKind??null,row.maxAgeSeconds??null,row.after??null,row.crossCheck??null,
    row.sourceIds?[...row.sourceIds].sort():null]);
  return JSON.stringify(fields(left))===JSON.stringify(fields(right));
}

function guideDraft(current,form,t){
  const expires=form.get('expires');
  return {
    ...current,title:form.get('title'),intent:form.get('intent'),reason:form.get('reason')??undefined,
    expiresAt:expires===expiryDate(current.expiresAt)?current.expiresAt:expires?Date.parse(expires+'T00:00:00Z'):undefined,
    applicability:{taskKinds:list(form.get('kinds'),t),requires:list(form.get('requires'),t),excludes:list(form.get('excludes'),t)},
    parameters:current.parameters.map((_,i)=>{
      const type=form.get('parameter-type'+i),name=form.get('parameter-name'+i);
      if(type==='choice')return {type,name,choices:list(form.get('parameter-choices'+i),t)};
      if(type==='boolean')return {type,name};
      return {type,name,min:integer(form.get('parameter-min'+i)),max:integer(form.get('parameter-max'+i))};
    }),
    steps:current.steps.map((_,i)=>({action:form.get('step-action'+i),instruction:form.get('step-instruction'+i),
      control:form.get('step-control'+i),controlRevision:form.get('step-version'+i),expectedOutcome:form.get('step-outcome'+i),
      parameterNames:list(form.get('step-parameters'+i),t)}))
  };
}

function guideInput(lesson,form,prefix,t){
  const values=lesson.parameters.flatMap((entry,index)=>{
    const value=form.get(prefix+'value'+index);
    if(!value?.length)return [];
    return [[entry.name,entry.type==='integer'?Number(value):entry.type==='boolean'?value==='true':value]];
  });
  const observed=field=>Object.fromEntries(controlSteps(lesson).flatMap((step,i)=>{
    const value=form.get(prefix+field+i);
    return value?[[step.control,value]]:[];
  }));
  return {taskKind:form.get(prefix+'kind'),facts:list(form.get(prefix+'facts'),t),values:Object.fromEntries(values),
    controls:observed('control'),observedOutcomes:observed('outcome')};
}

async function findGoalOptions(s,previous,compare,call){
  const goal=s.goal,filter=s.goalFilter;
  if(!canFindOptions(goal)||s.goalDecision||s.stopGoal||compare&&(!currentOptions(goal,previous)||
      previous.filter!==filter||!canCompareNames(previous)))
    throw Error('Refresh the goal and find options again.');
  const {goalId,revision:expectedRevision,reviewToken}=goal;
  const fields=filterFields(filter);
  const result=await call('goal.options',{goalId,expectedRevision,reviewToken,...fields,
    ...(compare?{connectorToken:previous.catalog.token}:{})});
  const sources=catalog=>JSON.stringify([...catalog.sources].sort());
  if(s.goalFilter!==filter||s.goal!==goal||!currentOptions(goal,result)||!Array.isArray(result.catalog?.sources)||
    result.catalog.sources.some(source=>typeof source!=='string'||!source.trim())||
    !Array.isArray(result.checks)||result.checks.some(check=>!Number.isInteger(check.number)||!goal.criteria[check.number-1]||
      !Array.isArray(check.skills)||!Array.isArray(check.connectors))||
    compare&&(!currentOptions(goal,previous)||sources(result.catalog)!==sources(previous.catalog)))
    throw Error('The goal or MCP sources changed. Refresh and find options again.');
  const {matchedResources,omittedResources=0,resources=[]}=result.catalog;
  if(!Array.isArray(resources)||resources.length>32||resources.some(item=>!resourceMethod(item))||!Number.isSafeInteger(omittedResources)||omittedResources<0||
     (compare&&fields.resourceFilter?(!Number.isSafeInteger(matchedResources)||matchedResources!==resources.length+omittedResources):
       matchedResources!==undefined))throw Error('The resource list changed. Find options again.');
  s.goalOptions={...result,compared:compare,filter};
}

async function resourceAction(s,action,id,previous,forget,call,binding){
  if(action==='goal-resource-dismiss')return;
  const goal=s.goal;
  const base={goalId:goal.goalId,expectedRevision:goal.revision,reviewToken:goal.reviewToken};
  const edit={...base,expectedTaskRevision:binding.taskRevision};
  const stale=()=>{throw Error('Refresh the goal and review the resource again.')};
  s.goalDecision=s.stopGoal=s.report=s.designRoute=s.document=undefined;
  if(action==='goal-resource-read'){
    const item=previous?.catalog?.resources?.[id];
    if(!item?.resourceToken||!resourceMethod(item)||!previous.compared||previous.filter!==s.goalFilter||!currentOptions(goal,previous))stale();
    const preview=await call('goal.resourcePreview',{...base,resourceToken:item.resourceToken,...filterFields(previous.filter),
      ...(item.readMethod&&{readMethod:item.readMethod})});
    if(s.goalFilter!==previous.filter||s.goal!==goal||!currentOptions(goal,previous)||preview?.goalId!==goal.goalId||preview.revision!==goal.revision||
      preview.verification!=='supplied_text_only'||typeof preview.text!=='string'||!Number.isSafeInteger(preview.expiresAt)||
      Date.now()>=preview.expiresAt||['name','source','endpoint','protocol','mimeType','readMethod'].some(key=>item[key]!==preview[key]))stale();
    s.goalOptions={...previous,catalog:{sources:[]},expiresAt:preview.expiresAt,preview};
    return;
  }
  if(action==='goal-resource-save'){
    if(!previous?.preview||previous.filter!==s.goalFilter||!currentOptions(goal,previous))stale();
    const {previewId,previewDigest}=previous.preview;
    delete s.goalFilter;
    await call('goal.resourceSave',{...edit,previewId,previewDigest});
  }else{
    const item=goal.resources?.find(r=>r.resourceId===id);
    if(!item)stale();
    if(action==='goal-resource-remove'){s.forgetCopy=item;return}
    if(action!=='goal-resource-forget'||item!==forget)stale();
    await call('goal.resourceForget',{...edit,resourceId:id,resourceRevision:item.revision});
  }
  delete s.goal;
  s.goal=await call('goal.get',{goalId:goal.goalId});
}

async function goalAction(s,action,id,form,call,binding){
  const p=()=>({goalId:s.goal.goalId,expectedRevision:s.goal.revision});
  const manage=async(op,data={})=>{
    const goal=await call(op,{...p(),...data});
    s.goal=goal;s.goalDecision=s.stopGoal=s.report=undefined;
  };
  const open=async goalId=>{s.goal=await call('goal.get',{goalId});s.report=s.document=s.goalDecision=s.stopGoal=undefined;};
  switch(action){
    case 'load':case 'goal-list':{
      if(action==='load'&&binding.initialGoalId)return open(binding.initialGoalId);
      const result=await call('goal.list');
      s.items=result.goals;s.intakePlan=result.intakePlan;
      s.goal=s.goalForm=s.goalDecision=s.stopGoal=s.report=s.document=s.designRoute=undefined;return;
    }
    case 'goal-intake-open':{
      const review=s.intakePlan;
      if(s.goal||s.goalForm||!review?.basis||id!==review.basis||review.validUntil!==undefined&&Date.now()>=review.validUntil)
        throw Error('Refresh the evidence and review the current follow-up.');
      s.goal=await call('goal.open',{expectedTaskRevision:binding.taskRevision,intakeBasis:review.basis});
      s.intakePlan=s.goalDecision=s.stopGoal=s.report=s.document=s.designRoute=undefined;return;
    }
    case 'goal-brief-list':
      s.briefs=(await call('file.list')).files.filter(f=>!f.conflict&&['ticket','decision','contract'].includes(f.kind));return;
    case 'goal-brief':{
      const draft=await call('goal.brief',{fileId:id});
      s.files=(await call('file.list')).files.filter(f=>f.fileId!==id);
      s.goalForm=draft;s.report=s.document=undefined;return;
    }
    case 'goal-open':return open(id);
    case 'goal-new':case 'goal-edit':
      s.files=(await call('file.list')).files.filter(f=>f.fileId!==s.goal?.brief?.fileId);
      s.goalForm={outcome:s.goal?.outcome??'',criteria:s.goal?.criteria??[{type:'research',query:''}]};return;
    case 'goal-edit-cancel':s.goalForm=undefined;return;
    case 'goal-add-criterion':case 'goal-remove-criterion':
      s.goalForm=goalDraft(s,form);
      if(action==='goal-add-criterion')s.goalForm.criteria.push({type:'research',query:''});
      else {
        const removed=Number(id)+1;
        if(s.goalForm.criteria.some(c=>c.after===removed))throw Error('Remove dependencies on this check first.');
        s.goalForm.criteria.splice(removed-1,1);
        for(const row of s.goalForm.criteria)if(row.after>removed)row.after--;
      }
      return;
    case 'goal-save':{
      const {outcome,criteria,calls,bytes,brief}=goalDraft(s,form);
      let selected=criteria;
      if(criteria.length===1&&criteria[0].type==='research'&&!criteria[0].query.trim()){
        const row=criteria[0];
        if(row.crossCheck||row.sourceIds||row.sourceKind||row.maxAgeSeconds!==undefined||s.goal)row.query=outcome;
        else selected=undefined;
      }
      if(s.goal)await manage('goal.revise',{reviewToken:s.goal.reviewToken,
        ...(!brief&&sameCriteria(s.goal.criteria,selected)?{outcome}:{outcome,criteria:selected,brief})});
      else s.goal=await call('goal.open',{expectedTaskRevision:binding.taskRevision,outcome,brief,criteria:selected,budget:{calls,bytes}});
      s.goalForm=undefined;return;
    }
    case 'goal-refresh':return open(s.goal.goalId);
    case 'goal-preview':return manage('goal.preview');
    case 'goal-start':return manage('goal.start',{previewId:s.goal.previewId});
    case 'goal-pause':return manage('goal.pause');
    case 'goal-resume':return manage('goal.resume');
    case 'goal-stop-prompt':s.stopGoal=true;return;
    case 'goal-stop-cancel':s.stopGoal=false;return;
    case 'goal-stop':return manage('goal.stop');
    case 'goal-decision-open':s.goalDecision=id;return;
    case 'goal-decision-close':s.goalDecision=undefined;return;
    case 'goal-decide':return manage('goal.decide',{...Object.fromEntries(form),criterionId:s.goalDecision,reviewToken:s.goal.reviewToken});
    case 'goal-design':case 'goal-report':
      s.designRoute=undefined;
      s.report=await call('goal.report',{...p(),...(action==='goal-design'&&{format:'design'})});return;
    case 'goal-design-dismiss':s.designRoute=undefined;return;
    case 'goal-design-review':{
      if(!s.report?.draftRequest)throw Error('Prepare a current design draft first.');
      const status=await binding.providerCall('provider-status');
      if(!status.chat||!status.revision||!status.designDestination)throw Error('Connect a Chat model in Settings to propose an approach.');
      s.designRoute={revision:status.revision,destination:status.designDestination,previewId:s.report.previewId};
      return;
    }
    case 'goal-design-send':{
      const route=s.designRoute,report=s.report;
      s.designRoute=undefined;
      const guard=async()=>{
        if(!route||!report?.draftRequest||!binding.current()||document.hidden||!document.hasFocus()||route.previewId!==report.previewId)
          throw Error('Reopen the current draft and review the request.');
        const state=await binding.providerCall('provider-status');
        const current=await call('goal.get',{goalId:s.goal.goalId});
        if(!binding.current()||document.hidden||!document.hasFocus()||!state.chat||state.designDestination!==route.destination||
          state.revision!==route.revision||current.reviewToken!==report.basis||current.status==='stale'||current.status==='cancelled')
          throw Error('The sources or model have changed. Prepare a fresh draft.');
      };
      await guard();
      const result=await binding.providerCall('ask',report.draftRequest,route.revision);
      await guard();
      s.report=await call('goal.report',{...p(),format:'design',advice:{version:1,basis:report.basis,text:result.text}});
      return;
    }
    case 'goal-report-close':s.report=undefined;return;
    case 'goal-report-save':{
      const {previewId,previewDigest}=s.report;
      s.document=await call('document.create',{expectedRevision:'0',previewId,previewDigest});s.report=undefined;return;
    }
    case 'goal-report-open':return binding.openDocument(s.document.documentId);
  }
}

async function skillAction(s,action,id,form,call,t,binding){
  const expectedTaskRevision=binding.taskRevision;
  delete s.skillResult;
  const target=()=>({skillId:s.skill.skillId,expectedRevision:s.skill.revision,expectedTaskRevision});
  const open=async skillId=>{s.skill=await call('skill.get',{skillId});s.skillMode=undefined;};
  switch(action){
    case 'load':case 'skill-list':{
      const list=await call('skill.list');
      s.items=list.items;s.demonstrations=list.demonstrations;s.skill=s.skillMode=s.templateSource=undefined;return;
    }
    case 'skill-demonstration':{
      const {templateId,revision,lesson}=s.demonstrations[Number(id)];
      s.skill=undefined;s.skillMode='procedure';
      s.templateSource={templateId,revision,adapt:true};
      s.skillForm=structuredClone(lesson);
      s.skillDemo=s.skillForm.demonstration;return;
    }
    case 'skill-open':return open(id);
    case 'skill-refresh':return open(s.skill.skillId);
    case 'skill-new':
      s.skill=s.templateSource=undefined;s.skillMode='procedure';s.skillDemo=undefined;
      s.skillForm={title:'',intent:'',applicability:{taskKinds:[],requires:[],excludes:[]},parameters:[],steps:[skillStep()]};return;
    case 'skill-correct':s.templateSource=undefined;s.skillMode='procedure';s.skillForm=structuredClone(s.skill.candidate.lesson);
      s.skillDemo=s.skillForm.demonstration;return;
    case 'skill-add-parameter':case 'skill-remove-parameter':case 'skill-add-step':case 'skill-remove-step':
      s.skillForm=guideDraft(s.skillForm,form,t);
      if(action==='skill-add-parameter')s.skillForm.parameters.push({name:'',type:'text'});
      if(action==='skill-remove-parameter')s.skillForm.parameters.splice(Number(id),1);
      if(action==='skill-add-step')s.skillForm.steps.push(skillStep());
      if(action==='skill-remove-step')s.skillForm.steps.splice(Number(id),1);
      return;
    case 'skill-procedure':s.skillForm=guideDraft(s.skillForm,form,t);s.skillMode='demo';return;
    case 'skill-back-procedure':s.skillDemo=guideInput(s.skillForm,form,'demo',t);s.skillMode='procedure';return;
    case 'skill-edit-cancel':s.skillMode=undefined;return;
    case 'skill-save':{
      const {reason,...procedure}=s.skillForm;
      const lesson={...procedure,demonstration:guideInput(procedure,form,'demo',t)};
      s.skill=s.skill?await call('skill.correct',{...target(),lesson,reason}):await call('skill.teach',{expectedTaskRevision,lesson,...(s.templateSource&&{demonstration:s.templateSource})});
      s.skillMode=undefined;return;
    }
    case 'skill-review-open':s.skillMode='review';return;
    case 'skill-review':{
      const cases=[['fresh','ready'],['negative','inactive'],['drift','paused']].map(([kind,expected])=>({
        kind,expected,input:guideInput(s.skill.candidate.lesson,form,kind,t)
      }));
      s.skill=await call('skill.review',{...target(),reviewDigest:s.skill.reviewDigest,cases});s.skillMode=undefined;return;
    }
    case 'skill-use-open':s.skillMode='use';s.taskKind=binding.taskKind;return;
    case 'skill-use':{
      const {activeRevision,skillId,candidate,previous}=s.skill;
      const lesson=(activeRevision===candidate.revision?candidate:previous).lesson;
      const input={...guideInput(lesson,form,'use',t),taskKind:binding.taskKind};
      const result=await call('skill.use',{skillId,revision:activeRevision,expectedTaskRevision,input});
      if(result.mode!=='guidance_only'||result.skillId!==skillId||result.revision!==activeRevision||
        result.taskRevision!==expectedTaskRevision)throw Error('Refresh the skill to check the current review.');
      s.skillResult=result;
      s.skillMode=undefined;return;
    }
    case 'skill-withdraw-open':s.skillMode='withdraw';return;
    case 'skill-withdraw':s.skill=await call('skill.withdraw',target());s.skillMode=undefined;return;
  }
}

function gitReportMatches(result,record,preview){
  const {target,cleanliness,files,status}=result;
  const {bundle}=record;
  if(result.schemaVersion!==1||result.deliveryId!==record.deliveryId||result.revision!==record.revision||
    result.bundleDigest!==bundle.bundleDigest||result.provenance!=='authorized_checkout'||
    result.mode!=='checkout_preview_only'||result.coverage!=='selected_paths'||result.applicationAllowed!==false||
    !Array.isArray(result.effects)||result.effects.length||!target||!['repository','base','head'].every(k=>target[k]===bundle[k])||
    !/^(?:[\da-f]{40}|[\da-f]{64})$/.test(target.observedCommit)||target.observedBranch!=null&&typeof target.observedBranch!=='string'||
    !Array.isArray(cleanliness?.paths)||cleanliness.paths.length!==bundle.files.length||
    !cleanliness.paths.every((row,i)=>row?.path===bundle.files[i].name&&['dirty','verified_clean','unknown'].includes(row.status)))return false;
  const dirty=cleanliness.paths.some(row=>row.status==='dirty');
  if(cleanliness.status!==(dirty?'dirty':cleanliness.paths.some(row=>row.status==='unknown')?'unknown':'verified_clean'))return false;
  if(status==='blocked')return !preview&&files===undefined&&Array.isArray(result.paths)&&result.paths.length>0&&
    result.paths.every(path=>bundle.files.some(file=>file.name===path))&&
    ['selected_path_differs_from_imported_base','selected_path_differs_from_head_or_index'].includes(result.reason);
  return !dirty&&/^[\da-f]{64}$/.test(result.previewDigest)&&
    (preview?status==='basis_rechecked'&&result.previewDigest===preview.previewDigest&&
      JSON.stringify([target,cleanliness])===JSON.stringify([preview.target,preview.cleanliness]):
      status==='preview'&&typeof result.verifyId==='string'&&!!result.verifyId)&&
    Array.isArray(files)&&files.length===bundle.files.length&&files.every((row,i)=>{
      const file=bundle.files[i];
      return row?.path===file.name&&row.fileId===file.fileId&&row.beforeDigest===file.beforeDigest&&
        row.afterDigest===file.afterDigest&&row.diff===file.diff&&typeof row.reversalDiff==='string';
    });
}

async function gitAction(s,action,call,target,binding){
  const record=s.delivery,prior=s.gitReview;
  delete s.gitReview;
  if(action==='delivery-git-close')return;
  const open=action==='delivery-git-open'||action==='delivery-git-readback',verify=action==='delivery-git-recheck';
  const readback=open?action==='delivery-git-readback':prior?.readback;
  const current=()=>binding.current()&&s.delivery===record&&record?.status==='reviewed'&&record.proof?.current&&
    record.proof.bundleDigest===record.bundle?.bundleDigest&&!document.hidden&&document.hasFocus();
  if(!current()||!record.bundle?.files?.length||!open&&(!prior||prior.record!==record||prior.expiresAt<=Date.now()||
    !(verify?prior.report?.status==='preview'&&prior.report.verifyId:action==='delivery-git-confirm'&&prior.consentId)))
    throw Error('Reopen the current delivery and review the Git read first.');
  const base={...target(),proofId:record.proof.proofId,selection:readback?'readback':'reviewed'};
  const request=s.gitRequest={};
  try{
    const result=verify?await call('delivery.checkoutVerify',{...base,readGit:true,verifyId:prior.report.verifyId,previewDigest:prior.report.previewDigest}):
      await call('delivery.checkoutPreview',open?base:{...base,readGit:true,consentId:prior.consentId});
    const {expiresAt}=result;
    if(!current()||s.gitRequest!==request||!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now()||!new Date(expiresAt).toJSON())
      throw Error('Git review changed or expired. Compare with Git again.');
    if(open){
      const {root,paths,consentId}=result;
      if(result.version!==1||result.status!=='consent'||typeof consentId!=='string'||!consentId||typeof root!=='string'||!root||
        (readback?result.mode!=='checkout_readback_only'||expiresAt>Date.now()+60000:result.mode!==undefined)||
        JSON.stringify(paths)!==JSON.stringify(record.bundle.files.map(file=>file.name)))throw Error('Could not verify the requested paths.');
      s.gitReview={record,root,paths,expiresAt,consentId,readback};
    }else{
      if(readback?!readbackMatches(result,record,prior.expiresAt,prior.report):!gitReportMatches(result,record,verify?prior.report:undefined))
        throw Error('Could not verify this comparison against the current review. Refresh the delivery.');
      s.gitReview={record,root:prior.root,paths:prior.paths,expiresAt,report:result,readback};
    }
  }finally{
    if(s.gitRequest===request)delete s.gitRequest;
  }
}

async function deliveryAction(s,action,id,form,call,t,binding){
  const expectedTaskRevision=binding.taskRevision;
  const target=()=>({deliveryId:s.delivery.deliveryId,expectedRevision:s.delivery.revision,expectedTaskRevision});
  if(s.delivery?.bundle?.snapshotRoot&&(action.startsWith('delivery-git-')||
     ['delivery-compare-files','delivery-compare-confirm','delivery-finish-partial','delivery-reverse-partial'].includes(action)||
     action==='delivery-patch-download'&&s.portable?.recovery))
    throw Error('Checkout comparisons are unavailable for mapped bundles.');
  if(action.startsWith('delivery-git-'))return gitAction(s,action,call,target,binding);
  if(action.startsWith('change-'))return changeAction(s,action,form,call,binding);
  if(action.startsWith('tap-'))return tapAction(s,action,form,call,target);
  const clearRehearsal=()=>{s.checkedPin=s.match=s.portable=s.selectedChanges=s.draftPins=s.selectionWarning=s.change=s.tap=s.repair=undefined;s.deliveryRehearsal=false;s.manifest=s.simulation=s.checkReport=s.checkFiles=s.checkDeliveries=undefined;
    s.displayedPaths=s.checkIds=s.previousCheckDelivery=s.manifestDraft=undefined;};
  const open=async deliveryId=>{s.delivery=await call('delivery.get',{deliveryId});s.deliveryReview=s.deliveryEdit=false;clearRehearsal();};
  const recordReview=async checkReview=>{
    const prior=s.delivery,{deliveryId,revision,reviewDigest}=prior;
    const saved=await call('delivery.review',{...target(),reviewDigest,...(checkReview&&{checkReview})});
    if(!binding.current()||s.delivery!==prior)return;
    s.deliveryReview=false;
    clearRehearsal();
    if(saved.deliveryId!==deliveryId||saved.revision!==String(Number(revision)+1)){
      s.delivery={deliveryId,status:'unavailable'};
      throw Error('The review could not be confirmed. Reopen the delivery before continuing.');
    }
    // A confirmed write survives a failed read. Never supply a patch or
    // operator reference from the write reply or a different review.
    const receipt=s.delivery={deliveryId,revision:saved.revision,status:'unavailable',reviewReceipt:true};
    const proof=saved.proof;
    if(!proof?.proofId||proof.reviewedRevision!==revision||proof.bundleDigest!==prior.bundle.bundleDigest||
       proof.reviewDigest!==(checkReview?.pin??reviewDigest))return;
    receipt.proofId=proof.proofId;
    if(document.hidden||!document.hasFocus())return;
    let fresh;
    try{fresh=await call('delivery.get',{deliveryId})}
    catch(error){
      if(error.accessLost||!binding.current())throw error;
      return;
    }
    if(binding.current()&&!document.hidden&&document.hasFocus()&&s.delivery===receipt&&
      fresh.deliveryId===deliveryId&&fresh.revision===receipt.revision&&
      fresh.status==='reviewed'&&fresh.proof?.current===true&&fresh.proof.proofId===proof.proofId&&
      fresh.proof.reviewDigest===proof.reviewDigest&&fresh.bundle?.bundleDigest===proof.bundleDigest&&
      fresh.bundle.taskRevision===expectedTaskRevision)s.delivery=fresh;
  };
  switch(action){
    case 'load':case 'delivery-list':{
      const {items,predecessors}=await call('delivery.list');
      s.items=items;s.predecessors=predecessors??[];s.delivery=s.deliveryEdit=undefined;clearRehearsal();return;
    }
    case 'delivery-open':return open(id);
    case 'delivery-refresh':return open(s.delivery.deliveryId);
    case 'delivery-compare-close':s.match=s.portable=undefined;return;
    case 'delivery-compare-files':case 'delivery-compare-confirm':{
      const record=s.delivery,consentId=action==='delivery-compare-confirm'?s.match?.consentId:undefined;
      s.match=s.portable=undefined;
      if(!record?.proof?.current||action==='delivery-compare-confirm'&&!consentId||!binding.current()||
          document.hidden||!document.hasFocus())throw Error('Review the current delivery first.');
      const result=await call('delivery.compareFiles',{...target(),proofId:record.proof.proofId,consentId});
      if(binding.current()&&s.delivery===record&&!document.hidden&&document.hasFocus())s.match=result;
      return;
    }
    case 'delivery-patch-close':s.portable=undefined;return;
    case 'delivery-finish-partial':case 'delivery-reverse-partial':{
      const record=s.delivery;
      s.portable=undefined;
      if(!s.match?.comparisonId||!record?.proof?.current)throw Error('Compare the current files first.');
      const direction=action==='delivery-finish-partial'?'forward':'reverse';
      s.portable=await call('delivery.recoveryPatch',{...target(),proofId:record.proof.proofId,comparisonId:s.match.comparisonId,direction});
      return;
    }
    case 'delivery-patch-forward':case 'delivery-patch-reverse':case 'delivery-patch-download':{
      const saving=action==='delivery-patch-download',preview=s.portable,record=s.delivery;
      s.portable=undefined;
      if(!record?.proof?.current||saving&&!preview)throw Error('Review the current delivery first.');
      const direction=saving?preview.direction:action==='delivery-patch-reverse'?'reverse':'forward';
      const fields={...target(),proofId:record.proof.proofId,direction,...(saving&&{previewDigest:preview.previewDigest})};
      let result;
      if(saving&&preview.recovery){
        if(!s.match?.comparisonId||!preview.confirmId||document.hidden||!document.hasFocus()||!binding.current())
          throw Error('Compare the current files first.');
        const comparisonId=s.match.comparisonId;
        s.match=undefined;
        result=await call('delivery.recoveryPatch',{...fields,comparisonId,confirmId:preview.confirmId});
      }else result=await call('delivery.patch',fields);
      if(!binding.current()||s.delivery!==record||document.hidden||!document.hasFocus())throw Error('Reopen the delivery and review the patch.');
      if(record.bundle.snapshotRoot&&(result.checkoutComparisonAllowed!==false||result.recovery||
        result.deliveryId!==record.deliveryId||result.revision!==record.revision||result.proofId!==record.proof.proofId||
        result.bundleDigest!==record.bundle.bundleDigest||result.direction!==direction||!Array.isArray(result.files)||
        result.files.length!==record.bundle.files.length||result.files.some((file,i)=>file?.name!==record.bundle.files[i].name)))
        throw Error('Could not confirm the mapped patch. Reopen the delivery.');
      if(!saving){s.portable=result;return}
      if(result.previewDigest!==preview.previewDigest||result.text!==preview.text||result.filename!==preview.filename)
        throw Error('Patch changed. Review the new version.');
      const url=URL.createObjectURL(new Blob([result.text],{type:'application/octet-stream'}));
      const link=document.createElement('a');
      link.href=url;link.download=result.filename;
      try{link.click()}finally{setTimeout(()=>URL.revokeObjectURL(url),10000)}
      return;
    }
    case 'delivery-new':case 'delivery-edit':
      deliveryChoices(s,await call('file.list'),expectedTaskRevision);s.deliveryEdit=true;return;
    case 'delivery-edit-cancel':s.displayedPaths=s.selectedChanges=s.draftPins=s.selectionWarning=undefined;s.deliveryEdit=false;return;
    case 'delivery-save':{
      const value=Object.fromEntries(form);
      const details={plan:{summary:value.summary,risks:t.lines(value.risks),checks:t.lines(value.checks)},
        critique:{findings:t.lines(value.findings),openQuestions:t.lines(value.questions)},
        pr:{title:value.title,body:value.body,rollback:value.rollback}};
      if(s.delivery)s.delivery=await call('delivery.update',{...target(),...details,policyFileId:value.policyFileId||null,
        ciFileId:value.ciFileId||null,releaseFileId:value.releaseFileId||null,metricFileIds:form.getAll('metricFileIds')});
      else{
        // Use the revisions and receipts shown when choosing the links. A
        // refresh at submit time could silently accept a newer review.
        if(value.requirementFileId){
          const file=deliveryRequirements(s).find(file=>file.fileId===value.requirementFileId);
          if(!file)throw Error('Choose a current saved ticket or decision.');
          details.plan.requirementFileId=file.fileId;
          details.plan.requirementRevision=file.revision;
        }
        if(value.afterDeliveryId){
          const previous=s.predecessors?.find(row=>row.deliveryId===value.afterDeliveryId);
          if(!previous?.proofId)throw Error('Reopen delivery reviews to choose an earlier review.');
          details.plan.afterDeliveryId=previous.deliveryId;
          details.plan.afterProofId=previous.proofId;
        }
        const fileIds=form.getAll('fileIds');
        if(!fileIds.length||fileIds.length>10||new Set(fileIds).size!==fileIds.length||
          fileIds.some(id=>!s.draftPins?.has(id)))throw Error('Choose one to ten current changed drafts.');
        const {snapshotRoot}=value;
        if(form.getAll('snapshotRoot').length!==1||!s.displayedPaths||snapshotRoot!==s.displayedPaths.root||
           JSON.stringify(fileIds)!==JSON.stringify(s.displayedPaths.ids))
          throw Error('Choose the current drafts and review their patch paths again.');
        const draftPins=fileIds.map(fileId=>({fileId,pin:s.draftPins.get(fileId)}));
        s.delivery=await call('delivery.prepare',{expectedTaskRevision,...details,fileIds,draftPins,
          ...(snapshotRoot&&{snapshotRoot}),repository:value.repository,base:value.base,head:value.head});
      }
      s.deliveryReview=s.deliveryEdit=false;clearRehearsal();return;
    }
    case 'delivery-checked-close':s.checkedPin=undefined;return;
    case 'delivery-checked-open':s.deliveryReview=false;s.checkedPin=s.checkReport?.checkReview?.pin;return;
    case 'delivery-checked-save':{
      const {checkReview}=s.checkReport??{};
      if(!checkReview||s.checkReport.evidenceBlock||checkReview.pin!==s.checkedPin||!s.delivery.reviewDigest||
        s.checkReport.runner&&!checkReview.runner)throw Error('Assess the exact reports again.');
      s.checkedPin=undefined;
      return recordReview(checkReview);
    }
    case 'delivery-review-open':s.checkedPin=undefined;s.deliveryReview=true;return;
    case 'delivery-review-close':s.deliveryReview=false;return;
    case 'delivery-review':return recordReview();
    case 'delivery-manifest-open':{
      if(s.delivery.repair)return deliveryAction(s,'delivery-retest',id,form,call,t,binding);
      const draft=s.manifest?.policy;
      clearRehearsal();s.manifestDraft=draft;s.deliveryRehearsal=true;return;
    }
    case 'delivery-manifest-close':clearRehearsal();return;
    case 'delivery-runner-assess':{
      const opened=s.prepReconciled,input=s.prepRunnerInput,base=target();
      s.prepReconciled=s.prepRunnerInput=s.prepConflict=s.checkedPin=s.checkReport=undefined;
      if(!input||!opened||input.deliveryId!==base.deliveryId||input.expectedRevision!==base.expectedRevision||
         opened.resultStatus!=='matched'||opened.attemptHistory?.status!=='consistent'||opened.runtimeBlock)
        throw Error('Reconcile this attempt again before inspecting its checks.');
      const result=await call('delivery.runnerReconcile',input);
      if(result.checkpointDigest!==opened.checkpointDigest||result.assessmentDigest!==opened.assessmentDigest||
         result.resultStatus!=='matched'||result.attemptHistory?.status!=='consistent'||result.executionAllowed!==false||
         result.runtimeBlock||JSON.stringify(result.runtimeEvidence)!==JSON.stringify(opened.runtimeEvidence)||
         result.applicationAllowed!==false||result.retryAllowed!==false||result.next?.action!==opened.next.action)
        throw Error(result.next?.message??'The attempt changed. Reconcile the supplied observations again.');
      const {policy,evidenceFileIds,previousDeliveryId,next,attempt}=result;
      const approval=next.action==='review_checks'?next.review:undefined;
      if(approval?(!approval.checkReview?.runner||approval.reviewDigest!==s.delivery.reviewDigest||
          approval.checkReview.pin!==opened.next.review?.checkReview?.pin):
          (next.action!=='review_repair'||!next.repairs?.length||!next.repairs.every(item=>item.runner)))
        throw Error('The suggested review changed. Refresh the delivery before continuing.');
      const manifest=await call('delivery.manifest',{...base,policy});
      const report=await call('delivery.assessChecks',{...base,policy,evidenceFileIds,previousDeliveryId});
      if(manifest.manifestDigest!==result.manifestDigest||report.assessmentDigest!==result.assessmentDigest||
         report.evidenceBlock||approval&&!report.checkReview)
        throw Error('The selected reports changed. Reconcile this attempt again.');
      clearRehearsal();
      Object.assign(s,{deliveryReview:false,deliveryRehearsal:true,manifest,checkIds:evidenceFileIds,previousCheckDelivery:previousDeliveryId,
        checkReport:{...report,checkReview:approval?.checkReview,runner:{attempt,next}}});
      return;
    }
    case 'delivery-manifest':{
      const {toolchain,maxSeconds,maxOutputBytes}=Object.fromEntries(form);
      const checks=form.getAll('checks').map(check=>check==='toolchain'?['go','swift','jvm'].includes(toolchain)?'build':'typecheck':check);
      const withheld=form.getAll('withheld');
      if(!checks.length||!withheld.length)throw Error('Select at least one baseline and candidate check and one independent case.');
      const minimum=checks.length*2+withheld.length;
      const maxSteps=Number(form.get('maxSteps')||minimum);
      if(!Number.isSafeInteger(maxSteps)||maxSteps<minimum||maxSteps>12)
        throw Error(`These checks need at least ${minimum} steps. Enter a whole number from ${minimum} to 12 or leave the limit blank.`);
      const policy={toolchain,checks,withheld,maxSteps,maxSeconds:Number(maxSeconds),maxOutputBytes:Number(maxOutputBytes)};
      s.manifest=await call('delivery.manifest',{...target(),policy});s.manifestDraft=undefined;return;
    }
    case 'delivery-checks-open':
    case 'delivery-assess-checks':{
      const pin=s.delivery.repair;
      s.checkReport=undefined;
      s.checkIds=[...new Set([...(pin?.evidenceFileIds??[]),...(form?.getAll('evidenceFileIds')??s.checkIds??[])])];
      s.previousCheckDelivery=pin?.previousDeliveryId??form?.get('previousDeliveryId')??s.previousCheckDelivery;
      if(action==='delivery-checks-open'){
        const files=(await call('file.list')).files,deliveries=(await call('delivery.list')).items;
        s.checkFiles=files;s.checkDeliveries=deliveries;
      }
      s.checkReport=await call('delivery.assessChecks',{...target(),policy:s.manifest.policy,evidenceFileIds:s.checkIds,
        ...(s.previousCheckDelivery?{previousDeliveryId:s.previousCheckDelivery}:{})});
      return;
    }
    case 'delivery-retest':{
      const {policy,evidenceFileIds,previousDeliveryId}=s.delivery.repair;
      const manifest=await call('delivery.manifest',{...target(),policy});
      const {files}=await call('file.list'),{items}=await call('delivery.list');
      const report=await call('delivery.assessChecks',{...target(),policy,evidenceFileIds,previousDeliveryId});
      clearRehearsal();
      Object.assign(s,{deliveryRehearsal:true,manifest,checkFiles:files,checkDeliveries:items,checkReport:report,
        previousCheckDelivery:previousDeliveryId,checkIds:evidenceFileIds});
      return;
    }
    case 'delivery-repair-open':{
      const report=s.checkReport,choice=report?.runner?.next.repairs?.find(row=>row.receiptId===id);
      if(!report||report.evidenceBlock||report.runner&&!choice?.runner||s.previousCheckDelivery||s.delivery.repair)
        throw Error('Select a current failed candidate before preparing a repair.');
      const input={...target(),policy:s.manifest.policy,evidenceFileIds:s.checkIds,receiptId:id,
        assessmentDigest:choice?choice.assessmentDigest:report.assessmentDigest,...(choice&&{runner:choice.runner})};
      const failure=await call('delivery.repairPreview',input);
      if(failure.assessmentDigest!==input.assessmentDigest||failure.receiptId!==id)throw Error('Review the current failure again.');
      s.repair={input,failure,text:failure.original};
      return;
    }
    case 'delivery-repair-close':s.repair=undefined;return;
    case 'delivery-repair-edit':s.repair.preview=s.repair.route=undefined;return;
    case 'delivery-repair-model':{
      const repair=s.repair;
      if(!repair.failure.modelRequest)throw Error('A model request is unavailable for this check.');
      if(updateBytes(repair.text,form.get('text'))!==repair.failure.original)
        throw Error('Preview the manual edits first or restore the original file to request a model suggestion.');
      const status=await binding.providerCall('provider-status');
      if(!status.code||!status.codeDestination||!status.revision)throw Error('Connect a coding model in Settings first.');
      const grant=await call('delivery.repairPreview',{...repair.input,routeRevision:status.revision});
      if(!grant.sendKey||JSON.stringify(grant.modelRequest)!==JSON.stringify(repair.failure.modelRequest))
        throw Error('The failure changed. Review a fresh request.');
      repair.route={revision:status.revision,destination:status.codeDestination,sendKey:grant.sendKey};
      return;
    }
    case 'delivery-repair-send':{
      const repair=s.repair,route=repair.route;
      repair.route=undefined;
      const guard=async()=>{
        if(!route||document.hidden||!document.hasFocus()||!binding.current())throw Error('Review a fresh model request.');
        const state=await binding.providerCall('provider-status');
        const current=await call('delivery.repairPreview',repair.input);
        if(!state.code||state.codeDestination!==route.destination||route.revision!==state.revision||document.hidden||
          !document.hasFocus()||!binding.current()||JSON.stringify(current.modelRequest)!==JSON.stringify(repair.failure.modelRequest))
          throw Error('The model or failure changed. Review a fresh request.');
      };
      await guard();
      const preview=await call('delivery.repairSuggest',{...repair.input,routeRevision:route.revision,sendKey:route.sendKey});
      if(document.hidden||!document.hasFocus()||!binding.current()||!preview.previewDigest||
          preview.receiptId!==repair.input.receiptId||preview.fileId!==repair.failure.fileId||!preview.text)
        throw Error('Review a fresh model request.');
      Object.assign(repair,{text:preview.text,preview});
      return;
    }
    case 'delivery-repair-preview':{
      const repair=s.repair;
      const text=updateBytes(repair.text,form.get('text'));
      const preview=await call('delivery.repairPreview',{...repair.input,text});
      Object.assign(repair,{text,preview});return;
    }
    case 'delivery-repair-save':{
      const repair=s.repair;
      if(repair.uncertain||!repair.preview?.previewDigest)throw Error('Verify the delivery list before continuing.');
      repair.uncertain=true;
      const {deliveryId}=await call('delivery.repairSave',{...repair.input,text:repair.text,previewDigest:repair.preview.previewDigest});
      await open(deliveryId);
      return;
    }
    case 'delivery-simulate':{
      const {policy,manifestDigest}=s.manifest;
      const receipts=manifestRows(policy).flatMap((row,index)=>{
        const outcome=form.get('result'+index);
        return outcome?[{...row,outcome}]:[];
      });
      s.simulation=await call('delivery.simulate',{...target(),policy,manifestDigest,receipts,repairAttempts:Number(form.get('repairAttempts'))});return;
    }
  }
}

export function workAction(pane,s,action,id,form,call,t,binding){
  if(pane==='goals'){
    const previous=s.goalOptions,forget=s.forgetCopy;
    delete s.goalOptions;
    delete s.forgetCopy;
    if(action==='goal-options'&&form?.has('resourceFilter'))s.goalFilter={text:String(form.get('resourceFilter'))};
    if(!['goal-options','goal-connectors','goal-resource-read','goal-resource-save','goal-resource-dismiss'].includes(action))
      delete s.goalFilter;
    if(action.startsWith('goal-resource-'))return resourceAction(s,action,id,previous,forget,call,binding);
    if(action==='goal-options'||action==='goal-connectors')return findGoalOptions(s,previous,action==='goal-connectors',call);
  }
  if(action.startsWith('priority-'))return priorityAction(s,action,call,binding);
  if(pane==='goals')return goalAction(s,action,id,form,call,binding);
  if(pane==='skills')return skillAction(s,action,id,form,call,t,binding);
  return deliveryAction(s,action,id,form,call,t,binding);
}

