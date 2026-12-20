import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {labQuery} from '../src/lab/index.ts';
import {installCatalog,rankCatalog,updateCatalog} from '../src/lab/catalog.ts';
import type {Dataset,Source} from '../fixtures/lab/seeds.ts';

// Originally independent. Now a regression panel after tuning. The first
// measurement remains in ACCEPTANCE. Keep the original labels frozen.
const questions:[Dataset,string,string,Source,string][]=[
  ["work","ambiguous","I need to loop in Sam Lee from the web team. Which address should I use?","directory","n2"],
  ["work","ci","A teammate says integration was green. Was that run actually against the latest revision?","ci","ci-2"],
  ["work","on-call","It's almost noon. Who's covering payments right now, and when does their shift end?","rotation","shift-1"],
  ["work","me","Where should I route a bug in checkout if I don't know which team maintains it?","catalog","catalog-1"],
  ["work","handover","Before I hand this off, who's still being asked to review the open change?","forge","PR-71"],
  ["work","username","When did checkout first page us this morning?","pager","INC-9"],
  ["media","restricted","What's the file size the product team asked us to support for profile pictures?","tracker","ENG-1428"],
  ["media","reuse","Can the upload endpoint accept a JPEG as well as a PNG?","catalog","contract-v1"],
  ["media","impact","Which function in settings could still send an oversized image after the limit was cut?","forge","caller-1"],
  ["media","diagnosis","How much slower were uploads on staging in the quarter hour after the rollout?","monitoring","metric-1"],
  ["media","release","Did we back out the staging change before asking QA to retest?","release","rollback"],
  ["media","release","Which image did our pipeline produce from the media change, and did it pass?","ci","build-1"],
  ["relay","journey","When a webhook fails on the server side, how long are we allowed to wait across all attempts?","tracker","DEV-284"],
  ["relay","journey","Where in the delivery code do we stop after the first response?","forge","relay-a7"],
  ["relay","journey","How much did we scale the worker pool during the last production rollout?","release","roll-28"],
  ["relay","journey","Has anyone acknowledged the delivery slowdown yet, and how urgent is it?","pager","INC-42"],
  ["relay","journey","Did a worker time out waiting for an upstream response just after the page?","monitoring","worker-3"],
  ["relay","journey","If I need backup for the delivery incident, who's covering infrastructure until eleven?","rotation","rotation"]
];
test('Regression panel A · top three records and approved source capabilities',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  installCatalog(db);
  const misses={fact:[] as number[],source:[] as number[],either:[] as number[]};
  for(const [i,[dataset,scenario,query,source,id]] of questions.entries()){
    const scope={dataset,case:scenario,route:'mixed'};
    const result=await labQuery({...scope,operation:'search',query});
    const inventory=await labQuery({...scope,operation:'capabilities'});
    assert.ok(inventory.capabilities.includes(source+'.read'));
    updateCatalog(db,String(i),1,inventory);
    const tools=rankCatalog(db,String(i),1,query);
    const found=result.hits.slice(0,3).some((row:{id:string})=>row.id===id);
    const routed=tools.slice(0,3).some(row=>row.capability===source+'.read');
    if(!found)misses.fact.push(i+1);
    if(!routed)misses.source.push(i+1);
    if(!routed||!found)misses.either.push(i+1);
    assert.doesNotMatch(JSON.stringify(result),/RESTRICTED_SENTINEL/);
  }
  for(const [key,miss] of Object.entries(misses)){
    t.diagnostic(key+' missed '+miss.length+'/'+questions.length+' · '+miss.join(', '));
  }
});
