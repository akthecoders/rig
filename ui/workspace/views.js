import {ic,rmark} from './art.js';
export const esc=value=>String(value??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const types={feature:['Feature','build'],incident:['On call','page'],design:['Design','doc'],local:['Other','stack']};
const symbol=kind=>types[kind]?.[1]??'stack';
const mark=kind=>`<span class="umark ${symbol(kind)}">${ic(symbol(kind),18)}</span>`;
export const button=(id,html,cls='ubare',i='',title='')=>`<button type="button" data-act="${id}" data-i="${esc(i)}" class="${cls}" ${title?`title="${esc(title)}" aria-label="${esc(title)}"`:''}>${html}</button>`;
export const icon=(id,glyph,title,cls='ui')=>button(id,ic(glyph),cls,'',title);
export const item=(act,glyph,label,detail='',i='')=>button(act,`${ic(glyph,19)}<span>${esc(label)}${detail?`<small>${esc(detail)}</small>`:''}</span>${ic('right',15)}`,'menuItem',i);
export const taskTitle=t=>t?.taskNumber?t.title+' · Task '+t.taskNumber:t?.title;
export const taskLabel=t=>[t.projectName,t.reference||t.taskId?.slice(0,8),t.reason&&t.reason!=='Available'?t.reason:types[t.kind]?.[0]].filter(Boolean).join(' · ');
export const workItem=(t,i,act='open',cls='aTask')=>button(act,`${mark(t.kind)}<span class="aMeta"><strong>${esc(taskTitle(t))}</strong><small>${esc(taskLabel(t))}</small></span>${ic('right',15)}`,cls,i);
const shortcut=(action,glyph,title,label)=>button(action,`<span class="umark ${glyph}">${ic(glyph,18)}</span><span class="aMeta"><strong>${title}</strong><small>${label}</small></span>${ic('right',15)}`,'aTask');
const projectScope=label=>button('scope',`${ic('folder',16)}<span class="truncate">${esc(label)}</span>${ic('fold',13)}`,'ubare projectScope','','Switch project');
const brand=`${rmark} Rig`;
const nav=(act,glyph,text)=>button(act,`${ic(glyph,16)}${text}`,'aChip');

export const assistantLayouts={ambient:['Ambient','orbit'],command:['Command','home'],adaptive:['Adaptive','spark']};
export const assistantPanels={reviews:['My reviews','review'],activity:['Work in progress','stack'],service:['On call','page']};
const reviewTask=t=>/(discussion|review|suggestion|document draft)/i.test(t.reason);
const needsAttention=t=>t.unreviewed||t.reason&&t.reason!=='Available';
const rowsFor=(tasks,selected,limit=4)=>tasks.map((t,i)=>({t,i})).filter(({t})=>selected(t)).slice(0,limit);
const panelRows=(tasks,predicate,empty)=>rowsFor(tasks,predicate).map(({t,i})=>workItem(t,i,'preview','aTask')).join('')||`<p>${empty}</p>`;
export function panel(key,tasks){
  const [label,glyph]=assistantPanels[key];
  const entries={
    reviews:()=>panelRows(tasks,reviewTask,'No reviews need attention.'),
    activity:()=>panelRows(tasks,t=>!reviewTask(t)&&t.kind!=='incident','No active work in this scope.'),
    service:()=>panelRows(tasks,t=>t.kind==='incident','No incident tasks in this scope.')
  };
  return `<section class="aPanel"><h2>${label}${ic(glyph,16)}</h2>${entries[key]()}</section>`;
}
export function canReadReply(reply,mode){
  return reply?.role==='assistant'&&mode.speak===true&&reply.speechRevision===mode.revision&&
    (!reply.privateAnswer||!!mode.revision&&mode.speakLocal===true);
}
export function assistantInput({chat,result,mode,task,attach,savedContext,paper,query,spoken,talk,thinking,handsFree,interruptions,researchAvailable,compact=false}){
  const answered=chat.length||result||thinking;
  // A local progress recap is never a chat bubble or an attachment.
  const details=task&&result?.intent==='context'&&result.contextual&&result.chat==='never'&&Array.isArray(result.sections)?
    result.sections.filter(row=>typeof row?.summary==='string'&&row.summary&&!result.summary.includes(row.summary)):[];
  const bubbles=chat.map((t,i)=>`<div class="bubble ${t.role}"><small>${t.role==='user'?'You':'Rig · AI suggestion'+(t.fallbackModel?' · Fallback assignment · '+esc(t.fallbackModel):'')+
    (t.privateAnswer?' · Private · On-device playback only':'')}</small>${esc(t.content)}${t.role==='assistant'?'<div class="actions">'+
    (canReadReply(t,mode)?button('listen',ic('wave')+' Read aloud','',i):'')+(task?button('apply','Review as next step','',i):'')+
    (paper?button('append','Add to document draft','',i):'')+'</div>':''}</div>`).join('');
  return `${answered?`<div class="aRecap" aria-live="polite">${bubbles}${thinking?'<p>Checking your request…</p>':''}
    ${result?`<section class="stack">${result.request?`<div class="bubble user"><small>You</small>${esc(result.request)}</div>`:''}<h2>${esc(result.summary)}</h2>
      ${details.length?`<details class="attachedCheckpoint"><summary>More about this task · Local only</summary>
        <ul>${details.map(row=>`<li>${esc(row.summary)}</li>`).join('')}</ul></details>`:''}
      ${result.choices.map((t,i)=>workItem(t,i,'choose','aOption')).join('')}
    ${result.cta?button(result.cta.id,esc(result.cta.label),'aWorkspace'):''}</section>`:''}</div>`:''}
    <div class="aPromptArea${handsFree?' aConversing':''}">
      ${task?`<div class="scopeHint">${ic(symbol(task.kind),15)} <span class="truncate">${esc(taskTitle(task))}</span> ${mode.chat?`<label><input type="checkbox" id="attach" ${attach?'checked':''}> Include checkpoint</label>`:''}</div>`:''}
      ${mode.chat&&attach&&savedContext?`<details class="attachedCheckpoint">
        <summary>Included saved checkpoint · revision ${esc(savedContext.revision)}</summary>
        <small>Only these saved values are attached. Drafts stay on this device.</small>
        <dl>${Object.entries(savedContext.fields).map(([field,value])=>`<dt>${esc(field)}</dt><dd>${esc(value||'—')}</dd>`).join('')}</dl>
      </details>`:''}
      ${mode.chat&&mode.chatDestination?`<small class="chatDestination">Chat via ${esc(mode.chatDestination)}</small>`:''}
      <div class="aComposer">
        ${compact?'':icon('attach','plus','Attach a work item')}
        <textarea id="query" rows="1" aria-label="Message" maxlength="1000" autocomplete="off" placeholder="${answered?'Ask a follow-up…':'Ask Rig anything, or give it a task…'}">${esc(query)}</textarea>
        ${mode.transcribe?button('record',ic('mic',17)+'<span>Dictate</span>','aMic','','Dictate a message'):icon('voice-help','mic','How to enable voice','aMic')}
        ${button('send',ic('send',19),'aSend','','Send')}
      </div>
      ${mode.transcribe&&mode.speak?`<div class="aTalk">
        <button type="button" class="aTalkButton" data-act="conversation" aria-describedby="talk-hint">
          ${ic('wave',18)}${handsFree?'End conversation':'Talk to Rig'}
        </button>
        <div id="talk-hint">${handsFree?`<strong id="speech-status" role="status">Getting ready…</strong><small>Turn ${6-handsFree} of 5 · Esc to stop</small>`:
          `<strong>${mode.talkLocal?esc(mode.talkDestinations[2]):'Hands-free conversation'}</strong>
          <small>Pause to send. Rig speaks and listens again for up to 5 turns.</small>
          ${mode.talkLocal?`<label><input type="checkbox" id="interruptions" ${interruptions?'checked':''}> Allow interruptions · Mic on during replies</label>`:''}`}
        </div>
      </div>`:''}
      ${compact?'':`<div class="aSuggestions">${nav('brief','brief','Catch me up')}${nav('triage','page','Triage my page')}${nav('feature','build','Start a feature')}${nav('design','doc','Draft a design')}${researchAvailable?nav('adaptive-research','search','Research'):''}</div>`}
      <div class="uf aActionsRow">
        ${mode.speak?`<label><input type="checkbox" id="spoken" ${spoken?'checked':''}> Speak replies</label>`:''}
         ${mode.transcribe?`<label><input type="checkbox" id="talk" ${talk?'checked':''}> Send after recording</label>`:''}
         ${mode.speak&&!handsFree&&(chat.length||result&&spoken)?button('silence','Stop audio',''):''}
        ${answered?button('clear','Clear chat',''):''}
        ${handsFree?'':'<div role="status" id="speech-status"></div>'}
      </div>
    </div>`;
}
export function home(state){
  const {projectName,tasks,mode,chat,result,thinking,paused,layout,pins,preferenceHint}=state;
  const answered=chat.length||result||thinking;
  const important=rowsFor(tasks,needsAttention,Infinity),count=important.length;
  const inboxText=count?`${count} ${count===1?'task':'tasks'} need${count===1?'s':''} attention`:'Inbox is clear';
  const nodes=tasks.slice(0,4).map((task,i)=>button('preview',`<span class="aMedal">${ic(symbol(task.kind),20)}</span>
    <span class="aNodeCopy"><span>${esc(task.reference||types[task.kind]?.[0]||'Task')}</span><strong>${esc(taskTitle(task))}</strong></span>`,
    'aNode '+(i%2?'east':'west')+' '+(types[task.kind]?task.kind:'local'),i,taskTitle(task)+' · '+taskLabel(task))).join('');
  const tabs=Object.entries(assistantLayouts).map(([id,[label,glyph]])=>
    `<button type="button" data-act="layout" data-i="${id}" aria-pressed="${layout===id}">${ic(glyph,15)}${label}</button>`).join('');
  const empty=tasks.length?'':`<div class="aSuggestions aStart">${nav(projectName?'task':'project','plus',projectName?'New task':'Create a project')}${state.onboardingAvailable?nav('onboard','book','Add knowledge'):''}${mode.central?nav('directory','web','Shared projects'):nav('relay','build','Explore Relay')}</div>`;
  const right=layout==='command'?['service']:pins;
  return `<div id="studio" class="aMode unight aStudy ${paused?'aStill':''}" data-layout="${layout}">
    <canvas id="aStars" aria-hidden="true"></canvas>
    <header class="aDeskHead"><div class="aDeskGroup">
      ${button('settings',brand,'urig','','Rig menu')}<span class="udiv"></span>${projectScope(projectName||'All projects')}
    </div>
    <nav class="aLayouts" aria-label="Assistant layout">${tabs}</nav>
    <div class="aDeskGroup">
      ${button('inbox',`${ic('brief',18)}<span class="aWide">Inbox</span>${count?`<b class="aCount">${count}</b>`:''}`,'aQuiet','','Inbox · '+inboxText)}
      ${icon('history','hist','Recent requests','aQuiet aHistory')}${button('workspace',`<span>Workspace</span>${ic('next',15)}`,'aQuiet aGo')}
    </div></header>
    <aside data-incident-updates hidden aria-label="Incident updates"></aside>
    <div class="aDesk ${right.length?'aPinned':''} ${answered?'aAnswered':''}">
      ${layout==='command'?`<aside class="aRail aLeft" aria-label="Work and decisions">${panel('reviews',tasks)}${panel('activity',tasks)}</aside>`:''}
      <section class="aDeskMain" aria-label="Rig Assistant">
        <div class="aStage">
          <canvas id="aRings" aria-hidden="true"></canvas><canvas id="aOrb" aria-hidden="true"></canvas>
          ${button('brief','','aOrbButton','','Open your briefing')}
          <div class="aNodes">${nodes}</div>
        </div>
        ${answered?'':`<div class="aHello"><h1>${layout==='command'?'Your work <em>at a glance.</em>':'Good '+(new Date().getHours()<12?'morning':new Date().getHours()<18?'afternoon':'evening')+', <em>ready to work?</em>'}</h1>
          <p>${button('inbox',inboxText)}. ${tasks.length?button('all','Find work'): 'Create a project to get started.'}</p></div>
          ${button('inbox',ic('brief',17)+inboxText,'aAmbient')}`}
        ${!answered&&preferenceHint?`<div class="aPreferenceHint">${button('preferences',esc(preferenceHint))}</div>`:''}
        ${assistantInput(state)}${empty}
      </section>
      ${right.length?`<aside class="aRail aRight" aria-label="Personal panels">${right.map(key=>panel(key,tasks)).join('')}</aside>`:''}
    </div>
    <footer class="aDeskFoot">
      <div class="aDeskGroup aLocal"><i></i><span>${mode.central?'Central directory':'Local workspace'}${mode.enabled?' · '+esc(mode.description):''}</span></div>
      <div class="aDeskGroup">
        ${button('panels',ic('sliders',17)+'<span class="aWide">Panels</span>','aQuiet','','Personal panels')}
        ${button('companion',ic('web',17)+'<span class="aWide">Companion</span>','aQuiet','','Companion')}
        <span class="udiv"></span>${icon('motion',paused?'play':'pause',paused?'Start motion':'Pause motion','aQuiet')}
      </div>
    </footer>
  </div>`;
}

export function workFrame({project,task,tab,tabs,night,focus,main,side,caption,notice}){
  const current=tab==='review'?'review':tab==='docs'?'design':task?.kind;
  const nav=Object.entries({...types,review:['Review','review']}).filter(([id])=>id!=='local')
    .map(([id,[title,glyph]])=>button('area',ic(glyph,16)+title,'uweblink '+(current===id?'on':''),id)).join('');
  const label=task?.kind==='incident'?'Incident':types[task?.kind]?.[0];
  return `<div id="studio" class="uweb ${night?'unight':''} ${focus?'ufocus':''}"><div class="uenvironment">
    <header class="utop uf ubetween">
      <div class="ubrand uf">${button('assistant',brand,'urig','','Rig Assistant')}<span class="udiv"></span>${projectScope(project?.name||'Projects')}</div>
      <div class="uweblinks uf">${nav}</div>
      <div class="ucommands uf">${icon('all','search','Search work (⌘K)')}${icon('theme',night?'sun':'moon','Change theme','ui optional')}
        ${button('task',ic('plus',16)+'<span>New work</span>','ub ucreate','','New work')}${icon('settings','menu','Rig menu')}</div>
    </header>
    <aside data-incident-updates hidden aria-label="Incident updates"></aside>
    ${notice?`<div class="notice">${esc(notice)}</div>`:''}
    <div class="ufield">
      <section class="ucenter">
        <div class="uwork">
          <div class="uhead">
            <div class="uf ubetween">
              <div class="utype ${symbol(task?.kind)}">${ic(symbol(task?.kind),16)} ${esc(label||'Workspace')}
              ${task?`<span class="uid">${esc(task.reference||task.taskId.slice(0,8))}</span><span class="usmallstatus">Checkpoint ${esc(task.checkpointRevision)}</span>`:''}</div>
              <div class="uwhere"><span class="truncate">${project?.lab?'Fictional lab':'Private'}</span>
                ${task?icon('sessions','clock','Sessions')+icon('ask-side','spark','Ask Rig beside work'):''}${icon('focus',focus?'collapse':'focus',focus?'Leave focus mode':'Focus mode')}</div>
            </div>
            <h1>${esc(taskTitle(task)||project?.name||'My work')}</h1>
            <div class="usub">${esc(caption)}</div>
          </div>
          <div class="utabs">${tabs.map(([id,title,glyph])=>button('tab',ic(glyph,15)+esc(title),tab===id?'on':'',id)).join('')}</div>
          <div class="ucontent">${main}</div>
        </div>
        ${task&&tab!=='checkpoint'?`<div class="unote">
          <div class="ucompose"><span class="uink">${ic('pen')}</span>
            <textarea id="unote" rows="1" aria-label="Next step" maxlength="2000" placeholder="Write the next step for ${esc(task.reference||task.title)}…"></textarea>
            ${icon('checkpoint','sliders','Open full checkpoint')}${icon('save','send','Save next step','usend')}
          </div><div class="uhelp uf ubetween"><span>Private checkpoint ·  ${esc(task.reference||task.taskId.slice(0,8))}</span><div class="uf"><span hidden id="dropQuick">${button('discard','Discard edits')}</span>${button('discuss',ic('spark',14)+' Ask Rig')}</div></div>
        </div>`:''}
      </section>
      <aside class="uside heroSide">${side}</aside>
    </div>
  </div></div>`;
}

export function reportFrame(page,ready){
  return `<div class="reportWrap"><header>
   ${button('assistant',brand,'urig','','Rig Assistant')}${button('harbor','Harbor rehearsal',page==='harbor'?'ub':'ubare')}${button('checks','System checks',page==='checks'?'ub':'ubare')}
   ${ready?button('workspace','Workspace '+ic('next',14),'ub'):''}</header><div class="reportArea"></div></div>`;
}

export function retryPlot({delay,mode,budget},controls=true){
  const waits=[delay,mode==='fixed'?delay:delay*2],total=delay+waits[1];
  return `<div class="uretry"><div class="uf ubetween"><span class="uid">HTTP retry simulation</span>${controls?button('replay',ic('play',13)+' Replay','ureplay'):''}</div>
  <div class="uplot">
    <svg viewBox="0 0 600 140" preserveAspectRatio="none" aria-hidden="true"><path d="M100 59 Q200 -5 300 59 T500 59" fill="none" stroke="var(--ac)" stroke-dasharray="3 5" stroke-width="1.6"/></svg>
    ${waits.map((x,i)=>`<span class="ugap ${i?'second':''}">+${x}s</span>`).join('')}
    ${[0,delay,total].map((s,i)=>`<div class="uattempt a${i}"><span class="uorb">${ic(i===2?'tick':'close',20)}</span><b>${i===2?'200 OK':'503 Error'}</b><small>${i?'Retry '+i:'Initial'} · ${s}s</small></div>`).join('')}
  </div></div>
  <div class="uparams">
    <div><div>Retry strategy</div><div class="uswitch uf">${['exponential','fixed'].map(x=>button('policy',x==='fixed'?'Fixed':'Exponential','useg '+(mode===x?'ison':''),x)).join('')}</div></div>
    <div><div>Base delay</div><div class="unum uf">${icon('less','minus','Decrease delay')}${delay} s ${icon('more','plus','Increase delay')}</div></div>
    <div><div>Wait budget</div><div class="uval uf ${total<=budget?'good':'risk'}">${total}s / ${budget}s</div></div>
  </div>`;
}
function at(end,offset){
  if(!end)return String(offset);
  const [h,m]=end.split(':').map(Number);
  const n=(h*60+m+offset+1440)%1440;
  return String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
}
function windowData(signal,size){
  const values=signal.series.slice(-size-1);
  return values.map((v,i)=>({value:v,label:at(signal.sampleTime,i-values.length+1),x:100*i/(values.length-1)}));
}
export function chart(signal,size){
  const data=windowData(signal,size);
  if(data.length<2)return '<p>Not enough readings to draw a series.</p>';
  const last=data.at(-1),base=signal.baselineMs;
  const peak=Math.max(...data.map(d=>d.value),base,1);
  const step=Math.pow(10,Math.floor(Math.log10(peak)))/2;
  const max=Math.ceil(peak/step)*step;
  const y=v=>100-v/max*100;
  const line=data.map(d=>d.x*10+','+y(d.value)*2).join(' ');
  const unit=v=>max<1000?v+' ms':Number((v/1000).toFixed(3))+' s';
  const marker=(time,name,cls)=>{
    const d=data.find(d=>d.label===time);
    return d?`<div class="umetricmarker ${cls}" style="left:${d.x}%"><span>${esc(name)}</span></div>`:'';
  };
  const sizes=[15,30,60].filter((n,i)=>!i||signal.series.length>[15,30][i-1]+1);
  return `<div class="uchart"><div class="uf ubetween">
    <div><div class="uchartcaption">p95 latency</div><div class="ubignum">${unit(last.value)} ${base?`<span>${Number((last.value/base).toFixed(2))}× baseline</span>`:''}</div></div>
    <div class="uf uswitch">${sizes.map(n=>button('range',Math.min(n,signal.series.length-1)+'m','useg '+(size===n||n===sizes.at(-1)&&size>n?'ison':''),n)).join('')}</div>
    </div>
    <div class="ugraph"><div class="uyaxis">${[1,2/3,1/3,0].map(v=>`<span>${Number((v*max/(max>=1000?1000:1)).toFixed(1))}${max>=1000?'s':''}</span>`).join('')}</div>
    <svg viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="area" x2="0" y2="1"><stop stop-color="var(--risk)" stop-opacity=".28"/><stop offset="1" stop-color="var(--risk)" stop-opacity=".03"/></linearGradient></defs>
      ${[0,66.67,133.33,200].map(h=>`<path d="M0 ${h}H1000" stroke="var(--line)" stroke-dasharray="5 5" fill="none"/>`).join('')}
      <polygon points="0,200 ${line} 1000,200" fill="url(#area)"/>
      <polyline points="${line}" stroke="var(--risk)" stroke-width="2.4" vector-effect="non-scaling-stroke" fill="none"/>
      <path d="M0 ${2*y(base)}H1000" stroke="var(--good)" stroke-dasharray="9 6" stroke-width="1.3" fill="none"/>
    </svg>
    ${marker(signal.releaseTime,'v'+signal.release,'')}${marker(signal.pageTime,'Page','alert')}
    <div class="ugraphend" style="top:${y(last.value)}%"></div>
    <input id="scrub" type="range" value="${data.length-1}" min="0" max="${data.length-1}" aria-label="Inspect p95 by minute">
    </div><div class="uxaxis">${[...new Set([0,1/3,2/3,1].map(x=>Math.round(x*(data.length-1))))].map(i=>`<span>${data[i].label}</span>`).join('')}</div>
    <div class="uchartkey"><span><i></i>p95 <i class="base"></i>${base} ms baseline</span><output id="reading"></output></div></div>`;
}
export function bindChart(signal,size){
  const el=document.querySelector('#scrub');
  if(!el)return;
  const data=windowData(signal,size);
  el.oninput=()=>{
    const d=data[el.valueAsNumber];
    el.parentElement.style.setProperty('--marker',d.x+'%');
    const time=d.label+' UTC · '+d.value.toLocaleString()+' ms';
    document.querySelector('#reading').textContent=time;
    el.setAttribute('aria-valuetext',time);
  };
  el.oninput();
}

// Linked windows can be irregular, missing or disputed. Only draw reported
// points. The elapsed-time axis never doubles as a sample identifier.
export function bindIncidentTrend(root,telemetry,selection){
  if(!root||!telemetry?.trends?.length)return;
  const {trends,omittedTrends}=telemetry;
  const names={recent:'Recent at assessment',historical:'Historical',conflict:'Conflict',future:'Future-dated'};
  const intervals={gap:'Gap after the preceding window.',overlap:'Overlaps the preceding window.',adjacent:'Adjacent to the preceding window.'};
  const numeric=p=>['recent','historical'].includes(p.freshness)&&Number.isFinite(p.value);
  const metric=t=>t.label+' · '+t.windowSeconds+' s';
  const description=t=>metric(t)+(t.points.every(p=>p.freshness==='historical')?' · Historical only':
    t.points.every(p=>!numeric(p))?' · Values withheld':'');
  const count=n=>n.toLocaleString()+(n===1?' sample':' samples');
  const key=status=>`<i class="trendMark ${esc(status)}" aria-hidden="true"></i>`;
  root.innerHTML=`<div class="trendTop"><h4>${ic('activity',16)} Reported windows</h4>
    <select aria-label="Metric and window duration" data-trend-series>
      ${trends.map((t,i)=>`<option value="${i}">${esc(description(t))}</option>`).join('')}</select></div>
    <div class="trendNote">Saved reports · No live monitoring${omittedTrends?' · '+esc(omittedTrends)+' more series omitted':''}</div>
    <div class="trendChart">
      <div class="trendAxis" aria-hidden="true"></div>
      <div class="trendPlot" data-trend-plot tabindex="0" role="slider" aria-valuemin="1"
        aria-describedby="trendHelp" aria-orientation="horizontal"></div>
      <div class="trendTimes" aria-hidden="true"></div>
    </div>
    <div class="trendLegend"></div>
    <div class="trendControls">
      <button type="button" class="ui" aria-label="Earlier window" data-trend-earlier>${ic('back')}</button>
      <span></span>
      <button type="button" class="ui" aria-label="Later window" data-trend-later>${ic('next')}</button>
      <small id="trendHelp">Select a point or use the arrow keys</small>
    </div>
    <div data-trend-reading aria-live="polite" aria-atomic="true"></div>
    <details><summary>Newest windows and coverage</summary><p data-trend-summary></p></details>`;
  const get=s=>root.querySelector(s);
  const series=get('[data-trend-series]'),plot=get('[data-trend-plot]'),reading=get('[data-trend-reading]');
  const earlier=get('[data-trend-earlier]'),later=get('[data-trend-later]');
  let trend,positions;

  function select(index){
    const {points}=trend,p=points[index];
    if(!p)return;
    selection.point=index;
    const valid=numeric(p),state=names[p.freshness],base=valid&&p.baseline;
    const value=valid?p.value.toLocaleString():'Value withheld';
    const detail=valid?count(p.samples):p.freshness==='future'?'Verify the report time.':'Reports disagree for this window.';
    plot.setAttribute('aria-valuenow',String(index+1));
    plot.setAttribute('aria-valuetext',[p.at,state,value,detail].join(' · '));
    plot.style.setProperty('--selected',positions[index]+'%');
    for(const dot of plot.querySelectorAll('[data-point]'))dot.classList.toggle('picked',Number(dot.dataset.point)===index);
    earlier.setAttribute('aria-disabled',String(index===0));
    later.setAttribute('aria-disabled',String(index===points.length-1));
    get('.trendControls span').textContent=(index+1)+' / '+points.length;
    reading.innerHTML=`<div class="trendValue"><strong>${esc(value)}</strong>${esc(trend.label)} · ${key(p.freshness)} ${esc(state)}</div>
      <div>${esc(trend.windowSeconds)} s ending <time>${esc(p.at)}</time> · ${esc(detail)}</div>
      ${p.interval?`<div>${esc(intervals[p.interval])}</div>`:''}
      ${base?`<div>Supplied baseline <b>${esc(base.value.toLocaleString())}</b> · ${esc(count(base.samples))}
        · ${esc(base.windowSeconds)} s ending <time>${esc(base.at)}</time></div>`:valid?'<div>No comparable baseline supplied.</div>':''}
      <details><summary>Linked snapshots · ${p.fileIds.length}</summary>
        ${p.fileIds.map(id=>`<code>${esc(id)}</code>`).join('')}</details>`;
  }

  function show(index,point){
    trend=trends[index];
    series.selectedIndex=selection.series=index;
    const {points}=trend,first=points[0],last=points.at(-1);
    const elapsed=last.epochMs-first.epochMs;
    positions=points.map(p=>elapsed?100*(p.epochMs-first.epochMs)/elapsed:50);
    const values=points.filter(numeric).map(p=>p.value);
    const peak=Math.max(0,...values),hasWithheld=points.some(p=>!numeric(p));
    // Reserve a separate strip above the scale for excluded windows.
    const top=hasWithheld?25:5;
    const y=value=>95-(95-top)*value/(peak||1);
    const ticks=values.length?[...new Set([peak,Math.floor(peak/2),0])]:[];
    get('.trendAxis').innerHTML=(hasWithheld?'<span style="top:6%">Withheld</span>':'')+
      ticks.map(v=>`<span style="top:${y(v)}%">${esc(v.toLocaleString())}</span>`).join('');
    plot.setAttribute('aria-label',metric(trend)+' · Reported window end');
    plot.setAttribute('aria-valuemax',String(points.length));
    plot.innerHTML=(hasWithheld?'<div class="trendHeld"></div>':'')+
      ticks.map(v=>`<div class="trendGrid" style="top:${y(v)}%"></div>`).join('')+
      (!values.length?'<div class="trendEmpty">All values withheld</div>':'')+
      points.map((p,i)=>`<span data-point="${i}" aria-hidden="true" style="left:${positions[i]}%;top:${numeric(p)?y(p.value):6}%">
        ${key(p.freshness)}</span>`).join('');
    const tick=p=>`<span>${esc(first.at.slice(0,10)===last.at.slice(0,10)?p.at.slice(11,19):p.at.slice(0,16).replace('T',' '))} UTC</span>`;
    get('.trendTimes').innerHTML=elapsed?tick(first)+tick(last):tick(first);
    get('.trendLegend').innerHTML=Object.keys(names).filter(k=>points.some(p=>p.freshness===k)).map(k=>
      `<span>${key(k)} ${names[k]} · ${points.filter(p=>p.freshness===k).length}</span>`).join('')+
      (trend.omitted?`<span>${esc(trend.omitted)} earlier omitted</span>`:'');
    get('[data-trend-summary]').textContent=trend.summary;
    select(points[point]?point:points.length-1);
  }

  series.onchange=()=>show(series.selectedIndex);
  earlier.onclick=()=>select(selection.point-1);
  later.onclick=()=>select(selection.point+1);
  plot.onkeydown=event=>{
    if(event.metaKey||event.ctrlKey||event.altKey)return;
    const i=selection.point;
    const keys={Home:0,End:trend.points.length-1,ArrowLeft:i-1,ArrowDown:i-1,ArrowRight:i+1,ArrowUp:i+1};
    if(!Object.hasOwn(keys,event.key))return;
    event.preventDefault();select(keys[event.key]);
  };
  plot.onclick=event=>{
    plot.focus({preventScroll:true});
    const dot=event.target.closest('[data-point]');
    if(dot)return select(Number(dot.dataset.point));
    const bounds=plot.getBoundingClientRect(),x=100*(event.clientX-bounds.left)/bounds.width;
    select(positions.reduce((best,v,i)=>Math.abs(v-x)<Math.abs(positions[best]-x)?i:best,0));
  };
  show(trends[selection.series]?selection.series:0,selection.point);
}

export function reviewFrame({paper,project,task,night,focus,bodyMode,blocks,threads,comments,filter,controls,documentDraft}){
  const outline=paper.blocks.map((b,i)=>({b,i})).filter(({b})=>b.type==='heading');
  const nav=(outline.length?outline:paper.blocks.map((b,i)=>({b,i}))).map(({b,i},n)=>
    button('locate',`<small>${String(n+1).padStart(2,'0')}</small><span class="truncate">${esc(b.text||b.type)}</span>`,'indexLink',i)).join('');
  const edit=bodyMode==='edit',count=threads.filter(t=>t.status==='open').length;
  return `<div id="studio" class="reviewShell ${night?'unight':''} ${focus?'ufocus':''}">
    <header class="readerHead uf ubetween">
      <div class="uf">${icon('back-doc','back','All documents')}${button('assistant',brand,'urig','','Rig Assistant')}
        <span class="trail truncate">/　${esc(project.name)}　/　${esc(task.taskNumber?taskTitle(task):task.reference||task.title)}</span></div>
      <div class="uf">${button('body-mode',ic(edit?'eye':'pen',16)+(edit?'Read':'Editor'),'ubare')}
        ${button('comment-selected',ic('comment',16)+' Comment','ub mainact')}
        ${button('threads',ic('list',16)+' Threads · '+count,'ub')}${icon('ask-side','spark','Ask Rig beside work')}${icon('focus',focus?'collapse':'focus',focus?'Leave focus mode':'Focus mode')}</div>
    </header>
    <div class="readerGrid">
      <nav class="outline"><h3 class="ukicker">On this page</h3>${nav}
        <p class="private">${ic('lock',14)} Private review<br>Saved revision ${esc(paper.revision)}</p></nav>
      <article class="pageBody">
        <div class="docType">${ic('doc',16)} ${esc(task.reference||'Design')} · ${edit?'Editor':'Document review'}</div>
        <h1>${esc(paper.title)}</h1>
        <div class="meta">Revision ${esc(paper.revision)}　·　${paper.blocks.length} block${paper.blocks.length===1?'':'s'}　·　${count} open thread${count===1?'':'s'}</div>
        ${!documentDraft&&paper.drafts.length?'<p class="facts">This document has drafts available in Sessions.</p>':''}
        <section id="blocks">${blocks}</section>${controls}
      </article>
      <aside id="threads" tabindex="-1"><h2>Comments <small>${threads.length}</small></h2>
        <div class="utabs">${['open','resolved'].map(t=>button('filter',t==='open'?'Open':'Resolved',filter===t?'on':'',t)).join('')}</div>
        <div class="stack">${comments||'<p>No '+filter+' comments. Select a saved passage to start a discussion.</p>'}</div>
      </aside>
    </div>
  </div>`;
}
