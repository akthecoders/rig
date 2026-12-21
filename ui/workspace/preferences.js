import {patternNames} from './board.js';
import {button,esc,item} from './views.js';

export const evidenceStyles={compact:'Compact',expanded:'Expanded',default:'Default'};
export const styleName=style=>evidenceStyles[style]??'Default';

function time(hour){return String(hour).padStart(2,'0')+':00'}
function expiry(expires){
  return expires?' · Until '+new Date(expires).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'}):'';
}

export function preferenceNotice(state){
  return [state?.reminder?.reason,state?.suggestion?.reason].filter(Boolean).join(' · ');
}

export function taskEvidenceNotice(state,hint,revision){
  if(!state?.learning||hint?.version!==1||hint.preferenceRevision!==state.revision||
    hint.taskRevision!==revision||!Number.isSafeInteger(hint.expiresAt)||hint.expiresAt<=Date.now())return '';
  return hint.suggestion+' '+hint.reason;
}

export function taskNextStepNotice(state,hint,revision,sessionId){
  if(state?.nextStepLearning!==true||hint?.version!==1||!state.revision||hint.preferenceRevision!==state.revision||
    !revision||hint.taskRevision!==revision||!sessionId||hint.sessionId!==sessionId||
    !Number.isSafeInteger(hint.expiresAt)||hint.expiresAt<=Date.now()||
    ![hint.nextStepId,hint.suggestion,hint.reason].every(value=>typeof value==='string'&&value.trim()))return '';
  return hint.suggestion+' '+hint.reason;
}

export function preferencePanel(project,state,canApply){
  const saved='Project evidence detail · '+styleName(state.style)+expiry(state.expiresAt);
  const suggestion=state.suggestion&&`<article class="facts"><strong>Suggested preference</strong>
      <p>${esc(styleName(state.suggestion.style))} · ${esc(state.suggestion.reason)}${esc(expiry(state.suggestion.expiresAt))}</p>
      <div class="actions">${canApply?button('preference-apply','Save for '+esc(project.name),'primary',state.suggestion.style):''}
        ${button('preference-dismiss','Dismiss')}</div></article>`;
  return `<p>${esc(project.name)} · Private on this device</p>
    <div class="dialoglist">
      <div class="facts"><strong>${esc(saved)}</strong><p>${state.learning?'Learning from explicit evidence choices.':'Evidence learning is off.'}</p>
        <p>Private next-step suggestions are ${state.nextStepLearning===true?'on':'off'}.</p>
        <p>${state.schedule?`Briefing at ${time(state.schedule.hour)} · Quiet hours ${time(state.schedule.quietStart)}–${time(state.schedule.quietEnd)}${state.schedule.onCall?' · Prioritize on-call reminders':''}`:'No briefing scheduled.'}</p></div>
      ${state.reminder?`<article class="facts"><strong>Briefing reminder</strong><p>${esc(state.reminder.reason)} · ${esc(state.reminder.count)} work items</p></article>`:''}
      ${suggestion||''}
      ${state.patternLearning?'<div class="facts"><strong>Private workflow patterns</strong><p>Last 30 days · Never shared automatically</p>'+
        (state.patterns.map(p=>'<p>'+esc(patternNames[p.patternId]??p.patternId)+' · '+esc(p.tasks)+' distinct tasks</p>').join('')||'<p>Suggestions require three distinct tasks.</p>')+'</div>':''}
      ${item('preference-configure','sliders','Configure learning and briefings')}
      ${item('preference-forget','hist','Forget learning history','Remove recorded choices','history')}
      ${item('preference-forget','pin','Forget saved project style','Restore the default evidence view and clear choice history','setting')}
      ${item('preference-forget','close','Reset personal preferences','Remove the project’s learning, style and schedule','all')}
    </div>`;
}

export function preferenceFields(state){
  const schedule=state.schedule;
  const hour=(name,label,selected)=>`<label>${label}<select name="${name}">
    ${Array.from({length:24},(_,n)=>`<option value="${n}" ${n===selected?'selected':''}>${time(n)}</option>`).join('')}</select></label>`;
  return `<label class="preferenceChoice"><input type="checkbox" name="learning" ${state.learning?'checked':''}> Learn from my evidence display choices and accepted reviews. Suggest evidence types I have used in similar tasks during the last 30 days.</label>
    <label class="preferenceChoice"><input type="checkbox" name="nextStepLearning" ${state.nextStepLearning===true?'checked':''}> Suggest my next step in this project. Rig remembers only the categories and order of completed actions, privately on this device for up to 30 days. Turning this off clears that history.</label>
    <label class="preferenceChoice"><input type="checkbox" name="patternLearning" ${state.patternLearning?'checked':''}> Count reviewed workflows privately for 30 days. Sharing an abstract pattern requires a separate team decision.</label>
    <label class="preferenceChoice"><input type="checkbox" name="scheduled" ${schedule?'checked':''}> Schedule a briefing reminder</label>
    <fieldset id="preference-schedule" ${schedule?'':'disabled'}><legend>Briefing and quiet hours</legend>
      ${hour('hour','Briefing time',schedule?.hour??9)}
      ${hour('quietStart','Quiet hours start',schedule?.quietStart??22)}
      ${hour('quietEnd','Quiet hours end',schedule?.quietEnd??7)}
      <label class="preferenceChoice"><input type="checkbox" name="onCall" ${schedule?.onCall?'checked':''}> Prioritize on-call work</label>
    </fieldset>`;
}

export function evidenceControls(project,state,selected){
  if(!state)return '';
  const effective=selected||state.style||'default';
  return `<div class="evidencePrefs"><p><strong>Evidence detail</strong> · ${esc(project.name)}</p>
    <p class="hint">${selected?'This proposal only.':state.style==='default'?'Default for this proposal.':`Saved for this project${esc(expiry(state.expiresAt))}.`}
      ${state.learning?'Learning is on.':''}</p>
    <div class="actions">${['compact','expanded'].map(style=>
      `<button type="button" aria-pressed="${effective===style}" data-act="evidence-style" data-i="${style}">${esc(styleName(style))}</button>`).join('')}
      ${selected?button('evidence-keep','Save for this project','',selected):''}
      ${state.style!=='default'?button('evidence-forget','Forget project style'):''}</div>
    ${state.suggestion?`<p class="hint">${esc(state.suggestion.reason)} · ${esc(styleName(state.suggestion.style))}${esc(expiry(state.suggestion.expiresAt))}</p>`:''}
  </div>`;
}
