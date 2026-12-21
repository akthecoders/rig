import {normalizeResearch} from './runtime-rank.ts';

// A match proves only that the sentence reports the requested quantity. Keep
// the original excerpt for citation. Never infer units, totals or rates.
type Unit='count'|'time'|'size';
type Request={subject:string;unit:Unit;forms:string[];counted?:string};
const number=/(?<![\p{L}\p{N}_.+-])(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s*(ms|milliseconds?|s|secs?|seconds?|mins?|minutes?|hrs?|hours?|days?)|\s*(bytes?|bits?|[kKMGT]i?[Bb]|B))?(?![\p{L}\p{N}_.-])/gu;
const uncertain=/\b(?:not|never|no|without|unknown|unconfirmed|unverified|uncertain|pending|planned|predicted|expected|target|estimate[ds]?|about|approximately|roughly|maybe|likely|if|might|could|would|should|must|may|will)\b|n['’]t\b/;
const generic=/^(?:a|an|the|for|of|in|on|service|server|system|job|queue|batch|run|migration|deployment|build|drill|request|worker|project|file|archive|upload|download|payload|test|pipeline|task|release|backup|database|cluster|incident|process|app|application|report|api|latency|duration|size|count|p\d+|\d+)$/;
const nouns=new Map<string,string>();
for(const plural of ('attempts requests connections messages events entries records rows retries errors failures timeouts jobs tasks batches tests files '+
  'items workers pods nodes partitions tickets alerts packets builds deployments samples operations traces spans frames shards replicas lines objects documents transactions').split(' ')){
  const singular=plural.endsWith('ies')?plural.slice(0,-3)+'y':plural.slice(0,plural.endsWith('ches')?-2:-1);
  nouns.set(plural,singular);
}
const countNoun=(phrase:string)=>nouns.has(phrase.split(' ').at(-1)!);
type Forms={action:string;passive:string};
const activeForms=new Map<string,Forms>(),passiveForms=new Map<string,Forms>();
for(const entry of ('accept add allocate archive close consume complete create deliver deploy discard drain emit:emitted enqueue execute fail filter handle '+
  'launch migrate observe open publish replay upload download '+
  'import insert issue load log:logged persist process queue receive record reject remove report retry save scan serve start store update validate '+
  'drop:dropped skip:skipped stop:stopped read:read send:sent write:wrote:written run:ran:run make:made lose:lost keep:kept find:found take:took:taken').split(' ')){
  const [verb,past,participle]=entry.split(':');
  const action=past??(verb.endsWith('e')?verb+'d':verb.endsWith('y')?verb.slice(0,-1)+'ied':verb+'ed');
  const forms={action,passive:participle??action};
  activeForms.set(verb,forms);
  passiveForms.set(forms.passive,forms);
}

function normalize(s:string){
  return normalizeResearch(s).replace(/['’]s\b/g,'').replace(/^the /,'').replace(/\b(for|of|by|in|during) the /g,'$1 ')
    .replace(/\b(\d{1,2})(?:st|nd|rd|th)[ -]percentile\b/g,'p$1')
    .replace(/\b(latency|response time) (?:at (?:the )?)?(p\d{1,2})\b/g,'$2 $1');
}

function labelledCount(q:string):Request|undefined{
  const direct=/^how many (.+) ([a-z]+)$/.exec(q);
  const label=q.replace(/^what (?:is|was) (?:the )?/,'');
  const before=/^([a-z]+) (count|limit) (?:for|of) (.+)$/.exec(label);
  const after=/^(.+) ([a-z]+) (count|limit)$/.exec(label);
  if(!direct&&(label===q||!before&&!after))return;
  const subject=(direct?.[1]??before?.[3]??after![1]).replace(/^the /,'');
  const noun=direct?.[2]??before?.[1]??after![2];
  const kind=direct?'count':before?.[2]??after![3];
  const plural=nouns.has(noun)?noun:!direct?[...nouns].find(([,s])=>s===noun)?.[0]:undefined;
  if(!plural||passiveForms.has(subject)||/^(?:total|successful|expired|pending|remaining|other|new)$/.test(subject))return;
  // A configured limit is never established by an observed count.
  const forms:string[]=[];
  for(const metric of [nouns.get(plural)+' '+kind,plural+' '+kind]){
    forms.push(subject+' '+metric+' #',metric+' for '+subject+' #',metric+' of '+subject+' #',subject+' had '+metric+' #');
  }
  forms.push(...forms.map(form=>form+' '+plural));
  if(kind==='count')forms.push(subject+' '+plural+' #','# '+plural+' for '+subject,
    ...['recorded','reported','observed','had'].map(verb=>subject+' '+verb+' # '+plural));
  return {subject,unit:'count',forms,counted:plural};
}

function countRequest(q:string):Request|undefined{
  // Bind an action to both sides. A relay dropping packets is different
  // from a sender dropping packets destined for the relay.
  const active=/^how many (.+?) did (.+) ([a-z]+)$/.exec(q);
  const passive=/^how many (.+?) were ([a-z]+) by (.+)$/.exec(q);
  if(active||passive){
    const noun=active?.[1]??passive![1];
    const subject=(active?.[2]??passive![3]).replace(/^the /,'');
    const verbs=active?activeForms.get(active[3]):passiveForms.get(passive![2]);
    if(!verbs||!countNoun(noun))return;
    return {subject,unit:'count',forms:[subject+' '+verbs.action+' # '+noun,'# '+noun+' were '+verbs.passive+' by '+subject]};
  }
  const measured=/^how many (.+?) (?:(were [a-z]+|failed|passed|succeeded|expired) )?(for|in|during) (.+)$/.exec(q);
  if(measured&&countNoun(measured[1])){
    const [,noun,event,relation,subject]=measured;
    const suffix=' '+relation+' '+subject;
    if(event&&!/^were (?:recorded|reported|observed)$/.test(event)){
      if(event.startsWith('were ')&&!passiveForms.has(event.slice(5)))return;
      return {subject,unit:'count',forms:['# '+noun+' '+event+suffix]};
    }
    const forms=['# '+noun+suffix,'# '+noun+' were recorded'+suffix,'# '+noun+' were reported'+suffix,'# '+noun+' were observed'+suffix];
    if(relation==='for')forms.push(subject+' recorded # '+noun,subject+' reported # '+noun);
    return {subject,unit:'count',forms};
  }
}

function measureRequest(q:string):Request|undefined{
  const elapsed=/^how long did (.+) (?:take(?: to (?:complete|finish))?|last|run)$/.exec(q);
  const downtime=/^how long (?:was|were) (.+) (?:down|offline|unavailable)$/.exec(q)??
    /^how long did (.+) (?:outage|downtime) last$/.exec(q);
  if(downtime){
    const subject=downtime[1].replace(/^the /,'');
    return {subject,unit:'time',forms:[
      subject+' outage lasted #',subject+' downtime lasted #',subject+' downtime #',
      ...['down','offline','unavailable'].flatMap(state=>
        ['was','were','remained'].map(verb=>subject+' '+verb+' '+state+' for #'))
    ]};
  }
  const retention=/^(?:what (?:is|was) (?:the )?retention (?:period|duration|window) (?:of|for)|how long (?:are|is)) (.+)$/.exec(q);
  if(retention&&(!q.startsWith('how')||/ (?:kept|retained|stored)$/.test(q))){
    const subject=retention[1].replace(/^the /,'').replace(/ (?:kept|retained|stored)$/,'');
    return {subject,unit:'time',forms:[
      'retention period for '+subject+' #',subject+' retention #',subject+' retention period #',
      ...['kept','retained','stored'].flatMap(action=>['are','is','were','was'].map(be=>subject+' '+be+' '+action+' for #'))
    ]};
  }
  const size=/^how (?:large|big) (?:was|is) (.+)$/.exec(q);
  if(!elapsed&&!size&&!/^what (?:is |was |.+ did .+ (?:record|report|measure)$)/.test(q))return;
  const detail=q.replace(/^what (?:is|was) (?:the )?/,'')
    .replace(/^what (.+) did (.+) (?:record|report|measure)$/, '$1 for $2');
  const leading=/^((?:(?:p\d{1,2}|median|mean|average|maximum|minimum) )?(?:latency|response time|size|duration|timeout)) (?:for|of) (.+)$/.exec(detail);
  const trailing=/^(.+?) ((?:(?:p\d{1,2}|median|mean|average|maximum|minimum) )?(?:latency|response time|size|duration|timeout))$/.exec(detail);
  if(!elapsed&&!size&&!leading&&!trailing)return;
  const subject=(elapsed?.[1]??size?.[1]??leading?.[2]??trailing![1]).replace(/^the /,'');
  const metric=elapsed?'duration':size?'size':leading?.[1]??trailing![2];
  const forms=[subject+' '+metric+' #',metric+' for '+subject+' #',metric+' of '+subject+' #'];
  for(const verb of ['recorded','reported','measured','observed','had'])forms.push(subject+' '+verb+' '+metric+' #');
  if(metric==='duration')for(const verb of ['took','lasted','ran for','completed in','finished in'])forms.push(subject+' '+verb+' #');
  if(metric==='size')forms.push(subject+' #',subject+' occupied #',subject+' # in size');
  return {subject,unit:metric.endsWith('size')?'size':'time',forms};
}

type Match=(text:string)=>'supported'|'ambiguous'|undefined;
export function prepareQuantity(question:string):{subject:string;read:Match}|undefined{
  if(question.length>300||/[\r\n#]/.test(question))return;
  const q=normalize(question).replace(/\?$/,'').trim();
  if(!/^(?:how (?:many|long|large|big)|what) /.test(q)||uncertain.test(q)||
    /\b(?:it|its|they|this|that|all|every|any|each|per|now|current|latest|today|live|production|and|or|more|less|fewer|additional)\b/.test(q))return;
  const request=(q.startsWith('how many ')?countRequest(q):measureRequest(q))??labelledCount(q);
  if(!request)return;
  const {subject}=request;
  if(!/^[\p{L}\p{N}_-]+(?: [\p{L}\p{N}_-]+){0,7}$/u.test(subject)||
    !(request.unit==='count'&&subject==='queue')&&!subject.split(' ').some(word=>!generic.test(word)&&/\p{L}/u.test(word)))return;
  return {subject,read:text=>quantitySupport(request,text)};
}

function quantitySupport({subject,unit,forms,counted}:Request,text:string):ReturnType<Match>{
  if(text.length>320||/[\r\n#]/.test(text))return;
  const sentence=text.normalize('NFKC').trim().replace(/\.$/,'');
  const values=[...sentence.matchAll(number)];
  const report=normalize(sentence.replace(number,'#')).replace(/\s*[:=]\s*/g,' ')
    .replace(/ (?:measured|recorded|observed) during (?:the )?(?:exercise|drill|trial|test|benchmark|run)\b/g,'')
    .replace(/ (?:was|were|is|measured(?: at)?|stood at|came in at|of) #(?=(?: in size| [a-z]+)?$)/,' #')
    .replace(/ (recorded|reported|measured|observed|had) (?:a|an) /,' $1 ');
  const qualified=uncertain.test(report)||values.length>1||/[?;!]|[.] /.test(report);
  const compatible=values.some(([,time,size])=>(time?'time':size?'size':'count')===unit);
  if(!qualified&&compatible&&forms.includes(report)&&(unit!=='count'||!values[0][0].includes('.')))return 'supported';
  // A changed or qualified value for this metric can invalidate a direct
  // statement even if the change itself is not safe to quote.
  if(!qualified&&!compatible&&!/\b(?:increased|decreased|changed|raised|lowered|reduced|updated|removed|disabled|revised|reset)\b/.test(report))return;
  const following=/# ([a-z]+)\b/.exec(report)?.[1];
  if(!qualified&&counted&&following&&nouns.has(following)&&following!==counted)return;
  const words=' '+report.replace(/[,;!?()]/g,' ')+' ';
  const percentiles=report.match(/\bp\d{1,2}\b/g);
  if(percentiles&&!percentiles.some(p=>forms[0].split(' ').includes(p)))return;
  if(words.includes(' '+subject+' ')&&forms.some(form=>form!==subject+' #'&&form.split(' ').every(word=>
    word==='#'||words.includes(' '+word+' '))))return 'ambiguous';
}
