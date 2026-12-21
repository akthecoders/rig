import {randomUUID} from 'node:crypto';
import {setImmediate as yieldTurn} from 'node:timers/promises';
import {serviceIntake,sweepIntake} from './team-intake.ts';
import {createIntakeInvestigator,type InvestigationFixture} from './team-investigation.ts';
import {authorized,binding,Denied,digest,fields,object,requireThat,role,validId,type Data,type Identity} from './team-access.ts';
import {stamped,versions,type State,type Store} from './team-state.ts';
import {offlineProjection,resolutionSnapshot,syncOperation} from './team-sync.ts';
import {recheckDispatch,runOperation,sweep,type Mapping,type RunContext} from './team-runs.ts';
import {sweepWorkPatterns,workBoard,workLease,workOperation} from './team-work.ts';
import type {FixtureLedger,Intent} from './ledger.ts';

type Config={store:Store;ledger:FixtureLedger;actors:Identity[];clock?:()=>number;mapping?:Mapping;
  beforeApply?:()=>void;investigationEvidence?:InvestigationFixture;
  beforeInvestigationRead?:(signal:AbortSignal)=>Promise<void>;afterInvestigationRead?:(signal:AbortSignal)=>Promise<void>};
const fixture:Mapping={tenant:'local',accountId:'synthetic',revision:'1',baseRef:'rev-C',bindingRevision:'1',
  checkoutGeneration:'1',checksPass:true,evidenceRevision:'results-C'};

// A pre-restore process is fenced for that organization. Keep the fence
// intact while still servicing unrelated claims, grants and queued work.
// Report a count only. Exceptions can contain identity or storage details.
export async function sweepFixture(orgs:readonly string[],jobs:()=>Promise<void>,expire:(org:string)=>Promise<void>){
  let failures=0;
  try{await jobs()}catch{failures++}
  for(const org of new Set(orgs)){
    try{await expire(org)}catch{failures++}
  }
  return failures;
}

export function teamFixture(config:Config){
  const {actors,store,ledger}=config,clock=config.clock??Date.now;
  const serviceEpoch=ledger.bindOrganizations(actors);
  const organizations=new Set(actors.map(a=>a.orgId));
  const brokerInstanceId=randomUUID();
  const evidence=config.investigationEvidence;
  const investigator=evidence?createIntakeInvestigator({store,ledger,actors,evidence,
    beforeRead:config.beforeInvestigationRead,afterRead:config.afterInvestigationRead}):undefined;
  const running=new Map<string,Promise<void>>();
  const nudged=new Set<string>();
  let closing=false;
  function kickInvestigation(org:string){
    if(!investigator||closing)return;
    if(running.has(org)){nudged.add(org);return}
    const job=Promise.resolve().then(async()=>{
      try{
        for(let count=1;!closing;count++){
          // A delivery can commit after the claim saw an empty queue but
          // before it returns. One new probe absorbs all such wake-ups.
          nudged.delete(org);
          const outcome=await investigator.runOne(org);
          if(outcome!=='complete'&&outcome!=='blocked'&&!(outcome==='idle'&&nudged.has(org)))break;
          if(!closing&&count%4===0)await yieldTurn();
        }
      }catch{
        // An uncertain claim or finish belongs to the normal lease sweep.
        // Never replay it in response to a queued wake-up.
      }finally{
        nudged.delete(org);
        running.delete(org);
      }
    });
    running.set(org,job);
  }
  async function timed<T>(org:string,epoch:string,write:(state:State,now:number)=>T){
    const checked=(state:State,now:number)=>{
      // The underlying store lazily initializes new organizations. A missing
      // restored row lacks the installation pin and must roll back instead.
      requireThat(serviceEpoch(org,state)===epoch,'RECOVERY_REQUIRED',409);
      return write(state,now);
    };
    const result=store.mutateTimed&&(investigator||!config.clock)?await store.mutateTimed(org,epoch,checked):
      await store.mutate(org,epoch,state=>checked(state,clock()));
    requireThat(serviceEpoch(org)===epoch,'RECOVERY_REQUIRED',409);
    return result;
  }
  function lookup(key:string){
    const matches=actors.filter(a=>binding(a)===key&&a.active);
    return matches.length===1?matches[0]:undefined;
  }
  function context(org:string):RunContext{
    return {ledger,lookup,mapping:config.mapping??{...fixture,tenant:org},brokerInstanceId};
  }
  async function expire(org:string){
    const epoch=serviceEpoch(org);
    const uncertain=await timed(org,epoch,(s,now)=>{
      sweep(s,now,context(org));
      sweepWorkPatterns(s,now,actors);
      sweepIntake(s,now,actors);
      return Object.values(s.actions).filter(x=>x.state==='needs_reconciliation').map(x=>x.item);
    });
    for(const item of uncertain)if(!ledger.lookup(item))ledger.fence(item);
    kickInvestigation(org);
  }
  async function execute(actor:Identity,path:string,request:unknown,offlineView=false):Promise<Data>{
    const identity=binding(actor),credential=actor.credentialVersion;
    // A revoked caller may be the first request to observe an issuer
    // withdrawal. Record it before the ordinary credential check denies it.
    const bound=organizations.has(actor.orgId)?serviceEpoch(actor.orgId):undefined;
    const auth=(now=clock())=>{
      const current=lookup(identity);
      requireThat(current&&current.credentialVersion===credential,'UNAUTHENTICATED',401);
      authorized(current,now);
      return current;
    };
    const a=auth(),org=a.orgId,authority=digest(a);
    const currentCaller=()=>requireThat(digest(auth())===authority,'RESYNC_REQUIRED',409);
    fields(request,['requestId','version','incarnation','visibilityVersion','policyVersion','input']);
    const envelope=structuredClone(request);
    const {requestId,input}=envelope;
    requireThat(envelope.version===2&&validId(requestId));
    requireThat(object(input));
    const run=path.match(/^projects\/([a-f0-9-]+)\/((?:runs|reviews|actions|work|intake)\/[a-z]+)$/);
    const projectId=run?.[1],op=run?.[2]??path;
    const board=!!projectId&&op.startsWith('work/');
    const intake=!!projectId&&op.startsWith('intake/');
    if(a.serviceKind)requireThat(path==='sync/open'||a.serviceKind==='fixture-intake'&&intake&&
      (op==='intake/status'||op==='intake/deliver'),'NOT_AVAILABLE',404);
    if(run)requireThat(validId(projectId));
    const write=run&&!['runs/status','runs/list','reviews/get','actions/status','work/list','intake/status'].includes(op);
    const receiptKey='r:'+requestId;
    const hash=digest({path,input});
    const epoch=bound??serviceEpoch(org),c=context(org);
    const validate=(s:State,now=clock())=>{
      const current=auth(now),v=versions(s,current);
      requireThat(path==='sync/open'||envelope.incarnation===v.incarnation&&envelope.visibilityVersion===v.visibilityVersion&&
        envelope.policyVersion===v.policyVersion,'RESYNC_REQUIRED',409);
      return current;
    };
    const transaction=async(probe:boolean)=>{
      return timed(org,epoch,(state,now)=>{
        const current=validate(state,now);
        sweep(state,now,c);
        sweepWorkPatterns(state,now,actors);
        sweepIntake(state,now,actors);
        const s=structuredClone(state);
        let result:Data,intent:Intent|undefined;
        try{
          if(path==='sync/open'){
            fields(input,[]);
            result={orgId:org,principalId:a.principalId,deviceId:a.deviceId,serverTime:new Date(now).toISOString(),
              ...(offlineView===true&&!current.serviceKind&&{offlineView:offlineProjection(s,current),publicationReview:1})};
          }else if(projectId){
            const prior=write&&s.receipts[receiptKey];
            if(prior){
              requireThat(prior.binding===binding(current)&&prior.projectId===projectId&&prior.hash===hash,'REVISION_CONFLICT',409);
              requireThat(prior.at>now-30*86400000,'OUTCOME_UNKNOWN',409);
              const id=prior.value.actionId;
              if(intake){
                const live=serviceIntake(s,current,projectId,'intake/status',{sourceId:input.sourceId},now,actors,!!investigator);
                if(op==='intake/deliver'){
                  // Do not re-enter even a read-only delivery if its receipt
                  // outlived the event cache or the original service lease.
                  requireThat(live.leaseId===input.leaseId,'NOT_AVAILABLE',404);
                }
              }
              result=intake?{status:'recorded'}:board?{status:'recorded',revision:workBoard(s,current,projectId,now,actors).revision}:
                validId(id)?runOperation(s,current,projectId,'actions/status',{actionId:id},now,c):
                validId(prior.value.taskId)?runOperation(s,current,projectId,'runs/status',{taskId:prior.value.taskId},now,c):{status:'recorded'};
            }else{
              if(intake&&write)requireThat(Object.values(s.receipts).filter(r=>r.value.sourceClass==='fixture-intake').length<512,'RATE_LIMIT',429);
              result=intake?serviceIntake(s,current,projectId,op,input,now,actors,!!investigator,evidence?.pin):board?
                workOperation(s,current,projectId,op,input,now,actors):runOperation(s,current,projectId,op,input,now,c);
              if(write)s.receipts[receiptKey]={binding:binding(current),projectId,hash,at:now,value:{...result,...(intake?{sourceClass:'fixture-intake'}:{}),
                ...(validId(input.taskId)?{taskId:input.taskId}:{})}};
              if(op==='actions/begin')intent=s.actions[String(input.actionId)].item;
            }
          }else result=syncOperation(s,current,path,input,now);
          const response:Data={...result,...versions(s,current)};
          requireThat(Buffer.byteLength(JSON.stringify(response))<1048064,'TOO_LARGE',413);
          // A review page counts toward approval only once its delivery
          // authorization succeeds in the second transaction below.
          if(!probe&&op!=='reviews/get')Object.assign(state,s);
          return {response,intent,error:undefined,stamp:digest(stamped(s,current)),
            boardStamp:board&&projectId?digest(workBoard(s,current,projectId,now,actors)):undefined,
            resolutions:path==='sync/resolutions'?digest(resolutionSnapshot(s,current)):undefined};
        }catch(e){
          // Sweep is committed even if this transition is rejected.
          if(e instanceof Denied)return {error:e,response:undefined,intent:undefined,stamp:''};
          throw e;
        }
      });
    };
    if(op==='actions/begin'){
      const check=await transaction(true);
      if(check.error)throw check.error;
      currentCaller();
      if(check.intent)ledger.append(check.intent); // durable acknowledgment outside the PostgreSQL transaction
    }
    const out=await transaction(false);
    if(out.error)throw out.error;
    if(out.intent){
      // Only the first committed transition can reach this branch. A lost response
      // is resolved through status, never by issuing another send.
      config.beforeApply?.();
      const item=out.intent;
      const applied=await timed(org,epoch,(state,now)=>{
        const current=validate(state,now);sweep(state,now,c);
        if(!recheckDispatch(state,item,c,now)||
          !role(current,item.projectId,'dispatch')||digest(stamped(state,current))!==out.stamp)return false;
        // Only the synchronous, in-process fixture counter belongs here.
        // No await or external call between the last authorization check
        // and consumption. A failed COMMIT still leaves independent proof.
        ledger.apply(item,brokerInstanceId);
        return true;
      });
      requireThat(applied,'OUTCOME_UNKNOWN',409);
    }
    // Reauthorize on a fresh transaction after snapshot materialization or mutation.
    const checkDelivery=(state:State,now:number)=>{
      const current=auth(now);
      requireThat(digest(stamped(state,current))===out.stamp,'RESYNC_REQUIRED',409);
      if(path==='sync/open'&&out.response.offlineView!==undefined)
        requireThat(offlineProjection(state,current)===out.response.offlineView,'RESYNC_REQUIRED',409);
      if(path==='sync/browse'){
        const live=syncOperation(state,current,path,input,now);
        requireThat(live.revision===out.response.revision,'RESYNC_REQUIRED',409);
        out.response.validForMs=live.validForMs;
      }
      if(path==='sync/resolutions'){
        sweep(state,now,c);
        requireThat(digest(resolutionSnapshot(state,current))===out.resolutions,'RESYNC_REQUIRED',409);
      }
      if(intake&&projectId){
        const live=serviceIntake(state,current,projectId,'intake/status',{sourceId:input.sourceId},now,actors,!!investigator);
        if(op==='intake/status')requireThat(out.response.leaseId===live.leaseId,'RESYNC_REQUIRED',409);
        if(op==='intake/deliver')requireThat(live.leaseId===input.leaseId,'RESYNC_REQUIRED',409);
        if(op==='intake/enroll'&&out.response.leaseId)requireThat(live.leaseId===out.response.leaseId,'RESYNC_REQUIRED',409);
      }
      if(board&&projectId){
        requireThat(digest(workBoard(state,current,projectId,now,actors))===out.boardStamp,'RESYNC_REQUIRED',409);
        if(op==='work/list')out.response.validForMs=workLease(state,current,projectId,now,actors);
      }
      // Re-check the contributing author and source grant as well as the
      // caller. A revoked or superseded proposal cannot cross this boundary.
      if(projectId&&op==='reviews/get'){
        sweep(state,now,c);
        if(state.jobs[String(input.taskId)]?.phase!=='waiting_review')return false;
        const page=runOperation(state,current,projectId,op,input,now,c);
        requireThat(page.manifestDigest===out.response.manifestDigest&&page.bytes===out.response.bytes,'STALE_APPROVAL',409);
      }
      return true;
    };
    const delivered=await timed(org,epoch,(state,now)=>{
      if(!board&&!intake)return checkDelivery(state,now);
      // A grant or membership may have ended after materialization. Persist
      // both sweeps even when delivery is denied. Rejoining requires fresh
      // consent and cannot revive a withdrawn approval or an expired lease.
      sweepWorkPatterns(state,now,actors);
      sweepIntake(state,now,actors);
      try{return checkDelivery(state,now)}
      catch(error){
        if(error instanceof Denied)return error;
        throw error;
      }
    });
    if(delivered instanceof Denied)throw delivered;
    requireThat(delivered,'STALE_APPROVAL',409);
    currentCaller();
    if(op==='intake/deliver'&&out.response.investigation==='queued')kickInvestigation(org);
    return out.response;
  }
  return {execute,expire,inspectAuthority:serviceEpoch.inspect,investigate:investigator?.runOne,async closeInvestigations(){
    closing=true;
    investigator?.close();
    await Promise.all(running.values());
  }};
}
