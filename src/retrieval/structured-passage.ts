import {normalizeResearch,researchAnchorMatches,researchAnchors,sensitive,type ResearchAnchor} from './runtime-rank.ts';
import {ownershipTerms,researchWords,supportsContext,topicalTerms} from '../research-evidence.ts';

export type EvidenceMatch={line:number;excerpt:string;terms:number;canQuote?:boolean;competingPassages?:boolean};

type Context={ownership:boolean;describesSubject:(text:string)=>boolean;uncertain:RegExp};
const heading=/^ {0,3}(#{1,6})[ \t]+\S/;
const fence=/^ {0,3}(`{3,}|~{3,})/;
const field=/^\s*(?:[-*+]\s+)?([\p{L}][\p{L}\p{N}_. -]{0,48}?)\s*[:=]\s*\S/u;
const identity=/^(?:id|name|service|project|component|module|job|queue|system|incident|issue|ticket|repository|repo|task|build|run|application)(?:[ _-](?:name|id))?$/i;
const caveat=/…|\.\.\.|\b(?:draft|example|obsolete|superseded|deprecated|withdrawn|retracted|correction|instead|except|unless|former|previous|disputed|unassigned|unspecified|tbd|none|missing|either|or|unresolved|conflict|replaced|revised)\b/i;

function fieldName(line:string){
  return line.replace(/\*\*|__|`/g,'').match(field)?.[1].toLowerCase();
}
function cells(line:string){
  return line.trim().replace(/^\||\|$/g,'').split('|').map(cell=>cell.trim());
}
const duplicate=(labels:string[])=>new Set(labels.map(normalizeResearch)).size!==labels.length;

// A citation carries the original table, including rows that did not match
// the search. Reconstruct it before accepting any claim about a single cell.
export function citedTable(text:string){
  const lines=text.trim().split(/\r\n?|\n/);
  if(lines.length>10||caveat.test(text)||text.includes('\\|'))return;
  if(heading.test(lines[0])){
    lines.shift();
    if(!lines[0]?.trim())lines.shift();
  }
  if(lines.length<3||lines.some(line=>!line.includes('|')))return;
  const [labels,separator,...rows]=lines.map(cells);
  if(labels.length<2||duplicate(labels)||labels.some(label=>!label)||
    separator.length!==labels.length||separator.some(value=>!/^:?-+:?$/.test(value))||
    rows.some(row=>row.length!==labels.length||row.some(value=>!value))||
    duplicate(rows.map(row=>row[0])))return;
  return {labels,rows};
}

// A structured search result remains one verbatim slice of one revision.
// Never manufacture a statement from a header and value, splice distant
// rows together, or give a multi-line result authority to answer directly.
export function structuredPassage(text:string,lines:string[],lookup:Set<string>,anchors:ResearchAnchor[],
  focus:string[],{ownership,describesSubject,uncertain}:Context,plain?:EvidenceMatch):EvidenceMatch|undefined{
  if(lines.length<2||!/[#|:=]/.test(text))return plain;
  const topics=topicalTerms(focus.length?new Set(focus):lookup,anchors).filter(t=>t!=='was'&&t!=='were');
  if(!topics.length&&!anchors.length)return plain;
  const tokens=(line:string)=>researchWords(ownership?ownershipTerms(line):line);
  const qualified=(line:string)=>uncertain.test(line)||caveat.test(line);
  const matches=(parts:string[])=>{
    const body=parts.join('\n');
    const words=tokens(body);
    return topics.every(t=>words.has(t))&&describesSubject(body)&&supportsContext(anchors,body,[])&&
      anchors.every(a=>parts.some(part=>researchAnchorMatches(a,part)));
  };
  const relevant=(line:string)=>{
    const words=tokens(line);
    return topics.some(t=>words.has(t))||anchors.some(a=>researchAnchorMatches(a,line));
  };
  let selected:EvidenceMatch|undefined,blocked=false,containsPlain=false;
  const at=(start:number,end:number)=>!!plain&&plain.line>start&&plain.line<=end;
  // Track raw offsets so CRLF and mixed line endings survive review.
  let cursor=0,offset=0,tail=0;
  function advance(){
    tail=offset+lines[cursor++].length;
    offset=tail+(text.startsWith('\r\n',tail)?2:1);
  }
  const qualifications:boolean[]=[];
  while(cursor<lines.length){
    const start=cursor,begin=offset;
    const marker=lines[start].match(fence)?.[1];
    if(marker){
      advance();
      while(cursor<lines.length){
        const closes=lines[cursor].trim().startsWith(marker);
        advance();
        if(closes)break;
      }
      if(at(start,cursor))blocked=true;
      continue;
    }
    const depth=lines[start].match(heading)?.[1].length;
    const title=depth?lines[start]:'';
    if(depth)qualifications.length=depth-1;
    const inherited=qualifications.some(Boolean);
    if(depth){
      // A nested section cannot silently drop an enclosing qualifier.
      qualifications.push(qualified(title)||sensitive(title)||!!researchAnchors(title).length||
        /\b(?:staging|production|sandbox|development)\b/i.test(title));
      advance();
      if(cursor<lines.length&&!lines[cursor].trim())advance();
    }
    const first=cursor;
    const key=first<lines.length?fieldName(lines[first]):undefined;
    const record=!!key&&identity.test(key);
    const table=lines[first]?.includes('|')&&lines[first+1]?.includes('|')&&
      cells(lines[first+1]).every(cell=>/^:?-+:?$/.test(cell));
    if(!title&&!record&&!table){advance();continue}
    while(cursor<lines.length&&lines[cursor].trim()&&!heading.test(lines[cursor])&&!fence.test(lines[cursor])){
      if(record&&cursor>first&&fieldName(lines[cursor])===key)break;
      advance();
    }
    const end=cursor,inside=at(start,end);
    if(end<=first||end-start<2||end-start>10||tail-begin>320){
      if(inside&&(title||table||end-start>1))blocked=true;
      continue;
    }
    const excerpt=text.slice(begin,tail);
    const body=lines.slice(first,end);
    if(sensitive(lines.slice(Math.max(0,start-1),end+1).join('\n'))){
      if(inside)blocked=true;
      continue;
    }
    let ambiguous=qualified(excerpt)||inherited;
    if(table){
      const labels=cells(body[0]),rows=body.slice(2);
      const matched=rows.filter(row=>matches([title,body[0],row])&&relevant(row));
      if(!matched.length){
        if(inside)blocked=true;
        continue;
      }
      ambiguous||=labels.length<2||matched.length!==1||duplicate(labels)||body.some(line=>{
        const row=cells(line);
        return row.length!==labels.length||row.some(value=>!value)||line.includes('\\|');
      });
    }else{
      // A heading scopes only its first paragraph. Bare fields must start
      // with an explicit record identity. Never bridge unrelated paragraphs.
      const subject=record?body[0]:title;
      if(!relevant(subject)||!matches([title,...body])){
        if(inside&&(plain?.line===start+1||ambiguous||record))blocked=true;
        continue;
      }
      const labels=body.map(fieldName).filter((label):label is string=>!!label);
      ambiguous||=duplicate(labels)||labels.filter(label=>identity.test(label)).length>1||
        (record||labels.length>0)&&labels.length!==body.length||body.some(line=>line.includes('|'));
    }
    if(!supportsContext(anchors,excerpt,[])){
      if(inside)blocked=true;
      continue;
    }
    containsPlain||=inside;
    blocked||=ambiguous||!!selected&&selected.excerpt!==excerpt;
    const words=researchWords(excerpt);
    selected??={line:start+1,excerpt,terms:[...lookup].filter(t=>words.has(t)).length,canQuote:false};
  }
  if(plain?.competingPassages||plain?.canQuote&&!containsPlain&&selected)blocked=true;
  const result=selected??plain;
  return result&&blocked?{...result,canQuote:false,competingPassages:true}:result;
}
