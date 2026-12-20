import type {Data} from './contracts.ts';
import {normalizeResearch,prepareSubject,researchAnchors,sensitive,type ResearchAnchor} from './retrieval/runtime-rank.ts';
import {absenceQuestion,followUpFocus,researchPassage,researchWords,supportsTopic,topicalTerms} from './research-evidence.ts';

const ownerQuestion=/\b(?:who|which team|what team|what about|how about)\b[^?\n]{0,100}\b(?:owns?|owned|owners?|ownership|maintain(?:s|er)?)\b|\b(?:who is responsible for|who was responsible for|its owner)\b/i;
const quantityQuestion=/\b(?:how (?:long|many|much)|what (?:was|is|were|are|about)|how about)\b/i;
const measurement=/\b(?:latency|duration|timeout|limit|threshold|capacity|size|p\d{2,3}|budget|count|retries|attempts|depth|rate|requests)\b/i;
const stateQuestion=/^\s*(?:is|was|are|were|did|can|does|what (?:was|is) the (?:state|status))\b/i;
const causeQuestion=/^\s*(?:why\b|what (?:caused|was the (?:root )?cause)\b)/i;
const referent=/\b(?:it|its|this (?:issue|incident|service|project)|that (?:issue|incident|service|project))\b/i;
const separable=/\b(?:owner|owners|owns|owned|ownership|maintainer|maintains|maintain)\b/gi;
const ownerWords=['owner','owners','owns','owned','ownership','maintainer','maintains','maintain'];
const opposedStates=new Map<string,string>([
  ['enabled','disabled'],['passing','failing'],['passed','failed'],['available','unavailable'],
  ['healthy','unhealthy'],['allowed','denied'],['active','inactive']
].flatMap(([a,b]):[string,string][]=>[[a,b],[b,a]]));
export type Facet='owner'|'quantity'|'state'|'cause';
export type Restriction='absence'|'coverage';
export function answerRestriction(question:string,anchors:ResearchAnchor[],previous?:Restriction):Restriction|undefined{
  if(absenceQuestion.test(question))return 'absence';
  if(anchors.some(a=>a.type==='environment'&&a.text==='production')||
    /\b(?:production|live|now|current(?:ly)?|latest|deployed|today|active|all|every|anywhere|policy)\b/i.test(question))return 'coverage';
  if(previous&&(referent.test(question)||/^\s*(?:and\b|what about\b|how about\b|what else\b|(?:is|are|was|were|does|did|can|could|will|would|has|have|how is|why is|when did)\s+(?:it|that|they|those|this|there)\b)/i.test(question))&&
    !researchAnchors(question).some(a=>a.type==='reference'||a.type==='quote'))return previous;
}
export function questionFacet(question:string):Facet|undefined{
  if(ownerQuestion.test(question))return 'owner';
  if(causeQuestion.test(question))return 'cause';
  if(quantityQuestion.test(question)&&(measurement.test(question)||/\bhow (long|many|much)\b/i.test(question)))return 'quantity';
  if(stateQuestion.test(question))return 'state';
}
export function prepareResearchQuestion(question:string,prior?:string[],anchors:ResearchAnchor[]=[]){
  if(sensitive(question))return prepareSubject(question);
  const explicit=researchAnchors(question);
  if(explicit.some(a=>a.type==='quote'))return prepareSubject(question,prior,anchors);
  const owner=questionFacet(question)==='owner';
  let subject=owner?question.replace(/\b(?:which|what) team\b|\bwho (?:is|was) responsible for\b/gi,' owner ').replace(separable,'owner'):question;
  if(questionFacet(question)==='quantity')subject=subject.replace(/\bhow (?:long|many|much)\b/gi,' ').replace(/\b(?:was|were|did|take)\b/gi,' ');
  const implicit=referent.test(question)&&!explicit.some(a=>a.type==='reference');
  if(implicit)subject=subject.replace(/\b(?:it|its|this (?:issue|incident|service|project)|that (?:issue|incident|service|project))\b/gi,' ');
  if(prior&&implicit&&!/^\s*(?:what about|how about)\b/i.test(subject))subject='What about '+subject;
  if(JSON.stringify(explicit)!==JSON.stringify(researchAnchors(subject)))return prepareSubject(question,prior,anchors);
  const prepared=prepareSubject(subject,prior,anchors);
  return 'error' in prepared?prepared:{...prepared,question};
}
function explicitSubject(question:string,lookup:string[],anchors:ResearchAnchor[]){
  const generic=new Set(['many','much','long','cause','caused','root','owner','team','state','status','responsible','recorded','reported',
    'it','its','this','that','was','were','did','happen','take','took']);
  const topics=topicalTerms(new Set(lookup),anchors).filter(t=>!generic.has(t)&&!ownerWords.includes(t));
  return {topics,missing:!topics.length&&!anchors.length&&referent.test(question)};
}
export type Focus={facet?:Facet;subjects?:string[]};
export function contextFocus(question:string,anchors:ResearchAnchor[],previous?:string[]):Focus{
  const facet=questionFacet(question);
  const subjects=referent.test(question)&&!anchors.length?explicitSubject(question,previous??[],anchors).topics:undefined;
  return {facet,subjects};
}
export function evidenceFocus(question:string,anchors:ResearchAnchor[],facet?:Facet){
  if(!facet)return followUpFocus(question,anchors);
  const fresh=prepareResearchQuestion(question);
  const topics='error' in fresh?[]:explicitSubject(question,fresh.lookup,anchors).topics;
  return facet==='owner'?['owner',...topics]:topics;
}
type EvidenceMatch={line:number;excerpt:string;terms:number;canQuote?:boolean;competingPassages?:boolean};
export function focusedPassage(name:string,text:string,lookup:Set<string>,anchors:ResearchAnchor[],focus:string[],policy:Focus):EvidenceMatch|undefined{
  if(policy.subjects?.length===0||sensitive(name))return;
  const {facet}=policy;
  const subjects=policy.subjects?new Set(policy.subjects):undefined;
  const fallback=()=>{
    const base=researchPassage(name,text,lookup,anchors,focus,facet==='owner');
    return base&&(!subjects||supportsTopic(base.excerpt,subjects))?base:undefined;
  };
  if(!facet)return fallback();
  const other=(word:string)=>opposedStates.get(word)??word;
  const alternate=facet==='state'&&focus.some(word=>opposedStates.has(word))
    ?{terms:new Set([...lookup].map(other)),focus:focus.map(other)}:undefined;
  const lines=text.split(/\r\n|\r|\n/);
  let best:EvidenceMatch|undefined,prior:string|undefined,competing=false;
  for(const [i,line] of lines.entries()){
    if(!looksRelevant(facet,line)&&!uncertain.test(line)||sensitive(lines.slice(Math.max(0,i-1),i+2).join('\n')))continue;
    const hit=researchPassage(name,line,lookup,anchors,focus,facet==='owner')??
      (alternate?researchPassage(name,line,alternate.terms,anchors,alternate.focus):undefined);
    if(!hit||subjects&&!supportsTopic(hit.excerpt,subjects))continue;
    if(!looksRelevant(facet,hit.excerpt)){
      if(uncertain.test(hit.excerpt))competing=true;
      continue;
    }
    const report=hit.excerpt.trim();
    if(prior!==undefined&&prior!==report||!candidatePassage(facet,hit.excerpt)||line.trim()!==hit.excerpt)competing=true;
    prior=report;
    if(!best||hit.terms>best.terms)best={...hit,line:i+1};
  }
  if(best)return {...best,canQuote:!competing,competingPassages:competing};
  const base=fallback();
  return base&&competing?{...base,canQuote:false,competingPassages:true}:base;
}
const reported={
  owner:/\b(?:owner|maintainer|responsible team)\s*(?:is\s+|was\s+|[:=]\s*)[\p{L}@]|\b(?:owned|maintained) by\s+[\p{L}@]|\b[\p{L}@][\p{L}\p{N}_.-]*\s+(?:owns|maintains)\s+\S/iu,
  state:/\b(?:enabled|disabled|passing|failing|failed|passed|available|unavailable|healthy|unhealthy|allowed|denied|active|inactive)\b/gi,
  quantity:/\b\d+(?:\.\d+)?\s*(?:ms|s|secs?|seconds?|minutes?|hours?|days?|requests?|retries|attempts?|items?|entries|bytes?|[kmg]b|percent)\b|\b\d+(?:\.\d+)?\s*%|\b(?:depth|count|limit|threshold|capacity|retries|attempts|requests|items|entries)\s*(?:is\s+|was\s+|[:=]\s*)\d+(?:\.\d+)?\b/gi,
  cause:/\b(?:root cause\s*[:=]|caused by |because |due to )\s*\S/i
};
const uncertain=/\?|\b(?:may|might|maybe|possibly|probably|could|should|must|would|if|whether|propos\w*|planned|pending|expected|suspect\w*|unknown|unconfirmed|unverified|todo|investigate|hypothesis|not|never|without|cannot|no longer|ruled out)\b|n['’]t\b/i;
function looksRelevant(facet:Facet,text:string){
  if(facet==='quantity'||facet==='state')return !text.matchAll(reported[facet]).next().done;
  return reported[facet].test(text);
}
export function candidatePassage(facet:Facet,text:string){
  if(!text||sensitive(text)||uncertain.test(text)||/[{};]|[.!]\s+\S|(?:^|\s)\/\//.test(text)||text.includes('…'))return false;
  if(facet==='state'||facet==='quantity')return [...text.matchAll(reported[facet])].length===1;
  return [...text.matchAll(new RegExp(reported[facet],'giu'))].length===1;
}
export function differentAccounts(results:Data[]){
  // Matching a query can ignore case. Cited quantities and identifiers cannot
  // (for example, 32 MB and 32 Mb are different reports).
  return new Set(results.filter(r=>r.canQuote).map(r=>r.excerpt.trim())).size>1;
}

const countNouns=new Set(['retries','attempts','requests','items','entries']);
function describesCount(text:string,focus:string[]){
  const nouns=focus.filter(word=>countNouns.has(word));
  if(nouns.length>1)return false;
  const noun=nouns[0]??'count';
  // Only a count directly attached to the subject qualifies. A duration,
  // percentage, rate or a count of a different entity cannot supply this fact.
  const value=normalizeResearch(text);
  if(/\bper\b|\/\s*\w/.test(value))return false;
  const label=new RegExp('\\b'+noun+'(?: count)?\\s*(?:is\\s+|was\\s+|[:=]\\s*)\\d+\\s*[.!]?$');
  const amount=new RegExp('(?:^|\\s)\\d+\\s+'+noun+'\\b');
  return label.test(value)||amount.test(value);
}

function stateEvidence(text:string,focus:string[],topics:string[],anchors:ResearchAnchor[]){
  const value=normalizeResearch(text);
  const state=value.matchAll(reported.state).next().value;
  if(!state)return;
  const requested=focus.filter(word=>opposedStates.has(word));
  const opposite=opposedStates.get(state[0]);
  if(requested.length>1||requested.length===1&&requested[0]!==state[0]&&requested[0]!==opposite)return;
  // The subject has to name the thing in this state, not just occur somewhere
  // in the same line ("billing uses the enabled archive").
  const named=focus.filter(word=>!opposedStates.has(word));
  const subject=named.length?named:topics.filter(word=>!opposedStates.has(word));
  const prefix=value.slice(0,state.index).trim().replace(/[\s:=]+$/,'')
    .replace(/\b(?:is|was|are|were)$/,'').trim().replace(/\b(?:status|state)$/,'').trim();
  const names=subject.length?[subject.join(' ')]:anchors.filter(a=>a.type==='reference'||a.type==='quote').map(a=>a.text);
  if(!names.some(name=>prefix===name||prefix.endsWith(' '+name)))return;
  // Use the opposite only to match the question. Always quote the original.
  return requested.length&&requested[0]===opposite?value.replace(reported.state,requested[0]):value;
}
export function groundedAnswer(question:string,lookup:string[],anchors:ResearchAnchor[],results:Data[],blocked:boolean,
  facet=questionFacet(question),focus=evidenceFocus(question,anchors,facet)){
  const abstain={kind:'abstain' as const,citations:[] as number[]};
  if(!facet||blocked||!results.length||differentAccounts(results)||new Set(results.map(r=>r.projectId)).size!==1)return abstain;
  const {topics,missing}=explicitSubject(question,lookup,anchors);
  if(missing||!topics.length&&!anchors.length)return abstain;
  const claims=new Map<string,{text:string;citations:number[]}>();
  for(const [i,r] of results.entries()){
    if(r.kind==='approved pattern'||r.tier==='fictional'||typeof r.excerpt!=='string')continue;
    const text=r.excerpt.trim();
    if(r.competingPassages||uncertain.test(text))return abstain;
    if(!r.canQuote||!candidatePassage(facet,text)||normalizeResearch(text)===normalizeResearch(r.title))continue;
    const matched=facet==='state'?stateEvidence(text,focus,topics,anchors):text;
    if(!matched)continue;
    const body=researchWords(facet==='owner'?matched.replace(separable,'owner'):matched);
    if(focus.some(t=>!body.has(t)))continue;
    if(facet==='quantity'&&/\b(?:how long|latency|duration|timeout)\b/i.test([question,...focus].join(' '))&&
      !/\b\d+(?:\.\d+)?\s*(?:ms|s|secs?|seconds?|minutes?|hours?|days?)\b/i.test(text))continue;
    if(facet==='quantity'&&/\b(?:how many|count)\b/i.test(question)&&!describesCount(text,focus))continue;
    if(!anchors.length&&!supportsTopic(matched,new Set(topics)))continue;
    // Separately worded reports are left for comparison. An identical copy
    // can be cited but cannot establish an independent confirmation.
    const key=text;
    const same=claims.get(key);
    if(same)same.citations.push(i+1);else claims.set(key,{text,citations:[i+1]});
  }
  if(claims.size!==1)return abstain;
  const [claim]=claims.values();
  return {kind:'passage' as const,...claim};
}
