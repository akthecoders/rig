import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateVector,validateOrder} from '../scripts/private-runtime.ts';
import {hybrid,exact,scope} from '../scripts/model-search.ts';
import {requests,passages} from '../fixtures/model/panel.ts';
import {summarize} from '../scripts/model-metrics.ts';

test('private comparison validates model dimensions, finite scores and permutations',()=>{
  const unit=(n:number,x:number)=>validateVector({data:[{index:0,embedding:Array(n).fill(x)}]});
  assert.ok(Math.abs(Math.hypot(...unit(384,2))-1)<1e-6);
  for(const x of [0,NaN,Infinity])assert.throws(()=>unit(384,x));
  assert.throws(()=>unit(383,2));
  const score=(index:number,relevance_score:number)=>({index,relevance_score});
  assert.deepEqual(validateOrder({results:[score(0,.1),score(1,.9)]},2),[1,0]);
  for(const row of [score(0,1),score(1,NaN),score(2,1)])assert.throws(()=>validateOrder({results:[score(0,.1),row]},2));
});

test('private retrieval keeps exact identifiers and withholds ambiguous or weak matches',()=>{
  const people=['Kai Park kai.park@example.org','Kai Brown kai.brown@example.org'].map((text,i)=>({text,id:String(i),tool:'member.read'}));
  assert.deepEqual(exact('Find kai.park@example.org',people),['0']);
  assert.deepEqual(scope('Who is Kai?',people),[]);
  assert.deepEqual(scope('Who is Kai Brown?',people),[people[1]]);
  assert.deepEqual(hybrid([], [1,0],new Map([['irrelevant',[0,1]]])),[]);
  assert.deepEqual(hybrid(['baseline'],[],new Map()),['baseline']);
});

test('scoring rejects hidden, unknown, future or cross-team evidence and duplicate results',()=>{
  const q=requests[0],valid=passages.find(p=>p.team===q.team&&p.allowed&&p.at<=q.at)!.id;
  const rows=requests.map(()=>({ids:[] as string[],ms:1}));
  const runs={exact:rows,lexical:rows,miniHybrid:rows,bgeHybrid:rows,reranked:rows};
  const excluded=passages.filter(p=>p.team!==q.team||!p.allowed||p.at>q.at);
  assert.ok(excluded.some(p=>!p.allowed)&&excluded.some(p=>p.team!==q.team));
  for(const id of ['unknown',...excluded.map(p=>p.id)]){
    rows[0].ids=[id];assert.throws(()=>summarize(runs),/ineligible evidence/);
  }
  rows[0].ids=[valid,valid];assert.throws(()=>summarize(runs),/duplicate/);
});
