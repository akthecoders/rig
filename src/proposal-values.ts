import type {EvidenceLine} from './proposal.ts';
import {explicitRoute} from './proposal-source.ts';

type Dimension='bytes'|'duration'|'rate';
type Quantity={line:EvidenceLine;dimension:Dimension;topic:string;scope:string;operation:string;amount:number;label:string;unit:string;
  start:number;end:number};

const number=String.raw`(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:_\d+)*(?:[.,]\d+)?)`;
const bytes=String.raw`GiB|MiB|KiB|GB|MB|KB|bytes?|B`;
const duration=String.raw`milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h`;
const rate=String.raw`requests?|reqs?|calls?|operations?|events?|messages?|tokens?|jobs?|hits?`;
const patterns=[
  ['rate',new RegExp(String.raw`\b(${number})\s*(?:(${rate})\s*)?(?:/\s*|per\s+|each\s+)(?:(${number})\s*)?(${duration})\b|\b(${number})\s*(rps|rpm|qps)\b`,'gi')],
  ['bytes',new RegExp(String.raw`\b(${number})\s*(${bytes})\b`,'gi')],
  ['duration',new RegExp(String.raw`\b(${number})\s*(${duration})\b`,'gi')],
] as const;
const byteUnits:Record<string,number>={b:1,byte:1,bytes:1,kb:1000,mb:1000000,gb:1000000000,kib:1024,mib:1048576,gib:1073741824};
const toNumber=(value:string)=>Number((/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(value)?value.replaceAll(',',''):value.replace(',','.')).replaceAll('_',''));
const timeMultiplier=(unit:string)=>/^m(?:illi|sec|s$)/i.test(unit)?1:/^s/i.test(unit)?1000:/^m/i.test(unit)?60000:3600000;
const terms=(value:string)=>value.replace(/([a-z0-9])([A-Z])/g,'$1 $2').replaceAll('_',' ').toLowerCase();
const amountContext={
  bytes:/\b(?:max(?:imum)?|cap|limit|siz(?:e|es)|uploads?|payloads?|attachments?|body|bytes|accepts?|supports?|allocat\w*|allow\w*|reject\w*|at most|up to|no more than|at least|requires?|must)\b|<=|≤/,
  duration:/\b(?:time[ -]?outs?|deadlines?|time budget|retry budget|backoff|delays?|grace period|idle period|wait(?: time)?|ttl|time to live|expir\w*|interval|retention)\b/,
  rate:/\b(?:max(?:imum)?|allow\w*|cap\w*|limit\w*|quotas?|throttl\w*|burst\w*|rate|per (?:second|minute|hour)|rps|rpm|qps)\b/
};

function role(dimension:Dimension,context:string){
  if(dimension==='bytes'){
    if(/\b(?:response|download|export)\b/.test(context))return 'output';
    if(/\b(?:request|payload|upload|input|attachment|body)\b/.test(context))return 'input';
    return 'size';
  }
  if(dimension==='rate')return /\b(?:burst|peak)\b/.test(context)?'burst':'steady';
  if(/\b(?:ttl|time to live|expir\w*|retention)\b/.test(context))return 'expiry';
  if(/\b(?:backoff|retry delay|retry interval)\b/.test(context))return 'backoff';
  if(/\b(?:connection|connect|dial|handshake)\b/.test(context))return 'connect';
  if(/\b(?:idle|keep-alive)\b/.test(context))return 'idle';
  if(/\b(?:read|write|request|response|upstream|downstream|client|server|gateway|worker|database|db|query|lease)\b/.test(context))
    return [...new Set(context.match(/\b(?:read|write|request|response|upstream|downstream|client|server|gateway|worker|database|db|query|lease)\b/g))].sort().join(' ');
  if(/\b(?:deadline|budget)\b/.test(context))return 'deadline';
  if(/\b(?:timeout|time out)\b/.test(context))return 'timeout';
  return 'delay';
}

function quantity(line:EvidenceLine,dimension:Dimension,start:number,end:number,amount:number,label:string,unit:string,context:string):Quantity|undefined{
  if(!Number.isFinite(amount)||amount<0||amount>Number.MAX_SAFE_INTEGER||dimension==='bytes'&&!Number.isSafeInteger(amount))return;
  const scope=context.match(/\b(?:per|by)\s+(?:each\s+)?(tenant|user|client|account|ip|endpoint|route|service|worker|process|region|organization|project|key)\b/)?.[1]??'';
  return {line,dimension,start,end,amount,label,unit,topic:role(dimension,context),scope,operation:explicitRoute(line.text)};
}

function quantities(line:EvidenceLine){
  const results:Quantity[]=[];
  const normalized=terms(line.text);
  for(const [dimension,pattern] of patterns){
    if(!amountContext[dimension].test(normalized))continue;
    for(const match of line.text.matchAll(pattern)){
      if(results.length>=8)break;
      const start=match.index,end=start+match[0].length;
      if(/[-.,\d]/.test(line.text[start-1]??'')||results.some(q=>start<q.end&&end>q.start))continue;
      const value=toNumber(match[1]??match[5]);
      const context=terms(line.text.slice(line.text.lastIndexOf(';',start)+1,line.text.indexOf(';',end)===-1?undefined:line.text.indexOf(';',end)));
      if(!amountContext[dimension].test(context))continue;
      let unit:string,amount:number;
      if(dimension==='bytes'){
        unit='bytes';
        amount=value*byteUnits[match[2].toLowerCase()];
      }else if(dimension==='duration'){
        unit='ms';
        amount=value*timeMultiplier(match[2]);
      }else{
        unit=match[6]?.toLowerCase()==='qps'?'query':(match[2]??'request').toLowerCase().replace(/s$/,'').replace(/^req$/,'request');
        const period=match[6]?.toLowerCase()==='rpm'?60:match[6]?1:toNumber(match[3]??'1')*timeMultiplier(match[4])/1000;
        amount=value/period;
      }
      const found=quantity(line,dimension,start,end,amount,match[0],unit,context);
      if(found)results.push(found);
    }
  }
  const raw=/\b([\w-]+)(?:\s*["'])?\s*[:=]\s*(\d+(?:_\d+)*(?:\.\d+)?)(?![\w.]|\s*[-*+/])/g;
  for(const match of line.text.matchAll(raw)){
    if(results.length>=8)break;
    const start=match.index,end=start+match[0].length;
    if(results.some(q=>start<q.end&&end>q.start))continue;
    const key=terms(match[1]).replaceAll('-',' '),numeric=toNumber(match[2]);
    const rawBytes=amountContext.bytes.test(key)&&/\bbytes\b/.test(key);
    const rawTime=amountContext.duration.test(key)&&key.match(/\b(ms|millis(?:econds)?|seconds?|secs?|minutes?|mins?|hours?|hrs?)$/);
    const rawRate=key.match(/\b(requests?|reqs?|calls?|operations?|events?|messages?|tokens?|jobs?|hits?) per (second|minute|hour)$/);
    const prefix=line.text.slice(0,start).replace(/[\w-]+\s*[=:][^,;]+[,;]/g,' ');
    const context=terms(prefix)+' '+key;
    let found:Quantity|undefined;
    if(rawBytes)found=quantity(line,'bytes',start,end,numeric,match[2]+' bytes','bytes',context);
    else if(rawTime){
      const unit=rawTime[1].replace(/^millis$/,'ms');
      found=quantity(line,'duration',start,end,numeric*timeMultiplier(unit),match[2]+' '+unit,'ms',context);
    }else if(rawRate){
      const unit=rawRate[1].replace(/s$/,'').replace(/^req$/,'request');
      found=quantity(line,'rate',start,end,numeric/(timeMultiplier(rawRate[2])/1000),
        match[2]+' '+unit+'s per '+rawRate[2],unit,context);
    }
    if(found)results.push(found);
  }
  return results;
}

const direction=/\b(?:from|was|formerly|previously|current(?:ly)?)\b|\b(?:increase|raise|reduce|lower|change|move)\b/;
function statedQuantities(line:EvidenceLine,requested:boolean){
  const values=quantities(line).sort((a,b)=>a.start-b.start);
  if(!requested)return values;
  return values.filter((value,i)=>{
    const next=values[i+1];
    if(!next||next.line!==value.line||value.dimension!==next.dimension||value.unit!==next.unit)return true;
    const between=line.text.slice(value.end,next.start);
    const before=line.text.slice(Math.max(0,value.start-60),value.start).toLowerCase();
    return !( /^(?:\s*(?:->|→)\s*)$/.test(between)||/^\s+to\s+$/i.test(between)&&direction.test(before));
  });
}

const compatible=(a:Quantity,b:Quantity)=>{
  if(a.dimension!==b.dimension||a.unit!==b.unit||a.scope&&b.scope&&a.scope!==b.scope||a.operation&&b.operation&&a.operation!==b.operation)return false;
  if(a.topic===b.topic||a.dimension==='bytes'&&[a.topic,b.topic].includes('size'))return true;
  if(a.dimension!=='duration')return false;
  // A general timeout can match a qualified timeout if there is only one
  // candidate. Two different qualified boundaries require explicit mapping.
  const generic='timeout';
  const qualified=(topic:string)=>!['expiry','backoff','idle','delay','deadline'].includes(topic);
  return (a.topic===generic&&qualified(b.topic))||(b.topic===generic&&qualified(a.topic));
};

const unique=(values:Quantity[])=>[...new Map(values.map(q=>[[q.dimension,q.topic,q.scope,q.operation,q.unit,q.amount].join('|'),q])).values()];

export function limitEvidence(ticket:EvidenceLine[],contract:EvidenceLine[]){
  const before=unique(contract.flatMap(line=>statedQuantities(line,false)));
  const after=unique(ticket.flatMap(line=>statedQuantities(line,true)));
  if(before.length>48||after.length>48)return {before,after,comparisons:[],unmatched:after.slice(0,3).map(requested=>({requested,candidates:[]}))};
  const matches=after.map(requested=>({requested,candidates:before.filter(current=>compatible(requested,current))}));
  const comparisons=matches.flatMap(({requested,candidates})=>
    candidates.length===1&&matches.filter(match=>match.candidates.includes(candidates[0])).length===1
      ?[{requested,current:candidates[0]}]:[]);
  return {before,after,comparisons,unmatched:matches.filter(({requested})=>!comparisons.some(pair=>pair.requested===requested))};
}

const display=(value:number)=>String(Number(value.toPrecision(12)));
const formatted=(q:Quantity)=>q.dimension==='rate'?display(q.amount)+' '+q.unit+'s/s':String(q.amount)+' '+q.unit;

export function comparisonText(requested:Quantity,current:Quantity){
  if(requested.dimension==='bytes'){
    const verdict=requested.amount>current.amount?'exceeds the documented': 'fits within the documented';
    return 'The requested '+requested.label+' ('+formatted(requested)+') '+verdict+' '+current.label+' ('+formatted(current)+
      '). Confirm these values describe the same operation and quantity.';
  }
  const subject=requested.dimension==='duration'?'duration':'rate';
  const direction=requested.amount>current.amount?'is higher than':requested.amount<current.amount?'is lower than':'matches';
  const displayValue=(q:Quantity)=>q.label+(q.label.toLowerCase()===formatted(q)?'':' ('+formatted(q)+')');
  return 'The requested '+subject+' '+displayValue(requested)+' '+direction+' the documented '+displayValue(current)+
    '. Confirm the same '+(subject==='rate'?'window and accounting scope.':'operation and timer scope.');
}

export function boundaryTest(requested:Quantity,current:Quantity){
  if(requested.dimension==='bytes'){
    if(current.amount===0||current.amount===Number.MAX_SAFE_INTEGER)
      return 'Cover the zero or upper bound and the '+formatted(requested)+' requirement at the acceptance point.';
    return 'Exercise '+(current.amount-1)+', '+current.amount+' and '+(current.amount+1)+' bytes at the current boundary. Add a case for '+
      requested.amount+' bytes with the expected outcome agreed in the contract review.';
  }
  if(requested.dimension==='duration'){
    if(requested.topic==='expiry')return 'Use a controlled clock to verify validity and expiration at '+formatted(requested)+' and check existing behavior at '+formatted(current)+'.';
    if(requested.topic==='backoff')return 'Use a controlled clock to verify the retry schedule at '+formatted(requested)+' and that total attempts still fit the caller deadline.';
    return 'Use a controlled clock to finish before, at and just after '+formatted(requested)+'. Cover cancellation and caller error behavior, and retain a regression for '+formatted(current)+'.';
  }
  return 'With a controlled clock, exercise '+requested.label+' at the admitted boundary, one extra '+requested.unit+
    ', and the reset window. Verify the behavior for separate '+(requested.scope||current.scope||'accounting keys')+' and the existing '+current.label+' case.';
}
