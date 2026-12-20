// Diagnostic for already scored synthetic panels. No network, provider,
// writes or deployment. Never treat a development score as fresh evidence.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {exact,lexical,scope} from './model-search.ts';
import {evidenceSearch} from './evidence-search.ts';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const load=path=>readFileSync(new URL(path,import.meta.url));
const sources=Object.fromEntries(['model-search.ts','evidence-search.ts','screen-retrieval.mjs']
  .map(name=>[name,hash(load('./'+name))]));
const policy={minimumSuccess:.90,minGainPp:5,noMoreFalsePositives:true,noTeamRegression:true};
function score(rows,method){
  const hits=rows.filter(r=>r.required.length>0);
  const absent=rows.filter(r=>r.required.length===0);
  const supported=hits.filter(r=>r.required.every(id=>r[method].includes(id))).length;
  const withheld=absent.filter(r=>!r[method].length).length;
  return {n:rows.length,success:supported+withheld,answerable:hits.length,supported,
    missed:hits.length-supported,withheld,falsePositives:absent.length-withheld};
}
const compare=rows=>({lexical:score(rows,'lexical'),candidate:score(rows,'candidate')});
function by(rows,field){
  return Object.fromEntries([...new Set(rows.map(r=>r[field]))].sort().map(k=>[k,compare(rows.filter(r=>r[field]===k))]));
}
function screen(name){
  const read=part=>load('../fixtures/evaluation/'+name+'/'+part+'.json');
  const manifest=JSON.parse(read('manifest'));
  function frozen(part){
    const input=read(part);
    assert.equal(hash(input),manifest[part],name+' changed '+part);
    return JSON.parse(input);
  }
  const corpus=frozen('passages');
  const questions=frozen('questions');
  const outputs=questions.map(q=>{
    const visible=corpus.filter(d=>d.team===q.team&&d.allowed===true&&d.at<=q.at);
    const fixed=exact(q.text,visible);
    const baseline=fixed.length?fixed:lexical(q.text,scope(q.text,visible));
    const candidate=evidenceSearch(q.text,visible.map(({id,tool,text})=>({id,tool,text})));
    assert(candidate.length<=3&&new Set(candidate).size===candidate.length&&candidate.every(id=>visible.some(d=>d.id===id)));
    return {id:q.id,team:q.team,lexical:baseline.slice(0,3),candidate};
  });
  const labels=frozen('answers');
  const rows=outputs.map(row=>({...row,family:labels[row.id].family,required:labels[row.id].ids}));
  const scores=compare(rows),teams=by(rows,'team');
  const {lexical:reference,candidate}=scores;
  const blockers=[];
  if(candidate.success/candidate.n<policy.minimumSuccess)blockers.push('below target');
  if(100*(candidate.success-reference.success)/candidate.n<policy.minGainPp)blockers.push('insufficient gain');
  if(candidate.falsePositives>reference.falsePositives)blockers.push('more unsupported hits');
  if(Object.values(teams).some(t=>t.candidate.success<t.lexical.success))blockers.push('team regression');
  return {rows,report:{name,manifest,...scores,teams,families:by(rows,'family'),blockers}};
}
const sets=['knowledge','second','third'].map(screen);
const result={version:1,synthetic:true,heldOut:false,scope:'Previously scored cases. Diagnostic only. Independent blind performance, latency, cost, mixed tasks and rollback are separate gates.',
  policy,sources,overall:compare(sets.flatMap(s=>s.rows)),panels:sets.map(s=>s.report),
  readyForBlindTrial:sets.every(s=>!s.report.blockers.length),defaultChanged:false};
console.log(JSON.stringify(result,null,2));
