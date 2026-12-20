// Offline consistency check. No provider, login, model process or production profile.
// The report retains output digests only. We can independently check the exact
// decision labels and runtime baseline, not recover individual candidate rankings.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {readResult} from './codex-batch.mjs';
import {runtimeRank} from '../src/retrieval/runtime-rank.ts';

const read=file=>readFileSync(new URL('../'+file,import.meta.url));
const json=file=>JSON.parse(read(file));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=items=>hash(JSON.stringify(items));
const folder='fixtures/evaluation/codex/';
const input=name=>json(folder+name+'.json');
const pins=input('pins'),manifest=input('manifest');
for(const [path,expected] of Object.entries(pins.sources))assert.equal(hash(read(path)),expected,path);
for(const [file,expected] of Object.entries(manifest))assert.equal(hash(read(folder+file+'.json')),expected,file);
const totals=['n','correct','abstentions','correctAbstentions','unsupported','invalid'];
for(const kind of ['evidence','decisions']){
  const decisions=kind==='decisions',rows=input(decisions?'requests':'questions');
  const truth=input(decisions?'labels':'answers'),docs=decisions?[]:input('passages');
  const report=json('docs/evidence/codex-'+kind+'.json');
  const {baseline,candidate,restored,legacyLexical}=report;
  for(const [key,value] of Object.entries(pins))assert.deepEqual(report[key],value);
  assert.deepEqual(report.inputs,manifest);
  assert.equal(report.kind,kind);
  assert.equal(report.synthetic,true);
  assert.equal(report.promoted,false);
  assert.equal(rows.length,decisions?100:120);
  assert.equal(candidate.model,pins.modelIds[1]);
  assert.equal(baseline.model,decisions?pins.modelIds[0]:'runtime');
  assert.equal(baseline.model,restored.model);
  assert.equal(baseline.digest,restored.digest);
  assert.equal(report.matched,rows.length);
  assert.equal(report.gainPp,100*(candidate.total.correct-baseline.total.correct)/rows.length);
  assert(candidate.total.p95Ms>(decisions?pins.policy.onlineDecisionP95Ms:pins.policy.onlineRankP95Ms));
  assert(report.blockers.includes('interactive latency')&&report.blockers.includes('batch reference only'));
  const groups=new Map();
  const expected=rows.map(row=>{
    const view=docs.filter(d=>d.team===row.team&&d.at<=row.at&&d.allowed).map(({id,text,tool})=>({id,text,tool}));
    const group=decisions?row.family:digest([row.team,view]);
    groups.set(group,(groups.get(group)??0)+1);
    if(decisions)return truth[row.id];
    assert(truth[row.id].ids.every(id=>view.some(p=>p.id===id)));
    return runtimeRank(row.text,view);
  });
  assert.equal(baseline.digest,digest(expected));
  if(decisions)assert.equal(candidate.digest,digest(expected));
  for(const run of [baseline,candidate,restored,legacyLexical].filter(Boolean)){
    assert.equal(run.total.n,rows.length);
    assert.equal(run.total.effectChannel,false);
    for(const group of [run.families,run.teams].filter(Boolean)){
      for(const field of totals)assert.equal(Object.values(group).reduce((n,v)=>n+v[field],0),run.total[field]);
    }
    if(!run.batches)continue;
    assert.equal(run.total.providerCostUSD,null);
    assert.deepEqual(run.batches.map(b=>b.count),[...groups.values()]);
    const ms=run.batches.flatMap(b=>Array(b.count).fill(b.ms)).sort((a,b)=>a-b);
    for(const p of [50,95])assert.equal(ms[Math.ceil(p*ms.length/100)-1],run.total['p'+p+'Ms']);
  }
  console.log(kind,rows.length,'cases · source pins, totals, full-batch times, reference restore and promotion refusal verified');
}
const started={type:'turn.started'},finish={type:'turn.completed'};
const item={type:'item.completed',item:{type:'agent_message',text:'{"q1":"A"}'}};
const events=(...items)=>readResult([started,...items,finish].map(x=>JSON.stringify(x)).join('\n'));
assert.equal(events(item).answer.q1,'A');
assert.throws(()=>events());
assert.throws(()=>events(item,item));
assert.throws(()=>events({type:'item.started',item:{type:'command_execution'}},item));
assert.throws(()=>events({type:'item.completed',item:{type:'mcp_tool_call'}},item));
assert.throws(()=>events({type:'error'},item));
assert.throws(()=>events({...item,item:{...item.item,text:'{"q1":"A","q1":"B"}'}}));
console.log('Rejected missing, duplicate, tool, error and ambiguous output events.');
