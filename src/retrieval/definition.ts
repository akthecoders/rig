import {normalizeResearch} from './runtime-rank.ts';

// A term must be the subject of an explicit definition. Its presence in
// another term's explanation, a heading or a general description is insufficient.
const direct=/^(.+?) (means|refers to|is defined as|stands for) (.+)$/i;
const relation=/\b(?:means?|meant|meanings?|refer(?:s|red)? to|(?:re)?defin(?:e[ds]?|itions?)|(?:stands?|stood) for)\b/;
const disputed=/\b(?:ambiguous|ambiguity|conflict\w*|contradict\w*|redefined|out of date|no longer|(?:other|different|alternate|possible|multiple|several|two) (?:meanings?|definitions?))\b/;
const qualified=/\b(?:formerly|previously|historically|originally|once|usually|often|sometimes|typically|generally|also|alternatively|possibly|likely|perhaps|apparently|may|might|could|can|would|should|will|must|if|unless|except|instead|but|or|not|no|never|only|neither|nor|cannot|without|draft|propos\w*|pending|planned|expected|unknown|unspecified|undefined|unconfirmed|unverified|uncertain|deprecated|obsolete|outdated|tbd|todo|nobody|nothing|hypothes\w*|suggest\w*|disput\w*|unclear|unresolved|unavailable|missing|withdrawn|retracted|superseded|incorrect|invalid|unassigned)\b|n't\b/;
const generic=/^(?:it|this|that|these|those|they|term|name|word|phrase|abbreviation|acronym|code|issue|incident|project|system|service|status|state|definition)$/;
const clean=(text:string)=>text.replace(/^(?:a|an|the) /i,'').replace(/^(?:"([^"]+)"|“([^”]+)”)$/,'$1$2');
const compact=(text:string)=>text.normalize('NFC').replace(/\s+/gu,' ').trim();
// Allow sentence capitalization of ordinary words, but never fold units,
// acronyms, camel case, digits or punctuation into another identifier.
const prose=/^\p{L}\p{Ll}{3,}(?: \p{Ll}+)*$/u;
const sameTerm=(a:string,b:string)=>a===b||prose.test(a)&&prose.test(b)&&a.toLowerCase()===b.toLowerCase();

// "Stands for" can also express a preference. Require an actual expansion.
function expands(subject:string,meaning:string){
  const words=meaning.split(/[ -]+/);
  const initials=(tokens:string[])=>tokens.map(word=>word[0]).join('');
  return subject.length>=2&&(initials(words)===subject||
    initials(words.filter(word=>!['of','for','and','the','to'].includes(word)))===subject);
}

type Support='supported'|'ambiguous'|undefined;
export function prepareDefinition(question:string):{subject:string;read:(text:string)=>Support}|undefined{
  const q=compact(question).replace(/\?$/,'').trim();
  const explicit=/^what does (.+) (mean|stand for)$/i.exec(q);
  const raw=explicit?.[1]??/^(?:what is (?:the definition of )?|define )(.+)$/i.exec(q)?.[1];
  if(!raw)return;
  const term=clean(raw),subject=normalizeResearch(term);
  if(!/^[\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*(?: [\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*){0,5}$/u.test(subject)||
    !/\p{L}/u.test(subject)||generic.test(subject)||qualified.test(subject)||
    /\b(?:and|it|its|this|that|they|which|who|what|where|when|why|how|is|are|was|were)\b/.test(subject))return;
  const expansion=explicit?.[2].toLowerCase()==='stand for';
  const mention=new RegExp('(?:^|[^\\p{L}\\p{M}\\p{N}_-])'+subject+'(?![\\p{L}\\p{M}\\p{N}_-])','u');
  const attached=new RegExp('^(?:(?:the|an?) )?["“]?'+subject+'["”]?(?: *[:=]| (?:is|was|means?|meant|refers?|stands?|definition)\\b)','u');
  return {subject,read:text=>{
    const sentence=compact(text).replace(/\.$/,'');
    const line=normalizeResearch(sentence).replace(/’/g,"'");
    if(!line.includes(subject)||!mention.test(line))return;
    const claim=direct.exec(sentence);
    if(!claim||!sameTerm(clean(claim[1]),term)){
      // Do not let a proposed, superseded or disputed definition disappear
      // when there is also a clean statement in the same saved record.
      if(attached.test(line)||qualified.test(line)||disputed.test(line)||
        relation.test(line)&&clean(line).startsWith(subject+' '))return 'ambiguous';
      return;
    }
    const verb=claim[2].toLowerCase(),meaning=normalizeResearch(claim[3]).replace(/’/g,"'");
    if(expansion&&verb!=='stands for'||verb==='stands for'&&!expands(subject,meaning))return 'ambiguous';
    if(qualified.test(meaning)||disputed.test(meaning)||relation.test(meaning)||clean(meaning)===subject||
      !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} '_-]*$/u.test(meaning)||!/\p{L}/u.test(meaning)||
      /^(?:it|this|that|none|something|anything)$|\b(?:ignore|disregard|pretend|guess)\b|\b(?:a|an|the|and|of|with|to|for|by|from|in|as|is|are)$/.test(meaning))return 'ambiguous';
    return 'supported';
  }};
}
