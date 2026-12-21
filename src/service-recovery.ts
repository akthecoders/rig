import {createHash} from 'node:crypto';

// One observer per fixed-origin team client. Only the client's authenticated
// sync/open is a sample. Public /ready has no tenant or session binding.
type Session = {
  orgId:string; principalId:string; deviceId:string; incarnation:string;
  policyVersion:string; visibilityVersion:string;
};
type Transient = 'connection'|'timeout'|'service_unavailable';
type Fence = 'authority_changed'|'access_denied'|'recovery_required'|'invalid_session'|
  'tls'|'unverified'|'overlap'|'clock'|'stale';
type Sample = {at:number; latency:number; failure?:Transient; baseline?:boolean};
type Interruption = {failures:number; failureSpanMs:number; firstSuccessAfterMs?:number; confirmedAfterMs?:number};

export type ServiceRecoveryAssessment = {
  version:1; source:'sync/open';
  status:'unobserved'|'checking'|'available'|'interrupted'|'confirming'|'recovered'|'blocked'|'stale';
  reason?:Transient|Fence;
  windowMs:number; maxGapMs:number; samples:number; successful:number; transientFailures:number; truncated:boolean;
  ageMs?:number; lastLatencyMs?:number; maxLatencyMs?:number;
  interruption?:Interruption;
  limitMs?:number; comparison:'not_configured'|'unconfirmed'|'within'|'exceeded';
};

// Only use after checking the exact service origin, route, HTTP status and
// request-bound v2 error envelope. A string in an error body is insufficient.
class Unavailable extends Error {}
export function serviceUnavailable():Error { return new Unavailable('SERVICE_UNAVAILABLE'); }

function classify(error:unknown):Transient|Fence {
  if(error instanceof Unavailable)return 'service_unavailable';
  if(error instanceof DOMException&&error.name==='TimeoutError')return 'timeout';
  if(!(error instanceof Error))return 'unverified';
  switch(error.message){
    case 'RECOVERY_REQUIRED':return 'recovery_required';
    case 'UNAUTHENTICATED':case 'ACCESS_DENIED':case 'STALE_CREDENTIAL':return 'access_denied';
    case 'RESYNC_REQUIRED':case 'PROFILE_MISMATCH':return 'authority_changed';
    case 'INVALID_BINDING':return 'invalid_session';
    case 'TLS_VERIFICATION_REQUIRED':return 'tls';
  }
  // Node fetch wraps transport errors. Never infer an outage from arbitrary
  // server messages, missing responses, redirects, cancellation or denied access.
  const cause=error instanceof TypeError&&error.cause instanceof Error?error.cause:error;
  const code='code' in cause?cause.code:undefined;
  switch(code){
    case 'ETIMEDOUT':case 'UND_ERR_CONNECT_TIMEOUT':case 'UND_ERR_HEADERS_TIMEOUT':case 'UND_ERR_BODY_TIMEOUT':
      return 'timeout';
    case 'ECONNREFUSED':case 'ECONNRESET':case 'EHOSTUNREACH':case 'ENETUNREACH':case 'EAI_AGAIN':
      return 'connection';
    case 'ERR_TLS_CERT_ALTNAME_INVALID':case 'CERT_HAS_EXPIRED':case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':case 'SELF_SIGNED_CERT_IN_CHAIN':return 'tls';
    default:return 'unverified';
  }
}

function transient(reason:Transient|Fence):reason is Transient {
  return reason==='connection'||reason==='timeout'||reason==='service_unavailable';
}

// The client validates the authenticated response and configured profile.
// Never retain the response, an endpoint, raw identity fields or an error.
function scope(s:Session){
  const ids=[s.orgId,s.principalId,s.deviceId,s.incarnation],versions=[s.policyVersion,s.visibilityVersion];
  if(!ids.every(v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v))||
    !versions.every(v=>typeof v==='string'&&/^[1-9]\d{0,31}$/.test(v)))return;
  return createHash('sha256').update(JSON.stringify([...ids,...versions])).digest('hex');
}

const windowMs=300_000,maxGapMs=60_000,capacity=64;

// Measure completion-to-completion intervals, including the wait for another
// caller-initiated open. This cannot measure actual downtime or data loss.
// An interrupted confirmation stays in the same incident. If the preceding
// good sample leaves the window, we lose the basis for that measurement.
function latestInterruption(rows:Sample[]):Interruption|undefined {
  let baseline=false,first=0,episode:Interruption|undefined;
  for(const row of rows){
    if(row.failure){
      if(!baseline)continue;
      if(!episode||episode.confirmedAfterMs!==undefined){
        first=row.at;
        episode={failures:0,failureSpanMs:0};
      }
      episode.failures++;
      episode.failureSpanMs=Math.ceil(row.at-first);
      delete episode.firstSuccessAfterMs;
    }else{
      if(row.baseline)baseline=true;
      if(!episode||episode.confirmedAfterMs!==undefined)continue;
      if(episode.firstSuccessAfterMs===undefined)episode.firstSuccessAfterMs=Math.ceil(row.at-first);
      else episode.confirmedAfterMs=Math.ceil(row.at-first);
    }
  }
  return episode;
}

// This is a passive local diagnostic. It never supplies a binding, cached
// answer, retry, alternate destination or permission to resume an operation.
export function serviceRecovery({limitMs,clock,monotonic}:{limitMs?:number;clock?:()=>number;monotonic?:()=>number}={}){
  if(limitMs!==undefined&&(!Number.isSafeInteger(limitMs)||limitMs<1||limitMs>windowMs))
    throw Error('INVALID_RECOVERY_LIMIT');
  const rows:Sample[]=[];
  let pin:string|undefined,fence:Fence|undefined,last:number|undefined,lastWall:number|undefined,offset:number|undefined;
  let omittedAt:number|undefined,pending=0,generation=0;

  function invalidate(reason:Fence){
    generation++;
    rows.length=0;
    pin=omittedAt=undefined;
    fence=reason;
  }

  function clear(reason?:unknown){
    const issue=reason===undefined?'authority_changed':classify(reason);
    invalidate(transient(issue)?'unverified':issue);
  }

  function invalidClock(){
    last=lastWall=offset=undefined;
    invalidate('clock');
  }
  function time(){
    // Wall time detects sleep and discontinuities. It cannot lengthen or
    // shorten an interval. A single injected clock still drives both readings.
    let now:number,wall:number;
    try{
      wall=clock?clock():Date.now();
      now=monotonic?monotonic():clock?wall:performance.now();
    }catch{invalidClock();return}
    const drift=wall-now;
    if(!Number.isSafeInteger(wall)||wall<0||lastWall!==undefined&&wall<lastWall||
      !Number.isFinite(now)||now<0||now>Number.MAX_SAFE_INTEGER||last!==undefined&&now<last||
      offset!==undefined&&Math.abs(drift-offset)>=1000){invalidClock();return}
    last=now;
    lastWall=wall;
    const newest=rows.at(-1);
    if(newest&&Math.ceil(now-newest.at)>=maxGapMs)invalidate('stale');
    // Keep a common anchor throughout the observation sequence, including
    // the first open, so repeated small wall adjustments cannot hide a gap.
    if(!rows.length&&!pending)offset=drift;
    while(rows.length&&Math.ceil(now-rows[0].at)>=windowMs)rows.shift();
    if(omittedAt!==undefined&&Math.ceil(now-omittedAt)>=windowMs)omittedAt=undefined;
    return now;
  }

  function record(started:number,session:Session|undefined,failure:unknown){
    const at=time();
    if(at===undefined)return;
    const latency=Math.ceil(at-started);
    if(latency>=maxGapMs)return invalidate('stale');
    if(session){
      const next=scope(session);
      if(!next)return invalidate('invalid_session');
      const changed=pin!==undefined&&pin!==next;
      if(changed)invalidate('authority_changed');
      if(!pin){
        // Errors before the first authenticated open have no identity.
        rows.length=0;
        omittedAt=undefined;
      }
      pin=next;
      fence=changed?'authority_changed':undefined;
      // A single tentative success cannot become a new baseline when
      // the earlier failures are later evicted from the rolling window.
      rows.push({at,latency,baseline:!rows.at(-1)?.failure});
    }else{
      const issue=classify(failure);
      if(!transient(issue))return invalidate(issue);
      // Losing connectivity cannot demote an unresolved authority fence.
      if(!pin&&fence&&fence!=='stale')return;
      fence=undefined;
      rows.push({at,latency,failure:issue});
    }
    if(rows.length>capacity)omittedAt=rows.shift()!.at;
  }

  async function observe<T extends Session>(open:()=>Promise<T>,signal?:AbortSignal):Promise<T>{
    signal?.throwIfAborted();
    // Do not serialize, retry or alter the return value of concurrent opens.
    // Neither completion can certify the order of their authority checks.
    if(pending)invalidate('overlap');
    const started=time(),ticket=generation,alone=!pending;
    pending++;
    let session:T|undefined,failure:unknown;
    try{
      session=await open();
      return session;
    }catch(error){
      failure=error;
      throw error;
    }finally{
      pending--;
      if(alone&&started!==undefined&&ticket===generation){
        // Cancellation after launch can hide a denial. Withhold the sample
        // and its baseline, even if the caller used a timeout as the reason.
        // A newer authority fence already supersedes this ticket.
        if(signal?.aborted)invalidate(!pin&&fence?fence:'unverified');
        else{
          // A diagnostic must never replace the original return or rejection.
          try{record(started,session,failure)}catch{invalidate('unverified')}
        }
      }
    }
  }

  function assessment():ServiceRecoveryAssessment {
    const now=time(),latest=rows.at(-1);
    const successful=rows.filter(row=>!row.failure).length;
    const interruption=pending?undefined:latestInterruption(rows);
    const confirmed=interruption?.confirmedAfterMs;
    const reason=latest?.failure??fence;
    const status=pending?'checking':!latest?fence==='stale'?'stale':fence?'blocked':'unobserved':
      latest.failure?'interrupted':confirmed!==undefined?'recovered':interruption?'confirming':'available';
    return {version:1,source:'sync/open',status,...(reason&&{reason}),
      windowMs,maxGapMs,samples:rows.length,successful,transientFailures:rows.length-successful,truncated:omittedAt!==undefined,
      ...(latest&&now!==undefined&&{ageMs:Math.ceil(now-latest.at),lastLatencyMs:latest.latency,maxLatencyMs:Math.max(...rows.map(r=>r.latency))}),
      ...(interruption&&{interruption}),...(limitMs!==undefined&&{limitMs}),
      comparison:limitMs===undefined?'not_configured':confirmed===undefined?'unconfirmed':confirmed<=limitMs?'within':'exceeded'};
  }

  return {observe,assessment,clear};
}

// Human-readable projection for the UI and Studio. Deliberately keep the
// journal, caller, service location and transport errors out of this value.
export function recoveryReport(value:ServiceRecoveryAssessment,limitMs?:number){
  const labels:Record<ServiceRecoveryAssessment['status'],string>={
    unobserved:'No authenticated samples yet',checking:'Another check is running',available:'Authenticated open succeeded',
    interrupted:'An interruption was observed',confirming:'One successful open since the interruption',
    recovered:'Two successful opens since the interruption',blocked:'Previous sample history cannot be used',
    stale:'The last observation is too old'
  };
  const {interruption:event}=value;
  const lines=[
    `${value.successful} successful opens and ${value.transientFailures} interrupted in ${value.samples} recent samples.`,
    'This client keeps up to 64 observations over five minutes. A minute between samples resets the history.',
    ...(value.lastLatencyMs===undefined?[]:[`Most recent request took ${value.lastLatencyMs} ms.`]),
    ...(value.truncated?['Only the latest 64 samples are included.']:[])
  ];
  if(event){
    lines.push(`The interruption included ${event.failures} failed request${event.failures===1?'':'s'}.`);
    if(event.firstSuccessAfterMs!==undefined)
      lines.push(`First successful open after ${event.firstSuccessAfterMs} ms.`);
    if(event.confirmedAfterMs!==undefined)
      lines.push(`Second successful open after ${event.confirmedAfterMs} ms.`);
  }
  if(limitMs!==undefined){
    const elapsed=event?.confirmedAfterMs;
    lines.push(`Selected interval ${limitMs} ms. `+(elapsed===undefined?'No confirmed interval to compare.':
      elapsed<=limitMs?'The observed interval fits this limit.':'The observed interval exceeds this limit.'));
  }
  lines.push('Intervals include time between requests. They do not measure server downtime, data loss or failover.');
  return {version:1,source:'sync/open',heading:labels[value.status],lines};
}

export function diagnosticInput(text:string){
  if(!text)return {report:'recovery'};
  if(!/^[1-9]\d{0,5}$/.test(text)||Number(text)>300_000)throw Error('Choose a comparison interval from 1 to 300000 ms.');
  return {report:'recovery',limitMs:Number(text)};
}
