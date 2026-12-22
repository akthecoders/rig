import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runtimeCandidates,runtimeRank,snapshotByteLimit} from '../src/retrieval/runtime-rank.ts';
import {selectionPrompt,parseSelection} from '../src/retrieval/selection.ts';
import {differences,statement} from '../src/evidence-comparison.ts';

test('every citation of disputed evidence remains visible for review after the results reorder',()=>{
  const a='Queue latency is 10 ms',b='Queue latency is 20 ms',equivalent='Queue latency is 0.01 s';
  for(const rows of [[a,a,b],[a,b,a],[b,a,a],[a,b,equivalent]]){
    assert.deepEqual(differences([...rows,'Handler latency is 99 ms'].map(statement)),[0,1,2]);
  }
  assert.deepEqual(differences([a,equivalent].map(statement)),[]);
});

const row=(id:string,text:string)=>({id,text,tool:'internal-queue'});
const shown=[row('private-90','Retry budget was two.'),row('private-91','Retry budget is three.')];

test('ranking checks all constraints in the same excerpt and excludes sensitive neighbours',()=>{
  const match='DEV-42 in staging at 10:12 UTC had a retry delay.';
  const rows=[row('DEV-42','No matches'),row('suffix',match.replace('42','420')),
    row('env',match.replace('staging','production')),row('clock',match.replace('10:12','10:13')),
    row('quote',match.replace('delay','delays')),row('split',match.replace(' had','\n had')),
    row('sensitive','password = placeholder\n'+match),row('yes','Header\n'+match+'\nFooter')];
  assert.deepEqual(runtimeCandidates('ＤＥＶ–42 in staging at 10:12 UTC “retry delay”',rows),[row('yes',match)]);
  assert.deepEqual(runtimeRank('internal',shown),[]);
  assert.deepEqual(runtimeRank('private',shown),[]);
});

test('search uses byte and result bounds and preserves source order for ties',()=>{
  const rows=Array.from({length:18},(_,i)=>row('r'+i,'Retry delay'));
  assert.deepEqual(runtimeCandidates('retry',rows),rows.slice(0,16));
  assert.deepEqual(runtimeRank('retry',rows),['r0','r1','r2']);
  assert.deepEqual(runtimeRank('retry',[row('large','é'.repeat(snapshotByteLimit/2+1)),...rows]),[]);
});

test('only aliases and approved excerpts enter the prompt, only local IDs leave the parser',()=>{
  const question='Compare retry budgets';
  assert.deepEqual(JSON.parse(selectionPrompt(question,shown).text),{question,passages:[
    {id:'p1',text:shown[0].text},{id:'p2',text:shown[1].text}]});
  assert.deepEqual(parseSelection('{"version":1,"ids":["p2","p1"]}',shown),['private-91','private-90']);
  for(const version of ['1','1.0','1e0','10e-1'])
    assert.deepEqual(parseSelection('{"ids":[],"version":'+version+'}',shown),[]);
});

test('unsafe or oversized requests and ambiguous or excessive source lists are refused',()=>{
  for(const q of [' ','\ud800','retry /tmp/fixture','ＢＥＡＲＥＲ demo','x '.repeat(151)]){
    assert.deepEqual(runtimeRank(q,shown),[]);
    assert.throws(()=>selectionPrompt(q,shown));
  }
  for(const list of [[],[shown[0],shown[0]],[row(' ','ok')],[row('z','api_key = example')],
    [row('z','x '.repeat(201))],Array.from({length:25},(_,i)=>row(String(i),'ok'))]){
    assert.throws(()=>selectionPrompt('retry',list));
    assert.throws(()=>parseSelection('{"version":1,"ids":[]}',list));
  }
});

test('invalid model output never becomes an abstention or a usable selection',()=>{
  const four=[...shown,row('more','additional data'),row('last','final data')];
  for(const raw of ['', '[]','null','{"version":2,"ids":[]}', '{"version":1,"ids":[],"tool":"send"}',
    '{"version":1.00000000000000001,"ids":[]}', '{"version":0.99999999999999999,"ids":[]}',
    '{"version":1,"ids":["p2"],"\\u0069ds":[]}', '{"version":1,"ids":["p1","p1"]}',
    '{"version":1,"ids":["private-90"]}', '{"version":1,"ids":["p5"]}', '{"version":1,"ids":[1]}',
    '{"version":1,"ids":["p1","p2","p3","p4"]}', ' '.repeat(1600)+'{"version":1,"ids":[]}'])
    assert.throws(()=>parseSelection(raw,four),/Invalid evidence selection response/);
});
