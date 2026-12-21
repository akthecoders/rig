import {relayBytes} from './relay.ts';
import {preserveConnectorPause} from '../connector-pacing.ts';
import {decodeProvider, digest, fail, isRecord, only} from '../contracts.ts';
import {sensitive} from '../retrieval/runtime-rank.ts';
import {sensitiveModelInput} from '../source-checks.ts';

export type PrometheusTarget = {
  port:number; metric:string; rangeSeconds:300|900|1800|3600;
  labels:{service:string; environment:string; job?:string; instance?:string; namespace?:string; region?:string; cluster?:string};
};
export type PrometheusQuery = {
  version:1; target:PrometheusTarget; from:number; to:number; expression:string; endpoint:string; compareWindows?:true;
};
type Point = {at:number; value:string};
type Half = {count:number; maxGapMs:number; firstAt?:number; last?:Point};
type Windows = {
  version:1; statistic:'last'; splitAt:number; earlier:Half; later:Half;
  status:'unknown'|'limited'|'comparable'; direction?:'higher'|'lower'|'same';
};
export type PrometheusReading = {
  version:1; observedAt:number; status:'reported'|'limited'|'unknown'; reason:string;
  points:Point[]; omitted:number; gaps:string[]; stamp:string; windows?:Windows;
};

const lifetime = 60_000, maxSamples = 1024, maxPoints = 24, threshold = 120_000;
const validClock = (at:number) => Number.isSafeInteger(at) && at > 0 && at <= 253402300799999;
const invalid = ():never => fail(400, 'Choose a local Prometheus relay, one metric, exact service and environment labels and a supported range.');

function safeName(value:unknown):value is string {
  return typeof value === 'string' && !sensitiveModelInput(value) &&
    !/^(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|glpat-|akia|asia[A-Z0-9]{16})/i.test(value) &&
    !value.split(/[_.:-]/).some(part => sensitive(part)) &&
    !/(?:api|access|private)[_-]?key\b/i.test(value);
}

function selection(input:unknown):PrometheusTarget {
  if (!isRecord(input)) return invalid();
  only(input, 'port metric labels rangeSeconds');
  const {port, metric, labels, rangeSeconds} = input;
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535 || ![300,900,1800,3600].includes(rangeSeconds) ||
      !isRecord(labels) || typeof metric !== 'string' || !/^[A-Za-z_][A-Za-z0-9_:]{0,95}$/.test(metric) ||
      metric.startsWith('__') || !safeName(metric)) return invalid();
  only(labels, 'service environment job instance region namespace cluster');
  if (!Object.hasOwn(labels,'service') || !Object.hasOwn(labels,'environment')) return invalid();
  const selected = Object.entries(labels).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
  for (const [key, value] of selected) {
    if (typeof value !== 'string' || value.length > 96 || !safeName(value)) return invalid();
    const [name, suffix, ...extra] = value.split(':');
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,89}$/.test(name) || name.includes('..') || name.endsWith('.') ||
        extra.length || suffix !== undefined && (key !== 'instance' || !/^[1-9]\d{0,4}$/.test(suffix) || Number(suffix) > 65535))
      return invalid();
  }
  return {port, metric, rangeSeconds, labels:Object.fromEntries(selected) as PrometheusTarget['labels']};
}

const path = (expression:string, to:number) => '/api/v1/query?query='+encodeURIComponent(expression)+'&time='+to/1000;

// An instant query of a range-vector selector preserves the original sample
// times. Never turn evaluation steps into apparent individual measurements.
export function prometheusQuery(input:unknown, now=Date.now(), compareWindows?:true):PrometheusQuery {
  const target = selection(input);
  const to = Math.floor(now/1000)*1000, from = to-target.rangeSeconds*1000;
  if (!validClock(now) || from < 0 || compareWindows!==undefined&&compareWindows!==true) return invalid();
  const labels = Object.entries({__name__:target.metric, ...target.labels});
  const expression = '{'+labels.map(([key,value]) => key+'="'+value+'"').join(',')+'}['+target.rangeSeconds+'s]';
  return {version:1, target, from, to, expression, endpoint:'http://127.0.0.1:'+target.port+path(expression,to),
    ...(compareWindows&&{compareWindows})};
}

function verified(review:PrometheusQuery, now:number) {
  only(review, 'version target from to expression endpoint compareWindows');
  if (!validClock(now) || !validClock(review.to) || review.to > now || now-review.to >= lifetime)
    fail(409, 'Review the exact monitoring window again.');
  const request = prometheusQuery(review.target, review.to, review.compareWindows);
  if (review.version !== 1 || request.from !== review.from || request.to !== review.to ||
      review.expression !== request.expression || review.endpoint !== request.endpoint) return invalid();
  return request;
}

function malformed():never {
  fail(400, 'The relay did not supply a bounded Prometheus range response for this review.');
}

// Compare the original bounded decimal spellings. Binary floats can fold
// adjacent counters together or underflow a nonzero reading. Never expand an
// exponent into a power of ten or allocate a string of that length.
function decimal(value:string) {
  const [coefficient,exponent='0']=value.split(/[Ee]/);
  const [whole,fraction='']=coefficient.replace(/^[+-]/,'').split('.');
  const digits=(whole+fraction).replace(/^0+/,'');
  return {sign:!digits?0:coefficient.startsWith('-')?-1:1,
    magnitude:BigInt(exponent)+BigInt(digits.length-fraction.length),digits:digits.replace(/0+$/,'')};
}

const scalar=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
function validScalar(value:unknown):value is string {
  return typeof value==='string'&&value.length<=64&&scalar.test(value)&&Number.isFinite(Number(value));
}

// Only for comparing observations of the same sample. Receipt digests and
// presentation keep the original spelling, even when values compare equal.
export function prometheusSampleIdentity(value:string) {
  if(!validScalar(value))malformed();
  const {sign,magnitude,digits}=decimal(value);
  return sign===0 ? '0' : [sign,magnitude.toString(),digits];
}

function direction(before:string,after:string):NonNullable<Windows['direction']> {
  const a=decimal(before),b=decimal(after);
  if(a.sign!==b.sign)return b.sign>a.sign?'higher':'lower';
  if(!a.sign||a.magnitude===b.magnitude&&a.digits===b.digits)return 'same';
  const larger=b.magnitude===a.magnitude?b.digits>a.digits:b.magnitude>a.magnitude;
  return larger===(b.sign>0)?'higher':'lower';
}

function half(samples:Point[],from:number,to:number):Half {
  let previous=from,maxGapMs=0;
  for(const point of samples){
    maxGapMs=Math.max(maxGapMs,point.at-previous);
    previous=point.at;
  }
  return {count:samples.length,maxGapMs:Math.max(maxGapMs,to-previous),
    ...(samples.length>0&&{firstAt:samples[0].at,last:samples.at(-1)!})};
}

function comparison(splitAt:number,earlier:Half,later:Half):Windows {
  const common={version:1,statistic:'last',splitAt,earlier,later} as const;
  if(!earlier.last||!later.last)return {...common,status:'unknown'};
  // Splitting must never hide a long gap straddling the midpoint.
  if(earlier.count<2||later.count<2||Math.max(earlier.maxGapMs,later.maxGapMs,later.firstAt!-earlier.last.at)>threshold)
    return {...common,status:'limited'};
  return {...common,status:'comparable',direction:direction(earlier.last.value,later.last.value)};
}

function windows({from,to}:PrometheusQuery,samples:Point[]):Windows {
  const splitAt=from+(to-from)/2;
  return comparison(splitAt,half(samples.filter(point=>point.at<=splitAt),from,splitAt),
    half(samples.filter(point=>point.at>splitAt),splitAt,to));
}

// Studio receives only the newest point list. Validate every visible last
// value and check the omitted-prefix counts before presenting the comparison.
export function reviewedWindows(query:PrometheusQuery,reading:PrometheusReading) {
  const result=reading.windows;
  if(!query.compareWindows||reading.status==='unknown'){
    if(result!==undefined)malformed();
    return;
  }
  const splitAt=query.from+(query.to-query.from)/2;
  if(!result||result.splitAt!==splitAt)malformed();
  const {earlier,later}=result;
  function check(row:Half,from:number,to:number){
    const visible=reading.points.filter(point=>point.at>from&&point.at<=to);
    if(!isRecord(row)||!Number.isSafeInteger(row.count)||row.count<visible.length||row.count>maxSamples)malformed();
    if(visible.length===row.count){
      if(digest(row)!==digest(half(visible,from,to)))malformed();
      return;
    }
    only(row,'count firstAt last maxGapMs');
    const {last,firstAt,maxGapMs}=row;
    if(!isRecord(last)||typeof firstAt!=='number'||!Number.isSafeInteger(firstAt)||!Number.isSafeInteger(last.at)||
      firstAt<=from||last.at>to||last.at-firstAt<row.count-1||(row.count===1&&firstAt!==last.at)||
      !Number.isSafeInteger(maxGapMs)||maxGapMs>to-from||
      !validScalar(last.value)||
      firstAt>=reading.points[0].at||(visible.length?digest(last)!==digest(visible.at(-1)):last.at>=reading.points[0].at))
      malformed();
    only(last,'at value');
    // Omitted timestamps form a prefix. Each missing interval is at least
    // one millisecond, and one must reach the claimed maximum if none of
    // the known intervals (including the two edges) does.
    const intervals=row.count-Math.max(visible.length,1);
    const span=(visible[0]?.at??last.at)-firstAt;
    const known=Math.max(firstAt-from,to-last.at,...visible.slice(1).map((p,i)=>p.at-visible[i].at));
    if(known>maxGapMs||span<intervals||span>intervals*maxGapMs||
       known<maxGapMs&&(!intervals||span<maxGapMs+intervals-1))malformed();
  }
  check(earlier,query.from,splitAt);
  check(later,splitAt,query.to);
  if(earlier.count+later.count!==reading.points.length+reading.omitted||
     digest(result)!==digest(comparison(splitAt,earlier,later)))malformed();
  return result;
}

export function comparePrometheus(review:PrometheusQuery, input:unknown, now=Date.now()):PrometheusReading {
  const query = verified(review, now);
  const unknown = (reason:string):PrometheusReading => ({
    version:1, observedAt:now, status:'unknown', reason, points:[], omitted:0, gaps:[],
    stamp:digest(['prometheus.range.v1',query,reason])
  });
  if (!isRecord(input)) malformed();
  if (input.status === 'error') return unknown('The relay reported a query error.');
  only(input, 'status warnings infos data');
  if (input.status !== 'success' || !isRecord(input.data)) malformed();
  for (const notes of [input.warnings,input.infos]) {
    if (notes === undefined) continue;
    if (!Array.isArray(notes)) malformed();
    if (notes.length) return unknown('The response included provider notices. Readings are withheld.');
  }
  const {data} = input;
  only(data, 'resultType result');
  if (data.resultType !== 'matrix' || !Array.isArray(data.result)) malformed();
  if (!data.result.length) return unknown('No series was reported for this selector.');
  if (data.result.length !== 1) return unknown('The selector returned multiple series. Choose a more specific label set.');
  const series = data.result[0];
  if (!isRecord(series) || !isRecord(series.metric)) malformed();
  only(series, 'metric values histograms');
  const expected = {__name__:query.target.metric, ...query.target.labels};
  if (Object.keys(series.metric).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k,v]) => !Object.hasOwn(series.metric,k) || series.metric[k] !== v))
    return unknown('The metric or labels differ from the approved selector. Check every label, including instance and job.');
  if (series.histograms !== undefined) return unknown('The series includes histograms. Scalar readings are unavailable.');
  if (!Array.isArray(series.values) || series.values.length > maxSamples) malformed();
  if (!series.values.length) return unknown('The selected series contains no samples in this window.');
  const samples:Point[] = [];
  let previous = query.from;
  for (const pair of series.values) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'number' || typeof pair[1] !== 'string') malformed();
    const [seconds,value] = pair;
    const at = Math.round(seconds*1000);
    if (!Number.isSafeInteger(at) || at/1000 !== seconds || at <= previous || at > query.to) malformed();
    if (['NaN','+Inf','Inf','-Inf'].includes(value)) return unknown('The series includes a nonfinite reading.');
    if (!validScalar(value)) malformed();
    samples.push({at,value});
    previous = at;
  }
  // A reporting threshold is not a presumed scrape cadence. Preserve
  // observed strings, including large values, and never fill missing points.
  const gaps:string[] = [];
  if (samples.length === 1) gaps.push('A single sample cannot establish a trend.');
  if (samples[0].at-query.from > threshold) gaps.push('The first sample is over 120 seconds after the start of the range.');
  const interior = samples.filter((sample,i) => i && sample.at-samples[i-1].at > threshold).length;
  if (interior) gaps.push(interior === 1 ? 'One interval between samples exceeds 120 seconds.' :
    interior+' intervals between samples exceed 120 seconds.');
  if (query.to-previous > threshold) gaps.push('No sample in the last 120 seconds of the selected range.');
  const omitted = Math.max(0, samples.length-maxPoints);
  if (omitted) gaps.push('Only the newest '+maxPoints+' samples are shown.');
  return {version:1, observedAt:now, status:gaps.length?'limited':'reported', points:samples.slice(-maxPoints), omitted, gaps,
    ...(query.compareWindows&&{windows:windows(query,samples)}),
    reason:'Raw samples reported by the local relay. Units, coverage and current service health are unverified.',
    stamp:digest(['prometheus.range.v1',query,samples])};
}

export async function readPrometheus(review:PrometheusQuery, abort?:AbortSignal, scope?:string):Promise<PrometheusReading> {
  const start = Date.now(), query = verified(review,start);
  const budget = Math.min(4000,query.to+lifetime-start), deadline = performance.now()+budget;
  const timeout = AbortSignal.timeout(budget);
  const signal = abort ? AbortSignal.any([abort,timeout]) : timeout;
  try {
    signal.throwIfAborted();
    const bytes = await relayBytes(query.target.port,path(query.expression,query.to),signal,scope);
    signal.throwIfAborted();
    const raw = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    const input = decodeProvider(raw);
    // The only JSON number tokens in this response shape are timestamps.
    // Avoid JSON.parse rounding a sub-millisecond timestamp into the window.
    for (const [token] of raw.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)) {
      if (!token.startsWith('"') && !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,3})?$/.test(token)) malformed();
    }
    const now = Date.now();
    if (now < start) malformed();
    const reading = comparePrometheus(query,input,now);
    signal.throwIfAborted();
    if (performance.now()>=deadline) malformed();
    return reading;
  } catch (error) {
    preserveConnectorPause(error,signal);
    fail(503,'The local relay did not supply a complete, safe Prometheus reading for the reviewed window.');
  }
}
