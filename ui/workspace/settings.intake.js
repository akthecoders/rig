const purposes={
  goal:'Private goal using supplied inputs',
  incident:'Private incident brief from a supplied pager snapshot',
  feature:'Private feature brief from a supplied ticket snapshot'
};

export function bindIntake(api){
  const form=document.querySelector('#intake-form');
  const status=document.querySelector('#intake-status');
  const refresh=document.querySelector('#intake-refresh');
  const pairs=document.querySelector('#intake-pairs');
  const stop=document.querySelector('#intake-stop');
  const dialog=document.querySelector('#intake-review');
  const details=document.querySelector('#intake-review-fields');
  const enrollment=document.querySelector('#intake-enrollment');
  const legacy=document.querySelector('#intake-legacy');
  const enabled=form.elements.namedItem('enrolled');
  const project=form.elements.namedItem('project');
  const bridgeToken=form.elements.namedItem('token');
  const evidence=document.querySelector('#intake-evidence');
  const field=name=>form.elements.namedItem(name);
  const formats={
    'pagerduty-v3':{label:'PagerDuty webhook v3',prefix:'urn:rig:pagerduty:',resource:'PagerDuty service ID',sample:'PSVC001',
      types:['incident.triggered','incident.acknowledged','incident.resolved']},
    'alertmanager-v4':{label:'Alertmanager webhook v4',prefix:'urn:rig:alertmanager:',resource:'Alert fingerprint',sample:'0123456789abcdef',
      types:['alert.firing','alert.resolved']}
  };
  function setFormat(){
    const selected=formats[field('format').value];
    for(const key of ['resource','notification','instance','resume','source','type']){
      const el=field(key);
      el.closest('label').hidden=el.disabled=['source','type'].includes(key)?!!selected:!selected;
    }
    field('resume').checked=false;
    evidence.hidden=evidence.disabled=!selected;
    for(const box of evidence.querySelectorAll('input'))box.checked=false;
    field('instance').required=false;
    document.querySelector('#intake-resume-help').hidden=!selected;
    field('purpose').disabled=!!selected;
    if(selected){
      field('purpose').value='incident';
      document.querySelector('#intake-service span').textContent=selected.resource;
      field('resource').value='';
      field('instance').value='';
      field('resource').placeholder=selected.sample;
      field('notification').replaceChildren(...selected.types.map(type=>new Option(type,type)),
        new Option('Follow lifecycle ('+selected.types.join(', ')+')','lifecycle'));
    }
  }
  field('format').onchange=setFormat;
  const requireInstance=()=>{field('instance').required=field('resume').checked||!!evidence.querySelector('input:checked');};
  field('resume').onchange=requireInstance;
  evidence.onchange=requireInstance;
  setFormat();
  let pending=false;

  function showEnrollment(){
    enrollment.hidden=enrollment.disabled=!enabled.checked;
    legacy.hidden=enabled.checked;
  }

  function render(result){
    pairs.hidden=true;
    pairs.replaceChildren();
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
    for(const pairing of feed.running?[]:feed.pairings??[]){
      const target=projects.find(p=>p.id===pairing.projectId);
      if(!target||Date.now()>=pairing.expiresAt)continue;
      const button=document.createElement('button'),description=document.createElement('small');
      const scope=pairing.config.subscription;
      button.type='button';
      button.dataset.intakeAction='intake-pair';
      button.textContent='Review '+(scope.purpose==='incident'?'page intake':'assigned work')+' for '+target.name;
      description.textContent=scope.source+(scope.maxIncidents?' · New assigned pages, limit '+scope.maxIncidents:'')+
        ' · Paired until '+new Date(pairing.expiresAt).toLocaleTimeString()+' · No restart recovery';
      button.onclick=()=>act('review',pairing);
      pairs.append(button,description);pairs.hidden=false;
    }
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
    if(feed.recovery)parts.push(feed.recovery.recovered?'Resumed after daemon restart':'Restart recovery enabled',
      feed.recovery.remainingEvents+' admissions left');
    if(feed.lastError)parts.push(feed.lastError);
    status.textContent=parts.join(' · ')+'. Refresh the inbox to open new work.';
  }

  function confirmReview(review,hasToken){
    const {projectName,config,assignmentScope}=review;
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
      ['Bridge payload',formats[config.format]?.label??'CloudEvents'],
      ['Exact event source',subscription.source],
      ...(config.pairId&&subscription.maxIncidents?[
        ['New incident limit',subscription.maxIncidents+' distinct assigned incidents across this pairing, including restarts of polling.'],
        ['Assignment check','The relay reads each reported incident from PagerDuty before delivery. Reassignment or a conflict can stop the entire feed.']
      ]:[]),
      [subscription.types?'Exact event types':'Exact event type',subscription.types?.join(', ')??subscription.type],
      ...(subscription.instance?[['Bridge instance',subscription.instance]]:[]),
      ...(subscription.evidence?[['Additional evidence',subscription.evidence.join(', ')+' · Each observation uses one admission.']]:[]),
      ['Private work',purposes[subscription.purpose]],
      ['Event limit',subscription.events+' new events'],
      ['Lease duration',subscription.seconds+' seconds'],
      ...(config.resume?[['Restart recovery','Resume polling during this lease with the remaining event limit. Stop local feed revokes it.']]:[]),
      ...(assignmentScope?[['Task updated',assignmentScope.taskUpdatedAt],
        ['Requirement revision','Version '+assignmentScope.pageVersion+' · '+assignmentScope.pageUpdatedAt],
        ['When work already exists','Attach new versions as separate files. Keep the original requirement, plan and analysis unchanged.']]:[]),
      ['Bridge access',config.pairId?'Operator-paired session · Stops on expiry or loss of access':hasToken?'Token for this feed only':'No token supplied']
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

  async function act(action,pairing){
    if(pending)return;
    pending=true;
    pairs.inert=form.inert=refresh.disabled=stop.disabled=true;
    try{
      if(action!=='review')return render(await api('intake',{action}));
      let token=pairing?'':bridgeToken.value;
      bridgeToken.value='';
      const fields=new FormData(form);
      try{
        const config=pairing?.config??{url:fields.get('url').trim(),interval:Number(fields.get('interval'))};
        if(!pairing&&enabled.checked){
          const format=fields.get('format'),provider=formats[format];
          if(provider)config.format=format;
          if(provider&&fields.has('resume')){
            if(token||!fields.get('instance').trim())throw Error('Use a labeled, token-free bridge for restart recovery.');
            config.resume=true;
          }
          config.subscription={
            source:provider?provider.prefix+fields.get('resource').trim():fields.get('source').trim(),
            ...(provider&&fields.get('notification')==='lifecycle'?{types:[...provider.types]}:
              {type:provider?fields.get('notification'):fields.get('type').trim()}),
            ...(provider&&fields.get('instance').trim()?{instance:fields.get('instance').trim()}:{}),
            ...(provider&&fields.has('evidence')?{evidence:fields.getAll('evidence')}:{}),
            purpose:provider?'incident':fields.get('purpose'),
            events:Number(fields.get('events')),seconds:Number(fields.get('seconds'))
          };
        }
        const review=await api('intake',{action:'preview',projectId:pairing?.projectId??fields.get('project'),config});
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
      pairs.inert=form.inert=refresh.disabled=stop.disabled=false;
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
