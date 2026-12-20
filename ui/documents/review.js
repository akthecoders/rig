import {Schema} from 'prosemirror-model';
import {EditorState, TextSelection, Plugin} from 'prosemirror-state';
import {EditorView, DecorationSet, Decoration} from 'prosemirror-view';
import {keymap} from 'prosemirror-keymap';
import {baseKeymap, setBlockType} from 'prosemirror-commands';
import {history, undo, redo} from 'prosemirror-history';
import {html, render} from 'lit';

const $=id=>document.getElementById(id);
const status=label=>$('status').textContent=label;
const main=document.querySelector('main');
const attrs={id:{default:null},kind:{default:'paragraph'},level:{default:2}};
const schema=new Schema({nodes:{
  doc:{content:'block+'},
  line:{content:'text*',group:'block',attrs,toDOM({attrs:a}){
    const tag={heading:'h'+a.level,paragraph:'p',list:'p',code:'pre'}[a.kind];
    return [tag,{class:a.kind},0];
  }},
  figure:{group:'block',atom:true,attrs:{id:{default:null},value:{}},toDOM:()=>['figure']},
  text:{}
}});
let model,view,pending,dirty,commitRequested=false,saveTimer,sequence=0,commentAnchor,titleComposing=false;
// Local keys follow ProseMirror history. Only IDs acknowledged for the
// current draft may cross the bridge, including after a split or undo.
let admissions=new Map(),pendingComment;
const localKey=()=> 'new-'+(++sequence);
const identities=new Plugin({
  appendTransaction(transactions,_,state){
    if(!transactions.some(t=>t.docChanged))return;
    const seen=new Set(),tr=state.tr;
    state.doc.forEach((node,offset)=>{
      const key=node.attrs.id;
      if(!key||seen.has(key))tr.setNodeMarkup(offset,null,{...node.attrs,id:localKey()});
      else seen.add(key);
    });
    if(tr.docChanged)return tr.setMeta('addToHistory',false);
  }
});
const post=(operation,input={})=>window.webkit.messageHandlers.rig.postMessage({operation,input});

function figure(node) {
  const b=node.attrs.value;
  const dom=document.createElement('figure');
  dom.contentEditable='false';
  // WebKit can deliver DOM focus to embedded controls without matching
  // :focus-visible. Mark the actual control as it gains or loses focus.
  dom.addEventListener('focusin',event=>event.target.setAttribute('data-control-focus',''));
  dom.addEventListener('focusout',event=>event.target.removeAttribute('data-control-focus'));
  function draw(delay=b.delay,mode=b.mode) {
    if (b.type==='retry'){
      const second=mode==='fixed'?delay:2*delay;
      const changed=delay!==b.delay||mode!==b.mode;
      render(html`<div class="row"><strong>Retry simulator</strong>
        <output aria-live="polite" class=${delay+second>b.budget?'over':''}>${delay+second}s / ${b.budget}s budget · ${delay+second>b.budget?'Over':'Pass'}</output></div>
        <div class="steps"><b>503 error</b>+${delay}s → <b>503 error</b>+${second}s → <b>200 OK</b></div>
        <div class="row"><label>Delay<input type="range" min="1" max="5" aria-label="Retry delay" aria-valuetext=${delay+' seconds'} .value=${String(delay)}
          @input=${event=>draw(Number(event.target.value),mode)}>${delay}s</label>
        <div>${['exponential','fixed'].map(name=>html`<button aria-pressed=${String(mode===name)}
          @click=${()=>draw(delay,name)}>${name==='fixed'?'Fixed':'Exponential'}</button>`)}</div></div>
        <footer>${changed?html`Temporary schedule · <button @click=${()=>draw()}>Reset</button>`:'Wait time only. Network duration is excluded.'}</footer>`,dom);
    }else if(b.type==='table'){
      render(html`<table>${b.rows.map((row,i)=>html`<tr>${row.map(cell=>i===0?html`<th scope="col">${cell}</th>`:html`<td>${cell}</td>`)}</tr>`)}</table>`,dom);
    }else if(b.type==='evidence'){
      render(html`<strong>Evidence</strong> · ${b.evidenceId} · revision ${b.revision}`,dom);
    }else{
      render(html`<strong>${b.type==='timeline'?'Incident timeline':'Delivery flow'}</strong>
        ${b.entries.map(e=>html`<details><summary>${e.label}</summary>${e.detail}</details>`)}`,dom);
    }
  }
  draw();
  return {dom,stopEvent:()=>true,ignoreMutation:()=>true};
}
function toNode(b) {
  if(typeof b.text==='string'&&['paragraph','heading','list','code'].includes(b.type))
    return schema.node('line',{id:b.id,kind:b.type,level:b.level},b.text?schema.text(b.text):null);
  if(['retry','table','timeline','flow','evidence'].includes(b.type))return schema.node('figure',{id:b.id,value:b});
  throw new Error('Unknown component');
}

function highlights(doc){
  const spans=[];
  doc.forEach((block,offset)=>{
    if(!block.attrs.id)return;
    for(const t of model.threads??[]){
      const a=t.anchor;
      if(t.status!=='open'||t.attachment!=='attached'||a.blockId!==block.attrs.id||!a.quote)continue;
      const chars=Array.from(block.textContent);
      if(chars.slice(a.from,a.to).join('')!==a.quote)continue;
      const from=offset+1+chars.slice(0,a.from).join('').length;
      spans.push(Decoration.inline(from,from+a.quote.length,{class:'comment','data-thread':t.threadId,title:'Open discussion'}));
    }
  });
  return DecorationSet.create(doc,spans);
}

function selected() {
  const {$from,$to}=view.state.selection;
  if(!$from.sameParent($to)||!$from.parent.attrs.id)return;
  const value=$from.parent.textContent;
  return {blockId:$from.parent.attrs.id,from:Array.from(value.slice(0,$from.parentOffset)).length,
    to:Array.from(value.slice(0,$to.parentOffset)).length,quote:value.slice($from.parentOffset,$to.parentOffset)};
}
function persist(commit) {
  clearTimeout(saveTimer);
  if(!view||pending)return;
  // A composition update may reschedule autosave in the same turn as Save.
  // Preserve that request until we can post the finished text for review.
  commitRequested ||= commit;
  if(view.composing||titleComposing){saveTimer=setTimeout(()=>persist(false),100);return;}
  commit=commitRequested;
  commitRequested=false;
  const blocks=[];
  const keys=[];
  view.state.doc.forEach(b=>{
    const {id,kind,level}=b.attrs;
    keys.push(id);
    const block=b.type===schema.nodes.figure?{...b.attrs.value}:{type:kind,text:b.textContent};
    delete block.id;
    if(admissions.has(id))block.id=admissions.get(id);
    if(kind==='heading')block.level=level;
    blocks.push(block);
  });
  if(blocks.length>256){
    dirty=true;
    status('Too many blocks. Reduce the document to 256 blocks before saving.');
    return;
  }
  const s=selected();
  pending={editId:++sequence,commit,keys};
  dirty=false;
  status('Saving…');
  $('save').disabled=true;
  $('comment').disabled=true;
  const input={...scope(),editId:pending.editId,title:$('title').value,blocks};
  if(s){
    const key=admissions.has(s.blockId)?{blockId:admissions.get(s.blockId)}:{blockIndex:keys.indexOf(s.blockId)};
    input.selection={...key,from:s.from,to:s.to};
  }
  if(new TextEncoder().encode(JSON.stringify(input)).length>256*1024){
    window.rigDocument.ack({...scope(),editId:pending.editId,ok:false});
    return;
  }
  post(commit?'editor.commit':'editor.draft',input);
}
function scope(){return {generation:model.generation,documentId:model.documentId};}
function edit(){
  dirty=true;
  $('comment').disabled=true;
  status('Unsaved changes');
  clearTimeout(saveTimer);
  saveTimer=setTimeout(()=>persist(false),500);
}
function compose(){
  if(!view||$('comment').disabled||!$('composer').hidden)return;
  commentAnchor=selected();
  if(!commentAnchor&&!view.state.selection.empty){
    status('Select text within one paragraph for a comment.');
    return;
  }
  if(!commentAnchor?.quote)commentAnchor={};
  document.querySelector('blockquote').textContent=commentAnchor.quote||'Whole document';
  $('composer').hidden=false;
  $('message').focus();
}
function dismiss(){
  if(pendingComment)return;
  $('message').value='';
  document.querySelector('blockquote').textContent='';
  $('composer').hidden=true;
  commentAnchor=undefined;
  view?.focus();
}
function clear(){
  clearTimeout(saveTimer);
  view?.destroy();
  view=model=pending=commentAnchor=undefined;
  admissions.clear();
  pendingComment=undefined;
  $('message').disabled=$('post').disabled=$('cancel').disabled=false;
  titleComposing=false;
  commitRequested=false;
  dirty=false;
  main.hidden=true;
  $('title').value=$('message').value=$('badge').textContent='';
  $('composer').hidden=true;
  document.querySelector('blockquote').textContent='';
  status('');
}
function load(data) {
  clear();
  model=data;
  admissions=new Map(data.blocks.map(b=>[b.id,b.id]));
  const doc=schema.node('doc',null,data.blocks.length?data.blocks.map(toNode):[schema.node('line',{id:localKey()})]);
  const initial=EditorState.create({doc,plugins:[identities,history(),keymap({'Mod-z':undo,'Mod-Shift-z':redo,
    'Mod-Alt-m':()=>{compose();return true;}}),keymap(baseKeymap)]});
  $('title').value=data.title;
  $('badge').textContent='PRIVATE DESIGN    /    REVISION '+data.revision;
  $('save').disabled=false;
  $('comment').disabled=!!data.draftId;
  main.hidden=false;
  fitTitle();
  view=new EditorView($('editor'),{
    state:initial,nodeViews:{figure},attributes:{'aria-label':'Document body',role:'textbox','aria-multiline':'true',spellcheck:'false'},
    decorations:state=>state.doc===doc?highlights(doc):null,
    handleDOMEvents:{
      dragover:(_,e)=>{e.preventDefault();return true;},drop:(_,e)=>{e.preventDefault();return true;},
      paste:(v,e)=>{e.preventDefault();const text=e.clipboardData?.getData('text/plain');if(text)v.dispatch(v.state.tr.insertText(text));return true;},
      click:(_,e)=>{
        const id=e.target.closest('[data-thread]')?.dataset.thread;
        if(id&&!pending&&!dirty&&view.state.selection.empty)post('editor.thread',{...scope(),threadId:id});
        return false;
      }
    },
    dispatchTransaction(tr){
      this.updateState(this.state.apply(tr));
      $('format').value=this.state.selection.$from.parent.attrs.kind??'paragraph';
      if(tr.docChanged)edit();
    }
  });
  $('format').value=view.state.selection.$from.parent.attrs.kind??'paragraph';
  if(data.selection)doc.forEach((b,offset)=>{
    if(b.attrs.id!==data.selection.blockId)return;
    const pos=x=>offset+1+Array.from(b.textContent).slice(0,x).join('').length;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(doc,pos(data.selection.from),pos(data.selection.to))).scrollIntoView());
  });
  status(data.draftId?'Recovered draft':'Saved locally');
}
// Soft wrapping changes only presentation. Keep a single title, including
// during IME confirmation, and never send resize events as document edits.
const title=$('title');
function fitTitle(){
  if(main.hidden)return;
  title.style.height='auto';
  title.style.height=(title.scrollHeight+2)+'px';
  title.scrollTop=0;
}
window.addEventListener('resize',fitTitle);
title.onbeforeinput=e=>{
  if(!titleComposing&&!e.isComposing&&['insertLineBreak','insertParagraph'].includes(e.inputType))e.preventDefault();
};
title.oninput=()=>{
  if(!titleComposing&&title.value.includes('\n')){
    const {selectionStart,selectionEnd}=title;
    title.value=title.value.replace(/\n/g,' ');
    title.setSelectionRange(selectionStart,selectionEnd);
  }
  fitTitle();
  edit();
};
title.addEventListener('compositionstart',()=>{titleComposing=true;});
title.addEventListener('compositionend',()=>{titleComposing=false;fitTitle();});
$('format').onchange=()=>{
  const kind=$('format').value;
  setBlockType(schema.nodes.line,{...view.state.selection.$from.parent.attrs,kind})(view.state,view.dispatch);
  view.focus();
};
$('insert').onclick=()=>{
  const pos=view.state.selection.$from;
  if(pos.depth<1)return;
  const value={type:'retry',delay:2,mode:'exponential',budget:10,version:1};
  view.dispatch(view.state.tr.insert(pos.after(),schema.node('figure',{value})));
};
$('comment').onclick=compose;
$('cancel').onclick=dismiss;
$('save').onclick=()=>persist(true);
$('post').onclick=()=>{
  const message=$('message').value.trim();
  if(!message||Array.from(message).length>2000){
    $('message').setCustomValidity('Enter 1 to 2,000 characters.');
    $('message').reportValidity();
    return;
  }
  if(message&&commentAnchor&&!dirty&&!pending){
    pendingComment=++sequence;
    $('message').disabled=$('post').disabled=$('cancel').disabled=true;
    post('editor.comment',{...scope(),editId:pendingComment,anchor:commentAnchor,message});
  }
};
$('message').oninput=()=> $('message').setCustomValidity('');
// With Keyboard Navigation off, WebKit skips embedded controls on plain
// Tab. Keep them in document order and leave both ends to native traversal.
function tabInDocument(e){
  if(e.defaultPrevented||e.altKey||e.ctrlKey||e.metaKey||view.composing)return;
  const current=document.activeElement;
  if(!view.dom.contains(current))return;
  const stops=[view.dom,...view.dom.querySelectorAll('figure input:enabled,figure button:enabled,figure summary')];
  const index=stops.indexOf(current);
  if(index<0)return;
  const next=stops[index+(e.shiftKey?-1:1)];
  if(!next)return;
  e.preventDefault();
  if(next===view.dom)view.focus();
  else next.focus();
}
window.addEventListener('keydown',e=>{
  if(!view||e.isComposing)return;
  if(e.key==='Tab')tabInDocument(e);
  if(e.key==='Escape'&&!$('composer').hidden){e.preventDefault();dismiss();}
  if(e.metaKey&&!e.altKey&&!e.shiftKey&&e.key.toLowerCase()==='s'){
    e.preventDefault();
    if($('composer').hidden&&!pending)persist(true);
  }
});
window.rigDocument=Object.freeze({load,clear,
  flush(){return Boolean(dirty||pending||commitRequested||view?.composing||titleComposing||!$('composer').hidden);},
  ack({generation,editId,ok,blockIds}){
    if(!model||model.generation!==generation)return;
    if(pendingComment&&pendingComment===editId){
      pendingComment=undefined;
      $('message').disabled=$('post').disabled=$('cancel').disabled=false;
      if(ok)dismiss();
      else {status('Comment still here. Finish the current action first.');$('message').focus();}
      return;
    }
    if(pending?.editId!==editId)return;
    const {commit,keys}=pending;
    if(ok&&blockIds){
      if(blockIds.length!==keys.length||new Set(blockIds).size!==keys.length||
          blockIds.some(id=>typeof id!=='string'||!id))ok=false;
      else admissions=new Map(keys.map((key,index)=>[key,blockIds[index]]));
    }
    pending=undefined;
    $('save').disabled=false;
    if(!ok){
      clearTimeout(saveTimer);
      dirty=true;
      status('Save failed. Inspect your draft before saving again.');
    }else if(dirty)persist(false);
    else status(commit?'Awaiting review':'Private draft saved');
  }
});
post('editor.ready');
