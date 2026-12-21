import type {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {digest,fail,id,missing,only,stale,type Data} from './contracts.ts';
import type {prepareWork} from './engineering.ts';
import {grant} from './assistant.ts';
import {seed,type Source} from '../fixtures/lab/seeds.ts';

export {incidentInvestigation} from './investigation-intake.ts';

export function investigations(db:DatabaseSync,beforeRead?:(source:Source)=>void){
  const jobs=new Map<string,Data>(),running=new Map<string,number>();
  let active=0;
  function valid(job:Data){
    try{
      if(job.engine)return job.expires>performance.now()&&job.engine.valid();
      const g=grant(db,job.projectId);
      return !!db.prepare('SELECT 1 FROM projects WHERE id=? AND archived=0').get(job.projectId)&&
        g.grant_revision===job.epoch&&g.variant===job.variant&&job.expires>performance.now();
    }catch{return false}
  }
  function stop(j:Data){
    j.status='cancelled';
    for(const s of j.steps){s.state='cancelled';delete s.observations}
  }
  function timeout(j:Data){
    if(!j.engine)return stop(j);
    j.status='partial';
    for(const s of j.steps)if(['waiting','running'].includes(s.state))s.state='failed';
  }
  function pump(){
    for(const j of jobs.values()){
      if(j.status!=='running')continue;
      if(!valid(j)){stop(j);continue}
      if(performance.now()>j.deadline){timeout(j);continue}
      for(const step of j.steps){
        if(step.state!=='waiting')continue;
        const deps=step.after.map((n:number)=>j.steps[n].state);
        if(deps.some((x:string)=>x==='failed'||x==='blocked')){step.state='blocked';continue}
        if(!deps.every((x:string)=>x==='complete'))continue;
        if(active>=4||(running.get(step.source)??0)>=2)continue;
        if(j.calls>=12){step.state='blocked';continue}
        active++;running.set(step.source,(running.get(step.source)??0)+1);
        step.state='running';j.calls++;
        void read(j,step).finally(()=>{
          active--;running.set(step.source,running.get(step.source)!-1);
          pump();
        });
      }
      if(j.steps.every((s:Data)=>!['running','waiting'].includes(s.state))){
        j.status=j.steps.every((s:Data)=>s.state==='complete')?'complete':'partial';
        j.expires=performance.now()+60000;
      }
    }
  }
  async function read(j:Data,step:Data){
    try{
      if(j.engine){
        const check=()=>{
          if(j.status!=='running'||!valid(j)||performance.now()>j.deadline)stale();
        };
        check();
        beforeRead?.(step.source);
        const obs=await j.engine.read(step,j.deadline,check);
        check();
        j.bytes+=Buffer.byteLength(JSON.stringify(obs));
        if(j.bytes>2*1024*1024)step.state='failed';
        else {step.observations=[obs];step.state='complete'}
        return;
      }
      const {readSources}=await import('./lab/broker.ts');
      if(!valid(j)||j.status!=='running'||performance.now()>j.deadline)return stop(j);
      const state=seed('relay',j.scenario,undefined,j.variant==='changed'?'tighten':undefined);
      const r=await readSources(state,j.route,[step.source],{
        deadline:j.deadline,beforeRead,checkAccess(){
          if(!valid(j)||j.status!=='running')throw Error('Read cancelled.');
        }
      });
      if(!valid(j)||j.status!=='running'||performance.now()>j.deadline)return stop(j);
      j.bytes+=Buffer.byteLength(JSON.stringify(r.observations));
      if(j.bytes>2*1024*1024||!r.observations.length)step.state='failed';
      else {step.observations=r.observations;step.state='complete'}
    }catch{if(j.status==='running')step.state='failed'}
  }
  function handle(p:string,op:string,a:Data,engine?:ReturnType<typeof prepareWork>){
    const binding=digest([a.contextId,p,a.workItemId,a.taskId,a.sessionId]);
    if(op==='assistant.prepare'&&engine){
      for(const [k,j] of jobs)if(!valid(j)){stop(j);jobs.delete(k)}
      if(jobs.size>=64)fail(409,'Too many active investigations.');
      const {steps,manifestDigest,omitted,route}=engine;
      const planId=randomUUID(),planDigest=digest(['engineering.v1',binding,planId,engine.signature,steps]);
      jobs.set(planId,{engine,planId,binding,context:a.contextId,planDigest,projectId:p,route,
        status:'preview',steps,expires:performance.now()+60000,calls:0,bytes:0});
      return {planId,planDigest,steps:structuredClone(steps),manifestDigest,omitted,transport:route,expiresInMs:60000};
    }
    if(op==='assistant.plan'){
      const g=grant(db,p);
      const ref=db.prepare("SELECT reference FROM work_items JOIN tasks USING(project_id,work_item_id) WHERE project_id=? AND work_item_id=? AND task_id=? AND target='fixture'").get(p,a.workItemId,a.taskId)?.reference;
      if(ref!=='INC-42'&&ref!=='DEV-284')missing();
      const incident=ref==='INC-42';
      const sources:Source[]=incident?['pager','release','monitoring','ci','rotation','directory']:['tracker','forge'];
      const branches=a.branches??sources.map(source=>({source,after:[]}));
      if(!Array.isArray(branches)||!branches.length||branches.length>6)fail(400,'Expected one to six reads.');
      const steps=branches.map((s,i)=>{
        only(s,'source after');
        if(!sources.includes(s.source)||!Array.isArray(s.after)||new Set(s.after).size!==s.after.length||s.after.length>i||!s.after.every((v:number)=>Number.isInteger(v)&&v>=0&&v<i))fail(400,'Unsupported capability or dependency.');
        return {source:s.source,capability:s.source+'.read',after:s.after,state:'waiting'};
      });
      for(const [k,j] of jobs)if(!valid(j)){stop(j);jobs.delete(k)}
      if(jobs.size>=64)fail(409,'Too many active investigations.');
      const planId=randomUUID(),planDigest=digest([binding,steps,g.grant_revision,g.variant]);
      jobs.set(planId,{planId,binding,context:a.contextId,planDigest,projectId:p,scenario:incident?'incident':'feature',epoch:g.grant_revision,variant:g.variant,
        route:g.route,status:'preview',steps,expires:performance.now()+60000,calls:0,bytes:0});
      return {planId,planDigest,steps:structuredClone(steps)};
    }
    const key=id(op==='investigation.start'?a.planId:a.investigationId),j=jobs.get(key);
    if(!j||binding!==j.binding)missing();
    // A known fixture job must surface access loss so the client can clear
    // its existing view. Never reveal grant state for a foreign handle.
    if(!j.engine)grant(db,p);
    if(!valid(j))missing();
    if(op==='investigation.start'){
      if(j.status!=='preview'||j.planDigest!==a.planDigest)stale();
      j.status='running';j.deadline=performance.now()+20000;j.expires=j.deadline+60000;pump();
    }else if(j.status==='preview')missing();
    else if(op==='investigation.cancel')stop(j);
    else if(j.status==='running'&&performance.now()>j.deadline)timeout(j);
    if(op==='assistant.card'){
      if(!j.engine)missing();
      return {schemaVersion:1,cardId:key,destination:'document',...j.engine.card(j)};
    }
    const steps=j.engine?j.steps.map(({observations,...s}:Data)=>({...s,evidenceId:observations?.[0]?.evidenceId,route:observations?.[0]?.route})):j.steps;
    return {investigationId:key,status:j.status,steps:structuredClone(steps),calls:j.calls,gaps:j.steps.filter((s:Data)=>s.state!=='complete').map((s:Data)=>s.source)};
  }
  function clear(context:string){for(const [k,j] of jobs)if(j.context===context){stop(j);jobs.delete(k)}}
  return {handle,clear,close(){for(const j of jobs.values())stop(j);jobs.clear()}};
}
