// Render to stdout. Opening the resulting file performs no requests.
export function renderProgress(s,labels){
  const esc=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const c=s.counts,short=v=>v?.slice(0,8)??'Unavailable',issues=s.needsReview.length||s.outside;
  const states=['partial','missing','guarded','built','observation'].filter(state=>c[state]);
  const history=(s.history??[]).map((group,i)=>{
    const from=short(group.previous),to=short(group.revision);
    const summary=group.items.map(item=>item.id).join(' ');
    const title=group.at.slice(0,16).replace('T',' ')+' '+group.at.slice(19)+' · '+summary;
    const items=group.items.map(item=>{
      const row=s.rows.find(r=>r.id===item.id);
      const delta=item.from===item.to?'Scope updated · '+labels[item.to]:labels[item.from]+' → '+labels[item.to];
      return `<button type="button" data-show="${row.id}">${row.id} · ${esc(row.name)}<span>${esc(delta)}</span></button>`;
    }).join('');
    return {option:`<option value="${i}">${esc(title)}</option>`,
      row:`<div data-batch="${i}" ${i?'hidden':''}><p><code>${from} → ${to}</code> · Select an area for its current scope.</p><div class="actions">${items}</div></div>`};
  });
  const reviews=history.length?`<div class="history"><label for="reviews">Recent source reviews</label>
  <select id="reviews">${history.map(h=>h.option).join('')}</select>
  ${history.map(h=>h.row).join('')}</div>`:'';
  const sections=states.map(state=>{
    const cards=s.rows.filter(row=>row.state===state).map(row=>{
      const tone=row.review!=='current'?' <small>Review due</small>':'';
      return `<details id="${row.id}" data-state="${state}" data-review="${row.review}">
      <summary><code>${row.id}</code><b>${esc(row.name)}${tone}</b><span>${esc(row.area)}</span></summary>
      <article><div><strong>Available</strong><p>${esc(row.available)}</p></div>
      <div><strong>${state==='built'?'Scope':'Still required'}</strong><p>${esc(row.remaining)}</p></div></article>
      <footer><b>Reviewed source · ${short(row.revision)}</b><br>${row.paths.map(file=>'<code'+(row.touched.includes(file)?' class="changed"':'')+'>'+esc(file)+'</code>').join(' ')}</footer>
      </details>`;
    }).join('');
    return `<section data-group="${state}"><h2><i class="${state}"></i>${labels[state]} <span>${c[state]}</span></h2>${cards}</section>`;
  }).join('');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Rig · Development review</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#0d1019;color:#ecf0fb;font:16px/1.5 system-ui,sans-serif;color-scheme:dark}
main{max-width:1110px;margin:auto;padding:25px clamp(16px,5vw,58px) 72px}
header,summary,.stats,.actions,nav,.rail{display:flex;align-items:center;gap:15px}
header{justify-content:space-between;flex-wrap:wrap;color:#c0c7dc;border-bottom:1px solid #292f43;padding-bottom:20px}
header strong{font-size:21px;color:#f1f4ff}svg{vertical-align:-5px;margin-right:10px}
h1{font-size:clamp(30px,5vw,46px);line-height:1.1;letter-spacing:-.045em;margin:42px 0 15px}h2{font-size:18px;margin:34px 0 11px;display:flex;align-items:center;gap:9px}
p{margin:0 0 9px;color:#bdc5d9}code{font:14px ui-monospace,monospace;color:#b9b5fc;overflow-wrap:anywhere}
.rail{border-radius:5px;overflow:hidden;margin:28px 0 15px;gap:4px}.rail i{height:9px}
.built{background:#64d9b4}.guarded{background:#f2bd7a}.partial{background:#ada5ff}.missing{background:#fc9898}.observation{background:#8190ad}
.stats{gap:15px 25px;flex-wrap:wrap}.stats b{font-size:22px;margin-right:5px}
.stats span{display:flex;align-items:center;gap:6px;font-size:14px;color:#d3daed}
h2 span,summary span{color:#abb5cb;font-weight:400;font-size:14px}
.stats i,h2 i{width:9px;height:9px;border-radius:50%;display:inline-block}
aside{margin:22px 0;padding:15px;border:1px solid #30394c;border-radius:12px;background:#151b28;color:#cbd2e3;font-size:14px}
aside.stale{border-color:#634e37;color:#f7d49f}aside strong{display:block;margin-bottom:3px}
nav,.actions{flex-wrap:wrap;gap:7px}nav{justify-content:space-between;border-bottom:1px solid #2e3549;padding-bottom:18px}
button,input,select{background:#181e2c;border:1px solid #333c51;border-radius:9px;color:#d3daed;padding:9px 13px;font:inherit;font-size:14px;max-width:100%}
.history{margin:22px 0 30px}.history label{font-weight:600;margin-right:14px}
.history select{margin:5px 0 10px}.history p{font-size:14px}
[data-show]{text-align:left}.history button span{display:block;color:#b4b0ff;font-size:13px;margin-top:3px}
[hidden]{display:none!important}
button,summary{cursor:pointer}button:hover,summary:hover{background:#222a3b}button[aria-pressed=true]{background:#ada5ff;color:#12172b;border-color:transparent}
:focus-visible{outline:3px solid #c5bcff;outline-offset:2px}
details{border:1px solid #2b3447;background:#161b28;border-radius:10px;margin:7px 0;overflow:hidden}
summary{list-style:none;padding:14px 18px;min-height:56px;border-radius:9px}summary::-webkit-details-marker{display:none}
summary:after{content:'+';color:#b4bed3;font-size:19px}details[open] summary:after{content:'−'}
summary b{flex:1;font-weight:580}summary code{font-size:14px;color:#acb7cd}
article{display:grid;grid-template-columns:1fr 1fr;gap:23px;padding:10px 22px}
article strong,footer b{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#aca4fc}
footer{padding:14px 22px;border-top:1px solid #252e41;line-height:1.9}
footer code{font-size:12px;display:inline-block;max-width:100%;padding:4px 6px;background:#111622;border-radius:5px;color:#bec9e3}
small,footer code.changed{color:#ffcf92;background:#302a24;padding:4px 6px;border-radius:6px;font-weight:500}small{font-size:12px;margin-left:8px}
.end{margin-top:32px;font-size:14px}#count{display:block;margin-top:14px;color:#a9b4cb;font-size:14px}
@media(max-width:720px){article{grid-template-columns:1fr;gap:8px}summary span{display:none}summary{gap:9px;padding:10px 13px}input{width:100%}}
</style></head>
<body><main>
<header><strong><svg width="25" height="25" viewBox="0 0 24 24" aria-hidden="true"><path fill="#ada5ff" d="M0 6 12 0 24 6 12 12ZM0 12 4 10 12 14 20 10 24 12 12 18ZM0 18 4 16 12 20 20 16 24 18 12 24Z"/></svg>Rig &nbsp; / &nbsp; Development</strong>
<span>Source review · ${s.reviewedOn} &nbsp; <code>${short(s.revision)}</code></span></header>
<h1>${s.tasks.built} of ${s.tasks.total} tasks built</h1>
<p>${s.tasks.guarded} implemented with gates open · ${s.tasks.coding} awaiting implementation · ${s.tasks.open} other checks and decisions open</p>
<p><a style="color:#b4a8ff" href="../Rig-tasks.html">Open the detailed task tracker ↗</a> · Development and verification are tracked separately.</p>
<p>The original F01–F34 source map below groups related tasks. The detailed ledger also covers knowledge onboarding and discovery.</p>
<div class="rail" aria-hidden="true">${states.filter(k=>k!=='observation').map(k=>'<i class="'+k+'" style="flex:'+c[k]+'"></i>').join('')}</div>
<div class="stats">${states.map(k=>'<span><i class="'+k+'"></i><b>'+c[k]+'</b>'+labels[k]+(k==='observation'?'s':'')+'</span>').join('')}</div>
<aside class="${issues?'stale':''}"><strong>${!s.head?'Source unavailable · counts are historical':issues?'Source changed · counts reflect the last review':'Reviewed inputs match this snapshot'}</strong>
${s.scope==='commit'?'Committed source':'Working tree'} at <code>${short(s.head)}</code> · ${s.needsReview.length} rows need rechecking${s.outside?' · '+s.outside+' more files need classification':''}. An implementation assessment does not replace a test result or authorize a release.</aside>
${reviews}
<nav aria-label="Review filters"><div class="actions">${[['all','All'],['pending','Open scope'],['built','Implemented'],['observation','Decisions'],['changed','Recheck']].map(([k,label])=>'<button type="button" data-filter="'+k+'" aria-pressed="'+(k==='all')+'">'+label+'</button>').join('')}</div>
<input id="query" type="search" placeholder="Find an area or ID" aria-label="Find an area, ID or source"></nav>
<output id="count" aria-live="polite"></output>
${sections}
<p class="end">This is an offline snapshot. Run <code>node scripts/progress.mjs --pending</code> in the checkout to compare current code with the review. <code>node scripts/completion.mjs</code> shows the separate evidence decisions.</p>
</main><script>
const filterButtons=[...document.querySelectorAll('[data-filter]')],query=document.querySelector('#query');
let filter='all';
function refresh(){
  let count=0;
  for(const row of document.querySelectorAll('details')){
    const {state,review}=row.dataset;
    const show=filter==='all'||filter===state||(filter==='pending'&&['missing','partial','guarded'].includes(state))||(filter==='changed'&&review!=='current');
    const phrase=query.value.trim().toLowerCase();
    const found=/^f[0-9]{2}$/.test(phrase)?row.id.toLowerCase()===phrase:row.textContent.toLowerCase().includes(phrase);
    row.hidden=!(show&&found);
    if(!row.hidden)count++;
  }
  for(const group of document.querySelectorAll('section')){
    const n=group.querySelectorAll('details:not([hidden])').length;
    group.hidden=!n;group.querySelector('h2 span').textContent=n;
  }
  document.querySelector('#count').textContent=count?count+' '+(count===1?'area':'areas')+' shown':'No matching areas';
}
filterButtons.forEach(b=>b.onclick=()=>{filter=b.dataset.filter;filterButtons.forEach(v=>v.setAttribute('aria-pressed',v===b));refresh()});
query.oninput=refresh; refresh();
document.querySelector('#reviews')?.addEventListener('change',event=>{
  for(const row of document.querySelectorAll('[data-batch]'))row.hidden=row.dataset.batch!==event.target.value;
});
for(const button of document.querySelectorAll('[data-show]'))button.onclick=()=>{
  query.value='';filterButtons[0].click();
  const row=document.getElementById(button.dataset.show);
  if(row){row.open=true;row.querySelector('summary').focus({preventScroll:true});row.scrollIntoView({block:'center'})}
};
if(/^#F[0-9]{2}$/.test(location.hash)){const row=document.querySelector(location.hash);if(row){row.open=true;row.scrollIntoView()}}
</script></body></html>`;
}
