import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkSource} from '../src/source-checks.ts';

test('source checks distinguish syntax, ambiguous JSON, unsupported data and non-execution',()=>{
  const check=(name:string,text:string)=>checkSource(name,'prior',text);
  for(const [name,body] of [['limits.ts','const x:number = ;'],['foo.json','{x}'],['value.json','{"id":1,"\\u0069d":2}'],
    ['nested.json','{"a":{"b":2,"b":3}}'],['abc',' '],['limit.txt','<<<<<<< current\nstale']]){
    const result=check(name,body);
    assert.equal(result.status,'issues',name);
    assert.equal(result.executed,false);
    assert.ok(result.issues.length);
  }
  assert.equal(check('example.ts','const x:number=1;\nthrow new Error("Never executed");').status,'clear');
  assert.equal(check('example.ts','enum X {First,Second}').status,'unavailable');
  assert.equal(check('example.json','[{"a":true},{"a":"}"}]').status,'clear');
  assert.equal(check('large.ts','let a;\n'.repeat(5000)).status,'unavailable');
  assert.equal(check('other.tsx','<A/>').status,'unavailable');
  const marker='gh'+'p_'+'b'.repeat(38);
  assert.equal(check('a.txt',marker).status,'issues');
  assert.equal(checkSource('a.txt',marker,marker).issues.length,0);
  assert.ok(!JSON.stringify(check('a.txt',marker)).includes(marker));
});

test('merge previews refuse nonunique line alignments, ambiguous insertions and unbounded work',async()=>{
  const {rebasePreview}=await import('../src/source-merge.ts');
  assert.equal(rebasePreview('a\nb\n','a\nx\nb\n','a\ny\nb\n').status,'conflict');
  assert.equal(rebasePreview('a\na\nb\n','a\nb\n','a\na\nB\n').status,'conflict');
  assert.equal(rebasePreview('a\nb\n','a\nX\nb\n','a\nB\n').status,'conflict');
  assert.equal(rebasePreview('a\n'.repeat(1050),'b\n'.repeat(1050),'c\n'.repeat(1050)).status,'unavailable');
  assert.equal(rebasePreview('a\nb\nc','a\nB\nc','A\nb\nc').text,'A\nB\nc');
  assert.equal(rebasePreview('a\nb\nc','a\nB\nc','a\nB\nc').text,'a\nB\nc');
});
