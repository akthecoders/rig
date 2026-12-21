// Definitions are plain instructions. Only the fixed playbook operations
// below can be requested, and each decision uses the displayed review token.
import {esc} from './views.js';

const stages=['ticket','diagnosis','questions','evidence','design','implementation','testing','critique','handover'];
const evidence=[['note','Review note'],['goal','Verified goal'],['journey','Journey stage']];
const title=text=>text.slice(0,1).toUpperCase()+text.slice(1);
const goalName=g=>g.outcome+' · v'+g.revision+' · '+g.goalId.slice(0,8);
const requirement=step=>step.required?'Required':'Optional';
const evidenceName=step=>step.evidence==='journey'?'Journey · '+title(step.stage):
  evidence.find(([name])=>name===step.evidence)?.[1];
const current=run=>run&&run.status!=='stopped';
const findProgress=(run,id)=>run.progress.find(row=>row.stepId===id);
const stepName=(definition,id)=>definition.steps.find(step=>step.id===id)?.label+' ['+id+']';
const sameDefinition=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const nextRevision=(before,after)=>/^[1-9]\d*$/.test(before)&&String(BigInt(before)+1n)===after;
const plain='spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off"';
const heading=(label,aside='')=>'<div class="ad-row"><h3 tabindex="-1" data-pb-heading>'+esc(label)+'</h3>'+aside+'</div>';
const back=t=>t.btn('playbook-home','All playbooks');

function exportText(definition){
  return '<details class="ad-card pb-export"><summary>Definition JSON · version 1</summary>'+
    '<p>Review before sharing. This text contains all prompts and labels. It excludes session progress, reasons and goal references.</p>'+
    '<textarea aria-label="Definition JSON" data-playbook-json readonly '+plain+'>'+esc(JSON.stringify(definition,null,2))+'</textarea>'+
    '<button type="button" class="ad-button" data-pb-select>Select text to copy</button></details>';
}

function runSummary(run){
  const required=run.definition.steps.filter(s=>s.required);
  const count=required.filter(s=>findProgress(run,s.id)?.state==='recorded').length;
  const stale=run.progress.filter(row=>row.state==='stale').length;
  return '<div class="pb-progress"><div class="ad-row"><strong>'+esc(run.definition.name)+'</strong>'+
    '<span class="pb-badge" data-state="'+esc(run.status)+'">'+esc(title(run.status))+'</span></div>'+
    '<progress aria-label="Required steps recorded" value="'+count+'" max="'+required.length+'"></progress>'+
    '<div class="ad-row"><span>'+count+' of '+required.length+' required steps recorded</span>'+
    '<small>Definition v'+esc(run.templateRevision)+' · session revision '+esc(run.revision)+'</small></div>'+
    (stale?'<p class="ad-caution">Stale decisions · '+stale+'. '+
      (current(run)?'Reopen stale steps before recording fresh evidence.':'The evidence has changed since the original decisions.')+'</p>':'')+
    '</div>';
}

function library(p,t){
  const full=p.templates.length>=12;
  return heading('Project playbooks',t.btn('playbook-refresh','Refresh'))+
    '<p>Reuse a private set of steps across tasks in this project. Each session keeps its own decisions. Instructions never run as commands.</p>'+
    (p.run?'<section class="ad-card ad-accent"><small>Current session</small>'+
      runSummary(p.run)+'<div class="ad-actions">'+t.btn('playbook-run','Review steps',{id:p.run.runId,primary:true})+'</div></section>':'')+
    (p.history.length?'<details class="ad-card"><summary>Stopped in this session · '+p.history.length+'</summary>'+
      p.history.map(row=>'<div class="ad-row"><div><strong>'+esc(row.name)+'</strong><small>Definition v'+
        esc(row.templateRevision)+' · run '+esc(row.runId.slice(0,8))+' · read-only</small></div>'+
        t.btn('playbook-history','View stopped run',{id:row.runId})+'</div>').join('')+'</details>':'')+
    '<div class="ad-actions">'+t.btn('playbook-new','New playbook',{primary:true,disabled:full})+
      t.btn('playbook-import','Paste a definition',{disabled:full})+'</div>'+
    (full?'<p class="ad-note">All 12 slots are in use. Remove a saved definition to create a new one.</p>':'')+
    (p.templates.length?'<div class="ad-cards">'+p.templates.map(row=>{
      const steps=row.definition.steps;
      return '<article class="ad-card pb-template"><div><small>Version '+esc(row.revision)+' · '+steps.length+' steps · '+
        steps.filter(step=>step.required).length+' required</small><h4>'+esc(row.definition.name)+'</h4></div>'+
        '<p>'+esc(steps[0].label)+(steps.length>1?' · '+esc(steps[1].label):'')+(steps.length>2?' …':'')+'</p>'+
        t.btn('playbook-open','Review definition',{id:row.templateId})+'</article>';
    }).join('')+'</div>':'<div class="ad-card pb-empty"><h4>Build your first playbook</h4>'+
      '<p>Start with one decision. Add independent steps in any order, then choose which steps must finish before the next one can begin.</p></div>');
}

function paste(p,t){
  return heading('Paste a definition',back(t))+
    '<form data-ad-form="playbook-paste" class="ad-card ad-fields" autocomplete="off">'+
    '<p>Use version 1 definition JSON, up to 48 KiB. The private workspace checks the original text before opening an editable copy. No file or link will be opened.</p>'+
    t.area('definition','Definition JSON',p.raw??'',plain+' required data-pb-paste')+
    '<small>Paste instructions only. Leave out credentials, markup, links and task-specific records.</small>'+
    '<div class="ad-actions">'+t.submit('Check and adapt')+'</div></form>';
}

// Local row keys survive renaming and reordering. Only the chosen stable IDs
// are serialized, so changing an ID does not silently retarget a dependency.
function makeDraft(definition){
  const keys=new Map(definition.steps.map((step,i)=>[step.id,String(i+1)]));
  const rows=definition.steps.map(step=>({...step,key:keys.get(step.id),after:step.after.map(id=>keys.get(id))}));
  return {name:definition.name,rows,selected:rows[0].key,next:rows.length+1};
}

function addStep(draft){
  const key=String(draft.next++);
  let id='step-'+key;
  while(draft.rows.some(row=>row.id===id))id='step-'+draft.next++;
  draft.rows.push({key,id,label:'',prompt:'',evidence:'note',required:true,after:[]});
  draft.selected=key;
}

function capture(draft,form){
  const row=draft.rows.find(item=>item.key===draft.selected);
  if(!form||form.get('rowKey')!==row?.key)throw Error('Select the current step again.');
  draft.name=form.get('name');
  row.id=form.get('stepId');
  row.label=form.get('label');
  row.prompt=form.get('prompt');
  row.required=form.has('required');
  row.evidence=form.get('evidence');
  row.stage=form.get('stage')??'';
  const selected=form.getAll('after');
  row.after=[...row.after.filter(key=>selected.includes(key)),...selected.filter(key=>!row.after.includes(key))];
}

function editor(p,t){
  const {draft}=p;
  const index=draft.rows.findIndex(row=>row.key===draft.selected),item=draft.rows[index];
  const dependents=draft.rows.filter(row=>row.after.includes(item.key));
  const other=draft.rows.filter(row=>row!==item);
  const summary=row=>row.label||row.id||'Untitled step';
  return heading(p.template?'Edit definition · v'+p.template.revision:'New playbook')+
    '<form data-ad-form="playbook-review" class="ad-section ad-fields" autocomplete="off" novalidate>'+
    '<input type="hidden" name="rowKey" value="'+item.key+'">'+
    t.field('name','Playbook name',draft.name,'maxlength="80" required placeholder="Name the outcome"')+
    '<div class="pb-editor"><div class="pb-index"><div class="ad-row"><h4>Steps</h4><small>'+draft.rows.length+' / 12</small></div>'+
    '<ol aria-label="Edit a step">'+draft.rows.map((row,i)=>
      '<li><button type="button" class="pb-tab" data-ad-action="playbook-step" data-id="'+row.key+'" '+
        (row===item?'aria-current="step"':'')+'><span class="pb-number">'+(i+1)+'</span>'+
        '<span><strong data-pb-tab-label>'+esc(summary(row))+'</strong><small>'+requirement(row)+' · '+
        (row.after.length?'After '+row.after.length:'Independent')+'</small></span></button></li>').join('')+'</ol>'+
    t.btn('playbook-add','Add step',{disabled:draft.rows.length>=12})+'</div>'+
    '<section class="ad-card ad-fields pb-step"><div class="ad-row"><h4>Step '+(index+1)+'</h4><div class="ad-actions">'+
      t.btn('playbook-up','Move up',{disabled:index===0})+t.btn('playbook-down','Move down',{disabled:index===draft.rows.length-1})+'</div></div>'+
    '<div class="ad-form-grid">'+t.field('label','Step title',item.label,'maxlength="80" required')+
      t.field('stepId','Step ID',item.id,plain+' maxlength="40" required')+'</div>'+
    '<small>Start the ID with a lowercase letter. Use lowercase letters, digits, hyphens or underscores. References follow this step when you reorder or rename it.</small>'+
    t.area('prompt','What should the reviewer check?',item.prompt,'required maxlength="500"')+
    '<label class="pb-check"><input name="required" type="checkbox" '+(item.required?'checked':'')+'>Required for completion</label>'+
    '<div class="ad-form-grid">'+t.select('evidence','Evidence',evidence,item.evidence)+
      t.select('stage','Journey stage',[['','Choose a stage'],...stages.map(key=>[key,title(key)])],item.stage)+'</div>'+
    '<small data-pb-evidence></small>'+
    (other.length?'<fieldset class="pb-dependencies"><legend>Wait for these steps</legend>'+
      '<small>Leave empty to work independently. Required steps can depend only on required steps. Skipping a step does not satisfy a dependency.</small>'+
      '<div class="ad-checklist">'+other.map(row=>'<label><input type="checkbox" name="after" value="'+row.key+'" '+
        (item.after.includes(row.key)?'checked':'')+'><span>'+esc(summary(row))+' · '+esc(row.id)+' · '+requirement(row)+'</span></label>').join('')+
      '</div></fieldset>':'')+
    '<div class="ad-actions">'+t.btn('playbook-remove-step','Remove step',{disabled:!!dependents.length||!other.length})+
      (dependents.length?'<small>Remove links from '+esc(dependents.map(summary).join(', '))+' first.</small>':'')+'</div></section></div>'+
    '<small>Use plain text without links, markup or credentials. Unsaved edits last only while you stay in this panel.</small>'+
    '<div class="ad-actions">'+t.submit('Review definition')+t.btn('playbook-discard','Discard edits…')+'</div></form>';
}

function definitionForReview(draft){
  const ids=new Map(draft.rows.map(row=>[row.key,row.id]));
  const used=new Set();
  for(const [index,row] of draft.rows.entries()){
    let problem;
    if(!/^[a-z][a-z0-9_-]{0,39}$/.test(row.id)||['constructor','prototype'].includes(row.id))problem='Choose a valid step ID.';
    else if(used.has(row.id))problem='Choose a unique step ID.';
    else if(!row.label.trim()||!row.prompt.trim())problem='Add a title and a review prompt.';
    else if(row.evidence==='journey'&&!row.stage)problem='Choose the journey stage.';
    else if(row.required&&draft.rows.some(other=>row.after.includes(other.key)&&!other.required))
      problem='A required step cannot depend on an optional step.';
    if(problem){
      draft.selected=row.key;
      throw Error('Step '+(index+1)+' · '+problem);
    }
    used.add(row.id);
  }
  if(!draft.rows.some(row=>row.required))throw Error('Mark at least one step as required.');
  return {version:1,name:draft.name,steps:draft.rows.map(row=>({
    id:row.id,label:row.label,prompt:row.prompt,required:row.required,after:row.after.map(key=>ids.get(key)),
    evidence:row.evidence,...(row.evidence==='journey'&&{stage:row.stage})
  }))};
}

const decisions={record:'Record step',skip:'Skip optional step',reopen:'Reopen step'};
const permitted={record:'canRecord',skip:'canSkip',reopen:'canReopen'};

function describeStep(definition,step,run){
  const prerequisites=step.after.map(id=>stepName(definition,id)+(run?' ('+findProgress(run,id).state+')':''));
  return '<p class="ad-wrap">'+esc(step.prompt)+'</p><div class="pb-meta">'+
    '<span>'+requirement(step)+'</span><span>'+esc(evidenceName(step))+'</span><code>'+esc(step.id)+'</code></div>'+
    '<small>'+(prerequisites.length?'Requires '+esc(prerequisites.join(' · ')):'No prerequisites')+'</small>';
}

function progressControls(run,step,row,t){
  const goal=row.goalId&&run.goals.find(g=>g.goalId===row.goalId);
  const needsGoal=step.evidence==='goal'&&!run.goals.length;
  const controls=current(run)?Object.keys(decisions).filter(mode=>row[permitted[mode]]===true).map(mode=>
    t.btn('playbook-'+mode,decisions[mode],{id:step.id,primary:mode==='record',disabled:mode==='record'&&needsGoal})).join(''):'';
  return '<p class="'+(row.state==='stale'?'ad-caution':'ad-note')+'">'+esc(row.detail)+'</p>'+
    (row.reason?'<blockquote>'+esc(row.reason)+'</blockquote>':'')+
    (row.goalId?'<small>Goal · '+esc(goal?goalName(goal):row.goalId+' · no longer verified')+'</small>':'')+
    (current(run)&&needsGoal&&row.state==='ready'?'<small>Verify a goal in this session and refresh before recording the step.</small>':'')+
    (controls?'<div class="ad-actions">'+controls+'</div>':'');
}

function reviewSteps(definition,t,run){
  return '<ol class="pb-steps">'+definition.steps.map((step,i)=>{
    const row=run&&findProgress(run,step.id);
    return '<li class="ad-card pb-item" data-playbook-step="'+esc(step.id)+'" tabindex="-1">'+
      '<div class="ad-row"><h4><span class="pb-number">'+(i+1)+'</span> '+esc(step.label)+'</h4>'+
      (row?'<span class="pb-badge" data-state="'+esc(row.state)+'">'+esc(title(row.state))+'</span>':'')+'</div>'+
      describeStep(definition,step,run)+(row?progressControls(run,step,row,t):'')+'</li>';
  }).join('')+'</ol>';
}

function definitionView(p,t,review){
  const template=p.template,definition=review?p.preview:template.definition;
  const canStart=!current(p.run);
  const incidentOnly=definition.steps.some(step=>step.stage==='diagnosis'&&step.required);
  const incompatible=incidentOnly&&p.kind!=='incident';
  return heading(definition.name,review?t.btn('playbook-continue','Continue editing'):back(t))+
    (review?'<p class="ad-note">Review all '+definition.steps.length+' steps before saving '+
      (template?'a new revision':'this definition')+' in this private project. Existing session decisions will stay with their original definition.</p>':
      '<div class="ad-actions"><span class="ad-status">Version '+esc(template.revision)+'</span>'+
      t.btn('playbook-edit','Edit definition')+t.btn('playbook-copy','Adapt a copy',{disabled:p.templates.length>=12})+
      t.btn('playbook-remove','Remove…')+'</div>')+
    (incidentOnly?'<p class="ad-caution">A required diagnosis stage limits this playbook to incidents. Adapt a copy with an optional diagnosis for other tasks.</p>':'')+
    reviewSteps(definition,t)+exportText(definition)+
    (review?'<div class="ad-actions">'+t.btn('playbook-save',template?'Save revision':'Save playbook',{primary:true})+'</div>':
      incompatible?'<p class="ad-note">Choose an incident to start this definition.</p>':
      p.history.length>=64?'<p class="ad-note">This session has reached the limit of 64 playbooks. Start a new session to use another.</p>':
      canStart?'<div class="ad-card"><p>Start with these exact steps and record your own decisions. No prompts are executed or sent to a model.</p><div class="ad-actions">'+
        t.btn('playbook-start','Start in this session',{primary:true})+'</div></div>':
        '<div class="ad-card"><p>Stop the current playbook before starting another, even if all required steps are complete.</p>'+
        '<div class="ad-actions">'+t.btn('playbook-run','Review current playbook',{id:p.run.runId})+'</div></div>');
}

function runView(p,t){
  const run=p.archive??p.run;
  const template=p.templates.find(item=>item.templateId===run.templateId);
  const changed=template?.revision!==run.templateRevision;
  return heading(p.archive?'Stopped playbook':'Session progress',back(t))+
    '<div class="ad-card ad-accent">'+runSummary(run)+
      (changed?'<small>The saved definition changed or was removed. This session keeps the original steps.</small>':'')+
      (run.status==='complete'?'<small>All required steps are recorded. You may still review optional steps.</small>':'')+
      (run.status==='stopped'?'<small>This playbook is stopped. Its decisions are read-only.</small>':'')+
      (current(run)?'<div class="ad-actions">'+t.btn('playbook-refresh','Refresh evidence')+
        t.btn('playbook-copy','Adapt a copy',{disabled:p.templates.length>=12})+
        t.btn('playbook-stop','Stop playbook…')+'</div>':'')+'</div>'+
    reviewSteps(run.definition,t,run)+exportText(run.definition);
}

function affected(run,stepId){
  const ids=new Set([stepId]);
  for(let size=0;size!==ids.size;){
    size=ids.size;
    for(const step of run.definition.steps)if(step.after.some(id=>ids.has(id)))ids.add(step.id);
  }
  return run.definition.steps.filter(step=>{
    const row=findProgress(run,step.id);
    return step.id!==stepId&&ids.has(step.id)&&(row.reason||['recorded','skipped','stale'].includes(row.state));
  }).map(step=>stepName(run.definition,step.id));
}

function decisionView(p,t){
  const {run,decision:d}=p;
  const step=run.definition.steps.find(item=>item.id===d.stepId);
  const row=findProgress(run,step.id),cleared=d.mode==='reopen'?affected(run,d.stepId):[];
  const pickGoal=d.mode==='record'&&step.evidence==='goal';
  return heading(decisions[d.mode],t.btn('playbook-cancel','Cancel'))+
    '<section class="ad-card"><h4>'+esc(step.label)+'</h4>'+describeStep(run.definition,step,run)+
      '<small>'+esc(row.detail)+'</small>'+(row.reason?'<blockquote>'+esc(row.reason)+'</blockquote>':'')+'</section>'+
    (d.mode==='reopen'?'<div class="ad-caution"><strong>This clears the current decision'+
      (cleared.length?' and the following dependent decisions':'')+'.</strong>'+t.lineList(cleared)+
      '<p>Steps on unrelated branches keep their progress.</p></div>':'')+
    (d.mode==='skip'?'<p class="ad-caution">Skipping leaves any steps that require this decision blocked.</p>':'')+
    '<form class="ad-card ad-fields" data-ad-form="playbook-decide" autocomplete="off">'+
    (pickGoal?t.select('goalId','Verified goal',[['','Choose a verified goal'],...run.goals.map(g=>[g.goalId,goalName(g)])],d.goalId)+
      '<p data-pb-goal class="ad-note"></p>':'')+
    (d.mode==='record'&&step.evidence==='journey'?'<p>The workspace rechecks the current journey stage before recording.</p>':'')+
    t.area('reason',d.mode==='record'?'Evidence and reason':'Reason for this change',d.reason,
      'maxlength="500" required placeholder="Describe your decision without credentials or links."')+
    '<div class="ad-actions">'+t.submit(decisions[d.mode])+'</div></form>';
}

function panel(p,t){
  switch(p.screen){
    case 'home':return library(p,t);
    case 'paste':return paste(p,t);
    case 'edit':return editor(p,t);
    case 'review':return definitionView(p,t,true);
    case 'detail':return definitionView(p,t,false);
    case 'archive':case 'run':return runView(p,t);
    case 'decision':return decisionView(p,t);
    case 'discard':return heading('Discard this draft?')+'<p>Your changes have not been saved.</p><div class="ad-actions">'+
      t.btn('playbook-continue','Keep editing',{primary:true})+t.btn('playbook-home','Discard draft')+'</div>';
    case 'stop':return heading('Stop this playbook?')+runSummary(p.run)+
      '<p>Stopping prevents further decisions. The steps stay available in this session’s history. The saved definition stays in the project.</p>'+
      '<div class="ad-actions">'+t.btn('playbook-stop-confirm','Stop playbook')+t.btn('playbook-cancel','Keep current playbook',{primary:true})+'</div>';
    case 'remove':return heading('Remove this definition?')+'<p>Remove <strong>'+esc(p.template.definition.name)+'</strong> · version '+
      esc(p.template.revision)+' from the project. Existing sessions keep the steps they started with.</p>'+
      '<div class="ad-actions">'+t.btn('playbook-remove-confirm','Remove definition')+t.btn('playbook-cancel','Keep definition',{primary:true})+'</div>';
    case 'recheck':return heading('Reload the current session')+'<p>Check the saved state before making another change. Nothing will be submitted again.</p>'+
      '<div class="ad-actions">'+t.btn('playbook-refresh','Reload playbooks',{primary:true})+'</div>';
    default:return '<p>Loading private playbooks…</p>';
  }
}

export function playbookView(pane,state,t){
  const p=state.playbooks??{};
  return '<section class="pb-panel ad-section" data-playbooks="'+esc(p.screen??'loading')+'">'+
    (p.notice?'<p tabindex="-1" data-pb-notice role="status" class="'+(p.problem?'ad-caution':'ad-note')+'">'+esc(p.notice)+'</p>':'')+
    (p.held&&['home','recheck'].includes(p.screen)?'<section class="ad-card"><strong>Previous input · check whether it was saved</strong>'+
      (p.held.definition?exportText(p.held.definition):'<blockquote>'+esc(p.held.reason)+'</blockquote>')+
      '<div class="ad-actions">'+t.btn('playbook-clear-input','Clear previous input')+'</div></section>':'')+
    panel(p,t)+'</section>';
}

function show(p,screen,focus='[data-pb-heading]'){
  p.screen=screen;
  p.focus=focus;
}

function home(p){
  for(const key of ['template','draft','preview','decision','archive','raw'])delete p[key];
  show(p,'home');
}

function edit(p,definition,template){
  p.template=template;
  p.draft=definition?makeDraft(definition):{name:'',rows:[],next:1};
  if(!definition)addStep(p.draft);
  delete p.preview;
  show(p,'edit','[name=name]');
}

function changeStep(p,action,id){
  const {draft}=p;
  const rows=draft.rows,index=rows.findIndex(row=>row.key===draft.selected);
  if(action==='playbook-step'){
    if(!rows.some(row=>row.key===id))throw Error('Select a step in this draft.');
    draft.selected=id;
  }else if(action==='playbook-add'){
    if(rows.length>=12)throw Error('Each playbook can contain up to 12 steps.');
    addStep(draft);
  }else if(action==='playbook-remove-step'){
    if(rows.length===1||rows.some(row=>row.after.includes(draft.selected)))throw Error('Review the dependent steps first.');
    rows.splice(index,1);
    draft.selected=rows[Math.min(index,rows.length-1)].key;
  }else{
    const next=index+(action==='playbook-up'?-1:1);
    if(!rows[next])return;
    [rows[index],rows[next]]=[rows[next],rows[index]];
    p.notice='Moved to step '+(next+1)+'. Dependencies are unchanged.';
  }
  show(p,'edit','[name=label]');
}

function canDecide(run,stepId,mode){
  const item=run.definition.steps.find(step=>step.id===stepId);
  return current(run)&&item&&findProgress(run,stepId)?.[permitted[mode]]===true&&
    !(mode==='record'&&item.evidence==='goal'&&!run.goals.length);
}

function stopped(p,run){
  const {runId,revision,templateRevision,status}=run;
  p.history=[{runId,revision,templateRevision,status,name:run.definition.name},
    ...p.history.filter(item=>item.runId!==runId)].slice(0,64);
  p.archive=run;
  p.run=null;
  show(p,'archive');
}

async function latest(p,call){
  const previous=p.run;
  const run=await call('playbook.get',{runId:previous.runId});
  if(run.runId!==previous.runId||run.templateId!==previous.templateId||run.templateRevision!==previous.templateRevision||
    !sameDefinition(run.definition,previous.definition))
    throw Error('The current playbook was replaced. Reload the session.');
  delete p.decision;
  if(run.status==='stopped'){stopped(p,run);return false}
  p.run=run;
  show(p,'run');
  return run.revision===previous.revision&&run.status===previous.status&&run.reviewToken===previous.reviewToken;
}

export async function playbookAction(pane,state,action,id,form,call,t,binding){
  const p=state.playbooks??={};
  p.notice='';
  p.problem=false;
  let writing=false,refreshing=false;
  try{
    if(action==='load'||action==='playbook-refresh'&&p.screen!=='run'){
      refreshing=true;
      const {templates,run,history=[]}=await call('playbook.list');
      p.templates=templates;
      p.run=run;
      p.history=history;
      p.kind=binding.taskKind;
      home(p);
      if(action==='load')delete p.focus;
      return;
    }
    if(action==='playbook-clear-input'){delete p.held;return}
    if(action==='playbook-home')return home(p);
    if(action==='playbook-history'&&p.screen==='home'){
      refreshing=true;
      const selected=p.history.find(row=>row.runId===id&&row.status==='stopped');
      if(!selected)throw Error('Refresh the stopped playbook list.');
      const archived=await call('playbook.get',{runId:selected.runId});
      if(archived.status!=='stopped'||archived.runId!==selected.runId||archived.revision!==selected.revision||
        archived.templateRevision!==selected.templateRevision||archived.definition.name!==selected.name)
        throw Error('The stopped playbook could not be confirmed.');
      p.archive=archived;
      return show(p,'archive');
    }
    if(action==='playbook-import'){
      p.raw='';
      return show(p,'paste','[name=definition]');
    }
    if(action==='playbook-paste'&&p.screen==='paste'){
      p.raw=form.get('definition');
      // Do not parse or normalize a paste before the daemon checks duplicate
      // keys, allowed fields, limits and the complete dependency graph.
      const {definition}=await call('playbook.preview',{definition:p.raw});
      delete p.raw;
      edit(p,definition);
      p.notice='Definition checked. Review the steps and adapt this copy before saving.';
      return;
    }
    if(action==='playbook-new')return edit(p);
    if(action==='playbook-open'){
      p.template=p.templates.find(row=>row.templateId===id);
      if(!p.template)throw Error('Refresh the playbook list.');
      return show(p,'detail');
    }
    if(action==='playbook-copy')return edit(p,p.screen==='run'?p.run.definition:p.template.definition);
    if(action==='playbook-edit'&&p.screen==='detail')return edit(p,p.template.definition,p.template);
    if(action==='playbook-continue')return show(p,'edit','[name=label]');
    if(p.screen==='edit'){
      capture(p.draft,form);
      if(action==='playbook-discard')return show(p,'discard');
      if(['playbook-add','playbook-step','playbook-up','playbook-down','playbook-remove-step'].includes(action))
        return changeStep(p,action,id);
      if(action!=='playbook-review')return;
      const definition=definitionForReview(p.draft);
      p.preview=(await call('playbook.preview',{definition})).definition;
      return show(p,'review');
    }
    if(action==='playbook-remove'&&p.screen==='detail')return show(p,'remove');
    if(action==='playbook-cancel'){
      delete p.decision;
      return show(p,p.screen==='remove'?'detail':'run');
    }
    if(['playbook-refresh','playbook-run','playbook-record','playbook-skip','playbook-reopen','playbook-stop'].includes(action)){
      refreshing=true;
      const unchanged=await latest(p,call);
      if(action==='playbook-run'||action==='playbook-refresh')return;
      if(!unchanged||!current(p.run)){
        p.notice='The current steps or evidence changed. Review the updated session before deciding.';
        return;
      }
      if(action==='playbook-stop')return show(p,'stop');
      const mode=action.slice('playbook-'.length);
      if(!canDecide(p.run,id,mode))throw Error('This step cannot accept that decision. Refresh the evidence.');
      p.decision={stepId:id,mode,reason:'',goalId:''};
      return show(p,'decision');
    }
    const expectedTaskRevision=binding.taskRevision;
    const templateFields=p.template?{templateId:p.template.templateId,expectedRevision:p.template.revision}:{};
    if(action==='playbook-save'&&p.screen==='review'&&p.preview){
      writing=true;
      const saved=await call('playbook.save',{expectedTaskRevision,...templateFields,definition:p.preview});
      if(!saved?.templateId||!sameDefinition(saved.definition,p.preview)||
        (p.template?saved.templateId!==p.template.templateId||!nextRevision(p.template.revision,saved.revision):
          saved.revision!=='1'||p.templates.some(item=>item.templateId===saved.templateId)))
        throw Error('The saved definition could not be confirmed.');
      p.templates=[saved,...p.templates.filter(row=>row.templateId!==saved.templateId)];
      p.template=saved;
      delete p.draft;
      delete p.preview;
      p.notice='Saved version '+saved.revision+'.';
      return show(p,'detail');
    }
    if(action==='playbook-remove-confirm'&&p.screen==='remove'){
      writing=true;
      const removed=await call('playbook.remove',{expectedTaskRevision,...templateFields});
      if(removed.removed!==true||removed.templateId!==p.template.templateId||removed.revision!==p.template.revision)
        throw Error('Removal could not be confirmed.');
      p.templates=p.templates.filter(row=>row.templateId!==removed.templateId);
      p.notice='Removed the saved definition.';
      return home(p);
    }
    if(action==='playbook-start'&&p.screen==='detail'&&!current(p.run)){
      writing=true;
      const run=await call('playbook.start',{expectedTaskRevision,...templateFields});
      if(!run?.runId||run.status!=='open'||run.revision!=='1'||run.templateId!==p.template.templateId||
        run.templateRevision!==p.template.revision||!sameDefinition(run.definition,p.template.definition))
        throw Error('The session could not be confirmed.');
      p.run=run;
      delete p.template;
      return show(p,'run');
    }
    if(action==='playbook-decide'&&p.screen==='decision'||action==='playbook-stop-confirm'&&p.screen==='stop'){
      const {run}=p;
      const review={expectedTaskRevision,runId:run.runId,expectedRevision:run.revision,reviewToken:run.reviewToken};
      if(!current(run)||!review.reviewToken)throw Error('Refresh the session before continuing.');
      const stopping=action==='playbook-stop-confirm';
      let result;
      if(stopping){
        writing=true;
        result=await call('playbook.stop',review);
      }else{
        const d=p.decision,step=run.definition.steps.find(row=>row.id===d.stepId);
        d.reason=form.get('reason');
        d.goalId=form.get('goalId')??'';
        if(!d.reason.trim()||d.reason.trim()!==d.reason)throw Error('Add a reason without leading or trailing whitespace.');
        if(!canDecide(run,d.stepId,d.mode))throw Error('Review the current dependencies and evidence.');
        const goal=d.mode==='record'&&step.evidence==='goal';
        if(goal&&!run.goals.some(g=>g.goalId===d.goalId))throw Error('Choose a verified goal for this decision.');
        writing=true;
        result=await call('playbook.decide',{...review,stepId:d.stepId,decision:d.mode,reason:d.reason,
          ...(goal&&{goalId:d.goalId})});
        p.focusStep=d.stepId;
      }
      if(result.runId!==run.runId||!nextRevision(run.revision,result.revision)||stopping!==(result.status==='stopped')||
        result.templateId!==run.templateId||result.templateRevision!==run.templateRevision||!sameDefinition(result.definition,run.definition))
        throw Error('The session change could not be confirmed.');
      delete p.decision;
      p.notice=stopping?'Stopped this playbook.':'Decision saved. Progress and dependencies refreshed.';
      if(stopping)return stopped(p,result);
      p.run=result;
      return show(p,'run');
    }
    throw Error('Refresh the current playbook before continuing.');
  }catch(error){
    if(error.accessLost)throw error;
    if(writing||refreshing){
      // A failed acknowledgement cannot authorize a second attempt. Keep
      // only the operator's prior input for an explicit manual comparison.
      if(writing&&p.decision?.reason)p.held={reason:p.decision.reason};
      if(writing&&p.preview)p.held={definition:p.preview};
      home(p);
      delete p.run;
      delete p.templates;
      delete p.history;
      show(p,'recheck');
    }
    p.problem=true;
    p.notice=(writing?'Change not confirmed. ':'')+(error.message||'The playbook could not be reviewed.');
    p.focus='[data-pb-notice]';
  }
}

// Called after the host has replaced the pane. No listeners survive a pane change.
export function bindPlaybooks(body,state){
  const p=state.playbooks,root=body.querySelector('[data-playbooks]');
  if(!root||!p)return;
  for(const button of root.querySelectorAll('[data-pb-select]')){
    button.onclick=()=>{
      const box=button.parentElement.querySelector('[data-playbook-json]');
      box.focus();box.select();
    };
  }
  const evidencePicker=root.querySelector('[name=evidence]');
  if(evidencePicker){
    const stage=root.querySelector('[name=stage]');
    const setEvidence=()=>{
      stage.disabled=stage.parentElement.hidden=evidencePicker.value!=='journey';
      root.querySelector('[data-pb-evidence]').textContent={
        note:'The reviewer supplies a written observation.',
        goal:'The reviewer must select a currently verified goal in this session.',
        journey:'The selected stage must have current evidence in this journey.'
      }[evidencePicker.value];
    };
    evidencePicker.onchange=setEvidence;
    setEvidence();
  }
  const goals=root.querySelector('[name=goalId]');
  if(goals){
    goals.required=true;
    const selection=()=>{
      const row=p.run.goals.find(g=>g.goalId===goals.value);
      root.querySelector('[data-pb-goal]').textContent=row?goalName(row):'Choose a verified goal explicitly. No goal is preselected.';
    };
    goals.onchange=selection;
    selection();
  }
  const label=root.querySelector('[name=label]');
  if(label)label.oninput=()=>{
    root.querySelector('[aria-current=step] [data-pb-tab-label]').textContent=label.value||'Untitled step';
  };
  const step=p.focusStep&&[...root.querySelectorAll('[data-playbook-step]')].find(el=>el.dataset.playbookStep===p.focusStep);
  if(p.focus)(step||root.querySelector(p.focus))?.focus();
  delete p.focus;
  delete p.focusStep;
}
