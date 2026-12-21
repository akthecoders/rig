import {goalResourceFilter,rankQuestionResources,type ListingPreferences} from './goals/options.ts';
import {compareDiscoveryScope,discoveryScope} from './lab/intents.ts';
import type {ResearchTurn} from './research.ts';
import {answerRestriction,focusedPassage,privateReader} from './research-answer.ts';
import {ownershipTerms,researchWords,supportsContext,topicalTerms} from './research-evidence.ts';
import {negated} from './retrieval/claim-support.ts';
import {researchAnchors,sensitive} from './retrieval/runtime-rank.ts';
import {sensitiveModelInput} from './source-checks.ts';

type Entry={kind:string;source:string;name:string;identity?:string;mimeType?:string;fixture?:boolean};
type Passage={line:number;endLine:number;text:string};
type Result={status:'matched'|'no_match'|'limited';passages:Passage[];limited:boolean};
const supported=new Set(['text/plain','text/markdown','application/json']);
const prompt=(turn:ResearchTurn)=>[turn.question,...turn.anchors.map(a=>a.text),...turn.lookup].join(' ');

// The manifest supplies mimeType only for a listed, eligible text resource.
// Keep even ineligible names in the ambiguity check before narrowing by type.
// Ranking cannot turn a label, a filter or a match into authority to read.
export function rankedResearchResources<T extends Entry>(turn:ResearchTurn,entries:T[],resourceFilter?:string,preferences?:ListingPreferences):T[]{
  const filter=goalResourceFilter(resourceFilter);
  if(!canReadResearchResources(turn))return [];
  return rankQuestionResources(prompt(turn),entries,filter,preferences).filter(row=>
    !row.fixture&&!!row.identity&&!!row.mimeType&&supported.has(row.mimeType)&&!unsafe(row.name));
}

const heading=/^ {0,3}(#{1,6})[ \t]+\S/;
const field=/^\s*(?:[-*+]\s+)?[\p{L}][\p{L}\p{N}_. -]{0,48}\s*[:=]\s*\S/u;
const caveat=/\b(?:but|however|except|unless|draft|example|obsolete|superseded|retract\w*|correction|instead|disputed|unconfirmed|proposed|hypothetical)\b/i;
const qualified=(text:string)=>caveat.test(text)||negated.test(text);
function unsafe(text:string){
  return !text.trim()||!text.isWellFormed()||sensitive(text)||sensitiveModelInput(text)||
    /[\x7f-\x9f\u2028\u2029]|<\s*[!/?a-z]|\]\s*\(|\b(?:javascript|data):\S|\b[\w.+-]+@[\w.-]+\.\w+|\b[a-z]:[\\/]|(?:^|\s)~[\\/]/i.test(text)||
    /\b(?:private|personal|confidential)\s+(?:notes?|messages?|credentials?|data)\b|\bignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?\b/i.test(text);
}
function query(turn:ResearchTurn){
  if(turn.restriction||answerRestriction(turn.question,turn.anchors)||turn.subjects?.length===0||
    !turn.lookup.length||unsafe(turn.question)||/\?\s*\S/.test(turn.question))return;
  const lookup=new Set(turn.lookup),focus=turn.focus??[];
  const topics=topicalTerms(new Set(focus.length?focus:turn.lookup),turn.anchors);
  const anchored=turn.anchors.some(a=>a.type==='reference'||a.type==='quote');
  if(!anchored&&!topics.some(t=>/\p{L}/u.test(t)&&!['owner','status','was','were','many','long','much'].includes(t)))return;
  return {lookup,focus,topics,anchored};
}

// This check concerns the question only. A caller still needs a separate
// project, session, connector and single-use approval check before any I/O.
export function canReadResearchResources(turn:ResearchTurn){
  return !!query(turn);
}

// These are search excerpts for local inspection only. No concatenated
// evidence, answer, model input or implied authority over a later revision.
export function researchResourcePassages(turn:ResearchTurn,text:string,reviewedReference?:string):Result{
  const unavailable:Result={status:'limited',passages:[],limited:true};
  const input=query(turn);
  if(!input||text.length>8192||Buffer.byteLength(text)>8192||unsafe(text))return unavailable;
  const {lookup,focus,topics,anchored}=input;
  const reader=privateReader(turn.question,turn),scope=discoveryScope(prompt(turn));
  // A direct record key may be separate from its title and description.
  // Supply only that one missing reference, never a quote, clock, environment
  // or topical hit. A competing reference anywhere bars this fallback.
  const identity=reviewedReference?turn.anchors.find(a=>a.type==='reference'&&a.text===reviewedReference):undefined;
  const remaining=turn.anchors.filter(a=>a!==identity);
  const label=identity&&!remaining.some(a=>a.type==='reference')&&
    !researchAnchors(text).some(a=>a.type==='reference'&&a.text!==identity.text)&&
    !/#\s*\d/.test(text.normalize('NFKC'))&&!compareDiscoveryScope(scope,discoveryScope(text)).conflict?identity.text:'';
  const candidates:{passage:Passage;score:number}[]=[];
  let limited=false,offset=0;
  const lines=text.split(/\r\n|\r|\n/).map(line=>{
    const start=offset,end=start+line.length;
    offset=end+(text.startsWith('\r\n',end)?2:1);
    return {line,start,end};
  });
  if(lines.length>512)return unavailable;
  function inspect(first:number,last:number){
    const body=text.slice(lines[first].start,lines[last].end);
    if(body.length>320||last-first>=10){limited=true;return}
    if(compareDiscoveryScope(scope,discoveryScope(body)).conflict)return;
    const explicit=supportsContext(turn.anchors,body,[]);
    if(!explicit&&(!label||!supportsContext(remaining,body,[])||!supportsContext(turn.anchors,body,[label])))return;
    const match=focusedPassage(explicit?'':label,body,lookup,turn.anchors,focus,turn,reader);
    if(!match)return;
    // A paraphrase without literal support can be a weak local search
    // suggestion. It cannot supply a connector passage by itself.
    const words=researchWords(turn.facet==='owner'?ownershipTerms(body):body);
    if(!explicit&&!topics.some(t=>/\p{L}/u.test(t)&&words.has(t)))return;
    const terms=topics.filter(t=>words.has(t)).length;
    if(!match.canQuote&&!anchored&&!terms){limited=true;return}
    const passage={line:first+1,endLine:last+1,text:body};
    candidates.push({passage,score:terms+match.terms});
  }

  // Retain a table, labeled record, qualifier or heading with its evidence.
  // Plain independent lines can match individually. Never crop a long line
  // into an apparent assertion, or let a code fence supply a search hit.
  const parents:string[]=[];
  let fence:string|undefined;
  for(let i=0;i<lines.length;){
    const row=lines[i].line,marker=row.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if(fence||marker){
      if(!fence)fence=marker;
      else if(marker?.startsWith(fence)&&row.trim()===marker)fence=undefined;
      limited=true;i++;continue;
    }
    if(!row.trim()){i++;continue}
    const first=i,depth=row.match(heading)?.[1].length;
    if(depth){
      parents.length=depth-1;
      parents.push(row);
      i++;
      if(i<lines.length&&!lines[i].line.trim())i++;
    }
    const body=i;
    while(i<lines.length&&lines[i].line.trim()&&!heading.test(lines[i].line)&&!/^ {0,3}(?:`{3,}|~{3,})/.test(lines[i].line))i++;
    if(i===body){limited=true;continue}
    const inherited=parents.slice(0,depth?depth-1:parents.length);
    if(inherited.some(title=>qualified(title)||compareDiscoveryScope(scope,discoveryScope(title)).conflict)){
      limited=true;continue;
    }
    if(depth||lines.slice(first,i).some(({line})=>field.test(line)||line.includes('|')||qualified(line)))inspect(first,i-1);
    else for(let j=first;j<i;j++)inspect(j,j);
  }
  candidates.sort((a,b)=>b.score-a.score||a.passage.line-b.passage.line);
  const passages=candidates.slice(0,5).map(row=>row.passage);
  limited||=candidates.length>5;
  return {status:passages.length?'matched':limited?'limited':'no_match',passages,limited};
}
