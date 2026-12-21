import {updateBytes} from './files.js';

function typeFindings(check,{esc,btn}){
  if(!check)return '';
  return `<article class="ad-card" data-change-types><h4>${esc(check.compiler)} · ${esc(check.status)}</h4>
    <p>${esc(check.summary)}</p>
    ${check.status!=='unavailable'?`<p>Errors before ${esc(check.baselineCount)} · Proposed ${esc(check.candidateCount)}</p>`:''}
    <p>Type checked ${esc(check.typedFiles)} · Parsing only ${esc(check.syntaxOnlyFiles)}
      · Missing references ${esc(check.missingDependencies)} · Removed references ${esc(check.droppedDependencies)}</p>
    <small>Selected files only. Excludes project settings and external dependencies. No code or tests ran.</small>
    ${check.findings.length?`<ol>${check.findings.map(f=>`<li><strong>${esc(f.status)} · TS${esc(f.code)}</strong>
      <p class="ad-wrap">${esc(f.name)} · ${esc(f.line)}:${esc(f.column)} · ${esc(f.message)}</p></li>`).join('')}</ol>`:''}
    ${check.truncated?'<small>Only the first 24 findings are shown.</small>':''}
    ${check.repair?btn('change-type-repair','Review type repair'):''}</article>`;
}

function designPicker({designList,document},{btn,select,esc}){
  if(!designList)return `<div class="ad-actions">${btn('change-design-list','Add design context')}<small>Optional · saved documents in this task</small></div>`;
  if(!document){
    const choices=designList.documents.map(d=>[d.documentId,d.title+' · revision '+d.revision]);
    return `<section class="ad-card ad-fields">
      ${choices.length?select('designDocumentId','Saved design',[['','Choose a document'],...choices]):'<p>No saved documents are available for this task.</p>'}
      ${designList.truncated?`<small>Showing the ${choices.length} most recent available documents.</small>`:''}
      <div class="ad-actions">${choices.length?btn('change-design-read','Choose passages'):''}${btn('change-design-clear','Cancel design selection')}</div></section>`;
  }
  const {sections,omittedBlocks,omittedThreads}=document;
  return `<section class="ad-card ad-fields">
    <div class="ad-row"><h4 class="ad-wrap">${esc(document.title)} · revision ${esc(document.revision)}</h4>
      ${btn('change-design-clear','Remove design')}</div>
    ${sections.length?`<small>Choose 1–8 passages. To include a discussion, check it and its passage. You can include up to 4 discussions.</small>
      <fieldset class="ad-checklist"><legend>Passages and discussions</legend>
      ${sections.map((section,i)=>`<label><input type="checkbox" name="designBlockIds" value="${esc(section.id)}">
        <span class="ad-wrap"><strong>Passage ${i+1} · ${esc(section.kind)}</strong><br>${esc(section.text)}</span></label>
        ${section.threads.map(thread=>`<label class="ad-note"><input type="checkbox" name="designThreadIds" value="${esc(thread.threadId)}">
          <span><strong>Discussion on passage ${i+1}</strong>${thread.quote?' · “'+esc(thread.quote)+'”':''}
          ${thread.messages.map(message=>`<small class="ad-wrap">${esc(message)}</small>`).join('')}</span></label>`).join('')}`).join('')}
      </fieldset>`:'<p>No passages are available. Remove this design to continue.</p>'}
    ${omittedBlocks||omittedThreads?`<small class="ad-caution">Omitted passages · ${esc(omittedBlocks)} &nbsp; Omitted discussions · ${esc(omittedThreads)}</small>`:''}
  </section>`;
}

function designSelection(document,form){
  if(!document){
    if(form.get('designDocumentId'))throw Error('Choose passages or cancel design selection before opening files.');
    return;
  }
  const blockIds=form.getAll('designBlockIds'),threadIds=form.getAll('designThreadIds');
  if(!blockIds.length||blockIds.length>8)throw Error('Choose 1–8 passages or remove the design.');
  if(threadIds.length>4)throw Error('Choose up to 4 discussions.');
  const sections=document.sections.filter(section=>blockIds.includes(section.id));
  const threads=sections.flatMap(section=>section.threads).filter(thread=>threadIds.includes(thread.threadId))
    .map(({threadId,revision})=>({threadId,revision}));
  if(sections.length!==blockIds.length||threads.length!==threadIds.length)
    throw Error('Select the passage for every included discussion.');
  return {version:1,documentId:document.documentId,revision:document.revision,blockIds,threads};
}

function sameDesign(selection,design){
  if(!selection)return !design;
  const actual=design?.selection;
  return actual?.version===1&&actual.documentId===selection.documentId&&actual.revision===selection.revision&&
    design.revision===selection.revision&&design.pin&&design.text&&
    actual.blockIds?.length===selection.blockIds.length&&selection.blockIds.every((id,i)=>actual.blockIds[i]===id)&&
    actual.threads?.length===selection.threads.length&&selection.threads.every(({threadId,revision},i)=>
      actual.threads[i]?.threadId===threadId&&actual.threads[i].revision===revision);
}

function changeContext({opened,input},{esc}){
  const {requirement,design}=opened;
  return `${requirement?`<details open><summary>${esc(requirement.name)}</summary><pre class="ad-patch">${esc(requirement.text)}</pre></details>`:''}
    ${design?`<details open data-change-design><summary class="ad-wrap">Design · ${esc(design.title)} · revision ${esc(design.revision)}</summary>
      <pre class="ad-patch" tabindex="0">${esc(design.text)}</pre></details>`:''}
    ${input.instruction?`<p>${esc(input.instruction)}</p>`:''}`;
}

const same=(left,right)=>JSON.stringify(left)===JSON.stringify(right);
const sourceLines=text=>text.match(/[^\n]*\n|[^\n]+$/g)??[''];
const lineLabel=range=>range.startLine===range.endLine?'line '+range.startLine:'lines '+range.startLine+'–'+range.endLine;
const moved=()=>Error('The files, selected lines or supporting material changed. Reopen the selection.');

// A line includes its terminator. Reuse only the saved boundaries after a
// proposal, since the replacement can span a different number of lines.
function parts(opened,index,text){
  const file=opened.files[index],range=opened.focus.ranges[index];
  const lines=sourceLines(file.text);
  const prefix=lines.slice(0,range.startLine-1).join('');
  const suffix=lines.slice(range.endLine).join('');
  const end=text.length-suffix.length;
  if(range.fileId!==file.fileId||range.endLine>lines.length||end<prefix.length||
    !text.startsWith(prefix)||!text.endsWith(suffix))throw moved();
  const fragment=text.slice(prefix.length,end),original=lines.slice(range.startLine-1,range.endLine).join('');
  if(fragment!==original&&(!fragment.trim()||original&&fragment.endsWith('\n')!==original.endsWith('\n')))throw moved();
  return {prefix,fragment,suffix};
}

function editorEdits({opened,edits},form){
  return edits.map(({fileId,text},i)=>{
    const value=form?.get('slot'+i);
    if(typeof value!=='string')throw moved();
    if(!opened.focus)return {fileId,text:updateBytes(text,value)};
    const {prefix,suffix}=parts(opened,i,text);
    const ending=opened.files[i].text.includes('\r\n')?'\r\n':'\n';
    return {fileId,text:prefix+value.replace(/\r\n?|\n/g,ending)+suffix};
  });
}

function requireUnedited(change,form){
  const edits=editorEdits(change,form);
  if(edits.some((edit,i)=>edit.text!==change.opened.files[i].text))
    throw Error('Review your edits first or restore the opened text before choosing lines or requesting a suggestion.');
  // If the user restored the opened text after a proposal, cancellation
  // should keep the restored text, not revive the discarded proposal.
  change.edits=edits;
}

function verifyOpened(input,opened,prior){
  if(opened.version!==1||!opened.basis||!same(opened.focus,input.focus)||!sameDesign(input.design,opened.design)||
    opened.requirement?.fileId!==input.requirementFileId||!Array.isArray(opened.files)||opened.files.length!==input.fileIds.length||
    opened.files.some((file,i)=>file.fileId!==input.fileIds[i]||typeof file.text!=='string')||
    prior&&(!same(opened.files,prior.files)||!same(opened.requirement,prior.requirement)||!same(opened.design,prior.design)))throw moved();
  const request=opened.modelRequest;
  if(!request)return;
  if(request.format!==(input.focus?'regions-v1':'coordinated-v1'))throw moved();
  if(!input.focus)return;
  // Compare the actual outbound context with local slices before offering
  // review. No adjacent lines or identifying snapshot metadata may appear.
  const {targets}=JSON.parse(request.context);
  const requirement=opened.design?[opened.requirement?.text,opened.design.text].filter(Boolean).join('\n\n'):opened.requirement?.text;
  const expected=opened.files.map(({kind,text},i)=>{
    const language=targets?.[i]?.language;
    if(typeof language!=='string'||!/^[a-z]{1,12}$/.test(language))throw moved();
    return {slot:i+1,kind,language,text:parts(opened,i,text).fragment};
  });
  if(request.context!==JSON.stringify({requirement,targets:expected})||
    input.instruction&&input.instruction!==request.text)throw moved();
}

function linePicker(opened,{esc,btn,field,submit}){
  return `<form data-ad-form="change-focus-open" class="ad-section ad-fields">
    <h3>Choose lines</h3>
    <p>Choose the first and last lines to edit in each saved file. Both are included. Nothing is sent to Code until you review and confirm.</p>
    ${opened.files.map((file,i)=>{
      const lines=sourceLines(file.text),range=opened.focus?.ranges[i];
      const width=String(lines.length).length;
      const numbered=lines.map((line,j)=>String(j+1).padStart(width)+'  '+line.replace(/\r?\n$/,'')).join('\n');
      const bounds=`type="number" min="1" max="${lines.length}" step="1" required`;
      return `<fieldset class="ad-card"><legend class="ad-wrap">${esc(file.name)}</legend>
        ${file.text?`<pre class="ad-patch" tabindex="0">${esc(numbered)}</pre>`:'<small>Empty file · use line 1 to start writing.</small>'}
        <div class="ad-form-grid">${field('startLine'+i,'First line',range?.startLine??1,bounds)}
          ${field('endLine'+i,'Last line',range?.endLine??1,bounds)}</div></fieldset>`;
    }).join('')}
    <div class="ad-actions">${submit('Open selected lines')}${btn('change-focus-cancel','Cancel line selection')}</div></form>`;
}

function readFocus(opened,form){
  const ranges=opened.files.map(({fileId,text,name},i)=>{
    const start=form.get('startLine'+i),end=form.get('endLine'+i),count=sourceLines(text).length;
    if(!/^[1-9]\d*$/.test(start)||!/^[1-9]\d*$/.test(end)||Number(start)>Number(end)||Number(end)>count)
      throw Error('Choose a valid range between 1 and '+count+' for '+name+'.');
    return {fileId,startLine:Number(start),endLine:Number(end)};
  });
  return {version:1,ranges};
}

const savesDraft=file=>!!file.diff||file.designRefresh===true||file.requirementRefresh===true;

// Pin only the eligible draft versions in this response. A refresh after a
// coordinated save can already include a newer edit from another window.
export function deliveryChoices(s,listing,taskRevision,saved){
  const {files,deliveryDraftPins:offer}=listing;
  s.files=files;
  s.selectedChanges=s.selectionWarning=s.draftPins=undefined;
  if(!offer){
    s.selectionWarning='Update the local daemon to prepare a bundle from exact draft revisions.';
    return;
  }
  const eligible=files.filter(f=>f.hasDraft&&f.changed&&!f.conflict&&['source','test','contract','ci'].includes(f.kind));
  const pins=new Map();
  const invalid=()=>{s.selectionWarning='The task or draft list could not be verified. Reopen the task to refresh the selection.';};
  if(offer.version!==1||typeof taskRevision!=='string'||!taskRevision||offer.taskRevision!==taskRevision||
     !Array.isArray(offer.files)||offer.files.length!==eligible.length)return invalid();
  for(const row of offer.files){
    const {fileId,pin}=row??{};
    if(typeof fileId!=='string'||!fileId||pins.has(fileId)||typeof pin!=='string'||!/^[a-f0-9]{64}$/.test(pin))return invalid();
    pins.set(fileId,pin);
  }
  if(eligible.some(f=>!pins.has(f.fileId)))return invalid();
  s.draftPins=pins;
  if(!saved)return;
  if(saved.some(row=>!eligible.some(f=>f.fileId===row.fileId&&f.draftRevision===row.revision&&
    s.change.opened.files.some(before=>before.fileId===f.fileId&&before.revision===f.revision&&before.baseDigest===f.baseDigest)))){
    s.selectionWarning='The drafts available for delivery differ from your save. Check the current files and choose each draft again.';
  }else s.selectedChanges=saved.map(row=>row.fileId);
}

export function changeView(s,t){
  const {esc,btn,select,area,submit,lineList}=t;
  const {opened,edits,route,preview,uncertain}=s.change;
  const cancel=btn('change-close','Back to deliveries');
  if(!opened){
    const draft=s.change.draft??{};
    const ready=s.files.filter(f=>!f.conflict);
    const files=ready.filter(f=>['source','test','contract'].includes(f.kind));
    const requirements=ready.filter(f=>!f.hasDraft&&['ticket','decision'].includes(f.kind));
    return `<form data-ad-form="change-open" class="ad-section ad-fields">
      <h3>Coordinate file changes</h3>
      <p>Choose up to six saved snapshots. Review their changes together before saving private drafts.</p>
      <fieldset class="ad-checklist"><legend>Implementation files</legend>
      ${files.map(f=>`<label><input type="checkbox" name="fileIds" value="${esc(f.fileId)}" ${draft.fileIds?.includes(f.fileId)?'checked':''}>
        <span>${esc(f.name)} · ${esc(f.kind)}${f.hasDraft?' · draft':''}</span></label>`).join('')||'<p>Import source, test or contract files in Files first.</p>'}</fieldset>
      ${select('requirementFileId','Requirement',[['','No requirement added to this request'],...requirements.map(f=>[f.fileId,f.name])],draft.requirementFileId)}
      ${designPicker(s.change,t)}
      ${area('instruction','Optional change request','\n'+(draft.instruction??''),'maxlength="400"')}
      <div class="ad-actions">${files.length?submit('Open files'):''}${cancel}</div></form>`;
  }
  if(s.change.picking)return linePicker(opened,t);
  const focus=opened.focus;
  if(route)return `<article class="ad-card ad-fields"><h3>Send these contents to ${esc(route.destination)}?</h3>
    ${focus?`<p class="ad-note">Code receives the following instruction, selected lines, language hints and any selected requirement or design. File labels stay local.</p>
      ${lineList(opened.files.map((file,i)=>'Slot '+(i+1)+' · '+file.name+' · '+lineLabel(focus.ranges[i])))}`:
      '<p>The Code model receives the following instruction and selected text. Review for private data.</p>'}
    <pre class="ad-patch" tabindex="0">${esc(route.request.text)}</pre><pre class="ad-patch" tabindex="0">${esc(route.request.context)}</pre>
    <div class="ad-actions">${btn('change-send','Send to Code model',{primary:true})}${btn('change-cancel-request',route.repairKey?'Return to review':'Return to files')}</div></article>`;
  if(preview){
    const blocked=preview.files.some(f=>savesDraft(f)&&f.checks.issues.length);
    return `<section class="ad-section"><h3>Review coordinated change</h3>
      <p>Compare each diff with the requested change before saving private drafts. Static checks do not test behavior.</p>
      ${preview.usedFallback?'<p>The configured fallback Code model returned this proposal.</p>':''}
      ${changeContext(s.change,t)}
      ${preview.files.map((f,i)=>`<article class="ad-card"><h4>${esc(f.name)}${focus?' · '+lineLabel(focus.ranges[i]):''}</h4>
        ${f.designRefresh||f.requirementRefresh?`<p class="ad-note" data-design-refresh>Saving refreshes the ${f.designRefresh&&f.requirementRefresh?'design and requirement links':f.designRefresh?'design link':'requirement link'} and creates a new draft revision without changing the text.</p>`:
          `<pre class="ad-patch" tabindex="0">${esc(f.diff||'Unchanged')}</pre>`}
        ${savesDraft(f)?`<p>${esc(f.checks.summary)}</p>${lineList(f.checks.issues)}`:''}</article>`).join('')}
      ${!uncertain?typeFindings(preview.typeCheck,t):''}
      ${uncertain?'<p>Check the saved drafts in Files before starting another change. The save was not retried.</p>':''}
      <div class="ad-actions">${uncertain?'':(blocked?'':btn('change-save','Save private drafts',{primary:true}))+btn('change-edit','Edit again')}${cancel}</div></section>`;
  }
  return `<form data-ad-form="change-preview" class="ad-section ad-fields"><h3>Coordinate file changes</h3>
    ${changeContext(s.change,t)}
    <div class="ad-actions">${btn('change-focus',focus?'Choose different lines…':'Choose lines…')}
      ${focus?btn('change-unfocus','Return to whole files'):'<small>For larger files, limit the change to one range per file.</small>'}</div>
    ${focus?'<p class="ad-note">Only the selected lines are editable. Preserve the final newline of each selection. Review the full-file diff before saving.</p>':''}
    ${opened.files.map((file,i)=>`<label>${esc(file.name)}${focus?' · '+lineLabel(focus.ranges[i]):''}
      <textarea name="slot${i}" rows="9" maxlength="64000" spellcheck="false">
${esc(focus?parts(opened,i,edits[i].text).fragment:edits[i].text)}</textarea></label>`).join('')}
    <div class="ad-actions">${submit('Review changes')}
    ${opened.modelRequest?btn('change-model','Review Code model request'):'<small>Manual editing only. Model drafting requires a short, eligible request and file selection.</small>'}
    ${cancel}</div></form>`;
}

export async function changeAction(s,action,form,call,binding){
  const change=s.change;
  const draft=()=>({fileIds:form.getAll('fileIds'),requirementFileId:form.get('requirementFileId'),instruction:form.get('instruction')});
  switch(action){
    case 'change-start':
      s.files=(await call('file.list')).files;s.change={};return;
    case 'change-close':s.change=undefined;return;
    case 'change-design-list':{
      const designList=await call('delivery.designList',{});
      if(designList.version!==1)throw Error('The saved document list is unavailable.');
      s.change={draft:draft(),designList};return;
    }
    case 'change-design-read':{
      const selected=change.designList.documents.find(d=>d.documentId===form.get('designDocumentId'));
      if(!selected)throw Error('Choose a saved document first.');
      const document=await call('delivery.designRead',{documentId:selected.documentId,documentRevision:selected.revision});
      if(document.version!==1||document.documentId!==selected.documentId||document.revision!==selected.revision)
        throw Error('The design changed. Cancel design selection and reopen the list.');
      s.change={...change,draft:draft(),document};return;
    }
    case 'change-design-clear':s.change={draft:draft()};return;
    case 'change-open':{
      const {fileIds,requirementFileId,instruction}=draft();
      const input={expectedTaskRevision:binding.taskRevision,fileIds,requirementFileId:requirementFileId||undefined,
        instruction:instruction.trim()||undefined};
      const design=designSelection(change.document,form);
      if(design)input.design=design;
      const opened=await call('delivery.changeOpen',input);
      verifyOpened(input,opened);
      s.change={input,opened,edits:opened.files.map(({fileId,text})=>({fileId,text}))};return;
    }
    case 'change-focus':{
      requireUnedited(change,form);
      if(change.opened.files.some(({text})=>/\r(?!\n)|[\u0085\u2028\u2029]/u.test(text)||text.includes('\r')&&/(?:^|[^\r])\n/.test(text)))
        throw Error('Use whole-file editing for mixed or unsupported line endings.');
      change.picking=true;return;
    }
    case 'change-focus-cancel':change.picking=false;return;
    case 'change-focus-open':case 'change-unfocus':{
      const input={...change.input};
      if(action==='change-focus-open'){
        if(!change.picking)throw moved();
        input.focus=readFocus(change.opened,form);
      }else{
        requireUnedited(change,form);
        delete input.focus;
      }
      const opened=await call('delivery.changeOpen',input);
      verifyOpened(input,opened,change.opened);
      s.change={input,opened,edits:opened.files.map(({fileId,text})=>({fileId,text}))};return;
    }
    case 'change-edit':change.preview=change.route=undefined;return;
    case 'change-cancel-request':change.route=undefined;return;
    case 'change-type-repair':case 'change-model':{
      const repair=action==='change-type-repair'?change.preview?.typeCheck?.repair:undefined;
      if(action==='change-type-repair'&&(!repair?.key||change.uncertain||change.input.focus))throw Error('Review this change again first.');
      const request=repair?.request??change.opened.modelRequest;
      if(request?.format!==(change.input.focus?'regions-v1':'coordinated-v1'))throw moved();
      if(!repair)requireUnedited(change,form);
      const status=await binding.providerCall('provider-status');
      if(!status.code||!status.codeDestination||!status.revision)throw Error('Connect a Code model in Settings first.');
      const grant=await call('delivery.changeOpen',{...change.input,repairKey:repair?.key,routeRevision:status.revision});
      verifyOpened(change.input,grant,change.opened);
      if(!grant.sendKey||grant.basis!==change.opened.basis||!same(grant.modelRequest,request))
        throw Error('The selected contents changed. Reopen and review the request.');
      change.route={revision:status.revision,destination:status.codeDestination,request,repairKey:repair?.key,sendKey:grant.sendKey};return;
    }
    case 'change-preview':case 'change-send':{
      const {input,opened,route}=change;
      const request={...input,basis:opened.basis};
      let preview;
      if(action==='change-send'){
        change.route=undefined;
        if(route?.repairKey)request.repairKey=route.repairKey;
        const active=()=>route&&!document.hidden&&document.hasFocus()&&binding.current();
        const guard=async()=>{
          if(!active())throw Error('Review a fresh request.');
          const state=await binding.providerCall('provider-status');
          const current=await call('delivery.changeOpen',{...input,repairKey:route.repairKey});
          verifyOpened(input,current,opened);
          if(!active()||!state.code||state.codeDestination!==route.destination||state.revision!==route.revision||
             current.basis!==opened.basis||!same(current.modelRequest,route.request))
            throw Error('Files, design or Code route changed. Reopen and review the request.');
        };
        await guard();
        if(route.repairKey)delete change.preview.typeCheck.repair;
        preview=await call('delivery.changeSuggest',{...request,routeRevision:route.revision,sendKey:route.sendKey});
        if(!active())throw Error('Review a fresh request.');
      }else{
        request.edits=editorEdits(change,form);
        preview=await call('delivery.changePreview',request);
      }
      if(preview.version!==1||preview.basis!==opened.basis||!preview.previewDigest||!same(preview.focus,input.focus)||
        input.focus&&preview.typeCheck?.repair||preview.files.length!==opened.files.length||
        preview.files.some((file,i)=>file.fileId!==opened.files[i].fileId||file.name!==opened.files[i].name||
          file.checks?.version!==1||file.checks.executed!==false||typeof file.text!=='string'||
          file.designRefresh===true&&(!opened.design||file.diff||file.text!==opened.files[i].text)||
          file.requirementRefresh===true&&(!opened.requirement||file.diff||file.text!==opened.files[i].text)||
          request.edits&&request.edits[i].text!==file.text))throw Error('The preview differs from the opened files. Reopen the selection.');
      if(input.focus)preview.files.forEach((file,i)=>parts(opened,i,file.text));
      change.edits=preview.files.map(({fileId,text})=>({fileId,text}));
      change.preview=preview;return;
    }
    case 'change-save':{
      if(change.uncertain||!change.preview||!same(change.preview.focus,change.input.focus))
        throw Error('Review the current drafts in Files.');
      change.uncertain=true;
      const saved=await call('delivery.changeSave',{...change.input,basis:change.opened.basis,edits:change.edits,
        previewDigest:change.preview.previewDigest});
      const expected=change.preview.files.filter(savesDraft);
      if(saved.status!=='saved'||expected.length!==saved.files.length||!expected.every(f=>saved.files.some(row=>row.fileId===f.fileId)))
        throw Error('The draft save could not be confirmed.');
      deliveryChoices(s,await call('file.list'),binding.taskRevision,saved.files);
      s.change=s.delivery=undefined;s.deliveryEdit=true;return;
    }
  }
}

export const testReportFormats={node:'Node TAP',go:'go test -json',python:'pytest-json-report',swift:'JUnit XML',jvm:'JUnit XML'};
export function tapView(s,t){
  const {btn,submit,field,area,select,esc,json}=t;
  const cancel=btn('tap-close','Back to evidence');
  const {preview}=s.tap;
  const {toolchain}=s.manifest.policy;
  const format=testReportFormats[toolchain];
  const xmlOnly=['swift','jvm'].includes(toolchain);
  const hint=xmlOnly?'':toolchain==='go'?'Include every package from start to finish. Each test, subtest and repeat counts separately. An empty package counts as one skipped result.':
    toolchain==='python'?'Include all collected tests and their stages. Expected failures and unexpected passes count as skipped.':
    'Use flat Node TAP v13 with numbered results, the trailing plan and totals.';
  if(preview){
    const {report,summary}=preview;
    return `<article class="ad-card ad-fields"><h3>${esc(report.stage)} · ${esc(summary.outcome)}</h3>
      <p>${summary.passed} passed · ${summary.failed} failed · ${summary.skipped} skipped or pending</p>
      <p>Review the supplied receipt. Rig saves only the record below in your private project Files. It is available to your other tasks in this project.</p>
      <pre class="ad-patch" tabindex="0">${esc(json(report))}</pre>
      <div class="ad-actions">${btn('tap-save','Save check receipt',{primary:true})}${cancel}</div></article>`;
  }
  const checks=s.checkReport.reportTargets.filter(row=>row.deliveryId===s.delivery.deliveryId)
    .flatMap(row=>row.checks.filter(id=>!['build','typecheck'].includes(id)).map(id=>[row.stage+'/'+id,row.stage+' · '+id]));
  return `<form data-ad-form="tap-preview" class="ad-section ad-fields"><h3>Import supplied test results</h3>
    ${select('format','Report format',[...(xmlOnly?[]:[['native',format]]),['junit-xml','JUnit XML']])}
    <p>Paste complete output from this exact revision. ${hint} For JUnit XML include complete named suites with matching counts and cases. Rig cannot verify who ran the tests.</p>
    ${select('target','Stage and check',checks)}
    ${field('checkDigest','Check definition SHA-256','','required pattern="[a-f0-9]{64}"')}
    <div class="ad-form-grid">${field('observer','Observer ID','','required') }${field('receiptId','Unique receipt ID','','required')}</div>
    ${field('observedAt','Observation time in Unix milliseconds','','type="number" required min="1"')}
    ${area('raw','Complete test output','','required maxlength="65536" spellcheck="false"')}
    <details class="ad-fields"><summary>Optional failure location for repair</summary>
      ${select('fileId','File',[['','No location'],...s.delivery.bundle.files.map(f=>[f.fileId,f.name])])}
      ${field('line','Line','','type="number" min="1"') }${field('message','Failure summary')}</details>
    <div class="ad-actions">${submit('Review receipt') }${cancel}</div></form>`;
}

export async function tapAction(s,action,form,call,target){
  if(action!=='tap-close'&&(!s.checkReport||s.checkReport.evidenceBlock||s.checkReport.runner))
    throw Error('Open a separate assessment of the current reports before importing more evidence.');
  const current=()=>({...target(),policy:s.manifest.policy,evidenceFileIds:s.checkIds??[],previousDeliveryId:s.previousCheckDelivery||undefined});
  switch(action){
    case 'tap-start':s.tap={};return;
    case 'tap-close':s.tap=undefined;return;
    case 'tap-preview':{
      const {target:pair,checkDigest,observer,receiptId,observedAt,fileId,line,message,raw,format}=Object.fromEntries(form);
      const [stage,checkId]=pair.split('/');
      if(!fileId&&(line||message))throw Error('Select the file for this failure.');
      const selection={stage,checkId,checkDigest,observer,receiptId,observedAt:Number(observedAt),...(format==='junit-xml'&&{format}),
        diagnostic:fileId?{fileId,line:Number(line),message}:undefined};
      const input={...current(),selection,raw};
      const preview=await call('delivery.tapPreview',input);
      s.tap={input,preview};return;
    }
    case 'tap-save':{
      const {input,preview}=s.tap;
      s.tap=s.checkReport=undefined;
      const saved=await call('delivery.tapSave',{...input,previewDigest:preview.previewDigest});
      s.checkIds=[...s.checkIds,saved.fileId];
      s.checkFiles=(await call('file.list')).files;
      s.checkReport=await call('delivery.assessChecks',current());return;
    }
  }
}
