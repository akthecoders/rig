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

test('review history distinguishes completed work from changes within a partial area and ignores untrusted text',async()=>{
  const {readFileSync}=await import('node:fs');
  const {reviewHistory}=await import(new URL('../scripts/progress.mjs',import.meta.url).href);
  const s=snapshot('commit',()=>revisionTree);
  const current=readFileSync(new URL('../scripts/development-register.mjs',import.meta.url),'utf8');
  const prior=current.replace(revision,'a'.repeat(40))
    .replace(/(row\('F01',.+,)'built'/,"$1'partial'")
    .replace(/(row\('F02',.*\n)    '[^']+'/,`$1    'old private details'`);
  const history=(previous:string)=>reviewHistory(s,(cmd:string,hash:string)=>{
    if(cmd==='log')return [revision,'a'.repeat(40)].map(r=>r+' 2026-12-21T11:15:56+05:30').join('\n');
    return hash.startsWith(revision)?current:previous;
  });
  const report=history(prior);
  assert.equal(report.length,1);
  assert.deepEqual(report[0].items,[{id:'F01',from:'partial',to:'built'},{id:'F02',from:'built',to:'built'}]);
  assert.doesNotMatch(JSON.stringify(report),/old private/);
  assert.deepEqual(history(prior.replace("row('F08'","bad('F08'")),[]);
  assert.deepEqual(reviewHistory(s,()=>{throw Error('no history')}),[]);
  assert.deepEqual(history(current),[]);
});
