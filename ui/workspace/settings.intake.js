const purposes={
  goal:'Private goal using supplied inputs',
  incident:'Private incident brief from a supplied pager snapshot',
  feature:'Private feature brief from a supplied ticket snapshot'
};

export function bindIntake(api){
  const form=document.querySelector('#intake-form');
  const status=document.querySelector('#intake-status');
  const refresh=document.querySelector('#intake-refresh');
  const stop=document.querySelector('#intake-stop');
  const dialog=document.querySelector('#intake-review');
  const details=document.querySelector('#intake-review-fields');
  const enrollment=document.querySelector('#intake-enrollment');
  const legacy=document.querySelector('#intake-legacy');
  const enabled=form.elements.namedItem('enrolled');
  const project=form.elements.namedItem('project');
  const bridgeToken=form.elements.namedItem('token');
  let pending=false;

  function showEnrollment(){
    enrollment.hidden=enrollment.disabled=!enabled.checked;
    legacy.hidden=enabled.checked;
  }

  function render(result){
    form.hidden=true;
    stop.hidden=true;
    if(result.unavailable){
      status.textContent='Local intake is available in a private local profile.';
      return;
    }
    const {feed,projects}=result;
    const selected=projects.find(p=>p.id===feed.projectId)??projects.find(p=>p.id===project.value);
    project.replaceChildren(...projects.map(p=>new Option(p.name,p.id)));
    if(selected)project.value=selected.id;
    form.hidden=feed.running||!projects.length;
    stop.hidden=!feed.running;
    const parts=[
      feed.running?'Polling local events for '+(selected?.name||'the selected project'):
        projects.length?'Local feed is off':'Create a private project first',
      feed.processed+' new events'
    ];
    if(feed.enrollment){
      const {duplicates,filtered,remainingSeconds}=feed.enrollment;
      parts.push(duplicates+' duplicate deliveries',filtered+' out-of-scope deliveries');
      if(feed.running)parts.push(remainingSeconds+' seconds left');
    }
    if(feed.lastError)parts.push(feed.lastError);
    status.textContent=parts.join(' · ')+'. Refresh the inbox to open new work.';
  }

  function confirmReview(review,hasToken){
    const {projectName,config}=review;
    const {url,interval,subscription}=config;
    if(!subscription){
      // Built-in macOS Settings recognizes this existing local-feed prompt.
      return Promise.resolve(window.confirm('Poll '+url+' and import new evidence into '+projectName+
        ' for up to 15 minutes? This permission is separate from model settings.'));
    }
    const fields=[
      ['Private project',projectName],
      ['Loopback bridge',url],
      ['Poll interval',interval+' seconds'],
      ['Exact CloudEvent source',subscription.source],
      ['Exact CloudEvent type',subscription.type],
      ['Private work',purposes[subscription.purpose]],
      ['Event limit',subscription.events+' new events'],
      ['Lease duration',subscription.seconds+' seconds'],
      ['Bridge access',hasToken?'Token for this feed only':'No token supplied']
    ];
    details.replaceChildren(...fields.flatMap(([name,value])=>{
      const term=document.createElement('dt'),description=document.createElement('dd');
      term.textContent=name;
      description.textContent=value;
      return [term,description];
    }));
    dialog.returnValue='';
    return new Promise(resolve=>{
      dialog.addEventListener('close',()=>{
        details.replaceChildren();
        resolve(dialog.returnValue==='start'&&!document.hidden);
      },{once:true});
      dialog.showModal();
    });
  }

  async function act(action){
    if(pending)return;
    pending=true;
    form.inert=refresh.disabled=stop.disabled=true;
    try{
      if(action!=='review')return render(await api('intake',{action}));
      let token=bridgeToken.value;
      bridgeToken.value='';
      const fields=new FormData(form);
      try{
        const config={url:fields.get('url').trim(),interval:Number(fields.get('interval'))};
        if(enabled.checked)config.subscription={
          source:fields.get('source').trim(),type:fields.get('type').trim(),purpose:fields.get('purpose'),
          events:Number(fields.get('events')),seconds:Number(fields.get('seconds'))
        };
        const review=await api('intake',{action:'preview',projectId:fields.get('project'),config});
        if(review.unavailable)return render(review);
        if(document.hidden||!await confirmReview(review,!!token)||document.hidden){
          token=undefined;
          await api('intake',{action:'cancel',reviewId:review.reviewId});
          return;
        }
        render(await api('intake',{action:'start',reviewId:review.reviewId,...(token?{token}:{})}));
      }finally{token=undefined;}
    }catch(error){
      status.textContent=error.message||'Unable to confirm the local feed state. Refresh status before retrying.';
    }finally{
      pending=false;
      form.inert=refresh.disabled=stop.disabled=false;
    }
  }

  form.onsubmit=event=>{event.preventDefault();void act('review');};
  enabled.onchange=showEnrollment;
  refresh.onclick=()=>void act('status');
  stop.onclick=()=>void act('stop');
  document.querySelector('#intake-cancel').onclick=()=>dialog.close('cancel');
  document.querySelector('#intake-confirm').onclick=()=>dialog.close('start');
  window.addEventListener('pagehide',()=>{
    bridgeToken.value='';
    if(dialog.open)dialog.close('cancel');
  });
  showEnrollment();
  void act('status');
}
