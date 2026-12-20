// Independent, approved fictional providers. Private snapshots and task text
// are never passed to a provider. A read is keyed by a scoped capability.
import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {seed,type Dataset,type Source,type Route} from '../fixtures/lab/seeds.ts';
import {relatedKinds,lexicalTerms} from './lab/intents.ts';
import {sourceFor} from '../fixtures/lab/seeds.ts';
import {digest,missing,stale,type Data} from './contracts.ts';
import {sources} from './assistant.ts';
import {rankCatalog} from './lab/catalog.ts';
const map:Record<string,string>={workitem:'ticket',caller:'source',commit:'source',merge:'release',review:'decision',
  service:'contract',contract:'contract',ci:'ci','ci-list':'ci',build:'ci',deployment:'release',rollback:'release',
  incident:'pager',metric:'metrics',log:'logs',shift:'directory',link:'directory',person:'directory'};
const order:Record<string,Source[]>={
  feature:['tracker','catalog','forge','ci','directory','release'],design:['tracker','catalog','forge','directory','ci','release'],
  review:['forge','ci','tracker','release','catalog','directory'],incident:['pager','monitoring','release','rotation','directory','ci','forge','catalog']
};
function describe(value:Data){
  return Object.entries(value).map(([k,v])=>k+' = '+(typeof v==='string'?v:JSON.stringify(v))).join(' · ');
}
export function serviceInputs(db:DatabaseSync,p:string,brief:Data,purpose:string,route:Route,dataset:Dataset){
  if(!brief.grant_revision||!['relay','media','work'].includes(dataset)||typeof dataset!=='string')missing();
  const scenario=dataset==='work'?'me':dataset==='media'?(purpose==='incident'?'diagnosis':'reuse'):'journey';
  const state=seed(dataset,scenario,undefined,dataset==='relay'&&brief.variant==='changed'?'tighten':undefined);
  const query=[brief.reference,brief.title,brief.objective].filter(Boolean).join(' ').slice(0,200);
  const tokens=new Set(lexicalTerms(query));
  const topics=new Set(relatedKinds(query).map(sourceFor));
  const votes=rankCatalog(db,p,Number(brief.grant_revision),query);
  const catalog=state.allowed().filter(source=>order[purpose].includes(source)||topics.has(source));
  const score=(source:Source)=>{
    const choice=votes.find(v=>v.capability===source+'.read'&&v.route===route)?.helpful;
    const priority=order[purpose].indexOf(source);
    return {value:(topics.has(source)?12:0)+(choice===true?5:choice===false?-5:0)-(priority<0?10:priority),choice};
  };
  const steps=catalog.sort((a,b)=>score(b).value-score(a).value).map(source=>{
    const vote=score(source).choice;
    return {source,kind:'service',stepId:randomUUID(),capability:source+'.read',mappingVersion:'service.v1',
      name:dataset+' / '+source,revision:state.asOf,after:[],state:'waiting',
      reason:[topics.has(source)?'Matches the task topic':'Evidence for '+purpose,vote===true?'rated helpful':vote===false?'rated less useful':'',
        'Independent fictional '+dataset+' records',route+' transport'].filter(Boolean).join(' · ')};
  });
  async function read(source:Source,deadline:number,check:()=>void){
    if(!steps.some(s=>s.source===source))missing();
    const {readSources}=await import('./lab/broker.ts');
    check();
    const result=await readSources(state,route,[source],{deadline,checkAccess:check});
    check();
    if(!result.observations.length||result.observations.some(row=>row.source!==source||!Object.hasOwn(map,row.kind)))stale();
    const rows=result.observations.map(row=>{
      const summary=row.kind+' '+row.id+' · '+describe(row.value);
      const weight=lexicalTerms(summary).filter(term=>tokens.has(term)).length+(row.id===brief.reference?100:0);
      const evidenceId=digest(['service.v1',dataset,scenario,row.evidenceId]);
      return {row,weight,summary,evidenceId};
    }).sort((a,b)=>b.weight-a.weight);
    const selected=rows.slice(0,6);
    return {route:selected[0].row.route,evidenceId:selected[0].evidenceId,selected,omitted:rows.length-selected.length};
  }
  function project(observation:Data){
    return observation.selected.map(({row,summary,evidenceId}:Data)=>{
      const key='service:'+dataset+':'+scenario+':'+row.project+':'+row.source+':'+row.id;
      db.prepare('INSERT OR IGNORE INTO lab_evidence VALUES(?,?,?,?,?,?,?,?)')
        .run(p,evidenceId,row.route,key,row.revision,brief.grant_revision,JSON.stringify(row.value),Date.now());
      const evidence=sources(db,p).resolveSource(evidenceId,row.route);
      if(!sources(db,p).sourceAllowed(evidence,true))stale();
      return {sourceRef:evidence,fileId:evidenceId,name:dataset+'/'+row.source+'/'+row.id,kind:map[row.kind],
        revision:row.revision,baseDigest:evidenceId,draftRevision:'0',text:summary};
    });
  }
  return {steps,read,project};
}
