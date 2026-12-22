import {decodeObservation,digest,isRecord,only,type Data} from '../contracts.ts';
import {compareLoki,lokiQuery} from '../direct/loki.ts';
import {comparePrometheus,prometheusQuery,prometheusSampleIdentity} from '../direct/prometheus.ts';
import {incidentInstant,millisecondsToNs} from '../incident-time.ts';
import {localPath,type Read} from './records.ts';
import {ensure,type Policy} from './service.ts';

// An instant cannot acquire a different value from a second reader or
// from a later overlapping window. Conflicts need a new operator review.
export class Disagreement extends Error {}
export function monitoring(policy:Policy){
  const claims=new Map<string,string>();
  type Latest=Map<string,{at:bigint;complete:boolean}>;
  const incidents=new Map<string,Latest>();
  function track(incidentId:string){
    if(!incidents.has(incidentId)){
      ensure(incidents.size<8);
      incidents.set(incidentId,new Map());
    }
  }
  const feed=policy.feed,expected=new Set<string>();
  if(feed?.kind==='pagerduty'){
    if(feed.evidence?.includes('metrics'))for(const s of policy.aggregates)
      expected.add(digest(['metrics',s.metric,s.rangeSeconds]));
    if(feed.evidence?.includes('logs'))for(const s of policy.searches)if(digest(s.labels)===digest(feed.labels))
      expected.add(digest(['logs',s.category,s.rangeSeconds]));
    if(feed.evidence?.includes('release'))expected.add('release');
  }
  function claim(rows:[unknown,unknown][]){
    const changes=new Map<string,string>();
    for(const [series,value] of rows){
      const key=digest(series),stamp=digest(value);
      const previous=changes.get(key)??claims.get(key);
      if(previous&&previous!==stamp)throw new Disagreement();
      if(!previous)changes.set(key,stamp);
    }
    if(claims.size+changes.size>16384)throw new Disagreement();
    for(const [key,value] of changes)claims.set(key,value);
  }
  function evidence(labels:Data,row:Data){
    const fresh=incidents.get(row.occurrence);
    ensure(fresh);
    const at=incidentInstant(row.at);
    ensure(at.ns<=millisecondsToNs(Date.now()));
    if(row.kind==='logs')claim([[['lines',labels,row.pattern,row.windowSeconds,at.text],row.count]]);
    else if(row.kind==='release')claim([[['deployment',row.deploymentId,at.text],row.phase]]);
    else{
      const readings:[unknown,unknown][]=[row,...(row.baseline?[row.baseline]:[])].map(s=>[
        ['aggregate',labels,row.metric,s.windowSeconds,incidentInstant(s.at).text],[s.value,s.samples]
      ]);
      // A later receipt may supply the missing comparison. Once supplied,
      // its interval is pinned to this incident's exact measurement.
      if(row.baseline)readings.push([['comparison',row.occurrence,labels,row.metric,row.windowSeconds,at.text],
        incidentInstant(row.baseline.at).text]);
      claim(readings);
    }
    // Coverage follows each requested selector and exact duration. One
    // current measurement cannot cover a different missing baseline.
    const key=row.kind==='release'?'release':digest([row.kind,row.metric??row.pattern,row.windowSeconds]);
    const complete=row.kind!=='metrics'||!!row.baseline,prior=fresh.get(key);
    if(!prior||at.ns>prior.at||at.ns===prior.at&&complete)fresh.set(key,{at:at.ns,complete});
  }
  function coverage(){
    if(feed?.kind!=='pagerduty'||!feed.evidence)return 'not_requested';
    // One page's measurements cannot complete another page's coverage.
    const values=[...incidents.values()].flatMap(fresh=>[...expected].map(key=>fresh.get(key)));
    if(!values.length||values.some(entry=>!entry?.complete))return 'incomplete';
    const now=millisecondsToNs(Date.now());
    if(values.some(entry=>entry!.at>now||now-entry!.at>millisecondsToNs(900000)))return 'historical';
    return 'reported';
  }

  async function query(path:string,read:Read){
    const match=/^\/(loki\/)?api\/v1\/query\?query=[^&]+&time=(\d{1,19})$/.exec(path);
    ensure(match);
    const loki=Boolean(match[1]);
    const to=loki?Number(match[2].slice(0,-6)):Number(match[2])*1000;
    ensure(Number.isSafeInteger(to)&&to<=Date.now()&&to>Date.now()-60000);
    // Regenerate authorized expressions independently. Do not forward a
    // client parser's interpretation of a selector, label or timestamp.
    const unknown={status:'error'};
    if(loki){
      const selected=policy.searches.map(t=>lokiQuery(t,to)).find(q=>localPath(q.endpoint)===path);
      ensure(selected);
      const {input,exact}=decodeObservation(await read('loki',localPath(selected.endpoint)));
      if(input.status==='error')return unknown;
      if(isRecord(input.data)){
        delete input.data.stats;
        if(Array.isArray(input.data.result))for(const row of input.data.result){
          if(Array.isArray(row?.value))exact(row.value,['0']);
        }
      }
      const reading=compareLoki(selected,input);
      if(reading.status!=='reported')return unknown;
      const {labels,category,rangeSeconds}=selected.target;
      claim([[['lines',labels,category,rangeSeconds,incidentInstant(new Date(to).toISOString()).text],reading.count]]);
      return {status:'success',data:{resultType:'vector',result:[{metric:labels,value:[to/1000,String(reading.count)]}]}};
    }
    const selected=policy.windows.map(t=>prometheusQuery(t,to,true)).find(q=>localPath(q.endpoint)===path);
    ensure(selected);
    const {input,exact}=decodeObservation(await read('prometheus',localPath(selected.endpoint)));
    if(input.status==='error')return unknown;
    if(isRecord(input.data))delete input.data.stats;
    const reading=comparePrometheus(selected,input);
    if(reading.status==='unknown')return unknown;
    const {labels,metric}=selected.target,series=input.data.result[0];
    only(series,'metric values');
    const values:[number,string][]=series.values;
    for(const pair of values)exact(pair,['0'],3);
    claim(values.map(([time,value])=>[['sample',labels,metric,time],prometheusSampleIdentity(value)]));
    // Keep the complete series, including gaps. The reviewed client applies
    // its own presentation cap and compares the two windows locally.
    return {status:'success',data:{resultType:'matrix',result:[{metric:{__name__:metric,...labels},values}]}};
  }
  return {query,coverage,evidence,track};
}
