import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {passages,requests,panelVersion} from '../fixtures/model/panel.ts';
import {exact,scope,lexical,hybrid} from './model-search.ts';
import {digest,isolated,preflight,runtime,weights} from './private-runtime.ts';
import {summarize} from './model-metrics.ts';

const panelHash='d9cd69d1468d10b95afaeac05c1f470ea1144683f97b139abe86bfefc9b60787';
const sha=(file:string)=>digest(readFileSync(new URL(file,import.meta.url)));
assert.equal(sha('../fixtures/model/panel.ts'),panelHash,'Freeze and review a new panel first');
const folder=process.argv[3];
assert.ok(process.argv.length===4&&process.argv[2]==='--weights'&&folder,'Pass --weights <reviewed-local-directory>');
preflight(folder);
assert.ok(requests.length>=100&&new Set(passages.map(p=>p.id)).size===passages.length);
const teams=new Set(requests.map(q=>q.team));
const runs:Record<string,{ids:string[];ms:number}[]>={exact:[],lexical:[],miniHybrid:[],bgeHybrid:[],reranked:[]};
const clean=()=>performance.now();
const prepared=requests.map(({team,at,text},i)=>{
  const t=clean();
  const visible=passages.filter(p=>p.team===team&&p.allowed===true&&p.at<=at);
  const ids=exact(text,visible);
  runs.exact.push({ids,ms:clean()-t});
  const docs=scope(text,visible);
  const locked=ids.length>0||docs.every(d=>d.tool==='member.read');
  const base=ids.length?ids:lexical(text,docs);
  runs.lexical.push({ids:base.slice(0,10),ms:clean()-t});
  return {team,at,text,i,docs,locked,base};
});
// Freeze criteria before measuring. An offline result never changes product defaults.
const criteria={minGainPp:5,minLowerBoundPp:0,maxP95Ms:150,minAllAt3:.90,maxColdBudgetMs:20000,
  noTeamRegression:true,noIncorrectIdentity:true,noNewFalsePositive:true};
const processes:(Awaited<ReturnType<typeof isolated>>&{team:string;indexMs:number;indexed:number})[]=[];
const checks:{team:string;mode:string;valid:boolean}[]=[];
for(const team of teams){
  const batch=prepared.filter(row=>row.team===team).sort((a,b)=>a.at-b.at);
  for(const mode of ['mini','bge','reranker'] as const){
    let indexMs=0,indexed=0;
    const data=await isolated(folder,mode,async api=>{
      const vectors=new Map<string,number[]>();
      const sanity="What is the capital of France?",options=['A compiler translates software.','The capital of France is Paris.','Penguins live in Antarctica.'];
      if(mode==='reranker'){
        checks.push({team,mode,valid:(await api.order(sanity,options))[0]===1});
      }else{
        const v=await api.embed(sanity),scores=[];
        for(const item of options)scores.push((await api.embed(item)).reduce((s,x,i)=>s+x*v[i],0));
        checks.push({team,mode,valid:scores[1]>scores[0]&&scores[1]>scores[2]});
      }
      for(const {i,text,docs,base,locked} of batch){
        const baseline=mode==='reranker'?runs.bgeHybrid[i]:runs.lexical[i];
        const out=runs[mode==='reranker'?'reranked':mode+'Hybrid'];
        if(locked){out[i]=baseline;continue}
        if(mode==='reranker'){
          const started=clean(),list=baseline.ids;
          if(list.length<2){out[i]=baseline;continue}
          const order=await api.order(text,list.map(id=>docs.find(d=>d.id===id)!.text));
          out[i]={ids:order.map(j=>list[j]),ms:baseline.ms+clean()-started};
        }else{
          const begin=clean(),eligible=new Map<string,number[]>();
          for(const doc of docs){
            if(!vectors.has(doc.id))vectors.set(doc.id,await api.embed(doc.text));
            eligible.set(doc.id,vectors.get(doc.id)!);
          }
          indexMs+=clean()-begin;
          indexed=vectors.size;
          const started=clean();
          const query=await api.embed((mode==='bge'?'Represent this sentence for searching relevant passages: ':'')+text);
          out[i]={ids:hybrid(base,query,eligible),ms:baseline.ms+clean()-started};
        }
      }
      vectors.clear();
    });
    processes.push({team,...data,indexMs:Math.round(indexMs),indexed});
    console.error(team,mode,data.calls,'calls,',data.peakKiB,'KiB');
  }
}
const summary=summarize(runs);
const baseline=summary.methods.lexical;
const review=summary.paired.filter(p=>p.baseline==='lexical'&&p.candidate!=='exact').map(pair=>{
  const m=summary.methods[pair.candidate];
  const blockers=[
    pair.deltaPp<criteria.minGainPp&&'insufficient gain',pair.ci95Pp[0]<=0&&'uncertain improvement',
    m.rates.allAt3<criteria.minAllAt3&&'below target',m.latencyMs.p95>criteria.maxP95Ms&&'latency',
    (m.wrongIdentityFirst>0||m.ambiguousIdentityFailures>0)&&'identity failures',
    m.correctAbstentions<baseline.correctAbstentions&&'more false answers',
    [...teams].some(t=>m.byTeam[t].allAt3<baseline.byTeam[t].allAt3)&&'team regression',
    processes.some(p=>p.startupMs>criteria.maxColdBudgetMs)&&'startup time',
    checks.some(c=>!c.valid)&&'calibration failure'
  ].filter(Boolean);
  return {method:pair.candidate,blockers};
});
console.log(JSON.stringify({schema:1,synthetic:true,observedAt:new Date().toISOString(),platform:process.platform,
  arch:process.arch,node:process.version,panelVersion,panelHash,criteria,review,checks,weights,
  runtimeManifestHash:digest(JSON.stringify(runtime)),sources:Object.fromEntries(['compare-private','private-runtime','model-search','model-metrics']
    .map(file=>[file,sha('./'+file+'.ts')])),processes,...summary},null,2));
