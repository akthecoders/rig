import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {labQuery} from '../src/lab/index.ts'
import {KnowledgeIndex} from '../src/lab/knowledge.ts'
import {installCatalog,rankCatalog,updateCatalog} from '../src/lab/catalog.ts'
import {openReadBridge} from '../src/lab/bridge.ts'
import {playbookCandidate,settingsAdvice} from '../src/lab/playbook.ts'
import type {Observation} from '../src/lab/broker.ts'

const search=(dataset:string,scenario:string,query:string,asOf?:string)=>
  labQuery({dataset,case:scenario,query,operation:'search',route:'direct',asOf})

test('identity lookups require exact verified ownership, including after reassignment',async()=>{
  const find=(query:string,scenario='me')=>search('work',scenario,query)
  assert.deepEqual((await find('Open reviews for forge:@sam-code')).evidence,['PR-71'])
  assert.deepEqual((await find('Reviews authored by @sam-web')).evidence,['PR-71'])
  assert.deepEqual((await find('Open reviews for @sam-web')).evidence,[])
  assert.deepEqual((await find('Reviews for sam@north.example','reassigned')).evidence,[])
  assert.deepEqual((await find('sam@north.example','reassigned')).evidence,['n2'])
  for(const q of ['sam@south.example','@sam-c','@sam and @sam-web','fake:@sam','sam@north.examp']){
    assert.deepEqual((await find(q)).hits,[])
  }
})

test('a named review uses its complete check list and exact visible revision',async()=>{
  const result=await search('work','me','Are checks complete for PR-71?')
  assert.deepEqual(result.evidence,['PR-71','ci-1','ci-snapshot'])
  assert.match(result.summary,/missing integration/)
  assert.deepEqual((await search('work','me','What blocked PR-99?')).hits,[])
})

test('expiry, replacement and explicit revision reads are separate',async()=>{
  const current=await search('media','impact','Which payload sizes does the API allow?')
  assert.ok(current.evidence.includes('contract-v2'))
  assert.ok(!current.evidence.includes('contract-v1'))
  const previous=await search('media','impact','CONTRACT-v1')
  assert.equal(previous.hits[0].id,'contract-v1')
  const later=await search('relay','journey','on call','2026-12-19T11:00:00Z')
  assert.ok(!later.evidence.includes('rotation'))
})

test('one-hop traversal uses typed links and excludes revoked and unrelated projects',t=>{
  let active=true
  const index=new KnowledgeIndex(()=>active)
  t.after(()=>index.close())
  const row=(id:string,kind:string,value:Observation['value'],project='alpha'):Observation=>({
    source:kind==='build'?'ci':'release',route:'direct',kind,id,project,evidenceId:id,
    observedAt:'2026-12-19T10:00:00Z',revision:'1',value
  })
  const deployment={artifact:'v123',service:'sample',environment:'stage'}
  index.put(row('image1','build',{artifact:'v123'}))
  index.put(row('rollout1','deployment',deployment))
  index.put(row('undo1','rollback',{...deployment,reverses:'rollout1'}))
  assert.throws(()=>index.put(row('outside','deployment',deployment,'bravo')),/ACCESS_DENIED/)
  assert.deepEqual(index.search('image1').map(hit=>hit.id),['image1','rollout1'])
  assert.throws(()=>index.put(row('image1','build',{artifact:'v124'})),/CONFLICTING_EVIDENCE/)
  active=false
  assert.throws(()=>index.search('image1'),/ACCESS_DENIED/)
  active=true
  index.put(row('image2','build',{artifact:'v123'}))
  assert.deepEqual(index.search('image2').map(hit=>hit.id),['image2'])
})

test('catalog renewal requires affirmative synthetic authority',async t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  installCatalog(db)
  const response=await labQuery({operation:'capabilities',dataset:'relay',route:'direct'})
  updateCatalog(db,'p',1,response)
  assert.ok(rankCatalog(db,'p',1,'on-call').some(x=>x.capability==='rotation.read'&&x.match==='topic'))
  updateCatalog(db,'p',1,{...response,synthetic:undefined})
  assert.deepEqual(rankCatalog(db,'p',1),[])
})

test('bridge only lists reviewed read names and denies unrecognized operations and bindings',async t=>{
  const grant={clientId:'widget',projectId:'a',expiresAt:Date.now()+15_000,
    operations:['rig.capabilities.list' as const],current:()=>true}
  const view=()=>({projectId:'a',onlineOnly:false,checkpointRevision:'3',references:[],
    capabilities:['tracker.read','tracker.delete','foreign.read','tracker.read','secret-token']})
  const bridge=await openReadBridge(grant,view)
  t.after(()=>bridge.close())
  await assert.rejects(bridge.connect('widget','old' as 'legacy'),/ACCESS_DENIED/)
  const client=await bridge.connect('widget')
  try{
    const r=await client.callTool({name:'rig.capabilities.list',arguments:{projectId:'a'}})
    const items=r.content as {text:string}[]
    assert.deepEqual(JSON.parse(items[0].text),{projectId:'a',capabilities:['tracker.read']})
    assert.equal((await client.callTool({name:'rig.resume.get',arguments:{projectId:'a'}})).isError,true)
  }finally{await client.close()}
})

test('reviewed advice supplies a missing check beyond plain search without a write or inherited defaults',t=>{
  const source='policy',revision='42'
  const index=new KnowledgeIndex(()=>true)
  t.after(()=>index.close())
  index.put({source:'catalog',route:'direct',kind:'contract',id:source,project:'a',revision,evidenceId:'h',
    observedAt:'2026-12-19T10:00:00Z',value:{scope:'team',inherited:true,writable:false}})
  assert.deepEqual(index.search(source).map(r=>r.id),[source])
  assert.deepEqual(index.search('omission'),[])
  const example={change:'setting-a',reverted:false,independentCheck:true}
  const candidate=playbookCandidate([example,{...example,change:'setting-b'}],'settings','2')
  const decision={...candidate,owner:'maintainer',until:Date.now()+30000,prior:'1'}
  const setting={kind:'preference' as const,scope:'team' as const,writable:false,inherited:true,source,revision}
  const result=settingsAdvice(candidate,decision,setting,()=>true)
  assert.ok(result)
  assert.ok(result.steps.includes('handle-omission')&&result.steps.includes('bind-read-only'))
  assert.equal(result.rollback,'1')
  assert.doesNotMatch(JSON.stringify(result),/setting-a|setting-b|roundtrip|validation/)
  assert.equal(settingsAdvice(candidate,{...decision,prior:'2'},setting,()=>true),undefined)
  assert.equal(settingsAdvice(candidate,decision,setting,()=>1 as unknown as boolean),undefined)
})
