import type {DatabaseSync} from 'node:sqlite';
import {digest,fail,missing,stale,textField,type Data} from './contracts.ts';
import {localSearch} from './local-search.ts';
import {normalizeResearch as normalize,orderResearchHits,prepareSubject,researchAnchorMatches,researchAnchors,
  researchPassage,resultLimit,sensitive,snapshotByteLimit,type ResearchAnchor} from './retrieval/runtime-rank.ts';
export {researchAnchors,researchAnchorMatches,researchPassage,type ResearchAnchor};

// Only carry search terms across turns. Re-run visibility and ranking on every turn.
// The protected board has its own leased, non-printing presentation channel.
const current=/\b(production|live|now|current(?:ly)?|latest|deployed|today|active|all|none|every|never|anywhere|policy)\b/i;
type Scope={id:string;name:string;generation:string};
export type ResearchTurn={filter?:string;words:string[];lookup:string[];anchors:ResearchAnchor[];question:string;mode:string;basis:Scope[];
  scopeTruncated:boolean;evidenceBasis:Record<string,string>;localBasis:string};
export type ResearchBasis=Pick<ResearchTurn,'filter'|'lookup'|'anchors'|'scopeTruncated'|'evidenceBasis'|'localBasis'>&{
  basis:Pick<Scope,'id'|'generation'>[]};

export function researchSubject(value:unknown,previousWords?:string[],previousAnchors:ResearchAnchor[]=[]){
  const subject=prepareSubject(textField(value,300),previousWords,previousAnchors);
  if('error' in subject)fail(400,subject.error);
  return subject;
}

function select(projects:Scope[],previous?:Pick<ResearchBasis,'basis'|'scopeTruncated'>,filter?:string){
  if(filter&&!projects.some(s=>s.id===filter))missing();
  const byId=new Map(projects.map(project=>[project.id,project]));
  const selected=previous?previous.basis.map(old=>{
    const current=byId.get(old.id);
    if(!current||current.generation!==old.generation)missing();
    return current;
  }):projects.slice(0,24);
  return {selected,scopeTruncated:previous?.scopeTruncated===true||projects.length>selected.length};
}

function snapshotReader(mapped:(projectId:string)=>Data[]){
  const inspected=new Map<string,Data[]>();
  const evidenceBasis:Record<string,string>={};
  function snapshots(project:Scope){
    const cached=inspected.get(project.id);
    if(cached)return cached;
    const rows=mapped(project.id);
    inspected.set(project.id,rows);
    evidenceBasis[project.id]=digest(rows.map(row=>[row.id,row.name,row.revision,row.bytes??null,row.complete===true]));
    return rows;
  }
  return {snapshots,evidenceBasis};
}

function checkSnapshots(selected:Scope[],reader:ReturnType<typeof snapshotReader>,previous?:ResearchBasis){
  for(const project of selected){
    const prior=previous?.evidenceBasis[project.id];
    if(prior!==undefined){
      reader.snapshots(project);
      if(prior!==reader.evidenceBasis[project.id])stale();
    }
  }
}

function savedWork(db:DatabaseSync,actor:string,selected:Scope[],lookup:string[],anchors:ResearchAnchor[]){
  const results:(Data & {title:string;terms?:number})[]=[];
  let truncated=false;
  const related=anchors.some(anchor=>anchor.type==='reference')?
    db.prepare('SELECT reference FROM work_items WHERE project_id=? AND work_item_id=?'):undefined;
  for(const project of selected){
    const local=localSearch(db,project.id,actor,lookup.join(' '));
    truncated||=local.truncated;
    for(const hit of local.results){
      if(!anchors.every(anchor=>researchAnchorMatches(anchor,hit.title)||researchAnchorMatches(anchor,hit.excerpt)||
        anchor.type==='reference'&&researchAnchorMatches(anchor,String(related?.get(project.id,hit.workItemId)?.reference??''))))continue;
      results.push({...hit,projectId:project.id,projectName:sensitive(project.name)?'Private project':project.name,tier:'private'});
    }
  }
  return {results,truncated,basis:digest([lookup,anchors,results,truncated])};
}

export function verifyResearchBasis(db:DatabaseSync,actor:string,previous:ResearchBasis,eligible:()=>Scope[],mapped:(projectId:string)=>Data[]){
  const {selected}=select(eligible(),previous,previous.filter);
  checkSnapshots(selected,snapshotReader(mapped),previous);
  if(savedWork(db,actor,selected,previous.lookup,previous.anchors).basis!==previous.localBasis)stale();
}

export function research(db:DatabaseSync,actor:string,op:string,a:Data,filter:string|undefined,
  eligible:()=>Scope[],mapped:(projectId:string)=>Data[],previous:ResearchTurn|undefined,save:(t:ResearchTurn)=>string){
  if(previous&&filter!==previous.filter)missing();
  if(op==='research.stop')return {stopped:true};
  if(previous&&!Array.isArray(previous.basis))missing();
  const {selected,scopeTruncated}=select(eligible(),previous,filter);
  const reader=snapshotReader(mapped);
  checkSnapshots(selected,reader,previous);
  const {question,words,lookup,anchors}=op==='research.widen'?previous!:researchSubject(a.question,previous?.words,previous?.anchors);
  const mode=op==='research.widen'?'context':a.mode??previous?.mode??'auto';
  if(!['auto','private','context'].includes(mode))fail(400,'Choose a research scope.');
  const {results,basis:localBasis,truncated:localTruncated}=savedWork(db,actor,selected,lookup,anchors);
  if(previous){
    const unchanged=digest([lookup,anchors])===digest([previous.lookup,previous.anchors]);
    if((unchanged?localBasis:savedWork(db,actor,selected,previous.lookup,previous.anchors).basis)!==previous.localBasis)stale();
  }
  let truncated=scopeTruncated||localTruncated;
  const checked=['Private saved work'];
  const needLive=current.test(question);
  const factual=/\?|^\s*(?:please\s+)?(?:tell me\s+)?(?:who|what|when|where|why|how|which|is|are|was|were|can|could|did|does|do|should)\b|\b(?:whether|why|how many)\b/i.test(question);
  const direct=results.length===1&&results[0].match==='phrase'&&!needLive&&!factual&&!truncated&&
    normalize(results[0].excerpt)!==normalize(results[0].title)&&!researchAnchors(results[0].excerpt)
      .some(anchor=>anchor.type==='reference'&&anchor.text===normalize(results[0].excerpt));
  const snapshotChecks=new Map<Data,()=>void>();
  if(mode==='context'||mode==='auto'&&!direct){
    checked.push('Project snapshots');
    const query=new Set(lookup);
    for(const project of selected){
      let bytes=0;
      for(const r of reader.snapshots(project)){
        bytes+=r.bytes??Buffer.byteLength(r.text);
        if(bytes>snapshotByteLimit){truncated=true;break}
        if(sensitive(r.name))continue;
        const text=typeof r.read==='function'?r.read():r.text;
        const match=researchPassage(r.name,text,query,anchors);
        if(!match)continue;
        const hit={projectId:project.id,projectName:sensitive(project.name)?'Private project':project.name,title:r.name,kind:r.kind,sourceId:r.id,
          revision:r.revision,excerpt:match.excerpt,line:match.line,tier:'context',terms:match.terms,
          coverage:r.complete===true?'complete':'partial'};
        results.push(hit);
        if(typeof r.read==='function'){
          const contentDigest=digest(text);
          snapshotChecks.set(hit,()=>{if(digest(r.read())!==contentDigest)stale();});
        }
      }
    }
  }
  orderResearchHits(results,lookup.length);
  truncated||=results.length>resultLimit;
  const displayed=results.slice(0,resultLimit);
  if(displayed.length){
    select(eligible(),{basis:selected,scopeTruncated},filter);
    for(const hit of displayed)snapshotChecks.get(hit)?.();
  }
  const status=!results.length?'unknown':direct&&results.length===1?'match':'partial';
  const reason=!results.length?'No matching private passage was found in the checked scope.':
    needLive?'A current or exhaustive claim needs authoritative coverage. These are saved observations.':
    direct&&results.length===1?'One saved passage matches the search terms. No external lookup was made.':
    'Check the cited revisions. Matches alone cannot establish a conclusion.';
  const turnId=save({question,filter,mode,words,lookup,anchors,basis:selected,scopeTruncated,evidenceBasis:reader.evidenceBasis,localBasis});
  return {turnId,status,reason,checked,truncated,terms:lookup,results:displayed,
    canWiden:checked.length===1,externalReads:0};
}
