import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {labQuery} from '../src/lab/index.ts';
import {installCatalog,rankCatalog,updateCatalog} from '../src/lab/catalog.ts';
import type {Dataset,Source} from '../fixtures/lab/seeds.ts';

// Written independently of the retrieval code. Freeze these labels to keep
// the original score reproducible. Future tuning needs new questions.
const questions:[Dataset,string,string,Source,string][]=[
  ["work","me","Which team owns the checkout service if I need to escalate a bug?","catalog","catalog-1"],
  ["work","other-tool","Which person's account is linked to the sam-code handle on the forge?","directory","forge/g-7"],
  ["work","renamed","What username should I use now to tag Sam Lee from payments?","directory","n1"],
  ["work","reassigned","Who currently has the sam@north.example address after the mailbox change?","directory","n2"],
  ["work","restricted","Which checks does the open pull request require before we can merge?","forge","PR-71"],
  ["work","on-call","Who is covering the payments shift this morning and when do they sign off?","rotation","shift-1"],
  ["work","ci","Which revision did the green integration check actually run against?","ci","ci-2"],
  ["work","handover","What artifact did the passing checkout build produce for the next engineer?","ci","build-1"],
  ["media","reuse","Does the media upload API accept PNG files or just JPEGs?","catalog","contract-v1"],
  ["media","restricted","What file size did the settings team ask for in the profile photo ticket?","tracker","ENG-1428"],
  ["media","impact","How many bytes can we send per upload under the newly tightened API contract?","catalog","contract-v2"],
  ["media","impact","Where in the settings code do we cap the photo size before sending it to the media service?","forge","caller-1"],
  ["media","diagnosis","How much did the 95th percentile upload time change around the staging rollout?","monitoring","metric-1"],
  ["media","diagnosis","Which media change landed on the main branch before we cut the image?","forge","change-1"],
  ["media","release","Was the morning staging rollout for the media service rolled back after ten?","release","rollback"],
  ["media","revoked","Which image did the successful media build produce?","ci","build-1"],
  ["relay","journey","How many retries do we want for a webhook that gets a server error, and what's the time budget?","tracker","DEV-284"],
  ["relay","journey","In the current delivery code, what happens when the first HTTP response is a failure?","forge","relay-a7"],
  ["relay","journey","What artifact digest came out of the successful production build for the delivery API?","ci","b28"],
  ["relay","journey","How many workers were running before and after the production rollout?","release","roll-28"],
  ["relay","journey","What severity was assigned to the delivery slowdown, and has anyone acknowledged the page?","pager","INC-42"],
  ["relay","journey","How long did the worker wait before logging an upstream timeout?","monitoring","worker-3"],
  ["relay","journey","Can I see the minute-by-minute p95 readings for production deliveries leading up to the spike?","monitoring","latency"],
  ["relay","journey","Who's on duty for Delivery Infrastructure when the alert fires, and when does their shift end?","rotation","rotation"]
];
test('Frozen independent panel B · top three records and approved source capabilities',async t=>{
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
    assert.ok((questions.length-miss.length)/questions.length>=0.9,key+' fell below 90% top-three discovery');
  }
});
