import {stale} from '../contracts.ts';
import type {ResearchRequest} from '../research.ts';
import {answerRestriction,contextFocus,differentAccounts,evidenceFocus,focusedPassage,prepareResearchQuestion,type Reader} from '../research-answer.ts';
import {ownershipTerms,researchWords,supportsContext,supportsTopic,topicalTerms} from '../research-evidence.ts';
import {negated} from '../retrieval/claim-support.ts';
import {prepareResponsibility} from '../retrieval/responsibility.ts';
import {prepareQuantity} from '../retrieval/quantity.ts';
import {normalizeResearch} from '../retrieval/runtime-rank.ts';
import {briefKnowledge,type KnowledgeBrief,type KnowledgeCitation,type KnowledgeFinding,type KnowledgeSource} from './knowledge.ts';

// The caller must resolve owner, project generation and parent revisions
// anew. No reader, source, result or library stamp enters a managed turn.
export type ResearchLibrary=()=>{snapshot:string;validUntil:number;sources:readonly KnowledgeSource[]};
export type LibraryPin={knowledgeSnapshot?:string;knowledgeValidUntil?:number};

export function currentLibrary(read?:ResearchLibrary,previous?:LibraryPin){
  const view=read?.(),now=Date.now();
  if(previous&&(previous.knowledgeSnapshot!==view?.snapshot||previous.knowledgeValidUntil!==view?.validUntil))stale();
  if(!view)return;
  const {snapshot,validUntil,sources}=view;
  if(typeof snapshot!=='string'||!/^[a-f0-9]{64}$/.test(snapshot)||!Number.isSafeInteger(validUntil)||validUntil<0||
    validUntil!==0&&validUntil<=now||sources.length>64||sources.some(s=>s.updatedAt>now||
      s.expiresAt!==undefined&&(!validUntil||s.expiresAt<validUntil)))stale();
  return {sources,now,pin:{knowledgeSnapshot:snapshot,knowledgeValidUntil:validUntil}};
}

type Hit=KnowledgeCitation&{tier:'knowledge';kind:'knowledge';projectName:string;excerpt:string;terms:number;
  canQuote:boolean;state:Exclude<KnowledgeFinding['state'],'superseded'>|'passage'};
const qualified=/\b(?:draft|example|obsolete|superseded|deprecated|withdrawn|retracted|correction|instead|except|unless|former|previous|historical|disputed|unresolved|conflict|replaced|revised|planned|pending|unknown|unconfirmed|unverified|production|staging|sandbox|development)\b/i;
const identity=/^(?:id|name|service|project|component|module|job|queue|system|incident|issue|ticket|repository|repo|task|build|run|application)(?:[ _-](?:name|id))?$/i;

// A heading can supply the subject of the first record only. An explicit
// identity inside the paragraph may instead identify a different record.
function headingSupports(source:KnowledgeSource,fact:KnowledgeFinding,reader:Reader){
  const {heading,sectionId}=fact.citation;
  if(!heading||fact.subject!==heading||normalizeResearch(heading)!==reader.subject)return false;
  const sections=source.index.sections.filter(s=>s.heading===heading);
  if(sections[0]?.sectionId!==sectionId||sections.some(s=>qualified.test(s.text)||negated.test(s.text)))return false;
  const fields=sections[0].facts,ids=fields.filter(f=>identity.test(f.field));
  if(ids.length&&(ids.length!==1||normalizeResearch(ids[0].value)!==reader.subject))return false;
  const label=fact.quote.trim().replace(/^[-*+] +/,'');
  return reader.read(label)===undefined&&reader.read(heading+' '+label)==='supported';
}

// Only the library's conflict-aware projection can select facts. Searching
// raw text would resurrect statements superseded by reviewed clarifications.
export function libraryPassages(view:Pick<NonNullable<ReturnType<typeof currentLibrary>>,'sources'|'now'>,request:ResearchRequest,reader?:Reader){
  const {lookup,anchors,focus=[],subjects,facet}=request;
  const hits:Hit[]=[],labels=new Set<string>();
  if(!view.sources.length||subjects?.length===0)return {hits,truncated:false,reader};
  const brief=briefKnowledge(view.sources,lookup.join(' '),view.now);
  const byId=new Map(view.sources.map(s=>[s.sourceId,s]));
  // Inflection is only for finding a label to inspect, never for the
  // relation reader or quoted evidence.
  const dependency=(text:string)=>text.replace(/\b(?:depends?|dependencies)\b/gi,'dependency');
  const query=new Set(lookup),topics=new Set(topicalTerms(focus.length?new Set(focus):query,anchors).map(dependency));
  const truncated=Object.values(brief.omitted).some(n=>n>0);
  const words=(text:string)=>facet==='owner'?ownershipTerms(text):text;
  function sectionOf(c:KnowledgeCitation){
    const section=byId.get(c.sourceId)?.index.sections.find(row=>row.sectionId===c.sectionId);
    if(!section)stale();
    return section;
  }
  function include(c:KnowledgeCitation,excerpt:string,state:Hit['state'],fact?:KnowledgeFinding){
    const {heading,title}=c;
    const context=[heading,title],body=words(excerpt),full=body+' '+words(heading||title);
    const found=researchWords(full);
    if(!supportsContext(anchors,excerpt,context)||subjects&&!subjects.every(t=>found.has(t)))return;
    // An exact multiword heading alone can score highly enough to pull in
    // every sibling field. A reviewed dependency name cannot answer who
    // owns the subject. Keep disputed labels and prose for comparison.
    if(facet==='owner'&&reader&&fact?.kind==='dependency'&&state==='reviewed'&&
      !anchors.length&&heading===fact.subject&&normalizeResearch(heading)===reader.subject&&
      /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._/-]*(?: [\p{L}\p{N}][\p{L}\p{M}\p{N}._/-]*){0,3}$/u.test(fact.value)&&
      !/\b(?:owner(?:ship|s)?|owns?|owned|responsible|belong(?:s|ed)?|maintain(?:s|ed|er)?|contact|approv\w*|instead|except|but)\b/i.test(fact.value)&&
      !qualified.test(excerpt)&&!negated.test(excerpt)&&!reader.read(excerpt))return;
    const match=focusedPassage(heading||title,excerpt,query,anchors,focus,request,reader);
    if(!match&&(!topics.size&&!anchors.length||!supportsTopic(dependency(full),topics)))return;
    const section=sectionOf(c);
    // Never detach a labeled value from a qualifying heading, nearby
    // unstructured prose or a possibly contradictory adjacent statement.
    const exact=state==='reviewed'&&excerpt.length<=320&&!request.restriction&&
      section.facts.length===section.endLine-section.line+1&&
      ![heading,title,section.text].some(text=>qualified.test(text)||negated.test(text));
    let canQuote=exact&&match?.canQuote===true&&match.excerpt===excerpt;
    // A reviewed field under a complete, explicitly named heading may
    // carry its subject there. Test the relation with that heading but
    // cite only the literal field line. Never use a title or partial path.
    if(exact&&!canQuote&&reader&&fact&&!anchors.length&&headingSupports(byId.get(c.sourceId)!,fact,reader)){
      canQuote=true;
      labels.add(excerpt);
    }
    hits.push({...c,projectName:'Private library',kind:'knowledge',tier:'knowledge',excerpt,state,canQuote,
      terms:canQuote?lookup.length:lookup.filter(t=>found.has(t)).length});
  }
  for(const fact of brief.facts){
    if(fact.state!=='superseded')include(fact.citation,fact.quote.trim(),fact.state,fact);
  }
  // A plain-text counterexample can share a section with its top ranked
  // fact. Check the remaining lines separately, without ever quoting them
  // as answers. Blank the labeled rows to preserve the original offsets.
  for(const {citation:c,excerpt} of brief.hits){
    const section=sectionOf(c);
    const lines=section.text.split('\n');
    for(const f of section.facts)lines[f.line-section.line]='';
    if(!lines.some(Boolean))continue;
    const match=focusedPassage(c.heading||c.title,lines.join('\n'),query,anchors,focus,request,reader);
    if(match){
      const line=section.line+match.line-1;
      include({...c,line,endLine:line+match.excerpt.split('\n').length-1},match.excerpt,'passage');
    }else if(!section.facts.some(f=>f.line===c.line))include(c,excerpt,'passage');
  }
  const bound:Reader|undefined=reader&&labels.size?{subject:reader.subject,
    read:text=>labels.has(text)?'supported':reader.read(text)}:reader;
  return {hits,truncated,reader:bound};
}

// A bare field cannot be sent as if it named its subject. For a named
// ownership or measurement question use the same reviewed matches as local
// search, and only an exact slice the existing record validator can read.
// Never prepend a title, join separate paragraphs or include other fields.
export function answerPassages(sources:ReadonlyMap<string,KnowledgeSource&{text:string}>,brief:KnowledgeBrief,query:string,now:number){
  if(!query||query.length>300)return;
  const reader=prepareResponsibility(query)??prepareQuantity(query);
  if(!reader)return;
  const reviewed=brief.facts.filter(f=>f.state==='reviewed'&&f.reviewed);
  if(!reviewed.some(f=>f.subject===f.citation.heading&&reader.read(f.quote)===undefined))return;
  const search=prepareResearchQuestion(query);
  if('error' in search||answerRestriction(query,search.anchors)||Object.values(brief.omitted).some(Boolean))return [];
  const policy=contextFocus(query,search.anchors),focus=evidenceFocus(query,search.anchors,policy.facet,policy.subjects);
  const {hits,truncated}=libraryPassages({sources:[...sources.values()],now},{...search,...policy,focus},reader);
  if(truncated||hits.some(hit=>!hit.canQuote)||differentAccounts(hits))return [];
  const rows:{factId:string;text:string}[]=[];
  for(const hit of hits){
    const fact=reviewed.find(f=>f.citation.sourceId===hit.sourceId&&f.citation.sectionId===hit.sectionId&&
      f.line===hit.line&&f.quote.trim()===hit.excerpt);
    if(!fact)return [];
    let text=fact.quote;
    if(reader.read(hit.excerpt)!=='supported'){
      const source=sources.get(hit.sourceId)!;
      if(!headingSupports(source,fact,reader))return [];
      const lines=source.text.split('\n'),line=fact.line-1;
      const start=lines[line-1]===''?line-2:line-1;
      if(start<0||lines[line]!==fact.quote||/^ {0,3}#{1,6} +(.+?) *$/.exec(lines[start])?.[1]!==hit.heading)return [];
      text=lines.slice(start,line+1).join('\n');
    }
    if([...text].length>400)return [];
    rows.push({factId:fact.factId,text});
  }
  return rows.slice(0,12);
}
