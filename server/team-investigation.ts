import {randomUUID} from 'node:crypto';
import {fields,requireThat,validId,type Identity} from './team-access.ts';
import {checkInvestigation,claimInvestigation,finishInvestigation,intakeTime,investigationPin,investigationRevision,sweepIntake,
  type IntakeReading,type InvestigationRef} from './team-intake.ts';
import type {FixtureLedger} from './ledger.ts';
import type {State,Store} from './team-state.ts';

type FixtureRecord=InvestigationRef&{
  release:{id:string;artifactId:string;observedAt:number};
  metric:{id:string;artifactId:string;observedAt:number;kind:IntakeReading['metric'];value:number;limit:number};
};

const integer=(value:unknown,min:number,max:number):value is number=>
  typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max;
const key=(ref:InvestigationRef)=>[ref.orgId,ref.projectId,ref.sourceId,ref.eventId,ref.evidenceRevision].join('/');

function observation({metric,release,evidenceRevision}:FixtureRecord){
  const reading:IntakeReading={artifactId:metric.artifactId,releaseArtifactId:release.artifactId,releaseObservedAt:release.observedAt,
    metric:metric.kind,observedAt:metric.observedAt,value:metric.value,limit:metric.limit};
  return {reading,citations:[
    {kind:'release' as const,id:release.id,revision:evidenceRevision},
    {kind:'metric' as const,id:metric.id,revision:evidenceRevision}
  ]};
}

// Frozen independent fixture input. A delivery provides only an event identity
// and revision, never either of the observations or a destination to query.
export class InvestigationFixture {
  readonly #records=new Map<string,{row:FixtureRecord;pin:string}>();
  constructor(input:unknown){
    requireThat(Array.isArray(input)&&input.length<=512);
    for(const item of input){
      fields(item,['orgId','projectId','sourceId','eventId','evidenceRevision','release','metric']);
      const {orgId,projectId,sourceId,eventId,evidenceRevision,release,metric}=item;
      requireThat(validId(orgId)&&validId(projectId)&&validId(sourceId)&&validId(eventId)&&investigationRevision(evidenceRevision));
      fields(release,['id','artifactId','observedAt']);
      fields(metric,['id','artifactId','observedAt','kind','value','limit']);
      requireThat(validId(release.id)&&validId(release.artifactId)&&validId(metric.id)&&validId(metric.artifactId)&&
        release.id!==metric.id&&intakeTime(release.observedAt)&&intakeTime(metric.observedAt)&&
        release.observedAt<=metric.observedAt&&
        (metric.kind==='duration_ms'||metric.kind==='error_count'||metric.kind==='queue_depth')&&
        integer(metric.value,0,1_000_000_000)&&integer(metric.limit,0,1_000_000_000));
      const row:FixtureRecord={orgId,projectId,sourceId,eventId,evidenceRevision,
        release:{id:release.id,artifactId:release.artifactId,observedAt:release.observedAt},
        metric:{id:metric.id,artifactId:metric.artifactId,observedAt:metric.observedAt,kind:metric.kind,value:metric.value,limit:metric.limit}};
      const entry=key(row);
      requireThat(!this.#records.has(entry));
      this.#records.set(entry,{row,pin:investigationPin(row,observation(row))});
    }
  }
  // Notice admission checks only this precomputed digest. Serving a reading
  // still requires the investigator's separately authorized attempt.
  readonly pin=(ref:InvestigationRef)=>this.#records.get(key(ref))?.pin;
  read(ref:InvestigationRef,signal:AbortSignal){
    signal.throwIfAborted();
    const record=this.#records.get(key(ref));
    if(!record)return;
    return observation(record.row);
  }
}

type Hook=(signal:AbortSignal)=>Promise<void>;
async function waitFor(hook:Hook|undefined,signal:AbortSignal){
  signal.throwIfAborted();
  if(!hook)return;
  let interrupt=()=>{};
  const expired=new Promise<never>((_,reject)=>{
    interrupt=()=>reject(signal.reason);
    signal.addEventListener('abort',interrupt,{once:true});
  });
  try{await Promise.race([hook(signal),expired]);signal.throwIfAborted();}
  finally{signal.removeEventListener('abort',interrupt);}
}

export function createIntakeInvestigator(config:{
  store:Store;ledger:FixtureLedger;actors:Identity[];evidence:InvestigationFixture;
  beforeRead?:Hook;afterRead?:Hook;
}){
  const {store,ledger,actors,evidence}=config;
  const worker=randomUUID(),lifetime=new AbortController();
  const serviceEpoch=ledger.bindOrganizations(actors);
  requireThat(store.mutateTimed,'NOT_AVAILABLE',404);
  async function runOne(org:string){
    if(lifetime.signal.aborted)return 'stopped';
    requireThat(validId(org));
    const epoch=serviceEpoch(org);
    const timed=async<T>(operation:(state:State,now:number,blocked:boolean)=>T)=>{
      const result=await store.mutateTimed!(org,epoch,(state,now)=>{
        requireThat(serviceEpoch(org,state)===epoch,'RECOVERY_REQUIRED',409);
        const blocked=sweepIntake(state,now,actors);
        return operation(state,now,blocked);
      });
      requireThat(serviceEpoch(org)===epoch,'RECOVERY_REQUIRED',409);
      return result;
    };
    const {claim,blocked}=await timed((state,now,blocked)=>({
      claim:lifetime.signal.aborted?undefined:claimInvestigation(state,worker,actors,now,evidence.pin),blocked
    }));
    if(!claim)return blocked?'blocked':'idle';
    const signal=AbortSignal.any([lifetime.signal,AbortSignal.timeout(4000)]);
    try{
      await waitFor(config.beforeRead,signal);
      const checkedAt=await timed((state,now)=>!signal.aborted&&checkInvestigation(state,claim,worker,actors,now)?now:undefined);
      if(checkedAt===undefined)return 'stale';
      const observed=evidence.pin(claim)===claim.evidencePin?evidence.read(claim,signal):undefined;
      await waitFor(config.afterRead,signal);
      return await timed((state,now)=>signal.aborted?'interrupted':
        now<checkedAt?'stale':finishInvestigation(state,claim,worker,actors,now,observed));
    }catch(error){
      if(signal.aborted)return 'interrupted';
      throw error;
    }
  }
  return {runOne,close:()=>lifetime.abort()};
}
