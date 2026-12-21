import {request} from 'node:http';
import {decodeProvider, digest, fail, isRecord, only} from '../contracts.ts';
import {sensitive} from '../retrieval/runtime-rank.ts';
import {sensitiveModelInput} from '../source-checks.ts';

export type PrometheusTarget = {
  port:number; metric:string; rangeSeconds:300|900|1800|3600;
  labels:{service:string; environment:string; job?:string; instance?:string; namespace?:string; region?:string; cluster?:string};
};
export type PrometheusQuery = {
  version:1; target:PrometheusTarget; from:number; to:number; expression:string; endpoint:string;
};
type Point = {at:number; value:string};
export type PrometheusReading = {
  version:1; observedAt:number; status:'reported'|'limited'|'unknown'; reason:string;
  points:Point[]; omitted:number; gaps:string[]; stamp:string;
};

const lifetime = 60_000, maxBytes = 64*1024, maxSamples = 1024, maxPoints = 24;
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
export function prometheusQuery(input:unknown, now=Date.now()):PrometheusQuery {
  const target = selection(input);
  const to = Math.floor(now/1000)*1000, from = to-target.rangeSeconds*1000;
  if (!validClock(now) || from < 0) return invalid();
  const labels = Object.entries({__name__:target.metric, ...target.labels});
  const expression = '{'+labels.map(([key,value]) => key+'="'+value+'"').join(',')+'}['+target.rangeSeconds+'s]';
  return {version:1, target, from, to, expression, endpoint:'http://127.0.0.1:'+target.port+path(expression,to)};
}

function verified(review:PrometheusQuery, now:number) {
  only(review, 'version target from to expression endpoint');
  if (!validClock(now) || !validClock(review.to) || review.to > now || now-review.to >= lifetime)
    fail(409, 'Review the exact monitoring window again.');
  const request = prometheusQuery(review.target, review.to);
  if (review.version !== 1 || request.from !== review.from || request.to !== review.to ||
      review.expression !== request.expression || review.endpoint !== request.endpoint) return invalid();
  return request;
}

function malformed():never {
  fail(400, 'The relay did not supply a bounded Prometheus range response for this review.');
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
    if (value.length > 64 || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) ||
        !Number.isFinite(Number(value))) malformed();
    samples.push({at,value});
    previous = at;
  }
  // A reporting threshold is not a presumed scrape cadence. Preserve
  // observed strings, including large values, and never fill missing points.
  const gaps:string[] = [];
  const threshold = 120_000;
  if (samples.length === 1) gaps.push('A single sample cannot establish a trend.');
  if (samples[0].at-query.from > threshold) gaps.push('The first sample is over 120 seconds after the start of the range.');
  const interior = samples.filter((sample,i) => i && sample.at-samples[i-1].at > threshold).length;
  if (interior) gaps.push(interior === 1 ? 'One interval between samples exceeds 120 seconds.' :
    interior+' intervals between samples exceed 120 seconds.');
  if (query.to-previous > threshold) gaps.push('No sample in the last 120 seconds of the selected range.');
  const omitted = Math.max(0, samples.length-maxPoints);
  if (omitted) gaps.push('Only the newest '+maxPoints+' samples are shown.');
  return {version:1, observedAt:now, status:gaps.length?'limited':'reported', points:samples.slice(-maxPoints), omitted, gaps,
    reason:'Raw samples reported by the local relay. Units, coverage and current service health are unverified.',
    stamp:digest(['prometheus.range.v1',query,samples])};
}

// Keep the transport private. It accepts only the re-derived local selector
// and never uses a returned URL, arbitrary PromQL, auth or redirect handling.
function responseBytes(query:PrometheusQuery, signal:AbortSignal) {
  return new Promise<Buffer>((resolve,reject) => {
    const outgoing = request({host:'127.0.0.1', port:query.target.port, path:path(query.expression,query.to),
      method:'GET', agent:false, signal, maxHeaderSize:8192, headers:{Accept:'application/json'}}, response => {
      const refuse = () => { reject(new Error()); response.destroy(); };
      response.on('error',refuse);
      response.on('aborted',refuse);
      const headers = response.headersDistinct;
      const type = headers['content-type'], encoding = headers['content-encoding'];
      const length = headers['content-length'], transfer = headers['transfer-encoding'];
      if (response.statusCode !== 200 || headers.location || headers['content-range'] || headers.trailer ||
          type?.length !== 1 || !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(type[0]) ||
          (encoding && (encoding.length !== 1 || encoding[0].toLowerCase() !== 'identity')) ||
          (length ? transfer || length.length !== 1 || !/^[1-9]\d{0,4}$/.test(length[0]) || Number(length[0]) > maxBytes :
            transfer?.length !== 1 || transfer[0].toLowerCase() !== 'chunked')) return refuse();
      const chunks:Buffer[] = [];
      let bytes = 0;
      response.on('data',(chunk:Buffer) => {
        bytes += chunk.length;
        if (bytes > maxBytes) return refuse();
        chunks.push(chunk);
      });
      response.on('end',() => {
        if (signal.aborted || !response.complete || !bytes || response.rawTrailers.length ||
            (length && Number(length[0]) !== bytes)) return refuse();
        resolve(Buffer.concat(chunks,bytes));
      });
    });
    outgoing.maxHeadersCount = 0;
    outgoing.on('information',() => { reject(new Error()); outgoing.destroy(); });
    outgoing.on('upgrade',(_response,socket) => { socket.destroy(); reject(new Error()); });
    outgoing.on('error',reject);
    outgoing.end();
  });
}

export async function readPrometheus(review:PrometheusQuery, abort?:AbortSignal):Promise<PrometheusReading> {
  const start = Date.now(), query = verified(review,start);
  const timeout = AbortSignal.timeout(Math.min(4000,query.to+lifetime-start));
  const signal = abort ? AbortSignal.any([abort,timeout]) : timeout;
  try {
    signal.throwIfAborted();
    const bytes = await responseBytes(query,signal);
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
    return reading;
  } catch {
    fail(503,'The local relay did not supply a complete, safe Prometheus reading for the reviewed window.');
  }
}
