// Exercise Rig's registry and lab APIs on synthetic Harbor evidence. The handover
// reviewer, reader grants and playbook owner decisions are scenario policy.
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {digest} from '../src/contracts.ts'
import {newRegistry,type Claim} from '../src/registry.ts'
import {readSources,type Observation} from '../src/lab/broker.ts'
import {KnowledgeIndex} from '../src/lab/knowledge.ts'
import {playbookCandidate,settingsAdvice,type Setting} from '../src/lab/playbook.ts'
import {deliveryContract,harborFeed,project,verification} from '../fixtures/org/knowledge.ts'
import {joiner,leaver,people,successor,tasks} from '../fixtures/org/people.ts'

type Check={id:string,title:string,detail:string,passed:boolean}
type Pass=(title:string,detail:string)=>void

async function contracts(pass:Pass,base:string){
  const path=join(base,'knowledge.sqlite'), root=join(base,'dispatch')
  const action='read_upload_contract', mib=1024*1024
  const db=newRegistry(path)
  let projectId:string
  try {
    mkdirSync(root)
    const {id}=db.add(root,project)
    projectId=id
    const revision=()=>db.get(id).revision
    const enable=(granted:boolean)=>db.evidencePolicy(id,revision(),action,granted)
    const cap=(mb:number)=>{
      const claim=db.knowledge(id).claims.find(c=>c.field==='maxBytes'&&c.value===mb*mib)
      assert.ok(claim)
      return claim
    }
    const approve=(c:Claim)=>db.approve(id,revision(),c.id,c.version,'approved','Reviewed synthetic proof upload contract')
    const record=(row:Observation)=>db.recordEvidence(id,revision(),action,{
      kind:'mcp_contract',source:'fixture://harbor/'+row.evidenceId,verification:'fixture_read',value:JSON.stringify(row.value)
    })
    async function read(rev:string,mb:number){
      const feed=harborFeed([deliveryContract(rev,mb*mib)])
      const {calls,observations}=await readSources(feed,'mixed',['catalog'],{duplicateRoute:'catalog'})
      assert.equal(calls,2)
      assert.equal(observations.length,1)
      assert.equal(observations[0].route,'current')
      return observations[0]
    }
    enable(true)
    const first=await read('v1',4)
    record(first)
    const replay=record(first)
    assert.equal(replay.entries.length,1)
    assert.equal(replay.claims.length,6)
    assert.ok(replay.claims.every(c=>c.status==='provisional'&&c.basis.length===1))
    pass('One contract, two transports','The broker merged identical MCP and direct reads. Recording the result twice still produced one observation and six provisional claims.')

    const original=cap(4)
    assert.deepEqual(approve(original).claims.filter(c=>c.status==='verified').map(c=>c.field),['maxBytes'])
    record(await read('v2',2))
    assert.equal(cap(4).status,'superseded')
    assert.equal(cap(4).decision?.stale,true)
    assert.equal(cap(2).status,'provisional')
    assert.throws(()=>approve(original),/Stale review/)
    pass('An old approval cannot override a new limit','A reviewer approved 4 MiB. When v2 reduced the limit to 2 MiB, Rig marked the first decision stale and blocked its reuse.')

    record(await read('v3',4))
    const restored=cap(4)
    assert.equal(restored.id,original.id)
    assert.notEqual(restored.version,original.version)
    assert.equal(restored.status,'provisional')
    assert.equal(restored.decision,undefined)
    assert.throws(()=>approve(original),/Stale review/)
    pass('Rolling back still needs review','The v3 contract restored 4 MiB. Rig required a new decision even though the numerical value matched v1.')

    enable(false)
    assert.throws(()=>db.evidenceTarget(id,action),/not enabled/)
    assert.throws(()=>approve(restored),/Stale review/)
    const feed=harborFeed([deliveryContract('v3',4*mib)])
    await assert.rejects(readSources(feed,'mixed',['catalog'],{onRead:()=>feed.revoke('catalog')}),/ACCESS_DENIED/)
    enable(true)
    assert.throws(()=>approve(restored),/Stale review/)
    record(await read('v3',4))
    approve(restored)
    assert.equal(cap(4).status,'verified')
    pass('A withdrawn source stops work in flight','The broker rejected a read during revocation. Re-enabling the registry source required a fresh observation before the v3 review could succeed.')
  } finally {
    db.close()
  }
  const reopened=newRegistry(path)
  try {
    const history=reopened.knowledge(projectId)
    assert.equal(history.entries.length,3)
    assert.equal(history.claims.find(c=>c.field==='maxBytes'&&c.status==='verified')?.value,4*mib)
    pass('Local history survives reopening','The SQLite registry retained all three contract versions and the reviewed limit after closing and reopening the project database.')
  } finally {
    reopened.close()
  }
}

async function handover(pass:Pass){
  const task=tasks.find(t=>t.id==='RTE-82')!
  assert.equal(task.owner,leaver)
  const canary='quartzorchard'
  const feed=harborFeed([{id:task.id,kind:'workitem',revision:'1',project,value:{
    author:task.owner,title:task.title,privateDraft:canary,key:['tenant','eventId'],
    recommendation:'Preserve the event ID across retries. Never include the attempt number in the deduplication key.'
  }}])
  const {observations:[raw]}=await readSources(feed,'mixed',['tracker'])
  // Harbor policy in this drill. Project only the fields Nora reviewed. The
  // read model receives neither Luca's draft nor his private evidence ID.
  const {title,key,recommendation,author,replayWindowHours}=raw.value
  assert.deepEqual(key,['tenant','eventId'])
  const window=Number.isSafeInteger(replayWindowHours)&&replayWindowHours>0
    ? replayWindowHours+' hours' : 'unknown. Ask Data to verify retention in DAT-66 before replaying older events'
  const body='Use ('+key.join(', ')+') for INC-42. '+recommendation+' The replay window is '+window+'.'
  const projected={id:raw.id,project:raw.project,revision:raw.revision,source:raw.source,
    kind:raw.kind,value:{title,body,author,owner:successor}}
  const reviewed=digest(projected)
  function publish(row:typeof projected,reviewer:string):Observation{
    if(reviewer===row.value.author||reviewer!==successor||digest(row)!==reviewed)throw Error('REVIEW_REQUIRED')
    return {...row,evidenceId:reviewed,route:raw.route,observedAt:raw.observedAt}
  }
  assert.throws(()=>publish(projected,leaver),/REVIEW_REQUIRED/)
  assert.throws(()=>publish({...projected,value:{...projected.value,body:'Assume 24 hours'}},successor),/REVIEW_REQUIRED/)
  const shared=publish(projected,successor)
  assert.match(shared.value.body,/replay window is unknown/)
  assert.ok(!JSON.stringify(shared).includes(canary))
  pass('Handover review binds the text','Harbor’s simulated review policy rejected self-approval and an edited replay window. Nora accepted the original note, which leaves retention open for Data.')

  const active=new Set(people.filter(p=>p.id!==joiner).map(p=>p.id))
  const indexes:KnowledgeIndex[]=[]
  function open(user:string,scope:'routing'|'private'='routing'){
    const member=people.find(p=>p.id===user)
    const index=new KnowledgeIndex(()=>active.has(user)&&(scope==='private'?user===author:member?.team==='routing'),[project])
    indexes.push(index)
    return index
  }
  try {
    const personal=open(leaver,'private'),nora=open(successor),maya=open(joiner)
    personal.put(raw)
    assert.equal(personal.search(canary)[0].evidenceId,raw.evidenceId)
    nora.put(shared)
    assert.equal(nora.search(canary).length,0)
    assert.throws(()=>open('sam').put(shared),/ACCESS_DENIED/)
    assert.throws(()=>open(joiner,'private').search(canary),/ACCESS_DENIED/)
    assert.throws(()=>nora.put({...shared,project:'unrelated'}),/ACCESS_DENIED/)
    assert.throws(()=>maya.put(shared),/ACCESS_DENIED/)
    pass('Private drafts stay out of shared search','With simulated membership grants, only Luca’s personal index found a private test phrase. Rig denied a Data reader, another project and a pending joiner.')

    active.add(joiner)
    maya.put(shared)
    assert.equal(maya.search('deduplication')[0].evidenceId,reviewed)
    assert.equal(maya.search(canary).length,0)
    assert.throws(()=>open(joiner,'private').search(canary),/ACCESS_DENIED/)
    pass('Provision the new engineer','After the simulated Routing grant, Maya could find RTE-82 for her repeat-scan test. Luca’s private material remained inaccessible.')

    active.delete(leaver)
    assert.throws(()=>personal.search(canary),/ACCESS_DENIED/)
    // Populate a new namespace after departure to rule out a cached hit.
    const fresh=open(joiner)
    fresh.put(shared)
    for(const index of [nora,maya,fresh])assert.equal(index.search('RTE-82')[0].evidenceId,reviewed)
    assert.equal(shared.value.author,leaver)
    assert.equal(shared.value.owner,successor)
    pass('Preserve the handover after departure','Removing Luca from the simulated directory blocked his old index. Nora and Maya still found the reviewed copy, including in a fresh index, with original authorship and Nora as owner.')
    return {id:shared.id,title,source:'Routing tracker · Luca Silva',state:'Reviewed by Nora Bell',scope:'Routing',body}
  } finally {
    for(const index of indexes)index.close()
  }
}

async function promotion(pass:Pass){
  const [gateway,data,stale,incomplete]=await Promise.all([
    verification('PR-81','cleo','notifyOnDelivery','clean'),
    verification('PR-92','eli','notifyOnException','clean'),
    verification('PR-93','sam','notifyOnDelay','stale'),
    verification('PR-94','ivy','notifyOnReturn','incomplete')
  ])
  assert.equal(gateway.answer,'passed')
  assert.equal(data.answer,'passed')
  assert.equal(stale.answer,'missing_old-client_on_PR-93-2')
  assert.equal(incomplete.answer,'insufficient_evidence')
  const scope='dispatch-notification-checks'
  for(const invalid of [gateway.example,stale.example,incomplete.example,{...data.example,reverted:true}]){
    assert.throws(()=>playbookCandidate([gateway.example,invalid],scope,'2'),/UNVERIFIED/)
  }
  const candidate=playbookCandidate([gateway.example,data.example],scope,'2')
  assert.equal(candidate.independentCases,2)
  pass('Require independent examples','Two distinct Gateway and Data changes passed CI at their current revisions. A duplicate change, an older green check, incomplete CI and a reverted change each failed promotion.')

  const preference:Setting={kind:'preference',scope:'team',writable:false,inherited:true,
    source:'dispatch-notifications',revision:'42'}
  const grants=new Map([[scope,candidate.revision],[preference.source,preference.revision]])
  const allowed=(id:string,rev:string)=>grants.get(id)===rev
  const release={...candidate,owner:successor,until:Date.now()+60_000,prior:'1'}
  const advice=(review:typeof release|undefined)=>settingsAdvice(candidate,review,preference,allowed)
  assert.equal(advice(undefined),undefined)
  assert.equal(advice({...release,until:Date.now()-1}),undefined)
  assert.equal(advice({...release,digest:digest('another candidate')}),undefined)
  const result=advice(release)
  assert.ok(result)
  assert.equal(result.rollback,'1')
  assert.ok(result.steps.includes('handle-missing-policy'))
  assert.ok(result.steps.includes('bind-read-only'))
  assert.ok(!result.steps.includes('test-authorized-roundtrip'))
  assert.doesNotMatch(JSON.stringify(result),/PR-81|PR-92|notifyOnDelivery|notifyOnException/)
  pass('Promote a reviewed checklist','Rig withheld unreviewed, expired or changed advice. A simulated owner decision released read-only guidance to Reliability without including either team’s source examples.')

  grants.delete(preference.source)
  assert.equal(advice(release),undefined)
  grants.set(preference.source,preference.revision)
  let reads=0
  assert.equal(settingsAdvice(candidate,release,preference,(id,rev)=>{
    if(id===scope&&++reads===2)grants.delete(scope)
    return allowed(id,rev)
  }),undefined)
  assert.equal(reads,2)
  assert.equal(advice(release),undefined)
  pass('Recheck both grants before release','A missing settings grant suppressed the checklist. Withdrawing the playbook grant during generation also blocked the result.')
  return {id:'PB-02',title:'Notification preferences',source:'Gateway and Data · CI review',state:'Access withdrawn',
    scope:'Reliability',body:'Before withdrawal, the reviewed checklist covered older clients, inherited settings and read-only access. Revision '+result.rollback+' is the recorded rollback target.'}
}

export async function knowledge(){
  const checks:Check[]=[]
  const pass:Pass=(title,detail)=>checks.push({id:'KNOW-'+String(checks.length+1).padStart(2,'0'),title,detail,passed:true})
  const base=realpathSync(mkdtempSync(join(tmpdir(),'rig-harbor-')))
  try {
    await contracts(pass,base)
    const routing=await handover(pass)
    const playbook=await promotion(pass)
    return {
      synthetic:true,
      scope:'Rig broker, SQLite registry, evidence index, CI review and playbook APIs. Harbor supplies fixture grants, publication decisions and reader-specific projections. No production directory or model training.',
      checks,
      timeline:[
        {time:'09:35',title:'Contract reviewed',detail:'Two source routes agree on the Dispatch proof upload contract. The fixture reviewer accepts the size limit.'},
        {time:'09:40',title:'Review RTE-82',detail:'Nora reviews Luca’s deduplication note. Data still needs to establish the replay window.'},
        {time:'09:45',title:'Provision Routing knowledge',detail:'Maya finds the reviewed handover for RTE-83 without gaining access to private drafts.'},
        {time:'10:30',title:'Retain team knowledge',detail:'Luca loses access. The Routing copy remains discoverable for Nora and Maya.'},
        {time:'10:45',title:'Recheck access',detail:'The notification checklist passed review. Removing its grant stopped further advice.'}
      ],
      articles:[
        routing,
        {id:'POD-API',title:'Proof upload limit',source:'Dispatch catalog · v3',state:'Verified',scope:'Local project',
          body:'The upload limit returned to 4 MiB after a temporary 2 MiB limit. The reviewer confirmed the restored value against fresh v3 evidence.'},
        playbook
      ]
    }
  } finally {
    rmSync(base,{recursive:true,force:true})
  }
}

if(import.meta.main)console.log(JSON.stringify(await knowledge(),null,2))
