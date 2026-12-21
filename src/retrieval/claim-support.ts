import {normalizeResearch,researchAnchorMatches,researchAnchors} from './runtime-rank.ts';
import {prepareResponsibility} from './responsibility.ts';
import {prepareQuantity} from './quantity.ts';
import {prepareDurationClaim} from './duration-support.ts';
import {citedTable} from './structured-passage.ts';

export type CitedSpan={source:string;quote:string};

// A literal substring after "not", "unless" or "planned" can say the
// opposite of the passage. Preserve the whole account or abstain. These
// markers only narrow the accepted output, never qualify a source.
export const negated=/\b(?:no|not|never|without|cannot|neither|nor|ruled out|disallowed|denied|declined|refus(?:e[ds]?|ing|al))\b|n['’]t\b/i;
const conditional=/\?|\b(?:except|unless|if|instead|former(?:ly)?|previous(?:ly)?|obsolete|withdrawn|retracted|replaced|superseded|revoked|reassigned|expired|unconfirmed|unverified|unknown|pending|proposed|planned|hypothetical|might|could|would|may|must|should|will|expected|possibly|probably|estimated|approximately)\b/i;
const qualified=(text:string)=>negated.test(text)||conditional.test(text);
const clean=(text:string)=>normalizeResearch(text).replace(/^[-*+] /,'').replace(/\.$/,'');
const name=(text:string)=>text.replace(/^the /,'').replace(/^["“](.+)["”]$/,'$1');
const role=(word:string)=>word.startsWith('maintain')?'maintainer':'owner';

// Capture the two sides separately. A label can omit the subject in the
// answer, but cannot supply the missing subject of its own citation.
function assignment(text:string){
  const line=clean(text);
  const passive=/^(.+?) (?:(is|was) (owned|maintained) by|(belongs|belonged) to) (.+)$/.exec(line);
  if(passive)return {agent:name(passive[5]),subject:name(passive[1]),role:role(passive[3]??passive[4]),
    past:passive[2]==='was'||passive[4]==='belonged'};
  const titledAgent=/^(.+?) (is|was) (?:the )?(owner|maintainer|responsible team|owning team) (?:of|for) (.+)$/.exec(line);
  if(titledAgent)return {agent:name(titledAgent[1]),subject:name(titledAgent[4]),role:role(titledAgent[3]),past:titledAgent[2]==='was'};
  const active=/^(.+?) (owns|owned|maintains|maintained|is responsible for|was responsible for) (.+)$/.exec(line);
  if(active)return {agent:name(active[1]),subject:name(active[3]),role:role(active[2]),past:/^(?:owned|maintained|was)/.test(active[2])};
  const label=/^(?:the )?(owner|maintainer|responsible team|owning team)(?: (?:of|for) (.+?))?(?: (is|was) | *[:=] *)(.+)$/.exec(line);
  if(label)return {agent:name(label[4]),subject:label[2]&&name(label[2]),role:role(label[1]),past:label[3]==='was'};
  const titled=/^(.+?)(?:['’]s|:)? (owner|maintainer|responsible team|owning team)(?: (is|was) | *[:=] *)(.+)$/.exec(line);
  if(titled)return {agent:name(titled[4]),subject:name(titled[1]),role:role(titled[2]),past:titled[3]==='was'};
}

// Only inspect a complete, simple record or a row whose identity and
// requested field are unambiguous. Never borrow a neighboring row's value.
function record(text:string,subject:string){
  if(text.includes('|')){
    const table=citedTable(text);
    if(!table)return [];
    const matches=table.rows.filter(row=>name(clean(row[0]))===subject);
    if(matches.length!==1)return [];
    return table.labels.slice(1).map((label,i)=>subject+' '+label+': '+matches[0][i+1]);
  }
  const lines=text.trim().split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  if(lines.length<2)return [];
  const identity=/^(?:#{1,6}\s+|(?:id|name|service|project|component|module|job|queue|system|incident|issue|ticket|repository|repo|task|build|run|application)(?:[ _-](?:name|id))?\s*[:=]\s*)(.+)$/i.exec(lines[0]);
  if(!identity||name(clean(identity[1]))!==subject)return [];
  return lines.slice(1).map(line=>subject+' '+line.replace(/^[-*+] +/,''));
}

// Outside the dedicated readers, require an explicit row key and field.
// The answer must copy that cell, including identifier and unit case. A
// quotation of the entire table alone cannot bind a value to the question.
function supportedCell(question:string,answer:string,source:string){
  const table=citedTable(source);
  if(!table)return false;
  const query=normalizeResearch(question).replace(/\?$/,'').replace(/’/g,"'")
    .replace(/^(?:what|which)(?: is| are)? (?:the )?/,'');
  let match:{value:string;names:string[]}|undefined;
  for(const row of table.rows){
    const key=normalizeResearch(row[0]);
    for(let i=1;i<table.labels.length;i++){
      const field=normalizeResearch(table.labels[i]);
      const names=[key+' '+field,key+"'s "+field,field+' for '+key,field+' of '+key];
      if(!names.includes(query)&&query!==field+' is '+key+' in')continue;
      if(match)return false;
      match={value:row[i],names:[field,...names]};
    }
  }
  if(!match)return false;
  const {value,names}=match;
  const line=answer.trim();
  for(const candidate of [line,line.replace(/\.$/,'')]){
    if(candidate===value)return true;
    if(!candidate.endsWith(value))continue;
    const before=candidate.slice(0,-value.length);
    const prefix=normalizeResearch(before).replace(/’/g,"'");
    if(names.some(key=>prefix===key+':'||prefix===key+' is'&&/\s$/.test(before)))return true;
  }
  return false;
}

const ownership=/\b(?:owns|owned|owner|ownership|maintains?|maintainer|maintained|responsible for|belongs to)\b/i;
function supportedAssignment(question:string,answer:string,spans:CitedSpan[]){
  const request=prepareResponsibility(question);
  const claim=assignment(answer);
  if(!claim&&!request&&!ownership.test(answer)&&!spans.some(span=>ownership.test(span.source)))return;
  return spans.every(({source,quote})=>{
    if(clean(source)!==clean(quote))return false;
    const rows=/[\r\n]/.test(quote)&&request?record(quote,request.subject):[quote];
    const candidates=rows.filter(row=>!request||request.read(clean(row))==='supported');
    if(candidates.length!==1)return false;
    if(clean(candidates[0])===clean(answer))return true;
    const item=assignment(candidates[0]);
    if(!item?.subject||request&&item.subject!==request.subject)return false;
    if(!claim)return item.agent===name(clean(answer));
    return item.agent===claim.agent&&item.role===claim.role&&item.past===claim.past&&
      (!claim.subject||claim.subject===item.subject);
  });
}

// Demand a common span for literals and an ordered phrase outside the
// dedicated readers. A set of words would lose both order and multiplicity.
const statements=(text:string)=>text.split(/(?<=[.!?])\s+|[;\r\n]+/u);
const words=(text:string)=>(normalizeResearch(text).match(/[\p{L}\p{M}]+|\p{N}+/gu)??[])
  .filter(word=>!/^(?:a|an|the|is|are|of|for|in|on|at|to|and)$/.test(word));
function supportedStatements(answer:string,spans:CitedSpan[],facts:(text:string)=>string[],relation:boolean){
  const excerpts=spans.flatMap(({quote})=>statements(quote)).flatMap(part=>
    part.split(/,\s+(?=\p{L})|\s+(?:but|whereas|while|and)\s+(?=\p{L}[\p{L}\p{N}]*-\d)/iu)
  ).map(text=>({text,body:words(text),values:facts(text)}));
  const lines=statements(answer).filter(line=>line.trim());
  return lines.length>0&&lines.every(line=>{
    const terms=words(line),required=facts(line),anchors=researchAnchors(line);
    return excerpts.some(({text,body,values})=>(relation||terms.length>0&&body.some((_,i)=>terms.every((term,j)=>body[i+j]===term)))&&
      required.every(value=>values.includes(value))&&anchors.every(anchor=>researchAnchorMatches(anchor,text)));
  });
}

// A copied state without its subject can be true of a different object.
// Keep these simple reports together unless a specific relation is checked.
const assertion=/\b(?:enabled|disabled|available|unavailable|healthy|unhealthy|inactive|active|allowed|permitted|forbidden|passed|failed|passing|failing|supported|unsupported|paused|resumed|approved|rejected|accepted|blocked|cancelled|caused|triggered|because|due to|led to|resulted in)\b/i;
const directed=/→|←|->|<-|=>|\b(?:calls?|called|invokes?|invoked|depends? on|depended on|uses?|used|supports?|affects?|affected|sends?|sent|receives?|received|routes?|routed|forwards?|forwarded|publishes|published|reads? from|writes? to|consumes?|consumed|produces?|produced|upstream|downstream)\b/i;
export function supportsClaims(question:string,answer:string,spans:CitedSpan[],literal:RegExp){
  const anchors=researchAnchors(question);
  if(spans.some(({quote})=>anchors.some(anchor=>!researchAnchorMatches(anchor,quote))))return false;
  const table=spans.some(({source})=>source.includes('|'));
  if(table&&spans.some(({source,quote})=>source.trim()!==quote.trim()||!citedTable(source)))return false;
  const copied=spans.length===1&&answer.trim()===spans[0].source.trim()&&spans[0].quote.trim()===spans[0].source.trim();
  const duration=prepareDurationClaim(question);
  if(qualified(answer)||spans.some(span=>qualified(span.source))){
    if(table)return false;
    const request=prepareResponsibility(question)??prepareQuantity(question)??duration;
    return copied&&(!request||researchAnchorMatches({type:'quote',text:request.subject},answer));
  }
  if(!copied&&/^(?:yes|no|true|false)\b/i.test(answer.trim()))return false;
  // Unrecognized numeric spellings and concatenated units must not evade
  // comparison merely because the recognizer did not match them.
  if(!copied&&/\p{N}/u.test(answer.replace(literal,'')))return false;
  if(duration){
    // Parse the complete answer and each complete quotation independently.
    // Only the answer can omit the requested subject or metric.
    const claim=duration.read(answer,true);
    return !!claim&&spans.length>0&&spans.every(({source,quote})=>
      source.trim()===quote.trim()&&duration.read(quote)===claim);
  }
  const facts=(text:string)=>[...text.matchAll(literal)].map(([value])=>value.replace(/[ \t]/g,''));
  const request=prepareQuantity(question);
  if(request){
    const required=facts(answer);
    const bare=required.length===1&&/^\d/.test(required[0])&&required[0]===answer.trim().replace(/\.$/,'').replace(/[ \t]/g,'');
    if(!required.length||!bare&&request.read(answer)!=='supported'&&
       request.read(request.subject+' '+answer.replace(/^the /i,''))!=='supported')return false;
    return spans.every(({source,quote})=>{
      if(clean(source)!==clean(quote))return false;
      const rows=/[\r\n]/.test(quote)?record(quote,request.subject):[quote];
      const cells=rows.filter(row=>request.read(row)==='supported');
      return cells.length===1&&required.every(value=>facts(cells[0]).includes(value));
    })&&supportedStatements(answer,spans,facts,true);
  }
  const assigned=supportedAssignment(question,answer,spans);
  if(assigned===false)return false;
  if(assertion.test(answer)||spans.some(span=>assertion.test(span.source)))return !table&&copied;
  if(table&&!assigned)return spans.every(({source})=>supportedCell(question,answer,source))&&
    supportedStatements(answer,spans,facts,true);
  if(!assigned&&(directed.test(answer)||spans.some(span=>directed.test(span.source)))){
    // A shortened quote can hide a second actor, a preposition or a second
    // edge. Keep the complete relation, allowing terminal punctuation only.
    const sentence=(text:string)=>text.trim().replace(/\.$/,'');
    return spans.length===1&&sentence(answer)===sentence(spans[0].source)&&
      sentence(spans[0].quote)===sentence(spans[0].source)&&
      (copied||supportedStatements(answer,spans,facts,false));
  }
  return copied||supportedStatements(answer,spans,facts,assigned===true);
}
