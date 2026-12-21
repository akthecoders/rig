import {decodeObservation, digest, isRecord, only, type Data, type ObservationPrecision} from './contracts.ts';
import {incidentInstant as instant, alertGroup, alertTimes, pagerDutyEvent} from './provider-intake.ts';
import {validateInbound} from './incident-feed.ts';

export const incidentEnvelopeLimit = 512 * 1024;
const units = new Set(['count', 'seconds', 'milliseconds', 'bytes', 'ratio', 'percent', 'per_second']);

function invalid(): never {
  throw Error('Invalid monitoring export or selector.');
}

function sourceId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(value)) invalid();
  return value;
}

function selectAlert(input: unknown, asOf: ReturnType<typeof instant>, maxAge: bigint) {
  if (!isRecord(input)) invalid();
  only(input,'sourceId capturedAt fingerprint webhook');
  const alias = sourceId(input.sourceId), captured = instant(input.capturedAt);
  const {webhook, fingerprint} = input;
  if (captured.ns > asOf.ns || typeof fingerprint !== 'string' || !/^[a-f0-9]{16}$/.test(fingerprint) ||
      !isRecord(webhook)) invalid();
  const matches = alertGroup(webhook).filter(row=>row.fingerprint===fingerprint);
  if (matches.length !== 1) invalid();
  const alert = matches[0], {started, ended} = alertTimes(alert);
  if (started.ns > captured.ns || ended && ended.ns > captured.ns) invalid();
  const occurrence = digest(['alertmanager.alert.v1', alias, fingerprint, started.text]);
  const eventId = digest([occurrence, alert.status, ended?.text ?? null]);
  const freshness = asOf.ns-captured.ns > maxAge?'stale':'within window';
  const text = 'Alertmanager webhook v4. Source '+alias+'. Selected alert '+occurrence+
    '. Reported '+alert.status+'. Started '+started.text+'.'+(ended?' Ended '+ended.text+'.':'')+
    ' Supplied capture '+captured.text+' ('+freshness+').';
  return {alias, occurrence, eventId, text};
}

function metricText(input: unknown, asOf: ReturnType<typeof instant>, maxAge: bigint, exact:ObservationPrecision) {
  if (input===undefined) return 'Prometheus observation missing. No instant-vector export was supplied.';
  if (!isRecord(input)) invalid();
  only(input,'sourceId labels unit response');
  const alias = sourceId(input.sourceId);
  const {labels, unit, response} = input;
  if (!isRecord(labels) || !units.has(unit) || !isRecord(response)) invalid();
  const selector = Object.entries(labels);
  if (selector.length < 1 || selector.length > 8 || selector.some(([key,value])=>
    !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key) || typeof value!=='string' ||
    !value.length || value.length>160 || /[\p{Cc}\p{Cf}]/u.test(value))) invalid();
  const prefix = 'Prometheus instant vector. Source '+alias+'. Selector '+digest(labels)+'. ';
  if (response.status === 'error') return prefix+'Provider reported a query error. Reading unknown.';
  if (response.status !== 'success' || !isRecord(response.data) || response.data.resultType!=='vector' ||
      !Array.isArray(response.data.result) || response.data.result.length > 2048) invalid();
  if (response.warnings !== undefined && !Array.isArray(response.warnings)) invalid();
  if (response.warnings?.length) return prefix+'Provider reported query warnings. Reading unknown.';
  const matches = response.data.result.filter(row=>{
    if (!isRecord(row) || !isRecord(row.metric) || Object.values(row.metric).some(v=>typeof v!=='string')) invalid();
    return selector.every(([label,value])=>Object.hasOwn(row.metric,label) && row.metric[label]===value);
  });
  if (!matches.length) return prefix+'No matching series. Reading missing.';
  if (matches.length!==1) return prefix+'Multiple matching series. Reading ambiguous.';
  // A matrix and an instant vector can carry the same labels. A competing
  // range on the selected row makes the scalar projection ambiguous.
  if ('values' in matches[0] || 'histograms' in matches[0]) invalid();
  const {value,histogram} = matches[0];
  if (histogram!==undefined && value===undefined) return prefix+'Native histogram supplied. Scalar reading unavailable.';
  if (histogram!==undefined || !Array.isArray(value) || value.length!==2) invalid();
  exact(value,['0'],3);
  const [seconds,raw] = value;
  const millis = Math.round(seconds*1000);
  if (typeof seconds!=='number' || seconds<0 || !Number.isSafeInteger(millis) ||
      millis/1000!==seconds || millis>253402300799999 || typeof raw!=='string') invalid();
  const ns = BigInt(millis)*1_000_000n, when = new Date(millis).toISOString();
  if (ns > asOf.ns) invalid();
  if (asOf.ns-ns > maxAge) return prefix+'Sample '+when+' is stale. Current reading unknown.';
  if (['NaN','+Inf','Inf','-Inf'].includes(raw)) return prefix+'Sample '+when+' is nonfinite. Reading unknown.';
  if (raw.length>64 || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw) || !Number.isFinite(Number(raw))) invalid();
  return prefix+'Sample '+when+'. Reported value '+raw+' '+unit+' (supplied unit).';
}

/** Project only the explicitly selected observations. Free-form provider fields stay in the supplied export. */
export function incidentEnvelope(raw: string): Data {
  if (typeof raw!=='string' || Buffer.byteLength(raw)>incidentEnvelopeLimit) invalid();
  const {input,exact} = decodeObservation(raw);
  exact(input,['version']);
  if (Object.hasOwn(input,'pagerduty')) {
    only(input,'version pagerduty');
    const selection = input.pagerduty;
    if (input.version!==1 || !isRecord(selection)) invalid();
    only(selection,'serviceId webhook');
    const event = pagerDutyEvent(selection.webhook);
    if (typeof selection.serviceId!=='string' || event.source!=='urn:rig:pagerduty:'+selection.serviceId) invalid();
    return validateInbound(event);
  }
  only(input,'version asOf maxAgeSeconds alertmanager prometheus');
  exact(input,['maxAgeSeconds']);
  if(isRecord(input.alertmanager?.webhook))exact(input.alertmanager.webhook,['truncatedAlerts']);
  const asOf = instant(input.asOf), age = input.maxAgeSeconds;
  if (input.version!==1 || !Number.isSafeInteger(age) || age<1 || age>86400) invalid();
  const maxAge = BigInt(age)*1_000_000_000n;
  const alert = selectAlert(input.alertmanager,asOf,maxAge);
  return validateInbound({specversion:'1.0', source:'urn:rig:alertmanager:'+alert.alias, type:'rig.monitoring.alert',
    id:alert.eventId, data:{reference:'ALERT-'+alert.occurrence.slice(0,20), title:'Review monitoring alert',
      inputs:[{kind:'pager',text:alert.text+' Assessment as of '+asOf.text+' with a '+age+' second freshness window.'},
        {kind:'metrics',text:metricText(input.prometheus,asOf,maxAge,exact)}]}});
}
