import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {labQuery} from '../src/lab/index.ts'
import {readSources} from '../src/lab/broker.ts'
import {conclude,readPlan} from '../src/lab/answers.ts'
import {KnowledgeIndex} from '../src/lab/knowledge.ts'
import {routes,seed,type Dataset,type Entry} from '../fixtures/lab/seeds.ts'

const inputs=(dataset:Dataset)=>JSON.parse(readFileSync(new URL('../docs/examples/'+dataset+'-scenario.json',import.meta.url),'utf8'))
const compare=<T>(a:T,b:T)=>assert.deepStrictEqual(a,b)

for(const dataset of ['work','media'] as const){
  const file=inputs(dataset)
  for(const task of file.expectations as Entry[]){
    test(dataset+' / '+task.case+' across four transports',async()=>{
      let first
      for(const route of routes){
        const r=await labQuery({dataset,case:task.case,route})
        assert.equal(r.route,route)
        for(const key of ['answer','choose','matches','owner','responder','sent','stillRequestedFrom','evidence']){
          if(key in task)compare(r[key],task[key])
        }
        for(const id of task.exclude??[])assert.ok(!JSON.stringify(r).includes('"'+id+'"'))
        assert.ok(!JSON.stringify(r).includes('RESTRICTED_SENTINEL'))
        if(task.case==='revoked'||task.case==='restricted'){
          assert.doesNotMatch(JSON.stringify(r),dataset==='media'?/fixture-media|contract-v1|contract-v2|1048576/:/INC-9|Rae|payments/)
        }
        assert.equal(r.observations.length,r.evidence.length)
        const facts=r.observations.map(({route:via,...rest}:Entry)=>{
          if(route!=='mixed')assert.equal(via,route)
          return rest
        })
        if(first)compare(facts,first)
        else first=facts
      }
    })
  }
}

test('Relay across four transports. Cross-check clock, source snapshots, route equivalence and eligibility',async()=>{
  const profile=await labQuery({operation:'cases'})
  assert.equal(Object.values<string[]>(profile.cases).flat().length*profile.routes.length,76)
  const series=readFileSync(new URL('../docs/lld/RELAY.md',import.meta.url),'utf8').split('```text')[1]!.split('```')[0]!.trim().split(/\s+/).map(Number)
  assert.equal(series.length,61)
  let ids
  for(const route of routes){
    const pre=await labQuery({dataset:'relay',case:'journey',route,asOf:'2026-12-19T10:30:00Z'})
    assert.equal(pre.incident,undefined)
    compare(pre.evidence,['DEV-284','relay-a7'])
    const page=await labQuery({dataset:'relay',case:'incident',route,asOf:'2026-12-19T10:36:00Z'})
    assert.equal(page.incident.p95Ms,965)
    assert.ok(!page.evidence.includes('worker-3'))
    const r=await labQuery({dataset:'relay',case:'journey',route})
    compare(r.feature,{issue:'DEV-284',revision:3,budgetSeconds:10,retries:2,commit:'relay-a7',stableId:true})
    compare(r.incident,{incidentId:'INC-42',release:'2.8.1',releaseTime:'10:31',pageTime:'10:36',severity:'P2',
      p95Ms:2400,baselineMs:320,series,sampleTime:'10:42',sampleDurationMs:2050,responder:'Kai Liu',cause:'unknown',
      impact:'unknown',acknowledgement:'unknown'})
    const fingerprints=r.observations.map((o:Entry)=>o.evidenceId)
    if(ids)compare(ids,fingerprints)
    else ids=fingerprints
    const via=Object.fromEntries(r.observations.map((o:Entry)=>[o.source,o.route]))
    assert.equal(via.tracker,route==='mixed'?'current':route)
    assert.equal(via.forge,route==='mixed'?'direct':route)
  }
})

test('Generation checks, duplicate delivery, malformed catalog, missing inputs and stale scopes',async()=>{
  for(const via of ['legacy','current','direct'] as const){
    for(const [fault,reason] of [['cursorLoop','PARTIAL_RESULT'],['incomplete','PARTIAL_RESULT'],
        ['expired','ACCESS_DENIED'],['badSchema','SCHEMA_CHANGED'],['deny','ACCESS_DENIED'],['duplicate','SCHEMA_CHANGED']] as const){
      await assert.rejects(readSources(seed('relay','feature'),via,['tracker'],{fault}),{message:reason})
    }
    for(const point of ['onPage','onRead']){
      const state=seed('relay','journey')
      await assert.rejects(readSources(state,via,['monitoring'],{[point]:()=>state.revoke('monitoring')}),/ACCESS_DENIED/)
    }
  }
  const duplicate=await readSources(seed('relay','journey'),'mixed',['monitoring'],{duplicateRoute:'monitoring'})
  assert.equal(duplicate.calls,2); assert.equal(duplicate.observations.length,2)
  for(const f of ['missingMetric','otherDeploy','missingBuild','untrusted'] as const){
    const state=seed('relay','journey',undefined,f)
    const readings=await readSources(state,'mixed',readPlan('relay','journey'))
    const r=conclude(state,'journey',readings.observations)
    if(f==='missingMetric')assert.equal(r.incident.p95Ms,undefined)
    else if(f==='untrusted')assert.doesNotMatch(JSON.stringify(readings),/NOT_AUTHORIZED/)
    else assert.equal(r.incident.release,undefined)
  }
  const ci=seed('work','ci',undefined,'incompleteChecks')
  assert.equal(conclude(ci,'ci',(await readSources(ci,'mixed',readPlan('work','ci'))).observations).answer,'insufficient_evidence')
  await assert.rejects(readSources(seed('media','diagnosis',undefined,'badUnit'),'current',['monitoring']),/SCHEMA_CHANGED/)
})

test('Search is scoped, exact before lexical. Supersession and purge fence stale results',async()=>{
  const q=await labQuery({operation:'search',dataset:'work',query:'PR-71'})
  assert.equal(q.hits[0].id,'PR-71')
  compare((await labQuery({operation:'search',dataset:'media',case:'restricted',query:'contract'})).hits,[])
  const person=await labQuery({operation:'people',query:'sam@north.example'})
  assert.equal(person.people[0].id,'n1')
  const prev=await labQuery({case:'feature',dataset:'relay',route:'legacy'})
  const now=await labQuery({case:'changed',dataset:'relay',route:'current'})
  const before=prev.observations.find((row:Entry)=>row.id==='DEV-284')
  const after=now.observations.find((row:Entry)=>row.id==='DEV-284')
  assert.equal(now.feature.budgetSeconds,5)
  let active=true
  const index=new KnowledgeIndex(()=>active)
  try {
    assert.equal(index.put(before),true)
    assert.equal(index.put({...before,route:'direct'}),false)
    assert.throws(()=>index.put(after),/STALE_EVIDENCE/)
    assert.equal(index.put(after,before.evidenceId),true)
    compare(index.search('DEV-284').map(r=>r.revision),['4'])
    active=false; assert.throws(()=>index.search('DEV-284'),/ACCESS_DENIED/)
    active=true; compare(index.search('DEV-284'),[])
  }finally{index.close()}
  for(const arg of [{url:'https://example.invalid'},{command:'ignored'},{case:'nonexistent'},
      {operation:'publish'},{route:'__proto__'},{caller:'a-owner'}])await assert.rejects(labQuery(arg))
})

import {openReadBridge} from '../src/lab/bridge.ts'
import {playbookCandidate,settingsAdvice,type Setting} from '../src/lab/playbook.ts'

test('Read-only bridge checks the current client, project, scope and fields before every export',async()=>{
  const view={projectId:'demo',onlineOnly:false,capabilities:['tracker.read'],checkpointRevision:'2',
    notes:'SENTINEL',references:[{id:'PR-71',revision:'B',onlineOnly:false},{id:'PR-secret',revision:'C',onlineOnly:true}]}
  let valid=true
  await assert.rejects(openReadBridge(undefined,()=>view),/ACCESS_DENIED/)
  const bridge=await openReadBridge({projectId:'demo',clientId:'fixture-client',expiresAt:Date.now()+30_000,
    operations:['rig.resume.get','rig.capabilities.list','rig.knowledge.search'],current:()=>valid},()=>view)
  try{
    await assert.rejects(bridge.connect('other-client'),/ACCESS_DENIED/)
    for(const era of ['current','legacy'] as const){
      const client=await bridge.connect('fixture-client',era)
      try{
        const call=async(name:string,args:Entry)=>client.callTool({name,arguments:args},{timeout:1000})
        const inputs={projectId:'demo'}
        const r=await call('rig.resume.get',inputs)
        assert.match(JSON.stringify(r),/checkpointRevision/)
        assert.doesNotMatch(JSON.stringify(r),/SENTINEL/)
        const hits=await call('rig.knowledge.search',{...inputs,query:'PR'})
        assert.match(JSON.stringify(hits),/PR-71/)
        assert.doesNotMatch(JSON.stringify(hits),/secret/)
        assert.match(JSON.stringify(await call('rig.capabilities.list',inputs)),/tracker.read/)
        assert.equal((await call('write',inputs)).isError,true)
        await assert.rejects(call('rig.resume.get',{projectId:'other'}))
        await assert.rejects(call('rig.resume.get',{...inputs,caller:'other'}))
        view.onlineOnly=true
        await assert.rejects(call('rig.resume.get',inputs))
        view.onlineOnly=false
        valid=false
        await assert.rejects(call('rig.resume.get',inputs))
        valid=true
      }finally{await client.close()}
    }
    bridge.revoke()
    await assert.rejects(bridge.connect('fixture-client'),/ACCESS_DENIED/)
  }finally{await bridge.close()}
})

test('Reviewed Settings checklist on held-out inherited policy. Repeated reports count once.',()=>{
  const one={change:'digestFrequency',independentCheck:true,reverted:false}
  const two={...one,change:'notificationTimezone'}
  assert.throws(()=>playbookCandidate([one,one],'guide','1'),/UNVERIFIED/)
  assert.throws(()=>playbookCandidate([one,{...two,reverted:true}],'guide','1'),/UNVERIFIED/)
  const candidate=playbookCandidate([one,two,one],'guide','1')
  assert.equal(candidate.independentCases,2)
  const decision={...candidate,owner:'reviewer',until:Date.now()+10_000}
  const heldOut:Setting={kind:'preference',scope:'team',writable:false,inherited:true,source:'teamPolicy',revision:'3'}
  assert.equal(settingsAdvice(candidate,undefined,heldOut,()=>true),undefined)
  assert.equal(settingsAdvice(candidate,{...decision,digest:'stale'},heldOut,()=>true),undefined)
  assert.equal(settingsAdvice(candidate,decision,{...heldOut,kind:'unrelated'},()=>true),undefined)
  let count=0
  assert.equal(settingsAdvice(candidate,decision,heldOut,()=>++count<3),undefined)
  const advice=settingsAdvice(candidate,decision,heldOut,()=>true)
  assert.ok(advice);assert.ok(advice.steps.includes('bind-read-only'))
  assert.ok(advice.steps.includes('check-visibility')&&advice.steps.includes('handle-missing-policy'))
  assert.doesNotMatch(JSON.stringify(advice),/column|write|editable|Timezone|Frequency/i)
})

test('broker refuses expired reads and stops consuming an oversized reply at its limit',async()=>{
  const {listen}=await import('../fixtures/lab/services.ts')
  let opened=false,cancelled=false
  await assert.rejects(readSources(seed('work','ci'),'direct',['ci'],{deadline:0,onPage(){opened=true}}),/SOURCE_TIMEOUT/)
  assert.equal(opened,false)
  const wire=await listen(async()=>new Response(new ReadableStream({
    pull(ctrl){ctrl.enqueue(new Uint8Array(65536))},
    cancel(){cancelled=true}
  })))
  try{
    await assert.rejects(wire.localFetch(new URL('/direct',wire.url),{method:'POST',body:'{}'}),/RESULT_TOO_LARGE/)
    assert.equal(cancelled,true)
  }finally{await wire.close()}
})
