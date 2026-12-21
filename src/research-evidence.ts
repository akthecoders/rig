import {normalizeResearch,prepareSubject,researchAnchorMatches,researchAnchors,researchPassage as rankPassage,sensitive,
  type ResearchAnchor} from './retrieval/runtime-rank.ts';

const environments=/\b(?:production|staging|sandbox|development)\b/g;
export const absenceQuestion=/\b(?:absen(?:t|ce)|no|none|never|without)\b/i;
// Modal and search instructions do not identify the thing being investigated.
// Exact quotations are handled separately as anchors, even for these words.
const qualifiers=new Set(('a an and are as at be been being by can could did do does during else for from give have has how i in into is it its '+
  'me my of on or our please search show tell that the their them there these this those to us we what when where which who why will with would you '+
  'about find check inspect review verify ensure whether must shall should needs need required requirement requirements expected criteria '+
  'able ability successfully after before then '+
  'no not none never without absent absence').split(' '));
const words=/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu;
const modal='(?:must|shall|should|needs? to|is required to)';
const preamble=new RegExp('\\b(?:system|application|product|platform|users?)\\s+(?='+modal+'\\b)','giu');
const action=new RegExp('\\b'+modal+'\\s+(?:be able to|support|provide support for|provide the ability to|allow users? to)\\b','giu');
const quantity=/^(?:\d+|ms|secs?|seconds?|minutes?|hours?|kb|mb|gb|bytes?)$/u;
export const researchWords=(text:string)=>new Set(normalizeResearch(text).match(words)??[]);
export function criterionWords(query:string){
  // “The system must support …” adds no evidence about the remaining subject.
  return researchWords(query.replace(preamble,'').replace(action,''));
}

function family(anchor:ResearchAnchor){
  if(anchor.type!=='reference')return anchor.type;
  return anchor.text.includes('@')?'email':anchor.text.replace(/-\d+[a-z]?$/,'');
}

// A title or work-item reference may supply missing context. An explicit,
// competing context inside the cited passage takes precedence over that label.
export function supportsContext(anchors:ResearchAnchor[],excerpt:string,labels:string[]){
  if(!anchors.length)return true;
  const actual=researchAnchors(excerpt);
  for(const [environment] of normalizeResearch(excerpt).matchAll(environments))actual.push({type:'environment',text:environment});
  return anchors.every(anchor=>{
    if(anchor.type!=='quote'){
      const competing=actual.some(other=>family(other)===family(anchor)&&!anchors.some(request=>
        request.type===other.type&&request.text===other.text));
      if(competing)return false;
    }
    return researchAnchorMatches(anchor,excerpt)||labels.some(label=>researchAnchorMatches(anchor,label));
  });
}

export function topicalTerms(lookup:Set<string>,anchors:ResearchAnchor[]){
  const anchorWords=new Set(anchors.flatMap(a=>normalizeResearch(a.text).match(words)??[]));
  return [...lookup].filter(word=>!anchorWords.has(word)&&!qualifiers.has(word));
}

// Follow-ups can inherit eight search terms. Require evidence for the newly
// requested subject even if an old heading and old terms score highly.
export function followUpFocus(question:string,anchors:ResearchAnchor[]){
  const fresh=prepareSubject(question);
  if('error' in fresh)return [];
  return topicalTerms(new Set(fresh.lookup),anchors);
}

export function supportsTopic(excerpt:string,topics:Set<string>){
  if(!topics.size)return true;
  const found=[...researchWords(excerpt)].filter(word=>topics.has(word));
  if(found.length<Math.min(topics.size,Math.max(2,Math.ceil(topics.size/2))))return false;
  // A shared duration or count can occur in unrelated observations.
  return found.some(word=>!quantity.test(word))||[...topics].every(word=>quantity.test(word));
}

// These word families are only for finding review candidates. They must
// never authorize a quote. Keep one literal word and two distinct concepts.
const related=new Map<string,string>();
for(const group of [
  'outage downtime unavailable offline', 'pause paused suspended suspension',
  'failure failed fail failing', 'retention retained retain keeps kept',
  'crash crashed crashes', 'rollout rolled roll', 'restart restarted',
  'retry retries retried', 'deployment deployed deploy', 'delay delayed delays',
  'affected impacted affect impact', 'restriction restricted restrict ban banned',
  'threshold maximum limit capped cap', 'discard dropped discarded drop',
  'permission permitted allow allowed', 'ownership owned owns owner'
]){
  const [root,...forms]=group.split(' ');
  for(const form of forms)related.set(form,root);
}

// A nearby pair of content words can make a paraphrase useful to inspect.
// These weak matches have no authority to answer, cannot supply an explicit
// anchor, and sort below literal matches. Never bridge two lines or quote a
// cropped fragment out of a longer sentence.
export function relatedPassage(text:string,terms:string[]){
  const salient=(word:string)=>/^[a-z]{4,}$/.test(word)&&!qualifiers.has(word)&&
    !/^(?:owner|team|state|status|many|much|long|cause|caused|were|reported|recorded)$/.test(word);
  const topics=terms.filter(salient);
  if(topics.length<2)return;
  const root=(word:string)=>related.get(word)??(word.endsWith('ies')&&word.length>5?word.slice(0,-3)+'y':
    word.length>4&&/[^siu]s$/.test(word)?word.slice(0,-1):word);
  const stems=new Set(topics.map(root));
  if(stems.size<2)return;
  const lines=text.split(/\r\n|\r|\n/);
  for(const [i,line] of lines.entries()){
    if(line.length>320||!line.trim())continue;
    const tokens=normalizeResearch(line).match(words)??[];
    const nearby=new Map<string,number>();
    for(const [j,word] of tokens.entries()){
      const concept=root(word);
      if(!stems.has(concept))continue;
      for(const [prior,at] of nearby){
        if(prior!==concept&&j-at<=5&&(topics.includes(tokens[at])||topics.includes(word))&&
          !sensitive(lines.slice(Math.max(0,i-1),i+2).join('\n')))
          return {line:i+1,excerpt:line.trim(),terms:0,canQuote:false};
      }
      nearby.set(concept,j);
    }
  }
}

export function ownershipTerms(text:string){
  return text.replace(/\b(?:owners?|owns|owned|ownership|maintainer|maintains|maintain)\b/gi,'owner');
}

export function researchPassage(name:string,text:string,lookup:Set<string>,anchors:ResearchAnchor[]=[],focus:string[]=[],ownership=false){
  if(sensitive(name))return;
  const explicit=new Set(anchors.flatMap(a=>[...researchWords(a.text)]));
  const contentTerms=new Set(topicalTerms(new Set(focus.length?focus:lookup),anchors));
  if(!contentTerms.size&&!anchors.length)return;
  const scoring=new Set([...topicalTerms(lookup,anchors),...explicit]);
  if(ownership)for(const word of ['owner','owners','owns','owned','ownership','maintainer','maintains','maintain'])scoring.add(word);
  const remaining=anchors.filter(anchor=>!researchAnchorMatches(anchor,name));
  // A name may supply an incident or environment. It cannot add topical
  // points to an incidental body word or outrank a more specific excerpt.
  const first=rankPassage('',text,scoring,remaining);
  if(!first)return;
  const labels=[name];
  function eligible(excerpt:string){
    return supportsContext(anchors,excerpt,labels)&&(contentTerms.size?supportsTopic(ownership?ownershipTerms(excerpt):excerpt,contentTerms):
      anchors.some(anchor=>researchAnchorMatches(anchor,excerpt)));
  }
  if(eligible(first.excerpt))return first;

  // The best raw score can describe a different subject. Find an eligible
  // alternate without allowing a sensitive neighboring line into the excerpt.
  const lines=text.split(/\r\n|\r|\n/);
  let best:typeof first|undefined;
  for(const [index,line] of lines.entries()){
    if(!line.trim()||!eligible(line)||sensitive(lines.slice(Math.max(0,index-1),index+2).join('\n')))continue;
    const match=rankPassage('',line,scoring,remaining);
    if(match&&eligible(match.excerpt)&&(!best||match.terms>best.terms))best={...match,line:index+1};
  }
  return best;
}
