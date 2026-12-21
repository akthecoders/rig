import {Fault} from './registry.ts';

type Kind='mcp'|'direct';
// Only validated loopback ports can enter the table. No requests, source
// names, credentials, response text or timers survive a failed operation.
const pauses=new Map<number,number>();
const fallback=60_000;
function key(kind:Kind,port:number){
  if((kind!=='mcp'&&kind!=='direct')||!Number.isSafeInteger(port)||port<1024||port>65535)
    throw Error('Invalid local connector.');
  return kind==='mcp'?port:-port;
}

function delay(headers:readonly string[]|undefined){
  if(!Array.isArray(headers)||headers.length!==1||typeof headers[0]!=='string')return fallback;
  const value=headers[0];
  if(/^[0-9]+$/.test(value)){
    // Never shorten an excessive server delay to a timer's maximum.
    const ms=Number(value)*1000;
    return Number.isSafeInteger(ms)?ms:Infinity;
  }
  // Date.parse alone accepts local formats, bad weekdays and rolled dates.
  if(value.length!==29)return fallback;
  const at=Date.parse(value);
  if(!Number.isFinite(at)||new Date(at).toUTCString()!==value)return fallback;
  return Math.max(0,at-Date.now());
}

export class ConnectorRateLimit extends Fault {
  constructor(until=0){
    const seconds=Math.ceil((until-performance.now())/1000);
    const duration=seconds>=3600?'1 hour':seconds===1?'1 second':seconds+' seconds';
    super(429,'A local connector is rate limited. '+(seconds>0?
      'Wait at least '+duration+' before reviewing the source again.':'Review the source again when ready.'),
      'CONNECTOR_RATE_LIMIT');
  }
}

// Errors can cross the local RPC or voice socket as plain JSON. Only
// accept the exact local grammar, even if the upstream error has our code.
export function connectorPauseText(value:unknown){
  const prefix='A local connector is rate limited. ';
  if(typeof value==='string'&&value.startsWith(prefix)){
    const detail=value.slice(prefix.length);
    if(detail==='Review the source again when ready.'||
      /^Wait at least (?:1 hour|1 second|(?:[2-9]|[1-9]\d{1,2}|[12]\d{3}|3[0-5]\d{2}) seconds) before reviewing the source again\.$/.test(detail))
      return value;
  }
  return prefix+'Wait before reviewing the source again.';
}

export function assertConnectorReady(kind:Kind,port:number){
  const id=key(kind,port),until=pauses.get(id);
  if(until===undefined)return;
  if(performance.now()<until)throw new ConnectorRateLimit(until);
  pauses.delete(id);
}

// Adapters normally replace failures with a fixed protocol-specific error.
// Only a local pacing decision may pass through that boundary unchanged.
export function preserveConnectorPause(error:unknown,signal?:AbortSignal){
  if(error instanceof ConnectorRateLimit){
    signal?.throwIfAborted();
    throw error;
  }
}

export function pauseConnector(kind:Kind,port:number,headers:readonly string[]|undefined){
  const id=key(kind,port),ms=delay(headers),now=performance.now();
  const until=Math.max(pauses.get(id)??0,ms>Number.MAX_SAFE_INTEGER-now?Infinity:now+ms);
  if(until>now)pauses.set(id,until);
  else pauses.delete(id);
  // Even Retry-After: 0 fails this attempt. A later request needs fresh
  // user action and goes through normal authorization.
  return new ConnectorRateLimit(until);
}
