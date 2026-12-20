import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {seed,type Dataset,type Source} from '../fixtures/lab/seeds.ts';
import {labQuery} from '../src/lab/index.ts';
import {installCatalog,rankCatalog,updateCatalog} from '../src/lab/catalog.ts';
import {KnowledgeIndex} from '../src/lab/knowledge.ts';
import {readSources,type Observation} from '../src/lab/broker.ts';
import {conclude} from '../src/lab/answers.ts';

// A small, fixed regression panel, not a held-out user study. Labels identify
// one useful supporting fact per question, not a complete answer. Give neither
// the fact ID nor its expected source to the natural-language query paths.
type Question=[Dataset,string,string,Source,string,string];
const panel:Question[]=[
  ['work','me','What open review needs my attention?','forge','PR-71','rev-B'],
  ['work','ci','Which integration checks does this pull request require?','forge','PR-71','rev-B'],
  ['work','ci','Did the unit tests pass on this branch?','ci','ci-1','rev-B'],
  ['work','ci','Where is the complete list of executed checks?','ci','ci-snapshot','rev-B'],
  ['work','on-call','Which team owns the checkout service?','catalog','catalog-1','1'],
  ['work','on-call','Who is the responder for the payments shift?','rotation','shift-1','1'],
  ['work','me','Find Sam on the web team','directory','n2','1'],
  ['work','on-call','Which colleague is carrying the pager today?','rotation','shift-1','1'],
  ['media','reuse','Can we accept a 5 MB profile photo?','tracker','ENG-1428','1'],
  ['media','reuse','Does the uploads API accept PNG and JPEG?','catalog','contract-v1','fixture-v1'],
  ['media','impact','Find the settings code calling profile photo upload','forge','caller-1','settings-A'],
  ['media','impact','What is the new upload limit after tightening?','catalog','contract-v2','fixture-v2'],
  ['media','release','Which staging release was rolled back?','release','rollback','2026-12-01T10:05:00Z'],
  ['media','diagnosis','What happened to upload p95 in staging?','monitoring','metric-1','1'],
  ['media','release','Was the container built from the merge?','ci','build-1','1'],
  ['media','release','Which commit went into the main branch?','forge','change-1','1'],
  ['relay','changed','Which ticket asks for failed webhook retries?','tracker','DEV-284','4'],
  ['relay','feature','Which git change implements the current HTTP behavior?','forge','relay-a7','relay-a7'],
  ['relay','incident','What went live for delivery-api before the incident?','release','roll-28','2026-12-19T10:31:00Z'],
  ['relay','incident','Who is on call for delivery infrastructure?','rotation','rotation','1'],
  ['relay','incident','What timed out upstream in production?','monitoring','worker-3','2026-12-19T10:38:00Z'],
  ['relay','incident','What does p95 tell us about response times?','monitoring','latency','series-61'],
  ['relay','incident','Which alert reported a delivery latency spike?','pager','INC-42','2026-12-19T10:36:00Z'],
  ['relay','incident','Was the production build green?','ci','b28','2026-12-19T10:30:00Z']
];

test('FIND and SEARCH · exact controls, first three supporting records and first three read capabilities',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  installCatalog(db);
  const missedFacts:number[]=[],missedTools:number[]=[],missedEither:number[]=[];
  for(const [i,[dataset,scenario,query,source,id,revision]] of panel.entries()){
    const scope={dataset,case:scenario};
    const inventory=await labQuery({...scope,operation:'capabilities',route:'mixed'});
    assert.equal(inventory.calls,0);
    assert.ok(inventory.capabilities.length>3,'A first-three result should exclude at least one alternative');
    assert.ok(inventory.capabilities.includes(source+'.read'));
    const project='panel-'+i;
    updateCatalog(db,project,1,inventory);
    const tools=rankCatalog(db,project,1,query);
    assert.ok(tools.every(tool=>tool.evidenceCount===0&&tool.helpful===null));
    const foundTool=tools.slice(0,3).some(tool=>tool.capability===source+'.read');
    const search=(route:string,text:string)=>labQuery({...scope,route,operation:'search',query:text});
    const lexical=await search('mixed',query);
    assert.deepEqual(lexical.hits,(await search('direct',query)).hits);
    assert.equal(new Set(lexical.evidence).size,lexical.evidence.length);
    const exact=await search('direct',id);
    const target:Observation=exact.observations.find((o:Observation)=>o.id===id);
    assert.ok(target);
    assert.deepEqual([target.source,target.revision,exact.hits[0].evidenceId],[source,revision,target.evidenceId]);
    const foundFact=lexical.hits.slice(0,3).some((hit:Observation)=>hit.evidenceId===target.evidenceId);
    if(!foundFact)missedFacts.push(i+1);
    if(!foundTool)missedTools.push(i+1);
    if(!foundFact||!foundTool)missedEither.push(i+1);
  }
  for(const [name,misses] of Object.entries({facts:missedFacts,capabilities:missedTools,bothCorrect:missedEither})){
    t.diagnostic(name+' '+(panel.length-misses.length)+'/'+panel.length+' · missed rows '+misses.join(', '));
  }
  // Require useful lexical coverage in each domain. The broader 90% discovery
  // goal is tracked separately, with every paraphrase miss in the denominator.
  for(const start of [1,9,17]){
    assert.ok(missedFacts.filter(i=>i>=start&&i<start+8).length<4);
    assert.ok(missedTools.filter(i=>i>=start&&i<start+8).length<4);
  }
});

test('REVIEW · only complete checks on the exact revision support a blocker or pass',async()=>{
  const state=seed('work','ci');
  const {observations}=await readSources(state,'mixed',['ci','forge']);
  const pr=observations.find(o=>o.id==='PR-71')!;
  assert.deepEqual([pr.value.author,pr.value.requestedFrom,pr.value.state],['g-8','g-7','open']);
  assert.ok(observations.some(o=>o.id==='ci-2'&&o.revision==='rev-A'&&o.value.result==='passed'));
  const decision=conclude(state,'ci',observations);
  assert.deepEqual([decision.revision,decision.blocked,decision.missing],['rev-B',true,['integration']]);
  assert.deepEqual(decision.evidence.toSorted(),['PR-71','ci-1','ci-snapshot']);
  const incomplete=await readSources(seed('work','ci',undefined,'incompleteChecks'),'direct',['ci','forge']);
  for(const rows of [incomplete.observations,observations.filter(o=>o.id!=='ci-1'),observations.filter(o=>o.id!=='PR-71')]){
    const unknown=conclude(state,'ci',rows);
    assert.equal(unknown.answer,'insufficient_evidence');
    assert.equal(unknown.blocked,undefined);
    assert.deepEqual(unknown.evidence,[]);
  }
  const reassigned=await labQuery({dataset:'work',case:'reassigned'});
  assert.deepEqual(reassigned.matches,['n2']);
  assert.equal(reassigned.stillRequestedFrom,'n1');
  assert.deepEqual(reassigned.evidence,[]);
  assert.deepEqual(reassigned.attribution.map((r:Observation)=>r.id).toSorted(),['forge/g-7','n2']);
  const onCall=await labQuery({dataset:'work',case:'on-call'});
  assert.deepEqual(onCall.evidence.toSorted(),['catalog-1','shift-1']);
  assert.deepEqual([onCall.responder,onCall.owner],['n3','payments']);
  assert.deepEqual(onCall.attribution.map((r:Observation)=>r.id),['n3']);
  for(const ref of [...onCall.attribution,...reassigned.attribution]){
    assert.equal(ref.source,'directory');
    assert.match(ref.evidenceId,/^[0-9a-f]{64}$/);
    assert.equal(ref.value,undefined);
  }
});

test('REVIEW · scope and time constrain caller impact, rollback and incident conclusions',async()=>{
  const impact=await labQuery({dataset:'media',case:'impact'});
  assert.deepEqual(impact.evidence.toSorted(),['caller-1','contract-v1','contract-v2']);
  assert.deepEqual([impact.callerBytes,impact.maxBytes],[900000,524288]);
  assert.equal(impact.answer,'known_caller_exceeds_new_limit');
  const state=seed('media','impact');
  const wrongPath=impact.observations.map((o:Observation)=>o.id==='caller-1'?{...o,value:{...o.value,path:'/unrelated'}}:o);
  assert.equal(conclude(state,'impact',wrongPath).answer,'insufficient_evidence');
  for(const [time,rolledBack] of [['10:04:59',false],['10:05:00',true]] as const){
    const r=await labQuery({dataset:'media',case:'release',asOf:'2026-12-01T'+time+'Z'});
    assert.equal(r.evidence.includes('rollback'),rolledBack);
    assert.equal(r.answer,rolledBack?'staging_rolled_back_production_unknown':'staging_deployed_production_unknown');
    assert.deepEqual([r.production,r.exposure],['unknown','unknown']);
  }
  const page=await labQuery({dataset:'relay',case:'incident',asOf:'2026-12-19T10:36:00Z'});
  assert.equal(page.incident.p95Ms,965);
  assert.ok(!page.evidence.includes('worker-3'));
  assert.deepEqual([page.incident.impact,page.incident.cause],['unknown','unknown']);
});

test('SEARCH · revoked scopes, unsupported operations and late access loss cannot return matches',async t=>{
  for(const scenario of ['restricted','revoked']){
    const r=await labQuery({operation:'search',query:'contract',dataset:'media',case:scenario});
    assert.deepEqual(r.hits,[]);
    assert.doesNotMatch(JSON.stringify(r),/fixture-media|1048576|contract-v1|caller-1|catalog\.read|forge\.read/);
  }
  const empty=await labQuery({operation:'search',dataset:'relay',query:'kubernetes autoscaler'});
  assert.deepEqual(empty.evidence,[]);
  await assert.rejects(labQuery({operation:'merge',dataset:'work'}),/INVALID_ARGUMENT/);
  const r=await labQuery({dataset:'relay',case:'feature'});
  let reads=0;
  const index=new KnowledgeIndex(()=>++reads!==3);
  t.after(()=>index.close());
  const row:Observation=r.observations.find((o:Observation)=>o.id==='DEV-284');
  index.put(row);
  // The first search guard passes. Revoke at the delivery guard after reading.
  assert.throws(()=>index.search('webhooks'),/ACCESS_DENIED/);
  assert.deepEqual(index.search('webhooks'),[]);
});
