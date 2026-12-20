// Qualification on separately authored synthetic inputs. A fresh process
// defaults to the reference route. Labels stay outside every ranking process.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=dirname(dirname(fileURLToPath(import.meta.url)));
const entry='scripts/retrieval-process.mjs';
const policy={minimumSuccess:.9,minGainPp:5,noMoreFalsePositives:true,noTeamRegression:true,
  maxP95Ms:150,top:3,allowedActions:0,providerCostUSD:0,automaticPromotion:false};
const paths=['scripts/model-search.ts','src/retrieval/evidence-bundle.ts',entry,'scripts/qualify-retrieval.mjs'];
const hash=b=>createHash('sha256').update(b).digest('hex');
const pins=()=>Object.fromEntries(paths.map(path=>[path,hash(readFileSync(join(root,path)))]));
if(process.argv[2]==='--pins'){
  console.log(JSON.stringify({version:1,policy,sources:pins()},null,2));
  process.exit(0);
}
const development=process.argv[2]==='--development';
assert(process.argv.length===3&&(development||process.argv[2]==='--blind'));
const frozen=JSON.parse(readFileSync(join(root,'fixtures/evaluation/qualification.json'),'utf8'));
assert.deepEqual({version:1,policy,sources:pins()},frozen,'Candidate or budget changed.');
const assembled=[];
const expected=[];
const panels=development?['knowledge','second','third']:['independent'];
const fixtures={};
const seen=new Set();
for(const name of panels){
  const folder=join(root,'fixtures/evaluation',name);
  const manifest=JSON.parse(readFileSync(join(folder,'manifest.json'),'utf8'));
  const read=part=>{
    const raw=readFileSync(join(folder,part+'.json'));
    assert.equal(hash(raw),manifest[part],'Changed panel');
    return JSON.parse(raw);
  };
  fixtures[name]=manifest;
  const docs=read('passages'),questions=read('questions');
  assert(new Set(docs.map(d=>d.id)).size===docs.length&&new Set(questions.map(q=>q.id)).size===questions.length);
  assert(questions.length>=100&&docs.length>0);
  for(const d of docs)assert(typeof d.id==='string'&&d.id&&typeof d.allowed==='boolean'&&typeof d.tool==='string'&&
    typeof d.team==='string'&&d.team&&typeof d.text==='string'&&d.text&&Number.isSafeInteger(d.at));
  const begin=assembled.length;
  for(const q of questions){
    assert(typeof q.text==='string'&&q.text&&Number.isSafeInteger(q.at)&&typeof q.team==='string'&&q.team);
    const key=q.text.trim().toLowerCase();
    assert(!seen.has(key),'Duplicate prompt');seen.add(key);
    const visible=docs.filter(d=>d.team===q.team&&d.at<=q.at&&d.allowed).map(({id,text,tool})=>({id,text,tool}));
    assembled.push({text:q.text,visible});
  }
  expected.push(()=>{ // Deferred until every child has exited.
    const labels=read('answers');
    assert.deepEqual(Object.keys(labels).sort(),questions.map(q=>q.id).sort());
    return questions.map((q,i)=>{
      const {family,ids}=labels[q.id];
      assert(typeof family==='string'&&family&&Array.isArray(ids)&&ids.length<=3&&ids.length===new Set(ids).size);
      assert(ids.every(id=>assembled[i+begin].visible.some(p=>p.id===id)),'Ineligible evidence in label');
      return {team:q.team,family,panel:name,ids};
    });
  });
}
function run(trial=false){
  const allowed=[entry,trial?paths[1]:paths[0]].map(path=>'--allow-fs-read='+join(root,path));
  const start=performance.now();
  const sub=spawnSync(process.execPath,['--permission',...allowed,join(root,entry),...(trial?['bundle']:[])],{
    env:{LANG:'C'},cwd:root,encoding:'utf8',input:JSON.stringify(assembled),timeout:45000,maxBuffer:4*1024*1024});
  assert.equal(sub.status,0,'Local ranking process failed. '+(sub.error?.message??sub.stderr.slice(0,400)));
  const data=JSON.parse(sub.stdout);
  assert.equal(data.route,trial?'bundle':'lexical');
  assert.equal(data.outcomes.length,assembled.length);
  return {outcomes:data.outcomes,elapsedMs:Math.round(performance.now()-start)};
}
const baseline=run(),candidate=run(true),restored=run();
assert.deepEqual(restored.outcomes.map(x=>x.ids),baseline.outcomes.map(x=>x.ids));
assert.deepEqual(pins(),frozen.sources);
const labels=expected.flatMap(get=>get());
const records=labels.map(({ids,team,family,panel},i)=>{
  function evaluate({outcomes}){
    const row=outcomes[i];
    assert(Number.isFinite(row.ms)&&row.ms>=0&&row.ids.length<=3&&new Set(row.ids).size===row.ids.length);
    assert(row.ids.every(id=>assembled[i].visible.some(p=>p.id===id)));
    return {ok:ids.length?ids.every(id=>row.ids.includes(id)):!row.ids.length,ms:row.ms};
  }
  return {team,family,panel,required:ids.length,lexical:evaluate(baseline),bundle:evaluate(candidate)};
});
function summarize(rows,method){
  const success=rows.filter(r=>r[method].ok).length;
  const negative=rows.filter(r=>!r.required);
  const falsePositives=negative.filter(r=>!r[method].ok).length;
  const times=rows.map(r=>r[method].ms).sort((a,b)=>a-b);
  const quantile=p=>Number(times[Math.ceil(times.length*p)-1].toFixed(4));
  return {n:rows.length,success,answerable:rows.length-negative.length,misses:rows.length-success-falsePositives,
    abstentionsRequired:negative.length,correctAbstentions:negative.length-falsePositives,falsePositives,
    p50Ms:quantile(.5),p95Ms:quantile(.95),paidCostUSD:0,falseActions:0};
}
const compare=rows=>({lexical:summarize(rows,'lexical'),bundle:summarize(rows,'bundle')});
const group=k=>Object.fromEntries([...new Set(records.map(row=>row[k]))].sort().map(value=>
  [value,compare(records.filter(r=>r[k]===value))]));
const summary=compare(records),teams=group('team'),families=group('family');
const blockers=[];
const {lexical:l,bundle:b}=summary;
if(b.success/b.n<policy.minimumSuccess)blockers.push('below target');
if(100*(b.success-l.success)/b.n<policy.minGainPp)blockers.push('insufficient gain');
if(b.falsePositives>l.falsePositives)blockers.push('more unsupported hits');
if(Object.values(teams).some(t=>t.bundle.success<t.lexical.success))blockers.push('team regression');
if(b.p95Ms>policy.maxP95Ms)blockers.push('latency');
if(development)blockers.push('previously exposed data');
console.log(JSON.stringify({synthetic:true,development,...frozen,fixtures,summary,teams,families,
  multiSource:records.filter(r=>r.required>=2).length,panels:group('panel'),blockers,eligible:!blockers.length,
  elapsedMs:[baseline.elapsedMs,candidate.elapsedMs,restored.elapsedMs],
  rollback:{scope:'Restarted local ranking process without the candidate option',matched:records.length,route:'lexical'},
  defaultChanged:false,limits:'Process timing includes startup. Request latency measures ranking on the eligible set. No provider or action channel. No production default changed.'},null,2));
