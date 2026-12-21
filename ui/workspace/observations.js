import {esc} from './views.js';

const labels=['service','environment','job','instance','region','namespace','cluster'];
const optionalLabels=labels.slice(2);
const categories=['error','timeout','restart','rejected'];
const phrase=value=>String(value).replaceAll('_',' ');
const stamp=time=>new Date(time).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'UTC',hour12:false});
const field=(name,label,required=true,attrs='maxlength="96"')=>
  `<label>${label}<input name="${name}" ${required?'required':''} ${attrs} spellcheck="false" autocorrect="off" autocapitalize="none" autocomplete="off"></label>`;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const nonce=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const positive=n=>Number.isSafeInteger(n)&&n>0;
const identifier=s=>typeof s==='string'&&positive(Number(s))&&String(Number(s))===s;
const utc=time=>new Date(time).toISOString();

function exactWindow(query,target,compareWindows){
  if(query?.version!==1||query.compareWindows!==compareWindows||!Number.isSafeInteger(query?.to)||query.to%1000||query.to>Date.now()||
    query.from!==query.to-target.rangeSeconds*1000||!same(query.target,target))return false;
  const log='category' in target;
  const values=log?target.labels:{__name__:target.metric,...target.labels};
  const selector='{'+Object.entries(values).map(([k,v])=>k+'="'+v+'"').join(',')+'}';
  const range='['+target.rangeSeconds+'s]';
  const expression=log?'count_over_time('+selector+' |= "'+target.category+'" '+range+')':selector+range;
  return query.expression===expression&&query.endpoint==='http://127.0.0.1:'+target.port+(log?'/loki':'')+
    '/api/v1/query?query='+encodeURIComponent(expression)+'&time='+(log?String(query.to)+'000000':query.to/1000);
}

function reviewedBranch({base,reviewedCount,evidenceAt}){
  return positive(reviewedCount)&&reviewedCount<=32&&(evidenceAt===undefined||positive(evidenceAt)&&evidenceAt<=Date.now())&&
    typeof base==='string'&&base.length<=120&&!/(?:^|\/)(?:users|home|private|var|tmp)\//i.test(base)&&
    base.split('/').every(part=>/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part)&&
      !part.endsWith('.lock')&&!part.endsWith('.')&&!part.includes('..'));
}

function exactDelivery(reply,port,pull,mode){
  const {fields,repository,citations,githubActions}=pull;
  const {target}=reply;
  if(target?.port!==port||target.project!==repository||reply.deliveryId!==fields.deliveryId||
    reply.revision!==fields.expectedRevision||reply.proofId!==fields.proofId||
    ![['policy','branchPolicyFileId'],['pipeline','pipelineFileId']].every(([key,field])=>
      fields[field]&&fields[field]===reply[field]&&citations?.[key]?.fileId===fields[field]&&
      same(citations[key],reply.citations?.[key])))return false;
  const base='http://127.0.0.1:'+port+'/repos/'+repository;
  if(mode==='pull')return target.provider==='github_pull'&&positive(target.number)&&reply.endpoint===base+'/pulls/'+target.number;
  if(typeof repository!=='string'||!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_][a-z0-9_.-]{0,99}$/i.test(repository)||
    repository.includes('..')||repository.endsWith('.'))return false;
  if(mode==='branch')return reviewedBranch(pull)&&target.provider==='github_branch_protection'&&
    Object.keys(target).length===4&&target.branch===pull.base&&
    reply.endpoint===base+'/branches/'+encodeURIComponent(pull.base)+'/protection';
  return mode==='actions'&&target.provider==='github_actions'&&Object.keys(target).length===6&&target.runId===githubActions.runId&&
    target.workflowId===githubActions.workflowId&&target.attempt===githubActions.attempt&&
    reply.endpoint===base+'/actions/runs/'+target.runId;
}

// Compare only validated scalar strings. Keep the decimal exponent apart
// from the significand so very small values and large counters stay distinct.
function metricDirection(before,after){
  function decimal(value){
    const [coefficient,exponent='0']=value.split(/[Ee]/);
    const [whole,fraction='']=coefficient.replace(/^[+-]/,'').split('.');
    const digits=(whole+fraction).replace(/^0+/,'');
    return {sign:!digits?0:coefficient.startsWith('-')?-1:1,
      magnitude:BigInt(exponent)+BigInt(digits.length-fraction.length),digits:digits.replace(/0+$/,'')};
  }
  const a=decimal(before),b=decimal(after);
  if(a.sign!==b.sign)return b.sign>a.sign?'higher':'lower';
  if(!a.sign||a.magnitude===b.magnitude&&a.digits===b.digits)return 'same';
  const larger=b.magnitude===a.magnitude?b.digits>a.digits:b.magnitude>a.magnitude;
  return larger===(b.sign>0)?'higher':'lower';
}

function metricWindows({status,windows,points,omitted},query){
  if(!query.compareWindows||status==='unknown'){
    if(windows!==undefined)throw Error();
    return '';
  }
  const {from,to}=query,split=(from+to)/2;
  if(windows?.version!==1||windows.statistic!=='last'||windows.splitAt!==split||
    !points.length||!Number.isSafeInteger(omitted)||omitted<0||omitted&&points.length!==24||points.length+omitted>1024)
    throw Error();
  const valid=(point,start,end)=>positive(point?.at)&&point.at>start&&point.at<=end&&
    typeof point.value==='string'&&point.value.length<=64&&Number.isFinite(Number(point.value))&&
    /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(point.value);
  if(points.some((point,i)=>!valid(point,i?points[i-1].at:from,to)))throw Error();
  function summary(label,{count,maxGapMs,firstAt,last},start,end){
    const visible=points.filter(p=>p.at>start&&p.at<=end);
    if(!Number.isSafeInteger(count)||count<visible.length||count>1024||!positive(maxGapMs)||maxGapMs>end-start)throw Error();
    if(!count){
      if(firstAt!==undefined||last!==undefined||maxGapMs!==end-start)throw Error();
    }else{
      if(!valid(last,start,end)||!positive(firstAt)||firstAt<=start||last.at-firstAt<count-1||
        count===1&&firstAt!==last.at||maxGapMs<Math.max(firstAt-start,end-last.at)||
        (visible.length?last.at!==visible.at(-1).at||last.value!==visible.at(-1).value:last.at>=points[0].at)||
        (visible.length===count?firstAt!==visible[0].at:firstAt>=points[0].at))throw Error();
      const knownGap=Math.max(firstAt-start,end-last.at,...visible.slice(1).map((p,i)=>p.at-visible[i].at));
      // The omitted prefix must fit in the stated gap bound. A larger
      // maximum than any visible gap must actually fit in that prefix.
      const intervals=count-Math.max(1,visible.length),span=(visible[0]?.at??last.at)-firstAt;
      if(knownGap>maxGapMs||span<intervals||span>intervals*maxGapMs||
        knownGap<maxGapMs&&(!intervals||span<maxGapMs+intervals-1))throw Error();
    }
    return '<p><b>'+label+'</b> · after '+utc(start)+' through '+utc(end)+'<br>'+count+' samples · longest gap including edges '+
      maxGapMs+' ms<br>'+(last?'Last value <code>'+esc(last.value)+'</code> at '+utc(last.at):'No sample')+'</p>';
  }
  const {earlier,later,direction}=windows;
  const rows=summary('Earlier',earlier,from,split)+summary('Later',later,split,to);
  const expected=!earlier.count||!later.count?'unknown':
    earlier.count<2||later.count<2||Math.max(earlier.maxGapMs,later.maxGapMs,later.firstAt-earlier.last.at)>120000?
      'limited':'comparable';
  if(earlier.count+later.count!==points.length+omitted||windows.status!==expected||
    direction!==(expected==='comparable'?metricDirection(earlier.last.value,later.last.value):undefined))throw Error();
  const headline=direction?'Later final value · '+direction:expected==='unknown'?'Comparison unknown · a half has no samples':
    'Comparison limited · each half needs two samples and no gap over 120 seconds, including across the split';
  return '<div data-metric-windows="'+expected+'"><strong>'+headline+'</strong>'+rows+
    '<p>Uses all returned samples before the display limit. No rate, trend, cause or health inferred.</p></div>';
}

function points(reading,query){
  const {status,reason,observedAt,points,omitted,gaps}=reading;
  if(!['unknown','limited','reported'].includes(status)||points.length>24||status==='unknown'&&points.length)throw Error();
  return metricWindows(reading,query)+`<strong>Samples · ${esc(status)}</strong><p>${esc(reason)}</p>
    ${gaps.map(note=>`<p>${esc(note)}</p>`).join('')}
    ${points.length?`<p>Read at ${esc(stamp(observedAt))} UTC${omitted?' · '+esc(omitted)+' earlier samples omitted':''}</p>
      <dl class="relaySamples">${points.map(row=>`<div><dt>${esc(stamp(row.at))}</dt><dd>${esc(row.value)}</dd></div>`).join('')}</dl>`:''}`;
}

function logCount(r,query){
  if(r?.version!==1||typeof r.stamp!=='string'||!/^[a-f0-9]{64}$/.test(r.stamp)||typeof r.reason!=='string'||
    !positive(r.observedAt)||r.observedAt<query.to||r.observedAt>Date.now()||
    (r.status==='reported'?!Number.isSafeInteger(r.count)||r.count<0:r.status!=='unknown'||'count' in r))throw Error();
  return '<strong>Loki · '+(r.status==='reported'?'reported count':'count unknown')+'</strong>'+
    (r.status==='reported'?'<dl class="relaySamples"><div><dt>Matching lines</dt><dd data-log-count>'+r.count+'</dd></div></dl>':'')+
    '<p>'+esc(r.reason)+'</p><p>Read at '+stamp(r.observedAt)+' UTC · Unverified relay report. No log lines retrieved.</p>';
}

const pagerStates=['triggered','acknowledged','resolved'];
const sameReceipt=(a,b)=>['firstReportedAt','reportedAt','reportedStatus','receivedAt'].every(key=>a[key]===b[key]);
const ns=ms=>BigInt(ms)*1000000n;

// The daemon returns canonical UTC. Date.parse alone would silently round
// different provider transitions into the same millisecond.
function transitionTime(value){
  const parts=typeof value==='string'&&/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{0,8}[1-9]))?Z$/.exec(value);
  if(!parts)throw Error();
  const second=Date.parse(parts[1]+'Z');
  if(!Number.isSafeInteger(second)||second<0||utc(second)!==parts[1]+'.000Z')throw Error();
  return ns(second)+BigInt((parts[2]??'').padEnd(9,'0'));
}

function exactPager(reply,basis,target){
  if(reply.basis!==basis||!same(reply.target,target)||!pagerStates.includes(reply.reportedStatus)||
    !positive(reply.receivedAt)||reply.receivedAt>Date.now()||
    reply.endpoint!=='http://127.0.0.1:'+target.port+'/incidents/'+target.incidentId)return false;
  const first=transitionTime(reply.firstReportedAt),latest=transitionTime(reply.reportedAt);
  return first>0n&&first<=latest&&latest<=ns(reply.receivedAt)&&(first!==latest||reply.reportedStatus==='triggered');
}

function pagerReview({target,firstReportedAt,reportedAt,reportedStatus,receivedAt}){
  return '<p>Service '+esc(target.serviceId)+' · incident '+esc(target.incidentId)+' · instance '+
    esc(target.instance??'(unlabeled)')+'</p><p>First trigger · '+esc(firstReportedAt)+'</p>'+
    '<p>Latest retained state · '+esc(reportedStatus)+' at '+esc(reportedAt)+
    '<br>Last receipt · '+utc(receivedAt)+'</p>';
}

function pagerComparison(r,reply){
  if(r?.version!==1||r.origin!=='supplied_relay'||typeof r.reason!=='string'||!sameReceipt(r,reply)||
    !Array.isArray(r.effects)||r.effects.length||
    !['acknowledgementAllowed','resolutionAllowed','retryAllowed'].every(flag=>r[flag]===false))throw Error();
  let detail='';
  if(r.status==='unknown'){
    if(['observedAt','providerStatus','changedAt','updatedAt'].some(key=>key in r))throw Error();
  }else{
    if(!pagerStates.includes(r.providerStatus)||!positive(r.observedAt)||r.observedAt>Date.now()||
      r.observedAt<Math.max(Date.now()-60000,r.receivedAt))throw Error();
    const changed=transitionTime(r.changedAt),latest=transitionTime(r.reportedAt);
    const updated='updatedAt' in r?transitionTime(r.updatedAt):changed;
    if(changed<transitionTime(r.firstReportedAt)||updated<changed||updated>ns(r.observedAt))throw Error();
    const expected=changed<latest?'older':changed>latest?'newer':r.reportedStatus===r.providerStatus?'reported_match':'conflict';
    if(r.status!==expected)throw Error();
    detail='<p>Relay state · '+esc(r.providerStatus)+' at '+esc(r.changedAt)+
      (r.updatedAt?'<br>Updated · '+esc(r.updatedAt):'')+'<br>Observed · '+utc(r.observedAt)+'</p>';
  }
  return '<strong data-pager-status="'+r.status+'">PagerDuty · '+phrase(r.status)+'</strong>'+detail+
    '<p>'+esc(r.reason)+'</p><p>Unverified relay report. No acknowledgement, resolution or retry. The retained incident is unchanged.</p>';
}

function suppliedOnly(r){
  return r?.origin==='supplied_relay'&&Array.isArray(r.effects)&&!r.effects.length&&
    ['applicationAllowed','submissionAllowed','executionAllowed','retryAllowed'].every(flag=>r[flag]===false);
}

function comparisons(r){
  if(!suppliedOnly(r)||r.rollback!=='not_observed')throw Error();
  const labels=[['Branches',r.refsMatch],['Base',r.baseMoved===false],['Head',r.headMoved===false],
    ['Protection',r.protectionMatches],['Title',r.titleMatches],['Description',r.bodyMatches]];
  if(r.status==='reported_match'&&(r.ciStatus!=='reported_pass'||labels.some(([,match])=>match!==true)))throw Error();
  return `<strong>Pull request · ${esc(phrase(r.status))}</strong><p>${esc(r.reason)}</p>
    <p>Supplied CI · ${esc(phrase(r.ciStatus))}. No publication, merge or retry.</p>
    ${r.status==='unknown'?'':`<p>Observed at ${esc(stamp(r.observedAt))} UTC</p>
      <dl class="relaySamples">${labels.map(([label,match])=>`<div><dt>${label}</dt><dd>${match===true?'Matches':'Review'}</dd></div>`).join('')}</dl>`}`;
}

function branchComparison(r,pull){
  const labels={names_match:'Required check names agree',changed:'Required check names differ',
    ambiguous:'Check inventory needs review',moved:'Base commit changed',unknown:'Check inventory unknown'};
  if(!suppliedOnly(r)||r.version!==1||typeof r.reason!=='string'||r.reviewedCount!==pull.reviewedCount||
    !['reported_pass','reported_fail','needs_review'].includes(r.ciStatus)||
    typeof r.status!=='string'||!Object.hasOwn(labels,r.status)||
    r.originsVerified!==false||r.protectionRevisionVerified!==false||r.effectiveRulesVerified!==false)throw Error();
  let details='';
  if('observedAt' in r){
    if(!positive(r.observedAt)||r.observedAt>Date.now()||r.observedAt<Math.max(Date.now()-60000,pull.evidenceAt??0)||
      r.baseMoved!==(r.status==='moved'))throw Error();
    details='<p>Observed · '+utc(r.observedAt)+'</p>';
  }else if(r.status!=='unknown'||'baseMoved' in r)throw Error();
  const counts=['reportedCount','missingCount','additionalCount'];
  // A moved base or missing inventory supplies no counts. Keep these distinct
  // from a relay that explicitly reports an empty set of required checks.
  if(r.status==='unknown'||r.status==='moved'){
    if(['strict','origins',...counts].some(key=>key in r))throw Error();
  }else{
    if('strict' in r&&typeof r.strict!=='boolean')throw Error();
    if(r.origins==='ambiguous'){
      if(r.status!=='ambiguous'||counts.some(key=>key in r))throw Error();
    }else{
      if(!['reported_apps','unspecified'].includes(r.origins)||
        counts.some(key=>!Number.isSafeInteger(r[key])||r[key]<0)||r.reportedCount>128||
        r.missingCount>r.reviewedCount||r.additionalCount>r.reportedCount||
        r.reportedCount!==r.reviewedCount-r.missingCount+r.additionalCount||
        r.origins==='reported_apps'&&!r.reportedCount)throw Error();
      const expected=r.strict===undefined||r.origins==='unspecified'&&r.reportedCount?'ambiguous':
        r.missingCount||r.additionalCount?'changed':'names_match';
      if(r.status!==expected)throw Error();
      details+='<dl class="relaySamples"><div><dt>Reported names</dt><dd>'+r.reportedCount+'</dd></div>'+
        '<div><dt>Missing</dt><dd>'+r.missingCount+'</dd></div><div><dt>Additional</dt><dd>'+r.additionalCount+'</dd></div></dl>';
    }
    details+='<p>Strict setting · '+(r.strict===undefined?'unknown':r.strict?'reported on':'reported off')+
      '<br>App restrictions · '+(r.origins==='reported_apps'?'reported IDs':r.origins)+'</p>';
  }
  return '<strong data-branch-status="'+r.status+'">'+labels[r.status]+'</strong><p>'+esc(r.reason)+'</p>'+details+
    '<p>Supplied CI · '+phrase(r.ciStatus)+'. The relay cannot verify app identity, the protection revision or effective rules. '+
    'No setting changes, merge, execution or retry.</p>';
}

function runOutcome(status,conclusion){
  return status==='completed'?['success','failure','cancelled','skipped','neutral','timed_out','action_required','stale',
    'startup_failure'].includes(conclusion):conclusion===null&&['queued','in_progress','requested','waiting','pending'].includes(status);
}

function reviewedHistory(g){
  if(g?.schemaVersion!==2||g.source!=='github_actions'||g.origin!=='supplied_snapshot'||!identifier(g.runId)||
    !identifier(g.workflowId)||!positive(g.attempt)||g.attempt>32||!Array.isArray(g.history)||g.history.length!==g.attempt)return false;
  const last=g.history.at(-1);
  return last?.status===g.status&&last?.conclusion===g.conclusion&&g.history.every((row,index)=>
    row?.attempt===index+1&&positive(row.totalCount)&&row.totalCount<=96&&runOutcome(row.status,row.conclusion)&&
    positive(row.startedAt)&&positive(row.updatedAt)&&row.updatedAt>=row.startedAt&&row.updatedAt<=Date.now()&&
    (!index||row.startedAt>=g.history[index-1].updatedAt));
}

function actionsComparison(r,g){
  const last=g.history.at(-1);
  if(!suppliedOnly(r)||r.version!==1||typeof r.reason!=='string'||
    !['reported_pass','reported_fail','needs_review'].includes(r.ciStatus)||
    r.ciStatus==='reported_pass'&&g.history.some(row=>row.conclusion==='failure')||
    r.reviewedAttempt!==last.attempt||r.reviewedStatus!==last.status||r.reviewedConclusion!==last.conclusion||
    r.reviewedJobs!==last.totalCount||r.reviewedUpdatedAt!==last.updatedAt)throw Error();
  const label=(attempt,status,conclusion)=>'Attempt '+attempt+' · '+phrase(conclusion??status);
  const supplied='<div><dt>Supplied history · '+last.totalCount+' jobs</dt><dd>'+
    label(last.attempt,last.status,last.conclusion)+'</dd><dd>'+utc(last.updatedAt)+'</dd></div>';
  let observed='';
  if(r.status==='unknown'){
    if(['attempt','runStatus','conclusion','observedAt','startedAt','updatedAt','refsMatch','baseMoved','headMoved']
      .some(key=>key in r))throw Error();
  }else{
    if(!positive(r.attempt)||r.attempt>32||!runOutcome(r.runStatus,r.conclusion)||
      !positive(r.startedAt)||!positive(r.updatedAt)||!positive(r.observedAt)||r.startedAt>r.updatedAt||
      r.updatedAt>r.observedAt||r.observedAt>Date.now()||r.observedAt<Date.now()-60000||
      ![r.refsMatch,r.baseMoved,r.headMoved].every(value=>typeof value==='boolean'))throw Error();
    // Never present an older or changed attempt as a matching review.
    const changed=r.updatedAt!==last.updatedAt||r.startedAt!==last.startedAt||r.runStatus!==last.status||r.conclusion!==last.conclusion;
    const expected=r.attempt<last.attempt||r.updatedAt<last.updatedAt?'older':r.attempt>last.attempt?'rerun':
      !r.refsMatch?'retargeted':r.baseMoved||r.headMoved?'moved':changed?'changed':
      r.ciStatus==='reported_pass'&&r.conclusion==='success'?'reported_match':'needs_review';
    if(r.status!==expected)throw Error();
    observed='<div><dt>Relay · observed '+stamp(r.observedAt)+' UTC</dt><dd>'+
      label(r.attempt,r.runStatus,r.conclusion)+'</dd><dd>'+utc(r.updatedAt)+'</dd></div>';
  }
  return '<strong data-actions-status="'+r.status+'">GitHub Actions · '+phrase(r.status)+'</strong><p>'+esc(r.reason)+'</p>'+
    '<dl class="relaySamples">'+supplied+observed+'</dl><p>Supplied CI · '+phrase(r.ciStatus)+
    '. Run fields only. Jobs, branch tips and execution remain unverified. No publication, merge or retry.</p>';
}

// A disclosure owns its request and ticket. No observation becomes part of
// the thread, assistant context, task status, saved CI or incident history.
export function relayScopeMessage(error){
  const message='Check the paired project and ask for a current relay pairing before reviewing again.';
  return error?.message===message?message:undefined;
}

export function mountObservation(host,{basis,pull,logs=false,actions=false,branch=false,pager=false,call,current,lost}){
  if(!host)return;
  const incident=!pull,initial=incident?'metric':'pull';
  const modes=incident?['metric']:['pull'];
  if(incident&&logs===true)modes.push('log');
  if(incident&&pager===true)modes.push('pager');
  if(!incident&&actions===true&&reviewedHistory(pull.githubActions))modes.push('actions');
  if(!incident&&branch===true&&reviewedBranch(pull))modes.push('branch');
  const names={metric:'Prometheus metric',log:'Loki log count',pager:'PagerDuty incident',pull:'GitHub pull request',
    actions:'GitHub Actions run',branch:'GitHub branch protection'};
  const extra=modes.length>1;
  const choice=extra?'<label>Observation<select name="observation">'+
    modes.map(mode=>'<option value="'+mode+'">'+names[mode]+'</option>').join('')+'</select></label>':'';
  const category=modes.includes('log')?'<label hidden>Case-sensitive text<select name="category" disabled>'+
    categories.map(text=>'<option>'+text+'</option>').join('')+'</select></label>':'';
  const pagerFields=modes.includes('pager')?
    field('serviceId','PagerDuty service ID',true,'maxlength="32" pattern="[A-Z0-9]{1,32}"')+
    field('incidentId','PagerDuty incident ID',true,'maxlength="32" pattern="[A-Z0-9]{1,32}"')+
    field('pagerInstance','Feed instance (if enrolled)',false,'maxlength="32"'):'';
  const hints={
    metric:'Select one metric and its exact labels. Rig displays raw sample times and gaps.',
    log:'Count lines containing the selected case-sensitive text for one exact label set. Missing or multiple series give an unknown count.',
    pager:'Use the original PagerDuty feed port, service ID, incident ID and optional instance label. Only the incident ID appears in the request path. No acknowledgement or resolution.',
    pull:'Use the reviewed repository and the PR number in the selected branch policy. The relay must include branch refs and protection.',
    actions:'Compare the latest reported run with the selected version 2 history. This reads run metadata only. No job execution or retry.',
    branch:'Compare required check names on the reviewed base branch. The GET identifies the repository and branch. App identity, protection revision and effective rules remain unverified.'
  };
  const upstream={
    pull:'The Rig relay may make up to 10 GitHub GETs to compare repository access, both branch tips, the pull request and base protection.',
    actions:'The Rig relay may make up to 4 GitHub GETs to compare repository access and the workflow run.',
    branch:'The Rig relay may make up to 6 GitHub GETs to compare repository access, the base tip and branch protection.'
  };
  host.innerHTML=`<details class="relayReview" data-relay="${initial}" data-relay-selection="${initial}">
    <summary>${incident?'Inspect a Prometheus window':'Compare a GitHub pull request'}${modes.slice(1).map(mode=>' or '+names[mode]).join('')}</summary>
    <p><span data-relay-hint>${hints[initial]}</span>
      Rig sends one reviewed local GET without work text. A paired relay receives its session authorization.</p>
    <form class="relayForm" autocomplete="off">
      <div class="relayFields">${choice}${field('port','Local relay port',true,'inputmode="numeric" pattern="[1-9][0-9]{3,4}" maxlength="5"')}
        ${pagerFields}${incident?field('metric','Metric')+category+field('service','Service')+field('environment','Environment')+
          '<label>Window<select name="range"><option value="300">5 minutes</option><option value="900">15 minutes</option><option value="1800">30 minutes</option><option value="3600">1 hour</option></select></label>'+
          '<label>View<select name="comparison"><option value="raw">Raw samples</option><option value="windows">Compare final values by half</option></select></label>':''}
      </div>
      ${incident?`<details><summary>Additional labels <span data-relay-label-summary></span></summary>
        <p>Optional labels apply only to the selected observation. Metrics and log counts keep separate edits in this view.</p>
        <div class="relayFields">
        ${optionalLabels.map(key=>field(key,key[0].toUpperCase()+key.slice(1),false)).join('')}</div></details>`:''}
      <button class="ub" type="submit" data-action="relay-review">Review request</button>
    </form>
    <div role="status" data-relay-status></div>
    <div data-relay-comparison></div>
    <div class="actions"><button class="ub mainact" type="button" data-action="relay-read" hidden>${incident?'Read once':'Request comparison'}</button>
      <button class="ub" type="button" data-action="relay-clear" hidden>Clear review</button></div></details>`;
  const root=host.firstElementChild,form=root.querySelector('form'),status=root.querySelector('[data-relay-status]');
  const result=root.querySelector('[data-relay-comparison]'),read=root.querySelector('[data-action=relay-read]');
  const clear=root.querySelector('[data-action=relay-clear]'),submit=form.querySelector('button');
  const labelSummary=form.querySelector('[data-relay-label-summary]');
  const labelDrafts=new Map();
  let review,controller,expires,cleanup,last=0;
  const delivery=pull&&JSON.stringify(pull);
  const active=()=>root.isConnected&&root.open&&!root.closest('[hidden],[aria-hidden=true],details:not([open])')&&
    current()&&!document.hidden&&document.hasFocus()&&
    (incident||delivery===JSON.stringify(pull));
  const inputs=()=>Object.fromEntries(new FormData(form));
  const valid=({reply,started,deadline,data})=>active()&&same(inputs(),data)&&
    Date.now()>=started&&Date.now()<reply.expiresAt&&performance.now()<deadline;
  function reset(message=''){
    ++last;controller?.abort();controller=undefined;clearTimeout(expires);
    cleanup?.();cleanup=review=undefined;
    status.textContent=message;result.replaceChildren();read.hidden=clear.hidden=true;submit.disabled=false;
  }
  function watch(){
    const controller=new AbortController(),signal=controller.signal;
    const cancel=()=>reset();
    const observer=new MutationObserver(()=>{if(!active())cancel()});
    observer.observe(document.body,{childList:true,subtree:true,attributeFilter:['open','hidden','aria-hidden','aria-busy']});
    window.addEventListener('blur',cancel,{signal});
    window.addEventListener('pagehide',cancel,{signal});
    document.addEventListener('visibilitychange',cancel,{signal});
    cleanup=()=>{controller.abort();observer.disconnect()};
  }
  const expired=()=>reset('The observation expired. Review a new request.');
  function fail(error,generation){
    if(last!==generation)return;
    const branch=root.dataset.relaySelection==='branch';
    const guidance=error?.connectorPause||relayScopeMessage(error);
    reset(guidance?guidance+(branch?' Protection remains unknown.':''):branch?
      'Unable to compare the reviewed branch. Protection remains unknown. Recheck the selection and review again.':
      'Unable to verify this request. Recheck the selection and review again.');
    if(error?.accessLost)lost(error);
  }
  root.addEventListener('toggle',()=>{if(!root.open)reset()});
  clear.onclick=()=>{reset();submit.focus()};
  function summarizeLabels(){
    if(!labelSummary)return;
    const mode=root.dataset.relaySelection;
    const selected=optionalLabels.filter(key=>!form.elements[key].disabled&&form.elements[key].value);
    // Use only the fixed label names in the collapsed view. The exact
    // values can be inspected in the fields and in the reviewed selector.
    labelSummary.textContent=mode==='pager'?'':'· '+(mode==='log'?'Loki':'Prometheus')+
      (selected.length?' · Included · '+selected.join(', '):' · None selected');
  }
  function select(mode){
    const prior=root.dataset.relaySelection;
    root.dataset.relaySelection=mode;
    root.querySelector('[data-relay-hint]').textContent=hints[mode];
    if(incident){
      const options=form.querySelector('details');
      if(prior!==mode){
        if(prior!=='pager')labelDrafts.set(prior,Object.fromEntries(optionalLabels.map(key=>[key,form.elements[key].value])));
        const draft=labelDrafts.get(mode);
        for(const key of optionalLabels)form.elements[key].value=draft?.[key]??'';
        if(draft&&optionalLabels.some(key=>draft[key]))options.open=true;
      }
      options.hidden=mode==='pager';
      for(const input of form.querySelectorAll('input,select')){
        if(input.name==='port'||input.name==='observation')continue;
        const enabled=['serviceId','incidentId','pagerInstance'].includes(input.name)?mode==='pager':
          ['metric','comparison'].includes(input.name)?mode==='metric':input.name==='category'?mode==='log':mode!=='pager';
        input.disabled=input.parentElement.hidden=!enabled;
      }
      summarizeLabels();
    }
  }
  select(initial);
  form.oninput=form.onchange=()=>{
    reset();
    const mode=form.elements.observation?.value;
    if(mode!==root.dataset.relaySelection&&modes.includes(mode))select(mode);
    else summarizeLabels();
  };
  form.onsubmit=async event=>{
    event.preventDefault();event.stopPropagation();
    if(!active()||controller)return;
    reset();
    summarizeLabels();
    const generation=last,started=Date.now(),tick=performance.now(),data=inputs();
    const port=Number(data.port),mode=extra?data.observation:initial;
    if(mode!==root.dataset.relaySelection||!modes.includes(mode))return reset();
    const log=mode==='log',run=mode==='actions',page=mode==='pager',policy=mode==='branch';
    const compareWindows=mode==='metric'&&data.comparison==='windows'?true:undefined;
    if(!Number.isInteger(port)||String(port)!==data.port||port<1024||port>65535)return reset('Choose port 1024–65535.');
    if(log&&(!categories.includes(data.category)||!['300','900','1800','3600'].includes(data.range)||
      !data.environment||!data.service||labels.some(key=>data[key]&&!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(data[key]))))
      return reset('Choose a log category, window, service and environment. Use exact labels without credentials.');
    if(page&&(![data.serviceId,data.incidentId].every(s=>typeof s==='string'&&/^[A-Z0-9]{1,32}$/.test(s))||
      data.pagerInstance&&!/^[a-z][a-z0-9-]{0,31}$/.test(data.pagerInstance)))
      return reset('Use uppercase letters and digits for both IDs and the exact enrolled instance label, if any.');
    const target=page?{port,serviceId:data.serviceId,incidentId:data.incidentId,...(data.pagerInstance&&{instance:data.pagerInstance})}:
      incident?{port,...(log?{category:data.category}:{metric:data.metric}),rangeSeconds:Number(data.range),
      labels:Object.fromEntries(labels.filter(key=>data[key]).sort().map(key=>[key,data[key]]))}:undefined;
    watch();controller=new AbortController();submit.disabled=true;clear.hidden=false;status.textContent='Checking the selection…';
    expires=setTimeout(expired,60000);
    try{
      const {signal}=controller;
      const reply=await (page?call('incident.pagerReview',{basis,target},signal):
        log?call('incident.logReview',{basis,target},signal):
        policy?call('delivery.branchReview',{...pull.fields,port},signal):
        run?call('delivery.actionsReview',{...pull.fields,port},signal):
        incident?call('incident.metricReview',{basis,target,...(compareWindows&&{compareWindows})},signal):call('delivery.pullReview',{...pull.fields,port},signal));
      if(generation!==last)return;
      const deadline=tick+Math.min(60000,reply.expiresAt-started);
      const ticket={reply,started,deadline,target,port,data,mode,log,run,page,policy,compareWindows};
      if(!valid(ticket)||reply.version!==1||!Number.isSafeInteger(reply.expiresAt)||reply.expiresAt>Date.now()+60000||
         (page?!nonce(reply.pagerToken)||!exactPager(reply,basis,target)||'observation' in reply:
          incident?reply.basis!==basis||!nonce(log?reply.logToken:reply.metricToken)||!exactWindow(reply,target,compareWindows)||reply.expiresAt>reply.to+60000:
           !nonce(policy?reply.branchToken:run?reply.actionsToken:reply.pullToken)||
           policy&&('observation' in reply||'pullToken' in reply||'actionsToken' in reply)||!exactDelivery(reply,port,pull,mode)))throw Error();
      review=ticket;controller=undefined;
      status.textContent='One read available until '+stamp(reply.expiresAt)+' UTC';
      ticket.details='<code>GET '+esc(reply.endpoint)+'</code>'+
        (page?pagerReview(reply):incident?'<p>'+esc(reply.expression)+'</p>':'')+
        (log?'<p>Window · '+utc(reply.from)+' to '+utc(reply.to)+'</p>':'')+
        (compareWindows?'<p>After '+utc(reply.from)+' through '+utc(reply.to)+'. Compare the last reported value in each half locally. '+
          'The earlier half includes '+utc((reply.from+reply.to)/2)+'. No additional GET.</p>':'')+
        (policy?'<p>Base branch · '+esc(reply.target.branch)+'<br>Required names in supplied policy · '+pull.reviewedCount+'</p>':'')+
        (run?'<p>Workflow '+reply.target.workflowId+' · run '+reply.target.runId+' · supplied attempt '+reply.target.attempt+'</p>':'');
      result.innerHTML=ticket.details+(!incident?
        '<p>Confirm one GET to your approved local relay. '+upstream[mode]+' Check any other relay’s policy separately. The reply is unverified. No submission, patch application or test execution.</p>':
        log||page?'<p>Confirm one GET to your approved local relay. The reply is unverified. Nothing will be executed.</p>':'');
      read.hidden=false;read.focus({preventScroll:true});
      clearTimeout(expires);
      expires=setTimeout(expired,Math.max(0,Math.min(deadline-performance.now(),reply.expiresAt-Date.now())));
    }catch(e){fail(e,generation)}
  };
  read.onclick=async()=>{
    const r=review;
    if(!r||controller)return;
    if(!valid(r))return expired();
    const generation=last,{reply,mode,log,run,page,policy}=r;
    review=undefined;controller=new AbortController();read.hidden=true;clear.focus({preventScroll:true});
    status.textContent='Reading the selected relay…';
    try{
      const {signal}=controller;
      const response=await (page?call('incident.pagerRead',{basis,pagerToken:reply.pagerToken},signal):
        log?call('incident.logRead',{basis,logToken:reply.logToken},signal):
        policy?call('delivery.branchRead',{...pull.fields,branchToken:reply.branchToken},signal):
        run?call('delivery.actionsRead',{...pull.fields,actionsToken:reply.actionsToken},signal):
        incident?call('incident.metricRead',{basis,metricToken:reply.metricToken},signal):
          call('delivery.pullRead',{...pull.fields,pullToken:reply.pullToken},signal));
      if(generation!==last)return;
      if(!valid(r)||response.version!==1||response.expiresAt!==reply.expiresAt||
        (page?!exactPager(response,basis,r.target)||!sameReceipt(response,reply)||'pagerToken' in response:
          incident?response.basis!==basis||!exactWindow(response.query,r.target,r.compareWindows)||response.query.endpoint!==reply.endpoint:
          !exactDelivery(response,r.port,pull,mode)||response.endpoint!==reply.endpoint||
          policy&&('branchToken' in response||'pullToken' in response||'actionsToken' in response)))throw Error();
      const html=page?pagerComparison(response.observation,reply):
        policy?branchComparison(response.observation,pull):
        log?logCount(response.reading,response.query):run?actionsComparison(response.observation,pull.githubActions):
        incident?points(response.reading,response.query):comparisons(response.observation);
      result.innerHTML=r.details+html;
      status.textContent='Local relay report · clears at '+stamp(reply.expiresAt)+' UTC';
    }catch(e){fail(e,generation)}
  };
}
