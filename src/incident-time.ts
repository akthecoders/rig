import {fail} from './contracts.ts';

function invalidWebhook(): never {
  return fail(400,'Invalid incident provider export.');
}

export const millisecondsToNs=(time:number)=>BigInt(time)*1_000_000n;

// Alertmanager uses RFC3339 timestamps and can include nanoseconds.
export function incidentInstant(value: unknown) {
  if (typeof value !== 'string') invalidWebhook();
  const match = /^(\d{4}-\d\d-\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!match || Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 59) invalidWebhook();
  const zone = match[6];
  if (zone!=='Z' && (Number(zone.slice(1,3)) > 23 || Number(zone.slice(4,6)) > 59)) invalidWebhook();
  const day = new Date(match[1]+'T00:00:00Z');
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0,10) !== match[1]) invalidWebhook();
  const millis = Date.parse(match[1]+'T'+match[2]+':'+match[3]+':'+match[4]+zone);
  if (!Number.isSafeInteger(millis) || millis < 0 || millis > 253402300799999) invalidWebhook();
  const fraction = (match[5] ?? '').padEnd(9,'0');
  return {ns:millisecondsToNs(millis) + BigInt(fraction),
    text:new Date(millis).toISOString().slice(0,19)+(fraction==='000000000'?'':'.'+fraction.replace(/0+$/,''))+'Z'};
}
