import {decodeIntegerRecord,digest,fail,isRecord,only} from '../contracts.ts';
import {prometheusQuery,type PrometheusTarget} from './prometheus.ts';
import {relayBytes} from './relay.ts';
import {preserveConnectorPause} from '../connector-pacing.ts';

const categories = ['error','timeout','restart','rejected'] as const;
export type LokiTarget = Omit<PrometheusTarget,'metric'> & {category:typeof categories[number]};
export type LokiQuery = {version:1;target:LokiTarget;from:number;to:number;expression:string;endpoint:string};
export type LokiReading = {version:1;observedAt:number;reason:string;stamp:string} &
  ({status:'reported';count:number}|{status:'unknown';count?:never});

const lifetime = 60_000;
const invalid = ():never => fail(400,'Choose a local Loki relay, one supported category, exact service and environment labels and a supported range.');
const malformed = ():never => fail(400,'The relay did not supply a bounded Loki count for this review.');

// The selector, category and time are the entire request. Preserve the
// exact nanosecond spelling without converting epoch nanoseconds to Number.
function path(expression:string,to:number){
  return '/loki/api/v1/query?query='+encodeURIComponent(expression)+'&time='+String(to)+'000000';
}

// A fixed case-sensitive literal filter counts matching lines separately
// per stream. A sum would conceal multiple stream label sets.
export function lokiQuery(input:unknown,now=Date.now()):LokiQuery {
  if(!isRecord(input))return invalid();
  only(input,'port category labels rangeSeconds');
  const {category,...selector}=input;
  if(!categories.includes(category))return invalid();
  let window:ReturnType<typeof prometheusQuery>;
  try{
    // Share the exact port, label, range and secret checks. The validation
    // metric is never included in the Loki selector or sent to the relay.
    window=prometheusQuery({...selector,metric:'log_count'},now);
  }catch{return invalid()}
  const {from,to,target:{port,rangeSeconds,labels}}=window;
  if(to>9_223_372_036_000)return invalid();
  const target={port,category,rangeSeconds,labels};
  const matcher=Object.entries(labels).map(([key,value])=>key+'="'+value+'"').join(',');
  const expression='count_over_time({'+matcher+'} |= "'+category+'" ['+rangeSeconds+'s])';
  return {version:1,target,from,to,expression,endpoint:'http://127.0.0.1:'+port+path(expression,to)};
}

function verified(review:LokiQuery,now:number){
  only(review,'version target from to expression endpoint');
  if(!Number.isSafeInteger(now)||!Number.isSafeInteger(review.to)||review.to>now||now-review.to>=lifetime)
    fail(409,'Review the exact log count window again.');
  const query=lokiQuery(review.target,review.to);
  if(review.version!==1||review.from!==query.from||review.to!==query.to||
    review.expression!==query.expression||review.endpoint!==query.endpoint)return invalid();
  return query;
}

// The controlled relay projects an instant vector without query statistics,
// original lines, arbitrary metadata or request credentials. An empty vector
// does not supply a zero observation.
export function compareLoki(review:LokiQuery,input:unknown,now=Date.now()):LokiReading {
  const query=verified(review,now);
  const unknown=(reason:string):LokiReading=>({version:1,observedAt:now,status:'unknown',reason,
    stamp:digest(['loki.count.v1',query,'unknown',reason])});
  if(!isRecord(input))return malformed();
  if(input.status==='error'){
    only(input,'status error errorType');
    return unknown('The relay did not supply a successful count query.');
  }
  only(input,'status warnings infos data');
  const {data}=input;
  if(input.status!=='success'||!isRecord(data)||data.resultType!=='vector'||!Array.isArray(data.result))return malformed();
  only(data,'resultType result');
  for(const notices of [input.warnings,input.infos]){
    if(notices===undefined)continue;
    if(!Array.isArray(notices))return malformed();
    if(notices.length)return unknown('The response included provider notices. The count is withheld.');
  }
  if(!data.result.length)return unknown('No series was reported. The count is unknown.');
  if(data.result.length!==1)return unknown('Multiple series were reported. Choose more specific labels.');
  const row=data.result[0];
  if(!isRecord(row)||!isRecord(row.metric)||!Array.isArray(row.value)||row.value.length!==2)return malformed();
  only(row,'metric value');
  const expected=query.target.labels;
  if(Object.keys(row.metric).length!==Object.keys(expected).length||
     Object.entries(expected).some(([key,value])=>!Object.hasOwn(row.metric,key)||row.metric[key]!==value))
    return unknown('The reported labels differ from the reviewed selector.');
  const [seconds,raw]=row.value;
  if(!Number.isSafeInteger(seconds)||seconds<0||typeof raw!=='string'||!/^(?:0|[1-9]\d{0,15})$/.test(raw))return malformed();
  if(seconds!==query.to/1000)return unknown('The count was evaluated outside the reviewed instant.');
  const count=Number(raw);
  if(!Number.isSafeInteger(count))return malformed();
  return {version:1,observedAt:now,status:'reported',count,
    reason:'Reported lines containing the exact case-sensitive text. Coverage and service health remain unverified.',
    stamp:digest(['loki.count.v1',query,'reported',count])};
}

export async function readLoki(review:LokiQuery,abort?:AbortSignal,scope?:string):Promise<LokiReading>{
  const start=Date.now(),query=verified(review,start);
  const budget=Math.min(4000,query.to+lifetime-start),deadline=performance.now()+budget;
  const timeout=AbortSignal.timeout(budget);
  const signal=abort?AbortSignal.any([abort,timeout]):timeout;
  try{
    signal.throwIfAborted();
    const bytes=await relayBytes(query.target.port,path(query.expression,query.to),signal,scope);
    signal.throwIfAborted();
    // The only numeric token is the whole-second evaluation timestamp. Do
    // not let JSON.parse round a different instant to the reviewed second.
    const input=decodeIntegerRecord(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes));
    const now=Date.now();
    if(now<start)return malformed();
    const reading=compareLoki(query,input,now);
    signal.throwIfAborted();
    if(performance.now()>=deadline)return malformed();
    return reading;
  }catch(error){
    preserveConnectorPause(error,signal);
    fail(503,'The local relay did not supply a complete, safe Loki count for the reviewed window.');
  }
}
