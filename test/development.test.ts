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

test('a guarded implementation stays open and keeps dependent work blocked until qualification',async()=>{
  const {read,summary}=await import(new URL('../scripts/task-ledger.mjs',import.meta.url).href);
  const html=`<script type="text/plain" id="families">
F01|Commands|Review|src/isolation.ts
</script>
<script type="text/plain" id="ledger">
F01.1|dev|built||Declare limits|Describe limits.|abcd123
F01.2|approval|hold|F01.1|Review limits|Review by another operator.
F01.3|dev|guarded|F01.2|Apply limits|Limits must be observed.|abcde12
F01.4|dev|ready|F01.3|Follow up|Use the qualified operation.
</script>
<script type="text/plain" id="boundaries">
F01.3|src/isolation.ts|Implemented for the controlled guest.|Observe on an approved host.
</script>
<script type="text/plain" id="changes">
2026-12-21|abcde12|F01.3|Guest|Await review.
2026-12-21|abcd123|F01.1|Policy|Recorded.
</script>`;
  const parsed=read(html);
  assert.deepEqual(summary(parsed),{ref:'abcde12',total:3,built:1,guarded:1,coding:1,open:1});
  assert.equal(parsed.tasks.get('F01.4').state,'blocked');
  assert.deepEqual([...parsed.tasks.get('F01.4').first],['F01.2']);
  assert.throws(()=>read(html.replace('|guarded|','|built|')),/Open prerequisites/);
  assert.throws(()=>read(html.replace('F01.3|src/','F01.1|src/')),/Missing implementation boundary/);
  assert.throws(()=>read(html.replace('limits.|abcd123','limits.|abcde12')),/Missing matching source review/);
  assert.throws(()=>read(html.replace('F01.1|Review','F01.4|Review')),/Circular dependency/);
});
