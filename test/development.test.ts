import test from 'node:test';
import assert from 'node:assert/strict';
const {snapshot}=await import(new URL('../scripts/progress.mjs',import.meta.url).href);
const {register,revision}=await import(new URL('../scripts/development-register.mjs',import.meta.url).href);

const revisionTree={current:revision,files:register.flatMap((r:{paths:string[]})=>r.paths),pending:[] as string[]};
test('source drift marks rows for review without granting or changing a verdict',()=>{
  const baseline=snapshot('commit',()=>revisionTree);
  assert.equal(baseline.engineering+baseline.counts.observation,34);
  assert.equal(baseline.engineering-baseline.counts.built,baseline.pending);
  assert.deepEqual(baseline.needsReview,[]);
  const current=snapshot('worktree',()=>({...revisionTree,pending:['src/observed-screen.ts','src/unknown.ts']}));
  assert.ok(current.needsReview.includes('F13'));
  assert.equal(current.outside,1);
  assert.deepEqual(current.counts,baseline.counts);
  assert.ok(!JSON.stringify(current).includes('src/unknown.ts'));
  const unknown=snapshot('worktree',()=>{throw Error('no history')});
  assert.equal(unknown.needsReview.length,34);
  assert.equal(unknown.head,null);
});
