// Pure snapshot scoring shared by private research and the isolated comparison.
// Callers supply only authorized text. This module has no database, file, model
// or transport dependency and never grants access based on a match.
export const snapshotByteLimit=1024*1024;
export const resultLimit=16;

// Defense in depth for ordinary private text. Never search credential stores,
// code, raw notes, source payloads, comments, drafts or assistant conversations.
// Skip the whole item including its title on suspicion. This heuristic cannot
// identify arbitrary unlabeled secrets in otherwise ordinary saved prose.
export function sensitive(s:string){
  const value=s.normalize('NFKC').toLowerCase();
  return /[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)||
    /(?:authorization|credentials?|password|passwd|passphrase|bearer|secret|api[ _-]?key|private[ _-]?key|access[ _-]?key|token|cookie)\b/u.test(value)||
    /(?:\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|akia|asia)[\w-]{8,}|[a-z0-9_+=/-]{32}|:\/\/|\/(?:users|home|private|var|tmp)\/)/u.test(value);
}

const glue=new Set('a an and are can could did do does else for from give have how in is it its me my of on or our please search show tell that the them there these this those to we what when where which who why with would you about find'.split(' '));
const wordPattern=/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu;
const referencePattern=/(?<![\p{L}\p{N}_.@+-])(?:[\p{L}\p{N}_.+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}|[\p{L}][\p{L}\p{N}]{1,15}-\d+[a-z]?)(?![\p{L}\p{N}_@+-])/giu;
const clockPattern=/\b(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s*(?:am|pm|utc|z))?\b/gi;
const environmentPattern=/\b(?:in|on|against|within)\s+(?:the\s+)?(production|staging|sandbox|development)\b|\b(production|staging|sandbox|development)\s+(?:environment|cluster|deployment)\b/gi;
export const normalizeResearch=(text:string)=>text.normalize('NFKC').toLowerCase().replace(/[\u2010-\u2015]/g,'-').replace(/\s+/gu,' ').trim();
function terms(q:string){
  return [...new Set((normalizeResearch(q).match(wordPattern)??[])
    .filter(w=>!glue.has(w)))].slice(0,8);
}
const temporal=/^(?:now|current(?:ly)?|latest|today)$/i;
const followUp=/^\s*(?:(?:and\s+)?(?:what about|how about)\b|(?:and\s+)?(?:is|are|was|were|does|did|can|could|will|would|has|have|how is|why is|when did)\s+(?:it|that|they|those|this|there)\b|and in\b|what else\b)/i;
export type ResearchAnchor={type:'reference'|'quote'|'clock'|'environment';text:string};
export function researchAnchors(text:string):ResearchAnchor[]{
  const anchors:ResearchAnchor[]=[];
  const normalized=normalizeResearch(text);
  for(const [reference] of normalized.matchAll(referencePattern))anchors.push({type:'reference',text:reference});
  for(const [,straight,curly] of text.matchAll(/"([^"\r\n]+)"|“([^”\r\n]+)”/gu)){
    const quote=normalizeResearch(straight??curly);
    if(quote)anchors.push({type:'quote',text:quote});
  }
  for(const [clock] of normalized.matchAll(clockPattern))anchors.push({type:'clock',text:clock.replace(/\s/g,'')});
  for(const [,prefix,suffix] of normalized.matchAll(environmentPattern))anchors.push({type:'environment',text:prefix??suffix});
  return [...new Map(anchors.map(anchor=>[anchor.type+'\0'+anchor.text,anchor])).values()];
}

export function researchAnchorMatches(anchor:ResearchAnchor,text:string){
  const body=normalizeResearch(text);
  if(anchor.type==='reference')
    return [...body.matchAll(referencePattern)].some(([reference])=>reference===anchor.text);
  if(anchor.type==='clock')
    return [...body.matchAll(clockPattern)].some(([clock])=>clock.replace(/\s/g,'')===anchor.text);
  const word=/[\p{L}\p{M}\p{N}_]/u;
  for(let start=body.indexOf(anchor.text);start>=0;start=body.indexOf(anchor.text,start+1)){
    const end=start+anchor.text.length;
    const before=Array.from(body.slice(Math.max(0,start-2),start)).at(-1)??'';
    const after=Array.from(body.slice(end,end+2))[0]??'';
    if(!(word.test(anchor.text[0])&&word.test(before))&&!(word.test(anchor.text.at(-1)!)&&word.test(after)))return true;
  }
  return false;
}

type PreparedSubject={question:string;words:string[];lookup:string[];anchors:ResearchAnchor[]};
export function prepareSubject(question:string,previousWords?:string[],previousAnchors:ResearchAnchor[]=[]):PreparedSubject|{error:string}{
  if(sensitive(question))return {error:'Use a short question without credentials, URLs or private paths.'};
  const explicit=researchAnchors(question);
  const follow=!!previousWords&&!explicit.some(anchor=>anchor.type==='reference'||anchor.type==='quote')&&followUp.test(question);
  const oldQualifiers=previousAnchors.filter(anchor=>anchor.type==='environment'||anchor.type==='clock');
  const replaced=oldQualifiers.filter(anchor=>explicit.some(newAnchor=>newAnchor.type===anchor.type));
  const anchors=follow?[...previousAnchors.filter(anchor=>!replaced.includes(anchor)),...explicit]:explicit;
  if(anchors.length>8)return {error:'Use up to eight explicit search constraints.'};
  const obsolete=new Set(replaced.flatMap(anchor=>terms(anchor.text)));
  const inherited=follow?previousWords?.filter(word=>!obsolete.has(word)&&!temporal.test(word))??[]:[];
  const anchoredWords=new Set(anchors.flatMap(anchor=>terms(anchor.text)));
  const words=[...new Set([...anchoredWords,...terms(question),...inherited])].slice(0,8);
  const lookup=words.filter(w=>anchoredWords.has(w)||!temporal.test(w));
  if(!lookup.length||lookup.join(' ').length>120||sensitive(lookup.join(' ')))return {error:'Name the subject you want to research.'};
  return {question,words,lookup,anchors};
}

function hits(text:string,lookup:Set<string>){
  const tokens=normalizeResearch(text).match(wordPattern)??[];
  return [...new Set(tokens.filter(word=>lookup.has(word)))];
}

function excerpts(line:string,lookup:Set<string>){
  const text=line.trim();
  if(text.length<=320)return [text];
  const offsets=[0],word=/[\p{L}\p{M}\p{N}_]/u;
  for(const match of text.matchAll(wordPattern)){
    if(!lookup.has(normalizeResearch(match[0])))continue;
    const start=Math.max(0,match.index-64);
    if(start-offsets.at(-1)!>=128)offsets.push(start);
    if(offsets.length===32)break;
  }
  return offsets.map(offset=>{
    let start=offset,end=Math.min(text.length,offset+320);
    while(start<end&&start>0&&word.test(text[start-1])&&word.test(text[start]))start++;
    while(end>start&&end<text.length&&word.test(text[end-1])&&word.test(text[end]))end--;
    return text.slice(start,end).trim().toWellFormed();
  });
}

export function researchPassage(name:string,text:string,lookup:Set<string>,anchors:ResearchAnchor[]=[]){
  if(sensitive(name))return;
  const names=hits(name,lookup);
  const remaining=anchors.filter(anchor=>!researchAnchorMatches(anchor,name));
  const lines=text.split(/\r\n|\r|\n/u);
  let best:{terms:number;excerpt:string;line:number}|undefined;
  for(const [index,line] of lines.entries()){
    if(!hits(line,lookup).length||sensitive(lines.slice(Math.max(0,index-1),index+2).join('\n'))||
      remaining.some(anchor=>!researchAnchorMatches(anchor,line)))continue;
    for(const excerpt of excerpts(line,lookup)){
      const found=hits(excerpt,lookup);
      if(!found.length||remaining.some(anchor=>!researchAnchorMatches(anchor,excerpt)))continue;
      const count=new Set([...names,...found]).size;
      if(!best||count>best.terms)best={terms:count,excerpt,line:index+1};
    }
  }
  return best;
}

// Saved work is already required to match all lookup terms. Stable ties
// keep the source order when no title distinguishes the passages.
export function orderResearchHits<T extends {title:string;terms?:number}>(hits:T[],termCount:number){
  return hits.sort((a,b)=>(b.terms??termCount)-(a.terms??termCount)||a.title.localeCompare(b.title));
}

type Passage={id:string;text:string;tool:string};

// Cold, single-scope comparison. The supplied documents do not have titles,
// so IDs, tool names and other metadata cannot contribute to lexical scores.
// This covers the snapshot branch, without the separate private head query.
export function runtimeCandidates(question:string,visible:readonly Passage[]):Passage[]{
  if(typeof question!=='string'||question.length>600||!question.isWellFormed()||[...question].length>300)return [];
  const subject=prepareSubject(question);
  if('error' in subject)return [];
  const lookup=new Set(subject.lookup);
  const hits:{title:string;terms:number;passage:Passage}[]=[];
  let bytes=0;
  for(const {id,text,tool} of visible){
    bytes+=Buffer.byteLength(text);
    if(bytes>snapshotByteLimit)break;
    const match=researchPassage('',text,lookup,subject.anchors);
    if(match)hits.push({title:'',terms:match.terms,passage:{id,text:match.excerpt,tool}});
  }
  return orderResearchHits(hits,subject.lookup.length).slice(0,resultLimit).map(hit=>hit.passage);
}

export function runtimeRank(question:string,visible:readonly Passage[]):string[]{
  return runtimeCandidates(question,visible).slice(0,3).map(passage=>passage.id);
}
