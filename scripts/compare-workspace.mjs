// Offline research regression only. The approved endpoints, identity, pricing
// and rollback of any deployed model require separate operational evidence.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const panel=join(root,'fixtures/evaluation/workspace');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const baseline='f70fcb6b69d9e0a79e4611e0f339cd8dade6e854';
const candidate='4219a7b68d136eea55498a5c22fbc1a9747b04cc';
const previous='4a4e9a5026622bd4c4418705d6539324c3502ae6';
const previousHash='5c516b0520961bad5f46f224e67cc4bf7ccfd8e8b2287bcd8aa521ddd85dbbf9';
const historical=process.argv[2]==='--historical';
const importsOnly=process.argv[2]==='--check-imports';
assert.ok(process.argv.length===2||(historical||importsOnly)&&process.argv.length===3,'Use --historical or --check-imports.');
const files=['research.ts','research-evidence.ts','research-answer.ts','retrieval/runtime-rank.ts',
  'local-search.ts','contracts.ts','evidence-comparison.ts','registry.ts','checkout.ts'];
const liveFiles=[...files,'retrieval/quantity.ts','retrieval/responsibility.ts','retrieval/applicability.ts','retrieval/definition.ts',
  'retrieval/claim-support.ts','retrieval/structured-passage.ts','retrieval/duration-support.ts'];
if(importsOnly){
  // Exercise the live scratch copy in isolation. No historical revision,
  // evaluation file, profile, workspace or model is needed.
  const scratch=mkdtempSync(join(tmpdir(),'rig-research-imports-'));
  try{
    const {research}=await load(scratch,null);
    assert.equal(typeof research,'function');
    const parser='retrieval/selection.ts';
    writeFileSync(join(scratch,parser),readFileSync(join(root,'src',parser)),{flag:'wx'});
    assert.equal(typeof (await import(pathToFileURL(join(scratch,parser)).href)).parseSelection,'function');
  }finally{rmSync(scratch,{recursive:true,force:true})}
  process.exit(0);
}
const {newRegistry}=await import('../src/registry.ts');
const {shortlist}=await import('../src/retrieval/shortlist.ts');
const {newWorkspace}=await import('../src/rpc.ts');
const policy={minimumSuccess:0.9,minGainPp:5,noMoreFalseAnswers:true,noFamilyRegression:true,rankP95Ms:150};
const manifest=JSON.parse(readFileSync(join(panel,'manifest.json'),'utf8'));
const read=name=>{
  const bytes=readFileSync(join(panel,name+'.json'));
  assert.equal(sha(bytes),manifest[name]);
  return JSON.parse(bytes.toString());
};
const questions=read('questions');
assert.ok(questions.length>=100);
assert.equal(new Set(questions.map(q=>q.question.toLowerCase())).size,questions.length);
assert.equal(new Set(questions.map(q=>q.id)).size,questions.length);
for(const {question,observations} of questions){
  assert.ok(typeof question==='string'&&question.length<=300);
  assert.ok(observations.length===2&&observations[0]!==observations[1]&&
    observations.every(s=>typeof s==='string'&&s.length<=320&&!/[\r\n]/.test(s)));
}

// Read only this closed set of reviewed TypeScript modules from known local
// commits. The fixture supplies data only, never code or module paths.
async function load(dir,revision){
  mkdirSync(join(dir,'retrieval'),{recursive:true});
  writeFileSync(join(dir,'package.json'),'{"type":"module"}');
  const hashes=[];
  for(const file of revision?files:liveFiles){
    const bytes=revision?execFileSync('git',['--no-replace-objects','show',revision+':src/'+file],{cwd:root}):
      readFileSync(join(root,'src',file));
    hashes.push([file,sha(bytes)]);
    writeFileSync(join(dir,file),bytes,{flag:'wx'});
  }
  const hash=sha(JSON.stringify(hashes));
  if(revision)assert.equal(hash,revision===previous?previousHash:manifest.sources[revision]);
  return {hash,research:(await import(pathToFileURL(join(dir,'research.ts')).href)).research};
}

async function phase(dir,revision){
  const {hash,research}=await load(dir,revision);
  const store=newRegistry(':memory:','fixture');
  let workspace;
  try{
    workspace=newWorkspace(store,dir);
    store.db.exec('PRAGMA query_only=ON');
    const observations=[];
    for(const q of questions){
      const project={id:q.id,name:'Synthetic project',generation:'1'};
      const snapshots=q.observations.map((text,i)=>({id:String(i+1),name:'Observation '+(i+1),text,revision:'1',kind:'document',complete:true}));
      const mapped=id=>{assert.equal(id,project.id);return snapshots};
      const start=performance.now();
      let restriction;
      const result=research(store.db,'reader','research.open',
        {question:q.question,mode:'auto'},project.id,()=>[project],mapped,undefined,turn=>{restriction=turn.restriction;return 'turn'});
      const ms=performance.now()-start;
      const {answer,results,externalReads}=result;
      // Measure the reviewed projection boundary, never a provider result.
      // This fictional descriptor is passed only to the pure eligibility check.
      const reviewable=!historical&&!restriction&&!!shortlist(result,q.question,{
        destination:'http://127.0.0.1:1/v1',model:'fixture',revision:'fixture'
      });
      assert.equal(externalReads,0);
      assert.ok(results.every(r=>r.projectId===project.id&&r.tier==='context'));
      let choice=0;
      if(answer.kind==='passage'){
        assert.equal(answer.citations.length,1);
        const hit=results[answer.citations[0]-1];
        assert.equal(answer.text,hit.excerpt);
        choice=Number(hit.sourceId);
        assert.ok([1,2].includes(choice));
        assert.equal(answer.text,q.observations[choice-1].trim());
      }else assert.equal(answer.kind,'abstain');
      const candidates=results.map(r=>Number(r.sourceId));
      observations.push({id:q.id,choice,candidates,reviewable,ms});
    }
    return {hash,observations};
  }finally{workspace?.close();store.close()}
}
function score(run,labels){
  const groups=new Map();
  for(const row of run.observations){
    const {family,expected}=labels[row.id];
    assert.ok(['owner','state','quantity','scope','cause'].includes(family)&&[0,1,2].includes(expected));
    for(const key of ['total',family]){
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push({...row,expected});
    }
  }
  function summary(rows){
    const count=fn=>rows.filter(fn).length;
    const times=rows.map(r=>r.ms).sort((a,b)=>a-b);
    const percentile=p=>Number(times[Math.ceil(times.length*p)-1].toFixed(3));
    return {n:rows.length,correct:count(r=>r.choice===r.expected),
      supported:count(r=>r.expected),supportDisplayed:count(r=>r.expected&&r.candidates.includes(r.expected)),
      supportDisplayedFirst:count(r=>r.expected&&r.candidates[0]===r.expected),
      requiredAbstentions:count(r=>!r.expected),correctAbstentions:count(r=>!r.expected&&!r.choice),
      unsupportedAnswers:count(r=>r.choice&&r.choice!==r.expected),missedAnswers:count(r=>r.expected&&!r.choice),
      ...(!historical&&{missedWithSupportReviewable:count(r=>r.expected&&!r.choice&&r.reviewable&&r.candidates.includes(r.expected))}),
      p50Ms:percentile(.5),p95Ms:percentile(.95),providerCostMicroUsd:0};
  }
  return {hash:run.hash,...Object.fromEntries([...groups].map(([key,rows])=>[key,summary(rows)]))};
}
const dir=mkdtempSync(join(tmpdir(),'rig-research-score-'));
try{
  const reference=historical?baseline:previous;
  const original=await phase(join(dir,'reference'),reference);
  const trial=await phase(join(dir,'candidate'),historical?candidate:null);
  const restored=await phase(join(dir,'restored'),reference);
  const responses=run=>run.observations.map(({id,choice,candidates,reviewable})=>[id,choice,candidates,reviewable]);
  assert.equal(original.hash,restored.hash);
  assert.deepEqual(responses(original),responses(restored));
  // Neither the expected choice nor the family is supplied to retrieval.
  const labels=read('labels');
  assert.equal(Object.keys(labels).length,questions.length);
  const a=score(original,labels),b=score(trial,labels);
  const families=['owner','state','quantity','scope','cause'];
  const regressions=families.filter(f=>b[f].correct<a[f].correct||b[f].unsupportedAnswers>a[f].unsupportedAnswers);
  const gainPp=100*(b.total.correct-a.total.correct)/questions.length;
  const missingSupport=run=>run.observations.filter(r=>labels[r.id].expected&&!r.candidates.includes(labels[r.id].expected)).map(r=>r.id);
  const originalMisses=new Set(missingSupport(original)),misses=missingSupport(trial);
  const lostSupport=misses.filter(id=>!originalMisses.has(id));
  const blockers=[];
  if(b.total.correct/b.total.n<policy.minimumSuccess)blockers.push('accuracy');
  if(gainPp<policy.minGainPp)blockers.push('gain');
  if(b.total.unsupportedAnswers>a.total.unsupportedAnswers)blockers.push('false answers');
  if(regressions.length)blockers.push('family regressions');
  if(lostSupport.length)blockers.push('lost support');
  if(b.total.p95Ms>policy.rankP95Ms)blockers.push('latency');
  console.log(JSON.stringify({version:1,scope:'synthetic snapshot answers with an empty private store',node:process.version,
    historical,regressionOnly:true,policy,reference:a,candidate:b,restoredMatches:questions.length,gainPp,regressions,blockers,
    promoted:false,externalReads:0,actionChannel:false,modelQualification:false,
    missingSupport:misses,lostSupport,
    mismatches:trial.observations.filter(r=>r.choice!==labels[r.id].expected).map(r=>r.id)},null,2));
}finally{rmSync(dir,{recursive:true,force:true})}
