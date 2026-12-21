import type {DatabaseSync} from 'node:sqlite';
import {digest,fail,missing,stale,textField,type Data} from './contracts.ts';
import {savedProjection} from './local-search.ts';
import {currentLibrary,libraryPassages,type LibraryPin,type ResearchLibrary} from './onboarding/retrieval.ts';
import {normalizeResearch as normalize,orderResearchHits,researchAnchorMatches,researchAnchors,
  resultLimit,sensitive,snapshotByteLimit,type ResearchAnchor} from './retrieval/runtime-rank.ts';
import {differences,statement} from './evidence-comparison.ts';
import {answerRestriction,contextFocus,differentAccounts,evidenceFocus,focusedPassage,groundedAnswer,prepareResearchQuestion,privateReader,type Reader,type Focus,type Restriction} from './research-answer.ts';
import {researchPassage} from './research-evidence.ts';
import {negated} from './retrieval/claim-support.ts';
export {researchAnchors,researchAnchorMatches,researchPassage,type ResearchAnchor};

// Carry search context and proofs across turns. Revalidate visibility and inputs every time.
// The protected board has its own leased, non-printing presentation channel.
type Scope={id:string;name:string;generation:string};
export type ResearchCoverage={matches:number;truncated:boolean;conflict:boolean};
export type ResearchTurn=Focus&LibraryPin&{namedSubject?:string;restriction?:Restriction;filter?:string;words:string[];lookup:string[];anchors:ResearchAnchor[];focus?:string[];question:string;mode:string;basis:Scope[];
  scopeTruncated:boolean;evidenceBasis:Record<string,string>;localBasis:string;localProof?:Record<string,{input:string;hits:string;bound?:boolean}>;
  privateCoverage?:ResearchCoverage;consultedSnapshots?:boolean};
export type ResearchBasis=LibraryPin&Pick<ResearchTurn,'filter'|'lookup'|'anchors'|'focus'|'facet'|'subjects'|'scopeTruncated'|'evidenceBasis'|'localBasis'|'localProof'>&{
  basis:Pick<Scope,'id'|'generation'>[];consultedSnapshots?:boolean};

// Keep the original private filter separate from the selected team board.
// Drop library pins, project names, answer subjects, question text and any pending reviews.
export function privateResearchBasis(turn:ResearchTurn):ResearchBasis{
  const {filter,lookup,anchors,focus,facet,subjects,scopeTruncated,localBasis,localProof,evidenceBasis,consultedSnapshots}=turn;
  const basis=turn.basis.map(({id,generation})=>({id,generation}));
  if(filter!==undefined&&(basis.length!==1||basis[0].id!==filter))missing();
  return {filter,lookup,anchors,focus,facet,subjects,scopeTruncated,localBasis,localProof,evidenceBasis,basis,consultedSnapshots};
}

export function researchSubject(value:unknown,previousWords?:string[],previousAnchors:ResearchAnchor[]=[]){
  const subject=prepareResearchQuestion(textField(value,300),previousWords,previousAnchors);
  if('error' in subject)fail(400,subject.error);
  return subject;
}

// Reuse one explicit subject from a cited private answer. No transcript
// enters a later question or a managed research basis. Only substitute a
// single pronoun if a second reader binds it to the same complete subject.
function privateFollowup(value:unknown,previous:ResearchTurn){
  const subject=previous.namedSubject;
  if(!subject||previous.restriction||!previous.filter||previous.anchors.length)return value;
  const question=textField(value,300);
  if(sensitive(question)||researchAnchors(question).length)return question;
  const pronoun=/\b(?:it|its|(?:this|that) service)\b/gi;
  if(question.match(pronoun)?.length!==1)return question;
  const resolved=question.replace(pronoun,()=>subject);
  if(resolved.length<=300&&!sensitive(resolved)&&privateReader(resolved,{})?.subject===subject)return resolved;
  return question;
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
  let expiresAt=Infinity;
  function snapshots(project:Scope){
    const cached=inspected.get(project.id);
    if(cached)return cached;
    const rows=mapped(project.id);
    inspected.set(project.id,rows);
    for(const row of rows){
      if(row.expiresAt==null)continue;
      if(!Number.isSafeInteger(row.expiresAt))stale();
      expiresAt=Math.min(expiresAt,row.expiresAt);
    }
    evidenceBasis[project.id]=digest(rows.map(row=>[row.id,row.sourceId,row.name,row.kind,row.revision,
      row.sourceRef??null,row.sourceLabel??null,
      row.bytes??null,row.complete===true,row.coverageOnly===true,row.sourceVersion??null,row.expiresAt??null]));
    return rows;
  }
  return {snapshots,evidenceBasis,checkExpiry(){if(Date.now()>=expiresAt)stale()}};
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

// The review proof retains only hashes and bounded positions in the original
// search order. No source text, callable reader or provider reply is cached.
type ReviewProof={pin:string;content:string;matches:number[];saved:{count:number;matches:number[]}[]};
const proofs=new WeakMap<ResearchTurn,ReviewProof>();
function reviewPin(turn:ResearchTurn){
  return digest([turn.question,turn.words,turn.mode,turn.restriction,turn.privateCoverage,
    turn.basis,privateResearchBasis(turn),turn.knowledgeSnapshot,turn.knowledgeValidUntil]);
}
function proofFor(turn:ResearchTurn){
  const proof=proofs.get(turn);
  if(!proof||proof.pin!==reviewPin(turn))stale();
  return proof;
}

type Visit=(project:Scope,row:Data,text:string,contentDigest:string)=>boolean;
// Use exactly the same read bounds for ranking, replay and verification.
// Even a previously unrelated file can become a competing observation.
function scanSnapshots(selected:Scope[],reader:ReturnType<typeof snapshotReader>,visit?:Visit,proof?:ReviewProof){
  const bodies:string[]=[],matches:number[]=[],checks:(()=>void)[]=[];
  let incomplete=false,truncated=false;
  for(const project of selected){
    let bytes=0;
    for(const row of reader.snapshots(project)){
      if(row.complete!==true||row.coverageOnly)incomplete=true;
      if(row.coverageOnly)continue;
      bytes+=row.bytes??Buffer.byteLength(row.text);
      if(bytes>snapshotByteLimit){truncated=true;break}
      if(sensitive(row.name))continue;
      const text=typeof row.read==='function'?row.read():row.text;
      const index=bodies.length,hash=digest(text);
      bodies.push(hash);
      if(proof&&!proof.matches.includes(index))continue;
      if(proof&&!visit&&typeof row.read==='function')checks.push(()=>{if(digest(row.read())!==hash)stale()});
      if(visit?.(project,row,text,hash))matches.push(index);
    }
  }
  const content=digest(bodies);
  if(proof&&(truncated||incomplete||proof.content!==content||visit&&digest(matches)!==digest(proof.matches)))stale();
  return {content,matches,incomplete,truncated,checks};
}

type Search=Pick<ResearchTurn,'lookup'|'anchors'|'focus'|'facet'|'subjects'>;
export type ResearchRequest=Search&Pick<ResearchTurn,'question'|'words'|'restriction'|'unresolvedChoice'>;
const searchKey=(q:Search)=>digest([q.lookup,q.anchors,q.focus??[],q.facet??null,q.subjects??null]);
function savedWork(db:DatabaseSync,actor:string,selected:Scope[],request?:Search,previous?:ResearchBasis,reader?:Reader,strict=false,proof?:ReviewProof){
  type Hit=Data&{title:string;terms?:number};
  const results:Hit[]=[],legacy:Hit[]=[],oldHashes:string[]=[],newHashes:string[]=[];
  const localProof:NonNullable<ResearchTurn['localProof']>={};
  const saved:ReviewProof['saved']=[];
  const same=!reader&&!!request&&!!previous&&searchKey(request)===searchKey(previous);
  let priorReader:Reader|undefined;
  let truncated=false,legacyTruncated=false;
  if(proof&&(!strict||!request||!previous||proof.saved.length!==selected.length||
    digest(previous.basis)!==digest(selected)||searchKey(request)!==searchKey(previous)))stale();
  function* projections(){
    for(const [index,project] of selected.entries()){
      const projection=savedProjection(db,project.id,actor);
      const input=digest([project.name,project.generation,projection.stamp()]);
      // Strict continuity depends on every head, including all nonmatches.
      const prior=previous?.localProof?.[project.id];
      if(strict&&prior?.input!==input)stale();
      const reviewed=proof?.saved[index];
      if(proof&&(!reviewed||!!reader!==!!prior?.bound))stale();
      const search=reviewed?projection.reviewed(reviewed.count,reviewed.matches):projection.search;
      yield {project,input,search,reviewed,count:projection.count,prior};
    }
  }
  // On replay check every project's full ordered input first. Retain only
  // the selected heads for this synchronous read. Ordinary searches still
  // process one project at a time, including every new follow-up predicate.
  for(const {project,input,search,reviewed,count,prior} of proof?[...projections()]:projections()){
    const read=(q:Search,relation?:Reader,matches?:number[])=>{
      const local=search(q.lookup,q.anchors,q.focus,q,relation,matches);
      const hits=local.results.map(hit=>({...hit,projectId:project.id,projectName:sensitive(project.name)?'Private project':project.name,tier:'private'}));
      return {hits,truncated:local.truncated,hash:digest([project.id,hits,local.truncated])};
    };
    const matches:number[]=[];
    const fresh=request?read(request,reader,reviewed?undefined:matches):undefined;
    if(fresh){
      if(reviewed&&(fresh.truncated||fresh.hits.length!==reviewed.matches.length||fresh.hash!==prior?.hits))stale();
      if(!fresh.truncated)saved.push(reviewed??{count,matches});
      results.push(...fresh.hits);truncated||=fresh.truncated;newHashes.push(fresh.hash);
      localProof[project.id]={input,hits:fresh.hash,...(reader&&{bound:true})};
    }
    if(previous){
      if(prior&&prior.input===input)oldHashes.push(prior.hits);
      else{
        // A changed saved head must be reread under the original relation.
        // Managed turns intentionally lack the private question. If the
        // projection changes after widening, require a fresh private search.
        if(prior?.bound){
          if(!('question' in previous)||typeof previous.question!=='string')stale();
          priorReader??=privateReader(previous.question,previous);
          if(!priorReader)stale();
        }
        const old=same&&fresh&&!prior?.bound?fresh:read(previous,prior?.bound?priorReader:undefined);
        oldHashes.push(old.hash);
        if(!previous.localProof){legacy.push(...old.hits);legacyTruncated||=old.truncated}
      }
    }
  }
  if(previous){
    const basis=previous.localProof?digest([searchKey(previous),oldHashes]):
      digest([previous.lookup,previous.anchors,legacy,legacyTruncated]);
    if(basis!==previous.localBasis)stale();
  }
  const localBasis=request?digest([searchKey(request),newHashes]):'';
  if(proof&&localBasis!==previous?.localBasis)stale();
  return {results,truncated,localBasis,localProof,saved};
}

export function verifyResearchBasis(db:DatabaseSync,actor:string,previous:ResearchBasis,eligible:()=>Scope[],mapped:(projectId:string)=>Data[],strict=false,
  library?:ResearchLibrary){
  const {selected,scopeTruncated}=select(eligible(),previous,previous.filter);
  if(strict&&scopeTruncated!==previous.scopeTruncated)stale();
  const reader=snapshotReader(mapped);
  checkSnapshots(selected,reader,previous);
  savedWork(db,actor,selected,undefined,previous,undefined,strict);
  currentLibrary(library,previous);
  reader.checkExpiry();
}

// For a synchronous send-boundary or response check. The caller separately
// verifies the exact turn handle, consent generation and model route.
export function verifyReviewedResearch(db:DatabaseSync,actor:string,turn:ResearchTurn,eligible:()=>Scope[],mapped:(projectId:string)=>Data[],
  library?:ResearchLibrary){
  const proof=proofFor(turn);
  const {selected,scopeTruncated}=select(eligible(),turn,turn.filter);
  if(scopeTruncated)stale();
  savedWork(db,actor,selected,undefined,turn,undefined,true);
  const reader=snapshotReader(mapped);
  checkSnapshots(selected,reader,turn);
  const checks=turn.consultedSnapshots?scanSnapshots(selected,reader,undefined,proof).checks:[];
  const final=select(eligible(),turn,turn.filter);
  if(final.scopeTruncated||digest(final.selected)!==digest(turn.basis))stale();
  for(const check of checks)check();
  currentLibrary(library,turn);
  reader.checkExpiry();
}

// A managed follow-up may repeat only the private tiers already consulted.
// Match locally using the same prepared question as the managed tiers. No
// previous answer, named-subject substitution or excerpt crosses this API.
export function followPrivateResearch(db:DatabaseSync,actor:string,previous:ResearchBasis,request:ResearchRequest,
  eligible:()=>Scope[],mapped:(projectId:string)=>Data[]){
  const {filter}=previous;
  const {selected,scopeTruncated}=select(eligible(),previous,filter);
  if(scopeTruncated!==previous.scopeTruncated)stale();
  const reader=snapshotReader(mapped);
  checkSnapshots(selected,reader,previous);
  // A narrower private follow-up may still hold old snapshot proofs for
  // revocation. Those proofs do not authorize searching that tier again.
  if(previous.consultedSnapshots&&selected.some(project=>previous.evidenceBasis[project.id]===undefined))stale();
  const {turn}=projectResearch(db,actor,filter,eligible,previous,selected,scopeTruncated,reader,
    request,previous.consultedSnapshots?'context':'private',true);
  return {basis:privateResearchBasis(turn),coverage:turn.privateCoverage};
}

export function research(db:DatabaseSync,actor:string,op:string,a:Data,filter:string|undefined,
  eligible:()=>Scope[],mapped:(projectId:string)=>Data[],previous:ResearchTurn|undefined,save:(t:ResearchTurn)=>string,
  library?:ResearchLibrary){
  if(previous&&filter!==previous.filter)missing();
  if(op==='research.stop')return {stopped:true};
  if(previous&&!Array.isArray(previous.basis))missing();
  const {selected,scopeTruncated}=select(eligible(),previous,filter);
  const reader=snapshotReader(mapped);
  checkSnapshots(selected,reader,previous);
  const reprojection=op==='research.recheck';
  const proof=reprojection?proofFor(previous!):undefined;
  const input=op==='research.ask'&&previous?privateFollowup(a.question,previous):a.question;
  const {question,words,lookup,anchors}=reprojection||op==='research.widen'?previous!:researchSubject(input,previous?.words,previous?.anchors);
  const priorRestriction=previous?.restriction??(previous&&answerRestriction(previous.question,previous.anchors));
  const restriction=reprojection||op==='research.widen'?priorRestriction:answerRestriction(question,anchors,priorRestriction);
  const policy=reprojection||op==='research.widen'?{facet:previous!.facet,subjects:previous!.subjects,
    unresolvedChoice:previous!.unresolvedChoice}:contextFocus(question,anchors,previous);
  const focus=reprojection||op==='research.widen'?previous?.focus??[]:previous||restriction==='absence'||policy.facet?evidenceFocus(question,anchors,policy.facet,policy.subjects):[];
  const mode=op==='research.widen'?'context':a.mode??previous?.mode??'auto';
  if(!['auto','private','context'].includes(mode))fail(400,'Choose a research scope.');
  const {turn,result}=projectResearch(db,actor,filter,eligible,previous,selected,scopeTruncated,reader,
    {question,words,lookup,anchors,focus,...policy,restriction},mode,reprojection,proof,library);
  if(proof&&proofFor(turn).pin!==proof.pin)stale();
  return {turnId:save(turn),...result};
}

function projectResearch(db:DatabaseSync,actor:string,filter:string|undefined,eligible:()=>Scope[],
  previous:ResearchBasis|undefined,selected:Scope[],scopeTruncated:boolean,reader:ReturnType<typeof snapshotReader>,
  request:ResearchRequest,mode:string,strict=false,proof?:ReviewProof,library?:ResearchLibrary){
  const {question,words,lookup,anchors,focus=[],restriction,facet,subjects}=request;
  const policy={facet,subjects,unresolvedChoice:request.unresolvedChoice};
  const absence=restriction==='absence';
  const needLive=restriction==='coverage'||absence;
  const readClaim=needLive?undefined:privateReader(question,policy);
  if(proof&&scopeTruncated)stale();
  const {results,localBasis,localProof,saved,truncated:localTruncated}=savedWork(db,actor,selected,{lookup,anchors,focus,...policy},previous,readClaim,strict,proof);
  let truncated=scopeTruncated||localTruncated;
  let scan:ReturnType<typeof scanSnapshots>|undefined;
  const checked=['Private saved work'];
  const factual=/\?|^\s*(?:please\s+)?(?:tell me\s+)?(?:who|what|when|where|why|how|which|is|are|was|were|can|could|did|does|do|should)\b|\b(?:whether|why|how many)\b/i.test(question);
  const direct=results.length===1&&results[0].match==='phrase'&&!needLive&&!factual&&!truncated&&
    normalize(results[0].excerpt)!==normalize(results[0].title)&&!researchAnchors(results[0].excerpt)
      .some(anchor=>anchor.type==='reference'&&anchor.text===normalize(results[0].excerpt));
  const snapshotChecks=new Map<Data,()=>void>();
  if(mode==='context'||mode==='auto'&&!direct){
    checked.push('Project snapshots');
    const query=new Set(lookup);
    scan=scanSnapshots(selected,reader,(project,r,text,contentDigest)=>{
      const match=focusedPassage(r.name,text,query,anchors,focus,policy,readClaim);
      if(!match)return false;
      // Preserve file identity for passage replay. The mapped source label
      // is local citation metadata only, never a search term or model input.
      const hit={projectId:project.id,projectName:sensitive(project.name)?'Private project':project.name,title:r.name,kind:r.kind,sourceId:r.id,
        ...(r.sourceRef&&{sourceRef:r.sourceRef,sourceLabel:r.sourceLabel}),
        revision:r.revision,excerpt:match.excerpt,line:match.line,tier:'context',terms:match.terms,
        ...('canQuote' in match&&{canQuote:match.canQuote,competingPassages:match.competingPassages}),coverage:r.complete===true?'complete':'partial'};
      results.push(hit);
      if(typeof r.read==='function')snapshotChecks.set(hit,()=>{if(digest(r.read())!==contentDigest)stale();});
      return true;
    },proof);
    truncated||=scan.truncated;
  }
  const incompleteSnapshot=scan?.incomplete===true;
  orderResearchHits(results,lookup.length);
  truncated||=results.length>resultLimit;
  // This aggregate may later be shown on a managed board. Compute it
  // before consulting the owner's library, including before its caps.
  const projectHits=results.slice(0,resultLimit);
  const privateCoverage={matches:projectHits.length,truncated:truncated||incompleteSnapshot,
    conflict:projectHits.some(hit=>hit.competingPassages)||differentAccounts(projectHits)||
      differences(projectHits.map(hit=>statement(hit.excerpt))).length>0};
  if(projectHits.length||library){
    const final=select(eligible(),{basis:selected,scopeTruncated},filter);
    if(final.scopeTruncated!==scopeTruncated||digest(final.selected)!==digest(selected))stale();
    for(const hit of projectHits)snapshotChecks.get(hit)?.();
  }
  // Resolve the owner's library last, after any file callbacks.
  const view=currentLibrary(library,previous);
  const knowledge=view&&libraryPassages(view,request,readClaim);
  const hasKnowledge=!!knowledge?.hits.length;
  const mixed=hasKnowledge&&!!results.length;
  if(view?.sources.length)checked.push('Private library');
  if(knowledge){
    results.push(...knowledge.hits);
    if(hasKnowledge)orderResearchHits(results,lookup.length);
    truncated||=knowledge.truncated||results.length>resultLimit;
  }
  const displayed=results.slice(0,resultLimit);
  const qualified=displayed.some(hit=>negated.test(hit.excerpt));
  const competing=differences(displayed.map(hit=>statement(hit.excerpt)));
  for(const index of competing)displayed[index].compare=true;
  const singleMatch=direct&&results.length===1&&!truncated&&!incompleteSnapshot&&!absence&&!qualified;
  const status=!results.length?'unknown':singleMatch?'match':'partial';
  let reason='Check the cited revisions. Matches alone cannot establish a conclusion.';
  if(!results.length){
    reason=truncated?'The bounded search ended without a matching passage. Coverage is incomplete.':
      anchors.length?'No eligible passage supports the requested subject and qualifiers in the checked scope.':
      'No matching private passage was found in the checked scope.';
    if(absence)reason+=' Missing evidence cannot establish absence.';
  }else if(absence)reason='Saved passages can document individual cases. Verifying absence requires complete coverage of the requested scope.';
  else if(needLive)reason='A current or exhaustive claim needs authoritative coverage. These are saved observations.';
  else if(truncated)reason='The search reached a coverage limit. Check the cited revisions or narrow the question.';
  else if(qualified)reason='A cited passage contains an explicit negation or refusal. Read the full context before treating the match as affirmative evidence.';
  else if(singleMatch)reason='One saved passage matches the search terms. No external lookup was made.';
  else if(!mixed&&new Set(displayed.map(hit=>hit.projectId)).size>1)
    reason='The cited passages come from different projects. Identify the intended project before combining their evidence.';
  if(competing.length)reason='Compare passages '+competing.map(i=>i+1).join(', ')+'. Their reported values or states differ. Check scope, time and revision before drawing a conclusion. '+reason;
  const inside=displayed.flatMap((hit,i)=>hit.competingPassages?[i+1]:[]);
  if(!competing.length&&differentAccounts(displayed))reason='The cited passages give distinct accounts. Compare the original revisions before choosing an answer.';
  if(inside.length)reason='Passages '+inside.join(', ')+' contain competing or qualified observations. Review the original revision before choosing a value.';
  if(incompleteSnapshot)reason='Project snapshot coverage is incomplete. Review the available passages or narrow the search. '+reason;
  const unsettled=knowledge?.hits.some(hit=>!hit.canQuote);
  if(hasKnowledge){
    const note=knowledge?.hits.some(hit=>hit.state==='conflict')?
      'Private library statements conflict. Review the source revisions and clarify the disagreement.':
      mixed?'Private library and project evidence matched. Review their scopes separately.':
      'Check the private library citations. Only reviewed, unambiguous statements can be quoted as answers.';
    reason=note+' '+reason;
  }
  const answer=groundedAnswer(question,lookup,anchors,displayed,
    truncated||incompleteSnapshot||qualified||absence||needLive||!!competing.length||!!inside.length||mixed||!!unsettled,
    policy.facet,focus,knowledge?.reader??readClaim);
  if(answer.kind==='passage')reason='Passage '+answer.citations[0]+(hasKnowledge?
    ' quotes a reviewed statement from the private library.':' records the requested detail in the cited revision.');
  const snapshots=displayed.filter(hit=>hit.tier==='context'&&hit.sourceRef);
  if(snapshots.some((hit,i)=>snapshots.slice(i+1).some(other=>other.excerpt===hit.excerpt&&
    (other.sourceRef!==hit.sourceRef||other.projectId!==hit.projectId))))
    reason+=' Identical excerpts from different mapped sources may be copies. They do not establish independent confirmation.';
  const namedSubject=filter&&!anchors.length&&answer.kind==='passage'&&readClaim&&
    /^[\p{L}\p{N}_-]+(?: [\p{L}\p{N}_-]+){0,6}$/u.test(readClaim.subject)?readClaim.subject:undefined;
  const turn={question,filter,mode,words,lookup,anchors,focus,...policy,restriction,namedSubject,basis:selected,
    scopeTruncated,evidenceBasis:reader.evidenceBasis,localBasis,localProof,privateCoverage,consultedSnapshots:!!scan,...view?.pin};
  if(!restriction&&!privateCoverage.truncated&&!truncated&&!hasKnowledge&&displayed.length){
    if(saved.length!==selected.length)stale();
    proofs.set(turn,{pin:reviewPin(turn),content:scan?.content??digest([]),matches:scan?.matches??[],saved});
  }
  reader.checkExpiry();
  if(view?.pin.knowledgeValidUntil&&Date.now()>=view.pin.knowledgeValidUntil)stale();
  return {turn,result:{status,reason,answer,checked,truncated,...(incompleteSnapshot&&{incompleteSnapshot}),terms:lookup,results:displayed,
    canWiden:!scan,externalReads:0,...view?.pin}};
}
