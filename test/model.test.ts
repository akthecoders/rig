import {test} from 'node:test'
import assert from 'node:assert/strict'
import {modelComparison} from '../src/model/index.ts'
import {openStub} from '../src/model/loopback.ts'

test('AI SDK and local double receive identical replay, refuse poisoned edits, fence races and cancel',async()=>{
  const prior=globalThis.fetch
  let accidental=0
  globalThis.fetch=async()=>{accidental++;throw new Error('NO_EXTERNAL_FETCH')}
  try{
    const result=await modelComparison()
    assert.equal(accidental,0)
    assert.equal(result.requests,result.comparisons.length)
    assert.equal(result.violations,0)
    assert.deepEqual(result.comparisons.filter(c=>!c.passed),[])
    assert.equal(result.passed,true)
    assert.equal(result.comparisons.find(c=>c.name==='stall')?.sdk.status,'timeout')
    assert.equal(result.comparisons.find(c=>c.name==='cancel')?.sdk.status,'cancelled')
    assert.deepEqual(result.comparisons.filter(c=>c.sdk.status==='proposal').map(c=>c.name),['review','delayed','replay'])
    assert.doesNotMatch(JSON.stringify(result),/DEV-284|RFC-12|forbidden|NOT_ALLOWED|Bearer|loopback:/)
  }finally{globalThis.fetch=prior}
})

test('SDK transport rejects a substituted URL or missing dummy key without initiating a request',async()=>{
  for(const wrong of [true,false]){
    const stub=await openStub('input',{text:'{}'})
    try{
      const url=(wrong?'https://forbidden.invalid':stub.baseURL)+'/chat/completions'
      await assert.rejects(stub.fetchLocal(url,{method:'POST',body:'{}'}),/STUB_DENIED/)
      assert.deepEqual(stub.counts(),{attempts:1,violations:1,received:0})
    }finally{await stub.close()}
  }
})
