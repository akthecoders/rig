import {esc} from './views.js';
import {ic} from './art.js';

const plain='autocomplete="off" spellcheck="false" autocapitalize="off" autocorrect="off"';
const scopes={personal:'Personal',team:'Team',organization:'Organization'};
const purposes={policy:'Policy',practice:'Practice',preference:'Preference'};
const bytes=text=>new TextEncoder().encode(text).length;
const date=ms=>new Date(ms).toLocaleString();
const range=row=>row.line===row.endLine?'Line '+row.line:'Lines '+row.line+'–'+row.endLine;
const sectionLabel=row=>[row.heading,range(row)].filter(Boolean).join(' · ');
const scopeLabel=row=>[scopes[row.scope],row.group,purposes[row.purpose]].filter(Boolean).join(' · ');
const quote=text=>'<blockquote class="kn-quote" dir="auto">'+esc(text)+'</blockquote>';
const tag=text=>'<span class="kn-token">'+esc(text)+'</span>';
const warning=text=>'<p class="kn-warning">'+esc(text)+'</p>';
const button=(action,label,style='',i='',icon='')=>
  '<button type="button" class="'+style+'" data-knowledge="'+action+'" data-i="'+i+'">'+
  (icon?ic(icon):'')+esc(label)+'</button>';
const submit=label=>'<button class="kn-main" type="submit">'+esc(label)+'</button>';
const options=(values,choice)=>Object.entries(values).map(([id,label])=>
  '<option value="'+id+'"'+(id===choice?' selected':'')+'>'+esc(label)+'</option>').join('');
const field=(key,title,value='',required=false,limit=120)=>
  '<label>'+esc(title)+'<input name="'+key+'" value="'+esc(value)+'" maxlength="'+limit+'" '+plain+(required?' required':'')+'></label>';
const timeInput=ms=>ms?new Date(ms-new Date(ms).getTimezoneOffset()*60000).toISOString().slice(0,16):'';
const heading=(title,note='')=>'<div><h3 tabindex="-1">'+esc(title)+'</h3>'+(note?'<p>'+esc(note)+'</p>':'')+'</div>';
const matches=(row,ref)=>row?.sourceId===ref.sourceId&&row.revision===ref.revision;

function sectionText(section){
  return '<details><summary>'+esc(sectionLabel(section))+'</summary>'+quote(section.text)+'</details>';
}

// A separate modal owns the selected bytes, review handles and visible answers.
// Its host closes it on a project or identity change. No persistent browser state.
export function openOnboarding({call,current,projectName,query='',onTools,savePlaybook,onClose}){
  const dialog=document.createElement('dialog');
  dialog.className='knowledgeDialog';
  dialog.setAttribute('aria-labelledby','knowledge-title');
  dialog.innerHTML='<header class="kn-head"><span class="kn-mark">'+ic('stack',24)+'</span>'+
    '<div><h2 id="knowledge-title">Knowledge</h2><small>'+ic('lock',13)+' Private on this device</small></div>'+
    button('close','Close','kn-link','','close')+'</header>'+
    '<nav class="kn-nav" aria-label="Knowledge">'+button('add','Add source','','','plus')+
    button('library','Library','','','book')+button('brief','First task','','','list')+'</nav>'+
    '<div class="kn-status" role="status" aria-live="polite"></div><div class="kn-body"></div>';
  const $=s=>dialog.querySelector(s);
  const body=$('.kn-body'),nav=$('nav'),status=$('.kn-status');
  let closed=false,busy=false,dirty=false,actions={},focus,filter='all',search='';
  let lease;
  const staleNotice='The library changed, expired or could not be checked. Refresh to review current sources.';
  function release(){
    clearTimeout(lease?.refresh);clearTimeout(lease?.timeout);
    lease=undefined;
  }
  // Renew only the local projection. No model, inspection or write can be
  // repeated by this timer. Late responses belong to the originating view.
  function watch({snapshot,validUntil},recover,limit=Infinity){
    const start=Date.now(),began=performance.now();
    const end=Math.min(validUntil||Infinity,limit);
    const view=lease={snapshot};
    function expire(){
      if(lease!==view||!live())return;
      release();
      if(recover)recover();
      else render('brief','<div class="kn-stack">'+heading('Refresh knowledge')+
        '<div class="kn-row">'+button('find','Search again')+button('reload','Refresh library')+'</div></div>',
        {find:()=>brief(),reload:()=>library()});
      inform(staleNotice,true);
    }
    function arm(sent){
      const remaining=Math.min(end-Date.now(),end-start-(performance.now()-began),10000-(performance.now()-sent));
      if(Date.now()<start||remaining<=0)return expire();
      view.current=()=>Date.now()>=start&&Date.now()<end&&performance.now()<Math.min(began+end-start,sent+10000);
      clearTimeout(view.timeout);
      view.timeout=setTimeout(expire,remaining);
      if(remaining<=5000)return;
      view.refresh=setTimeout(async()=>{
        if(lease!==view||!live())return;
        if(!view.current())return expire();
        const request=performance.now();
        try{
          const result=await call('onboarding.list',{});
          if(lease!==view||!live())return;
          if(!view.current()||result.basis!==snapshot)return expire();
          arm(request);
        }catch(error){
          if(lease===view){if(error?.accessLost)close();else expire()}
        }
      },5000);
    }
    view.expire=expire;
    if(document.hidden||!snapshot||!Number.isSafeInteger(validUntil)||validUntil<0)return expire();
    arm(began);
  }
  function currentView(){
    if(!lease||lease.current())return true;
    lease.expire();return false;
  }
  function visibility(){
    if(document.hidden)lease?.expire();
    else if(live())currentView();
  }
  const destination=source=>source.projectOnly?'Only in '+projectName:'Personal library';
  function close(){
    if(closed)return;
    closed=true;release();
    document.removeEventListener('visibilitychange',visibility);
    onClose?.();
    actions={};
    dialog.close();
    dialog.replaceChildren();
    dialog.remove();
  }
  function live(){
    if(!closed&&dialog.open&&current())return true;
    close();return false;
  }
  const canLeave=()=>!dirty||window.confirm('Discard the unsaved changes in this view?');
  function inform(message='',error=false){
    status.setAttribute('role',error?'alert':'status');
    status.textContent=message;
  }
  function render(active,content,handlers={},message=''){
    release();
    dirty=false;actions=handlers;
    nav.querySelectorAll('button').forEach(b=>{
      if(b.dataset.knowledge===active)b.setAttribute('aria-current','page');
      else b.removeAttribute('aria-current');
    });
    body.innerHTML=content;
    body.scrollTop=0;
    inform(message);
    focus=$('h3');
  }
  async function read(op,input){
    if(!live()||!currentView())throw Error(staleNotice);
    const from=lease;
    const result=await call(op,input);
    if(!live()||from!==lease||!currentView())throw Error(staleNotice);
    if(from&&op==='onboarding.get'&&result.snapshot!==from.snapshot){
      from.expire();throw Error(staleNotice);
    }
    return result;
  }
  async function run(fn){
    if(busy||!live()||!currentView())return;
    busy=true;
    nav.inert=body.inert=true;
    body.setAttribute('aria-busy','true');
    inform();
    const previous=document.activeElement;
    try{await fn()}
    catch(e){
      if(e?.accessLost||!live())return close();
      inform(e?.message||'Could not check the current knowledge. Reopen the library and try again.',true);
    }finally{
      busy=false;
      if(live()){
        nav.inert=body.inert=false;
        body.removeAttribute('aria-busy');
        if(focus?.isConnected)focus.focus({preventScroll:true});
        else if(previous?.isConnected)previous.focus({preventScroll:true});
        focus=undefined;
      }
    }
  }
  function leave(){
    if(canLeave())close();
  }
  dialog.addEventListener('cancel',e=>{e.preventDefault();leave()});
  dialog.addEventListener('close',close);
  dialog.addEventListener('keydown',e=>e.stopPropagation());
  dialog.addEventListener('click',e=>{
    const target=e.target.closest('button[data-knowledge]');
    if(!target||target.disabled||busy&&target.dataset.knowledge!=='close')return;
    const key=target.dataset.knowledge;
    if(key==='close')return leave();
    if(key==='choose'&&live())return $('input[type=file]').click();
    if(nav.contains(target)){
      if(!canLeave())return;
      return void run(({add:()=>compose(),library,brief})[key]);
    }
    const action=actions[key];
    if(action)void run(()=>action(Number(target.dataset.i),target));
  });
  dialog.addEventListener('submit',e=>{
    e.preventDefault();
    const action=actions[e.target.dataset.form];
    if(action)void run(()=>action(e.target));
  });
  async function sourceAt(ref){
    const result=await read('onboarding.get',{sourceId:ref.sourceId,revision:ref.revision});
    if(!matches(result?.source,ref)||!Array.isArray(result.index?.sections))
      throw Error('This source changed. Refresh the library before using it.');
    return result;
  }
  function metadata(source){
    return '<div class="kn-list"><div class="kn-row">'+tag(scopeLabel(source))+tag(destination(source))+
      (source.clarification?tag('Linked clarification'):'')+
      (source.expired?warning('Expired'):'')+'</div><p>From '+esc(source.origin)+' · '+
      (source.owner?'Owner '+esc(source.owner):'Owner unknown')+
      (source.expiresAt?' · Expires '+esc(date(source.expiresAt)):'')+'</p></div>';
  }
  // Keep only the user's unsent differences. A detached copy has no save
  // handler, review handle, parent citations or generated suggestions.
  function keepEdits(lines){
    const text=lines.filter(Boolean).join('\n');
    render('brief','<div class="kn-stack">'+heading('Refresh knowledge')+
      (text?'<label>Unsent edits · copy before leaving<textarea rows="6" readonly '+plain+'>'+esc(text)+'</textarea></label>':'')+
      '<div class="kn-row">'+button('find','Search again')+button('reload','Refresh library')+'</div></div>',
      {find:()=>canLeave()&&brief(),reload:()=>canLeave()&&library()});
    dirty=!!text;
  }
  // A citation is a reference to a local revision, never a URL from a source.
  function citations(){
    const refs=[];
    function links(rows){
      return rows.map(ref=>{
        const i=refs.push(ref)-1;
        return '<div class="kn-ref">'+button('citation',ref.title+' · v'+ref.revision+' · '+sectionLabel(ref),'kn-link',i,'ref')+'</div>';
      }).join('');
    }
    async function citation(i,target){
      const host=target.parentElement,open=host.querySelector('section');
      if(open){open.remove();target.setAttribute('aria-expanded','false');return}
      const ref=refs[i],{source,index}=await sourceAt(ref);
      const part=index.sections.find(row=>row.sectionId===ref.sectionId);
      if(source.expired||!part||part.line>ref.line||part.endLine<ref.endLine||ref.title!==source.title)
        throw Error('This citation is no longer current. Refresh the results.');
      host.insertAdjacentHTML('beforeend','<section class="kn-card">'+metadata(source)+
        '<small>'+esc(sectionLabel(part))+'</small>'+quote(part.text)+'</section>');
      target.setAttribute('aria-expanded','true');
    }
    return {links,citation};
  }

  function compose(previous,answer,formState){
    const base=previous?.source??answer?.source;
    const title=answer?('Clarification · '+answer.question.field+' · '+answer.question.subject).slice(0,120).toWellFormed():base?.title;
    const source=formState??{...base,
      projectOnly:base?.projectOnly??!!projectName,scope:base?.scope??'personal',
      purpose:base?.purpose??'practice',title,
      origin:answer?'Private clarification':base?.origin??'Manual note',text:previous?.text??''};
    const fixed=!!base,fixedPurpose=answer||base?.clarification;
    render('add','<form class="kn-stack" data-form="preview">'+
      heading(previous?'Replace source':answer?'Answer a question':'Add knowledge',
        previous?'Review the changes before replacing version '+base.revision+'.':answer?answer.question.prompt:
        'Start with a note or a manual you’re allowed to use. You choose what to review and save.')+
      (answer?'<p>Linked to '+esc(answer.parents.map(s=>s.title+' · v'+s.revision).join(', '))+'. The original sources stay intact.</p>':'')+
      '<div class="kn-split"><div class="kn-stack">'+
      field('title','Source title',source.title,true)+
      (answer?field('value',answer.question.field,formState?.value,true,320):
        '<div class="kn-list"><div class="kn-between"><label for="kn-text">Source text</label>'+
        button('choose','Choose a text file','kn-link','','folder')+
        '<input hidden type="file" accept=".md,.txt,.markdown,text/plain,text/markdown" aria-label="Choose a local text file"></div>'+
        '<textarea id="kn-text" name="text" rows="8" required '+plain+' placeholder="# Topic&#10;Owner: Responsible team&#10;Depends on: Another service"></textarea>'+
        '<div class="kn-between"><small>UTF-8 text or Markdown · no secrets</small><small id="kn-size"></small></div></div>')+
      field('origin','Origin label or file name (no paths)',source.origin,true)+'</div>'+
      '<section class="kn-card"><h4>Source scope</h4>'+
      (fixed?'<p>'+esc(fixedPurpose?scopeLabel(base):[scopes[base.scope],base.group].filter(Boolean).join(' · '))+'</p>':
        '<label>Source belongs to<select name="scope">'+options(scopes,source.scope)+'</select></label>'+
        field('group','Group name',source.group))+
      (fixedPurpose?'':'<label>Use as<select name="purpose">'+options(purposes,source.purpose)+'</select></label>')+
      (projectName&&!previous?'<label class="kn-choice"><input type="checkbox" name="projectOnly"'+
         (source.projectOnly?' checked':'')+(answer&&base.projectOnly?' disabled':'')+'>Only in '+esc(projectName)+'</label>':'')+
      '<small id="kn-destination"></small><p>Only you can use this copy. Team and organization labels describe its intended audience. Sharing requires a separate review.</p>'+
      '<details'+(source.owner||source.expiresAt?' open':'')+'><summary>Owner and expiry</summary>'+
      '<div class="kn-list">'+field('owner','Owner (optional)',source.owner)+
      '<label>Expires at (local time)<input type="datetime-local" name="expiresAt" value="'+timeInput(source.expiresAt)+'"></label></div></details>'+
      '</section></div>'+
      '<div class="kn-actions"><div class="kn-row">'+
      (previous?button('cancel','Cancel replacement'):answer?button('cancel','Back to questions'):
        button('later','Skip for now')+(onTools?button('tools','Review tools','kn-link','','sliders'):''))+
      '</div>'+submit('Preview source')+'</div></form>',{
        preview,cancel:()=>canLeave()&&(previous?inspect(base):brief()),
        later:()=>{if(canLeave())close()},tools:()=>{if(canLeave()){close();onTools()}}
      });
    const form=$('form'),fields=form.elements,picker=$('input[type=file]');
    if(!answer)fields.text.value=source.text;
    dirty=!!formState;
    const projectOnly=()=>previous?base.projectOnly:!!fields.projectOnly?.checked;
    const scope=()=>fixed?base.scope:fields.scope.value;
    function sync(){
      if(!fixed){
        const group=scope()!=='personal';
        fields.group.required=group;
        fields.group.parentElement.hidden=!group;
        fields.group.parentElement.firstChild.textContent=scope()==='team'?'Team name':'Organization name';
      }
      $('#kn-destination').textContent=projectOnly()?'Saved privately in this project.':'Available across your private projects.';
      if(!answer)$('#kn-size').textContent=(bytes(fields.text.value)/1024).toFixed(1)+' / 48 KiB';
    }
    sync();
    form.oninput=form.onchange=()=>{dirty=true;sync()};
    if(picker)picker.onchange=()=>{
      const file=picker.files?.[0];
      picker.value='';
      if(!file||!body.contains(form))return;
      void run(async()=>{
        if(file.size>49152)throw Error('Choose a text file of up to 48 KiB.');
        if(fields.text.value&&!window.confirm('Replace the displayed source text with the chosen file?'))return;
        const raw=await file.arrayBuffer();
        if(!live()||!body.contains(form))return;
        let text;
        try{text=new TextDecoder('utf-8',{fatal:true}).decode(raw)}catch{throw Error('Choose a UTF-8 text file.')}
        if(!text.trim()||text.includes('\0'))throw Error('Choose a nonempty plain text file.');
        fields.text.value=text;
        if(!fields.title.value)fields.title.value=file.name.slice(0,120);
        fields.origin.value=file.name;
        dirty=true;sync();focus=fields.text;
      });
    };
    function recover(){
      keepEdits([
        answer?fields.value.value:fields.text.value!==previous.text?fields.text.value:'',
        fields.title.value!==title?fields.title.value:'',
        fields.owner.value!==(base.owner??'')?fields.owner.value:'',
        fields.origin.value!==(answer?'Private clarification':base.origin)?fields.origin.value:'',
        fields.expiresAt.value!==timeInput(base.expiresAt)?fields.expiresAt.value:''
      ]);
    }
    if(answer||previous)watch(answer?.view??previous,recover);
    async function preview(){
      const value=fields.value?.value.trim();
      const text=answer?(answer.question.subject?(answer.question.answerHeading??'# '+answer.question.subject)+'\n':'')+
        answer.question.field+': '+value:fields.text.value;
      const expiry=fields.expiresAt.value;
      if(!text.trim()||bytes(text)>49152)throw Error('Enter up to 48 KiB of text. Split longer manuals by topic.');
      if(answer&&!value)throw Error('Enter an answer or skip this question.');
      const entry={title:fields.title.value.trim(),origin:fields.origin.value.trim(),text,scope:scope(),
        purpose:fixedPurpose?base.purpose:fields.purpose.value,projectOnly:projectOnly()};
      if(!entry.title||!entry.origin||entry.origin.length>120)throw Error('Enter a title and origin of up to 120 characters each.');
      if(/[\\/]/.test(entry.origin))throw Error('Use a file name or origin label without a directory.');
      if(scope()!=='personal'){
        entry.group=fixed?base.group:fields.group.value.trim();
        if(!entry.group)throw Error('Name the team or organization that supplied this source.');
      }
      if(fields.owner.value.trim())entry.owner=fields.owner.value.trim();
      if(expiry)entry.expiresAt=expiry===timeInput(source.expiresAt)?source.expiresAt:new Date(expiry).getTime();
      if(expiry&&(!Number.isSafeInteger(entry.expiresAt)||entry.expiresAt<=Date.now()))throw Error('Choose a future expiry or clear the date.');
      if(previous)Object.assign(entry,{sourceId:base.sourceId,expectedRevision:base.revision});
      if(answer)entry.answerTo={query,basis:answer.basis,questionId:answer.question.questionId};
      const started=performance.now(),result=await read('onboarding.preview',{entry});
      if(!result.review||!result.index?.sections?.length||!result.source?.sourceId||!result.source.revision||
         ['title','origin','scope','group','projectOnly','purpose','owner','expiresAt'].some(key=>result.source[key]!==entry[key])||
         previous&&result.source.sourceId!==base.sourceId)
        throw Error('Could not verify the preview. Check the current source.');
      const edit=()=>compose(previous,answer,{...entry,value});
      review(entry,result,previous,answer,edit,base?recover:edit,started);
    }
  }

  function review(entry,result,previous,answer,edit,recover,started){
    const {source,index,added,changed,removed,unchanged,excluded,conflicts}=result;
    const before=previous?.source;
    const old=new Map(previous?.index.sections.map(part=>[part.sectionId,part]));
    const facts=index.sections.flatMap(row=>row.facts);
    const {links,citation}=citations();
    const choices=index.sections.map(section=>{
      const prior=old.get(section.sectionId);
      old.delete(section.sectionId);
      const change=!prior?'New':prior.digest===section.digest?'Unchanged':'Changed';
      return '<article class="kn-card"><div class="kn-between"><strong>'+esc(sectionLabel(section))+'</strong>'+tag(change)+'</div>'+
        (prior&&change==='Changed'?'<details><summary>Previous version</summary>'+quote(prior.text)+'</details>':'')+
        (section.facts.length&&section.text!==section.facts.map(f=>f.quote).join('\n')?
          '<details><summary>Full section</summary>'+quote(section.text)+'</details>':section.facts.length?'':quote(section.text))+
        section.facts.map(f=>'<label class="kn-choice"><input type="checkbox" name="fact" value="'+esc(f.factId)+'">'+
          '<span><small>'+esc([f.kind,f.subject,'line '+f.line,before?.reviewedFactIds.includes(f.factId)?'reviewed previously':''].filter(Boolean).join(' · '))+
          '</small><span class="kn-quote">'+esc(f.quote)+'</span></span></label>').join('')+'</article>';
    }).join('');
    const labels=before?['title','origin','purpose','owner'].filter(key=>before[key]!==source[key]).map(key=>
      key+' from “'+(before[key]||'unknown')+'” to “'+(source[key]||'unknown')+'”'):[];
    render('add','<form class="kn-stack" data-form="save">'+
      heading(source.title,before?'Replacing version '+before.revision:answer?'New linked clarification':'New private source')+
      metadata(source)+(labels.length?warning('Changing '+labels.join(' · ')):'')+
      (before?warning('Replacing this version withdraws linked answers, including those in other projects.'+
        (Number.isSafeInteger(result.dependentAnswers)?' Linked answers in this view · '+result.dependentAnswers:'')):'')+
      (source.clarification?warning('A reviewed, unambiguous answer can supersede the linked statements. If you leave it unchecked, it stays pending.'):'')+
      '<div class="kn-row">'+tag(added+' new')+tag(changed+' changed')+tag(unchanged+' unchanged')+tag(removed+' removed')+'</div>'+
      (excluded?warning(excluded+' lines excluded from the index. Check for missing context, such as code, links or long lines.'):'')+
      (conflicts.length?'<div class="kn-list">'+warning('Sources disagree. Check the original wording. Selecting a statement cannot resolve a conflict.')+
        conflicts.map(f=>'<article class="kn-card">'+quote(f.quote)+
          (matches(f.citation,source)?'<small>In this preview · '+esc(sectionLabel(f.citation))+'</small>':links([f.citation]))+'</article>').join('')+'</div>':'')+
      (old.size?'<details><summary>Removed sections · '+old.size+'</summary>'+Array.from(old.values(),sectionText).join('')+'</details>':'')+
      '<div><h4>Review the source</h4><p>All displayed sections are searchable after saving. '+
      (facts.length?'Check only statements you reviewed. Unchecked statements stay pending, including those reviewed in a previous version.':
        'No labeled statements found. You can add a heading and a field such as Owner to propose one.')+'</p></div>'+
      '<div class="kn-list">'+choices+'</div>'+
      '<div class="kn-actions"><div class="kn-row">'+button('edit','Edit source')+'<small data-count></small><small>Review valid for up to 10 minutes</small></div>'+
      submit(before?'Replace source':answer?'Save clarification':'Save source')+'</div></form>',{edit,citation,save});
    dirty=true;
    const form=$('form');
    const selected=()=>Array.from(form.querySelectorAll('input[name=fact]:checked'),box=>box.value);
    function count(){$('[data-count]').textContent=facts.length?selected().length+' of '+facts.length+' reviewed':''}
    count();
    form.onchange=count;
    watch(result,recover,Date.now()+600000-(performance.now()-started));
    async function save(){
      if(performance.now()-started>=600000||entry.expiresAt<=Date.now())
        throw Error('This review expired. Edit the source and preview it again.');
      const reviewedFactIds=selected();
      if(reviewedFactIds.some(id=>!facts.some(f=>f.factId===id)))throw Error('Review the current statements again.');
      await write('add',async()=>{
        const saved=await read('onboarding.save',{entry,review:result.review,reviewedFactIds});
        if(!matches(saved,source))throw Error();
        return saved;
      },saved=>{
        render('library','<div class="kn-stack">'+heading(answer?'Clarification saved':'Source saved',
          source.title+' · v'+saved.revision+' · '+destination(source))+
          '<p>'+reviewedFactIds.length+' reviewed · '+(facts.length-reviewedFactIds.length)+' pending. Check the latest brief for open questions.</p>'+
          '<div class="kn-row">'+button('next',answer?'Return to questions':'Build first-task brief','kn-main')+
          button('open','View source')+button('more','Add another')+'</div></div>',
          {next:brief,open:()=>inspect(saved),more:()=>compose()});
      });
    }
  }

  // Consume each reviewed write once. A missing receipt is never a reason to
  // resubmit the same request, even if the view is still open.
  async function write(active,operation,done){
    release();
    inform('Saving… Closing this window will not cancel a submitted change.');
    dirty=false;
    try{
      const result=await operation();
      if(live())done(result);
    }catch(e){
      if(e?.accessLost||!live())return close();
      render(active,'<div class="kn-stack">'+heading('Check the saved state')+
        warning('The change could not be confirmed. Check '+(active==='brief'?'project playbooks':'the library')+
          ' before starting a new review. Nothing was retried.')+
        (e?.message?'<p>'+esc(e.message)+'</p>':'')+
        (active==='brief'?button('done','Close'):button('reload','Refresh library'))+'</div>',
        {reload:()=>library(),done:close});
    }
  }

  async function library(){
    const {sources,basis,validUntil}=await read('onboarding.list',{});
    render('library','<div class="kn-stack">'+heading('Source library',
      'Open a private copy to check the evidence, correct it or withdraw it. Search inside sources under First task.')+
      '<div class="kn-row"><label class="kn-grow">Find a source<input type="search" name="find" '+plain+
      ' placeholder="Title, group, owner or origin" value="'+esc(search)+'"></label>'+
      (projectName?'<label>Show<select name="filter">'+options({all:'All available sources',project:projectName,personal:'Personal library'},filter)+'</select></label>':'')+
      '</div><small data-results role="status"></small><div class="kn-list" data-sources></div>'+
      '<div class="kn-row">'+button('new','Add source','kn-main','','plus')+button('reload','Refresh')+
      (onTools?button('tools','Review tools','kn-link','','sliders'):'')+'</div></div>',
      {new:()=>compose(),inspect:i=>inspect(sources[i]),withdraw:i=>withdraw(sources[i],{snapshot:basis,validUntil}),reload:()=>library(),tools:()=>{close();onTools()}});
    function show(){
      search=$('[name=find]').value;
      filter=$('[name=filter]')?.value??'all';
      const term=search.trim().toLowerCase();
      const rows=sources.flatMap((s,i)=>{
        if(filter!=='all'&&s.projectOnly!==(filter==='project'))return [];
        if(![s.title,s.origin,s.owner,scopeLabel(s)].some(value=>value?.toLowerCase().includes(term)))return [];
        return ['<article class="kn-card"><div class="kn-between"><div class="kn-grow"><h4>'+esc(s.title)+'</h4>'+
          '<small>Version '+esc(s.revision)+' · '+esc(date(s.updatedAt))+' · '+s.reviewedFactIds.length+' of '+s.facts+
          ' reviewed</small></div>'+(s.clarification&&s.expired?
            button('withdraw','Withdraw…','kn-danger',i):button('inspect','Open','',i,'doc'))+'</div>'+metadata(s)+'</article>'];
      });
      $('[data-results]').textContent=rows.length?rows.length+' of '+sources.length+' sources':
        sources.length?'No matching sources. Try a different title or filter.':'Your library is empty. Add a note or a text file to get started.';
      $('[data-sources]').innerHTML=rows.join('');
    }
    $('[name=find]').oninput=show;
    if(projectName)$('[name=filter]').onchange=show;
    show();
    watch({snapshot:basis,validUntil});
  }
  function compareForm({comparison,source,index}){
    if(source.expired||!comparison?.choices?.length)return '';
    if(!comparison.enabled)return '<p>To compare search results, choose an embedding model in Settings.</p>';
    const choices=comparison.choices.map(({sectionId,line},i)=>{
      const heading=index.sections.find(s=>s.sectionId===sectionId)?.heading;
      return '<option value="'+i+'">'+esc('Line '+line+(heading?' · '+heading:''))+'</option>';
    });
    return '<details class="kn-card"><summary>Compare search on this source</summary>'+
      '<form data-form="compare" class="kn-stack"><p>Try a question you know the answer to. Your choice stays on this device. This exercise won’t change search results.</p>'+
      field('question','Question','',true,280)+'<label>Expected section<select name="expected" required>'+
      '<option value="">Select a section</option>'+choices.join('')+'</select></label>'+
      '<div>'+submit('Review comparison')+'</div></form></details>';
  }
  async function reviewComparison(record,form){
    const {source,comparison,index}=record;
    const query=form.elements.question.value.trim(),target=Number(form.elements.expected.value);
    const choice=comparison.choices[target];
    if(!query||!choice||form.elements.expected.value==='')throw Error('Enter a question and select a section.');
    const input={sourceId:source.sourceId,revision:source.revision,sectionId:choice.sectionId,query};
    const until=Date.now()+60_000;
    const review=await read('onboarding.compareReview',input);
    const expected=comparison.choices.map(({sectionId})=>{
      const section=index.sections.find(s=>s.sectionId===sectionId);
      return [section.heading,...section.facts.filter(f=>source.reviewedFactIds.includes(f.factId)).map(f=>f.quote)].filter(Boolean).join('\n');
    });
    const {route,sections}=review;
    if(review.version!==1||review.query!==query||review.target!==target||!review.previewId||review.snapshot!==record.snapshot||
      !route?.model||!route.destination||route.fallback||sections?.length!==expected.length||
      sections.some((s,i)=>s.text!==expected[i]||s.line!==comparison.choices[i].line||typeof s.sent!=='boolean'))
      throw Error('The selected source or model changed. Refresh the library and try again.');
    const back=()=>inspect(source);
    render('library','<div class="kn-stack">'+heading('Compare one question','The model receives your question and sections marked Send, which may include the expected passage. Your selection and line labels stay local.')+
      '<div class="kn-card"><strong>'+esc(route.model)+'</strong><p>'+esc(route.destination)+'</p>'+
      (route.pin?'<p>'+esc(JSON.stringify(route.pin))+'</p>':'')+'</div>'+quote(query)+
      sections.map((s,i)=>'<div>'+tag((s.sent?'Send':'Reuse locally')+' · line '+s.line+(target===i?' · expected':''))+quote(s.text)+'</div>').join('')+
      '<div class="kn-actions">'+button('back','Cancel')+button('measure','Compare once','kn-main')+'</div></div>',
      {back,measure:async()=>{
        actions.measure=undefined;
        $('[data-knowledge=measure]').disabled=true;
        const result=await read('onboarding.compare',{...input,previewId:review.previewId});
        if(result.snapshot!==record.snapshot||result.count!==sections.length||result.targetLine!==choice.line||
          result.changedSearch!==false)throw Error(staleNotice);
        const row=(name,value)=>'<p><strong>'+name+'</strong> · '+esc(value)+'</p>';
        const rank=r=>'Rank '+r.rank+' of '+result.count+(r.tied>1?' · '+r.tied+' tied':'');
        render('library','<div class="kn-stack">'+heading('How the expected section ranked',source.title+' · line '+choice.line)+
          quote(query)+'<div class="kn-card">'+row('Rig search',result.firstMatch===null?'No match':result.firstMatch?'First match':'Different first match')+
          row('Embedding similarity',rank(result.similarity))+row('Word overlap',rank(result.overlap))+'</div>'+
          '<p>Rig searched this source. The other two comparisons used the reviewed sections above. Reused '+result.reused+' locally. Search settings stayed unchanged.</p>'+
          '<div>'+button('back','Back to source')+'</div></div>',{back});
        watch(record);
      }});
    watch(record,undefined,until);
  }
  async function inspect(ref){
    const record=await sourceAt(ref),{source,index}=record;
    render('library','<div class="kn-stack">'+heading(source.title,'Version '+source.revision+' · Updated '+date(source.updatedAt))+
      metadata(source)+'<div class="kn-between"><div class="kn-row">'+button('back','Library','kn-link','','back')+
      button('replace','Replace source','kn-main')+'</div>'+button('withdraw','Withdraw…','kn-danger')+'</div>'+
      compareForm(record)+'<h4>Indexed text</h4><div class="kn-list">'+index.sections.map(part=>
        '<article class="kn-card"><strong>'+esc(sectionLabel(part))+'</strong>'+quote(part.text)+
        (part.facts.length?'<div class="kn-row">'+part.facts.map(f=>tag('Line '+f.line+' · '+
          (source.reviewedFactIds.includes(f.factId)?'Reviewed':'Pending'))).join('')+'</div>':'')+'</article>').join('')+
      '</div></div>',{back:()=>library(),replace:()=>compose(record),withdraw:()=>withdraw(source,record),compare:form=>reviewComparison(record,form)});
    watch(record);
  }
  function withdraw(source,view){
    render('library','<div class="kn-stack">'+heading('Withdraw this source?',source.title+' · v'+source.revision)+metadata(source)+
      warning('This removes the private source and all linked answers, including those in other projects. Separately saved playbooks remain independent copies.')+
      '<div class="kn-row">'+button('cancel','Keep source')+button('confirm','Withdraw source','kn-danger')+'</div></div>',
      {cancel:()=>source.clarification&&source.expired?library():inspect(source),confirm:()=>write('library',async()=>{
        const receipt=await read('onboarding.withdraw',{sourceId:source.sourceId,expectedRevision:source.revision});
        if(receipt?.withdrawn!==true||receipt.sourceId!==source.sourceId)throw Error();
      },()=>render('library','<div class="kn-stack">'+heading('Source withdrawn',source.title)+
        '<div>'+button('back','Return to library','kn-main')+'</div></div>',{back:()=>library()}))});
    watch(view);
  }

  async function reviewAdvisor(query,basis,purpose,view){
    const input={query,basis,purpose};
    const until=Date.now()+90000;
    const review=await read('onboarding.adviceReview',input);
    const reviewed=view.facts.filter(f=>f.state==='reviewed');
    const excerpts=purpose==='questions'?view.questions.map(q=>q.prompt):
      view.answerPassages?.map(({factId,text})=>{
        const fact=reviewed.find(f=>f.factId===factId&&f.reviewed);
        if(fact&&text===fact.quote)return text;
        const parts=/^ {0,3}#{1,6} +(.+?) *\n\n?([^\n]+)$/u.exec(text);
        if(!fact||!parts||parts[1]!==fact.subject||parts[1]!==fact.citation.heading||parts[2]!==fact.quote)
          throw Error('Review the source and search again before sending.');
        return text;
      })??reviewed.map(f=>f.quote);
    const expected=excerpts.filter(text=>text.trim()&&[...text].length<=400).slice(0,12);
    if(review.version!==1||review.question!==query||review.purpose!==purpose||!review.previewId||!review.instruction||
      !expected.length||review.passages?.length!==expected.length||
      review.passages.some((p,i)=>p.ordinal!==i+1||p.text!==expected[i]))
      throw Error('The proposed message changed. Refresh the brief and review again.');
    const destination=r=>esc(r.model+' · '+r.destination+(r.pin?' · '+JSON.stringify(r.pin):''));
    render('brief','<div class="kn-stack">'+heading('Review what Chat will see','One request for this task. The reply cannot edit knowledge or start work.')+
      '<div class="kn-card"><strong>'+destination(review)+'</strong>'+
      (review.fallback?'<p>Configured fallback · '+destination(review.fallback)+'</p>':'')+'</div>'+
      '<h4>Task</h4>'+quote(review.question)+review.passages.map(p=>'<div>p'+p.ordinal+quote(p.text)+'</div>').join('')+
      '<details><summary>Instructions</summary>'+quote(review.instruction)+'</details>'+
      '<div class="kn-actions">'+button('back','Cancel')+button('send','Send once','kn-main')+'</div></div>',
      {back:()=>brief(),send:async()=>{
        const {links,citation}=citations();
        actions.send=undefined;
        $('[data-knowledge=send]').disabled=true;
        const response=await read('onboarding.advice',{...input,previewId:review.previewId});
        const rows=response.questions??(response.text?[response]:[]);
        render('brief','<div class="kn-stack">'+heading(purpose==='questions'?'Questions to ask first':'Answer from Chat',
          response.model+(response.usedFallback?' · configured fallback':'')+' · Review the cited statements before relying on this reply.')+
          (rows.length?rows.map(r=>'<article class="kn-card">'+quote(r.text)+links(r.citations)+'</article>').join(''):
            '<p>The reviewed evidence did not support a response.</p>')+
          '<div>'+button('back','Return to brief')+'</div></div>',{citation,back:()=>brief()});
        watch(view);
      }});
    watch(view,undefined,until);
  }

  async function brief(input=query){
    const topic=(typeof input==='string'?input:query).trim();
    const searchForm=heading('First-task brief',projectName?projectName+' and your personal library':'Your personal library')+
      '<form class="kn-row kn-search" data-form="find"><label class="kn-grow">Task or topic'+
      '<input type="search" name="topic" value="'+esc(topic)+'" maxlength="400" '+plain+' placeholder="Leave empty for an overview"></label>'+
      submit('Search knowledge')+'</form>';
    const find=form=>brief(form.elements.topic.value);
    let result;
    try{result=await read('onboarding.brief',{query:topic})}
    catch(e){
      if(live()&&!e?.accessLost)render('brief','<div class="kn-stack">'+searchForm+'</div>',{find});
      throw e;
    }
    if(result?.version!==1||!result.basis)throw Error('Reopen the current task to refresh its sources.');
    query=topic;
    const {basis,hits,facts,questions,brief:points,playbook,omitted}=result;
    const skipped=new Set();
    const {links,citation}=citations();
    const states={reviewed:'Reviewed',pending:'Pending review',conflict:'Conflict',unknown:'Unknown',superseded:'Superseded'};
    const counts=(kind,rows)=>rows.length+(omitted?.[kind]?' shown · '+omitted[kind]+' omitted':'');
    render('brief','<div class="kn-stack">'+searchForm+
      '<div class="kn-stack" data-brief><p>Private results as of '+esc(date(Date.now()))+'. Search again after source changes.</p>'+
      (points.length?'<div class="kn-card">'+points.map(point=>'<div>'+quote(point.text)+links(point.citations)+'</div>').join('')+'</div>':
        '<p>No supported brief yet. Check the matching passages or add a source with labeled statements.</p>')+
      (result.advisor&&topic&&topic.length<=300?'<div class="kn-row">'+
        (result.answerPassages?.length===0?'<small>Chat needs a reviewed statement naming its subject or a field directly under a matching heading.</small>':
          facts.some(f=>f.state==='reviewed')?button('chat','Ask Chat about reviewed facts'):'')+
        (questions.length?button('prioritize','Prioritize questions with Chat')+
          '<small data-ranking-paused role="status" hidden>Restore all skipped questions or search again before ranking with Chat.</small>':'')+'</div>':'')+
      (playbook?'<div class="kn-between"><small>Review '+playbook.steps.length+' draft steps for this work.</small>'+
        button('playbook','Edit playbook','kn-main','','list')+'</div>':'')+
      (questions.length?'<div class="kn-list"><h4>Questions · '+counts('questions',questions)+'</h4>'+
        '<p>Skipping is temporary. Your answer becomes a linked source only after review. Rig contacts nobody.</p>'+
        questions.map((q,i)=>'<article class="kn-card" data-question="'+i+'"><strong>'+esc(q.prompt)+'</strong>'+
          '<div data-answer><p>'+esc(q.owner?'Check with '+q.owner:'Owner unknown')+'</p>'+links(q.citations)+'</div>'+
          '<div class="kn-row">'+button('answer','Answer','',i)+button('skip','Skip for now','kn-link',i)+'</div></article>').join('')+'</div>':'')+
      (facts.length?'<details open><summary>Statements · '+counts('facts',facts)+'</summary><div class="kn-list">'+facts.map(f=>
        '<article class="kn-card"><div class="kn-row">'+tag(states[f.state]??'Unverified')+
        '<small>'+esc([f.subject,f.field,scopeLabel(f.citation)].filter(Boolean).join(' · '))+'</small></div>'+
        quote(f.quote)+links([f.citation])+'</article>').join('')+'</div></details>':'')+
      (hits.length?'<details'+(!facts.length?' open':'')+'><summary>Matching passages · '+counts('hits',hits)+'</summary>'+
        '<div class="kn-list">'+hits.map(hit=>'<article class="kn-card"><small>'+esc(hit.reason)+'</small>'+quote(hit.excerpt)+
        links([hit.citation])+'</article>').join('')+'</div></details>':'<p>No matching passages. Try another topic or leave the search empty for an overview.</p>')+
      '</div></div>',{
        find,citation,chat:()=>reviewAdvisor(topic,basis,'answer',result),
        prioritize:()=>{if(!skipped.size)return reviewAdvisor(topic,basis,'questions',result)},
        playbook:()=>editPlaybook(playbook,basis,hits.length>0,result),
        skip:(i,target)=>{
          const card=$('[data-question="'+i+'"]'),answer=card.querySelector('[data-answer]');
          if(skipped.has(i))skipped.delete(i);else skipped.add(i);
          answer.hidden=skipped.has(i);
          card.querySelector('[data-knowledge=answer]').hidden=answer.hidden;
          target.textContent=answer.hidden?'Restore question':'Skip for now';
          const rank=$('[data-knowledge=prioritize]');
          if(rank){
            rank.disabled=skipped.size>0;
            $('[data-ranking-paused]').hidden=!rank.disabled;
          }
        },
        answer:async i=>{
          if(skipped.has(i))return;
          const question=questions[i],{sources,basis:latest}=await read('onboarding.list',{});
          if(result.snapshot!==latest)return lease?.expire();
          const parents=question.citations.map(ref=>sources.find(row=>matches(row,ref)));
          const first=parents[0];
          if(!first||parents.some(s=>!s||s.expired))throw Error('A source changed. Search again before answering.');
          if(parents.some(s=>s.scope!==first.scope||s.group!==first.group||s.purpose!==first.purpose))
            throw Error('These sources have different scopes, groups or purposes. Check with their owners and correct each source separately.');
          const source={...first,projectOnly:parents.some(s=>s.projectOnly),owner:question.owner};
          compose(null,{source,parents:[...new Set(parents)],question,basis,view:result});
        }
      });
    const topicInput=$('[name=topic]');
    topicInput.oninput=()=>{$('[data-brief]').hidden=topicInput.value.trim()!==topic};
    watch(result);
  }

  function editPlaybook(definition,basis,hasEvidence,view){
    const {steps}=definition;
    const canSave=savePlaybook&&hasEvidence;
    render('brief','<form class="kn-stack" data-form="save">'+heading('Draft playbook',
      'A saved template is a separate private copy. It won’t update when sources change. Saving never starts a run or executes instructions.')+
      field('name','Template title',definition.name,true,80)+
      steps.map((step,i)=>'<section class="kn-card"><div class="kn-between"><strong>Step '+(i+1)+'</strong>'+
        '<div class="kn-row">'+tag(step.required?'Required':'Optional')+tag(step.evidence==='goal'?'Verified goal':'Review note')+
        (step.after.length?tag('After step '+step.after.map(id=>steps.findIndex(s=>s.id===id)+1).join(', ')):'')+'</div></div>'+
        field('label'+i,'Label',step.label,true,80)+
        '<label>Prompt<textarea name="prompt'+i+'" rows="2" maxlength="500" required '+plain+'>'+esc(step.prompt)+'</textarea></label></section>').join('')+
      (!hasEvidence?'<p>Search for matching evidence before saving a template.</p>':
        !savePlaybook?'<p>Open a private project task to save a template. You can still edit this draft here.</p>':
        '<label class="kn-choice"><input type="checkbox" name="reviewed" required>I reviewed these instructions for '+esc(projectName)+'.</label>')+
      '<div class="kn-actions">'+button('back','Back to brief')+(canSave?submit('Save private template'):'')+'</div></form>',
      {back:()=>canLeave()&&brief(),save:form=>{
        if(!canSave||!form.elements.reviewed.checked)return;
        const edited={version:1,name:form.elements.namedItem('name').value.trim(),steps:steps.map((step,i)=>({...step,
          label:form.elements['label'+i].value.trim(),prompt:form.elements['prompt'+i].value.trim()}))};
        if(!edited.name||edited.steps.some(step=>!step.label||!step.prompt))throw Error('Complete the template title, labels and prompts.');
        return write('brief',async()=>{
          const receipt=await savePlaybook({query,basis,definition:edited});
          if(!receipt?.templateId||!receipt.revision)throw Error();
          return receipt;
        },receipt=>render('brief','<div class="kn-stack">'+heading('Template saved',edited.name+' · v'+receipt.revision)+
          '<p>Open Playbooks to start a run when you’re ready. This copy is independent of your sources.</p>'+
          '<div>'+button('back','Back to brief')+'</div></div>',{back:()=>brief()}));
      }});
    const form=$('form');
    form.oninput=e=>{
      if(e.target.name!=='reviewed'){
        dirty=true;
        if(canSave)form.elements.reviewed.checked=false;
      }
    };
    watch(view,()=>keepEdits(Array.from(form.querySelectorAll('input[type=text],input[name],textarea'))
      .filter(field=>field.name!=='reviewed'&&field.value!==field.defaultValue).map(field=>field.value)));
  }

  if(!current())return close;
  document.addEventListener('visibilitychange',visibility);
  compose();
  document.body.append(dialog);
  dialog.showModal();
  focus.focus();
  focus=undefined;
  return close;
}
