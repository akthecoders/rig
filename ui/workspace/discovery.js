import {esc} from './views.js';
import {ic} from './art.js';

const sources={
  rig:['Rig','Saved MCP connections and direct research sources. No requests during a scan.'],
  claude:['Claude Desktop','~/Library/Application Support/Claude/claude_desktop_config.json'],
  cursor:['Cursor','~/.cursor/mcp.json'],
  vscode:['VS Code','~/Library/Application Support/Code/User/mcp.json'],
  codex:['Codex','~/.codex/config.toml · Direct MCP server tables only'],
  cli:['Command line tools','Known executable names in /usr/bin, /usr/local/bin and /opt/homebrew/bin. No commands run.'],
  organization:['Operator inventory','~/.config/rig/tools.json · Local product list only']
};
const source=id=>sources[id]?.[0]??'Unrecognized source';
const statusLabel={complete:'Complete',partial:'Partial',missing:'Missing',denied:'Access denied',unavailable:'Unavailable'};
const outcomes=row=>esc(statusLabel[row.status]??'Unavailable')+
  (row.withheld?' · '+esc(row.withheld)+' withheld':'');
const tag=text=>'<span class="kn-token">'+esc(text)+'</span>';
const button=(action,label,style='',icon='')=>'<button type="button" class="'+style+'" data-discovery-act="'+action+'">'+
  (icon?ic(icon):'')+esc(label)+'</button>';
const appSettings=()=>button('settings','Connection settings','kn-link','sliders');
const heading=title=>'<h3 tabindex="-1">'+esc(title)+'</h3>';
const pageSize=12,limit=256;
const format=ms=>new Date(ms).toLocaleString();

// Saved metadata is local. A scan, an individual MCP inspection and a
// replacement of the saved catalog are three distinct user actions.
export function openDiscovery({call,current,query='',onSettings,onKnowledge,onClose,chooseFirst=false}){
  const dialog=document.createElement('dialog');
  dialog.className='knowledgeDialog discoveryDialog';
  dialog.setAttribute('aria-labelledby','discovery-title');
  dialog.innerHTML='<header class="kn-head"><span class="kn-mark">'+ic('list',24)+'</span><div>'+
    '<h2 id="discovery-title">Tool discovery</h2><small>'+ic('lock',13)+' Private on this device</small></div>'+
    button('close','Close','kn-link','close')+'</header>'+
    '<nav class="kn-nav" aria-label="Tool discovery">'+button('saved','Saved tools')+
    button('locations','Scan locations')+'<span></span>'+appSettings()+
    (onKnowledge?button('knowledge','Knowledge','kn-link','book'):'')+'</nav>'+
    '<div class="kn-status" role="status" aria-live="polite"></div><div class="kn-body"></div>';
  const $=selector=>dialog.querySelector(selector);
  const body=$('.kn-body'),nav=$('nav'),status=$('.kn-status');
  const selected=new Set(),choices=new Map();
  let closed=false,busy=false,page=0,tab='',saved,review,timer,deadline,started,pending;
  let search=typeof query==='string'&&query.length<=500?query:'';
  function drop(){
    clearTimeout(timer);review=undefined;choices.clear();
    pending=undefined;nav.inert=busy;
  }
  function close(){
    if(closed)return;
    closed=true;drop();saved=undefined;search='';
    onClose?.();
    document.removeEventListener('visibilitychange',hidden);
    window.removeEventListener('pagehide',close);
    dialog.close();dialog.replaceChildren();dialog.remove();
  }
  function live(){
    if(!closed&&dialog.open&&current())return true;
    close();return false;
  }
  function hidden(){
    if(document.hidden)close();
  }
  function inform(message='',error=false){
    status.setAttribute('role',error?'alert':'status');
    status.textContent=message;
  }
  function render(name,content){
    tab=name;
    for(const el of nav.querySelectorAll('button')){
      if(el.dataset.discoveryAct===(name==='saved'?'saved':'locations'))el.setAttribute('aria-current','page');
      else el.removeAttribute('aria-current');
    }
    body.innerHTML='<div class="kn-stack">'+content+'</div>';
    body.scrollTop=0;
  }
  function locations(){
    drop();page=0;
    render('locations',heading('Choose where Rig can look')+
      '<p>Only selected locations are checked. Rig skips secrets, command arguments and environment values. It does not follow links, import connections or run tools.</p>'+
      '<div class="kn-pair">'+Object.entries(sources).map(([id,[label,detail]])=>
        '<label class="kn-card"><span class="kn-choice"><input type="checkbox" data-discovery-location="'+id+'"'+
        (selected.has(id)?' checked':'')+'><span>'+esc(label)+'</span></span><small>'+esc(detail)+'</small></label>').join('')+'</div>'+
      '<div class="kn-actions"><small class="kn-grow">A scan previews metadata. You choose what to save.</small>'+
      button('scan','Scan selected locations','kn-main')+'</div>');
    $('[data-discovery-act=scan]').disabled=!selected.size;
  }
  function expire(){
    locations();inform('The review expired. Scan the selected locations again before saving.',true);
  }
  function valid(){
    return !!review&&Date.now()>=started&&Date.now()<review.expiresAt&&performance.now()<deadline;
  }
  function accept(next){
    if(!saved||!next?.review||next.basis!==saved.basis||!Number.isSafeInteger(next.expiresAt)||next.expiresAt>Date.now()+600000||
      !Array.isArray(next.locations)||!Array.isArray(next.entries)||
      next.entries.length>2304||new Set(next.entries.map(row=>row.id)).size!==next.entries.length||
      next.locations.length!==selected.size||new Set(next.locations.map(row=>row.location)).size!==selected.size||
      next.locations.some(row=>!selected.has(row.location))||next.entries.some(row=>!selected.has(row.location)))throw Error();
    if(review){
      if(!valid()||next.expiresAt!==review.expiresAt)return expire();
    }else{
      started=Date.now();
      deadline=performance.now()+next.expiresAt-started;
    }
    review=next;
    const remaining=review.expiresAt-started;
    if(!valid())return expire();
    timer=setTimeout(()=>{if(live()&&review===next)expire()},Math.min(remaining,deadline-performance.now()));
    const stamps=new Map(review.entries.map(row=>[row.id,row.stamp]));
    for(const [id,item] of choices)if(stamps.get(id)!==item.stamp)choices.delete(id);
    preview();
  }
  function title(row){
    return (row.connectorName&&row.kind!=='connector'?row.connectorName+' · ':'')+row.label;
  }
  function card(row,controls){
    const risk=row.risk==='change'?'Possible change':row.risk==='read'?'Read needs review':'Effects unknown';
    const state=row.stale?'Availability unknown':row.state==='accessible'?'Metadata accessible':row.state==='installed'?'Executable present':'Configured';
    return '<article class="kn-card" data-discovery-id="'+esc(row.id)+'">'+
      '<div class="kn-between"><h4>'+esc(title(row))+'</h4>'+tag(source(row.location))+'</div>'+
      '<small>'+esc(row.kind)+' · '+esc(row.category)+' · '+state+' · '+risk+
      (row.overlap?' · '+esc(row.overlap)+' similar':'')+'</small><p>'+esc(row.description)+'</p>'+controls+'</article>';
  }
  function pages(entries,make){
    const last=Math.max(0,Math.ceil(entries.length/pageSize)-1);
    page=Math.max(0,Math.min(last,page));
    const start=page*pageSize;
    const pager=last?'<div class="kn-between ds-pages">'+
      (page?button('previous','Previous'):'<span></span>')+'<small>'+ (start+1)+'–'+Math.min(entries.length,start+pageSize)+
      ' of '+entries.length+'</small>'+(page<last?button('next','Next'):'<span></span>')+'</div>':'';
    return pager+'<div class="kn-list">'+entries.slice(start,start+pageSize).map(make).join('')+'</div>'+pager;
  }
  function savedView(){
    const {entries}=saved;
    render('saved',heading('Your tool catalog')+
      '<form class="kn-row ds-search"><label class="kn-grow">Rank by task'+
      '<input type="search" name="query" maxlength="500" spellcheck="false" autocomplete="off" value="'+esc(search)+'" placeholder="Describe a task"></label>'+
      '<button type="submit">Rank locally</button></form>'+
      '<p>Private feedback and observed read time help rank this catalog. They break ties between equally relevant, current choices in Research and Goals. Each read still needs approval.</p>'+
      '<div class="kn-between"><small>'+entries.length+' shown'+(saved.locations.length?' · '+esc(saved.locations.map(source).join(', ')):'')+
      '</small>'+button('choose','Choose locations','kn-main','plus')+'</div>'+
      (entries.length?pages(entries,row=>{
        const review=row.stale||row.decision==='ignored';
        return card(row,'<div class="kn-row">'+tag(row.decision==='ignored'?'Ignored':'Kept')+
          (row.stale?'<strong>Stale · scan again</strong>':tag(row.proven?'Confirmed use':'Use unproven'))+'</div>'+
          '<small>Reviewed '+esc(format(row.verifiedAt))+' · '+esc(row.reason)+'</small>'+
          '<div class="kn-row">'+(review?'':button('feedback','Useful ('+row.useful+')')+
            button('less','Less useful ('+row.lessUseful+')'))+button('forget','Forget','kn-link')+'</div>');
      }):'<div class="kn-card"><h4>No saved tools to show</h4><p>Choose a location to preview tools or change your task description.</p></div>'));
  }
  function decisions(){
    const count=[...choices.values()].filter(item=>item.decision==='kept').length;
    return count+' kept · '+(choices.size-count)+' ignored · '+(review.entries.length-choices.size)+' unselected';
  }
  const capacity=()=>limit-saved.entries.filter(row=>!selected.has(row.location)).length;
  function connection(row){
    const matches=review.connections?.filter(c=>c.id===row.id);
    const c=matches?.length===1?matches[0]:undefined;
    if(!c||!c.source||!c.endpoint||!['current','legacy'].includes(c.protocol)||
       !(c.pairing==='unpaired'||c.pairing==='paired'&&Number.isSafeInteger(c.expiresAt)&&review.expiresAt<=c.expiresAt))return;
    return c;
  }
  function rowControls(row){
    const decision=choices.get(row.id)?.decision;
    const toggles=['keep','ignore','clear'].map((act,i)=>
      '<button type="button" data-discovery-act="'+act+'" aria-pressed="'+
      (decision===['kept','ignored',undefined][i])+'">'+['Keep','Ignore','Clear'][i]+'</button>').join('');
    let inspect='';
    if(row.location==='rig'&&row.kind==='connector'&&Number.isInteger(row.connectorIndex)&&row.connectorIndex>=0&&row.connectorIndex<8){
      const prior=review.inspections?.find(result=>result.id===row.id);
      const c=connection(row);
      inspect=(prior?'<small>Last inspection · '+outcomes(prior)+'</small>':'')+
        (c?'<details><summary>Review MCP connection '+(row.connectorIndex+1)+'</summary>'+
        '<p><b>'+esc(c.source)+'</b> · '+esc(c.protocol)+' MCP<br><code>'+esc(c.endpoint)+'</code></p>'+
        '<p>'+(c.pairing==='paired'?'Uses the paired gateway until '+esc(format(c.expiresAt))+'.':'No gateway pairing.')+
        ' Inspecting sends handshake and metadata requests to this one loopback source. Trust only a connection you recognize. Rig will not read resource bodies, run tools or send your task.</p>'+
        button('inspect',prior?'Inspect again':'Inspect metadata')+'</details>':
        '<p>Inspection unavailable. Check the connection and gateway pairing, then scan again.</p>');
    }
    return inspect+'<div class="kn-row ds-decisions" role="group" aria-label="Decision for '+esc(title(row))+'">'+toggles+'</div>';
  }
  function preview(){
    if(!valid())return expire();
    const locations=review.locations.map(row=>'<li><b>'+esc(source(row.location))+'</b> · '+outcomes(row)+
      ' · '+esc(row.count)+' found</li>').join('');
    if(!review.entries.length&&!saved.entries.some(row=>selected.has(row.location))){
      render('review',heading('No tools found')+'<ul class="ds-locations">'+locations+'</ul>'+
        '<p>Check another location or add a connection in Settings. Your catalog hasn’t changed.</p>'+
        '<div class="kn-actions">'+button('choose','Change locations','kn-main')+'</div>');
      return;
    }
    render('review',heading('Review discovered tools')+
      '<ul class="ds-locations">'+locations+'</ul>'+
      '<p>Names and likely uses are hints. Keep or ignore up to '+capacity()+' entries. Configure any connection separately in Settings. Inspect MCP capabilities again after reopening Rig.</p>'+
      '<div class="kn-between ds-choices"><div><b data-discovery-count>'+decisions()+'</b>'+
      '<small>Review expires '+esc(format(review.expiresAt))+'</small></div>'+(review.entries.length>3?button('prepare','Review changes','kn-main'):'')+'</div>'+
      pages(review.entries,row=>card(row,rowControls(row)))+
      '<div class="kn-actions">'+button('choose','Change locations')+button('summary','Review changes','kn-main')+'</div>');
  }
  function prepare(){
    const included=review.entries.filter(row=>choices.has(row.id));
    const removing=(saved?.entries??[]).filter(row=>selected.has(row.location)&&choices.get(row.id)?.stamp!==row.stamp);
    const rows=entries=>'<ul class="ds-summary">'+entries.map(row=>'<li>'+esc(source(row.location))+' · '+esc(title(row))+'</li>').join('')+'</ul>';
    render('confirm',heading('Replace saved metadata?')+
      '<p>'+esc([...selected].map(source).join(', '))+' · '+decisions()+'</p>'+
      '<p class="kn-warning">Saving replaces these locations only. Rig forgets all unselected entries in them, including earlier MCP capabilities you did not inspect again and entries missing from incomplete scans.</p>'+
      ['kept','ignored'].map((decision,i)=>{
        const group=included.filter(row=>choices.get(row.id).decision===decision);
        return group.length?'<section><h4>'+(i?'Ignore':'Keep')+' · '+group.length+'</h4>'+rows(group)+'</section>':'';
      }).join('')+
      (removing.length?'<section><h4>Previously shown entries being replaced or forgotten</h4>'+rows(removing)+'</section>':'')+
      '<p>Review expires '+esc(format(review.expiresAt))+'. These choices grant no new access.</p>'+
      '<div class="kn-actions">'+button('back','Back to choices')+button('save',choices.size?'Save choices':'Clear selected locations',choices.size?'kn-main':'kn-danger')+'</div>');
  }

  async function request(op,input){
    if(!live())throw Error();
    const result=await call(op,input);
    if(!live())throw Error();
    return result;
  }
  async function list(){
    drop();page=0;
    saved=await request('discovery.list',{query:search});
    savedView();
  }
  // Embedded Settings only accepts its own native prompts. Keep both
  // decisions inside this dialog and bound to the original visible row.
  function decide(action,buttonEl,row){
    const forget=action==='forget';
    const confirm=forget?'confirm-forget':'discard-choices';
    pending={action,buttonEl,confirm,content:body.firstElementChild,offset:body.scrollTop,saved,review};
    nav.inert=true;
    inform();
    const description=forget?'<p>'+esc(source(row.location))+' · '+esc(title(row))+'</p><p>'+
      (row.kind==='connector'?'This removes the entry and all its saved MCP capabilities.':'This removes the saved entry and its private feedback.')+
      ' Connection settings stay unchanged.</p>':'<p>'+esc(decisions())+'. Your saved catalog stays unchanged.</p>';
    body.innerHTML='<div class="kn-stack">'+heading(forget?'Forget this tool?':'Discard unsaved tool choices?')+
      description+'<div class="kn-actions">'+button('cancel-decision','Cancel')+
      button(confirm,forget?'Forget entry':'Discard choices','kn-danger')+'</div></div>';
    body.scrollTop=0;
    $('h3').focus();
  }
  async function run(action,buttonEl){
    if(!live()||busy)return;
    let confirmed=false;
    if(pending){
      const before=pending;
      confirmed=action===before.confirm;
      if(!confirmed&&action!=='cancel-decision'&&action!=='close')return;
      if(before.saved!==saved||before.review!==review)return close();
      if(review&&!valid())return expire();
      pending=undefined;nav.inert=false;
      body.replaceChildren(before.content);body.scrollTop=before.offset;
      action=before.action;buttonEl=before.buttonEl;
      if(!confirmed)return (buttonEl??$('h3'))?.focus({preventScroll:true});
    }
    if(action==='choose')action='locations';
    if(action==='summary')action='prepare';
    const id=buttonEl?.closest('[data-discovery-id]')?.dataset.discoveryId;
    const row=(review??saved)?.entries.find(entry=>entry.id===id);
    if(!confirmed&&['saved','locations','settings','knowledge','close'].includes(action)&&choices.size)
      return decide(action,buttonEl);
    if(!confirmed&&action==='forget'&&tab==='saved'&&row)return decide(action,buttonEl,row);
    if(action==='close')return close();
    if(action==='settings'||action==='knowledge'){
      close();return action==='settings'?onSettings():onKnowledge();
    }
    if(review&&!valid())return expire();
    if(['keep','ignore','clear'].includes(action)){
      if(!row||tab!=='review')return;
      if(action!=='clear'&&!choices.has(id)&&choices.size>=capacity())
        return inform('The catalog holds 256 choices. Clear a choice before adding another.',true);
      inform();
      if(action==='clear')choices.delete(id);
      else choices.set(id,{id,stamp:row.stamp,decision:action==='keep'?'kept':'ignored'});
      for(const b of buttonEl.parentElement.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b===buttonEl));
      $('[data-discovery-count]').textContent=decisions();
      return;
    }
    busy=true;
    nav.inert=body.inert=true;
    body.setAttribute('aria-busy','true');
    inform();
    let writing=false;
    try{
      if(action==='locations'){
        if(!saved)await list();
        locations();
      }
      else if(action==='saved')await list();
      else if(action==='previous'||action==='next'){
        page+=action==='next'?1:-1;
        if(review)preview();else savedView();
      }else if(action==='scan'&&selected.size){
        if(!saved)saved=await request('discovery.list',{query:search});
        inform('Checking selected locations…');
        const next=await request('discovery.scan',{locations:[...selected]});
        inform();accept(next);
      }else if(action==='inspect'&&tab==='review'&&row?.kind==='connector'&&row.location==='rig'&&connection(row)){
        inform('Inspecting metadata on the reviewed local connector…');
        const previous=review;
        const next=await request('discovery.inspect',{review:previous.review,id});
        if(review!==previous)return;
        clearTimeout(timer);inform();accept(next);
      }else if(action==='prepare'&&review)prepare();
      else if(action==='back'&&review)preview();
      else if(action==='save'&&tab==='confirm'&&review){
        writing=true;
        const input={review:review.review,decisions:[...choices.values()]};
        drop();
        await request('discovery.save',input);
        writing=false;await list();inform('Tool choices saved on this device.');
      }else if(row&&tab==='saved'&&['forget','feedback','less'].includes(action)){
        const target={basis:saved.basis,id,stamp:row.stamp};
        if(action==='forget'&&!confirmed)return;
        writing=true;
        if(action==='forget')await request('discovery.forget',target);
        else await request('discovery.feedback',{...target,useful:action==='feedback'});
        writing=false;await list();inform(action==='forget'?'Entry forgotten.':'Private feedback recorded.');
      }
    }catch(error){
      if(error?.accessLost||!live())return close();
      drop();saved=undefined;
      render('error',heading('Refresh tool discovery')+button('saved','Reload saved tools'));
      inform(writing?'The change could not be confirmed. Check saved tools before trying again.':
        'Could not confirm the current catalog. Reload saved tools and review again.',true);
    }finally{
      busy=false;
      if(live()){
        nav.inert=body.inert=false;body.removeAttribute('aria-busy');
        (buttonEl?.isConnected?buttonEl:$('h3'))?.focus({preventScroll:true});
      }
    }
  }
  dialog.addEventListener('change',event=>{
    const el=event.target,id=el.dataset.discoveryLocation;
    if(!id||tab!=='locations'||busy||!live())return;
    if(el.checked)selected.add(id);else selected.delete(id);
    $('[data-discovery-act=scan]').disabled=!selected.size;
  });
  dialog.addEventListener('click',event=>{
    const b=event.target.closest('[data-discovery-act]');
    if(!b||b.disabled)return;
    if(busy&&b.dataset.discoveryAct==='close')return close();
    void run(b.dataset.discoveryAct,b);
  });
  dialog.addEventListener('submit',event=>{
    event.preventDefault();
    if(tab!=='saved'||busy)return;
    search=event.target.elements.query.value.trim();
    void run('saved');
  });
  dialog.addEventListener('cancel',event=>{
    event.preventDefault();if(busy)close();else void run('close');
  });
  dialog.addEventListener('keydown',event=>event.stopPropagation());
  dialog.addEventListener('close',close);
  if(current()&&!document.hidden){
    document.addEventListener('visibilitychange',hidden);
    window.addEventListener('pagehide',close);
    document.body.append(dialog);dialog.showModal();
    if(chooseFirst)locations();else void run('saved');
  }
  return close;
}
