import test from 'node:test'
import assert from 'node:assert/strict'
import {seed,type Entry,type Row,type Seed} from '../fixtures/lab/seeds.ts'
import {conclude,readPlan} from '../src/lab/answers.ts'
import {readSources} from '../src/lab/broker.ts'
import {labQuery} from '../src/lab/index.ts'

test('Stock data keeps staging rollback, telemetry, absent flags and unknown exposure separate',async()=>{
  const release=await labQuery({dataset:'media',case:'release',route:'direct'})
  assert.deepEqual(release.evidence,['build-1','deploy-1','rollback'])
  assert.equal(release.trace.rollback,'rollback')
  assert.equal(release.trace.flag,'unknown')
  assert.equal(release.trace.customerExposure,'unknown')
  const diagnosis=await labQuery({dataset:'media',case:'diagnosis',route:'direct'})
  assert.deepEqual(diagnosis.trace.telemetry,['metric-1'])
  assert.equal(diagnosis.trace.build,'unknown')
  const incident=await labQuery({dataset:'relay',case:'incident',route:'direct'})
  assert.equal(incident.trace.priorIncidents,'unknown')
  assert.equal(incident.trace.customerExposure,'unknown')
  assert.equal(incident.incident.cause,'unknown')
})

const at=(t:string)=>'2026-12-19T'+t+':00Z'
function scenario(){
  const base=seed('relay','incident')
  const artifact=base.read('ci')[0]!.value.artifact
  const record=(kind:string,id:string,t:string,value:Entry):Row=>({kind,id,revision:'1',project:base.project,
    value:{service:'delivery-api',environment:'production',at:at(t),...value}})
  const previous=record('incident','previous','08:00',{status:'resolved',symptom:'upstream_timeout',
    resolvedAt:at('09:00'),failedHypothesisId:'failed',verificationId:'verified'})
  const failed=record('log','failed','08:20',{incidentId:'previous',signal:'hypothesis_failed',finding:'Pool saturation'})
  const verified=record('log','verified','08:50',{incidentId:'previous',signal:'resolution_verified',finding:'Route restored'})
  const traffic=record('log','traffic','10:40',{signal:'customer_exposure',customers:4,flagKey:'retry',deploymentId:'roll-28',artifact})
  const unrelated=record('deployment','other','10:31',{service:'different',artifact,status:'succeeded'})
  const flag={key:'retry',enabled:true,at:at('10:35')}
  const state:Seed={...base,read(source){
    const rows=base.read(source)
    if(source==='release'){
      rows[0]!.value.flag=flag
      rows.unshift(unrelated)
    }
    if(source==='pager')rows.unshift(previous)
    if(source==='monitoring')rows.unshift(verified,failed,traffic)
    return rows
  }}
  return {state,flag,traffic,verified,previous,unrelated}
}
async function run(state:Seed){
  const result=await readSources(state,'mixed',readPlan('relay','incident'))
  return conclude(state,'incident',result.observations)
}

test('Explicit flag and traffic join, independently evidenced prior findings remain historical',async()=>{
  const r=await run(scenario().state)
  assert.equal(r.trace.deployment,'roll-28')
  assert.equal(r.trace.flag.enabled,true)
  assert.equal(r.trace.customerExposure.customers,4)
  assert.deepEqual(r.trace.priorIncidents,[{incident:'previous',relation:'similar_signal_only',signal:'upstream_timeout',
    failedHypothesis:{evidence:'failed',finding:'Pool saturation'},
    verifiedResolution:{evidence:'verified',finding:'Route restored'}}])
  for(const id of ['traffic','previous','failed','verified'])assert.ok(r.evidence.includes(id))
  assert.equal(r.incident.incidentId,'INC-42')
  assert.equal(r.incident.cause,'unknown')
  assert.equal(r.incident.impact,'unknown')
})

test('Enabled flag alone is insufficient and resolution requires same-incident verification',async()=>{
  const {state,traffic,verified}=scenario()
  traffic.value.environment='staging'
  verified.value.incidentId='different'
  const r=await run(state)
  assert.equal(r.trace.flag.enabled,true)
  assert.equal(r.trace.customerExposure,'unknown')
  assert.equal(r.trace.priorIncidents[0].verifiedResolution,'unknown')
  assert.ok(!r.evidence.includes('verified')&&!r.evidence.includes('traffic'))
})

test('Ambiguous simultaneous releases and cross-project or future evidence do not support claims',async()=>{
  const {state,traffic,previous,unrelated}=scenario()
  traffic.value.at=at('10:43')
  previous.project='other'
  unrelated.value.service='delivery-api'
  const r=await run(state)
  assert.equal(r.trace.deployment,'unknown')
  assert.equal(r.trace.customerExposure,'unknown')
  assert.equal(r.trace.priorIncidents,'unknown')
  assert.ok(!r.evidence.includes('previous')&&!r.evidence.includes('traffic'))
})

test('conflicting, incomplete or misaligned p95 samples never support a comparison',async()=>{
  const state=seed('relay','incident')
  const {observations}=await readSources(state,'direct',readPlan('relay','incident'))
  for(const variant of ['conflicting','missing','misaligned']){
    const rows=structuredClone(observations)
    const metric=rows.find(r=>r.kind==='metric')!
    if(variant==='missing')metric.value.samples[3]=null
    else if(variant==='misaligned')metric.value.baselineAt='2026-12-19T10:08:30Z'
    else rows.push({...metric,id:'other',evidenceId:'other'})
    const report=conclude(state,'incident',rows)
    assert.equal(report.incident.baselineMs,undefined)
    assert.equal(report.incident.p95Ms,undefined)
    assert.ok(!report.evidence.includes(metric.id))
  }
})
