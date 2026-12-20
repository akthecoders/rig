// Compare offline retrieval, not generative answers. Labels are read only after
// all retrieval processes exit. Inputs are synthetic and never leave this Mac.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {scope,exact,lexical,hybrid} from './model-search.ts';
import {digest,isolated,preflight,runtime,weights} from './private-runtime.ts';

const transfer=process.argv.length===3&&process.argv[2]==='--transfer';
const challenge=transfer||process.argv.length===3&&process.argv[2]==='--challenge';
const folder=process.argv[3];
assert(challenge||process.argv.length===4&&process.argv[2]==='--weights'&&folder);
if(!challenge)preflight(folder);
const suite=transfer?'third':challenge?'second':'knowledge';
const bytes=name=>readFileSync(new URL('../fixtures/evaluation/'+suite+'/'+name+'.json',import.meta.url));
const manifest=JSON.parse(bytes('manifest'));
function frozen(name){
  const data=bytes(name);
  assert.equal(digest(data),manifest[name],'Panel changed. Re-freeze before comparing.');
  return JSON.parse(data);
}
const policy={eligible:'same team, granted, visible as of request',success:'all required sources among first three, or empty for abstention',
  passAt3:0.90,minGainPp:5,noMoreFalsePositives:true,p95Ms:150,noTeamRegression:true,automaticPromotion:false};
const corpus=frozen('passages'),requests=frozen('questions');
assert(requests.length>=100&&new Set(requests.map(q=>q.id)).size===requests.length);
assert(new Set(requests.map(q=>q.text)).size===requests.length);
assert.equal(new Set(corpus.map(p=>p.id)).size,corpus.length);
const teams=Array.from(new Set(requests.map(r=>r.team)));
const methods=transfer?['exact','lexical','guarded','refined']:challenge?['exact','lexical','guarded']:['exact','lexical','mini','bge','reranked'];
const start=performance.now(),processes=[];
const panel=requests.map(q=>{
  const t=performance.now();
  const visible=corpus.filter(p=>p.team===q.team&&p.allowed===true&&p.at<=q.at);
  const ids=exact(q.text,visible);
  const identifier={ids,ms:performance.now()-t};
  const candidates=scope(q.text,visible);
  const locked=ids.length>0||!candidates.length||candidates.every(d=>d.tool==='member.read');
  const base=ids.length?ids:lexical(q.text,candidates);
  const primary={ids:base.slice(0,10),ms:performance.now()-t};
  return {q,visible,candidates,locked,base,row:{exact:identifier,lexical:primary}};
});
let rollback;
if(challenge){
  for(const name of ['model-search.ts','guarded-search.ts',...(transfer?['refined-search.ts']:[])]){
    assert.equal(digest(readFileSync(new URL('./'+name,import.meta.url))),manifest.candidates[name],'Frozen route changed');
  }
  const {guarded}=await import('./guarded-search.ts');
  // A trial is a per-run routing decision. Discarding it must restore the
  // reference ranking across all requests before any labels are available.
  const reference=(text,visible)=>{
    const pinned=exact(text,visible);
    return pinned.length?pinned:lexical(text,scope(text,visible)).slice(0,10);
  };
  const trials={guarded,...(transfer?{refined:(await import('./refined-search.ts')).refined}:{})};
  for(const [name,route] of Object.entries(trials)){
    let retrieve=route;
    try{
      for(const {q,visible,row} of panel){
        const begin=performance.now();
        const ids=retrieve(q.text,visible.map(p=>({...p})));
        row[name]={ids,ms:performance.now()-begin};
      }
    }finally{retrieve=reference}
    for(const {q,visible,row} of panel)assert.deepEqual(retrieve(q.text,visible),row.lexical.ids);
  }
  rollback={scope:'in-process comparison only',restoredRoute:'lexical',matched:panel.length};
}else for(const team of teams){
  const batch=panel.filter(item=>item.q.team===team).sort((a,b)=>a.q.at-b.q.at);
  for(const method of ['mini','bge','reranker']){
    let indexMs=0,indexed=0;
    const metrics=await isolated(folder,method,async model=>{
      const vectors=new Map();
      for(const {q,candidates,locked,base,row} of batch){
        if(method==='reranker'){
          if(locked||row.bge.ids.length<2){row.reranked=row.bge;continue}
          const begin=performance.now();
          const documents=row.bge.ids.map(id=>candidates.find(p=>p.id===id).text);
          const order=await model.order(q.text,documents);
          row.reranked={ids:order.map(i=>row.bge.ids[i]),ms:row.bge.ms+performance.now()-begin};
        }else{
          if(locked){row[method]=row.lexical;continue}
          const prepare=performance.now(),eligible=new Map();
          for(const p of candidates){
            if(!vectors.has(p.id))vectors.set(p.id,await model.embed(p.text));
            eligible.set(p.id,vectors.get(p.id));
          }
          indexMs+=performance.now()-prepare;
          indexed=vectors.size;
          const begin=performance.now();
          const query=await model.embed((method==='bge'?'Represent this sentence for searching relevant passages: ':'')+q.text);
          row[method]={ids:hybrid(base,query,eligible),ms:row.lexical.ms+performance.now()-begin};
        }
      }
      vectors.clear();
    });
    processes.push({team,...metrics,indexMs:Math.round(indexMs),indexed});
  }
}

const answers=frozen('answers');
assert.equal(Object.keys(answers).length,panel.length);
const p95=times=>Number(times.toSorted((a,b)=>a-b)[Math.ceil(times.length*.95)-1].toFixed(3));
function score(method){
  const observations=panel.map(({q,row,visible})=>{
    const {family,ids}=answers[q.id];
    const {ids:ranked,ms}=row[method];
    assert(typeof family==='string'&&Array.isArray(ids));
    assert(ranked.length<=10&&ranked.length===new Set(ranked).size);
    assert([...ranked,...ids].every(id=>visible.some(doc=>doc.id===id)),'Ineligible source in result or labels');
    const success=ids.length?ids.every(id=>ranked.slice(0,3).includes(id)):ranked.length===0;
    return {ms,family,team:q.team,empty:!ranked.length,abstain:!ids.length,success};
  });
  const summary=rows=>({n:rows.length,success:rows.filter(r=>r.success).length,abstentionsRequired:rows.filter(r=>r.abstain).length,
    correctAbstentions:rows.filter(r=>r.empty&&r.abstain).length,falsePositives:rows.filter(r=>!r.empty&&r.abstain).length,
    falseActions:0,paidCostUSD:0,p95WarmMs:p95(rows.map(r=>r.ms))});
  const group=k=>Object.fromEntries([...new Set(observations.map(x=>x[k]))].map(v=>[v,summary(observations.filter(x=>x[k]===v))]));
  return {...summary(observations),families:group('family'),teams:group('team')};
}
const results=Object.fromEntries(methods.map(name=>[name,score(name)])),baseline=results.lexical;
const review=methods.slice(2).map(method=>{
  const r=results[method],blockers=[];
  if(r.success/r.n<policy.passAt3)blockers.push('below target');
  if(100*(r.success-baseline.success)/r.n<policy.minGainPp)blockers.push('insufficient gain');
  if(r.falsePositives>baseline.falsePositives)blockers.push('more false positives');
  if(teams.some(team=>r.teams[team].success<baseline.teams[team].success))blockers.push('team regression');
  if(r.p95WarmMs>policy.p95Ms)blockers.push('slow');
  return {method,blockers};
});
console.log(JSON.stringify({version:1,synthetic:true,manifest,policy,...challenge?{rollback}:{weights,runtime,processes},results,review,
  durationMs:Math.round(performance.now()-start),defaultChanged:false,
  limitations:'Retrieval only. No action channel exists. Warm latency excludes startup and indexing. Local compute and power are not priced.'},null,2));
