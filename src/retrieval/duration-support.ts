import {normalizeResearch} from './runtime-rank.ts';

// This reader validates a cited duration. It never selects a passage,
// calculates a time interval or treats the question as evidence.
const ones='one two three four five six seven eight nine'.split(' ');
const small=['zero',...ones,...'ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')];
const tens='twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const underHundred='(?:'+small.slice(1).join('|')+'|(?:'+tens.join('|')+')(?:[ -](?:'+ones.join('|')+'))?)';
const cardinal='(?:zero|(?:'+ones.join('|')+') hundred(?: (?:and )?'+underHundred+')?|'+underHundred+')';
const fullUnits='nanoseconds?|microseconds?|milliseconds?|seconds?|minutes?|hours?|days?|nights?|weeks?|months?|years?';
const abbreviations='ns|µs|μs|ms|s|secs?|mins?|hrs?';
const duration=new RegExp('(?:^|(?<=[ \\t:=]))((?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?[ \\t]*|'+cardinal+
  '[ \\t]+)('+fullUnits+'|'+abbreviations+')$','i');
const short=new RegExp('^(?:'+abbreviations+')$','i');

// The grammar above admits only whole English cardinals through 999.
// Leave numeric spellings (including decimals and separators) untouched.
function amount(token:string){
  if(/^\d/.test(token))return token;
  let value=0;
  for(const word of token.toLowerCase().split(/[ -]/)){
    if(word==='hundred')value*=100;
    else if(word!=='and')value+=small.includes(word)?small.indexOf(word):(tens.indexOf(word)+2)*10;
  }
  return String(value);
}

function value(text:string){
  if(text.length>320||/[\r\n\u2028\u2029]/.test(text))return;
  const sentence=text.trim().replace(/\.$/,'').replace(/[ \t]+/g,' ');
  const found=duration.exec(sentence);
  if(!found)return;
  const prefix=sentence.slice(0,found.index).trim().replace(/\s*[:=]$/,'');
  if(!prefix&&found.index!==0)return;
  const unit=found[2].toLowerCase();
  if(short.test(unit)?unit!==found[2]:!found[1].endsWith(' '))return;
  return {prefix,unit,amount:amount(found[1].trim())};
}

const metric='(?:retention(?: period| duration| window)?|downtime|outage duration|maintenance window|grace period|'+
  '(?:(?:p\\d{1,2}|median|mean|average|maximum|minimum) )?(?:latency|response time|duration|timeout))';
const leading=new RegExp('^('+metric+') (?:of|for) (.+)$');
const trailing=new RegExp('^(.+?) ('+metric+')$');
const measured=new RegExp('^what ('+metric+') did (.+) (?:record|report|measure)$');
const covered=new RegExp('^(?:how long|(?:which|what|how many) ('+fullUnits+')) (does|did|do) (.+) (?:cover|span|last)$');
const retained=new RegExp('^(?:how long|how many ('+fullUnits+')) (is|are|was|were) (.+?) (?:kept|retained|stored)(?: for)?$');
const elapsed=new RegExp('^(?:how long|how many ('+fullUnits+')) (does|did|do) (.+?) (?:take(?: to (?:complete|finish))?|last|run)$');
const detail=new RegExp('^(?:what|how long|how many ('+fullUnits+')) (is|was|are|were) (.+)$');
const normalize=(s:string)=>normalizeResearch(s).replace(/^the /,'').replace(/\b(for|of) the /g,'$1 ')
  .replace(/\b(\d{1,2})(?:st|nd|rd|th)[ -]percentile\b/g,'p$1')
  .replace(/\b(latency|response time) (?:at (?:the )?)?(p\d{1,2})\b/g,'$2 $1');
const subjectName=(s:string)=>normalize(s).replace(/['’]s$/,'');

function request(question:string){
  if(question.length>300||/[\r\n\u2028\u2029#]/.test(question))return;
  const q=normalize(question).replace(/\?$/,'').replace(/^for how many /,'how many ');
  const observation=measured.exec(q);
  if(observation)return {subject:subjectName(observation[2]),metric:observation[1],past:true,unit:undefined};
  const keep=retained.exec(q);
  const cover=covered.exec(q);
  const stopped=/^how long (was|were) (.+?) (?:down|offline|unavailable)$/.exec(q);
  const took=elapsed.exec(q);
  const label=detail.exec(q);
  const match=keep??cover??stopped??took??label;
  if(!match)return;
  const past=/^(?:did|was|were)$/.test(stopped?.[1]??match[2]);
  const unit=stopped?undefined:match[1]?.replace(/s$/,'');
  if(keep)return {subject:subjectName(keep[3]),metric:'retention',past,unit};
  if(stopped)return {subject:subjectName(stopped[2]),metric:'downtime',past,unit};
  const target=normalize(match[3]);
  const first=leading.exec(target),last=trailing.exec(target);
  if(first||last)return {subject:subjectName(first?.[2]??last![1]),metric:first?.[1]??last![2],past,unit};
  if(took){
    const outage=/^(.+) outage$/.exec(target);
    return {subject:subjectName(outage?.[1]??target),metric:outage?'downtime':'duration',past,unit};
  }
}

const identity=/^(?:service|project|component|module|job|queue|system|repository|repo|task|build|run|application|name|id|subject)(?:[ _-](?:name|id))?$/;
const fieldName=new RegExp('^'+metric+'$');
const generic=/^(?:a|an|the|for|of|in|on|service|server|system|job|queue|batch|run|migration|deployment|build|drill|request|worker|project|file|archive|upload|download|payload|test|pipeline|task|release|backup|database|cluster|incident|process|app|application|report|api|latency|duration|size|count|p\d+|\d+)$/;
function field(text:string,subject:string,labels:string[]){
  const lines=text.trim().split(/\r\n?|\n/).map(line=>line.trim());
  if(lines.length<2||lines.some(line=>!line))return;
  let fields:string[],values:string[];
  if(lines[0].includes('|')){
    const cells=(line:string)=>line.replace(/^\||\|$/g,'').split('|').map(cell=>cell.trim());
    const [header,divider,...rows]=lines.map(cells);
    if(!identity.test(normalize(header[0]))||divider.length!==header.length||
      !divider.every(cell=>/^:?-+:?$/.test(cell))||rows.some(row=>row.length!==header.length||!row[0]))return;
    const selected=rows.filter(row=>normalize(row[0])===subject);
    if(selected.length!==1)return;
    fields=header.slice(1).map(normalize);
    values=selected[0].slice(1);
  }else{
    const heading=/^#{1,6}\s+(.+)$/.exec(lines[0]);
    const pair=/^([^:=]+?)\s*[:=]\s*(.+)$/;
    const key=pair.exec(lines[0]);
    if(heading?normalize(heading[1])!==subject:!key||!identity.test(normalize(key[1]))||normalize(key[2])!==subject)return;
    fields=[];values=[];
    for(const line of lines.slice(1)){
      const item=pair.exec(line.replace(/^[-*+] +/,''));
      if(!item)return;
      fields.push(normalize(item[1]));values.push(item[2]);
    }
  }
  // A second identity, qualifier column or duplicate label is ambiguous.
  if(fields.some(label=>!fieldName.test(label))||new Set(fields).size!==fields.length)return;
  const selected=values.filter((_,i)=>labels.includes(fields[i]));
  if(selected.length!==1)return;
  const item=value(selected[0]);
  if(item&&!item.prefix)return item;
}

export function prepareDurationClaim(question:string){
  const selected=request(question);
  if(!selected)return;
  const {subject,metric,past,unit}=selected;
  const retention=metric.startsWith('retention');
  const down=metric==='downtime'||metric==='outage duration';
  const labels=retention?['retention','retention period','retention duration','retention window']:
    down?['downtime','outage duration']:[metric];
  const supported=new Set<string>(),abbreviated=new Set<string>();
  const be=past?'was':'is';
  for(const label of labels){
    const verbs=['',be];
    if(retention||/window$|period$/.test(label))verbs.push(...(past?['covered','spanned','lasted','lasted for']:['covers','spans','lasts','lasts for']));
    for(const verb of verbs){
      const ending=verb?' '+verb:'';
      abbreviated.add(label+ending);
      for(const part of [subject+' '+label,subject+"'s "+label,subject+'’s '+label,label+' for '+subject,label+' of '+subject])
        supported.add(part+ending);
    }
    if(past)for(const verb of ['recorded','reported','measured','observed','had']){
      for(const article of ['','a ','an '])supported.add(subject+' '+verb+' '+article+label+' of');
      supported.add(subject+' '+verb+' '+label);
    }
  }
  if(retention)for(const action of ['kept','retained','stored'])
    for(const state of [be,past?'were':'are'])supported.add(subject+' '+state+' '+action+' for');
  if(down){
    for(const noun of ['outage','downtime'])supported.add(subject+' '+noun+(past?' lasted':' lasts'));
    if(past)for(const state of ['down','offline','unavailable'])
      for(const verb of ['was','were','remained'])supported.add(subject+' '+verb+' '+state+' for');
  }
  if(metric==='duration')for(const verb of past?['took','lasted','ran for','completed in','finished in']:['takes','lasts','runs for'])
    supported.add(subject+' '+verb);
  function read(text:string,answer=false){
    if(!/^[\p{L}\p{N}_-]+(?: [\p{L}\p{N}_-]+){0,7}$/u.test(subject)||
       !subject.split(' ').some(word=>!generic.test(word)&&/\p{L}/u.test(word))||
       /\b(?:it|they|that|this|all|every|any|each|per|now|current|latest|today|live|and|or|not|no|former|previous|planned|expected|about|approximately)\b/.test(subject))return;
    const rows=/[\r\n]/.test(text.trim());
    if(rows&&answer||/[\u2028\u2029]/.test(text))return;
    const item=rows?field(text,subject,labels):value(text);
    if(!item||unit&&item.unit.replace(/s$/,'')!==unit)return;
    const prefix=normalize(item.prefix);
    if(rows||supported.has(prefix)||answer&&(!prefix||abbreviated.has(prefix)))return item.amount+' '+item.unit;
  }
  return {subject,read};
}
