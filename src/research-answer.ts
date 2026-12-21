import type {Data} from './contracts.ts';
import {prepareQuantity} from './retrieval/quantity.ts';
import {prepareResponsibility} from './retrieval/responsibility.ts';
import {prepareApplicability} from './retrieval/applicability.ts';
import {prepareDefinition} from './retrieval/definition.ts';
import {structuredPassage,type EvidenceMatch} from './retrieval/structured-passage.ts';
import {normalizeResearch,prepareSubject,researchAnchorMatches,researchAnchors,sensitive,type ResearchAnchor} from './retrieval/runtime-rank.ts';
import {absenceQuestion,followUpFocus,relatedPassage,researchPassage,researchWords,supportsContext,supportsTopic,topicalTerms} from './research-evidence.ts';

const ownerQuestion=/\b(?:who|which team|what team|what about|how about)\b[^?\n]{0,100}\b(?:owns?|owned|owners?|ownership|maintain(?:s|ed|er)?)\b|\b(?:who is responsible for|who was responsible for|its owner)\b/i;
const quantityQuestion=/\b(?:how (?:long|many|much)|what (?:was|is|were|are|about)|how about)\b/i;
const measurement=/\b(?:latency|duration|timeout|limit|threshold|capacity|size|p\d{2,3}|budget|count|retries|attempts|depth|rate|requests)\b/i;
const stateQuestion=/^\s*(?:is|was|are|were|did|can|does|has|have|what (?:was|is) the (?:state|status|(?:final )?disposition))\b/i;
const causeQuestion=/^\s*(?:why\b|what (?:caused|made|triggered|led to|was the (?:root )?cause)\b)/i;
const referent=/\b(?:it|its|this (?:issue|incident|service|project)|that (?:issue|incident|service|project))\b/i;
const separable=/\b(?:owner|owners|owns|owned|ownership|maintainer|maintains|maintain|maintained|belongs to|responsible for)\b/gi;
const ownerWords=['owner','owners','owns','owned','ownership','maintainer','maintains','maintain'];
const opposedStates=new Map<string,string>([
  ['enabled','disabled'],['passing','failing'],['passed','failed'],['available','unavailable'],
  ['healthy','unhealthy'],['allowed','denied'],['active','inactive'],['paused','resumed'],['approved','rejected'],
  ['open','closed'],['accepted','declined'],['started','stopped'],['completed','cancelled']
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
  subject=subject.replace(/['’]s\b/gi,'');
  if(questionFacet(question)==='cause')subject=subject.replace(/^\s*what (?:made|triggered|led to)\b/i,'why');
  if(questionFacet(question)==='state')subject=subject.replace(/\b(?:final )?disposition of\b/i,'status of');
  if(questionFacet(question)==='quantity'){
    subject=subject.replace(/\bhow (?:long|many|much)\b/gi,' ').replace(/\b(?:was|were|did|take)\b/gi,' ');
    if(/\bhow long\b/i.test(question))subject=subject.replace(/\blast\s*\??$/i,'');
  }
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
export type Focus={facet?:Facet;subjects?:string[];unresolvedChoice?:true};
type PreviousSubject=Focus&{words:string[];anchors:ResearchAnchor[]};

// In a standalone “Which <subject> <verb> its <object>?” lookup, the
// possessive can refer to the subject of this clause. Require a short,
// uninterrupted subject and a singular present-tense predicate. This only
// enables ordinary passage search, never pronoun substitution or a claim.
function localPossessive(question:string){
  const clause=/^[ \t]*(?:which|what)[ \t]+([a-z]+(?:[ \t]+[a-z]+)?)[ \t]+([a-z]{2,}s)[ \t]+its[ \t]+([a-z]+)\b/i.exec(question);
  if(!clause||/[\r\n.,;:!]|\?\s*\S/.test(question)||referent.test(question.replace(/\bits\b/i,'')))return false;
  if(/\b(?:they|them|their|theirs|themselves|she|her|hers|he|him|his|those|these|former|latter)\b/i.test(question)||
     /\b(?:what|which|why|where|who|whose|how)\b/i.test(question.slice(clause[0].length)))return false;
  const [,subject,verb,object]=clause;
  if(/^(?:was|does)$/i.test(verb)||/\b(?:one|ones|another|either|neither|other|they|itself|whose|was|were|may|might)\b/i.test(subject))return false;
  const terms=researchWords(subject+' '+object);
  return topicalTerms(terms,[]).length===terms.size;
}

export function contextFocus(question:string,anchors:ResearchAnchor[],previous?:PreviousSubject):Focus{
  const facet=questionFacet(question);
  const identifies=(a:ResearchAnchor)=>a.type==='reference'||a.type==='quote';
  if(researchAnchors(question).some(identifies))return {facet};
  if(!previous&&!facet&&localPossessive(question)&&!answerRestriction(question,anchors))return {facet,unresolvedChoice:true};
  if(!referent.test(question)){
    if(!previous||!facet||!/^\s*(?:and\s+)?(?:what|how) about\b/i.test(question)||anchors.some(identifies))return {facet};
    const newTerms=evidenceFocus(question,anchors,facet);
    if(newTerms.some(word=>word!=='owner'&&!measurement.test(word)&&!opposedStates.has(word)))return {facet};
  }
  // A question asking which entity has a property supplies search terms,
  // but does not name the answer. Never turn those terms into an identity.
  if(previous?.unresolvedChoice)return {facet,subjects:[]};
  // A clock or environment constrains a subject but cannot stand in for one.
  // Strip the old predicate when changing facets ("is it enabled?" → "who owns it?").
  const prior=previous?.subjects??explicitSubject(question,previous?.words??[],previous?.anchors??[]).topics;
  const subjects=prior.filter(word=>!opposedStates.has(word)&&!measurement.test(word)&&!['now','currently','latest','today'].includes(word));
  if(!subjects.length&&anchors.some(identifies))return {facet};
  return {facet,subjects};
}
export function evidenceFocus(question:string,anchors:ResearchAnchor[],facet?:Facet,subjects:string[]=[]){
  if(!facet)return followUpFocus(question,anchors);
  const fresh=prepareResearchQuestion(question);
  const topics='error' in fresh?[]:explicitSubject(question,fresh.lookup,anchors).topics;
  return [...new Set([...(facet==='owner'?['owner']:[]),...subjects,...topics])];
}
export type Reader={subject:string;read:(text:string)=>'supported'|'ambiguous'|undefined};

// A managed turn can require a specific relation. Do not let an unrelated
// reader or a bag of topical terms stand in for an unsupported question.
export function privateReader(question:string,policy:Focus,required?:'owner'|'quantity'):Reader|undefined{
  if(policy.subjects||referent.test(question)||/[\r\n]|\?\s*\S/.test(question))return;
  const reader=required==='owner'?prepareResponsibility(question):required==='quantity'?prepareQuantity(question):
    prepareResponsibility(question)??prepareQuantity(question)??prepareApplicability(question)??
    (questionFacet(question)?undefined:prepareDefinition(question));
  if(!reader)return;
  // Ignore a list marker for matching only. Rechecking a returned passage
  // must use the same rule and the citation keeps the original characters.
  return {subject:reader.subject,read:text=>reader.read(text.replace(/^[-*•]\s+/u,''))};
}

// Consider complete sentences only. A second sentence can qualify or retract
// the first even without repeating the subject. Never borrow a missing name,
// unit or context from surrounding prose, or cut at a decimal or abbreviation.
const dependent=/\b(?:it|its|this|that|these|those|they|their|former|latter|instead|however|but|except|unless|only|no|neither|nor|draft|example|above|below|earlier|later|previous\w*|historical\w*|obsolete|outdated|superseded|retracted|withdrawn|incorrect|wrong|false|untrue|inaccurate|disputed|correct\w*|updated?|changed?|revised?|replaced?|reassign\w*|revok\w*|revocation\w*|expir\w*|rescind\w*|void\w*|cancel\w*|withdraw\w*|terminat\w*|suspend\w*|supersed\w*|assignment|decision|statement|claim|invalid\w*|production|staging|sandbox|development)\b/i;
function independentContext(sentence:string,subject:string){
  // Keep unattributed fragments such as “As of Friday.” with the claim.
  if(!/^(?:The )?[\p{L}_-]+(?: [\p{L}_-]+){0,4} (?:is|was|are|were|has|have|had|[\p{L}]+ed)\b/u.test(sentence))return false;
  return !researchAnchorMatches({type:'quote',text:subject},sentence)&&!researchAnchors(sentence).length&&
    !dependent.test(sentence)&&!/[\d:=]|\b(?:own\w*|maintain\w*|approver|on-call|responsible|escalation|definition|scope|value|limit|count)\b/i.test(sentence);
}
function readLine(reader:Reader,line:string,anchors:ResearchAnchor[]){
  if(line.length>2048||!line.includes('. '))return;
  const sentences=line.split(/(?<=\.)\s+(?=\p{Lu})/u);
  if(sentences.length<2||sentences.length>8||sentences.some(s=>s.length>320))return;
  let report:string|undefined;
  let unsafe=false;
  for(const sentence of sentences){
    const claim=reader.read(sentence);
    if(claim==='supported'&&supportsContext(anchors,sentence,[])){
      if(report&&report!==sentence)unsafe=true;
      report=sentence;
    }else if(claim||!independentContext(sentence,reader.subject))unsafe=true;
    if(!safeSentence(sentence)||/\b(?:[A-Z]|Mr|Ms|Mrs|Dr|Prof|etc|vs)\.$|\.\.$/.test(sentence))unsafe=true;
  }
  if(report)return unsafe?{report:line,claim:'ambiguous' as const}:{report,claim:'supported' as const};
}

export function focusedPassage(name:string,text:string,lookup:Set<string>,anchors:ResearchAnchor[],focus:string[],policy:Focus,reader?:Reader):EvidenceMatch|undefined{
  if(policy.subjects?.length===0||sensitive(name))return;
  const {facet}=policy;
  const describesSubject=(text:string)=>{
    if(!policy.subjects)return true;
    const words=researchWords(text);
    return policy.subjects.every(term=>words.has(term));
  };
  const lines=text.split(/\r\n|\r|\n/);
  const search=()=>{
    const base=researchPassage(name,text,lookup,anchors,focus,facet==='owner');
    if(base){
      const source=lines[base.line-1].trim();
      if(!describesSubject(base.excerpt)||!supportsContext(anchors,source,[name]))return;
      if(source===base.excerpt)return base;
      // Ranking can return a window inside a longer line. Keep this visible
      // as a search hit, but mark omissions for both the user and shortlist.
      // Goal span offsets use researchPassage directly and remain exact.
      const left=source.startsWith(base.excerpt)?'':'…';
      const right=left&&source.endsWith(base.excerpt)?'':'…';
      const body=right?base.excerpt.slice(0,320-left.length-right.length):base.excerpt.slice(-319);
      if(!describesSubject(body)||!supportsContext(anchors,body,[name]))return;
      return {...base,excerpt:left+body.toWellFormed()+right};
    }
    if(anchors.length||policy.subjects)return;
    return relatedPassage(text,focus.length?focus:topicalTerms(lookup,anchors));
  };
  const fallback=()=>{
    const hit=search();
    // A qualified passage from a different service should not veto a
    // directly named fact. Preserve uncertain remarks about this subject.
    if(hit&&reader&&uncertain.test(hit.excerpt)&&
      !researchAnchorMatches({type:'quote',text:reader.subject},hit.excerpt))return;
    return hit;
  };
  const contextualize=(hit?:EvidenceMatch)=>structuredPassage(text,lines,lookup,anchors,focus,
    {ownership:facet==='owner',describesSubject,uncertain},hit);
  if(!facet&&!reader)return contextualize(fallback());
  const topics=focus.filter(word=>word!=='owner');
  const identity=anchors.filter(a=>a.type==='reference'||a.type==='quote');
  const needsIdentity=!topics.some(word=>!opposedStates.has(word));
  let best:EvidenceMatch|undefined,qualified:EvidenceMatch|undefined,prior:string|undefined,competing=false;
  for(const [i,line] of lines.entries()){
    let report=line.trim();
    if(!report)continue;
    let claim:'supported'|'ambiguous'|undefined;
    if(reader){
      // The same words can describe the opposite relationship. Once a reader
      // recognizes the question, topical overlap can only offer a search hit.
      if(!supportsContext(anchors,report,[]))continue;
      const selected=readLine(reader,report,anchors);
      if(selected)({report,claim}=selected);
      else claim=report.length<=320?reader.read(report):undefined;
      if(!claim&&report.length>320&&
        supportsTopic(report,new Set(topicalTerms(lookup,anchors))))claim='ambiguous';
      if(!claim)continue;
      if(!safeSentence(report))claim='ambiguous';
    }else if(facet){
      if(!looksRelevant(facet,line)&&!uncertain.test(line)||!describesSubject(report)||!supportsContext(anchors,report,[name]))continue;
      if(needsIdentity&&(!identity.length||!identity.every(anchor=>researchAnchorMatches(anchor,report))))continue;
      if(!matchesFocus(facet,report,focus))continue;
      if(!candidatePassage(facet,report)||report.length>320)claim='ambiguous';
      else if(boundClaim(facet,report,focus,anchors))claim='supported';
    }
    if(!claim||sensitive(lines.slice(Math.max(0,i-1),i+2).join('\n')))continue;
    if(claim==='ambiguous'){
      competing=true;
      // A qualified inflection may have no exact fallback hit. Keep its
      // presence visible even when the full sentence exceeds the quote limit.
      const excerpt=report.length>320?report.slice(0,319).toWellFormed()+'…':report;
      qualified??={excerpt,line:i+1,terms:0,canQuote:false,competingPassages:true};
      continue;
    }
    if(prior!==undefined&&prior!==report)competing=true;
    prior=report;
    const body=researchWords(report);
    const terms=[...lookup].filter(term=>body.has(term)).length;
    if(!best||terms>best.terms)best={excerpt:report,terms,line:i+1};
  }
  if(best)return contextualize({...best,canQuote:!competing,competingPassages:competing});
  return contextualize(qualified??fallback());
}
const reported={
  owner:/\b(?:owner|maintainer|responsible team)\s*(?:is\s+|was\s+|[:=]\s*)[\p{L}@]|\b(?:(?:owned|maintained) by|belongs to|responsible for)\s+[\p{L}@]|\b[\p{L}@][\p{L}\p{N}_.-]*\s+(?:owns|maintains)\s+\S/iu,
  state:/\b(?:enabled|disabled|passing|failing|failed|passed|available|unavailable|healthy|unhealthy|allowed|denied|active|inactive|paused|resumed|approved|rejected|open|closed|accepted|declined|started|stopped|completed|cancelled|withdrawn|restored|drained|suspended)\b/gi,
  quantity:/\b\d+(?:\.\d+)?\s*(?:ms|milliseconds?|s|secs?|seconds?|mins?|minutes?|hrs?|hours?|days?|requests?|retries|attempts?|items?|entries|events?|messages?|records?|errors?|connections?|jobs?|files?|rows?|bytes?|[kmgt]i?b|percent)\b|\b\d+(?:\.\d+)?\s*%|\b(?:depth|count|limit|threshold|capacity|retries|attempts|requests|items|entries)\s*(?:is\s+|was\s+|[:=]\s*)\d+(?:\.\d+)?\b/gi,
  cause:/\b(?:root cause\s*[:=]|caused by |because |due to |caused |triggered |led to |resulted in |attributed to )\s*\S/i
};
const uncertain=/\?|\b(?:may|might|maybe|possibly|probably|could|should|must|would|if|whether|propos\w*|planned|pending|expected|suspect\w*|unknown|unconfirmed|unverified|todo|investigate|hypothesis|not|never|without|cannot|no longer|ruled out)\b|n['’]t\b/i;
function looksRelevant(facet:Facet,text:string){
  if(facet==='quantity'||facet==='state')return !text.matchAll(reported[facet]).next().done;
  return reported[facet].test(text);
}
function safeSentence(text:string){
  return !!text&&!sensitive(text)&&!uncertain.test(text)&&!/[{};]|[.!]\s+\S|(?:^|\s)\/\/|…/.test(text);
}
export function candidatePassage(facet:Facet,text:string){
  if(!safeSentence(text))return false;
  if(facet==='state'||facet==='quantity')return [...text.matchAll(reported[facet])].length===1;
  return [...text.matchAll(new RegExp(reported[facet],'giu'))].length===1;
}
export function differentAccounts(results:Data[]){
  // Matching a query can ignore case. Cited quantities and identifiers cannot
  // (for example, 32 MB and 32 Mb are different reports).
  // A structured row is reviewable evidence even when it cannot be quoted
  // as a direct answer. Do not resolve a disagreement by ignoring that row.
  return new Set(results.filter(r=>r.canQuote||/[\r\n]/.test(r.excerpt)).map(r=>r.excerpt.trim())).size>1;
}

const countNouns=new Set(['retries','attempts','requests','items','entries','events','messages','records','errors','connections','jobs','files','rows']);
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

// Normalize only grammatical variants of event verbs. Keep names, identifiers,
// numeric units and the excerpt itself untouched.
const actions=new Map<string,string>();
for(const group of ['fail failed fails','rise rose rises','increase increased increases','drop dropped drops',
  'stop stopped stops','stall stalled stalls','reject rejected rejects','crash crashed crashes',
  'block blocked blocks','start started starts','break broke breaks','expire expired expires',
  'delay delayed delays','freeze froze freezes','decrease decreased decreases','restart restarted restarts',
  'retry retried retries','run ran runs','time timed times','hang hung hangs','return returned returns']){
  const [root,...forms]=group.split(' ');
  for(const form of forms)actions.set(form,root);
}
function matchesFocus(facet:Facet,text:string,focus:string[]){
  const body=researchWords(facet==='owner'?text.replace(separable,'owner'):text);
  if(facet==='state'&&(body.has('paused')||body.has('suspended'))){
    body.add('paused');body.add('suspended');
  }
  const inflected=facet==='cause'||facet==='quantity';
  if(inflected)for(const word of body)body.add(actions.get(word)??word);
  return focus.every(word=>body.has(word)||inflected&&body.has(actions.get(word)??word)||
    facet==='state'&&body.has(opposedStates.get(word)??word));
}
function boundClaim(facet:Facet,text:string,focus:string[],anchors:ResearchAnchor[]){
  if(facet==='state')return !!stateEvidence(text,focus,anchors);
  const value=normalizeResearch(text);
  if(facet==='quantity'){
    // Legacy and follow-up searches can still display unbound numbers.
    // Do not treat the time spent changing a limit as the limit itself.
    if(/\b(?:while|whereas|although|but|because|instead|rather|after|before|until|during which)\b/.test(value))return false;
    if(focus.some(word=>/^(?:limit|threshold|rate|capacity|budget|depth|size|latency|timeout|duration)$/.test(word))){
      if(!/\b(?:limit|threshold|rate|capacity|budget|depth|size|latency|timeout|duration)(?: (?:for|of) [\p{L}\p{N}_. -]+?)?\s*(?:is\s+|was\s+|[:=]\s*|measured (?:at )?)?\d+(?:\.\d+)?(?:\s*%|\s*[\p{L}]+)?[.!]?$/u.test(value))return false;
      if(focus.includes('rate')&&!/\d\s*(?:%|percent\b)/.test(value))return false;
    }
    return true;
  }
  // For "A caused B" only B is the effect. "A owns B" cannot
  // establish who owns A. Keep an anchor supplied only by the title.
  const direction=facet==='cause'
    ?/\b(caused by|due to|because|attributed to|root cause\s*[:=]|caused|triggered|led to|resulted in)\s*/.exec(value)
    :/\b(owned by|maintained by|belongs to|owner|maintainer|responsible team|owns|maintains|responsible for)\b/.exec(value);
  if(!direction)return false;
  const after=['caused','triggered','led to','resulted in','owns','maintains','responsible for'].includes(direction[1]);
  const part=after?value.slice(direction.index+direction[0].length):value.slice(0,direction.index);
  const terms=facet==='owner'?focus.filter(term=>term!=='owner'):focus;
  if(!matchesFocus(facet,part,terms))return false;
  if(facet==='cause'){
    // “X reported that Y failed because …” cannot explain a failure of X.
    // Require the subject and action to cover the effect, not just appear
    // somewhere on that side of the causal connector.
    const actor=part.replace(/['’]s\b/g,'');
    const effect=topicalTerms(researchWords(actor),anchors).filter(t=>!['was','were','had','due','root','cause'].includes(t));
    const requested=new Set(terms.map(t=>actions.get(t)??t));
    if(effect.some(word=>!requested.has(actions.get(word)??word)))return false;
    const cause=after?value.slice(0,direction.index):value.slice(direction.index+direction[0].length);
    if(!/\p{L}/u.test(cause)||/\b(?:speculat\w*|unlikely|possible|potential|unproven|unresolved|unclear|undetermined)\b/.test(cause))return false;
  }
  return anchors.every(anchor=>!['reference','quote'].includes(anchor.type)||
    !researchAnchorMatches(anchor,value)||researchAnchorMatches(anchor,part));
}

function stateEvidence(text:string,focus:string[],anchors:ResearchAnchor[]){
  const value=normalizeResearch(text);
  const state=value.matchAll(reported.state).next().value;
  if(!state)return;
  const canonical=(word:string)=>word==='suspended'?'paused':word;
  const requested=focus.filter(word=>opposedStates.has(canonical(word))||word===state[0]);
  const observed=canonical(state[0]),opposite=opposedStates.get(observed);
  if(requested.length>1||requested.length===1&&canonical(requested[0])!==observed&&canonical(requested[0])!==opposite)return;
  // The subject has to name the thing in this state, not just occur somewhere
  // in the same line ("billing uses the enabled archive").
  const subject=focus.filter(word=>!requested.includes(word));
  let prefix=value.slice(0,state.index).trim().replace(/[\s:=]+$/,'')
    .replace(/\b(?:is|was|are|were|remains?|has been|have been|had been)$/,'').trim().replace(/\b(?:status|state)$/,'').trim();
  prefix=prefix.replace(/['’]s\b/g,'');
  for(const anchor of anchors)if(anchor.type==='environment')
    prefix=prefix.replace(new RegExp('\\b(?:(?:in|on|against|within) (?:the )?)?'+anchor.text+'\\b','g'),'');
  prefix=prefix.replace(/\s+/g,' ').trim();
  const identities=anchors.filter(a=>a.type==='reference'||a.type==='quote');
  if(subject.length){
    // An explicit issue key can sit on either side of the named subject.
    // Remove only that exact key, never an arbitrary leading service name.
    for(const anchor of identities){
      if(researchAnchorMatches(anchor,value)&&!researchAnchorMatches(anchor,prefix))return;
      if(researchAnchorMatches(anchor,prefix))prefix=prefix.replace(anchor.text,' ').replace(/\s+/g,' ').trim();
    }
    prefix=prefix.replace(/^[: -]+|[: -]+$/g,'').trim();
  }
  const names=subject.length?[subject.join(' ')]:identities.map(a=>a.text);
  if(!names.some(name=>prefix===name||prefix==='the '+name))return;
  return true;
}
export function groundedAnswer(question:string,lookup:string[],anchors:ResearchAnchor[],results:Data[],blocked:boolean,
  facet=questionFacet(question),focus=evidenceFocus(question,anchors,facet),reader?:Reader){
  const abstain={kind:'abstain' as const,citations:[] as number[]};
  if(!facet&&!reader||blocked||!results.length||differentAccounts(results)||new Set(results.map(r=>r.projectId)).size!==1)return abstain;
  const {topics,missing}=explicitSubject(question,lookup,anchors);
  if(missing||!topics.length&&!anchors.length)return abstain;
  const claims=new Map<string,{text:string;citations:number[]}>();
  for(const [i,r] of results.entries()){
    if(r.kind==='approved pattern'||r.tier==='fictional'||typeof r.excerpt!=='string')continue;
    const text=r.excerpt.trim();
    if(r.competingPassages||uncertain.test(text))return abstain;
    if(r.tier==='context'&&r.coverage!=='complete')return abstain;
    if(!r.canQuote||normalizeResearch(text)===normalizeResearch(r.title))continue;
    if(reader){
      if(!safeSentence(text)||!supportsContext(anchors,text,[])||reader.read(text)!=='supported')continue;
    }else{
      if(!facet||!candidatePassage(facet,text)||!matchesFocus(facet,text,focus)||!boundClaim(facet,text,focus,anchors))continue;
      if(facet==='quantity'&&/\b(?:how long|latency|duration|timeout)\b/i.test([question,...focus].join(' '))&&
        !/\b\d+(?:\.\d+)?\s*(?:ms|milliseconds?|s|secs?|seconds?|mins?|minutes?|hrs?|hours?|days?)\b/i.test(text))continue;
      if(facet==='quantity'&&/\b(?:how many|count)\b/i.test(question)&&!describesCount(text,focus))continue;
      if(!anchors.some(a=>a.type==='reference'||a.type==='quote')&&
        !focus.some(word=>word!=='owner'&&!opposedStates.has(word)&&!measurement.test(word))&&
        (facet==='owner'||facet==='state'||facet==='cause'))continue;
    }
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
