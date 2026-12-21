const sourceKinds=[['repo','Git repository'],['folder','Source folder'],['link','Reference link'],['service','Service']];
const directions=[['both','Both directions'],['incoming','Incoming'],['outgoing','Outgoing']];
const researchModes=[['auto','Automatic'],['private','Saved work only'],['context','Saved work and snapshots']];
const formatted=value=>String(value??'').replaceAll('-',' ');

const revisionTime=ms=>new Date(ms).toLocaleString();
const liveSource=source=>source.expiresAt==null||source.expiresAt>Date.now();
// Bind the displayed destinations and proposed changes to the map visible
// here. The daemon independently checks the grant and actual repository.
const forgeCommit=value=>typeof value==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)&&!/^[0]+$/.test(value);
const forgeId=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const journeyKeys=['workItemId','taskId','sessionId'];
const exactKeys=(record,keys)=>!!record&&typeof record==='object'&&!Array.isArray(record)&&
  Object.keys(record).length===keys.length&&keys.every(key=>Object.hasOwn(record,key));

// Only the visible map supplies display labels. The reply is a short-lived
// reference for the operator, never an input to research or a saved draft.
export async function pairingPanel(map,{pairingScope:scope,call},signal,esc){
  const {profileId,projectId,checkoutGeneration}=scope;
  const task=journeyKeys.some(key=>scope[key]!==undefined);
  const {generation}=map;
  if(!forgeId(profileId)||!forgeId(projectId)||typeof checkoutGeneration!=='string'||
     !/^[1-9]\d{0,18}$/.test(checkoutGeneration)||!Number.isSafeInteger(generation)||generation<0||
     task&&!journeyKeys.every(key=>forgeId(scope[key])))throw Error();
  const input={generation};
  if(task)for(const key of journeyKeys)input[key]=scope[key];
  const result=await call('context.pairing',input,signal);
  if(!exactKeys(result,['version','profileId','projectId','checkoutGeneration','generation','validForMs','sources',...(task?['journey']:[])])||
     result.version!==1||result.profileId!==profileId||result.projectId!==projectId||
     result.checkoutGeneration!==checkoutGeneration||result.generation!==generation||
     !Number.isSafeInteger(result.validForMs)||result.validForMs<1||result.validForMs>60000||
     !Array.isArray(result.sources)||result.sources.length>24||
     task&&(!exactKeys(result.journey,['projectId',...journeyKeys])||result.journey.projectId!==projectId||
       !journeyKeys.every(key=>result.journey[key]===input[key])))throw Error();
  const seen=new Set();
  let expires=Infinity;
  const field=(key,value)=>`<div><small>${key}</small><code>${esc(value)}</code></div>`;
  const sources=result.sources.map(row=>{
    const repo=row.kind==='repo',matches=map.sources.filter(s=>s.id===row.sourceId);
    const source=matches[0];
    if(!exactKeys(row,repo?['kind','sourceId','checkoutInstance']:['kind','sourceId'])||
       !forgeId(row.sourceId)||seen.has(row.sourceId)||matches.length!==1||source.kind!==row.kind||!liveSource(source)||
       (repo?source.mode!=='snapshot'||source.tracking?.status==='waiting'||typeof row.checkoutInstance!=='string'||
         !/^[0-9a-f]{64}$/.test(row.checkoutInstance)||source.checkout?.instance!==row.checkoutInstance:
         row.kind!=='service'||source.mode!=='reference'))throw Error();
    seen.add(row.sourceId);
    expires=Math.min(expires,source.expiresAt??Infinity);
    const ref=map.sourceRefs?.[source.id];
    return `<h4>Source ${map.sources.indexOf(source)+1} · ${repo?'Repository':'Service'} · ${esc(source.name)}${ref?' · #'+esc(ref):''}</h4>
      ${field('sourceId',row.sourceId)}${repo?field('checkoutInstance',row.checkoutInstance):''}`;
  });
  return {validForMs:result.validForMs,expires,html:`<section class="ad-card ad-accent" data-pairing-ids>
    <h3>Private pairing IDs</h3>
    <p>Keep these IDs on this device. They identify the current selection and grant no access. This view closes within a minute or when you leave it.</p>
    <div class="ad-stack ad-wrap" data-pairing-values tabindex="0" role="region" aria-label="Private operator references">
      ${field('profileId',profileId)}${field('projectId',projectId)}${field('checkoutGeneration',checkoutGeneration)}${field('generation',generation)}
      ${task?'<h4>Selected task</h4>'+journeyKeys.map(key=>field(key,input[key])).join(''):''}
      ${sources.join('')||'<small>No eligible repository snapshots or service references in this map.</small>'}
    </div></section>`};
}
const forgePath=value=>typeof value==='string'&&value.split('/').every(part=>/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part));
function matchesForgeMap(map,review){
  const port=/^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})$/.exec(review.origin)?.[1];
  if(review.version!==1||!forgeId(review.reviewId)||!review.subject||!review.organization||
     (review.origin!=='https://api.github.com'&&!(port>=1024&&port<=65535))||
     review.generation!==map.generation||!Number.isSafeInteger(review.expiresAt)||!(forgeRemaining(review)>0)||
     !Array.isArray(review.sources)||!review.sources.length||review.sources.length>8)return false;
  const seen=new Set();
  function binding(id,kind){
    const matches=map.sources.filter(s=>s.id===id);
    if(!forgeId(id)||seen.has(id)||matches.length!==1||matches[0].kind!==kind||!liveSource(matches[0]))return;
    seen.add(id);
    return matches[0];
  }
  return review.sources.every(item=>{
    const repo=binding(item.sourceId,'repo'),root='/repos/'+item.repository;
    const paths=[root,...['base','head'].map(side=>root+'/git/ref/heads/'+item[side])];
    return repo?.mode==='snapshot'&&repo.tracking?.status!=='waiting'&&repo.checkout&&
      item.local?.commit===repo.checkout.commit&&item.local.branch===repo.checkout.branch&&
      item.local.checkedAt>0&&item.local.checkedAt<=Date.now()&&forgeCommit(item.local.commit)&&
      item.accountId&&item.repoId&&forgePath(item.repository)&&item.repository.split('/').length===2&&
      item.base!==item.head&&(item.baseServiceId||item.headServiceId)&&
      JSON.stringify(item.paths)===JSON.stringify(paths)&&['base','head'].every(side=>{
        const service=item[side+'ServiceId'],commit=item[side+'Commit'];
        return forgePath(item[side])&&forgeCommit(commit)&&commit.length===item.local.commit.length&&
          (service===undefined||binding(service,'service')?.mode==='reference');
      });
  });
}
function matchesForgeChanges(map,review,result){
  if(!matchesForgeMap(map,review)||result.version!==1||result.generation!==review.generation||
     result.expiresAt!==review.expiresAt||!Array.isArray(result.rows)||result.rows.length!==review.sources.length||
     !Array.isArray(result.proposals)||new Set(result.proposals.map(p=>p.sourceId)).size!==result.proposals.length||
     (result.proposals.length?(!forgeId(result.previewId)||result.previewId===review.reviewId||result.retryAfterSeconds!==undefined):result.previewId!==undefined))return false;
  let matched=0;
  for(const [i,item] of review.sources.entries()){
    const row=result.rows[i];
    if(row.sourceId!==item.sourceId)return false;
    if(row.revision===undefined){
      if(!['unavailable','rate_limited'].includes(row.status))return false;
      continue;
    }
    if(!Number.isSafeInteger(row.observedAt)||row.observedAt<=0||row.observedAt>=review.expiresAt)return false;
    let moved=false;
    for(const side of ['base','head']){
      const commit=row.revision[side+'Commit'],expected=item[side+'Commit'],service=item[side+'ServiceId'];
      if(!forgeCommit(commit)||commit.length!==expected.length||row[side+'Moved']!==(commit!==expected))return false;
      moved||=commit!==expected;
      const change=service&&result.proposals.find(p=>p.sourceId===service);
      if(!change)continue;
      const old=map.sources.find(s=>s.id===service).remote;
      if(change.repositorySourceId!==item.sourceId||change.observedAt!==row.observedAt||change.commit!==commit||
         ![item[side],'refs/heads/'+item[side]].includes(change.ref)||change.previousCommit!==old?.commit||
         old&&(old.ref!==change.ref||old.repositorySourceId!==item.sourceId||old.observedAt>=change.observedAt))return false;
      matched++;
    }
    if(row.status!==(moved?'moved':'matched'))return false;
  }
  return matched===result.proposals.length;
}
function forgeControls(s,{btn,esc}){
  const review=s.forgeReview,result=s.forgeObservation;
  if(!review)return '';
  const expired=forgeRemaining(review)<=0;
  const affected=result?new Set(result.proposals.map(p=>p.repositorySourceId)):null;
  const count=affected?.size??review.sources.length;
  const title=id=>esc(s.list.sources.find(row=>row.id===id)?.name??'Unavailable source');
  return `<section class="ad-card ad-accent" data-forge-review tabindex="-1">
    <h3>${result?'Compare tracked commits':'Review repository reads'}</h3>
    <p class="ad-wrap">${esc(review.organization)} · ${esc(review.subject)} · ${esc(review.origin)}</p>
    ${count?`<p data-forge-count>Up to ${count*6} GETs · each listed path twice. Only repository metadata and branch references.
      ${review.origin.startsWith('https:')?'Uses the paired GitHub account.':'Uses an operator-paired local relay.'}</p>`:''}
    ${review.sources.map(item=>{
      const row=result?.rows.find(entry=>entry.sourceId===item.sourceId);
      return `<details open><summary>${title(item.sourceId)} · ${esc(item.repository)}</summary>
        <p class="ad-wrap">Map source <code>${esc(item.sourceId)}</code><br>Account ${esc(item.accountId)} · Repository ${esc(item.repoId)}<br>
          Saved checkout ${esc(item.local.branch??'detached')} · <code>${esc(item.local.commit)}</code><br>Checked ${esc(revisionTime(item.local.checkedAt))}</p>
        ${['base','head'].map(side=>{
          const service=item[side+'ServiceId'];
          return `<p class="ad-wrap">${side==='base'?'Base':'Head'} · ${esc(item[side])}${service?' → '+title(service)+' · <code>'+esc(service)+'</code>':' · compare only'}<br>
            Expected <code>${esc(item[side+'Commit'])}</code>${row?.revision?
              `<br>Observed <code>${esc(row.revision[side+'Commit'])}</code> · ${row[side+'Moved']?'Moved':'Matched'}`:''}</p>`;
        }).join('')}
        ${row?`<p>${esc(formatted(row.status))} ${row.observedAt?' · '+esc(revisionTime(row.observedAt)):''}</p>`:''}
        ${!affected||affected.has(item.sourceId)?item.paths.map(path=>
          `<div class="ad-wrap" data-forge-get><code>GET ${esc(review.origin+path)}</code></div>`).join(''):''}
      </details>`;
    }).join('')}
    ${result?result.proposals.length?`<h4>Changes to the saved map</h4>
      ${result.proposals.map(p=>`<p class="ad-wrap" data-forge-change>${title(p.sourceId)} · <code>${esc(p.sourceId)}</code> · ${esc(p.ref)}<br>
        <code>${esc(p.previousCommit??'Unrecorded')}</code> → <code>${esc(p.commit)}</code><br>Observed ${esc(revisionTime(p.observedAt))}</p>`).join('')}
      <small>Saving rechecks only the affected repositories. An unchanged commit can refresh a week-old observation. File contents and local checkouts stay unchanged.</small>`:
      `<p>No eligible changes to save. Only confirmed reads can update a source.</p>`:''}
    ${result?.retryAfterSeconds?`<p>Rate limited. Wait ${esc(result.retryAfterSeconds)} seconds before a fresh review.</p>`:''}
    <small>Review expires ${esc(revisionTime((result??review).expiresAt))}.</small>
    <div class="ad-actions">${!result?btn('forge-read','Read approved references',{primary:true,disabled:expired}):
      result.previewId?btn('forge-apply','Recheck and save changes',{primary:true,disabled:expired}):''}
      ${btn('sources','Close')}</div></section>`;
}
function revisionControls(s,{btn,field,select,submit,esc}){
  const watch=s.revisionWatch;
  const status=watch?`<section class="ad-card" role="status"><div class="ad-row">
    <h3>Last watch status</h3><strong>${esc(formatted(watch.state))}</strong></div>
    ${watch.target?`<p class="ad-wrap">${esc(watch.target.repository)} · ${esc(watch.target.ref)}
      ${watch.target.service?' · '+esc(watch.target.service)+' · '+esc(watch.target.environment):''}
      · 127.0.0.1:${esc(watch.target.port)}</p>`:''}
    ${watch.deadline?`<small>Every ${esc(watch.interval)} seconds · Deadline ${esc(revisionTime(watch.deadline))}</small>
      <p>${esc(watch.polls)} checks · ${esc(watch.changes)} updates · Last successful read ${esc(revisionTime(watch.lastCheckedAt))}</p>`:''}
    ${watch.error?`<p class="ad-caution">${watch.error==='scope_changed'?'The project or reviewed sources changed.':'The bridge read or update failed.'}
      The watch stopped. Review the sources and start a new watch if needed.</p>`:''}
    ${watch.running?`<p>Check status again for the latest observation. Closing this panel leaves the watch running.</p>
      ${btn('revision-stop','Stop revision watch',{id:watch.watchId})}`:''}
    </section>`:'';
  if(s.mode!=='revision'||!s.source)return status;
  const source=s.source,repositories=s.list.sources.filter(row=>row.kind==='repo'&&liveSource(row));
  const draft=s.revisionDraft??{},review=s.revisionReview;
  if(review){
    const {target,remote,deployment,expiresAt,watch}=review;
    return status+`<section class="ad-card ad-accent" data-revision-review tabindex="-1">
      <h3>Review supplied revisions for ${esc(source.name)}</h3>
      ${source.reference?`<small class="ad-wrap">${esc(source.reference)}</small>`:''}
      <p class="ad-wrap">http://127.0.0.1:${esc(target.port)}/rig/v1/revisions</p>
      <p class="ad-wrap"><strong>${esc(target.repository)} · ${esc(remote.ref)}</strong><br>
        <code>${esc(remote.commit)}</code><br>Reported ${esc(revisionTime(remote.observedAt))}</p>
      ${deployment?`<p class="ad-wrap"><strong>${esc(deployment.service)} · ${esc(deployment.environment)}</strong>
        · ${esc(deployment.deploymentId)}<br><code>${esc(deployment.commit)}</code><br>
        ${esc(deployment.artifact)}<br>Reported ${esc(revisionTime(deployment.observedAt))}</p>`:
        '<p>Branch only. Existing deployment observations stay unchanged.</p>'}
      <p>Rig will record these supplied observations in this project. Verification requires independent evidence.</p>
      <p>${watch?`Allow Rig to read this same bridge and update these observations every ${esc(watch.interval)} seconds for up to ${esc(watch.seconds)} seconds.
        Closing this panel leaves the watch running. Use Check revision watch to stop it.`:'Save once. No further bridge reads.'}</p>
      <small>Review expires ${esc(revisionTime(expiresAt))}.</small>
      <div class="ad-actions">${btn('revision-apply',watch?'Save and start watch':'Save observations',{primary:true,disabled:expiresAt<=Date.now()})}
        ${btn('revision-edit','Edit selection')}${btn('sources','Cancel')}</div></section>`;
  }
  if(!repositories.length)return status+`<div class="ad-card"><p>Add a repository source to compare revisions.</p>${btn('source-add','Add source')}</div>`;
  return status+`<form class="ad-card ad-accent ad-fields" data-ad-form="revision-preview" autocomplete="off">
    <h3>Read revisions for ${esc(source.name)}</h3>
    <p>Use a local bridge reporting the selected repository’s exact, unique name and observations from the last seven days. Rig reads up to 16 KiB from
      <code class="ad-wrap">http://127.0.0.1:&lt;port&gt;/rig/v1/revisions</code> without sending project information or credentials.</p>
    ${select('repositorySourceId','Repository',[['','Choose a repository'],...repositories.map(row=>[row.id,row.name])],
      draft.repositorySourceId??source.remote?.repositorySourceId??'')}
    ${field('port','Bridge port',draft.port,'type="number" required min="1" max="65535"')}
    ${field('ref','Branch',draft.ref??source.remote?.ref,'required maxlength="120" placeholder="main"')}
    <p>For deployment comparisons, enter both fields below. Otherwise the bridge must report only the branch.</p>
    ${field('service','Service',draft.service,'maxlength="120"')}${field('environment','Environment',draft.environment,'maxlength="120"')}
    <label><input type="checkbox" name="watch"> Keep checking after I confirm</label>
    <small>Optional watch settings apply only when checked. A watch runs for up to 15 minutes.
      A failed read, changed source, expired access or daemon restart stops it.</small>
    ${field('interval','Watch interval in seconds (5–300)',draft.interval??30,'type="number"')}
    ${field('seconds','Watch duration in seconds (6–900)',draft.seconds??300,'type="number"')}
    <div class="ad-actions">${submit('Read once for review')}${btn('sources','Cancel')}</div>
  </form>`;
}

function revisionInput(s,form){
  const {repositorySourceId,port,ref,service,environment,interval,seconds}=Object.fromEntries(form);
  s.revisionDraft={repositorySourceId,port,ref,service,environment,interval,seconds};
  if(!repositorySourceId||!ref||!port)throw Error('Choose a repository, port and branch.');
  if(!!service!==!!environment)throw Error('Enter both service and environment or leave both empty.');
  const watch=form.get('watch')==='on'?{interval:Number(interval),seconds:Number(seconds)}:undefined;
  if(watch&&(!Number.isInteger(watch.interval)||watch.interval<5||watch.interval>300))throw Error('Choose an interval of 5 to 300 seconds.');
  if(watch&&(!Number.isInteger(watch.seconds)||watch.seconds<=watch.interval||watch.seconds>900))
    throw Error('Choose a duration longer than the interval and at most 900 seconds.');
  return {sourceId:s.source.id,version:s.source.version,generation:s.list.generation,repositorySourceId,port:Number(port),ref,
    ...(service?{service,environment}:{}),...(watch?{watch}:{})};
}
function matchingReview(s,input,review){
  const {target,remote,deployment,watch}=review??{};
  const repo=s.list.sources.find(source=>source.id===input.repositorySourceId&&source.kind==='repo');
  const observation=row=>row?.repositorySourceId===repo.id&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(row.commit)&&
    Number.isSafeInteger(row.observedAt);
  return repo&&target&&review.verification==='supplied_observation'&&review.generation===s.list.generation&&
    typeof review.previewId==='string'&&review.previewId&&Number.isSafeInteger(review.expiresAt)&&review.expiresAt>Date.now()&&
    ['sourceId','repositorySourceId','port','ref','service','environment'].every(key=>target[key]===input[key])&&
    target.repository===repo.name&&observation(remote)&&remote.ref===input.ref&&
    (input.service?observation(deployment)&&deployment.service===input.service&&deployment.environment===input.environment&&
      deployment.deploymentId&&/^sha256:[a-f0-9]{64}$/.test(deployment.artifact):deployment===undefined)&&
    (input.watch?watch?.seconds===input.watch.seconds&&watch?.interval===input.watch.interval:watch===undefined);
}

function sourcesView(s,t){
  const {esc,btn,field,select,submit}=t;
  const listing=s.list.sources;
  const cards=listing.map((source,index)=>`<article class="ad-card">
    <div class="ad-row"><div><strong>${esc(source.name)}</strong><small>${t.pairingAvailable?'Source '+(index+1)+' · ':''}${esc(sourceKinds.find(([kind])=>kind===source.kind)?.[1]??source.kind)}${s.list.sourceRefs?.[source.id]?' · #'+esc(s.list.sourceRefs[source.id]):''}</small></div>
      <span class="ad-status">${source.mode==='snapshot'?'Snapshot':'Reference only'}</span></div>
    ${source.reference?`<p class="ad-wrap">${esc(source.reference)}</p>`:''}
    ${source.revision?`<small class="ad-wrap">Revision ${esc(source.revision)}</small>`:''}
    ${source.tracking?`<p>${source.tracking.status==='waiting'?'Tracking paused until the selected files and Git HEAD can be verified.':'Tracking local Git HEAD and selected files.'}
      <small>${esc(source.tracking.fileCount)} selected · Last checked ${esc(new Date(source.tracking.checkedAt).toLocaleString())}</small></p>`:''}
    ${t.lineList(source.gaps)}
    <div class="ad-actions">
      ${['folder','repo'].includes(source.kind)?btn('scan-open','Scan local files',{id:source.id}):''}
      ${source.tracking?btn('tracking-stop','Stop tracking',{id:source.id}):''}
      ${source.kind==='service'&&source.mode==='reference'&&liveSource(source)?btn('revision-open','Read revisions',{id:source.id}):''}
      ${s.hasTask?btn('import-open','Use saved snapshots',{id:source.id}):''}${btn('remove-open','Remove',{id:source.id})}
    </div></article>`).join('');
  const add=`<form class="ad-fields" data-ad-form="source-preview">
      ${select('kind','Source kind',sourceKinds,'repo')}${field('name','Name','','required maxlength="160"')}
      ${field('reference','Reference','','maxlength="360" placeholder="Repository label or HTTPS URL"')}
      ${field('scope','Subdirectory','','maxlength="180" placeholder="Optional relative path"')}
      <div class="ad-actions">${submit('Review source')}${btn('sources','Cancel')}</div>
    </form>`;
  const pending=s.sourcePreview?.source;
  const scan=s.scan;
  const preview=pending?`<section class="ad-card ad-accent"><h3>Review source</h3>
      <strong>${esc(pending.name)}</strong><p>${esc(pending.reference??'Local reference')} · ${esc(pending.kind)}</p>
      ${pending.scope?`<p class="ad-wrap">Subdirectory ${esc(pending.scope)}</p>`:''}
      <p>Save a reference now. Choose what to read after adding it.</p>
      <div class="ad-actions">${btn('source-apply','Add reviewed source',{primary:true})}${btn('sources','Cancel')}</div>
    </section>`:'';
  const scanView=scan?`<form class="ad-card ad-accent" data-ad-form="scan-apply">
      <h3>Select files to acquire</h3><p class="ad-wrap">${esc(scan.root)}</p><small>${esc(scan.limits)}</small>
      ${scan.truncated?'<p class="ad-caution">The listing reached its limit. Select files from the available list.</p>':''}
      <div class="ad-checklist" aria-label="Available local files">${scan.files.map(name=>
        `<label><input name="files" type="checkbox" value="${esc(name)}"><span>${esc(name)}</span></label>`).join('')}</div>
      ${s.source?.kind==='repo'?`<label><input type="checkbox" name="track"> Track this selection on this device</label>
        <small>While Rig is running, recheck local Git HEAD and these files. Tracking resumes after restart. A new scan replaces the previous selection.</small>`:''}
      <div class="ad-actions">${submit('Acquire selected files')}${btn('sources','Cancel')}</div>
    </form>`:'';
  const edit=s.source&&s.mode==='scan'&&!scan?`<form class="ad-card ad-accent" data-ad-form="scan-preview">
      <h3>List files in ${esc(s.source.name)}</h3>
      ${field('root','Absolute directory','','maxlength="1024" placeholder="Leave blank for the project’s linked directory"')}
      <p>Review the candidate names before importing their contents.</p>
      <div class="ad-actions">${submit('List candidate files')}${btn('sources','Cancel')}</div>
    </form>`:'';
  const importView=s.source&&s.mode==='import'?`<form class="ad-card ad-accent" data-ad-form="import-apply">
      <h3>Use saved snapshots for ${esc(s.source.name)}</h3>
      ${s.files.length?`<div class="ad-checklist">${s.files.map(file=>
        `<label><input type="checkbox" name="files" value="${esc(file.fileId)}"><span>${esc(file.name)}</span></label>`).join('')}</div>`:
        '<p>No private snapshots are available in this task. Import them through Files.</p>'}
      <div class="ad-actions">${s.files.length?submit('Map selected snapshots'):''}${btn('sources','Cancel')}</div>
    </form>`:'';
  const remove=s.mode==='remove'&&s.source?`<section class="ad-card ad-accent"><h3>Remove ${esc(s.source.name)}?</h3>
      <p>Remove its snapshots and relationships from this project map.</p>
      <div class="ad-actions">${btn('source-remove','Remove source',{primary:true})}${btn('sources','Cancel')}</div>
    </section>`:'';
  const intake=s.mode==='intake'?`<form class="ad-card ad-accent ad-fields" data-ad-form="intake-import">
      <h3>Import a local event</h3>
      ${t.area('event','Event JSON','','maxlength="240000"')}
      <label>Or choose a JSON file<input name="file" type="file" accept=".json,application/json"></label>
      <details><summary>Event fields</summary><p>Provide a CloudEvent with specversion 1.0, id, source and type. The data object holds a reference, title and one to ten inputs with kind and text.</p></details>
      <div class="ad-actions">${submit('Import event')}${btn('sources','Cancel')}</div>
    </form>`:'';
  return `<div class="ad-section"><div class="ad-row"><div><h3>Project sources</h3><p>Choose what Rig can map from this project.</p>
      ${listing.some(source=>source.kind==='service'&&source.mode==='reference'&&liveSource(source))?'':
        '<small>To compare revisions from a local bridge, add a repository and a service reference.</small>'}</div>
      <div class="ad-actions">${listing.some(source=>source.kind==='repo'&&liveSource(source))?btn('forge-review','Compare tracked commits'):''}${btn('revision-status','Check revision watch')}${s.intakeAvailable?btn('intake-open','Import event'):''}${btn('source-add','Add source',{primary:s.mode!=='add'})}</div></div>
    ${forgeControls(s,t)}${revisionControls(s,t)}
    ${s.mode==='add'&&!pending?add:''}${preview}${scanView}${edit}${importView}${remove}${intake}
    ${s.summary?`<p class="ad-note">${esc(s.summary)}</p>`:''}
    ${s.intakeReceived?btn('intake-inbox','Open inbox'):''}
    <div class="ad-cards">${cards||'<p class="ad-empty">No sources have been added to this project.</p>'}</div>
  </div>`;
}

function citations(rows,t){
  const {esc}=t;
  return rows?.length?`<div class="ad-evidence">${rows.map(cite=>`<article class="ad-card">
    <strong>${esc(cite.path??'Source record')}${cite.line?' · line '+esc(cite.line):''}</strong>
    <small>${esc([cite.revision,cite.freshness].filter(Boolean).join(' · '))}</small>
    ${cite.note?`<p>${esc(cite.note)}</p>`:''}${cite.excerpt?`<pre tabindex="0">${esc(cite.excerpt)}</pre>`:''}
  </article>`).join('')}</div>`:'<p>No cited records.</p>';
}

function graphView(s,t){
  const {esc,btn,field,select,submit}=t;
  const details=s.detail;
  const results=s.relationships;
  const graph=s.nodes;
  const nodeLabel=(node,selected=false)=>btn('graph-node',node.name+' · '+formatted(node.kind),{id:node.id,selected});
  const graphRows=details?.node&&results?results.edges.map(edge=>{
    const outgoing=edge.from===details.node.id;
    const neighbor=results.nodes.find(node=>node.id===(outgoing?edge.to:edge.from));
    return neighbor?`<div class="ad-relation"><span>${outgoing?'→':'←'} ${esc(formatted(edge.kind))}</span>
      ${nodeLabel(neighbor)} ${btn('graph-edge',edge.certainty,{id:edge.id,selected:s.edge?.edge?.id===edge.id})}</div>`:'';
  }).join(''):'';
  const map=details?.node?`<div class="ad-map ${s.graphMode==='list'?'ad-map-list':''}">
      <div class="ad-map-origin">${nodeLabel(details.node,true)}</div><div class="ad-map-links">
      ${graphRows||'<p>No relationships in the selected direction.</p>'}</div></div>`:
    '<p class="ad-empty">Select a mapped entity to see its relationships and evidence.</p>';
  const impact=s.impact;
  const selected=impact?.paths?.[s.selectedPath??0];
  const gapCounts=new Map();
  for(const {gap,sourceId} of impact?.coverage?.sourceGaps??[]){
    if(!gapCounts.has(gap))gapCounts.set(gap,new Set());
    gapCounts.get(gap).add(sourceId);
  }
  const impactContent=impact?`<section class="ad-card ad-impact">
    <div class="ad-row"><div><h3>${impact.runId?'Impact analysis':'Impact preview'}</h3>
      <p>${esc(impact.node.name)} · ${esc(impact.depth)} ${impact.depth===1?'hop':'hops'} · ${esc(formatted(impact.direction))}</p></div>
      ${impact.runId?btn('impact-cancel','Close analysis'):btn('impact-run','Keep this analysis',{primary:true})}</div>
    ${impact.change?`<p>${esc(impact.change)}</p>`:''}
    <p>${esc(impact.coverage.reason)}</p>
    <small>${esc(impact.coverage.serviceCount)} services · ${esc(impact.coverage.relationshipsChecked)} relationships checked${impact.coverage.unresolved?' · '+esc(impact.coverage.unresolved)+' unresolved':''}</small>
    ${impact.coverage.truncated?'<p class="ad-caution">The analysis reached its traversal limit.</p>':''}
    ${t.lineList([...gapCounts].map(([gap,sources])=>sources.size>1?sources.size+' sources · '+gap:gap))}
    ${impact.paths.length?`<div class="ad-impact-grid"><div class="ad-stack" aria-label="Impact paths">
        ${impact.paths.map((entry,index)=>btn('impact-path',entry.service.name+(entry.environment?' · '+entry.environment:'')+' · '+entry.hops+' '+(entry.hops===1?'hop':'hops'),{id:index,selected:selected===entry})).join('')}
        ${impact.cursor?btn('impact-more','More paths'):''}</div>
      <div class="ad-stack"><strong>${esc(selected.classification)}</strong>
        ${selected.transitions.map(step=>{
          const source=step.edge.from===step.from.id?step.from:step.to;
          const target=step.edge.to===step.to.id?step.to:step.from;
          return `<div class="ad-transition">${nodeLabel(source)}<span aria-hidden="true">→</span>${nodeLabel(target)}
            <small>${esc(step.edge.kind)} · ${esc(step.freshness)} · ${esc(step.flow)}${step.environment?' · '+esc(step.environment):''}</small></div>`;
        }).join('')}
        ${citations(selected.transitions.flatMap(step=>step.evidence),t)}</div></div>`:'<p>No service paths found in this scope.</p>'}
    </section>`:'';
  const impactForm=s.impactForm&&details?.node?`<form data-ad-form="impact-preview" class="ad-card ad-accent ad-fields">
      <h3>Analyze change impact for ${esc(details.node.name)}</h3>
      ${select('direction','Direction',directions,s.direction)}${select('depth','Service hops',[['1','1'],['2','2'],['3','3']],'1')}
      ${field('change','Proposed change','','maxlength="1800" placeholder="What is changing?"')}
      ${field('environment','Environment','','maxlength="60" placeholder="Optional"')}
      <div class="ad-actions">${submit('Preview impact')}${btn('impact-close','Cancel')}</div></form>`:'';
  return `<div class="ad-section">
    <div class="ad-row"><div><h3>Knowledge map</h3><p>Map generation ${esc(s.list.generation)}</p></div>
      <div class="ad-actions">${btn('map-mode','Map',{id:'map',selected:s.graphMode!=='list'})}${btn('map-mode','List',{id:'list',selected:s.graphMode==='list'})}</div></div>
    <div class="ad-graph-shell"><aside aria-label="Mapped entities" class="ad-entities">
      ${graph.nodes.map(node=>nodeLabel(node,details?.node?.id===node.id)).join('')||'<p>No mapped entities.</p>'}
      ${graph.cursor?btn('graph-more','Load more entities'):''}</aside>
      <div class="ad-stack ad-graph-main">${details?.node?`<div class="ad-row"><div><h3>${esc(details.node.name)}</h3>
          <small>${esc([formatted(details.node.kind),details.node.environment,details.node.version].filter(Boolean).join(' · '))}</small></div>
        ${btn('impact-open','Analyze impact',{primary:true})}</div>
        <div class="ad-actions" aria-label="Relationship direction">${directions.map(([value,name])=>btn('graph-direction',name,{id:value,selected:value===s.direction})).join('')}</div>`:''}
        ${map}${results?.cursor?btn('graph-neighbor-more','Load more relationships'):''}
        ${details?`<details class="ad-card" ${s.edge?'open':''}><summary>${s.edge?'Selected relationship evidence':'Selected entity evidence'}</summary>
          ${s.edge?`<p>${esc(s.edge.edge.kind)} · ${esc(s.edge.edge.certainty)} · ${esc(s.edge.edge.propagation)}</p>`:''}
          ${citations((s.edge??details).evidence,t)}</details>`:''}
        ${impactForm}${impactContent}</div></div>
  </div>`;
}

function identityLabel(route){
  const pin=route.pin;
  return route.model+(pin?.reportedModel?' · reported model '+pin.reportedModel:'')+
    (pin?.deploymentRevision?' · deployment '+pin.deploymentRevision:'');
}
function validChatRoute(route){
  if(!route||![route.destination,route.model].every(value=>typeof value==='string'&&value.trim()&&
    value.isWellFormed()&&!/[\p{Cc}\p{Cf}]/u.test(value)))return false;
  try{
    const url=new URL(route.destination);
    return !url.username&&!url.password&&!url.search&&!url.hash&&(url.protocol==='https:'||
      url.protocol==='http:'&&['127.0.0.1','[::1]'].includes(url.hostname));
  }catch{return false}
}

function shortlistView(s,{btn,esc}){
  const {canAnswer,canReview,results}=s.research;
  if(!results.length)return '';
  const {preview,ordinals,answer}=s.shortlist??{};
  if(answer)return `<section class="ad-card ad-accent" role="status" data-research-answer>
    <h4>Chat synthesis · ${answer.usedFallback?'Fallback assignment · ':'Chat assignment · '}<bdi>${esc(answer.model)}</bdi></h4>
    ${ordinals.length?`<blockquote class="ad-wrap">${esc(answer.text)}</blockquote>
      ${answer.quotes.map((quote,i)=>`<p class="ad-wrap" data-cited-span><strong>Evidence ${esc(ordinals[i])}</strong> · <q>${esc(quote)}</q></p>`).join('')}
      <p>Check evidence ${esc(ordinals.join(', '))} and the cited revisions before relying on this answer.</p>`:
      '<p>Chat could not support an answer from these passages.</p>'}
    <small>No actions were taken.</small></section>`;
  if(ordinals)return `<div class="ad-card" role="status" data-research-shortlist>
    <h4>Experimental Chat shortlist</h4>
    ${ordinals.length?`<p>Chat suggested evidence ${esc(ordinals.join(', '))}. Check the highlighted passages and their revisions before relying on them.</p>`:
      '<p>Chat abstained. No passages were selected.</p>'}</div>`;
  if(!preview)return canAnswer===true||canReview===true?`<div class="ad-actions">
    ${canAnswer===true?btn('research-answer','Answer with Chat',{primary:true}):''}
    ${canReview===true?btn('research-review','Review Chat shortlist request'):''}
    <small>Review the destination, question and passages before sending.</small></div>`:'';
  const answering=preview.purpose==='answer';
  return `<section class="ad-card" data-research-preview tabindex="-1" aria-label="Review Chat ${answering?'answer':'shortlist'} request">
    <h4>Send this evidence to Chat?</h4>
    <p class="ad-wrap">Destination · <bdi>${esc(preview.destination)}</bdi></p>
    <p class="ad-wrap">Model · <bdi>${esc(identityLabel(preview))}</bdi></p>
    ${preview.fallback?`<p class="ad-wrap">Fallback model · <bdi>${esc(identityLabel(preview.fallback))}</bdi><br>
      Fallback destination · <bdi>${esc(preview.fallback.destination)}</bdi></p>
      <small>If the first model is unavailable, the fallback can receive the same question and passages.</small>`:''}
    <small>${answering?'Chat will use these passages to draft a cited answer. You can check each citation.':
      'Chat will receive this question and these numbered passages once. Its suggestions only highlight evidence for review.'}</small>
    ${s.question!==preview.question?`<strong>Original question</strong><blockquote class="ad-wrap">${esc(s.question)}</blockquote>`:''}
    <strong>${s.question!==preview.question?'Resolved question for Chat':'Question'}</strong><blockquote class="ad-wrap">${esc(preview.question)}</blockquote>
    ${preview.passages.map(({ordinal,text})=>`<div><strong>Evidence ${ordinal}</strong><blockquote class="ad-wrap">${esc(text)}</blockquote></div>`).join('')}
    <div class="ad-actions">${btn('research-cancel','Cancel')}${btn(answering?'research-answer-confirm':'research-select','Send once to Chat',{primary:true})}</div>
  </section>`;
}

async function shortlistAction(s,action,call){
  const {turnId,canReview,canAnswer,modelQuestion,results}=s.research;
  if(action==='research-cancel'){
    const previewId=s.shortlist?.preview?.previewId;
    delete s.shortlist;
    if(previewId)await call('research.cancel',{turnId,previewId});
    return;
  }
  const answering=action==='research-answer'||action==='research-answer-confirm';
  if((answering?canAnswer:canReview)!==true||!results.length)throw Error('Search again for eligible evidence.');
  if((action==='research-review'||action==='research-answer')&&!s.shortlist){
    const preview=await call('research.review',{turnId,...(answering&&{purpose:'answer'})});
    const expected=answering?modelQuestion:s.question;
    if(preview?.version!==1||![preview.previewId,preview.previewDigest,preview.destination,preview.model,expected]
      .every(value=>typeof value==='string'&&value.trim())||
      (answering?preview.purpose!=='answer'||!validChatRoute(preview)||
        preview.fallback!==undefined&&!validChatRoute(preview.fallback):
        preview.purpose!==undefined&&preview.purpose!=='select'||preview.fallback!==undefined)||
      preview.question!==expected||!Array.isArray(preview.passages)||preview.passages.length!==results.length||
      preview.passages.some((p,i)=>p?.ordinal!==i+1||typeof p.text!=='string'||!p.text.trim()||p.text!==results[i].excerpt))
      throw Error('The preview does not match this evidence.');
    s.shortlist={preview};return;
  }
  const preview=s.shortlist?.preview;
  if((action==='research-select'||action==='research-answer-confirm')&&preview&&answering===(preview.purpose==='answer')){
    const {previewId,previewDigest,passages}=preview;
    delete s.shortlist;
    const result=await call(answering?'research.answer':'research.select',{turnId,previewId,previewDigest});
    const allowed=new Set(passages.map(p=>p.ordinal));
    if(result?.version!==1||!Array.isArray(result.ordinals)||result.ordinals.length>3||
      result.ordinals.some(n=>!allowed.has(n))||new Set(result.ordinals).size!==result.ordinals.length)
      throw Error('Chat returned invalid citations.');
    const {ordinals}=result;
    if(answering){
      const {model,text,usedFallback,quotes}=result;
      if(!Array.isArray(quotes)||quotes.length!==ordinals.length||
        quotes.some((quote,i)=>typeof quote!=='string'||!quote.trim()||!passages[ordinals[i]-1].text.includes(quote)))
        throw Error('The cited text differs from the reviewed passages.');
      if((usedFallback!==undefined&&typeof usedFallback!=='boolean')||typeof model!=='string'||
        model!==(usedFallback?preview.fallback?.model:preview.model)||typeof text!=='string'||
        (ordinals.length?!text.trim():text!==''))throw Error('Chat returned an invalid answer.');
      s.shortlist={ordinals,answer:{model,text,usedFallback,quotes}};
    }else s.shortlist={ordinals};
    return;
  }
  throw Error('Review the current request before sending.');
}

export function resourceMethod(row){
  if(typeof row?.name!=='string')return;
  const marked=row.name.startsWith('Tool read - ');
  if(row.readMethod===undefined&&!marked)return 'resources/read';
  if(row.readMethod==='tools/call'&&marked&&row.mimeType==='text/plain')return 'tools/call · rig_read_record (read-only)';
}

function researchSources(s,{btn,field,submit,esc}){
  if(s.research.canBrowseResources!==true||s.shortlist?.preview)return '';
  const review=s.researchResource;
  const endpoint=item=>`<bdi>${esc(item.source)}</bdi> · ${esc(item.protocol)} · <code>${esc(item.endpoint)}</code>`;
  const entry=item=>`<strong><bdi>${esc(item.name)}</bdi></strong> · ${esc(item.mimeType)}<br>${endpoint(item)}
    <br>Method · ${esc(resourceMethod(item))}`;
  const quote=review?.passages;
  const panel=!review?'':quote?`
    <h4>Unverified source text</h4>
    <p class="ad-wrap">${entry(review)}</p>
    <small>Read once · ${esc(new Date(review.observedAt).toISOString())}</small>
    <p class="ad-wrap">Stamp · <code>${esc(review.stamp)}</code></p>
    <p>${review.status==='matched'?'Matching excerpts for inspection.':review.status==='limited'?
      'No excerpts could be shown within the reading limits.':'No matching passage in this resource.'}
      ${review.limited?'Coverage is limited. Some text may be missing.':''}</p>
    ${quote.map(row=>`<article><small>${row.endLine===row.line?'Line '+row.line:'Lines '+row.line+'–'+row.endLine}</small>
      <pre class="ad-wrap" dir="auto">${esc(row.text)}</pre></article>`).join('')}
    <p>Permission consumed. These excerpts stay out of saved work, Chat and follow-up questions.</p>`:
    review.resources?`<h4>Choose one text resource</h4>
      <p>Rig rechecks the catalog and uses the displayed method once for the selected record. Its contents are untrusted.</p>
      ${review.resources.map((row,i)=>`<article class="ad-card ad-fields">
        <p class="ad-wrap">${entry(row)}</p>
        <div class="ad-actions">${btn('research-resource-read',row.readMethod?'Call rig_read_record once for '+row.name:'Read '+row.name+' once',{id:String(i)})}</div>
      </article>`).join('')||'<p>No matching text resources. Change or clear the filter to try again.</p>'}
      ${review.omittedResources?`<p>${review.omittedResources} additional resources omitted. Narrow the filter and review again.</p>`:''}`:
    `<h4>Review configured sources</h4>
      <ul>${review.sources.map(row=>`<li class="ad-wrap">${endpoint(row)}</li>`).join('')}</ul>
      <p>Allow these endpoints to list names and metadata once. No resource contents or tools are requested.</p>
      ${btn('research-discover','List names once')}`;
  return `<form class="ad-card ad-fields" data-ad-form="research-sources">
    <h4>Check a connected source</h4>
    <p>Rig matches this question and any filter on this device. Connectors receive neither. Excerpts are for private inspection only.</p>
    ${field('resourceFilter','Filter by title or source (optional)',s.researchFilter??'','maxlength="96" autocomplete="off" spellcheck="false"')}
    <div class="ad-actions">${submit('Review sources')}
      <span hidden data-resource-stop>${btn('research-resource-cancel','Cancel request')}</span></div>
    ${review?`<section data-research-resources class="ad-fields" tabindex="-1">
      ${panel}<small>Expires ${esc(new Date(review.expiresAt).toISOString())}</small>
      <div class="ad-actions">${btn('research-resource-dismiss','Dismiss')}</div></section>`:''}
  </form>`;
}

const resourceFields=['source','endpoint','protocol'];
const sameResource=(a,b,fields)=>fields.every(key=>a?.[key]===b?.[key]);
const token=value=>typeof value==='string'&&!!value.trim();
async function resourceAction(s,action,id,form,call){
  const turn=s.research,review=s.researchResource,filter=form.get('resourceFilter').trim();
  delete s.researchResource;
  const stale=()=>{throw Error('The source review changed or expired. Review the sources again.')};
  if(!turn?.canBrowseResources||!turn.turnId)stale();
  if(filter&&(filter.length>96||!/^[\p{L}\p{N} ._-]+$/u.test(filter)||!/[\p{L}\p{N}]/u.test(filter)))
    throw Error('Use up to 96 characters with at least one letter or number. Spaces, dots, hyphens and underscores are allowed.');
  const discover=action==='research-discover',read=action==='research-resource-read';
  const {turnId}=turn;
  const fresh=record=>record?.version===1&&record.turnId===turnId&&Number.isSafeInteger(record.expiresAt)&&
    record.expiresAt>Date.now()&&record.expiresAt<=8640000000000000;
  if((discover||read)&&(!fresh(review)||review.filter!==filter))stale();
  const selected=read?review.resources?.[Number(id)]:undefined;
  if(discover&&!token(review.connectorToken)||read&&(!resourceMethod(selected)||String(Number(id))!==id||!token(selected.resourceToken)))stale();
  const result=await call(read?'research.resourceRead':'research.resources',{turnId,...(filter&&{resourceFilter:filter}),
    ...(discover&&{connectorToken:review.connectorToken}),...(read&&{resourceToken:selected.resourceToken}),
    ...(read&&selected.readMethod&&{readMethod:selected.readMethod})});
  if(s.research!==turn||!fresh(result)||(discover||read)&&!fresh(review))stale();
  if(read){
    const {status,passages,limited,observedAt,stamp}=result;
    if(!sameResource(selected,result,[...resourceFields,'name','mimeType','readMethod'])||!Number.isSafeInteger(observedAt)||
      observedAt<1||observedAt>result.expiresAt||typeof stamp!=='string'||!/^[0-9a-f]{64}$/.test(stamp)||typeof limited!=='boolean'||
      status==='limited'&&!limited||status==='no_match'&&limited||
      !['matched','no_match','limited'].includes(status)||!Array.isArray(passages)||passages.length>5||
      (status==='matched')!==!!passages.length||passages.some(p=>!Number.isSafeInteger(p?.line)||p.line<1||
        !Number.isSafeInteger(p.endLine)||p.endLine<p.line||!token(p.text)||p.text.length>320))stale();
  }else{
    const {sources,resources,connectorToken,omittedResources}=result;
    if(result.passages!==undefined||!Array.isArray(sources)||!sources.length||sources.length>8||sources.some(item=>!token(item?.source)||
      !['current','legacy'].includes(item.protocol)||!/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}\/mcp$/.test(item.endpoint))||
      new Set(sources.map(item=>item.source)).size!==sources.length||!discover&&(!token(connectorToken)||resources))stale();
    if(discover&&(sources.length!==review.sources.length||sources.some((row,i)=>!sameResource(row,review.sources[i],resourceFields))||
      !Array.isArray(resources)||resources.length>32||!Number.isSafeInteger(omittedResources)||omittedResources<0||
      resources.some(item=>!token(item?.name)||!resourceMethod(item)||!token(item.resourceToken)||!['text/plain','text/markdown','application/json'].includes(item.mimeType)||
        !sources.some(row=>sameResource(row,item,resourceFields)))||new Set(resources.map(item=>item.resourceToken)).size!==resources.length||
      new Set(resources.map(item=>JSON.stringify([item.source,item.name]))).size!==resources.length))stale();
  }
  s.researchResource={...result,filter};
}

const directKinds=[
  ['github_issue','GitHub issue'],['github_pull','GitHub pull request'],
  ['gitlab_issue','GitLab issue'],['jira_issue','Jira Cloud issue'],['confluence_page','Confluence page']
];

// Keep validation feedback local. A failed relay or daemon call must never
// populate the form with a provider's error message.
export class DirectFormError extends Error {
  constructor(field,message){
    super(message);
    this.field=field;
  }
}

function matchesSource(source,form){
  return source&&source.provider===form.get('provider')&&String(source.port)===form.get('port')&&
    source.project===form.get('project')&&(source.tenant??null)===form.get('tenant')&&
    (source.number===undefined||String(source.number)===form.get('number'));
}

export function directFields(form,sources){
  const {provider,tenant,project}=form.elements;
  form.dataset.directProvider=provider.value;
  const jira=provider.value==='jira_issue',gitlab=provider.value==='gitlab_issue',page=provider.value==='confluence_page';
  const needsTenant=jira||page;
  form.querySelector('[data-direct-tenant]').hidden=!needsTenant;
  tenant.disabled=!needsTenant;
  tenant.required=needsTenant;
  if(!needsTenant)tenant.value='';
  const picker=form.elements.recordSource;
  if(picker?.value&&!matchesSource(sources?.find(row=>row.id===picker.value),new FormData(form)))picker.value='';
  form.querySelector('[data-direct-project]').textContent=page?'Numeric space ID':jira?'Project key':gitlab?'Numeric project ID':'Repository';
  project.placeholder=jira?'OPS':gitlab||page?'42':'owner/repository';
  project.inputMode=page||gitlab?'numeric':'text';
  form.querySelector('[data-direct-number]').textContent=page?'Page ID':jira?'Issue number without project key':
    gitlab?'Issue number in project (IID)':provider.value==='github_pull'?'Pull request number':'Issue number';
}

function directView(s,{btn,field,select,submit,esc}){
  if(s.research.canReadDirect!==true||s.shortlist?.preview)return '';
  const review=s.researchDirect,target=review?.target;
  const page=target?.provider==='confluence_page';
  const properties='required autocomplete="off" spellcheck="false" autocapitalize="none"';
  const number=properties+' inputmode="numeric" pattern="[1-9][0-9]*"';
  const passages=review?.passages;
  const compact=s.research.results.length&&!s.research.directSources?.length;
  const label='Read one issue, pull request or page';
  return `${compact?`<details class="ad-card" data-manual-source ${review?'open':''}><summary>${label}</summary>`:''}
    <form class="${compact?'':'ad-card '}ad-fields" data-ad-form="research-direct-review" autocomplete="off" novalidate>
    ${compact?'':'<h4>'+label+'</h4>'}
    <p>Use an approved local test relay. Review the exact GET before reading the title, body and reported status. Your question stays on this device. Never enter credentials.</p>
    ${s.research.directSources?.length?select('recordSource','Saved sources, ranked for this question',
      [['','Enter manually'],...s.research.directSources.map(row=>[row.id,row.id+' · '+directKinds.find(([key])=>key===row.provider)[1]+
        ' · '+(row.tenant?row.tenant+'/':'')+row.project+(row.number?' #'+row.number:'')+' · '+row.reason])],review?.recordSource):''}
    ${select('provider','Record type',directKinds,target?.provider)}
    ${field('port','Relay port on 127.0.0.1',target?.port??'',number+' maxlength="5" placeholder="1024–65535"')}
    <div data-direct-tenant hidden>${field('tenant','Tenant before .atlassian.net',target?.tenant??'','disabled maxlength="63" placeholder="example" autocomplete="off" spellcheck="false" autocapitalize="none"')}</div>
    <label><span data-direct-project>Repository</span><input name="project" value="${esc(target?.project??'')}" maxlength="140" ${properties}></label>
    <label><span data-direct-number>Issue number</span><input name="number" value="${esc(target?.number??'')}" maxlength="16" ${number}></label>
    <div class="ad-actions">${submit('Review local GET')}
      <span hidden data-direct-stop>${btn('research-direct-cancel','Cancel request')}</span></div>
    ${review?`<section data-research-direct class="ad-fields" tabindex="-1" aria-label="Local relay record">
      <h4>${review.blocked?'Record withheld':passages?'Unverified relay excerpts':'Review one local read'}</h4>
      <p class="ad-wrap">${esc(directKinds.find(([key])=>key===target.provider)[1])} · ${page?
        `Tenant ${esc(target.tenant)} · Space ${esc(target.project)} · Page ${target.number}`:
        esc(target.project)+(target.tenant?`-${target.number} · ${esc(target.tenant)}.atlassian.net`:` #${target.number}`)}</p>
      <code class="ad-wrap">GET ${esc(review.endpoint)}</code>
      ${passages?`<small>Record ID ${esc(review.recordId)} · Reported update ${esc(review.updatedAt)} · Read ${esc(new Date(review.observedAt).toISOString())}</small>
        <p class="ad-wrap">Stamp · <code>${esc(review.stamp)}</code></p>
        <p>${esc(review.changeNote)}</p>
        ${page&&review.pageVersion?`<p>Relay reports page version ${review.pageVersion} · State “current”. Rig cannot verify freshness or access on Confluence.</p>`:
          review.recordState?'<p>Reported state · '+esc(review.recordState.replaceAll('_',' '))+'. Verify the outcome separately.</p>':''}
        ${review.blocked?'<p>Text and reported state are withheld. Verify the record independently.</p>':`<p>${review.status==='matched'?'Matching excerpts from the title and body.':review.status==='limited'?
          'No excerpts could be shown within the reading limits.':'No matching passage in the title or body.'}
          ${review.limited?'Coverage is limited. Some text may be missing.':''}</p>`}
        ${page&&passages.length?'<small>Line 1 is the title. Page text starts at line 3. Only matching excerpts are shown.</small>':''}
        ${passages.map(row=>`<article><small>${row.endLine===row.line?'Line '+row.line:'Lines '+row.line+'–'+row.endLine}</small>
          <pre class="ad-wrap" dir="auto">${esc(row.text)}</pre></article>`).join('')}
        <p>Permission consumed. Excerpts stay out of Chat, saved work and follow-up questions.</p>`:
        page?'<p>Allow one GET to your local test relay for a synthetic public page. The relay receives the tenant, space and page IDs and may log them. A paired relay receives its session authorization and can check the linked assignment before and after fetching the page. Rig keeps your question local, searches the title and plain page text and shows the reported state and page version separately. Comments and attachments are excluded.</p>':
        '<p>Allow this request once. A paired relay receives its session authorization. Rig keeps your question local and searches the title and body only. The reported status is shown separately. Comments and attachments are excluded.</p>'}
      <small>Expires ${esc(new Date(review.expiresAt).toISOString())}</small>
      <div class="ad-actions">${btn('research-direct-dismiss','Dismiss')}${passages?'':btn('research-direct-read','Read record once',{primary:true})}</div>
    </section>`:''}
  </form>${compact?'</details>':''}`;
}

function directInput(form,sources){
  const invalid=(field,message)=>{throw new DirectFormError(field,message)};
  const integer=(field,message)=>{
    const value=form.get(field);
    if(typeof value!=='string'||!/^[1-9]\d{0,15}$/.test(value)||!Number.isSafeInteger(Number(value)))invalid(field,message);
    return Number(value);
  };
  const provider=form.get('provider'),project=form.get('project'),tenant=form.get('tenant');
  if(!directKinds.some(([key])=>key===provider)||(!['jira_issue','confluence_page'].includes(provider)&&tenant!==null))
    invalid('provider','Choose a supported record type and re-enter its target.');
  const portMessage='Enter a local relay port from 1024 to 65535.';
  const port=integer('port',portMessage);
  if(port<1024||port>65535)invalid('port',portMessage);
  const number=integer('number',provider==='confluence_page'?'Enter a positive numeric page ID without leading zeros.':
    provider==='github_pull'?'Enter a positive pull request number without leading zeros.':
    'Enter a positive issue number without a project key or leading zeros.');
  const recordSource=form.get('recordSource')??'';
  if(recordSource&&!matchesSource(sources?.find(row=>row.id===recordSource),form))
    invalid('recordSource','The saved source and target differ. Choose the source again or enter the target manually.');
  let path;
  if(['jira_issue','confluence_page'].includes(provider)&&
      (typeof tenant!=='string'||tenant.startsWith('xn--')||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(tenant)))
    invalid('tenant','Enter the lowercase tenant name before .atlassian.net, using letters, digits and interior hyphens.');
  if(provider==='confluence_page'){
    integer('project','Enter a positive numeric Confluence space ID without leading zeros.');
    path='/rig/v1/confluence/'+tenant+'/spaces/'+project+'/pages/'+number;
  }else if(provider==='jira_issue'){
    if(typeof project!=='string'||!/^[A-Z][A-Z0-9]{1,31}$/.test(project))
      invalid('project','Enter a Jira project key of 2–32 uppercase letters or digits, starting with a letter.');
    path='/rest/api/3/issue/'+project+'-'+number;
  }else if(provider==='gitlab_issue'){
    integer('project','Enter a positive numeric GitLab project ID without leading zeros.');
    path='/api/v4/projects/'+project+'/issues/'+number;
  }else{
    if(typeof project!=='string'||!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_][a-z0-9_.-]{0,99}$/i.test(project)||
      project.includes('..')||project.endsWith('.'))
      invalid('project','Enter a GitHub repository as owner/repository without a URL or trailing dot.');
    path='/repos/'+project+(provider==='github_pull'?'/pulls/':'/issues/')+number;
  }
  return {recordSource,target:{provider,port,project,number,...(tenant&&{tenant})},endpoint:'http://127.0.0.1:'+port+path};
}

export const directRemaining=review=>review&&Date.now()>=review.started?
  Math.min(review.until-performance.now(),review.expiresAt-Date.now()):0;
export const forgeRemaining=directRemaining;

async function directAction(s,action,form,call){
  const review=s.researchDirect,turn=s.research,read=action==='research-direct-read';
  delete s.researchDirect;
  const stale=()=>{throw Error('This record review changed or expired. Review the local GET again.')};
  if(turn?.canReadDirect!==true||!turn.turnId||s.shortlist?.preview)stale();
  const {target,endpoint,recordSource}=directInput(form,turn.directSources),{turnId}=turn;
  const started=read?review?.started:Date.now(),until=read?review?.until:performance.now()+60_000;
  const same=row=>row?.version===1&&row.turnId===turnId&&row.endpoint===endpoint&&
    sameResource(row.target,target,Object.keys(target))&&Object.keys(row.target).length===Object.keys(target).length&&
    Number.isSafeInteger(row.expiresAt)&&row.expiresAt<=Date.now()+60_000&&directRemaining({...row,started,until})>0;
  const validToken=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
  if(read&&(!same(review)||recordSource!==review.recordSource||!validToken(review.directToken)))stale();
  const result=await call(read?'research.directRead':'research.directReview',read?{turnId,directToken:review.directToken}:{turnId,target});
  if(s.research!==turn||!same(result))stale();
  const common={version:1,turnId,target,endpoint,recordSource,started,until,expiresAt:result.expiresAt};
  const page=target.provider==='confluence_page';
  if(!read){
    const fields=['title','description','record_state',...(page?['page_version']:[])];
    if(!validToken(result.directToken)||result.passages!==undefined||result.recordState!==undefined||result.pageVersion!==undefined||
      JSON.stringify(result.fields)!==JSON.stringify(fields))stale();
    s.researchDirect={...common,directToken:result.directToken};
    return;
  }
  const {observedAt,recordId,updatedAt,stamp,status,limited,passages,drift,changeNote,recordState,pageVersion}=result;
  const blocked=['older','conflict','replaced'].includes(drift);
  const states={github_issue:['open','closed'],github_pull:['open','closed','merged'],gitlab_issue:['opened','closed'],
    jira_issue:['to_do','in_progress','done'],confluence_page:['current']}[target.provider];
  if(recordState!==undefined&&(!states.includes(recordState)||blocked))stale();
  if(page&&recordId!==String(target.number))stale();
  if(page&&!blocked){
    if(recordState!=='current'||!Number.isSafeInteger(pageVersion)||pageVersion<1)stale();
  }else if(pageVersion!==undefined)stale();
  if(!['first','unchanged','updated','older','conflict','replaced'].includes(drift)||
    !token(changeNote)||changeNote.length>160||blocked&&status!=='limited')stale();
  if(result.expiresAt!==review.expiresAt||result.directToken!==undefined||
    !Number.isSafeInteger(observedAt)||observedAt<started||observedAt>Date.now()||observedAt>result.expiresAt||
    typeof recordId!=='string'||!/^[1-9]\d{0,15}$/.test(recordId)||!Number.isSafeInteger(Number(recordId))||
    typeof updatedAt!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(updatedAt)||
    !(Date.parse(updatedAt)>0)||Date.parse(updatedAt)>observedAt||new Date(updatedAt).toISOString().slice(0,19)!==updatedAt.slice(0,19)||
    typeof stamp!=='string'||!/^[0-9a-f]{64}$/.test(stamp)||typeof limited!=='boolean'||
    status==='limited'&&!limited||status==='no_match'&&limited||!['matched','no_match','limited'].includes(status)||
    !Array.isArray(passages)||passages.length>5||(status==='matched')!==!!passages.length||
    passages.some(p=>!Number.isSafeInteger(p?.line)||p.line<1||!Number.isSafeInteger(p.endLine)||p.endLine<p.line||
      p.endLine>512||p.endLine-p.line>=10||!token(p.text)||p.text.length>320||p.text.split(/\r\n|\r|\n/).length!==1+p.endLine-p.line))stale();
  s.researchDirect={...common,observedAt,recordId,updatedAt,stamp,status,limited,passages,changeNote,recordState,pageVersion,blocked};
}

function researchView(s,t){
  const {esc,btn,area,select,submit}=t;
  const result=s.research,comparison=s.comparison;
  return `<section class="ad-section">
    ${s.turns?.length?`<div class="ad-conversation">${s.turns.map(turn=>`<details class="ad-card"><summary>${esc(turn.question)}</summary>
      <p>${esc(turn.reason)}</p><small>${esc(turn.checked.join(' · '))}</small></details>`).join('')}</div>`:''}
    ${result?`<div class="ad-research-result ad-stack">
      <h3>${esc(s.question)}</h3>
      ${shortlistView(s,t)}
      <div class="ad-card"><h4>Saved excerpts</h4><p>${esc(result.reason)}</p>
      ${result.answer?.kind==='passage'&&result.results.length?`<blockquote>${esc(result.answer.text)}</blockquote><small>From evidence ${esc(result.answer.citations.join(', '))}</small>`:
        result.answer?.kind==='abstain'&&!s.shortlist?.answer?'<strong>No supported answer yet</strong>':''}
      <small>${esc(result.checked.join(' · '))}${result.truncated?' · Bounded results':''}</small></div>
      <div class="ad-cards">${result.results.map((hit,index)=>{
        const suggested=s.shortlist?.ordinals?.includes(index+1);
        return `<article class="ad-card${suggested?' ad-accent':''}">
        <div class="ad-row"><strong>${index+1} · ${esc(hit.title)}</strong><span class="ad-status">${hit.tier==='private'?'Saved work':hit.tier==='knowledge'?'Library':'Project snapshot'}</span></div>
        ${suggested?s.shortlist.answer?'<strong data-research-cited>Cited by Chat · Verify this passage</strong>':'<strong data-research-suggested>Suggested by Chat · Unverified</strong>':''}
        ${hit.tier==='context'&&hit.sourceRef?`<small data-research-source>${esc(hit.sourceLabel)} · #${esc(hit.sourceRef)}</small>`:''}
        <small>${esc(hit.projectName)} · Revision ${esc(hit.revision)}${hit.line?' · line '+esc(hit.line):''}</small>
        ${hit.tier==='knowledge'?'<small>'+[hit.heading,hit.scope,hit.group,hit.purpose,hit.state].filter(Boolean).map(esc).join(' · ')+'</small>':''}
        ${hit.excerpt?`<blockquote>${esc(hit.excerpt)}</blockquote>`:''}
        ${hit.taskId?btn('research-open-hit','Open cited work',{id:index}):''}
      </article>`}).join('')}</div>
      ${s.teamSearch&&result.turnId&&!s.shortlist?.preview?`<article class="ad-card">
        <h4>Continue with team knowledge</h4>
        <p>Choose a shared project to check its published guidance. Rig matches this question locally and clears private excerpts when you leave.</p>
        ${btn('research-team','Choose a shared project')}</article>`:''}
      ${researchSources(s,t)}
      ${directView(s,t)}
    </div>`:''}
    <form class="ad-card ad-fields" data-ad-form="research-ask">
      <h3>${result?'Ask a follow-up':'Research'}</h3>
      ${s.researchLabel&&!result?select('projectScope','Search in',[['project',s.researchLabel],['all','All private projects']],s.researchScope):
        `<small>Searching ${s.researchScope==='project'?esc(s.researchLabel):'all private projects'}${result&&s.researchLabel?' · End research to change scope.':''}</small>`}
      ${area('question','Question','','required maxlength="300" placeholder="What do you want to find?"')}
      ${select('mode','Sources',researchModes,s.researchMode??'auto')}
      <div class="ad-actions">${submit(result?'Ask follow-up':'Search knowledge')}
      ${result?.canWiden?btn('research-widen','Include project snapshots'):''}
      ${result?btn('research-stop','End research'):''}</div>
    </form>
    ${s.comparisonAvailable?`<details class="ad-card" ${comparison?'open':''}><summary>Fictional service comparison</summary>
      <form data-ad-form="research-compare" class="ad-fields">
        ${area('question','Comparison question',s.comparisonQuestion??'','required maxlength="300"')}
        ${select('dataset','Fictional dataset',[['relay','Relay'],['media','Media'],['work','Work']],s.dataset??'relay')}
        <div class="ad-actions">${submit('Compare fictional records')}${comparison?btn('research-compare-stop','Clear comparison'):''}</div>
      </form>
      ${comparison?`<article class="ad-card"><p>${esc(comparison.reason)}</p><small>${esc(comparison.checked.join(' · '))}</small></article>
        <div class="ad-cards">${comparison.results.map(hit=>`<article class="ad-card">
          <div class="ad-row"><strong>${esc(hit.title)}</strong><span class="ad-status">Fictional</span></div>
          <small>${esc([hit.projectName,hit.revision].filter(Boolean).join(' · '))}</small>
          ${hit.excerpt?`<blockquote>${esc(hit.excerpt)}</blockquote>`:''}</article>`).join('')}</div>`:''}
    </details>`:''}
  </section>`;
}

export function knowledgeView(pane,state,t) {
  if(pane==='research')return researchView(state,t);
  if(!state.list)return `<p class="ad-empty">Load project sources and the latest map.</p>${t.btn('load','Load project knowledge')}`;
  return `<div class="ad-actions ad-section-tabs">${t.btn('sources','Sources',{selected:state.mode!=='graph'})}
    ${t.btn('graph','Map and impact',{selected:state.mode==='graph'})}${t.btn('load','Refresh project context')}
    ${t.pairingAvailable?t.btn('pairing-show','Show private pairing IDs'):''}</div>
    ${t.pairingAvailable?'<div data-pairing-slot></div>':''}
    ${state.mode==='graph'?graphView(state,t):sourcesView(state,t)}`;
}

export async function knowledgeAction(pane,s,action,id,form,call,t,binding){
  if(pane==='research'){
    if(action==='load'){
      s.teamSearch=!!binding.continueTeam;
      s.comparisonAvailable=binding.comparisonAvailable;s.researchLabel=binding.researchLabel;
      s.researchScope=s.researchLabel?'project':'all';
      return;
    }
    if(['research-sources','research-discover','research-resource-read'].includes(action))return resourceAction(s,action,id,form,call);
    if(action==='research-direct-review'||action==='research-direct-read')return directAction(s,action,form,call);
    if(['research-review','research-select','research-answer','research-answer-confirm','research-cancel'].includes(action))return shortlistAction(s,action,call);
    if(action==='research-ask'){
      const question=form.get('question'),mode=form.get('mode');
      if(!s.research)s.researchScope=s.researchLabel&&form.get('projectScope')!=='all'?'project':'all';
      const result=await call(s.research?'research.ask':'research.open',{question,mode,...(s.research&&{turnId:s.research.turnId})});
      if(s.research)s.turns=[...(s.turns??[]).slice(-8),{question:s.question,reason:s.research.reason,checked:s.research.checked}];
      s.research=result;s.question=question;s.researchMode=mode;s.comparison=undefined;
    }
    if(action==='research-widen'){
      s.research=await call('research.widen',{turnId:s.research.turnId});
      s.researchMode='context';
    }
    if(action==='research-stop'){
      await call('research.stop',{turnId:s.research.turnId});
      s.research=s.question=s.turns=undefined;
    }
    if(action==='research-compare'){
      const question=form.get('question'),dataset=form.get('dataset');
      const result=await call('research.compare',{question,dataset});
      s.research=s.turns=s.question=s.comparison=undefined;
      s.comparison=result;s.comparisonStarted=Date.now();s.comparisonQuestion=question;s.dataset=dataset;
    }
    if(action==='research-compare-stop'){
      if(Date.now()-s.comparisonStarted<55_000)await call('research.stop',{turnId:s.comparison.turnId});
      s.comparison=s.comparisonQuestion=undefined;
    }
    if(action==='research-team'){
      if(!s.teamSearch||!s.research?.turnId||s.shortlist?.preview)throw Error('Review the current question first.');
      const {turnId}=s.research;
      if((await call('research.check',{turnId})).current!==true)throw Error('Refresh the private search.');
      return binding.continueTeam(turnId,s.researchScope);
    }
    if(action==='research-open-hit')await binding.openHit(s.research.results[Number(id)]);
    return;
  }
  // Only the dedicated confirmation can consume a review. Edit, navigation
  // and retries always discard it before another request can be made.
  const review=action==='revision-apply'?s.revisionReview:undefined;
  const forge=s.forgeReview,observation=s.forgeObservation;
  s.revisionReview=s.forgeReview=s.forgeObservation=undefined;
  const clearMode=()=>{
    s.source=s.sourcePreview=s.scan=s.summary=s.intakeReceived=s.revisionDraft=s.revisionWatch=undefined;
    s.mode='sources';
  };
  if(s.mode==='revision'&&!['revision-edit','revision-preview','revision-apply'].includes(action))clearMode();
  const load=async()=>{
    const list=await call('context.list');
    if(s.list?.generation!==list.generation)s.detail=s.edge=s.relationships=s.impact=s.impactForm=undefined;
    s.list=list;s.hasTask=!!binding.taskRevision;s.intakeAvailable=binding.intakeAvailable;s.direction??='both';
    if(s.mode==='graph')s.nodes=await neighbors(undefined,'both');
  };
  const neighbors=async(nodeId,direction=s.direction,cursor)=>call('graph.neighbors',{generation:s.list.generation,nodeId,direction,cursor});
  const impactArgs=cursor=>({...s.impactInput,cursor});
  const choose=()=>s.list.sources.find(source=>source.id===id);
  switch(action){
    case 'load':await load();return;
    case 'sources':clearMode();await load();return;
    case 'forge-review':{
      clearMode();
      const started=Date.now(),until=performance.now()+60_000;
      const result=await call('context.forgeReview',{generation:s.list.generation});
      if(result.available===false){s.summary='No eligible repository session. Check the pairing, saved checkout and service references.';return}
      const review={...result,started,until:Math.min(until,performance.now()+result.expiresAt-Date.now())};
      if(review.available!==true||review.expiresAt>Date.now()+60_000||!matchesForgeMap(s.list,review))
        throw Error('The reviewed repository selection does not match the current map. Refresh the sources.');
      s.forgeReview=review;return;
    }
    case 'forge-read':{
      if(!forge||observation||!matchesForgeMap(s.list,forge))
        throw Error('Review the current reference selection again.');
      const result=await call('context.forgeRead',{reviewId:forge.reviewId});
      if(!matchesForgeChanges(s.list,forge,result))throw Error('The map or access changed during this read.');
      s.forgeReview=forge;s.forgeObservation=result;return;
    }
    case 'forge-apply':{
      if(!forge||!observation?.previewId||!matchesForgeChanges(s.list,forge,observation))
        throw Error('Review the latest observations again.');
      clearMode();
      s.summary='Refresh the project map before making another change.';
      const result=await call('context.forgeApply',{previewId:observation.previewId});
      const ids=observation.proposals.map(p=>p.sourceId);
      if(result.recovered!==true&&(result.version!==1||result.generation!==forge.generation+ids.length||
        JSON.stringify(result.updated)!==JSON.stringify(ids)))
        throw Error('The saved update could not be confirmed. Refresh the map before reviewing another change.');
      await load();
      s.summary=result.recovered?'That map update was already recorded. The latest references are shown.':
        'Updated '+result.updated.length+' service references.';return;
    }
    case 'revision-open':{
      clearMode();
      const source=choose();
      if(source?.kind!=='service'||source.mode!=='reference'||!liveSource(source))throw Error('Choose a current service reference.');
      s.source=source;s.mode='revision';return;
    }
    case 'revision-edit':return;
    case 'revision-preview':{
      if(s.mode!=='revision'||!s.source)throw Error('Choose the service reference again.');
      const input=revisionInput(s,form);
      const result=await call('context.revisionPreview',input);
      if(!matchingReview(s,input,result))throw Error('The observation did not match this selection. Read again for a new review.');
      s.revisionReview=result;return;
    }
    case 'revision-apply':{
      if(!review||s.mode!=='revision'||review.target.sourceId!==s.source?.id||review.generation!==s.list.generation||
        review.expiresAt<=Date.now())throw Error('The review expired or changed. Read the selected revisions again.');
      clearMode();
      s.summary='Check the revision watch and refresh project context before attempting another update.';
      const result=await call('context.revisionApply',{previewId:review.previewId});
      s.revisionWatch=result.watch;
      s.summary=result.recovered?'This request was already recorded. Check the current watch status.':
        result.watch?'Observations saved. Revision watch started.':'Observations saved once.';
      await load();return;
    }
    case 'revision-status':{
      clearMode();
      s.revisionWatch=await call('context.revisionStatus');
      await load();return;
    }
    case 'revision-stop':{
      if(!s.revisionWatch?.running||!id||s.revisionWatch.watchId!==id)throw Error('Check the active revision watch again.');
      clearMode();
      s.summary='Check the watch status before attempting to stop it again.';
      const result=await call('context.revisionStop',{watchId:id});
      if(!result.recovered)s.revisionWatch=result;
      s.summary=result.recovered?'This stop was already recorded. Check the current watch status.':'Revision watch stopped.';
      await load();return;
    }
    case 'intake-open':clearMode();s.mode='intake';return;
    case 'intake-import':{
      const file=form.get('file');
      if(file.size>240000)throw Error('Choose an event file under 240 KB.');
      const input=form.get('event').trim()||(file.size?await file.text():'');
      const result=await call('trigger.import',{event:t.parse(input,'the local event')});
      clearMode();s.intakeReceived=true;
      s.summary=result.duplicate?'This event was already received.':'Event imported into the private inbox.';return;
    }
    case 'intake-inbox':return binding.openInbox();
    case 'source-add':clearMode();s.mode='add';return;
    case 'source-preview':{
      const {name,kind,reference,scope}=Object.fromEntries(form);
      s.sourcePreview=await call('context.preview',{name,kind,reference:reference||undefined,scope:scope||undefined,generation:s.list.generation});
      return;
    }
    case 'source-apply':
      await call('context.apply',{previewId:s.sourcePreview.previewId,generation:s.sourcePreview.generation});clearMode();await load();return;
    case 'scan-open':clearMode();s.source=choose();s.mode='scan';return;
    case 'scan-preview':
      s.scan=await call('context.scanPreview',{sourceId:s.source.id,version:s.source.version,generation:s.list.generation,
        root:form.get('root')||undefined});return;
    case 'scan-apply':{
      const files=form.getAll('files');
      if(!files.length)throw Error('Select one or more files.');
      const result=await call('context.scanApply',{previewId:s.scan.previewId,files,...(form.get('track')==='on'&&{track:true})});
      clearMode();await load();s.summary=result.stats?`${result.stats.parsed} files parsed · ${result.stats.reused} reused`:'Selected files acquired.';
      return;
    }
    case 'tracking-stop':{
      const source=choose();
      if(!source?.tracking)throw Error('Refresh project context to see the current tracking status.');
      await call('context.trackStop',{sourceId:source.id,version:source.version,generation:s.list.generation,trackingId:source.tracking.id});
      clearMode();await load();s.summary='Tracking stopped.';return;
    }
    case 'import-open':{
      const response=await call('file.list');
      clearMode();s.source=choose();s.mode='import';s.files=response.files.filter(file=>!file.conflict);
      return;
    }
    case 'import-apply':{
      const fileIds=form.getAll('files');
      if(!fileIds.length)throw Error('Select saved snapshots.');
      await call('context.import',{sourceId:s.source.id,version:s.source.version,generation:s.list.generation,fileIds});
      clearMode();await load();return;
    }
    case 'remove-open':clearMode();s.source=choose();s.mode='remove';return;
    case 'source-remove':
      await call('context.remove',{sourceId:s.source.id,version:s.source.version,generation:s.list.generation});
      clearMode();await load();return;
    case 'graph':
      s.mode='graph';await load();return;
    case 'map-mode':s.graphMode=id;return;
    case 'graph-more':{
      const next=await neighbors(undefined,'both',s.nodes.cursor);
      s.nodes={...next,nodes:[...s.nodes.nodes,...next.nodes]};return;
    }
    case 'graph-node':{
      const detail=await call('graph.detail',{nodeId:id,generation:s.list.generation});
      const relationships=await neighbors(id);
      s.detail=detail;s.relationships=relationships;s.edge=undefined;s.impactForm=false;return;
    }
    case 'graph-edge':
      s.edge=await call('graph.detail',{edgeId:id,generation:s.list.generation});return;
    case 'graph-direction':
      s.relationships=await neighbors(s.detail.node.id,id);s.direction=id;s.edge=undefined;return;
    case 'graph-neighbor-more':{
      const next=await neighbors(s.detail.node.id,s.direction,s.relationships.cursor);
      s.relationships={...next,edges:[...s.relationships.edges,...next.edges],
        nodes:[...new Map([...s.relationships.nodes,...next.nodes].map(node=>[node.id,node])).values()]};return;
    }
    case 'impact-open':s.impactForm=true;return;
    case 'impact-close':s.impactForm=false;return;
    case 'impact-preview':{
      const {direction,depth,environment,change}=Object.fromEntries(form);
      const input={nodeId:s.detail.node.id,generation:s.list.generation,direction,depth:Number(depth),
        environment:environment||undefined,change:change||undefined};
      s.impact=await call('impact.preview',input);s.impactInput=input;s.impactForm=false;s.selectedPath=0;return;
    }
    case 'impact-run':s.impact=await call('impact.start',impactArgs());s.selectedPath=0;return;
    case 'impact-path':s.selectedPath=Number(id);return;
    case 'impact-more':{
      const {runId,cursor}=s.impact;
      const next=runId?await call('impact.get',{runId,cursor,generation:s.list.generation}):await call('impact.preview',impactArgs(cursor));
      s.impact={...next,paths:[...s.impact.paths,...next.paths]};return;
    }
    case 'impact-cancel':
      await call('impact.cancel',{runId:s.impact.runId,generation:s.list.generation});s.impact=undefined;return;
  }
}
