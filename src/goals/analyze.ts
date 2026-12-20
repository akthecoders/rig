import {Worker} from 'node:worker_threads';
import {fail} from '../contracts.ts';
import {observe,type Criterion,type Observation,type Source} from './planner.ts';

export type Job={criteria:{criterion:Criterion;requires?:string}[];source:Omit<Source,'read'>;body:string;at:number};

// Only trusted Rig passage matching runs in these threads. Source text is
// inert input. No project handles, provider channels or model code are sent.
export function analyze(job:Job){
  return job.criteria.map(({criterion,requires})=>({...observe(criterion,job.source,job.body,job.at),requires}));
}
let active=0;
export async function evaluateSnapshot(job:Job,until:number,check:()=>void):Promise<Observation[]>{
  check();
  if(job.source.bytes*job.criteria.length<32*1024)return analyze(job);
  if(active>=4)fail(503,'The local evidence analyzers are busy. Review the remaining read budget.');
  active++;
  let worker:Worker|undefined;
  let pulse:NodeJS.Timeout|undefined;
  try{
    const thread=worker=new Worker(new URL('./passage-worker.ts',import.meta.url),{
      env:{},execArgv:[],workerData:job,resourceLimits:{maxOldGenerationSizeMb:96,maxYoungGenerationSizeMb:16}
    });
    const result=await new Promise<Observation[]>((resolve,reject)=>{
      pulse=setInterval(()=>{
        try{
          if(performance.now()>=until)fail(409,'The read window expired.');
          check();
        }catch(error){reject(error)}
      },125);
      thread.once('message',resolve);
      const interrupted=()=>reject(Error('The local evidence check was interrupted.'));
      thread.once('error',interrupted);
      thread.once('exit',interrupted);
      thread.once('messageerror',interrupted);
    });
    check();
    return result;
  }finally{
    clearInterval(pulse);
    try{await worker?.terminate()}finally{active--}
  }
}
