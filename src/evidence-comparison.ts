import {digest} from './contracts.ts';
import {normalizeResearch,sensitive} from './retrieval/runtime-rank.ts';

// A mismatch is a prompt for review. Identical strings, copied observations
// and even two agreeing snapshots are never independent confirmation.
export type Statement={passage:string;fields:[string,string][]};
const facts=/\b(\d{1,12}(?:\.\d{1,6})?)\s*(milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|hours?|hrs?|retries|requests?|bytes?|mb|gb|kb)\b|(\d{1,3}(?:\.\d{1,6})?)\s*%|\b((?:not\s+)?(?:enabled|disabled|allowed|denied|passing|failing|passed|failed|healthy|unhealthy|available|unavailable|supported|active|inactive))\b/gu;
const states=[['enabled','disabled'],['allowed','denied'],['passing','failing'],['passed','failed'],['healthy','unhealthy'],['available','unavailable'],['supported'],['active','inactive']];
export function statement(text:string):Statement|undefined {
  if(!text||text.length>1000||sensitive(text))return;
  const line=normalizeResearch(text);
  const fields:[string,string][]=[];
  for(const match of line.matchAll(facts)){
    const [raw,amount,unit,percent,state]=match;
    const prefix=line.slice(0,match.index).split(/[.;!?]/).at(-1)!.trim();
    const label=prefix.replace(/(?:\s+is|\s+was|[:=])$/u,'').trim().split(/\s+/u).slice(-5).join(' ');
    if(!/\p{L}/u.test(label))continue;
    let family=unit,value=Number(amount);
    if(state){
      const key=state.replace(/^not /,'');
      const pair=states.findIndex(set=>set.includes(key));
      if(pair<0)continue;
      family='state'+pair;
      value=Number((key===states[pair][0])!==state.startsWith('not '));
    }else if(percent){family='percent';value=Number(percent);}
    else if(/^(?:ms|milliseconds?|s|secs?|seconds?|minutes?|mins?|hours?|hrs?)$/u.test(unit)){
      family='duration';
      value=Number((value*(unit.startsWith('h')?3600000:unit.startsWith('min')?60000:unit.startsWith('s')?1000:1)).toFixed(6));
    }
    if(!raw||!Number.isFinite(value))continue;
    fields.push([digest([label,family]),digest(value)]);
    if(fields.length===8)break;
  }
  return {passage:digest(line),fields};
}
export function differences(rows:(Statement|undefined)[]){
  const seen=new Map<string,{indices:Set<number>;values:Set<string>}>();
  for(const [i,row] of rows.entries()){
    for(const [key,value] of row?.fields??[]){
      const group=seen.get(key)??{indices:new Set<number>(),values:new Set<string>()};
      group.indices.add(i);
      group.values.add(value);
      seen.set(key,group);
    }
  }
  // Every citation making a disputed claim needs review, including later
  // copies of the first value. Reordering search hits cannot change this.
  const conflicts=new Set<number>();
  for(const {indices,values} of seen.values()){
    if(indices.size>1&&values.size>1)for(const index of indices)conflicts.add(index);
  }
  return [...conflicts].sort((a,b)=>a-b);
}
