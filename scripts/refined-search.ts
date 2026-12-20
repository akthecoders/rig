import type {Passage} from './guarded-search.ts';

export type {Passage};

const stop=new Set(`a an the for to and or but of from with by as at in about onto into on through by
  is are was were be been being has have had can could should will would may might must do does did
  i you we us our your their they them it its this that these those which what who whom whose why how when where whether
  please find show tell give get bring pull look up search identify retrieve let me know provide cite explain describe
  current currently now latest first last prior previous after before until since during between each any all both
  really exact exactly actually actual documented evidence recorded according available request question`.split(/\s+/));
const record=/[\p{L}\p{N}_.+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}|(?<![\p{L}\p{N}])([\p{L}][\p{L}\p{N}]{1,15})([-#])([0-9]+[a-z]?)(?![\p{L}\p{N}])/giu;
const time=/\b(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s?(?:am|pm|utc|z))?\b/gi;
const selectorKind='shift|batch|phase|stage|step|attempt|build|release|version|day|week';
const refusals=/\b(?:not (?:recorded|measured|documented|available|determined|established|reported|released|published|included|tested|observed|assigned|approved)|no (?:record|data|measurement|reading|evidence|result|decision|owner|answer)|unknown|unverified|unconfirmed|unreleased|withdrawn|outside (?:this|the)|out of scope|does not apply)\b/i;
const negation=/\b(?:no|not|never|neither|without|except|exclude\w*|declin\w*|reject\w*|omit\w*)\b/i;
const plans=/\b(?:planned|proposed|tentative|pending|requested (?:that|to)|seeks? to|not yet)\b/i;
const replacement=/\b(?:revis\w*|replac\w*|supersed\w*|changed to|updated to|now (?:uses?|sets?|requires?))\b/i;
const history=/\b(?:retired|archived|obsolete|former|superseded|old value|previous target)\b/i;
const only=/\b(?:only applies? (?:to|in)|applies? only (?:to|in)|limited to|valid only (?:for|in))\b/i;
const attribution=/\b(?:owns?|maintain\w*|sign\w*|review\w*|operator|contact|approv\w*|support\w*|authors?|assigned|responsibl\w*|leads?|custodian|manag\w*)\b/i;
const definition=/\b(?:is|are|means?|defines?|defined|represents?|stores?|stored|encoded|counts?|calculat\w*|measures?|measured|mapped|written|expressed|reported)\b|[:=]/i;
const cause=/\b(?:because|due to|caused by|resulted from|traced to|attributed to|causing|led to)\b/i;
const formula=/\b(?:formula|difference|interval|computed as|defined as|denominator|defined by|sum of|count(?:ed|s)? when|from .+ to)\b/i;
const outcomes=[
  /\b(?:pass(?:ed|es|ing)?|successful(?:ly)?|met (?:the )?(?:criteria|threshold))\b/i,
  /\b(?:fail(?:ed|s|ure|ing)?|did not (?:meet|pass))\b/i,
  /\b(?:approved|accepted|ratified|authorized|certified|signed off)\b/i,
  /\b(?:shipped|released|deployed|rolled out|went live)\b/i,
  /\b(?:rolled back|reverted|restored)\b/i,
] as const;

const dimensions=[
  ['duration',/\b(?:milliseconds?|microseconds?|nanoseconds?|seconds?|minutes?|hours?|ms|msecs?|secs?|s|mins?|hrs?)\b|[µμ]s\b/i],
  ['length',/\b(?:millimet(?:er|re)s?|centimet(?:er|re)s?|met(?:er|re)s?|kilomet(?:er|re)s?|inches?|feet|mm|cm|km|m)\b/i],
  ['volume',/\b(?:millilit(?:er|re)s?|lit(?:er|re)s?|gallons?|ml)\b/i],
  ['mass',/\b(?:milligrams?|grams?|kilograms?|pounds?|mg|kg|g|lbs?)\b/i],
  ['data',/\b(?:bytes?|kib|mib|gib|kilobytes?|megabytes?|gigabytes?|kb|mb|gb|tb)\b/i],
  ['ratio',/\b(?:percent(?:age)?|pct)\b|%/i],
  ['pressure',/\b(?:pascals?|kilopascals?|kpa|psi|bar)\b/i],
  ['angle',/\bdegrees?\b|°/i],
  ['temperature',/\b(?:celsius|fahrenheit|kelvin)\b|°[cf]/i],
  ['rate',/\b(?:rps|rpm|qps|hz|ops\/s|requests per second)\b/i],
] as const;

const numbers=`zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen`.split(' ');
const tens=`twenty thirty forty fifty sixty seventy eighty ninety`.split(' ');
const spelled='(?:'+tens.join('|')+')(?:[- ](?:'+numbers.slice(1,10).join('|')+'))?|'+numbers.join('|');
const amount=new RegExp('(?<![\\p{L}\\p{N}])(?:[+-]?\\d+(?:[.,]\\d+)?|'+spelled+')(?![\\p{L}\\p{N}])','giu');
const selector=new RegExp('\\b('+selectorKind+')[ -]+(\\d+|'+spelled+')(?![.\\d\\p{L}])','giu');
const selectorTag=new RegExp('^(?:'+selectorKind+')-[0-9]+$','i');

const aliases=new Map<string,string>();
for(const group of [
  ['latency','delay','lag'],['duration','elapsed'],['timestamp','timepoint'],['limit','threshold','ceiling'],
  ['maintain','maintainer','maintenance'],['own','owner','ownership'],['review','reviewer'],
  ['approve','approv','approval','authoriz','authorisation'],['rollback','revert','restor','restoration'],['deploy','deployment','rollout'],
  ['fail','failure'],['succeeded','success','successful','pass'],['measure','measur','measurement'],['version','revision'],['release','releas'],
  ['receipt','acknowledgment','acknowledgement'],['assign','assignment'],['calculate','calculation','compute'],
])for(const token of group)aliases.set(token,group[0]);

function normalized(text:string){
  return text.normalize('NFKC').replace(/([\p{Ll}\d])(\p{Lu})/gu,'$1 $2').toLowerCase()
    .replace(/n['’]t\b/g,' not').replace(/['’]s\b/g,'').replace(/\broll[ -]+out\b/g,'rollout')
    .replace(/\broll[ -]+back\b/g,'rollback').replace(/\s+/g,' ').trim();
}
function token(word:string){
  const base=word.length>4?word.replace(/ies$/,'y').replace(/(?<![su])s$/,'').replace(/(?:ing|ed)$/,'')
    .replace(/(.)\1$/,'$1'):word;
  return aliases.get(word)??aliases.get(base)??base;
}
function words(text:string){
  return (normalized(text).replace(record,' ').match(/[\p{L}\p{N}]+/gu)??[])
    .filter(word=>word.length>=2&&!stop.has(word)&&!/^\d+$/.test(word)).map(token);
}
const set=(text:string)=>new Set(words(text));
const tidy=(text:string)=>' '+normalized(text).replace(/[^\p{L}\p{N}]+/gu,' ').trim()+' ';
const clocks=(text:string)=>[...text.matchAll(time)].map(([value])=>value.toLowerCase().replace(/\s/g,''));
const ids=(text:string)=>[...text.matchAll(record)].map(([id])=>id.toLowerCase()).filter(id=>!selectorTag.test(id));
function numericValue(raw:string){
  const digits=Number(raw.replace(',','.'));
  if(Number.isFinite(digits))return String(digits);
  const [left,right]=raw.toLowerCase().split(/[- ]/);
  const ten=tens.indexOf(left);
  return ten<0?String(numbers.indexOf(left)):String((ten+2)*10+(right?numbers.indexOf(right):0));
}
const slots=(text:string)=>[...text.matchAll(selector)].map(([,kind,value])=>kind.toLowerCase()+':'+numericValue(value));
const intersects=(small:ReadonlySet<string>,large:ReadonlySet<string>)=>[...small].filter(word=>large.has(word));

function anchors(text:string){
  const quotes=[...text.matchAll(/["“]([^"”\n]{2,120})["”]/gu)].map(([,value])=>tidy(value));
  const names=[...text.matchAll(/(?<!\p{L})(?:\p{Lu}\p{Ll}+[ -]+){1,3}\p{Lu}\p{Ll}+(?!\p{L})/gu)]
    .map(([value])=>value.split(/ +/).filter(word=>!stop.has(word.toLowerCase())))
    .filter(words=>words.length>1).map(words=>tidy(words.join(' ')));
  return {ids:ids(text),phrases:[...new Set([...quotes,...names])],slots:slots(text),clocks:clocks(text)};
}

function measurements(text:string){
  const raw=normalized(text).replace(record,' ').replace(time,' ').replace(selector,' ');
  return [...raw.matchAll(amount)].map(hit=>{
    const index=hit.index+hit[0].length,suffix=raw.slice(index,index+32);
    for(const [dimension,pattern] of dimensions){
      const unit=new RegExp('^\\s*(?:'+pattern.source+')','i').exec(suffix)?.[0].trim();
      if(unit)return {value:numericValue(hit[0]),dimension,unit:token(unit)};
    }
    return {value:numericValue(hit[0]),dimension:null,unit:''};
  });
}

function describe(text:string){
  const normalizedText=normalized(text);
  const numeric=/\b(?:how (?:many|much|long|large|far|often|wide|high)|calculate|exact (?:number|value)|number of|percentage|fraction|quantity|count|convert)\b/.test(normalizedText);
  const units=dimensions.filter(([name,pattern])=>pattern.test(normalizedText)||name==='pressure'&&/\bpressure\b/.test(normalizedText))
    .map(([dimension])=>dimension);
  const unitQuestion=!numeric&&/\b(?:which|what)\b/.test(normalizedText)&&/\b(?:units?|stored|encoded|expressed)\b/.test(normalizedText);
  const temporalContext=normalizedText.replace(/\b(?:before|after|since|until|during)\b[^,;?]*(?=[,;?]|$)/g,'');
  const quantityTarget=/^(?:(?:please|exactly)\s+)*(?:what|which)\s+(?:(?:is|was|were|are|the|actual|reported|recorded|current)\s+)*(?:value|level|target|limit|duration|pressure|offset|temperature)\b/.test(normalizedText);
  return {terms:set(text),anchors:anchors(text),units,
    measure:!unitQuestion&&(numeric||quantityTarget),
    unitQuestion,clock:/\b(?:timestamp|what time|time of day)\b/.test(normalizedText),
    definition:/\b(?:defin\w*|formula|schema|field|means?|stand for|computed|measured|stored|encoded|mapped)\b/.test(normalizedText),
    formula:false,
    person:/\b(?:whom?|person|reviewer|contact|owner|custodian|signatory|maintainer|approver)\b/.test(normalizedText),
    reason:/^(?:why\b|what (?:caused|led to)|which .* caused)|\b(?:root cause|reason for)\b/.test(normalizedText),
    planned:/\b(?:plan\w*|propos\w*|request\w*|expected|anticipated|intend\w*)\b/.test(normalizedText),
    negative:/\b(?:not|never|failed|excluded|rejected|declined|absent|missing|omitted)\b/.test(normalizedText),
    current:/\b(?:current\w*|latest|now|still|active)\b/.test(normalizedText),
    outcome:outcomes.find(pattern=>pattern.test(temporalContext)),
    compute:/\b(?:calculate|compute|convert|elapsed|difference|duration|how long)\b/.test(normalizedText),
  };
}
type Need=ReturnType<typeof describe>;
type Span={text:string;terms:Set<string>};
type Indexed={passage:Passage;text:string;terms:Set<string>;anchors:ReturnType<typeof anchors>;spans:Span[]};
type Candidate={doc:Indexed;score:number;coverage:number;focus:number;shared:string[];assertion:Span;keys:string[];adequate:boolean};

function index(passage:Passage):Indexed|undefined{
  if(passage.allowed===false||!passage.text.trim()||passage.text.length>16_000)return;
  const chunks=passage.text.split(/(?<=[.!?])\s+|[;\r\n]+|\s+(?=(?:but|whereas)\s)/iu).filter(x=>x.trim());
  if(chunks.length>64)return;
  const spans=chunks.map(text=>({text:normalized(text),terms:set(text)}));
  return {passage,text:tidy(passage.text),terms:set(passage.text),anchors:anchors(passage.text),spans};
}

function anchored(q:Need,d:Indexed){
  return q.anchors.ids.every(ref=>d.anchors.ids.includes(ref))&&q.anchors.phrases.every(ref=>d.text.includes(ref))&&
    q.anchors.clocks.every(value=>d.anchors.clocks.includes(value))&&q.anchors.slots.every(value=>d.anchors.slots.includes(value));
}
function pinned(q:Need){
  const {ids,phrases,slots,clocks}=q.anchors;
  return ids.length+phrases.length+slots.length+clocks.length>0;
}

function shape(q:Need,text:string){
  const values=q.measure?measurements(text):[];
  if(q.clock&&!clocks(text).length)return {ok:false,keys:[]};
  if(q.person&&!attribution.test(text))return {ok:false,keys:[]};
  if(q.reason&&!cause.test(text))return {ok:false,keys:[]};
  if(q.outcome&&!q.outcome.test(text))return {ok:false,keys:[]};
  if(q.definition&&!definition.test(text))return {ok:false,keys:[]};
  if(q.formula&&!formula.test(text))return {ok:false,keys:[]};
  if(q.measure&&!values.some(({dimension})=>!q.units.length||dimension&&q.units.includes(dimension))&&
    !(q.compute&&clocks(text).length>=2&&(!q.units.length||q.units.includes('duration'))))return {ok:false,keys:[]};
  if(q.unitQuestion&&q.units.length&&!dimensions.some(([key,pattern])=>q.units.includes(key)&&pattern.test(text)))return {ok:false,keys:[]};
  return {ok:true,keys:values.map(row=>[row.dimension,row.unit,row.value].join(':'))};
}

function rank(q:Need,docs:Indexed[],weight:(term:string)=>number){
  const anchor=q.anchors.ids.length>0||q.anchors.phrases.length>0||q.anchors.clocks.length>0;
  const denominator=[...q.terms].reduce((total,term)=>total+weight(term),0);
  if(!denominator)return [];
  const eligible=docs.filter(doc=>anchored(q,doc));
  const earlier=q.current&&q.anchors.ids.length===1?
    eligible.reduce((latest,doc)=>typeof doc.passage.at==='number'&&doc.spans.some(span=>!refusals.test(span.text)&&replacement.test(span.text))
      ?Math.max(latest,doc.passage.at):latest,-Infinity):-Infinity;
  const result:Candidate[]=[];
  for(const doc of eligible){
    if(doc.passage.tool==='member.read'&&!q.person&&!q.anchors.ids.some(ref=>ref.includes('@'))&&!q.anchors.phrases.length)continue;
    if(typeof doc.passage.at==='number'&&doc.passage.at<earlier)continue;
    const shared=intersects(q.terms,doc.terms);
    const coverage=shared.reduce((total,term)=>total+weight(term),0)/denominator;
    if(shared.length<(anchor?1:2)||coverage<(anchor ? .30 : .38))continue;
    let competingDenial=0,best:Candidate|undefined;
    for(const [i,assertion] of doc.spans.entries()){
      const local=intersects(q.terms,assertion.terms);
      if(!local.length)continue;
      const focus=local.reduce((total,term)=>total+weight(term),0)/denominator;
      const withoutIncidental=assertion.text.replace(/\b(?:without (?:errors?|failures?|incident)|no (?:errors?|failures?|issues?)|not only)\b/g,' ');
      const disproves=refusals.test(assertion.text)||!q.negative&&negation.test(withoutIncidental);
      if(disproves){
        competingDenial=Math.max(competingDenial,focus);
        if(!q.negative||refusals.test(assertion.text))continue;
      }
      if(!q.planned&&plans.test(assertion.text)&&!q.outcome?.test(assertion.text))continue;
      if(q.current&&history.test(assertion.text)&&!replacement.test(assertion.text))continue;
      const next=doc.spans[i+1];
      const linked=next&&(intersects(q.terms,next.terms).length>0||/^(?:it|this|that|the same|they|these|therefore)\b/.test(next.text));
      const nearby=linked&&!refusals.test(next.text)&&!negation.test(next.text)&&!only.test(next.text)?next:undefined;
      const window=nearby?assertion.text+' '+nearby.text:assertion.text;
      const direct=shape(q,assertion.text);
      const within=direct.ok?direct:shape(q,window);
      if(!within.ok)continue;
      if(only.test(assertion.text)&&!q.anchors.phrases.length&&focus<.55)continue;
      const density=local.length/Math.max(local.length,Math.sqrt(assertion.terms.size+1));
      const score=.59*coverage+.30*focus+.08*Math.min(1,density)+.05*(direct.ok?1:0)+.08*(anchor?1:0);
      const identifiedFact=q.measure||q.clock||q.person||q.reason||q.definition||q.outcome!==undefined;
      const adequate=score>=(anchor ? .45 : identifiedFact ? .50 : .54)&&(focus>=.27||anchor&&local.length>=1);
      if(!best||score>best.score)best={doc,score,coverage,focus,shared,assertion,keys:within.keys,adequate};
    }
    if(best&&(competingDenial===0||q.negative||competingDenial+.05<best.focus))result.push(best);
  }
  return result.sort((a,b)=>b.score-a.score||a.doc.passage.id.localeCompare(b.doc.passage.id));
}

function differentFact(a:Candidate,b:Candidate,q:Need){
  if(a.assertion.text===b.assertion.text)return false;
  if(q.person&&a.doc.passage.tool==='member.read'&&b.doc.passage.tool==='member.read'){
    const emails=(d:Indexed)=>d.anchors.ids.filter(ref=>ref.includes('@'));
    return !emails(a.doc).length||!emails(a.doc).some(ref=>emails(b.doc).includes(ref));
  }
  return q.measure&&a.keys.length===1&&b.keys.length===1&&a.keys[0]!==b.keys[0]&&
    a.keys[0].split(':').slice(0,2).join(':')===b.keys[0].split(':').slice(0,2).join(':');
}

function decide(q:Need,ranked:Candidate[],compare=false){
  const first=ranked[0];
  if(!first?.adequate)return;
  const contenders=ranked.filter((row,index)=>index!==0&&row.adequate&&first.score-row.score<.13);
  if(!compare&&contenders.some(row=>differentFact(first,row,q)))return;
  if(!compare&&!pinned(q)&&q.person&&contenders.some(row=>row.coverage>=first.coverage-.10))return;
  if(!compare&&!pinned(q)&&first.score<.62&&contenders.some(row=>
    row.shared.every(term=>first.shared.includes(term))&&row.coverage>=first.coverage-.07))return;
  return first;
}

function segments(text:string){
  const parts=text.split(/(?:[?;]\s*|\s+(?:and|also|then)\s+)(?=(?:who|whom|when|where|why|how|what|which|whether)\b)/i);
  if(parts.length>1)return parts;
  const compare=/^\s*(?:please\s+)?compare\s+(.+?)\s+(?:with|versus|vs\.?|and)\s+(.+?)[?.]?\s*$/i.exec(text);
  return compare?compare.slice(1):parts;
}

function composedMeasure(full:Need,text:string,docs:Indexed[],weight:(term:string)=>number):string[]|undefined{
  if(!full.measure||!full.compute||!/\b(?:using|combine|based on|from)\b/i.test(text)||
      !/\b(?:formula|definition|calculation rule|metric definition)\b/i.test(text)||
      !/\b(?:events?|logs?|traces?|readings?|observations?|measurements?)\b/i.test(text))return;
  const procedure=set('calculate convert using based formula definition rule metric events traces observations measurements readings logs');
  const topic=new Set([...full.terms].filter(term=>!procedure.has(term)));
  if(topic.size<2)return [];
  const ruleNeed:Need={...full,terms:topic,measure:false,definition:true,formula:true,clock:false,outcome:undefined,
    anchors:{...full.anchors,ids:[],clocks:[],slots:[]}};
  const valuesNeed:Need={...full,terms:topic,definition:false,formula:false};
  const rule=decide(ruleNeed,rank(ruleNeed,docs,weight));
  const values=decide(valuesNeed,rank(valuesNeed,docs,weight));
  if(!rule||!values||!intersects(new Set(rule.shared),new Set(values.shared)).length)return [];
  return [...new Set([values.doc.passage.id,rule.doc.passage.id])];
}

export function refined(text:string,visible:Passage[]):string[]{
  if(!text.trim()||text.length>3000||visible.length>1500||visible.reduce((size,passage)=>size+passage.text.length,0)>900_000)return [];
  const docs=visible.map(index).filter((doc):doc is Indexed=>doc!==undefined);
  const full=describe(text);
  if(!docs.length)return [];
  const direct=full.anchors.ids.length>0&&!full.measure&&!full.person&&!full.reason&&!full.outcome&&
    [...full.terms].every(term=>/^(?:open|lookup|read|display|locate|detail)$/.test(term));
  if(direct){
    const found=[...new Set(docs.filter(doc=>anchored(full,doc)).map(doc=>doc.passage.id))];
    return found.length<=3?found.sort():[];
  }
  const counts=new Map<string,number>();
  for(const doc of docs)for(const term of doc.terms)counts.set(term,(counts.get(term)??0)+1);
  const weight=(term:string)=>1+Math.min(1.25,Math.log((docs.length+1)/((counts.get(term)??0)+1)));
  const parts=segments(text);
  const compare=/\b(?:compare|versus|difference between|changed between|before and after)\b/i.test(text);
  if(parts.length>3)return [];
  if(parts.length>1){
    const chosen=new Set<string>();
    let context:Candidate|undefined;
    for(const part of parts){
      const q=describe(part);
      if(context&&!compare&&!pinned(q)&&/\b(?:it|they|that|this|there|then)\b/i.test(part)){
        q.anchors.ids=full.anchors.ids.length===1?full.anchors.ids:context.doc.anchors.ids.slice(0,1);
      }
      const selection=decide(q,rank(q,docs,weight),false);
      if(!selection)return [];
      chosen.add(selection.doc.passage.id);
      context??=selection;
    }
    return [...chosen];
  }
  const composed=composedMeasure(full,text,docs,weight);
  if(composed!==undefined)return composed;
  const query=compare?{...full,current:false}:full;
  const ranked=rank(query,docs,weight),first=decide(query,ranked,compare);
  if(!first)return [];
  const selected=[first.doc.passage.id],covered=new Set(first.shared);
  const combine=compare||/\b(?:both|each|using .* and|from .* and|along with|together with|and (?:its|their|the))\b/i.test(text);
  if(combine&&!full.person){
    for(const row of ranked.slice(1)){
      if(selected.length>=3)break;
      const additional=row.shared.filter(word=>!covered.has(word));
      if(!row.adequate||first.score-row.score>.22||!additional.length&&!compare)continue;
      if(!compare&&differentFact(first,row,full))continue;
      if(!pinned(full)&&intersects(new Set(first.shared),new Set(row.shared)).length===0&&!compare)continue;
      selected.push(row.doc.passage.id);
      for(const term of row.shared)covered.add(term);
    }
    if(compare&&selected.length<2&&!/\b(?:compared|versus|between|formerly|previously|replac\w*|rose|fell)\b/i.test(first.assertion.text))return [];
  }
  return [...new Set(selected)];
}
