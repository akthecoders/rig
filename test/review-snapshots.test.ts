import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {revisionComparisons} from '../src/context/revisions.ts';
import type {Binding} from '../src/context/model.ts';
import {unified} from '../src/source-files.ts';
import {reviewDiff} from '../src/review-diff.ts';
import {rehearsePatch,rehearsedSubset} from '../src/delivery/patch-rehearsal.ts';
import {patchRehearsalSummary} from '../ui/workspace/checkout-readback.js';

test('supplied branch identity is distinct from the commit observed in the checkout',()=>{
  const now=Date.now(),oid='a'.repeat(40);
  const local:Binding={id:'repo',kind:'repo',name:'A',reference:null,scope:null,version:1,mode:'snapshot',
    checkedAt:now,changedAt:now,expiresAt:null,revision:'A',gaps:[]};
  const compare=(branch:string|null,ref:string,commit=oid,observedAt=now)=>{
    const checkout={instance:'local',branch,commit:oid,selectionDigest:'selection'};
    const remote={repositorySourceId:local.id,observedAt,ref,commit};
    const [row]=revisionComparisons([{...local,checkout},{...local,id:'ref',kind:'service',remote}],now);
    return [row.status,row.branchStatus];
  };
  assert.deepEqual(compare('feature/limit','main'),['matches','different']);
  assert.deepEqual(compare('trunk','refs/heads/trunk','b'.repeat(40)),['different','matches']);
  assert.deepEqual(compare('release/V2','release/v2'),['matches','different']);
  assert.deepEqual(compare(null,'trunk'),['matches','detached']);
  assert.deepEqual(compare('main','main',oid,now-8*86400000),['stale','stale']);
  assert.deepEqual(compare('main','main','a'.repeat(64)),['unknown','unknown']);
  for(const ref of ['HEAD','FETCH_HEAD','origin/trunk','refs/tags/main','refs/remotes/origin/main','refs/heads/',oid])
    assert.deepEqual(compare('main',ref),['matches','unknown']);
});

test('disjoint edits keep unchanged interior lines out of a review and preserve exact terminators',()=>{
  const rows=Array.from({length:32},(_,n)=>'common line '+n+(n%3?'\r\n':'\n'));
  rows[12]='--- a/header\n';rows[30]='last full line\n';rows[31]='no newline';
  const change=rows.slice();
  change[1]='modified\r\n';change[12]='+++ b/header\n';change[31]='modified end';
  const view=reviewDiff('review.ts',rows.join(''),change.join(''))!;
  assert.equal(view.match(/^@@ /gm)?.length,3);
  assert.ok(view.includes('-common line 1\r\n+modified\r\n'));
  assert.ok(!view.includes('common line 19'));
  assert.ok(view.includes('---- a/header\n++++ b/header'));
  assert.equal(view.match(/\\ No newline at end of file/g)?.length,2);
  assert.equal(reviewDiff('a','one','two'),undefined);
  assert.equal(reviewDiff('a','a\n'.repeat(1200),'b\n'.repeat(1200)),undefined);
  assert.equal(reviewDiff('a','a\rb\rc','x\rb\ry'),undefined);
});

test('private patch rehearsal verifies both directions and binds recovery to the exact selected bytes',()=>{
  const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
  const base='a\nb\nc\nd\ne\n';
  const snapshots=[
    {name:'a.txt',before:base+'diff --git test\nbefore\nlast',after:base+'diff --git test\nafter\nlast'},
    {name:'bar é.txt',before:'1\r\n2\r\n',after:'1\r\ninsert\r\n2\r\n'},
    {name:'end.txt',before:'old\nremove\nremain\n',after:'old\nremain\n'}
  ];
  const sections=snapshots.map(({name,before,after},i)=>{
    const path=(side:string)=>i===1?'"'+side+'/bar \\303\\251.txt"':side+'/'+name;
    const a=path('a'),b=path('b');
    return 'diff --git '+a+' '+b+'\n--- '+a+'\n+++ '+b+'\n'+unified(name,before,after).split('\n').slice(2).join('\n');
  });
  const text=sections.join('');
  const patch={...rehearsePatch(text,snapshots,'forward'),text,sha256:sha(text)};
  assert.equal(patch.rehearsal.patchSha256,sha(text));
  assert.equal(patch.files[1].toSha256,sha(snapshots[1].after));
  assert.match(patchRehearsalSummary(patch)!,/3 selected private snapshots/);
  assert.equal(patchRehearsalSummary({...patch,sha256:sha('other')}),undefined);
  assert.equal(patchRehearsalSummary({...patch,files:[]}),undefined);
  assert.equal(patchRehearsalSummary({...patch,rehearsal:{...patch.rehearsal,extra:true}}),undefined);
  assert.equal(patchRehearsalSummary({files:patch.files}),undefined);
  const reverse=snapshots.map(({name,before,after})=>({name,after:before,before:after}));
  assert.deepEqual(rehearsePatch(text,reverse,'reverse'),{files:patch.files,rehearsal:patch.rehearsal});
  const subset=rehearsedSubset(patch,[0,2]);
  assert.equal(subset.text,sections[0]+sections[2]);
  assert.equal(subset.rehearsal.files,2);
  assert.equal(subset.rehearsal.patchSha256,sha(subset.text));
  for(const ids of [[],[1,1],[2,0],[3],[0,1,2]])assert.throws(()=>rehearsedSubset(patch,ids));
  assert.throws(()=>rehearsedSubset({...patch,text:text+'x'},[1]));
  for(const changed of [text.replace('--- a/a.txt','--- a/other.txt'),text.replace(/@@ -\d+,/,'@@ -87,'),
    text.replace(' diff --git test',' diff --git changed'),text.replace('+after','+other'),
    text.replace('\\ No newline at end of file\n',''),text+sections[0],sections.reverse().join('')]){
    assert.notEqual(changed,text);
    assert.throws(()=>rehearsePatch(changed,snapshots,'forward'),{code:'PATCH_CONTENT'});
  }
});
