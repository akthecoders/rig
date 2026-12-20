import type {Entry, Seed, Source} from '../../fixtures/lab/seeds.ts'
import type {Observation} from './broker.ts'
import {operations} from './operations.ts'

type Conclusion = {answer:string;summary:string;evidence:string[];[key:string]:any}

const unknown=():Conclusion=>({answer:'insufficient_evidence',summary:'Insufficient evidence.',evidence:[]})

export function readPlan(dataset:string,scenario:string):Source[] {
  if(dataset==='work'){
    if(scenario==='ci')return ['forge','ci']
    if(scenario==='on-call'||scenario==='restricted'||scenario==='revoke')return ['catalog','rotation','directory']
    if(scenario==='handover')return ['forge','pager']
    return ['directory','forge']
  }
  if(dataset==='media'){
    if(scenario==='impact')return ['catalog','forge']
    if(scenario==='diagnosis')return ['release','monitoring']
    if(scenario==='release')return ['ci','release']
    return ['tracker','catalog']
  }
  const incident:Source[]=['pager','monitoring','ci','release','directory','rotation']
  if(scenario==='incident')return incident
  const feature:Source[]=['tracker','forge']
  return scenario==='journey'?[...feature,...incident]:feature
}

// Keep proof of identity joins separate from the list of matched work objects.
// Only project the reference, never the directory payload or access fields.
function attribution(rows:Observation[]){
  return rows.map(({id,kind,evidenceId,source,route,revision})=>({id,kind,evidenceId,source,route,revision}))
}
const clean=(s:string)=>s.normalize('NFC').toLowerCase().trim()
export function people(rows:Observation[],query:string):Conclusion {
  const q=clean(query)
  const links=rows.filter(r=>r.kind==='link' && clean(r.value.source+':@'+r.value.handle)===q)
  const matches=rows.filter(r=>r.kind==='person' && (links.some(link=>link.value.principal===r.id)||
    [r.value.username,'@'+r.value.username,r.value.name,r.value.email].some(v=>typeof v==='string' && clean(v)===q)))
  const people=matches.map(({id,value:{name,email,username,team}})=>({id,name,email,username,team}))
  const list=matches.map(m=>m.id)
  if(!list.length)return {...unknown(),people}
  const names=people.map(p=>p.name+' (@'+p.username+', '+p.team+')').join(', ')
  return {
    answer:list.length===1?'matched':'choose',summary:list.length===1?names:'Choose a person. '+names,
    people,attribution:attribution([...matches,...links]),evidence:list,...(list.length===1?{matches:list}:{choose:list})
  }
}

export function reviewStatus(state:Seed,rows:Observation[],pr:Observation|undefined):Conclusion{
  const label=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=120&&v===v.trim()&&!/[\p{Cc}\p{Bidi_Control}]/u.test(v)
  const distinct=(v:unknown):v is string[]=>Array.isArray(v)&&v.every(label)&&new Set(v).size===v.length
  if(!pr||pr.kind!=='review'||pr.source!=='forge'||!label(pr.revision))return unknown()
  // One complete inventory at this head is the authority for attempt IDs.
  // A green result from a different revision cannot fill a coverage gap.
  const relevant=rows.filter(r=>r.id===pr.id||r.kind==='ci-list'||r.kind==='ci')
  if(!distinct(relevant.map(r=>r.id))||!distinct(relevant.map(r=>r.evidenceId))||
    relevant.some(r=>r.project!==state.project||r.revision!==r.value?.revision||
      (r!==pr&&r.source!=='ci')))return unknown()
  const current=relevant.filter(r=>r.revision===pr.revision)
  if(current.some(r=>r.observedAt!==state.asOf))return unknown()
  const snapshots=current.filter(r=>r.kind==='ci-list')
  const snapshot=snapshots[0]
  if(snapshots.length!==1||snapshot?.value.complete!==true||snapshot.value.asOf!==state.asOf)return unknown()
  const required=pr.value.requiredChecks,ids=snapshot.value.checks
  if(!distinct(required)||!required.length||!distinct(ids))return unknown()
  const checks=current.filter(r=>r.kind==='ci')
  const inventory=new Set(ids)
  if(checks.length!==ids.length||checks.some(c=>!inventory.has(c.id)))return unknown()
  const outcomes=new Map<string,Set<string>>()
  for(const c of checks){
    const {check,result}=c.value
    if(!label(check)||(result!=='passed'&&result!=='failed'))return unknown()
    const results=outcomes.get(check)??new Set<string>()
    results.add(result)
    outcomes.set(check,results)
  }
  const missing=required.filter(name=>!outcomes.has(name))
  const failures=[...outcomes.keys()].filter(name=>outcomes.get(name)!.has('failed')).sort()
  const unstable=failures.filter(name=>outcomes.get(name)!.has('passed'))
  const failed=failures.filter(name=>!outcomes.get(name)!.has('passed'))
  const blocked=missing.length>0||failures.length>0
  const answer=missing.length?'missing_'+missing.join('_')+'_on_'+pr.revision:
    unstable.length?'unstable_checks':blocked?'blocked':'passed'
  let summary=pr.id+' on '+pr.revision+(missing.length?' missing '+missing.join(', ')+'.':blocked?' is blocked.':' passed.')
  if(unstable.length)summary+=' Unstable results for '+unstable.join(', ')+'. Both passes and failures occurred on this revision. Cause unknown.'
  if(failed.length)summary+=' Failed checks include '+failed.join(', ')+'.'
  return {answer,blocked,missing,unstable,revision:pr.revision,summary,evidence:[pr.id,...ids,snapshot.id]}
}

function work(state:Seed,key:string,rows:Observation[]):Conclusion{
  const find=(id:string)=>rows.find(r=>r.id===id)
  const pr=find('PR-71')
  if(key==='ci')return reviewStatus(state,rows,pr)
  if(key==='handover'){
    const data=rows.filter(r=>r.kind==='review'||r.kind==='incident').map(r=>r.id)
    return {answer:'preview',summary:'Unsent handover. '+data.join(', '),sent:false,evidence:data}
  }
  if(['on-call','restricted','revoke'].includes(key)){
    const service=rows.find(r=>r.kind==='service'&&r.value.service===state.project)
    const shifts=rows.filter(r=>r.kind==='shift'&&r.value.team===service?.value.owner&&
      Date.parse(r.value.from)<=Date.parse(state.asOf)&&Date.parse(state.asOf)<Date.parse(r.value.until))
    const shift=shifts[0],person=shift&&find(shift.value.responder)
    if(!service||shifts.length!==1||!shift||person?.kind!=='person')return unknown()
    return {answer:'on_call',summary:service.value.owner+' owns '+state.project+'. '+person.value.name+' is on call.',
      owner:service.value.owner,responder:person.id,attribution:attribution([person]),evidence:[service.id,shift.id]}
  }
  const queries:Record<string,string>={
    username:'@sam',email:'sam@north.example','other-tool':'forge:@sam-code',
    renamed:'@sam-new',reassigned:'sam@north.example',ambiguous:'Sam Lee'
  }
  const who=key==='me'?find(state.caller)?.value.email:queries[key]
  if(!who)return unknown()
  const result=people(rows,who)
  if(result.answer!=='matched')return {...result,evidence:[]}
  const links=rows.filter(r=>r.kind==='link'&&r.value.source==='forge')
  const requested=links.filter(l=>l.value.accountId===pr?.value.requestedFrom)
  const reviewer=requested[0]?.value.principal
  if(requested.length!==1||!reviewer||!pr)return unknown()
  const evidence=reviewer===result.matches[0]&&pr.value.state==='open'?[pr.id]:[]
  const basis=rows.filter(r=>r.kind==='person'&&result.matches.includes(r.id)||r===requested[0])
  return {...result,evidence,attribution:attribution(basis),stillRequestedFrom:reviewer,summary:result.summary+
    (evidence.length?' · Requested review '+pr.id:' · No open review in the fixture.')}
}

function media(state:Seed,key:string,rows:Observation[]):Conclusion{
  const first=(kind:string)=>rows.find(r=>r.kind===kind)
  const task=first('workitem'),contract=first('contract')
  if(key==='impact'){
    const caller=first('caller')
    const curr=rows.find(r=>r.kind==='contract'&&r.value.predecessor)
    const prev=rows.find(r=>r.kind==='contract'&&r.id===curr?.value.predecessor)
    if(!caller||!prev||!curr||![prev,curr].every(c=>['method','service','path'].every(k=>c.value[k]===caller.value[k])))return unknown()
    const max=curr.value.maxBytes, prior=prev.value.maxBytes, size=caller.value.maxBytes
    if(size>prior||size<=max)return unknown()
    return {answer:'known_caller_exceeds_new_limit',summary:caller.value.symbol+' sends '+size+' bytes. The limit fell from '+
      prior+' to '+max+' bytes. Test '+max+' and '+(max+1)+'. Other callers unverified.',
      maxBytes:max,callerBytes:size,evidence:[caller.id,prev.id,curr.id]}
  }
  const {deploy,build,rollback,local,trace}=operations(state,rows,'fixture-media','staging')
  if(key==='release'){
    if(!deploy||!build)return unknown()
    return {answer:rollback?'staging_rolled_back_production_unknown':'staging_deployed_production_unknown',
      summary:build.value.artifact+(rollback?' was rolled back':' deployed')+' in staging. Production and exposure unknown.',
      production:'unknown',exposure:'unknown',trace,evidence:[build.id,deploy.id,...rollback?[rollback.id]:[]]}
  }
  if(key==='diagnosis'){
    if(!deploy)return unknown()
    const metrics=local('monitoring','metric').filter(r=>r.value.boundary===deploy.value.at&&
      r.value.name==='upload.p95'&&r.value.unit==='ms'&&r.value.windowMinutes===15&&
      [r.value.before,r.value.after].every(v=>Number.isFinite(v)&&v>=0))
    const m=metrics[0]
    if(!m||metrics.length!==1||Date.parse(state.asOf)<Date.parse(m.value.boundary)+900000)return unknown()
    return {answer:'staging_correlation_only',summary:'Staging upload p95 changed from '+m.value.before+' to '+m.value.after+
      ' ms across equal 15-minute windows. Cause unconfirmed.',cause:'unknown',trace:{...trace,telemetry:[m.id]},evidence:[deploy.id,m.id]}
  }
  if(!task)return unknown()
  if(!contract)return {answer:'unknown_contract',summary:task.id+' · Insufficient evidence to assess compatibility.',evidence:[task.id]}
  if(task.value.requestedMaxBytes<=contract.value.maxBytes)return unknown()
  return {answer:'incompatible_size',summary:task.value.requestedMaxBytes+' bytes requested. '+contract.value.method+' '+
    contract.value.path+' allows '+contract.value.maxBytes+' bytes. Resolve the limit before coding.',
    evidence:[task.id,contract.id]}
}

function relay(state:Seed,key:string,rows:Observation[]):Conclusion{
  const one=(kind:string)=>rows.find(r=>r.kind===kind)
  const issue=one('workitem'),commit=one('commit')
  const ops=operations(state,rows,'delivery-api','production')
  const {alert,build,log,local}=ops
  const output:Entry={}, evidence:string[]=[], summaries:string[]=[]
  if(issue&&commit&&issue.value.retryOn==='5xx'&&commit.value.repository==='relay'){
    const {revision,budgetSeconds,retries,stableId}=issue.value
    output.feature={issue:issue.id,revision,budgetSeconds,retries,commit:commit.id,stableId}
    summaries.push(issue.id+' · Retry HTTP 5xx at most '+retries+' times, wait up to '+budgetSeconds+
      ' seconds in total and preserve the event ID. '+commit.id+' makes a single attempt.')
    evidence.push(issue.id,commit.id)
  }
  if(alert){
    const release=ops.deploy
    const shift=local('rotation','shift').find(r=>Date.parse(r.value.from)<=Date.parse(state.asOf)&&Date.parse(state.asOf)<Date.parse(r.value.until))
    const person=rows.find(r=>r.kind==='person'&&r.id===shift?.value.responder)
    const candidates=local('monitoring','metric').filter(r=>r.value.name==='p95'&&r.value.windowMinutes===1&&r.value.unit==='ms')
    const metric=candidates.length===1?candidates[0]:undefined
    const incident:Entry={incidentId:alert.id,pageTime:alert.value.at.slice(11,16),severity:alert.value.severity,
      cause:'unknown',impact:'unknown',acknowledgement:'unknown'}
    evidence.push(alert.id)
    const details=[alert.id+' · '+incident.severity+' page at '+incident.pageTime+' UTC.']
    if(release&&build){
      incident.release=release.value.version
      incident.releaseTime=release.value.at.slice(11,16)
      evidence.push(build.id,release.id)
      details.push('Release v'+incident.release+' at '+incident.releaseTime+' UTC.')
    }else details.push('Related release unknown.')
    if(metric){
      const series:number[]=Array.isArray(metric.value.samples)?metric.value.samples:[]
      const start=Date.parse(metric.value.at)
      const end=start+(series.length-1)*60000
      const baseline=(Date.parse(metric.value.baselineAt)-start)/60000
      if(end<=Date.parse(state.asOf)&&Date.parse(state.asOf)-end<60000&&
        Number.isInteger(baseline)&&baseline>=0&&baseline<series.length-1&&
        series.every(sample=>Number.isFinite(sample)&&sample>=0)){
        incident.p95Ms=series.at(-1)
        incident.baselineMs=series[baseline]
        incident.series=series
        incident.sampleTime=new Date(end).toISOString().slice(11,16)
        evidence.push(metric.id)
        details.push('p95 '+incident.p95Ms+' ms at '+incident.sampleTime+' UTC, baseline '+incident.baselineMs+' ms.')
      }
    }
    if(!incident.series)details.push('Current metric unavailable.')
    if(log){evidence.push(log.id);incident.sampleDurationMs=log.value.durationMs}
    if(shift&&person){
      incident.responder=person.value.name
      details.push(incident.responder+' is on call.')
      evidence.push(shift.id,person.id)
    }
    if(ops.trace.flag!=='unknown')details.push('Flag '+ops.trace.flag.key+' was '+(ops.trace.flag.enabled?'enabled.':'disabled.'))
    if(ops.trace.customerExposure!=='unknown')details.push('Observed traffic for '+ops.trace.customerExposure.customers+' customers.')
    if(Array.isArray(ops.trace.priorIncidents))details.push(ops.trace.priorIncidents.length+' earlier incidents share a signal.')
    details.push('Cause, customer impact and acknowledgement unknown.')
    const telemetry=[...(metric&&incident.series?[metric.id]:[]),...(log?[log.id]:[])]
    output.trace={...ops.trace,telemetry:telemetry.length?telemetry:'unknown'}
    if(release&&!build)evidence.push(release.id)
    if(ops.rollback)evidence.push(ops.rollback.id)
    evidence.push(...ops.evidence)
    output.incident=incident
    summaries.push(details.join(' '))
  }
  if(!summaries.length)return unknown()
  return {...output,answer:output.feature&&output.incident?'journey':output.incident?'incident':'feature',
    summary:summaries.join(' '),evidence}
}

export function conclude(state:Seed,scenario:string,rows:Observation[]):Conclusion{
  if(state.dataset==='work')return work(state,scenario,rows)
  if(state.dataset==='media')return media(state,scenario,rows)
  return relay(state,scenario,rows)
}
