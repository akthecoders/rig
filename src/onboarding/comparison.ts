// A private, explicitly requested known-answer comparison, never an
// alternate path for answering a question or selecting an identity.
import {digest,expected,fail,id,missing,stale,textField,type Data} from '../contracts.ts';
import type {ReviewedEndpoint} from '../model/identity.ts';
import {vectors} from '../model/embedding.ts';
import {normalizeResearch} from '../retrieval/runtime-rank.ts';
import {firstSourceSection,type KnowledgeSource} from './knowledge.ts';
import {usableText} from './sections.ts';
import type {knowledgeHeads,LibraryScope} from './library.ts';

type Route=ReviewedEndpoint&{revision:string};
export type ComparisonModel={
  route:()=>Route|undefined;
  embed:(route:Route,texts:string[],signal:AbortSignal,recheck:()=>void)=>Promise<number[][]>;
};
type View=ReturnType<typeof knowledgeHeads>;
type Access=Pick<LibraryScope,'contextId'|'issue'> & {consume:LibraryScope['resolve'];read:()=>View};

export function comparisonSections(source:KnowledgeSource){
  const accepted=new Set(source.reviewedFactIds);
  const rows=source.index.sections.flatMap(section=>{
    const facts=section.facts.filter(f=>accepted.has(f.factId));
    if(!facts.length)return [];
    // No source URL, note body, owner metadata, file path or passage ID
    // is passed to the model. Show every literal field before sending.
    const parts=[section.heading,...facts.map(f=>f.quote)].filter(Boolean);
    const text=parts.join('\n');
    if(text.length>800||parts.some(part=>!usableText(part))||!usableText(parts.join(' ')))return [];
    return [{sectionId:section.sectionId,line:facts[0].line,text,
      key:digest(['rig.library.passage.v1',source.sourceId,section.sectionId,section.digest,text])}];
  });
  return rows.length>=2&&rows.length<=12?rows:[];
}
function unit(row:number[]){
  const norm=Math.hypot(...row);
  return row.map(value=>value/norm);
}
function place(scores:number[],expectedIndex:number){
  const match=scores[expectedIndex],epsilon=1e-9;
  const ahead=scores.filter(x=>x-match>epsilon).length;
  const tied=scores.filter(x=>Math.abs(x-match)<=epsilon).length;
  return {rank:ahead+1,tied,uniqueFirst:ahead===0&&tied===1};
}
function tokens(s:string){
  return new Set(normalizeResearch(s).match(/[\p{L}\p{N}]+/gu)??[]);
}

export function comparisonIndex(model:ComparisonModel|undefined){
  // One in-memory projection for one source. Caching requires two exact
  // identity pins and a current client, device context and source. Neither
  // questions nor answers nor raw passages are retained.
  let cache:{scope:string;deadline:number;rows:Map<string,number[]>}|undefined;
  let timer:NodeJS.Timeout|undefined;
  function clear(){
    clearTimeout(timer);timer=undefined;
    cache?.rows.forEach(row=>row.fill(0));
    cache=undefined;
  }
  function retire(rows:Map<string,number[]>|undefined){
    if(rows&&cache?.rows===rows)clear();
  }
  function prune(source?:KnowledgeSource){
    if(!cache)return;
    if(!source)return clear();
    const allowed=new Set(comparisonSections(source).map(row=>row.key));
    for(const [key,values] of cache.rows)if(!allowed.has(key)){
      values.fill(0);cache.rows.delete(key);
    }
    if(!cache.rows.size)clear();
  }
  async function compare(access:Access,a:Data,preview:boolean,signal?:AbortSignal){
    if(!model)missing();
    const {contextId}=access,sourceId=id(a.sourceId);
    const query=textField(a.query,280).trim();
    if(!usableText(query))fail(400,'Use an ordinary question without links or sensitive text.');
    function prepare(){
      signal?.throwIfAborted();
      const {sources,snapshot,validUntil}=access.read();
      const source=sources.find(s=>s.sourceId===sourceId);
      if(!source)missing();
      expected(a.revision,source.revision);
      const route=model!.route();
      if(!route)fail(409,'Choose an active embedding provider in Settings to run a comparison.');
      const epoch=!!route.pin?.deploymentRevision&&!!route.pin.reportedModel;
      const scope=digest(['rig.library.comparison.v1',contextId,route,sourceId]);
      const rows=comparisonSections(source);
      const target=rows.findIndex(row=>row.sectionId===a.sectionId);
      if(target<0)fail(409,'Choose one of two to twelve sections with reviewed statements.');
      const reusable=epoch&&cache?.scope===scope&&performance.now()<cache.deadline?cache.rows:undefined;
      const sections=rows.map(({text,line,key})=>({line,text,sent:!reusable?.has(key)}));
      const pin=digest([scope,snapshot,sections,target,query]);
      return {pin,sources,rows,sections,target,route,scope,epoch,reusable,snapshot,validUntil};
    }
    const {pin,rows,sections,target,route,scope,epoch,reusable,snapshot,validUntil}=prepare();
    if(preview){
      const previewId=access.issue('library-comparison',contextId,{pin},60_000);
      return {version:1,previewId,snapshot,validUntil,query,sections,route,target};
    }
    const grant=access.consume(a.previewId,'library-comparison',contextId);
    if(grant.pin!==pin)stale();
    const stop=AbortSignal.any([AbortSignal.timeout(55_000),...(signal?[signal]:[])]);
    function verifiedSources(){
      stop.throwIfAborted();
      const view=prepare();
      // An overlapping comparison can replace and wipe the previous vectors
      // without changing any of the reviewed passage or disclosure flags.
      if(view.pin!==pin||view.reusable!==reusable)stale();
      return view.sources;
    }
    function recheck(){verifiedSources()}
    const texts=[query,...sections.filter(s=>s.sent).map(s=>s.text)];
    let batch:number[][];
    try{
      recheck();
      batch=vectors(await model.embed(route,texts,stop,recheck),texts.length);
    }catch{
      recheck();
      fail(409,'The provider could not return a complete comparison. Review the route and try again.');
    }
    const sources=verifiedSources();
    const needle=unit(batch[0]);
    let cursor=1;
    const matrix=rows.map(row=>reusable?.get(row.key)??unit(batch[cursor++]));
    if(matrix.some(row=>row.length!==needle.length)){
      retire(reusable);
      fail(409,'The embedding dimensions changed. Review all passages again.');
    }
    const similarity=place(matrix.map(row=>needle.reduce((sum,x,i)=>sum+x*row[i],0)),target);
    const words=tokens(query);
    const overlap=place(rows.map(row=>[...tokens(row.text)].filter(w=>words.has(w)).length),target);
    const first=firstSourceSection(sources,sourceId,query,Date.now());
    const firstMatch=first?first===a.sectionId:null;
    recheck();
    if(epoch){
      const next=new Map(rows.map((row,i)=>[row.key,matrix[i].slice()]));
      clear();
      const ms=Math.min(90_000,validUntil?validUntil-Date.now():90_000);
      cache={scope,deadline:performance.now()+ms,rows:next};
      timer=setTimeout(()=>retire(next),ms);timer.unref();
    }
    return {version:1,snapshot,validUntil,similarity,overlap,firstMatch,count:rows.length,
      reused:rows.length-texts.length+1,targetLine:rows[target].line,changedSearch:false};
  }
  return {compare,clear,prune};
}
