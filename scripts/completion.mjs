// Read-only report. No application startup, test execution or access to user profiles.
import {readFileSync} from 'node:fs';
import {strict as assert} from 'node:assert';

const args=process.argv.slice(2);
assert(args.length===0||args.length===1&&['--require-complete','--operations'].includes(args[0]),
  'Usage: node scripts/completion.mjs [--require-complete | --operations]');
if(args[0]==='--operations'){
  // Query the same registry the daemon uses. Do not consult or infer acceptance from counts.
  const {inventory}=await import('../src/action-registry.ts');
  const current=inventory();
  console.log(current.length+' registered operations in the current source · grouped by effect');
  for(const [effect,rows] of Object.entries(Object.groupBy(current,row=>row.effect)))
    console.log(effect+' ('+rows.length+')  '+rows.map(row=>row.operation).join('  '));
  console.log('Registration does not establish permission, client support, runtime behavior or production readiness.');
  process.exit(0);
}
const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const plan=read('docs/COMPLETION.md');
const log=read('docs/ACCEPTANCE.md');
const tracker=read('Rig.html');
const sources=JSON.parse(tracker.match(/<script type="application\/json" id="sources">([\s\S]*?)<\/script>/)[1]);
assert(sources['docs/COMPLETION.md']===plan&&sources['docs/ACCEPTANCE.md']===log,'Offline plan or evidence is stale. Run npm run tracker:sync.');
const matrix=plan.split('## Work packages\n')[1].split('\n## ')[0];
const records=matrix.split('\n').filter(line=>line.startsWith('| ')).slice(2);
const board=new Map();
const scopes=['Build','Attended','Authority','Pilot','Release'];
for(const line of records){
  const fields=line.split('|').slice(1,-1).map(s=>s.trim());
  const [id,name,owner,after,scope,state,criteria,record]=fields;
  assert(fields.length===8&&fields.every(Boolean),'Expected all eight fields in '+line);
  assert.equal(id,'F'+String(board.size+1).padStart(2,'0'),'Keep package IDs stable and sequential.');
  assert(['Lead','A','B','C'].includes(owner)&&scopes.includes(scope),id+' has an invalid owner or scope.');
  assert(['Open','In progress','Blocked','Failed','Verified'].includes(state),id+' has an unknown status.');
  const requires=after==='-'?[]:after.split(' ');
  assert(new Set(requires).size===requires.length&&requires.every(key=>board.has(key)),id+' dependencies must be distinct earlier rows.');
  const waiting=requires.filter(key=>board.get(key).state!=='Verified');
  if(state==='Verified')assert(!waiting.length,id+' depends on unverified work '+waiting.join(', '));
  if(record!=='-'||['Verified','Failed','Blocked'].includes(state)){
    assert.equal(record,'[Evidence](ACCEPTANCE.md#'+id.toLowerCase()+')',id+' needs a dedicated acceptance section.');
    const parts=log.split('\n## '+id+'\n');
    assert.equal(parts.length,2,id+' needs exactly one matching heading.');
    const evidence=parts[1].split('\n## ')[0];
    for(const field of ['Candidate','Verifier','Observation','Negative cases','Limits',...(['Authority','Pilot'].includes(scope)?['Authority']:[])]){
      assert(evidence.split('\n').some(line=>line.startsWith('**'+field+'** ')&&line.slice(field.length+5).trim().length>0),id+' is missing '+field);
    }
    assert.deepEqual(evidence.split('\n').filter(line=>line.startsWith('**Verdict**')),
      ['**Verdict** '+state],id+' needs one matching verdict.');
  }
  board.set(id,{id,name,owner,scope,state,waiting,criteria});
}
assert(board.size>=34,'Original completion packages are missing.');
const rows=[...board.values()];
const open=rows.filter(row=>row.state!=='Verified');
console.log('Recorded verification decisions · '+(board.size-open.length)+'/'+board.size+' verified · '+open.length+' remaining');
console.log('Source: docs/COMPLETION.md and matching verdicts in docs/ACCEPTANCE.md. These are evidence decisions, not a measure of code completion.');
console.log('Development work and current changes · node scripts/progress.mjs --pending');
console.log('Current registry · node scripts/completion.mjs --operations');
for(const scope of scopes){
  const group=rows.filter(row=>row.scope===scope);
  const gaps=group.filter(row=>row.state!=='Verified');
  console.log('\n'+scope+' · '+(group.length-gaps.length)+' of '+group.length+' verified · '+gaps.length+' open');
  for(const row of gaps){
    const condition=row.waiting.length?'after '+row.waiting.join(', '):scope==='Build'?'ready to work':'needs '+scope.toLowerCase()+' evidence';
    console.log('  '+row.id+'  '+row.owner.padEnd(4)+'  '+row.name+'  ['+row.state+' · '+condition+']');
  }
}
if(args[0]==='--require-complete'){
  const {read:parseLedger,releaseReview}=await import('./task-ledger.mjs');
  const {releaseSource}=await import('./progress.mjs');
  const data=parseLedger(read('Rig-tasks.html'));
  const result=releaseReview(data,rows,releaseSource(data));
  console.log('\nCurrent task ledger · '+data.ref+' · '+result.remaining+' open in scope');
  for(const line of result.details)console.log('  '+line);
  console.log('This check reads local records only. It cannot authenticate a reviewer or authorize publication.');
  if(result.blocked){
    console.error('\nIncomplete. All required outcomes need current evidence.');
    process.exitCode=1;
  }else console.log('Records complete. Verify the exact artifacts and distribution scope before publication.');
}
