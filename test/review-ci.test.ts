import assert from 'node:assert/strict'
import {test} from 'node:test'
import {seed} from '../fixtures/lab/seeds.ts'
import {conclude} from '../src/lab/answers.ts'
import type {Observation} from '../src/lab/broker.ts'

// The synthetic list names distinct CI result IDs. Each mutation below is a
// separate control at the conclusion boundary, after transport normalization.
const fixture=seed('work','ci')
function control(){
  const rows:Observation[]=[]
  for(const source of ['forge','ci'] as const){
    for(const row of fixture.read(source)){
      rows.push({...row,source,observedAt:fixture.asOf,route:'direct',evidenceId:'fixture/'+row.id})
    }
  }
  const find=(id:string)=>rows.find(r=>r.id===id)!
  const pr=find('PR-71'),snapshot=find('ci-snapshot'),unit=find('ci-1'),old=find('ci-2')
  function attempt(id:string,check:string,result:string){
    const row={...unit,id,evidenceId:'fixture/'+id,value:{...unit.value,check,result}}
    rows.push(row)
    snapshot.value.checks.push(id)
    return row
  }
  return {rows,pr,snapshot,unit,old,attempt,review:()=>conclude(fixture,'ci',rows)}
}

test('PR-71 keeps its missing integration decision despite a green result at rev-A',()=>{
  const c=control()
  assert.deepEqual([c.old.revision,c.old.value.check,c.old.value.result],['rev-A','integration','passed'])
  const r=c.review()
  assert.equal(r.answer,'missing_integration_on_rev-B')
  assert.equal(r.summary,'PR-71 on rev-B missing integration.')
  assert.deepEqual(r.evidence,['PR-71','ci-1','ci-snapshot'])
  assert.deepEqual([r.blocked,r.missing,r.unstable],[true,['integration'],[]])
})

test('Contradictory attempts block the review without asserting a cause, independent of arrival order',()=>{
  const c=control()
  c.attempt('failed-unit','unit','failed')
  const partial=c.review()
  assert.deepEqual([partial.blocked,partial.missing,partial.unstable],[true,['integration'],['unit']])
  assert.match(partial.summary,/missing integration/)
  assert.match(partial.summary,/Unstable results for unit/)
  c.attempt('green-integration','integration','passed')
  const r=c.review()
  assert.equal(r.answer,'unstable_checks')
  assert.deepEqual([r.blocked,r.missing,r.unstable],[true,[],['unit']])
  assert.deepEqual(r.evidence,['PR-71','ci-1','failed-unit','green-integration','ci-snapshot'])
  assert.match(r.summary,/passes and failures occurred on this revision/)
  assert.match(r.summary,/Cause unknown/)
  assert.doesNotMatch(r.summary,/flak/i)
  c.rows.reverse()
  assert.deepEqual(c.review(),r)
})

test('Consistent repeated outcomes are distinct from unstable history',()=>{
  for(const result of ['passed','failed']){
    const c=control()
    c.attempt('first','integration',result)
    c.attempt('second','integration',result)
    const r=c.review()
    assert.deepEqual([r.missing,r.unstable],[[],[]])
    assert.equal(r.blocked,result==='failed')
    assert.equal(r.answer,result==='failed'?'blocked':'passed')
    assert.ok(!r.evidence.includes('ci-2'))
  }
})

test('Missing, malformed, duplicate or stale coverage cannot support a positive or negative review decision',()=>{
  const variants:Record<string,(c:ReturnType<typeof control>)=>void>={
    'duplicate list entry':c=>c.snapshot.value.checks.push('ci-1'),
    'duplicated check ID masking another attempt':c=>{c.unit.id='green-integration'},
    'duplicated evidence':c=>{c.unit.evidenceId=c.snapshot.evidenceId},
    'conflicting snapshots':c=>c.rows.push({...c.snapshot,id:'other',evidenceId:'other'}),
    'incomplete inventory':c=>{c.snapshot.value.complete=false},
    'string instead of boolean':c=>{c.snapshot.value.complete='true'},
    'missing inventory':c=>{delete c.snapshot.value.checks},
    'stale inventory':c=>{c.snapshot.value.asOf='2026-12-01T09:59:00Z'},
    'wrong revision in payload':c=>{c.unit.value.revision='rev-A'},
    'out of date result':c=>{c.unit.observedAt='2026-12-01T09:59:00Z'},
    'stale ID in inventory':c=>{c.snapshot.value.checks[1]='ci-2'},
    'wrong project':c=>{c.unit.project='unrelated'},
    'duplicate requirements':c=>{c.pr.value.requiredChecks=['unit','unit']},
    'absent required set':c=>{delete c.pr.value.requiredChecks},
    'nonterminal result':c=>{c.unit.value.result='queued'},
    'unknown check':c=>{delete c.unit.value.check}
  }
  for(const [label,mutate] of Object.entries(variants)){
    const c=control()
    c.attempt('green-integration','integration','passed')
    mutate(c)
    const r=c.review()
    assert.equal(r.answer,'insufficient_evidence',label)
    assert.deepEqual(r.evidence,[],label)
    assert.deepEqual([r.blocked,r.missing,r.unstable],[undefined,undefined,undefined],label)
  }
})
