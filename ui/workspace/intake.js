const form=document.querySelector('#intake-form'),status=document.querySelector('#intake-status');
const stop=document.querySelector('#intake-stop'),refresh=document.querySelector('#intake-refresh');
let pending=false;
async function act(action){
  if(pending)return;
  const q={action};
  const select=form.elements.namedItem('project');
  if(action==='start'){
    const fields=new FormData(form);
    const url=fields.get('url').trim();
    if(!/^http:\/\/127\.0\.0\.1:\d{4,5}\/rig\/v1\/events$/.test(url))return void (status.textContent='Enter the local Rig event bridge address.');
    if(!confirm('Poll '+url+' and import new evidence into '+select.selectedOptions[0].textContent+' for up to 15 minutes? This permission is separate from model settings.'))return;
    q.projectId=select.value;
    q.config={url,interval:Number(fields.get('interval')),...(fields.get('token')?{token:fields.get('token')}:{})};
    form.elements.namedItem('token').value='';
  }
  pending=true;
  try{
    const response=await fetch('/api/intake',{method:'POST',headers:{'x-rig-session':sessionStorage.getItem('rig'),'content-type':'application/json'},body:JSON.stringify(q)});
    if(!response.ok)throw Error();
    const result=await response.json();
    form.hidden=true;stop.hidden=true;
    if(result.unavailable){status.textContent='Monitoring requires a private local profile.';return}
    const {feed,projects}=result;
    select.replaceChildren(...projects.map(p=>new Option(p.name,p.id)));
    const selected=projects.find(p=>p.id===feed.projectId);
    if(selected)select.value=selected.id;
    form.hidden=feed.running||!projects.length;stop.hidden=!feed.running;
    status.textContent=(feed.running?'Monitoring '+(selected?.name||'the selected project'):projects.length?'Monitoring off':'Create a private project first')+
      ' · '+feed.processed+' new events'+(feed.lastError?' · '+feed.lastError:'')+'. Refresh the inbox to open new work.';
  }catch{status.textContent='Unable to confirm the feed state. Refresh status before starting another feed.'}
  finally{pending=false}
}
form.onsubmit=e=>{e.preventDefault();void act('start')};
refresh.onclick=()=>void act('status');
stop.onclick=()=>void act('stop');
void act('status');
