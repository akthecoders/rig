import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {seed,type Dataset,type Source} from '../fixtures/lab/seeds.ts'
import {feedback,installCatalog,purgeCatalog,rankCatalog,updateCatalog} from '../src/lab/catalog.ts'

// Offline broker-shaped reports from the fictional sources. A descriptor
// can be listed without having been used to answer the request.
function report(dataset:Dataset='relay',scenario='journey',reads:Source[]=['tracker','forge']){
  const state=seed(dataset,scenario,undefined,scenario==='changed'?'tighten':undefined)
  const capabilities=state.allowed().map(s=>s+'.read')
  const observations=reads.flatMap(source=>state.read(source).map(r=>{
    const key=[state.org,r.project,source,r.kind,r.id,r.revision,r.value]
    return {...r,source,evidenceId:createHash('sha256').update(JSON.stringify(key)).digest('hex')}
  }))
  return {dataset,case:scenario,route:'mixed',synthetic:true,capabilities,observations}
}

test('Project ranking persists across restarts, uses supported sources and gives exact matches precedence',t=>{
  const dir=mkdtempSync(join(tmpdir(),'rig-catalog-'))
  const open=()=>new DatabaseSync(join(dir,'scope.sqlite'))
  let db=open()
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
  installCatalog(db)
  const r=report()
  updateCatalog(db,'a',1,r)
  updateCatalog(db,'b',1,r)
  const ranked=(query='')=>rankCatalog(db,'a',1,query)
  assert.deepEqual(ranked().slice(0,2).map(i=>i.capability),['forge.read','tracker.read'])
  assert.equal(ranked('pagerduty incident')[0]!.capability,'pager.read')
  assert.equal(ranked('p95 latency')[0]!.capability,'monitoring.read')
  assert.equal(ranked('git pull request')[0]!.match,'topic')
  for(let i=0;i<4;i++)feedback(db,'a',1,'tracker.read',true)
  db.close()
  db=open()
  installCatalog(db)
  assert.equal(ranked()[0]!.capability,'tracker.read')
  assert.equal(ranked()[0]!.helpful,true)
  assert.equal(rankCatalog(db,'b',1)[0]!.capability,'forge.read')
  assert.equal(ranked('FORGE.READ')[0]!.match,'exact')
  assert.equal(ranked('FORGE.READ')[0]!.capability,'forge.read')
  feedback(db,'a',1,'tracker.read',false)
  assert.equal(ranked()[0]!.capability,'forge.read')
  assert.equal(ranked('tracker')[0]!.capability,'tracker.read')
  assert.equal(ranked('tracker')[0]!.helpful,false)
  purgeCatalog(db,'a')
  assert.deepEqual(ranked(),[])
  assert.ok(rankCatalog(db,'b',1).length)
})

test('Drift disables vanished mappings. Rediscovery and revision changes never multiply support',t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  installCatalog(db)
  const r=report('relay','feature')
  const tracker=()=>rankCatalog(db,'a',1).find(i=>i.capability==='tracker.read')
  updateCatalog(db,'a',1,r)
  feedback(db,'a',1,'tracker.read',true)
  updateCatalog(db,'a',1,{...r,observations:[...r.observations,...r.observations]})
  assert.equal(tracker()?.evidenceCount,1)
  assert.equal(tracker()?.helpful,true)
  updateCatalog(db,'a',1,report('relay','changed'))
  assert.equal(tracker()?.evidenceCount,1)
  assert.equal(tracker()?.helpful,null)
  feedback(db,'a',1,'tracker.read',true)
  updateCatalog(db,'a',1,{...r,capabilities:['forge.read']})
  assert.equal(tracker(),undefined)
  assert.throws(()=>feedback(db,'a',1,'tracker.read',true),/NOT_AVAILABLE/)
  updateCatalog(db,'a',1,{...r,observations:[]})
  assert.equal(tracker()?.evidenceCount,0)
  assert.equal(tracker()?.helpful,null)
  feedback(db,'a',1,'tracker.read',true)
  updateCatalog(db,'a',1,{...r,route:'legacy'})
  assert.equal(tracker()?.helpful,null)
})

test('A restricted fixture, expired snapshot, stale grant and new account cannot reuse an earlier view',t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  installCatalog(db)
  const active=report('work','me',['directory'])
  updateCatalog(db,'a',1,active)
  feedback(db,'a',1,'directory.read',true)
  const clock=Date.now()
  const time=t.mock.method(Date,'now',()=>clock+300_001)
  assert.deepEqual(rankCatalog(db,'a',1),[])
  assert.throws(()=>feedback(db,'a',1,'directory.read',true),/NOT_AVAILABLE/)
  time.mock.restore()
  const restricted=report('work','restricted',[])
  updateCatalog(db,'a',1,{...restricted,capabilities:active.capabilities,observations:active.observations})
  const visible=rankCatalog(db,'a',1)
  assert.ok(visible.length)
  assert.ok(visible.every(i=>restricted.capabilities.includes(i.capability)&&i.helpful===null))
  updateCatalog(db,'a',3,report())
  updateCatalog(db,'a',1,active)
  updateCatalog(db,'a',1,{...active,dataset:'other'})
  assert.ok(rankCatalog(db,'a',3).every(i=>i.dataset==='relay'))
  assert.ok(rankCatalog(db,'a',3).length)
  assert.deepEqual(rankCatalog(db,'a',1),[])
  assert.throws(()=>feedback(db,'a',1,'directory.read',true),/NOT_AVAILABLE/)
})

test('Only approved fictional reads and known evidence IDs enter SQLite. No free text is retained',t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  installCatalog(db)
  const injected='SENTINEL@example.invalid'
  const r=report()
  updateCatalog(db,'x',1,{...r,capabilities:['tracker.read','pager.send','catalog.read',injected],
    observations:[{source:'tracker',evidenceId:injected,value:{secret:injected}}]})
  const result=rankCatalog(db,'x',1,injected)
  assert.deepEqual(result.map(i=>i.capability),['tracker.read'])
  assert.equal(result[0]!.evidenceCount,0)
  for(const target of ['pager.send','catalog.read','__proto__',injected]){
    assert.throws(()=>feedback(db,'x',1,target,true),/NOT_AVAILABLE/)
  }
  const raw=JSON.stringify(db.prepare('SELECT * FROM lab_catalog').all())
  assert.doesNotMatch(raw,/SENTINEL|pager.send|example.invalid|secret|DEV-284/)
  updateCatalog(db,'x',1,{...r,capabilities:Array(10).fill('tracker.read')})
  assert.deepEqual(rankCatalog(db,'x',1),[])
})

