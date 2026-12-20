// Offline candidate. The caller supplies only passages visible for this request.
export type Passage={id:string;text:string;tool:string;at?:number;allowed?:boolean;team?:string};

const stop=new Set(`a an the and or but for to of from by with without at in is it its they this that these those their them such as
  am are was were be been being have has had i me my we us our you your do does did can could would should will may might
  please tell show give find search look get pull fetch identify exactly exact actual actually specifically available
  which what when where who whom whose why how whether about after before between during since until now currently current latest
  many much long large far old first last both each any some record records documented`.split(/\s+/));
const identifier=/(?<![\p{L}\p{N}])(?:[\p{L}\p{N}_.+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}|[\p{L}][\p{L}\p{N}]{1,15}[-#]\d+[a-z]?)(?![\p{L}\p{N}])/giu;
const negative=/\b(?:no|not|never|neither|none|missing|unavailable|unrecorded|unknown|unconfirmed|excluded|declined|denied|rejected|outside (?:the|this)|without)\b/i;
const qualified=/\b(?:only|except|archived|retired|superseded|outdated|withdrawn)\b/i;
const tentative=/\b(?:request(?:ed|s)?|propos(?:e|ed|es|al)|plan(?:ned|s)?|pending|seeks?|tentative|would|might|not yet)\b/i;
const asksTentative=/\b(?:request\w*|propos\w*|plan\w*|intend\w*|pending|expected)\b/i;
const asksNegative=/\b(?:no|not|never|missing|outside|exclude\w*|declin\w*|reject\w*|unsupported|unavailable)\b/i;
const supersedes=/\b(?:revis(?:ed|es)|replac(?:ed|es)|supersed(?:ed|es)|updated|now required|now uses|now sets)\b/i;
const timeStamp=/\b(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s?(?:am|pm|utc|z))?\b/i;
const role=/\b(?:contact|owner|owns?|maintain\w*|responsibl\w*|sign\w*|review\w*|custodian|assigned|approv\w*|operator|author|lead|manag\w*)\b/i;
const outcomes=[
  [/\b(?:pass(?:ed|ing)?|success(?:ful|fully)?)\b/i,/\b(?:pass(?:ed|es|ing)?|successful(?:ly)?|green|met (?:the )?(?:criteria|requirements|threshold))\b/i],
  [/\b(?:fail(?:ed|ing)?|failure)\b/i,/\b(?:fail(?:ed|s|ure|ing)?|red|did not meet|did not pass)\b/i],
  [/\b(?:certified|approved|authori[sz]ed|signed off)\b/i,/\b(?:certified|approved|authori[sz]ed|ratified|accepted|signed off)\b/i],
  [/\b(?:shipped|deployed|released|rolled out)\b/i,/\b(?:shipped|deployed|released|rolled out|went live)\b/i],
];
const units=[
  ['microsecond',/\bmicroseconds?\b|[µμ]s\b/i,'duration'],
  ['millisecond',/\b(?:milliseconds?|msecs?|ms)\b/i,'duration'],
  ['second',/\b(?:seconds?|secs?)\b/i,'duration'],
  ['minute',/\b(?:minutes?|mins?)\b/i,'duration'],
  ['hour',/\b(?:hours?|hrs?)\b/i,'duration'],
  ['millimetre',/\b(?:millimet(?:er|re)s?|mm)\b/i,'length'],
  ['centimetre',/\b(?:centimet(?:er|re)s?|cm)\b/i,'length'],
  ['metre',/\b(?:met(?:er|re)s?)\b/i,'length'],
  ['millilitre',/\b(?:millilit(?:er|re)s?|ml)\b/i,'volume'],
  ['litre',/\b(?:lit(?:er|re)s?)\b/i,'volume'],
  ['percent',/\b(?:percent(?:age)?|pct)\b|%/i,'ratio'],
  ['degree',/\bdegrees?\b|°/i,'angle'],
] as const;
const smallNumbers=`zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen`.split(' ');
const numberValue=new RegExp('(?:\\b\\d+(?:[.,]\\d+)?\\b|\\b(?:'+smallNumbers.join('|')+'|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)\\b)','i');

const norm=(text:string)=>text.normalize('NFKC').toLowerCase().replace(/n['’]t\b/g,' not').replace(/['’]s\b/g,'').trim();
const phrase=(text:string)=>norm(text).replace(/[^\p{L}\p{N}@]+/gu,' ').trim();
const identity=(value:string)=>norm(value);

function terms(text:string){
  const plain=norm(text).replace(identifier,' ');
  const out=new Set<string>();
  for(const word of plain.match(/[\p{L}\p{N}]+/gu)??[]){
    if(word.length<2||stop.has(word)||/^\d+$/.test(word))continue;
    const base=word.length>4?word.replace(/ies$/,'y').replace(/(?:ing|ed)$/,'').replace(/(?<![su])s$/,''):word;
    out.add(base);
  }
  return out;
}

function literals(text:string){
  const tags=[...text.matchAll(identifier)].map(([hit])=>identity(hit));
  const withoutTags=text.replace(identifier,' ');
  const clocks=[...withoutTags.matchAll(new RegExp(timeStamp.source,'gi'))].map(([hit])=>norm(hit).replace(/\s/g,''));
  const quoted=[...text.matchAll(/["“]([^"”\n]{2,120})["”]/gu)].map(([,hit])=>phrase(hit)).filter(Boolean);
  const numeric=withoutTags.replace(new RegExp(timeStamp.source,'gi'),' ');
  const numbers:string[]=numeric.match(/\b\d+(?:\.\d+)?\b/g)??[];
  return {tags,clocks,quoted,numbers};
}

function namesIn(text:string){
  const names=[...text.matchAll(/\b(?:\p{Lu}[\p{Ll}]+(?:[-'][\p{Lu}\p{Ll}]+)?\s+){1,3}\p{Lu}[\p{Ll}]+\b/gu)];
  return names.map(([hit])=>hit.split(/\s+/).filter(word=>!stop.has(norm(word))))
    .filter(parts=>parts.length>1).map(parts=>phrase(parts.join(' ')));
}

function covers(text:string,required:ReturnType<typeof literals>,names:string[]){
  if(!names.length&&!Object.values(required).some(values=>values.length))return true;
  const got=literals(text);
  const words=' '+phrase(text)+' ';
  return required.tags.every(tag=>got.tags.includes(tag))&&required.clocks.every(clock=>got.clocks.includes(clock))&&
    [...required.quoted,...names].every(quote=>words.includes(' '+quote+' '))&&required.numbers.every(value=>got.numbers.includes(value));
}

function facet(text:string){
  const explicitOutcome=outcomes.filter(([ask])=>ask.test(text));
  const requestedUnits=units.filter(([,pattern])=>pattern.test(text));
  const quantityQuestion=/\b(?:how (?:many|much|long|large|far|often)|amount|quantity|percentage|numeric|number of|calculate|convert)\b/i.test(text);
  const unitsQuestion=!quantityQuestion&&/\b(?:which|what)\b/i.test(text)&&
    /\b(?:units?|stored|expressed|represented|encoded|measured)\b/i.test(text);
  const quantitative=!unitsQuestion&&(quantityQuestion||requestedUnits.length>0||/\bduration\b/i.test(text));
  const wantsClock=/\b(?:timestamp|at what time|what time)\b/i.test(text);
  const wantsPerson=/\b(?:who|whom|which person|which member|named contact|named reviewer|designated owner)\b/i.test(text);
  const wantsCause=/\b(?:why|cause[sd]?|reason)\b/i.test(text);
  const calculate=/\b(?:calculate|compute|convert|difference|elapsed|interval)\b/i.test(text);
  return {terms:terms(text),constraints:literals(text),names:namesIn(text),quantitative,wantsClock,wantsPerson,wantsCause,unitsQuestion,
    explicitOutcome,requestedUnits,calculate,negative:asksNegative.test(norm(text))||/\b(?:fail(?:ed|ing)?|failure)\b/i.test(text),
    tentative:asksTentative.test(text),current:/\b(?:current(?:ly)?|latest|now|still|present)\b/i.test(text)};
}

type Facet=ReturnType<typeof facet>;
type Document={passage:Passage;clauses:{text:string;terms:Set<string>}[];terms:Set<string>};
type Match={doc:Document;score:number;coverage:number;basis:string};

function evidenceShape(text:string,query:Facet){
  if(query.wantsClock&&!timeStamp.test(text))return false;
  if(query.wantsPerson&&!role.test(text))return false;
  if(query.wantsCause&&!/\b(?:because|due to|caused by|resulted from|as a result of|attributed to|root cause|traced to)\b/i.test(text))return false;
  if(query.explicitOutcome.length&&!query.explicitOutcome.some(([,answer])=>answer.test(text)))return false;
  if(query.unitsQuestion&&query.requestedUnits.length&&!query.requestedUnits.some(([,pattern])=>pattern.test(text)))return false;
  if(!query.quantitative)return true;
  const bare=text.replace(identifier,' ').replace(new RegExp(timeStamp.source,'gi'),' ');
  const selected=query.requestedUnits;
  if(!numberValue.test(bare)){
    const clocks=literals(text).clocks;
    return query.calculate&&clocks.length>=2&&(!selected.length||selected.some(([, ,dimension])=>dimension==='duration'));
  }
  if(!selected.length)return true;
  const values=[...bare.matchAll(new RegExp(numberValue.source,'gi'))];
  const hasValueFor=(pattern:RegExp)=>values.some(value=>new RegExp('^\\s*(?:'+pattern.source+')','i')
    .test(bare.slice(value.index+value[0].length)));
  return selected.some(([,pattern])=>hasValueFor(pattern))||
    query.calculate&&units.some(([,pattern,dimension])=>hasValueFor(pattern)&&selected.some(([, ,other])=>dimension===other));
}

function candidates(query:Facet,docs:Document[],weight:(word:string)=>number):Match[]{
  const total=[...query.terms].reduce((sum,word)=>sum+weight(word),0);
  const matches:Match[]=[];
  if(!total)return matches;
  const tag=query.constraints.tags.length===1?query.constraints.tags[0]:undefined;
  const supersededAt=query.current&&tag?docs.reduce((latest,{passage})=>
    typeof passage.at==='number'&&passage.at>latest&&supersedes.test(passage.text)&&literals(passage.text).tags.includes(tag)
      ?passage.at:latest,-Infinity):-Infinity;
  for(const doc of docs){
    if(!covers(doc.passage.text,query.constraints,query.names))continue;
    if(doc.passage.tool==='member.read'&&!query.wantsPerson&&!query.constraints.tags.some(tag=>tag.includes('@')))continue;
    const observed=doc.passage.at;
    if(typeof observed==='number'&&observed<supersededAt)continue;
    let best:Match|undefined, denialCoverage=0;
    for(const clause of doc.clauses){
      const shared=[...query.terms].filter(term=>clause.terms.has(term));
      const pinned=query.constraints.tags.length>0||query.constraints.quoted.length>0;
      if(shared.length<Math.min(query.terms.size,pinned?1:2))continue;
      const coverage=shared.reduce((sum,word)=>sum+weight(word),0)/total;
      if(coverage<(pinned ? .35 : .55)||!pinned&&query.terms.size<2)continue;
      if(!query.negative&&negative.test(norm(clause.text))){
        denialCoverage=Math.max(denialCoverage,coverage);
        continue;
      }
      if(!query.tentative&&tentative.test(clause.text)||
         query.current&&qualified.test(clause.text)&&!supersedes.test(clause.text)||!evidenceShape(clause.text,query))continue;
      const cohesion=shared.length/Math.max(shared.length,clause.terms.size);
      const score=coverage+.12*cohesion+.04*(query.current&&supersedes.test(clause.text)?1:0);
      if(!best||score>best.score)best={doc,score,coverage,basis:clause.text};
    }
    if(best&&denialCoverage<best.coverage)matches.push(best);
  }
  return matches.sort((a,b)=>b.score-a.score||(a.doc.passage.id<b.doc.passage.id?-1:a.doc.passage.id>b.doc.passage.id?1:0));
}

function choose(query:Facet,matches:Match[]){
  const first=matches[0];
  if(!first)return;
  const alternatives=matches.slice(1).filter(match=>phrase(match.basis)!==phrase(first.basis));
  if(alternatives.length){
    const second=alternatives[0];
    const firstAt=first.doc.passage.at;
    const sameRecord=query.constraints.tags.length===1;
    const revised=query.current&&sameRecord&&supersedes.test(first.basis)&&typeof firstAt==='number'&&
      alternatives.every(({doc})=>typeof doc.passage.at==='number'&&firstAt>doc.passage.at);
    const ambiguousIdentity=query.wantsPerson&&first.doc.passage.tool==='member.read'&&second.doc.passage.tool==='member.read'&&
      !query.constraints.tags.length&&first.coverage-second.coverage<.18;
    if(!revised&&(sameRecord||first.score-second.score<.10||ambiguousIdentity))return;
  }
  return first.doc.passage.id;
}

export function guarded(text:string,visible:Passage[]):string[]{
  if(!text.trim()||text.length>3000||visible.length>2000||visible.reduce((size,p)=>size+p.text.length,0)>1_000_000)return [];
  const docs:Document[]=visible.flatMap(passage=>{
    if(passage.allowed===false||!passage.text.length||passage.text.length>16_000)return [];
    const statements=passage.text.split(/(?<=[.!?])\s+|[;\r\n]+|\s+(?:but|whereas)\s+/iu).filter(Boolean);
    if(statements.length>48)return [];
    return [{passage,terms:terms(passage.text),clauses:statements.map(text=>({text,terms:terms(text)}))}];
  });
  if(!docs.length)return [];
  const full=facet(text);
  const lookup=full.constraints.tags.length>0&&!full.quantitative&&!full.wantsClock&&!full.wantsPerson&&!full.wantsCause&&!full.explicitOutcome.length&&
    (full.terms.size===0||[...full.terms].every(term=>/^(?:open|lookup|locate|read|display|detail|summari[sz]e)$/.test(term)));
  if(lookup){
    const results=docs.filter(doc=>covers(doc.passage.text,full.constraints,full.names)).map(doc=>doc.passage.id);
    return results.length<=3?[...new Set(results)].sort():[];
  }
  const parts=text.split(/\s+(?:and|also)\s+(?=(?:who|whom|which|what|when|where|why|how|whether)\b)/i);
  if(parts.length>3)return [];
  const frequency=new Map<string,number>();
  for(const doc of docs)for(const term of doc.terms)frequency.set(term,(frequency.get(term)??0)+1);
  const weight=(term:string)=>1+Math.min(1.5,Math.log((docs.length+1)/((frequency.get(term)??0)+1)));
  const selected=new Set<string>();
  for(const part of parts){
    const query=parts.length===1?full:facet(part);
    const match=choose(query,candidates(query,docs,weight));
    if(!match)return [];
    selected.add(match);
  }
  return [...selected];
}
