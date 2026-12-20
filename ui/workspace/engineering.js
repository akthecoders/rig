import {button,esc,item} from './views.js';

const purposes={feature:'Feature change',design:'Design',review:'Change review',incident:'Incident review'};
const buttonFor=(id,label,primary=false)=>button(id,esc(label),primary?'primary':'');

export function planFields(task,files,lab,findings=[]){
  const defaultPurpose=Object.hasOwn(purposes,task.kind)?task.kind:'feature';
  const snapshots=files.length?`<fieldset class="planInputs"><legend>Snapshots</legend>
    <p class="hint">Leave the selection empty to rank eligible snapshots for this task.</p>
    ${files.map((file,i)=>`<label><input name="source-${i}" type="checkbox"><span>${esc(file.name)} <small>${esc(file.kind)} · r${esc(file.revision)}</small></span></label>`).join('')}
  </fieldset>`:'<p class="hint">No snapshots have been imported. A proposal will list the missing evidence.</p>';
  const reviewed=findings.length?`<label>Reuse a reviewed finding<select name="findingId">
    <option value="">No previous finding</option>
    ${findings.map(finding=>`<option value="${esc(finding.findingId)}">${esc(finding.title)} · ${esc(finding.findingId.slice(0,8))}</option>`).join('')}
  </select></label>`:'';
  return `<label>Purpose<select name="purpose">${Object.entries(purposes).map(([id,label])=>
    `<option value="${id}" ${id===defaultPurpose?'selected':''}>${label}</option>`).join('')}</select></label>${snapshots}${reviewed}
    ${lab?`<label>Independent service records<select name="serviceSet"><option value="">None</option><option value="work">North · tickets, reviews and team</option><option value="media">Media · contracts and delivery</option><option value="relay">Relay · feature and incident</option></select></label>
      <label>Transport<select name="transport"><option value="local">Private snapshots · mixed for services</option>
      <option value="direct">Direct service fixture</option><option value="current">Current MCP fixture</option>
      <option value="legacy">Legacy MCP fixture</option><option value="mixed">Mixed fixture</option></select></label>`:''}`;
}

function steps(list){
  return list.length?`<ol class="planSteps">${list.map(step=>`<li>
    <strong>${esc(step.name)}</strong> <small>${esc(step.state)} · ${esc(step.source)} · r${esc(step.revision)}</small>
    <p>${esc(step.reason)}${step.route?' · '+esc(step.route):''}</p>
    ${step.after.length?`<small>After ${esc(step.after.map(i=>i+1).join(', '))}</small>`:''}
  </li>`).join('')}</ol>`:'<p>No snapshots selected.</p>';
}

export function previewPlan(plan){
  return `<p class="hint">${esc(plan.transport==='local'?'Private snapshots':plan.transport+' fixture transport')} · ${plan.steps.length} planned read${plan.steps.length===1?'':'s'}</p>
    ${steps(plan.steps)}
    ${plan.omitted?`<p>${esc(plan.omitted)} eligible snapshots were outside the read limit.</p>`:''}
    <div class="actions">${buttonFor('engineering-start','Start approved reads',true)}${buttonFor('engineering-new','Change selection')}</div>`;
}

export function progressView(result){
  const complete=['complete','partial'].includes(result.status);
  return `<p role="status">${esc(result.status)} · ${esc(result.calls)} read${result.calls===1?'':'s'}</p>${steps(result.steps)}
    ${result.gaps.length?`<p>Outstanding sources · ${esc(result.gaps.join(', '))}</p>`:''}
    <div class="actions">
      ${complete?buttonFor('engineering-card','Review proposal',true):''}
      ${result.status==='running'?buttonFor('engineering-progress','Refresh progress',true)+buttonFor('engineering-cancel','Cancel reads'):buttonFor('engineering-new','New plan')}
    </div>`;
}

export function cardView(card,alreadyRequested,{style='default',controls=''}={}){
  const citations=card.citations.map((citation,i)=>item('engineering-citation','ref',
    citation.name+':'+citation.line,'Revision '+citation.revision+' · '+citation.excerpt,i)).join('');
  const refs=citations?`<div class="dialoglist">${citations}</div>`:'';
  const reviewed=card.reviewed.map(file=>`<li>${esc(file.name)} · Revision ${esc(file.revision)} · Draft ${esc(file.draftRevision)}</li>`).join('');
  const reused=card.finding?`<p class="facts">Reused finding · ${esc(card.finding.title)} · ${esc(card.finding.taskTitle)} · Revision ${esc(card.finding.revision)}</p>`:'';
  return `<p>${esc(card.summary)}</p>${controls}${reused}<pre class="planText">${esc(card.text)}</pre>
    ${refs?(style==='compact'?`<details><summary>Citations (${card.citations.length})</summary>${refs}</details>`:`<h3>Citations</h3>${refs}`):''}
    ${style==='expanded'&&reviewed?`<h3>Reviewed snapshots</h3><ul class="planReviewed">${reviewed}</ul>`:''}
    <div class="actions">${alreadyRequested?'<p>Check Documents for the result of the earlier create request.</p>':buttonFor('engineering-save','Create editable document',true)}${buttonFor('engineering-progress','Back to reads')}</div>`;
}
