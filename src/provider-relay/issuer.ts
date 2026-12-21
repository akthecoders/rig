import {digest} from '../contracts.ts';
import type {PagerFeed,ProviderContext} from './service.ts';

// The operator's organization and subject must be stable account IDs.
// Only an explicit PagerDuty enrollment can opt into continuity. The
// service's grant, listener, bearer and cursor remain session-specific.
export function pagerIssuer(context:ProviderContext,feed:PagerFeed,https:boolean){
  const {organization,subject}=context,{serviceId,instance,assignee}=feed;
  const stamp=digest(['rig.pager-issuer.v1',https?'https':'controlled',organization,subject,serviceId,instance,assignee]);
  return {stamp,source:'urn:rig:pagerduty:'+serviceId,instance};
}
export type PagerIssuer=Readonly<ReturnType<typeof pagerIssuer>>;

// A relay cannot provide the expected stamp by echoing a request header.
// Both peers must also agree on the reviewed subscription labels.
export function issuerCondition(issuer:PagerIssuer){
  return digest(['rig.pager-issuer-condition.v1',issuer.stamp,issuer.source,issuer.instance]);
}
export function confirmsIssuer(header:string[]|undefined,issuer:PagerIssuer|undefined){
  return issuer?header?.length===1&&header[0]===issuer.stamp:header===undefined;
}
export function incidentBridge(port:number,instance?:string,stamp?:string){
  if(stamp)return digest(['rig.paired-pager-bridge.v1',stamp,instance]);
  return digest(['loopback-incident-bridge.v1','127.0.0.1',port,'/rig/v1/events',...(instance?[instance]:[])]);
}
