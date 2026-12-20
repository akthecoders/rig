import type {Assignment} from './routes.ts';
import type {Role} from './route-policy.ts';

type Outcome='succeeded'|'failed'|'timed_out';
type Sample={outcome:Outcome;elapsedMs:number;at:number;monotonic:number};
type Series={role:Role;via:Role;assignment:Assignment;samples:Sample[]};
const age=24*60*60*1000;
const identity=(role:Role,via:Role,a:Assignment)=>JSON.stringify([role,via,a.provider,a.model,a.voice??null]);

// Session memory only. This module never receives a prompt, result, error,
// header, endpoint, credential or workspace identifier.
export function routeHistory(){
  const series=new Map<string,Series>();
  function record(role:Role,via:Role,assignment:Assignment,outcome:Outcome,started:number){
    const key=identity(role,via,assignment);
    const row:Series=series.get(key)??{role,via,assignment:{...assignment},samples:[]};
    series.delete(key);
    if(series.size>=128)series.delete(series.keys().next().value!);
    const monotonic=performance.now();
    if(row.samples.length>=32)row.samples.shift();
    row.samples.push({outcome,elapsedMs:Math.max(0,Math.ceil(monotonic-started)),at:Date.now(),monotonic});
    series.set(key,row);
  }
  function observations(){
    const oldest=performance.now()-age;
    return [...series.entries()].flatMap(([key,{role,via,assignment,samples}])=>{
      const recent=samples.filter(s=>s.monotonic>=oldest),last=recent.at(-1);
      if(!last){series.delete(key);return []}
      const elapsed=recent.filter(s=>s.outcome==='succeeded').map(s=>s.elapsedMs).sort((a,b)=>a-b);
      const n=elapsed.length;
      const middle=Math.floor(n/2);
      const medianSuccessMs=!n?null:n%2?elapsed[middle]:Math.round((elapsed[middle-1]+elapsed[middle])/2);
      return [{role,via,assignment:{...assignment},count:recent.length,succeeded:n,failed:recent.length-n,
        timedOut:recent.filter(s=>s.outcome==='timed_out').length,medianSuccessMs,lastAt:last.at,
        lastOutcome:last.outcome,lastElapsedMs:last.elapsedMs}];
    });
  }
  function forget(provider:string){for(const [key,row] of series)if(row.assignment.provider===provider)series.delete(key)}
  return {record,observations,forget,clear:()=>series.clear()};
}
export type Observation=ReturnType<ReturnType<typeof routeHistory>['observations']>[number];
