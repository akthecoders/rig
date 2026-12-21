import type {DatabaseSync} from 'node:sqlite';
import {decodeIntegerRecord,digest,fail,isRecord,missing,only,stale,type Data} from '../contracts.ts';
import {incidentInstant,millisecondsToNs} from '../incident-time.ts';
import {consistentPagerIdentity} from '../provider-intake.ts';
import {inspectIncident} from '../investigation-intake.ts';
import {sensitive} from '../retrieval/runtime-rank.ts';
import {sensitiveModelInput} from '../source-checks.ts';
import {pairedPagerStamp,relayBytes} from './relay.ts';
import {incidentBridge} from '../provider-relay/issuer.ts';
import {preserveConnectorPause} from '../connector-pacing.ts';

export type PagerTarget={port:number;serviceId:string;incidentId:string;instance?:string};
export type PagerStatus='triggered'|'acknowledged'|'resolved';
const lifetime=60_000;
const invalid=():never=>fail(400,'Choose the enrolled local relay and exact PagerDuty service, incident and instance.');
const malformed=():never=>fail(400,'The incident observation does not match the reviewed PagerDuty evidence.');
const safe=(s:string)=>!sensitive(s)&&!sensitiveModelInput(s);
const identifier=(s:unknown)=>typeof s==='string'&&/^[A-Z0-9]{1,32}$/.test(s)&&safe(s);
const clock=(n:number)=>Number.isSafeInteger(n)&&n>0&&n<=253402300799999;
const state=(s:unknown):s is PagerStatus=>s==='triggered'||s==='acknowledged'||s==='resolved';

export function validPagerService(serviceId:unknown,instance?:unknown){
  return identifier(serviceId)&&(instance===undefined||
    typeof instance==='string'&&/^[a-z][a-z0-9-]{0,31}$/.test(instance)&&safe(instance));
}

export function pagerTarget(input:unknown):PagerTarget{
  if(!isRecord(input))return invalid();
  only(input,'port serviceId incidentId instance');
  const {port,serviceId,incidentId,instance}=input;
  if(!Number.isSafeInteger(port)||port<1024||port>65535||!identifier(incidentId)||!validPagerService(serviceId,instance))
    return invalid();
  return {port,serviceId,incidentId,...(instance!==undefined&&{instance})};
}

const path=(target:PagerTarget)=>'/incidents/'+target.incidentId;
export function pagerEndpoint(input:PagerTarget){
  const target=pagerTarget(input);
  return 'http://127.0.0.1:'+target.port+path(target);
}

// Rebuild the admission namespace used by the native subscription. Neither
// a projected PD- reference nor an imported CloudEvent identifies a bridge.
// Run inside the caller's authorization transaction at every read boundary.
export function pagerBasis(db:DatabaseSync,p:string,ctx:Data,input:unknown){
  const target=pagerTarget(input);
  const now=Date.now();
  const inspected=inspectIncident(db,p,ctx,now);
  if(!inspected?.reports||!clock(now))missing();
  const {view,reports}=inspected;
  const actor=ctx.principalId;
  const identity=db.prepare(`SELECT s.profile_id,s.device_id,s.generation AS profile_generation,r.generation AS checkout_generation
    FROM store_identity s JOIN root_identity r ON r.project_id=? WHERE s.principal_id=?`).get(p,actor);
  if(!identity)missing();
  const {port,instance,incidentId,serviceId}=target;
  const source='urn:rig:pagerduty:'+serviceId;
  const bridge=incidentBridge(port,instance,pairedPagerStamp(port,p,source,instance));
  const namespace=digest(['provider-incident-scope.v1',p,actor,identity,bridge,'pagerduty-v3',source]);
  const occurrence=digest(['pagerduty.incident.v1',source,incidentId]);
  const caseKey=digest(['provider-occurrence.v1',namespace,occurrence]);
  // inspectIncident has already checked the complete linked file inventory,
  // including the original diagnosis, grants, immutable bytes and one case.
  const match=db.prepare(`SELECT count(*) AS n FROM provider_incident_observations o
    JOIN incoming_receipts r USING(project_id,event_key)
    WHERE r.project_id=? AND r.work_item_id=? AND r.task_id=? AND r.session_id=? AND o.case_key=?`)
    .get(p,ctx.workItemId,ctx.taskId,ctx.sessionId,caseKey);
  if(match?.n!==reports.length||ctx.reference!=='PD-'+occurrence.slice(0,20))missing();

  const ordered=reports.filter(row=>row.kind==='pager').sort((a,b)=>a.time<b.time?-1:a.time>b.time?1:0);
  if(!ordered.length||ordered[0].reading.transition!=='incident.triggered')
    fail(409,'An original PagerDuty trigger is required to compare incident creation times.');
  let receivedAt=0,reportedStatus:PagerStatus='triggered',previous:bigint|undefined;
  for(const row of ordered){
    const transition=row.reading.transition;
    if(typeof transition!=='string'||!transition.startsWith('incident.'))missing();
    const value=transition.slice('incident.'.length);
    if(!state(value)||!clock(row.receivedAt)||row.receivedAt>now||row.time<=0n||
      row.time>millisecondsToNs(row.receivedAt)||row.time===previous&&value!==reportedStatus)
      fail(409,'The retained incident reports have ambiguous states or clocks. Review the original evidence.');
    receivedAt=Math.max(receivedAt,row.receivedAt);
    reportedStatus=value;
    previous=row.time;
  }
  const firstReportedAt=ordered[0].reportedAt,reportedAt=ordered.at(-1)!.reportedAt;
  const pin=digest(['incident.pager-read.v1',view.basis,target,caseKey,firstReportedAt,reportedAt,reportedStatus,receivedAt]);
  return {target,pin,basis:view.basis,validUntil:view.validUntil,firstReportedAt,reportedAt,reportedStatus,receivedAt};
}
export type PagerBasis=ReturnType<typeof pagerBasis>;

function instant(value:unknown){
  if(typeof value!=='string'||value.endsWith('-00:00')||/[+-](?:1[5-9]|2\d):\d\d$|[+-]14:(?!00)\d\d$/.test(value))
    return malformed();
  return incidentInstant(value);
}

// A controlled relay adds its observation time and (for labeled bridges)
// the exact enrollment label to the REST response. Never interpret notes,
// titles, personnel or links as status, and never follow a returned URL.
export function comparePagerObservation(basis:PagerBasis,input:unknown,now=Date.now()){
  if(!isRecord(input)||!clock(now))return malformed();
  only(input,'version observedAt instance incident');
  const {observedAt,incident}=input;
  const {target,firstReportedAt,reportedAt,reportedStatus,receivedAt}=basis;
  // Readback requires both self links. Intake and readback share the
  // same exact API origin and resource-path checks.
  if(input.version!==1||!clock(observedAt)||input.instance!==target.instance||!isRecord(incident)||
    incident.id!==target.incidentId||incident.type!=='incident'||typeof incident.self!=='string'||
    !state(incident.status)||!isRecord(incident.service)||incident.service.type!=='service_reference'||
    incident.service.id!==target.serviceId||typeof incident.service.self!=='string'||
    !consistentPagerIdentity(incident)||
    incident.urgency!==undefined&&incident.urgency!=='high'&&incident.urgency!=='low'||
    ['error','errors','incidents','incident','incident_id','services','service_id','status_id'].some(k=>k in incident))
    return malformed();
  const providerStatus=incident.status;
  const created=instant(incident.created_at),changed=instant(incident.last_status_change_at);
  const updated=incident.updated_at===undefined?undefined:instant(incident.updated_at);
  const resolved=incident.resolved_at==null?undefined:instant(incident.resolved_at);
  if(created.text!==firstReportedAt||changed.ns<created.ns||changed.ns>millisecondsToNs(observedAt)||
    updated&&(updated.ns<changed.ns||updated.ns>millisecondsToNs(observedAt))||
    resolved&&(providerStatus!=='resolved'||resolved.ns!==changed.ns)||
    incident.resolved_at===null&&providerStatus==='resolved')return malformed();
  const common={version:1,origin:'supplied_relay',firstReportedAt,reportedAt,reportedStatus,receivedAt,
    acknowledgementAllowed:false,resolutionAllowed:false,retryAllowed:false,effects:[]} as const;
  if(observedAt>now||observedAt<Math.max(now-lifetime,receivedAt))
    return {...common,status:'unknown' as const,reason:'Request a fresh observation after the retained incident receipts.'};
  const comparison={...common,observedAt,providerStatus,changedAt:changed.text,...(updated&&{updatedAt:updated.text})};
  const retained=instant(reportedAt);
  if(changed.ns<retained.ns)return {...comparison,status:'older' as const,
    reason:'The relay reports an earlier transition. Keep the later retained report in view.'};
  if(changed.ns>retained.ns)return {...comparison,status:'newer' as const,
    reason:'The relay reports a later transition. Review the missing events before relying on this state.'};
  if(providerStatus!==reportedStatus)return {...comparison,status:'conflict' as const,
    reason:'The relay and retained report disagree at the same instant.'};
  return {...comparison,status:'reported_match' as const,
    reason:'The reported state and transition time match. The original region, service impact and recovery remain unverified.'};
}
export type PagerObservation=ReturnType<typeof comparePagerObservation>;

export function decodePagerObservation(basis:PagerBasis,bytes:Buffer,now=Date.now()){
  if(!bytes.length||bytes.length>64*1024)return malformed();
  const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  return comparePagerObservation(basis,decodeIntegerRecord(raw),now);
}

export async function readPagerObservation(input:PagerTarget,basis:PagerBasis,abort:AbortSignal,scope?:string){
  const target=pagerTarget(input);
  if(digest(target)!==digest(basis.target))stale();
  const start=Date.now(),deadline=performance.now()+4000;
  const signal=AbortSignal.any([abort,AbortSignal.timeout(4000)]);
  try{
    signal.throwIfAborted();
    const bytes=await relayBytes(target.port,path(target),signal,scope);
    signal.throwIfAborted();
    const result=decodePagerObservation(basis,bytes);
    if(Date.now()<start||performance.now()>=deadline)return malformed();
    signal.throwIfAborted();
    return result;
  }catch(error){
    preserveConnectorPause(error,signal);
    fail(503,'The local relay did not supply a complete PagerDuty observation for this incident.');
  }
}
