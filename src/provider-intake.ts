import {digest, fail, isRecord, only, type Data, type ObservationPrecision} from './contracts.ts';
import {checkSignalScope,projectSignal,type SignalLink,type SignalScope} from './incident-signals.ts';
import {incidentInstant} from './incident-time.ts';
export {incidentInstant};

export type ProviderFormat = 'pagerduty-v3' | 'alertmanager-v4';
type Scope = SignalScope & {source:string; type?:string; types?:string[]; instance?:string; purpose:string};
const pagerEvents = new Set(['incident.triggered','incident.acknowledged','incident.resolved']);
const alertStatuses = new Set(['firing','resolved']);
const alertEvents = new Set(['alert.firing','alert.resolved']);
const instancePattern = /^[a-z][a-z0-9-]{0,31}$/u;
const fingerprintPattern = /^[0-9a-f]{16}$/u;
const servicePattern = /^[A-Z0-9]{1,32}$/u;

function invalidWebhook(): never {
  return fail(400,'Invalid incident provider export.');
}

export function providerFeedFormat(format:unknown, scope?:Scope): ProviderFormat | undefined {
  checkSignalScope(scope?.evidence,format!==undefined&&typeof scope?.instance==='string'&&instancePattern.test(scope.instance));
  if (format===undefined) {
    if(scope&&(scope.types!==undefined||scope.instance!==undefined||typeof scope.type!=='string'))
      fail(400,'CloudEvents subscriptions require one exact event type.');
    return;
  }
  if (scope?.purpose==='incident' && (scope.instance===undefined||
      typeof scope.instance==='string'&&instancePattern.test(scope.instance))) {
    const allowed=format==='pagerduty-v3'&&/^urn:rig:pagerduty:[A-Z0-9]{1,32}$/u.test(scope.source)?pagerEvents:
      format==='alertmanager-v4'&&/^urn:rig:alertmanager:[0-9a-f]{16}$/u.test(scope.source)?alertEvents:undefined;
    if(allowed){
      const {type,types}=scope;
      const exact=typeof type==='string'&&types===undefined&&allowed.has(type);
      const lifecycle=type===undefined&&Array.isArray(types)&&types.length===allowed.size&&
        new Set(types).size===allowed.size&&types.every(t=>allowed.has(t));
      if((exact||lifecycle)&&(format==='pagerduty-v3'||format==='alertmanager-v4'))return format;
    }
  }
  return fail(400,'Choose an incident subscription with an exact source and supported provider event type.');
}

export function matchesEventType(eventType:string,scope:{type?:string;types?:string[]}){
  return scope.types===undefined?scope.type===eventType:scope.types.includes(eventType);
}

export type ProviderObservation = {event:Data;occurrence:string;reportedAt:string;signal?:SignalLink};

// The webhook's event ID and the incident ID are different identities.
// Optional explicit references must agree with the selected record. Never
// inspect human-facing links or use any of these fields as a destination.
export function consistentPagerIdentity(incident:Data,event?:Data){
  const {id,service}=incident;
  if(!isRecord(service)||typeof id!=='string'||typeof service.id!=='string')return false;
  if(event?.resource_id!==undefined&&event.resource_id!==id)return false;
  for(const row of [event,incident,service]){
    if(!row)continue;
    if(row.incident_id!==undefined&&row.incident_id!==id||
      row.service_id!==undefined&&row.service_id!==service.id)return false;
  }
  // The existing occurrence key has no region. Only the supported US API
  // namespace can supply explicit incident or service identities. Older
  // webhooks can omit these links, so a match cannot attest to region.
  const api='https://api.pagerduty.com';
  return (incident.self===undefined||incident.self===api+'/incidents/'+id)&&
    (service.self===undefined||service.self===api+'/services/'+service.id);
}

function pagerDutyObservation(webhook:unknown): ProviderObservation {
  if (!isRecord(webhook) || !isRecord(webhook.event)) invalidWebhook();
  const {id, occurred_at, event_type, resource_type, data} = webhook.event;
  if (!pagerEvents.has(event_type) || resource_type!=='incident' || !isRecord(data) ||
      data.type!=='incident' || typeof data.status!=='string' || 'incident.'+data.status!==event_type ||
      typeof id!=='string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(id) ||
      typeof data.id!=='string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(data.id) ||
      !isRecord(data.service) || data.service.type!=='service_reference' ||
      typeof data.service.id!=='string' || !servicePattern.test(data.service.id) ||
      !consistentPagerIdentity(data,webhook.event)) invalidWebhook();
  const urgency = data.urgency;
  if (urgency!==undefined && urgency!=='high' && urgency!=='low') invalidWebhook();
  const time = incidentInstant(occurred_at);
  const source = 'urn:rig:pagerduty:'+data.service.id;
  const occurrence = digest(['pagerduty.incident.v1',source,data.id]);
  const reference = 'PD-'+occurrence.slice(0,20);
  const text = 'PagerDuty webhook v3. Incident '+reference+' was reported '+data.status+' at '+time.text+'.'+
    (urgency?' Reported urgency '+urgency+'.':'');
  const event={specversion:'1.0',source,type:event_type,id:digest(['pagerduty.event.v1',source,id]),
    data:{reference,title:'Review PagerDuty incident',inputs:[{kind:'pager',text}]}};
  return {event,occurrence,reportedAt:time.text};
}

export function pagerDutyEvent(webhook:unknown): Data {
  return pagerDutyObservation(webhook).event;
}

export function alertGroup(webhook:unknown): Data[] {
  if (!isRecord(webhook) || webhook.version!=='4' || webhook.truncatedAlerts!==0 ||
      !alertStatuses.has(webhook.status) || !Array.isArray(webhook.alerts) ||
      webhook.alerts.length<1 || webhook.alerts.length>256) invalidWebhook();
  const alerts = webhook.alerts;
  if (!alerts.every(row=>isRecord(row) && alertStatuses.has(row.status)) ||
      (alerts.some(row=>row.status==='firing')?'firing':'resolved')!==webhook.status) invalidWebhook();
  return alerts;
}

export function alertTimes(alert:Data) {
  const started = incidentInstant(alert.startsAt);
  const ended = alert.status==='resolved'?incidentInstant(alert.endsAt):undefined;
  if (ended && ended.ns<started.ns) invalidWebhook();
  return {started,ended};
}

// Source identity and transition come from the supplied provider record. The
// feed compares them with the reviewed subscription before opening any work.
export function providerObservations(format:ProviderFormat, webhook:Data): ProviderObservation[] {
  if (format==='pagerduty-v3') return [pagerDutyObservation(webhook)];
  return alertObservations(webhook).observations;
}

function alertObservations(webhook:Data,scope?:Scope){
  const fingerprints = new Set<string>();
  const observations:ProviderObservation[]=[];
  let filtered=0;
  for(const alert of alertGroup(webhook)){
    const {fingerprint,status} = alert;
    if (typeof fingerprint!=='string' || !fingerprintPattern.test(fingerprint)) invalidWebhook();
    const source = 'urn:rig:alertmanager:'+fingerprint;
    if (scope && source!==scope.source){filtered++;continue}
    if (fingerprints.has(fingerprint)) invalidWebhook();
    fingerprints.add(fingerprint);
    const type='alert.'+status;
    if (scope && !matchesEventType(type,scope)){filtered++;continue}
    const {started,ended} = alertTimes(alert);
    const occurrence = digest(['alertmanager.occurrence.v1',source,started.text]);
    const reference = 'ALERT-'+occurrence.slice(0,20);
    const text = 'Alertmanager webhook v4. Alert '+reference+' reported '+status+'. Started '+started.text+'.'+
      (ended?' Ended '+ended.text+'.':'');
    const event={specversion:'1.0',source,type,id:digest([occurrence,status,ended?.text??null]),
      data:{reference,title:'Review monitoring alert',inputs:[{kind:'pager',text}]}};
    observations.push({event,occurrence,reportedAt:ended?.text??started.text});
  }
  return {observations,filtered};
}

// Nonmatching rows need only unambiguous routing metadata. Their private
// descriptions, timestamps and incident bodies are irrelevant to this lease.
export function enrolledProviderObservations(format:ProviderFormat,webhook:Data,scope:Scope,exact?:ObservationPrecision,paired=false){
  providerFeedFormat(format,scope);
  let evidence:unknown[]=[];
  let selector:string|undefined;
  if(scope.instance!==undefined){
    exact?.(webhook,['version']);
    const selected=webhook.version===3,enriched=selected||webhook.version===2;
    only(webhook,selected?'version instance webhook evidence selector':enriched?'version instance webhook evidence':'version instance webhook');
    // Only an operator-paired relay supplies a selector. Do not downgrade
    // that feed to anonymous measurements or let a generic export opt in.
    if(selected){
      if(!paired||format!=='pagerduty-v3'||typeof webhook.selector!=='string'||!/^[a-f0-9]{64}$/.test(webhook.selector)||
        !Array.isArray(webhook.evidence)||webhook.evidence.length!==1||!scope.evidence)invalidWebhook();
      selector=webhook.selector;
    }else if(enriched&&paired&&format==='pagerduty-v3')invalidWebhook();
    if(!enriched&&webhook.version!==1||typeof webhook.instance!=='string'||!instancePattern.test(webhook.instance)||!isRecord(webhook.webhook))
      fail(400,'A labeled feed requires a versioned instance and webhook from the loopback bridge.');
    if(webhook.instance!==scope.instance){
      if(selector)invalidWebhook();
      return {observations:[],filtered:1};
    }
    if(enriched){
      if(!Array.isArray(webhook.evidence)||webhook.evidence.length>8)invalidWebhook();
      if(scope.evidence)evidence=webhook.evidence;
    }
    webhook=webhook.webhook;
  }
  if(format==='alertmanager-v4')exact?.(webhook,['truncatedAlerts']);
  const batch=format==='alertmanager-v4'?alertObservations(webhook,scope):enrolledPager(webhook,scope);
  if(selector&&batch.observations.length!==1)invalidWebhook();
  if(!batch.observations.length||!evidence.length)return batch;
  const pages=[...batch.observations];
  for(const row of evidence){
    if(!isRecord(row)||typeof row.source!=='string'||typeof row.kind!=='string')invalidWebhook();
    if(row.source!==scope.source||!scope.evidence?.some(kind=>kind===row.kind)){batch.filtered++;continue}
    const occurrence=format==='alertmanager-v4'?digest(['alertmanager.occurrence.v1',row.source,incidentInstant(row.occurrence).text]):
      typeof row.occurrence==='string'&&/^[A-Za-z0-9_-]{1,128}$/u.test(row.occurrence)?
        digest(['pagerduty.incident.v1',row.source,row.occurrence]):invalidWebhook();
    const page=pages.find(observation=>observation.occurrence===occurrence);
    if(!page){batch.filtered++;continue}
    if(row.kind==='metrics'){
      const fields=['value','samples','windowSeconds'];
      exact?.(row,fields);
      if(isRecord(row.baseline))exact?.(row.baseline,fields);
    }else if(row.kind==='logs')exact?.(row,['count','windowSeconds']);
    const signal=projectSignal(row,incidentInstant,scope.instance!,occurrence,selector);
    const event={...page.event,id:digest(['native-evidence.v1',occurrence,signal.id]),data:{...page.event.data,
      inputs:[{kind:signal.kind,text:signal.text}]}};
    batch.observations.push({event,occurrence,reportedAt:signal.at,signal:{kind:signal.kind,parentId:page.event.id}});
  }
  if(selector&&batch.observations.length!==2)invalidWebhook();
  return batch;
}

function enrolledPager(webhook:Data,scope:Scope):{observations:ProviderObservation[];filtered:number}{
  const event=webhook.event;
  if(!isRecord(event)||typeof event.resource_type!=='string'||!/^[a-z][a-z0-9_]{0,63}$/u.test(event.resource_type)||
    typeof event.event_type!=='string'||event.event_type.length>120||!/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/u.test(event.event_type)||
    !event.event_type.startsWith(event.resource_type+'.'))invalidWebhook();
  if(!matchesEventType(event.event_type,scope))return {observations:[],filtered:1};
  const data=event.data;
  if(!isRecord(data)||data.type!=='incident'||!isRecord(data.service)||data.service.type!=='service_reference'||
    typeof data.service.id!=='string'||!servicePattern.test(data.service.id))invalidWebhook();
  if('urn:rig:pagerduty:'+data.service.id!==scope.source)return {observations:[],filtered:1};
  return {observations:[pagerDutyObservation(webhook)],filtered:0};
}

export function providerEvents(format:ProviderFormat,webhook:Data): Data[] {
  return providerObservations(format,webhook).map(row=>row.event);
}
