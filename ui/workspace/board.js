import {esc} from './views.js';
import {ic} from './art.js';

const button=(act,text,id='',primary=false)=>
  `<button type="button" data-board-act="${act}" data-id="${esc(id)}" ${primary?'class="primary"':''}>${text}</button>`;
const actions={
  assign:['Assign work','team.assign'],
  handoff:['Transfer ownership','team.handoff'],
  propose:['Propose knowledge','team.propose'],
  promote:['Publish knowledge','team.promote'],
  withdraw:['Withdraw source','team.withdraw'],
  pattern:['Change pattern sharing','team.pattern']
};
export const patternNames={
  'incident.compare-signals':'Compare incident signals',
  'design.compare-contract':'Compare the proposed change with the contract',
  'review.check-callers':'Check affected callers',
  'guide.query-logs':'Find the relevant logs'
};
const option=(id,label=id)=>`<option value="${esc(id)}">${esc(label)}</option>`;
const namedField=(name,text,body)=>`<label>${text}<select name="${name}">${body}</select></label>`;
const field=(name,label,value='',max=160)=>`<label>${label}<input name="${name}" maxlength="${max}" value="${esc(value)}" required></label>`;
const titleOf=record=>record.title||record.taskId||record.knowledgeId;
const permissionLabel=audience=>audience?
  (audience.level==='team'?'Team '+audience.teamId:'Organization')+' · '+audience.purpose+' · project and source access required':'Project members with source access';
const validAudience=a=>a?.version===1&&['policy','practice'].includes(a.purpose)&&
  (a.level==='team'?typeof a.teamId==='string'&&uuid.test(a.teamId):a.level==='organization'&&a.teamId===undefined);
const onboardingFormat='Use a plain title and short paragraphs. Excluded lines, links, code blocks and sensitive values block onboarding. Put each statement on its own line, such as “Owner: Support”.';
function onboardingReview(entry){
  const lines=entry.onboardingLines;
  if(entry.onboardingBlocked===true||!Array.isArray(lines)||lines.length>96||typeof entry.text!=='string')return;
  const text=entry.text.split(/\r\n?|\n/);
  if(!lines.every((n,i)=>Number.isInteger(n)&&n>(lines[i-1]??0)&&text[n-1]?.trim()))return;
  return lines.length?'By publishing, you confirm these statements for the brief. Other prose remains available as a passage.\n'+
    lines.map(n=>'Line '+n+' · '+text[n-1]).join('\n'):'Passage only. No labeled statements were found for the brief.';
}
// Alias prefixes are for reading only. Resolve the full publication inside
// this one authorized view, including when a source has multiple audiences.
function publicationReference(entries,row,line){
  const {knowledgeId,sourceId,audience}=row;
  const revision=row.sourceRevision??row.revision;
  if(!uuid.test(knowledgeId)||!uuid.test(sourceId)||typeof revision!=='string'||!/^[1-9]\d{0,18}$/.test(revision)||
    entries.filter(e=>e.knowledgeId===knowledgeId).length!==1||audience!==undefined&&!validAudience(audience))return;
  const short=(id,ids)=>ids.some(other=>typeof other==='string'&&other!==id&&other.startsWith(id.slice(0,8)))?id:id.slice(0,8);
  const kind=row.status==='proposed'?'Proposal':'Publication';
  const name=kind+' '+short(knowledgeId,entries.map(e=>e.knowledgeId));
  const group=audience?.teamId?'Team '+short(audience.teamId,entries.map(e=>e.audience?.teamId)):
    audience?'Organization':'Project';
  const label=[name,group,audience?.purpose,'Revision '+revision,line&&'Line '+line].filter(Boolean).join(' · ');
  const full=[kind+' '+knowledgeId,'Source '+sourceId,permissionLabel(audience)];
  if(row.boardRevision)full.push('Board '+row.boardRevision);
  return {search:[label,kind+' '+knowledgeId,audience?.teamId].join(' '),
    html:'<details class="boardReference"><summary>'+esc(label)+'</summary>'+
      full.map(text=>'<div>'+esc(text)+'</div>').join('')+'</details>'};
}
function onboardingBrief(board){
  const result=board.onboarding;
  if(result?.version!==1)return '';
  if(result.omitted)return '<section data-onboarding-withheld><h3>Onboarding brief withheld</h3><p>'+
    'Publications that could not be fully indexed · '+esc(String(result.omitted))+'. Review the flagged entries below. A correction or source withdrawal requires a separate decision.</p></section>';
  const selected=board.tasks.find(t=>t.taskId===result.briefTaskId);
  const scope=board.tasks.length?'<div class="actions"><label>Focus on an assignment '+
    '<select data-brief-task><option value="">All assignments</option>'+board.tasks.map(t=>
      '<option value="'+esc(t.taskId)+'"'+(t===selected?' selected':'')+'>'+esc(titleOf(t))+'</option>'
    ).join('')+'</select></label>'+button('brief-task','View brief')+'</div>':'';
  const line=item=>'<article><p class="boardText">'+esc(item.text)+'</p>'+item.citations.map(c=>{
    const row=board.knowledge.find(e=>e.knowledgeId===c.knowledgeId&&e.status==='published'&&e.audience&&
      e.title===c.title&&e.sourceId===c.sourceId&&e.sourceRevision===c.revision);
    const ref=row&&publicationReference(board.knowledge,row,c.line);
    if(!ref||!Number.isSafeInteger(c.line)||c.line<1)throw Error();
    return '<small>'+esc(c.title)+'</small>'+ref.html;
  }).join('')+'</article>';
  return '<section><h3 data-brief-title tabindex="-1">Onboarding brief'+(selected?' · '+esc(titleOf(selected)):'')+'</h3>'+scope+
    '<p>Published sources in your current view · '+esc(String(result.sourceCount))+'</p>'+
    (selected&&!result.points.length&&!result.questions.length?'<p>No matching guidance. Choose All assignments to see the project brief.</p>':'')+
    '<div class="boardRows">'+result.points.map(line).join('')+'</div>'+
    (result.questions.length?'<h4>Questions to resolve</h4><div class="boardRows">'+result.questions.map(line).join('')+'</div>':'')+'</section>';
}
function publicationDetails(board,entry){
  const onboarding=entry.audience!==undefined&&onboardingReview(entry);
  if(!board.roles.includes('review')||entry.status!=='proposed'||entry.authorId===board.principalId||
    entry.audience!==undefined&&(!validAudience(entry.audience)||!onboarding)||
    board.knowledge.filter(row=>row.knowledgeId===entry.knowledgeId).length!==1)return;
  const details=[];
  if(Object.hasOwn(entry,'replaces')){
    const matches=board.knowledge.filter(row=>row.knowledgeId===entry.replaces);
    const prior=matches[0];
    if(matches.length!==1||prior.status!=='published'||prior.taskId!==entry.taskId||prior.kind!==entry.kind||
      prior.audience!==undefined&&!validAudience(prior.audience)||prior.audience?.level!==entry.audience?.level||
      prior.audience?.teamId!==entry.audience?.teamId||prior.audience?.purpose!==entry.audience?.purpose||
      !['fact','runbook','procedure'].includes(entry.kind)||typeof prior.title!=='string'||!prior.title.trim()||
      ![entry.replaces,entry.taskId,prior.sourceId].every(value=>typeof value==='string'&&uuid.test(value))||
      typeof prior.sourceRevision!=='string'||!/^[1-9]\d{0,18}$/.test(prior.sourceRevision)||
      BigInt(prior.sourceRevision)>9223372036854775807n)return;
    details.push(['Effect','Publishing this correction supersedes the published item and closes any other pending corrections to it.'],
      ['Published title',prior.title],['Publication',prior.knowledgeId],['Published source',prior.sourceId+' · Revision '+prior.sourceRevision]);
  }
  if(entry.audience)details.push(['Audience',permissionLabel(entry.audience)],['Onboarding',onboarding]);
  return [...details,['Proposal',entry.knowledgeId],['Title',entry.title],['Kind',entry.kind],['Text',entry.text],['Source',entry.sourceId+' · '+entry.sourceRevision]];
}
const patternRows=record=>[...(record.patterns??[]),...(record.catalogPatterns??[])];
const namesFor=board=>({...patternNames,...Object.fromEntries((board.patternCatalog??[]).map(e=>[e.patternId,e.label]))});
const patternTeams=record=>Array.isArray(record.patternTeams)?record.patternTeams:[];
const hasPattern=(record,patternId,teamId)=>patternRows(record).some(row=>
  row.level==='personal'&&row.status==='shared'&&row.patternId===patternId&&row.teamId===teamId);
const canPromotePattern=(record,row)=>row.status==='ready'&&(row.level==='team'
  ?patternTeams(record).some(team=>team.teamId===row.teamId&&team.canReview===true)
  :row.level==='organization'&&record.patternOrganizationReview===true);
function date(value){
  const date=new Date(value);
  return Number.isNaN(date.getTime())?'':date.toLocaleString();
}
function releaseTime(brief){
  const at=brief.releaseObservedAt;
  const when=brief.releaseContext==='historical'&&Number.isSafeInteger(at)&&at>0&&at<=brief.observedAt&&date(at);
  return when?'Release observed '+when+' · historical context only':'Release observation time unavailable';
}
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const intakeKey=entry=>typeof entry?.sourceId==='string'&&typeof entry.eventId==='string'&&
  uuid.test(entry.sourceId)&&uuid.test(entry.eventId)?`${entry.sourceId}/${entry.eventId}`:undefined;
const linkedIntakeKeys=board=>new Set(board.tasks.map(task=>intakeKey(task.intakeRef)));
function intakeEvents(board){
  const events=new Map();
  // Prefer the observation to the investigation status for the same event.
  for(const entry of [...(board.intakeBriefs??[]),...(board.intakeInvestigations??[])]){
    const key=intakeKey(entry);
    if(!key||events.has(key)||typeof entry.status!=='string')continue;
    const status=entry.status.replaceAll('_',' ');
    const summary=typeof entry.metric==='string'
      ?`${entry.metric.replaceAll('_',' ')} · ${entry.value} observed · ${date(entry.observedAt)} · ${status}`
      :['Investigation',status,String(entry.reason??'').replaceAll('_',' ')].filter(Boolean).join(' · ');
    events.set(key,{sourceId:entry.sourceId,eventId:entry.eventId,summary});
  }
  return events;
}

export class TeamBoard {
  #dialog;
  #binding;
  #record;
  #expires=0;
  #wallExpires=0;
  #timer;
  #renew;
  #sequence=0;
  #phase;
  #pending;
  #study;
  #signature(record){return JSON.stringify([record.shareLabel,record.managedView?.incarnation,record.managedView?.policyVersion,record.managedView?.visibilityVersion,record.principalId,record.roles,record.memberIds,record.teamIds,record.sources,record.patterns,record.patternTeams,record.patternOrganizationReview,record.patternCatalog,record.catalogPatterns,record.procedureSteps,
    record.intakeBriefs,record.intakeInvestigations,record.tasks?.map(task=>[task.taskId,task.intakeRef]),record.knowledge,record.knowledgeAudiences,record.onboarding])}
  #studySignature(view,generation=view.generation){return JSON.stringify([view.incarnation,view.policyVersion,view.visibilityVersion,generation])}

  get active(){return this.#dialog?.open===true}

  open(binding){
    this.close();
    const dialog=document.createElement('dialog');
    dialog.className='night teamBoard';
    dialog.setAttribute('aria-labelledby','team-board-title');
    dialog.onclick=event=>{const control=event.target.closest('[data-board-act]');if(control)this.#action(control)};
    dialog.oninput=event=>{
      if(event.target.matches('[data-knowledge-search], [data-search-scope]'))this.#search();
      if(event.target.matches('[data-research] [name=question]')){
        const next=dialog.querySelector('[data-board-act="research-next"]');
        if(next)next.disabled=!!event.target.value;
      }
    };
    dialog.onsubmit=event=>{
      event.preventDefault();
      if(event.target.matches('[data-research]')){
        const question=new FormData(event.target).get('question');
        if(question?.trim())void this.#research('ask',question.trim());
        return;
      }
      this.#review(new FormData(event.target));
    };
    dialog.oncancel=event=>{event.preventDefault();this.close()};
    dialog.addEventListener('close',()=>{if(this.#dialog===dialog)this.close()});
    document.body.append(dialog);
    const {study,...session}=binding;
    this.#binding=session;
    this.#study=study;
    this.#dialog=dialog;
    this.#message('Checking current access…');
    dialog.showModal();
    void this.#list();
  }

  close(){
    this.#clear();
    if(this.#dialog?.open)this.#dialog.close();
    this.#dialog?.remove();this.#dialog=undefined;
    this.#binding=undefined;
  }

  #clear(){
    this.#forgetStudy(this.#binding,this.#study);
    this.#study=undefined;
    clearTimeout(this.#timer);clearTimeout(this.#renew);
    this.#sequence++;this.#record=undefined;this.#expires=0;this.#wallExpires=0;this.#phase=undefined;this.#pending=undefined;
    this.#dialog?.replaceChildren();
  }

  #frame(title,body){
    this.#dialog.innerHTML=`<header class="boardHead"><div><h2 id="team-board-title">${esc(title)}</h2></div>
      ${button('close',ic('close',18)+'<span class="boardHidden">Close team board</span>')}</header>${body}`;
  }

  #message(message,reload=false){
    this.#frame('Team board',`<div class="boardBody stack"><p role="status">${esc(message)}</p>
      ${reload?`<div class="actions">${button('reload','Reload team board','',true)}</div>`:''}</div>`);
  }

  #invalidate(message){
    this.#clear();
    if(this.active)this.#message(message,true);
  }

  #usable(){
    if(!this.active||!this.#binding?.current()||document.hidden||!document.hasFocus()){
      this.close();return false;
    }
    if(!this.#record||performance.now()>=this.#expires||Date.now()>=this.#wallExpires){
      this.#invalidate('The team view expired. Reload to verify access.');return false;
    }
    return true;
  }

  async #list(refresh=false,briefTaskId=this.#record?.onboarding?.briefTaskId,refocus=false){
    if(!this.active||!this.#binding?.current()||document.hidden||!document.hasFocus()){this.close();return}
    const sequence=this.#sequence,binding=this.#binding,start=performance.now(),wallStart=Date.now();
    try{
      const record=await binding.call(binding.select?'team.directory':'team.list',briefTaskId?{briefTaskId}:{});
      if(sequence!==this.#sequence||!this.active)return;
      if(record.onboarding?.briefTaskId!==briefTaskId||briefTaskId&&
        record.tasks.filter(t=>t.taskId===briefTaskId).length!==1)throw Error();
      const expires=start+record.validForMs,wallExpires=wallStart+record.validForMs;
      const remaining=Math.min(expires-performance.now(),wallExpires-Date.now());
      if(!binding.current()||document.hidden||!document.hasFocus()){this.close();return}
      if(!Number.isFinite(remaining)||record.validForMs>5000||record.validForMs<=0||remaining<=0){
        this.#invalidate('The team view expired while loading.');return;
      }
      if(refresh&&(!this.#usable()||record.revision!==this.#record.revision||this.#signature(record)!==this.#signature(this.#record))){
        this.#invalidate('The team board changed. Reload to verify the current view.');
        return;
      }
      this.#record=record;this.#expires=expires;this.#wallExpires=wallExpires;
      clearTimeout(this.#timer);clearTimeout(this.#renew);
      this.#timer=setTimeout(()=>this.#invalidate('The team view expired. Reload to verify access.'),remaining);
      const renewalDelay=Math.max(0,remaining-Math.min(800,Math.floor(record.validForMs/3)));
      this.#renew=setTimeout(()=>void this.#list(true),renewalDelay);
      if(!refresh&&this.#study?.turnId&&!binding.select){
        this.#study.signature=this.#studySignature(record.managedView,record.revision);
        // The directory selection explicitly requested this particular
        // team. Only the opaque private turn crosses into the leased view.
        return this.#research('widen');
      }
      if(!refresh)this.#render();
      if(refocus)this.#dialog.querySelector('[data-brief-title]')?.focus();
    }catch{
      if(sequence===this.#sequence&&this.active)this.#invalidate('Team access could not be verified. Reload the board to continue.');
    }
  }

  #render(){
    if(this.#binding.select){
      const continuing=!!this.#study?.turnId;
      const rows=this.#record.projects.map(({projectId,shareLabel})=>
        `<button type="button" data-board-act="select" data-act="team-board" data-id="${esc(projectId)}">${continuing?'Search ':''}${esc(shareLabel)}</button>`);
      this.#frame(continuing?'Continue your question':'Shared project directory',`<div class="boardBody stack">
        <p>${continuing?'Select a project to search its published knowledge. Your question stays on this device. Only results from the selected scope are shown.':'Local task text stays on this computer.'}</p>
        <div class="dialoglist">${rows.join('')||'<p>No visible shared projects.</p>'}</div></div>`);
      return;
    }
    const {tasks,knowledge,sources,roles,principalId,audit}=this.#record;
    const admin=roles.includes('admin'),prepare=roles.includes('prepare'),review=roles.includes('review');
    const visibleSources=new Map([...knowledge,...sources].map(s=>[s.sourceId,s.sourceRevision]));
    const events=intakeEvents(this.#record);
    this.#phase=undefined;this.#pending=undefined;
    this.#frame(this.#record.shareLabel||'Team board',`<div class="boardBody">
      <div class="boardToolbar"><span class="boardLabel">Shared project</span>
        <div class="actions">${this.#binding.privateCall?button('research-start','Research across scopes'):''}${admin?button('assign','Assign work','',true):''}
          ${prepare&&tasks.length&&sources.length?button('propose','Propose knowledge','',!admin):''}</div>
      </div>
      ${onboardingBrief(this.#record)}
      ${this.#record.intakeInvestigations?.some(job=>job.status!=='complete')?`<section><h3>Investigations</h3>
        ${this.#record.intakeInvestigations.filter(job=>job.status!=='complete').map(job=>
          `<p>${esc([job.eventId,job.status,job.reason].filter(Boolean).join(' · ').replaceAll('_',' '))}</p>`).join('')}</section>`:''}
      ${this.#record.intakeBriefs?.length?`<section><h3>Service observations</h3><div class="boardRows">
        ${this.#record.intakeBriefs.map(b=>`<article><strong>${esc(b.metric)} · ${esc(b.status.replaceAll('_',' '))}</strong>
          <p>${esc(b.value)} observed · ${esc(b.limit)} limit · ${esc(date(b.observedAt))}</p>
          <small>Observed artifact ${esc(b.artifactId)} · Release artifact ${esc(b.releaseArtifactId)}</small>
          <p>${esc(releaseTime(b))}</p>
          ${(b.citations||[]).map(c=>`<p>${esc(c.kind)} · ${esc(c.id)} · revision ${esc(c.revision)}</p>`).join('')}
          ${b.gap?'<p>A delivery sequence gap limits coverage.</p>':''}</article>`).join('')}</div></section>`:''}
      <div class="boardGrid">
        <section><h3>Assignments</h3><div class="boardRows">
          ${tasks.map(task=>{
            const ref=task.intakeRef,key=intakeKey(ref),event=events.get(key);
            return `<article><strong>${esc(task.title)}</strong>
              <p>${task.kind==='oncall'?'On call':'Task'} · ${esc(task.teamId||'No team')} · ${esc(task.ownerId||'Unassigned')}</p>
              ${key?`<p class="boardText">Source ${esc(ref.sourceId)} · Event ${esc(ref.eventId)}</p>`:''}
              ${event?`<p>${esc(event.summary)}</p>`:''}
              <small>${esc(date(task.updatedAt))}</small>${admin?`<div class="actions">${button('handoff','Hand off',task.taskId)}</div>`:''}
            </article>`;
          }).join('')||'<p>No assignments in this project.</p>'}
        </div></section>
        <section><h3>Knowledge</h3><div class="boardRows">
          ${this.#record.publicationReviewUnavailable===true?'<p>Independent publication review needs an updated team service. Other members’ proposals are hidden.</p>':''}
          ${knowledge.map(entry=>`<article><strong>${esc(entry.title)}</strong>
            <p class="boardMeta">${esc(entry.kind)} · ${esc(entry.status)} · ${esc(entry.authorId)}</p>
            ${publicationReference(knowledge,entry)?.html??'<small>'+esc(permissionLabel(entry.audience))+' · '+esc(entry.sourceId)+' · Revision '+esc(entry.sourceRevision)+'</small>'}
            <p class="boardText">${esc(entry.text)}</p>
            ${entry.onboardingBlocked===true?'<p data-onboarding-blocked>'+ (entry.status==='published'
              ?'This publication blocks the brief. Propose a corrected version.'
              :'Publication blocked. Submit a new proposal with fully readable text.')+'</p>':''}
            <div class="actions">${review&&entry.status==='proposed'&&entry.authorId!==principalId&&entry.onboardingBlocked!==true
              ?publicationDetails(this.#record,entry)?button('promote','Review for publication',entry.knowledgeId)
                :'<small>Publication unavailable. Reload to verify the current knowledge entries.</small>':''}
              ${prepare&&entry.status==='published'?button('propose','Propose a correction',entry.knowledgeId):''}</div>
          </article>`).join('')||'<p>No visible knowledge entries.</p>'}
        </div></section>
      </div>
      <section class="boardSearch" aria-label="Search published knowledge">
        <label>Search published knowledge<input type="search" data-knowledge-search placeholder="Title, publication, source or procedure" maxlength="180" autocomplete="off"></label>
        <label>Scope<select data-search-scope><option value="all">All visible</option><option value="knowledge">Published knowledge</option>
          <option value="team">Team patterns</option><option value="organization">Project-wide patterns</option></select></label>
        <div data-search-results aria-live="polite"></div>
      </section>
      ${this.#patterns()}
      <div class="boardGrid boardSecondary">
        <section><h3>Sources</h3><div class="boardRows">${[...visibleSources].map(([sourceId,sourceRevision])=>`<article>
          <strong>${esc(sourceId)}</strong><p>Revision ${esc(sourceRevision)}</p>
          ${admin?`<div class="actions">${button('withdraw','Withdraw source',sourceId)}</div>`:''}
        </article>`).join('')||'<p>No active sources.</p>'}</div></section>
        <section><h3>Audit</h3><div class="boardRows">${audit.map(entry=>`<article>
          <strong>${esc(entry.action||entry.operation||entry.kind||'Recorded change')}</strong>
          <p>${esc([entry.actorId||entry.principalId,date(entry.at||entry.recordedAt||entry.createdAt)].filter(Boolean).join(' · '))}</p>
        </article>`).join('')||'<p>No recorded changes.</p>'}</div></section>
      </div>
    </div>`);
  }

  #forgetStudy(binding,study){
    if(!study?.turnId||!binding?.current())return;
    const {scope,turnId}=study;
    const request=scope==='private'?binding.privateCall('research.stop',{turnId}):
      binding.call('research.stage',{turnId,action:'stop'});
    void request.catch(()=>{});
  }

  #renderStudy(reply){
    const {scope,nextScope}=this.#study;
    const names={private:'Private work',team:'Team and project publications',organization:'Organization publications and patterns',connected:'Fictional services'};
    const coverage=(reply?.coverage??[]).map(row=>`<li>${esc(names[row.scope])} · ${esc(row.matches)} ${row.matches===1?'match':'matches'}${row.truncated?' · limited coverage':''}${row.conflict?' · differing accounts':''}</li>`);
    const rows=(reply?.results??[]).map((row,index)=>{
      const ref=(scope==='team'||scope==='organization')&&publicationReference(reply.results,row,row.line);
      const context=ref?[row.projectName]:[row.projectName,row.audience&&permissionLabel(row.audience),
        row.sourceId,row.revision&&'Revision '+row.revision,row.capability];
      return `<article><strong>${index+1} · ${esc(row.title)}</strong><p>${esc(row.excerpt)}</p>
        <small>${esc(context.filter(Boolean).join(' · '))}</small>${ref?ref.html:''}</article>`;
    });
    this.#frame('Research across scopes',`<div class="boardBody stack" data-stage="${scope}">
      <div class="boardToolbar"><h3>${names[scope]}</h3>${button('research-end','End research')}</div>
      <p>Questions stay on this device. Each search replaces the previous view. Closing this window clears the results.</p>
      ${coverage.length?`<section><h3>Checked for this question</h3><ul>${coverage.join('')}</ul>
        <small>Only the current scope’s excerpts are shown. Earlier matches are counted again for each follow-up.</small></section>`:''}
      <form data-research autocomplete="off"><label>${reply?'Ask a follow-up':'What do you want to find?'}
        <input name="question" maxlength="300" required autocomplete="off" spellcheck="false" autocorrect="off" autocapitalize="none"></label>
        <button type="submit" class="primary">Search</button></form>
      <p role="status">${esc(reply?.reason??'Start with your saved work and repository context.')}${reply?.truncated?' Some results were omitted.':''}</p>
      ${reply?.answer?.kind==='passage'&&rows.length?`<blockquote>${esc(reply.answer.text)}</blockquote>
        <small>From evidence ${esc(reply.answer.citations.join(', '))}</small>`:''}
      <div class="boardRows">${rows.join('')}</div>
      ${nextScope?`<div class="actions">${nextScope==='connected'?namedField('dataset','Fictional dataset',
        option('relay','Relay')+option('work','Work')+option('media','Media')):''}
        ${button('research-next','Search '+esc(names[nextScope]))}</div>`:''}
      </div>`);
    this.#dialog.querySelector('[name=question]')?.focus();
  }

  async #research(action,question){
    const study=this.#study;
    if(!study||study.pending||!this.#usable())return;
    const binding=this.#binding,start=performance.now(),wallStart=Date.now(),{turnId,scope,nextScope}=study;
    const widening=action==='widen',renew=action==='check',target=widening?nextScope:scope;
    if(!target||renew&&!turnId||widening&&this.#dialog.querySelector('[data-research] [name=question]')?.value)return;
    const dataset=widening&&target==='connected'?this.#dialog.querySelector('[name=dataset]')?.value:undefined;
    const staged=renew||target!=='private';
    // A new request supersedes any background check. Keep the old hard
    // deadline until the replacement has passed its own access check.
    if(!renew){
      study.pending=true;
      this.#message('Checking evidence and access…');
      clearTimeout(this.#renew);this.#sequence++;
    }
    const sequence=this.#sequence;
    let next;
    const current=()=>sequence===this.#sequence&&study===this.#study&&this.#usable();
    try{
      const reply=staged?await binding.call('research.stage',{action,turnId,question,scope:widening?target:undefined,dataset}):
        await binding.privateCall(turnId?'research.ask':'research.open',{turnId,question});
      next={turnId:reply.turnId,scope:target,nextScope:target==='private'?'team':reply.nextScope};
      if(!current()){
        if(!renew)this.#forgetStudy(binding,next);
        return;
      }
      if(!reply.turnId||(!renew&&!Array.isArray(reply.results)))throw Error();
      const proofStart=staged?start:performance.now(),proofWall=staged?wallStart:Date.now();
      const proof=staged?reply:await binding.call('research.stage',{action:'check',turnId:reply.turnId});
      if(!current()){
        if(!renew)this.#forgetStudy(binding,next);
        return;
      }
      const {managedView:view,validForMs}=proof,expires=proofStart+validForMs,wallExpires=proofWall+validForMs;
      const remaining=Math.min(expires-performance.now(),wallExpires-Date.now());
      const signature=this.#studySignature(view);
      if(!renew&&target!=='private'){
        const order=['private','team','organization','connected'],levels=order.indexOf(target)+1;
        if(!Array.isArray(reply.coverage)||reply.coverage.length!==levels||
           reply.coverage.some((row,index)=>row.scope!==order[index]||!Number.isSafeInteger(row.matches)||row.matches<0||
             typeof row.truncated!=='boolean'||typeof row.conflict!=='boolean')||
           reply.nextScope!==order[levels]||reply.coverage.at(-1).matches!==reply.results.length||
           reply.compareScopes!==(reply.coverage.filter(row=>row.matches>0).length>1)||
           reply.results.some(row=>row.tier!==(target==='connected'?'fictional':target)||row.audience!==undefined&&
             (!validAudience(row.audience)||row.audience.level!==target))||
           reply.answer?.kind==='passage'&&reply.coverage.some(row=>row.conflict||row.truncated||row.scope!==target&&row.matches>0))throw Error();
      }
      if(view.scopeId!==binding.projectId||view.contextId!==binding.contextId||proof.scope!==target||view.validForMs!==validForMs||
        study.signature&&signature!==study.signature||!Number.isSafeInteger(validForMs)||validForMs<1||validForMs>5000||
        remaining<=0||proof.turnId!==reply.turnId||(!staged||renew)&&proof.checked!==true||
        renew&&reply.turnId!==turnId)throw Error();
      next.signature=signature;
      this.#record={managedView:view};this.#expires=expires;this.#wallExpires=wallExpires;
      clearTimeout(this.#timer);clearTimeout(this.#renew);
      this.#timer=setTimeout(()=>this.#invalidate('Research expired. Reload to verify access.'),remaining);
      this.#renew=setTimeout(()=>void this.#research('check'),Math.max(1,Math.floor(remaining*.68)));
      if(!renew){this.#study=next;this.#renderStudy(reply)}
    }catch{
      if(!renew&&next)this.#forgetStudy(binding,next);
      if(sequence===this.#sequence&&this.active)this.#invalidate('Research access or evidence changed. Start a new search.');
    }
  }

  #search(detail){
    if(!this.#usable())return;
    const board=this.#record;
    const query=this.#dialog.querySelector('[data-knowledge-search]').value.trim().toLowerCase();
    const scope=this.#dialog.querySelector('[data-search-scope]').value;
    const results=this.#dialog.querySelector('[data-search-results]');
    results.replaceChildren();
    if(!query)return;
    const names=namesFor(board);
    const records=[
      ...board.knowledge.filter(k=>k.status==='published').map(k=>{
        const ref=publicationReference(board.knowledge,k);
        return {kind:'knowledge',id:k.knowledgeId,label:k.title,source:k.sourceId,body:k.text,ref,
          reference:ref?.search??k.sourceId+' · Revision '+k.sourceRevision};
      }),
      ...patternRows(board).filter(k=>k.status==='approved'&&['team','organization'].includes(k.level)).map(k=>({
        kind:k.level,id:k.patternId+'/'+(k.teamId??''),label:names[k.patternId],source:k.teamId||'Project-wide',
        body:names[k.patternId],reference:k.patternId
      }))
    ];
    const words=query.split(/\s+/);
    const matches=records.filter(r=>(scope==='all'||r.kind===scope)&&words.every(w=>
      [r.label,r.source,r.body,r.reference].some(t=>String(t||'').toLowerCase().includes(w))));
    const selected=matches.find(r=>r.id===detail);
    results.innerHTML=`<p>${matches.length} visible result${matches.length===1?'':'s'}</p><div class="boardRows">`+
      matches.slice(0,24).map(r=>`<article>${button('search-detail',esc(r.label),r.id)}
        ${r.ref?.html??'<small>'+esc(r.source)+'</small>'}${selected===r?`<p class="boardText">${esc(r.body)}</p>${r.ref?'':'<small>'+esc(r.reference)+'</small>'}`:''}</article>`).join('')+
      '</div>'+(matches.length>24?'<p>Narrow the search to see further results.</p>':'');
  }

  #catalogForm(){
    const board=this.#record;
    if(!board.patternOrganizationReview||!board.procedureSteps)return;
    const choices=Object.entries(board.procedureSteps).map(([key,label])=>option(key,label)).join('');
    this.#phase={id:'catalog'};
    this.#frame('Compose a procedure',`<form class="boardBody stack"><p>Choose the guidance that project members may consent to share.</p>
      ${namedField('step1','First step',choices)}${namedField('step2','Second step',choices)}
      ${namedField('step3','Third step',option('','None')+choices)}${namedField('step4','Fourth step',option('','None')+choices)}
      <div class="actions"><button type="submit" class="primary">Review procedure</button>${button('back','Cancel')}</div></form>`);
    const form=this.#dialog.querySelector('form');
    form.elements.step2.selectedIndex=1;
    form.elements.step1.focus();
  }

  #patterns(){
    const board=this.#record;
    if(!Array.isArray(board.patterns))return '';
    const patternNames=namesFor(board);
    const entries=patternRows(board).map((row,index)=>({row,index})).filter(({row})=>
      row&&Object.hasOwn(patternNames,row.patternId));
    const contribution=entries.filter(({row})=>row.level==='personal'&&row.status==='shared');
    const canShare=patternTeams(board).some(team=>Object.keys(patternNames).some(patternId=>!hasPattern(board,patternId,team.teamId)));
    const shared=(level,title)=>{
      const rows=entries.filter(({row})=>row.level===level&&['ready','approved'].includes(row.status));
      return `<section><h4>${title}</h4><div class="boardRows">
        ${rows.map(({row,index})=>`<article>
          <div class="boardPatternTitle"><strong>${esc(patternNames[row.patternId])}</strong>
          <span class="boardPatternState" data-state="${row.status==='approved'?'promoted':'eligible'}">${row.status==='approved'?'Approved':'Ready for review'}</span></div>
          ${level==='team'?`<p class="boardPatternScope">Team ${esc(row.teamId)}</p>`:''}
          ${canPromotePattern(board,row)?`<div class="actions">${button('pattern-promote','Review promotion',index)}</div>`:''}
        </article>`).join('')||'<p>No patterns are available at this level.</p>'}
      </div></section>`;
    };
    return `<section class="boardPatterns" aria-labelledby="team-pattern-heading">
      <h3 id="team-pattern-heading">Shared patterns</h3>
      <p>Choose a pattern you use and review the consent before sharing it. Three people qualify a team for review. Two approved teams with six distinct contributors can qualify for project-wide review.</p>
      ${board.patternOrganizationReview&&board.procedureSteps?`<div class="actions">${button('catalog','Compose a procedure')}</div>
        <div class="boardRows">${(board.patternCatalog??[]).map(e=>`<article><strong>${esc(e.label)}</strong>
          ${button('catalog-withdraw','Review removal',e.patternId)}</article>`).join('')}</div>`:''}
      <div class="boardPatternColumns">${shared('team','Team')}${shared('organization','Organization')}</div>
      <div class="boardPatternParticipation">
        <div class="boardToolbar"><h4>Your contributions</h4><div class="actions">${canShare?button('pattern','Review a contribution','',true):''}</div></div>
        <div class="boardRows">${contribution.map(({row,index})=>`<article>
          <div class="boardPatternTitle"><strong>${esc(patternNames[row.patternId])}</strong><span class="boardPatternState">Consented</span></div>
          <p class="boardPatternScope">Team ${esc(row.teamId)}</p>
          <div class="actions">${button('pattern-withdraw','Review withdrawal',index)}</div>
        </article>`).join('')||'<p>No current contributions are visible.</p>'}</div>
      </div>
    </section>`;
  }

  #patternForm(){
    const board=this.#record,patternNames=namesFor(board);
    const teams=patternTeams(board).filter(team=>Object.keys(patternNames).some(patternId=>!hasPattern(board,patternId,team.teamId)));
    if(!teams.length)return;
    this.#phase={id:'pattern'};
    this.#frame('Choose a pattern to share',`<form class="boardBody stack">
      <p>Consent lets your chosen team count this pattern version toward review. A reviewer decides whether to promote it once the threshold is met.</p>
      ${namedField('teamId','Team',teams.map(team=>option(team.teamId)).join(''))}
      ${namedField('patternId','Pattern','')}
      <div class="actions"><button type="submit" class="primary">Review contribution</button>${button('back','Cancel')}</div></form>`);
    const form=this.#dialog.querySelector('form');
    const team=form.elements.teamId,pattern=form.elements.patternId;
    const selectPatterns=()=>{
      const previous=pattern.value;
      const available=Object.entries(patternNames).filter(([id])=>!hasPattern(board,id,team.value));
      pattern.innerHTML=available.map(([id,label])=>option(id,label)).join('');
      if(available.some(([id])=>id===previous))pattern.value=previous;
    };
    team.addEventListener('change',selectPatterns);
    selectPatterns();
    team.focus();
  }

  #patternConfirm(row,decision){
    const board=this.#record,patternNames=namesFor(board);
    if(!row||!Object.hasOwn(patternNames,row.patternId))return;
    const {patternId,level,teamId}=row;
    if(level==='organization'?teamId!==undefined:typeof teamId!=='string'||!teamId)return;
    if(decision==='share'&&(level!=='personal'||hasPattern(board,patternId,teamId)||!patternTeams(board).some(team=>team.teamId===teamId)))return;
    if(decision==='withdraw'&&(level!=='personal'||row.status!=='shared'))return;
    if(decision==='promote'&&!canPromotePattern(board,row))return;
    let audience='',effect='',title='',label='';
    if(decision==='share'){
      audience='Reviewers see eligible patterns. Team approval makes the pattern visible to team members. Further approval can show it to all authorized viewers of this project.';
      effect='Record your consent to count this pattern version toward team review. This contributes the pattern ID and your decision.';
      title='Review contribution';label='Confirm contribution';
    }else if(decision==='withdraw'){
      audience='Applies to the selected team and any organization pattern that depends on its eligibility.';
      effect='Withdraw your consent. The shared board reevaluates team and organization eligibility.';
      title='Review withdrawal';label='Confirm withdrawal';
    }else if(level==='team'){
      audience='Authorized members of the selected team in this shared project';
      effect='Approve this team pattern. The approved team can count toward organization review.';
      title='Review team promotion';label='Approve team pattern';
    }else{
      audience='Authorized project viewers in this organization';
      effect='Approve this organization pattern using eligible team approvals.';
      title='Review organization promotion';label='Approve organization pattern';
    }
    this.#confirm('pattern',{expectedRevision:board.revision,patternId,level,decision,...(teamId?{teamId}:{})},[
      ['Pattern',patternNames[patternId]],...(teamId?[['Team',teamId]]:[]),['Effect',effect]
    ],audience,{title,button:label});
  }

  #form(id,target){
    if(id==='pattern')return this.#patternForm();
    const board=this.#record,admin=board.roles.includes('admin'),prepare=board.roles.includes('prepare');
    const task=board.tasks.find(entry=>entry.taskId===target);
    const knowledge=board.knowledge.find(entry=>entry.knowledgeId===target);
    const source=board.sources.find(entry=>entry.sourceId===target)||board.knowledge.find(entry=>entry.sourceId===target);
    if((['assign','handoff','withdraw'].includes(id)&&!admin)||(id==='propose'&&!prepare))return;
    const teams=(current='')=>namedField('teamId','Team',option('','No team')+board.teamIds.map(k=>option(k)).join(''))
      .replace(`value="${esc(current)}"`,`value="${esc(current)}" selected`);
    const members=(current='')=>namedField('ownerId','Owner',option('','Unassigned')+board.memberIds.map(k=>option(k)).join(''))
      .replace(`value="${esc(current)}"`,`value="${esc(current)}" selected`);
    this.#phase={id,target};
    let fields='';
    if(id==='assign')fields=field('title','Title')+namedField('kind','Work type',option('task','Task')+option('oncall','On call'))+teams()+members();
    if(id==='handoff'&&task)fields=`<p>${esc(task.title)}</p>`+teams(task.teamId)+members(task.ownerId);
    if(id==='assign'||id==='handoff'&&task?.kind==='oncall'&&!task.intakeRef){
      const linked=linkedIntakeKeys(board);
      const events=[...intakeEvents(board)].filter(([key])=>!linked.has(key));
      if(events.length)fields+=`<div data-board-intake ${id==='assign'?'hidden':''}>${namedField('intakeEvent','Source event (optional)',
        option('','Leave unlinked')+events.map(([key,event])=>option(key,
          `${event.summary} · Event ${event.eventId.slice(0,8)} · Source ${event.sourceId.slice(0,8)}`)).join(''))}</div>`;
    }
    if(id==='handoff'&&intakeKey(task?.intakeRef)){
      fields+=`<p class="boardText">Existing source ${esc(task.intakeRef.sourceId)} · Event ${esc(task.intakeRef.eventId)}</p>`;
    }
    if(id==='propose'){
      if(!board.tasks.length||!board.sources.length||target&&!knowledge)return;
      fields=namedField('taskId','Task',board.tasks.map(entry=>option(entry.taskId,titleOf(entry))).join(''))
        +namedField('kind','Knowledge type',['fact','runbook','procedure'].map(k=>option(k)).join(''))
        +field('title','Title',knowledge?.title)+`<label>Text<textarea name="text" maxlength="3000" required rows="7">${esc(knowledge?.text)}</textarea></label>`
        +namedField('sourceId','Source',board.sources.map(s=>option(s.sourceId,s.sourceId+' · '+s.sourceRevision)).join(''));
      if(!knowledge&&board.knowledgeAudiences?.version===1){
        const choices=board.knowledgeAudiences.teams.flatMap(team=>['practice','policy'].map(p=>option(team+'/'+p,permissionLabel({level:'team',teamId:team,purpose:p}))));
        fields+=namedField('audience','Onboarding audience',option('','Project knowledge only')+choices.join('')+
          ['practice','policy'].map(p=>option('organization/'+p,permissionLabel({level:'organization',purpose:p}))).join(''))+
          '<p class="hint">Optional. A second engineer must review the exact text. Only members with project and source access can read it.</p>';
      }
      if(knowledge?.audience)fields+='<p>'+esc(permissionLabel(knowledge.audience))+'</p>';
      if(knowledge?.audience||!knowledge&&board.knowledgeAudiences?.version===1)
        fields+='<p class="hint" data-onboarding-format>For onboarding, use the full text you want reviewed. '+esc(onboardingFormat)+'</p>';
      if(knowledge)fields+=`<p class="hint">Correction to ${esc(knowledge.title)} · Publication ${esc(knowledge.knowledgeId)}</p>`;
    }
    if(id==='promote'){
      const details=knowledge&&publicationDetails(board,knowledge);
      if(!details)return;
      return this.#confirm(id,{knowledgeId:knowledge.knowledgeId,expectedRevision:board.revision,...(knowledge.audience&&{audienceReview:knowledge.audience})},details,
        knowledge.audience?permissionLabel(knowledge.audience):'Project members who can view published knowledge');
    }
    if(id==='withdraw'&&source){
      const affected=board.knowledge.filter(k=>k.sourceId===source.sourceId).map(k=>k.title);
      return this.#confirm(id,{sourceId:source.sourceId,expectedRevision:board.revision},[
        ['Source',source.sourceId],['Revision',source.sourceRevision],['Dependent knowledge',affected.join(', ')||'None visible'],
        ['Effect','Permanently remove the source and dependent text from the shared board']
      ],'All members of this shared project');
    }
    if(!fields)return;
    this.#frame(actions[id][0],`<form class="boardBody stack">${fields}<div class="actions"><button type="submit" class="primary">Review change</button>
      ${button('back','Cancel')}</div></form>`);
    const form=this.#dialog.querySelector('form');
    const picker=form.elements.intakeEvent;
    if(id==='assign'&&picker){
      const kind=form.elements.kind, container=form.querySelector('[data-board-intake]');
      const updatePicker=()=>{
        picker.disabled=container.hidden=kind.value!=='oncall';
        if(picker.disabled)picker.value='';
      };
      kind.addEventListener('change',updatePicker);
      updatePicker();
    }
    if(knowledge){
      form.elements.taskId.value=knowledge.taskId;
      form.elements.kind.value=knowledge.kind;
      form.elements.taskId.disabled=true;
      form.elements.kind.disabled=true;
      if(board.sources.some(s=>s.sourceId===knowledge.sourceId))form.elements.sourceId.value=knowledge.sourceId;
    }
    form.querySelector('input,select')?.focus();
  }

  #review(data){
    if(!this.#usable()||!this.#phase)return;
    const {id,target}=this.#phase,board=this.#record;
    const input={expectedRevision:board.revision};
    const warn=message=>{
      const form=this.#dialog.querySelector('form');
      let status=form.querySelector('[role=alert]');
      if(!status){status=document.createElement('p');status.setAttribute('role','alert');form.append(status)}
      status.textContent=message;
    };
    let details,audience;
    if(id==='catalog'){
      if(!board.patternOrganizationReview||!board.procedureSteps)return;
      const steps=['step1','step2','step3','step4'].map(k=>data.get(k)).filter(Boolean);
      if(steps.length<2||steps.some(k=>!Object.hasOwn(board.procedureSteps,k))||new Set(steps).size!==steps.length)
        return warn('Choose two to four different steps.');
      const patternId='procedure.v1.'+steps.join('.');
      if((board.patternCatalog??[]).some(e=>e.patternId===patternId))return warn('This procedure already exists.');
      return this.#confirm('pattern',{expectedRevision:board.revision,level:'catalog',decision:'approve',patternId},[
        ['Procedure',steps.map(k=>board.procedureSteps[k]).join(' → ')],['Version',patternId],
        ['Effect','Make this procedure available for voluntary contributions in this project.']
      ],'Authorized project viewers',{title:'Review procedure',button:'Approve catalog entry'});
    }
    if(id==='pattern'){
      const patternNames=namesFor(board);
      const patternId=data.get('patternId'),teamId=data.get('teamId');
      if(!Object.hasOwn(patternNames,patternId)||!patternTeams(board).some(team=>team.teamId===teamId))return warn('Choose an eligible team and pattern.');
      if(hasPattern(board,patternId,teamId))return warn('You already consented to this pattern for that team.');
      return this.#patternConfirm({patternId,teamId,level:'personal'},'share');
    }
    if(['assign','handoff'].includes(id)){
      if(!board.roles.includes('admin'))return;
      const task=id==='handoff'?board.tasks.find(entry=>entry.taskId===target):undefined;
      if(id==='handoff'&&!task)return warn('Reload the board to review the current assignment.');
      const kind=task?.kind??data.get('kind');
      if(!['task','oncall'].includes(kind))return warn('Choose a work type.');
      const teamId=data.get('teamId'),ownerId=data.get('ownerId');
      if(!teamId&&!ownerId)return warn('Select an owner or a team.');
      if(teamId)input.teamId=teamId;
      if(ownerId)input.ownerId=ownerId;
      if(id==='assign'){
        input.title=String(data.get('title')??'').trim();
        if(!input.title)return warn('Enter a title for the assignment.');
        input.kind=kind;
      }else input.taskId=target;
      details=[['Task',input.title||titleOf(task)],['Work type',kind==='oncall'?'On call':'Task'],
        ['Team',teamId||'No team'],['Owner',ownerId||'Unassigned']];
      const selected=data.get('intakeEvent');
      if(selected&&(kind!=='oncall'||task?.intakeRef))return warn('Only an unlinked on-call assignment can take a source event.');
      if(kind==='oncall'){
        const events=intakeEvents(board), event=events.get(selected), existing=task?.intakeRef, existingKey=intakeKey(existing);
        if(selected&&linkedIntakeKeys(board).has(selected))return warn('This source event is already linked to an assignment.');
        if(selected&&!event)return warn('Choose a currently visible source event or leave the assignment unlinked.');
        if(event){
          input.intakeRef={version:1,sourceId:event.sourceId,eventId:event.eventId};
          details.push(['Source',event.sourceId],['Source event',event.eventId],['Evidence',event.summary],
            ['Effect','Link this source event to the on-call assignment.']);
        }else if(existingKey){
          details.push(['Existing source',existing.sourceId],['Existing source event',existing.eventId]);
          const evidence=events.get(existingKey);
          if(evidence)details.push(['Evidence',evidence.summary]);
        }else if(id==='assign'||events.size){
          details.push(['Source event','No new link']);
        }
        if(event||existingKey)details.push(['Source event visibility','Requires separate access to the source event.']);
      }
      audience='Members authorized to view assignments in this shared project';
    }else{
      const source=board.sources.find(entry=>entry.sourceId===data.get('sourceId'));
      if(!source)return warn('Select a current source.');
      const correction=board.knowledge.find(entry=>entry.knowledgeId===target);
      Object.assign(input,{taskId:correction?.taskId??data.get('taskId'),kind:correction?.kind??data.get('kind'),title:String(data.get('title')).trim(),
        text:String(data.get('text')).trim(),sourceId:source.sourceId,sourceRevision:source.sourceRevision,...(target?{replaces:target}:{})});
      if(!input.title||!input.text)return warn('Enter a title and text for the proposal.');
      details=[['Task',titleOf(board.tasks.find(t=>t.taskId===input.taskId))],['Kind',input.kind],['Title',input.title],
        ['Text',input.text],['Source',input.sourceId+' · '+input.sourceRevision]];
      if(correction?.audience)input.audience=correction.audience;
      if(!correction&&data.get('audience')){
        const [level,purpose]=String(data.get('audience')).split('/');
        if(!['policy','practice'].includes(purpose)||level!=='organization'&&!board.knowledgeAudiences?.teams.includes(level))return warn('Choose an available audience.');
        input.audience=level==='organization'?{version:1,level,purpose}:{version:1,level:'team',teamId:level,purpose};
      }
      if(input.audience){
        if(input.title.length>120||/[\\/]/.test(input.title))return warn('Use a title of up to 120 characters without slashes.');
        details.push(['After publication',permissionLabel(input.audience)],['Onboarding',onboardingFormat]);
      }
      if(target)details.push(['Corrects',titleOf(correction)],['Publication',target]);
      audience='Members authorized to review proposed knowledge in this shared project';
    }
    this.#confirm(id,input,details,audience);
  }

  #confirm(id,input,details,audience,confirmation){
    const {incarnation,policyVersion,visibilityVersion}=this.#record.managedView;
    this.#pending={op:actions[id][1],input:{...input,expectedView:[incarnation,policyVersion,visibilityVersion].join(':')}};
    const rows=[['Project',this.#record.shareLabel||'Team board'],['Audience',audience],...details];
    this.#frame(confirmation?.title??'Confirm '+actions[id][0].toLowerCase(),`<div class="boardBody stack">
      <dl class="boardConfirmation">${rows.map(([term,value])=>`<div><dt>${esc(term)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>
      <div class="actions">${button('commit',confirmation?.button??(id==='withdraw'?'Withdraw source permanently':'Confirm change'),'',true)}${button('back','Cancel')}</div>
    </div>`);
    if(confirmation){
      const heading=this.#dialog.querySelector('#team-board-title');
      heading.tabIndex=-1;
      heading.focus();
    }
  }

  async #commit(){
    if(!this.#usable()||!this.#pending)return;
    const {op,input}=this.#pending,binding=this.#binding;
    this.#clear();this.#message('Sending your confirmed change…');
    const sequence=this.#sequence;
    try{
      const receipt=await binding.call(op,input);
      if((op==='team.propose'&&receipt?.status!=='proposed')||(op==='team.promote'&&receipt?.status!=='published'))throw Error();
      if(sequence===this.#sequence&&this.active&&binding.current())this.#message('Change recorded. Reload to review the current board.',true);
    }catch(error){
      if(sequence!==this.#sequence||!this.active)return;
      if(error?.onboardingFormat===true&&binding.current()&&(input.audience||input.audienceReview))
        this.#message('Onboarding text rejected. Reload to review the board. '+onboardingFormat,true);
      else this.#message('The change could not be confirmed. Reload to check the current board before taking another action.',true);
    }
  }

  #action(control){
    const id=control.dataset.boardAct;
    if(id==='close'){this.close();return}
    if(id==='reload'||id==='research-end'){
      this.#clear();this.#message('Checking current access…');void this.#list();return;
    }
    if(!this.#usable())return;
    if(this.#binding.select){
      const row=this.#record.projects.find(project=>project.projectId===control.dataset.id);
      if(id==='select'&&row){
        const handoff=this.#study;
        this.#study=undefined;
        this.#binding.select(row.projectId,handoff);
      }
      return;
    }
    if(id==='research-start'&&this.#binding.privateCall&&!this.#study){
      this.#study={scope:'private',signature:this.#studySignature(this.#record.managedView,this.#record.revision)};
      this.#renderStudy();
      return;
    }
    if(this.#study){
      if(id==='research-next')void this.#research('widen');
      return;
    }
    if(id==='brief-task'&&!this.#phase&&this.#record.onboarding){
      const field=this.#dialog.querySelector('[data-brief-task]');
      if(!field||field.value&&!this.#record.tasks.some(t=>t.taskId===field.value))return;
      const target=field.value||undefined;
      this.#clear();this.#message('Checking current access…');void this.#list(false,target,true);return;
    }
    if(id==='back'){this.#render();return}
    if(id==='commit'){void this.#commit();return}
    if(id==='search-detail')return this.#search(control.dataset.id);
    if(id==='catalog')return this.#catalogForm();
    if(id==='catalog-withdraw'){
      const board=this.#record,entry=board.patternCatalog?.find(e=>e.patternId===control.dataset.id);
      if(!board.patternOrganizationReview||!entry)return;
      return this.#confirm('pattern',{expectedRevision:board.revision,level:'catalog',decision:'withdraw',patternId:entry.patternId},[
        ['Procedure',entry.label],['Version',entry.patternId],['Effect','Remove the procedure and its dependent consents and promotions.']
      ],'Authorized project viewers',{title:'Review procedure removal',button:'Remove catalog entry'});
    }
    if(id==='pattern-withdraw'||id==='pattern-promote'){
      return this.#patternConfirm(patternRows(this.#record)[Number(control.dataset.id)],id==='pattern-withdraw'?'withdraw':'promote');
    }
    if(Object.hasOwn(actions,id))this.#form(id,control.dataset.id);
  }
}
