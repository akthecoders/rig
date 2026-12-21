import {differences,statement,type Statement} from '../evidence-comparison.ts';
import {researchAnchors} from '../retrieval/runtime-rank.ts';
import {criterionWords,researchPassage,researchWords,topicalTerms} from '../research-evidence.ts';
import {digest, fail, isRecord, only, textField, type Data} from '../contracts.ts';

export type Criterion = {
  type:'contains'|'absent'|'research'|'human';
  query:string;
  sourceIds?:string[];
  sourceKind?:string;
  maxAgeSeconds?:number;
  after?:number;
  crossCheck?:true;
};
export type Source = {id:string;name:string;kind:string;revision:string;bytes:number;complete?:boolean;read:()=>string};
export type Observation = {sourceId:string;revision:string;criterionId:string;observedAt:number;line:number;column:number;qualified?:1|2;spanLength?:number;requires?:string;statement?:Statement};
export type Budget = {calls:number;bytes:number;spentCalls:number;spentBytes:number};
export type Verdict = 'satisfied'|'disproved'|'unknown';
export const criterionId = (c:Criterion) => digest(c);
export const maximum = {calls:12,bytes:2*1024*1024,observation:256*1024,nodes:6};
function integer(value:unknown,min:number,max:number){
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)fail(400,'Invalid goal limit.');
  return value;
}
export function newBudget(value:unknown):Budget{
  if(value!==undefined)only(value as Data,'calls bytes');
  const v=value as Data|undefined;
  return {calls:integer(v?.calls===undefined?12:v.calls,1,12),bytes:integer(v?.bytes===undefined?maximum.bytes:v.bytes,1,maximum.bytes),spentCalls:0,spentBytes:0};
}
function ids(v:unknown,max:number){
  if(!Array.isArray(v)||v.length<1||v.length>max)fail(400,'Choose a bounded list of source references.');
  const entries=v.map(s=>textField(s,220));
  if(new Set(entries).size!==entries.length)fail(400,'Repeated source reference.');
  return entries;
}
// Source kinds are literal selectors in the engineer's instruction. A noun
// mentioned elsewhere (for example "a test for logs") is never a scope grant.
const kindAliases=new Map<string,string>([
  ['log','logs'],['logs','logs'],['metric','metrics'],['metrics','metrics'],
  ['contract','contract'],['contracts','contract'],['test','test'],['tests','test'],
  ['ticket','ticket'],['tickets','ticket'],['source','source'],['source code','source'],
  ['ci','ci'],['release','release'],['releases','release'],['pager','pager'],
  ['directory','directory'],['decision','decision'],['decisions','decision']
]);
export function researchClause(clause:string):Criterion{
  const selected=/^(?:check|inspect|read|review|search|verify)\s+(?:the\s+)?([a-z]+(?: code)?)\s+for\s+([\s\S]+)$/iu.exec(clause);
  if(selected){
    const sourceKind=kindAliases.get(selected[1].toLowerCase());
    if(sourceKind)return {type:'research',query:selected[2].trim(),sourceKind};
  }
  return {type:'research',query:clause};
}

function maskedOutcome(outcome:string){
  // Mask quoted text without changing UTF-16 offsets so a semicolon or an
  // action phrase inside a literal cannot split it. Unclosed quotes stay whole.
  const masked=outcome.replace(/"(?:\\[\s\S]|[^"\\])*"|“[^”]*”|(`+)[\s\S]*?\1(?!`)|(?<![\p{L}\p{N}])'(?:\\[\s\S]|[^'\\])*'/gu,
    literal=>'#'.repeat(literal.length));
  if(!/["“”`]|(?<![\p{L}\p{N}])'/u.test(masked))return masked;
}
const readVerb='(?:check|verify|inspect|compare|trace|find|review|read|search|identify)';
const separator=new RegExp(String.raw`\s*(?:;|\n)\s*|,?\s+(?:and then|then|after that)\s+|,?\s+(?:and(?: also)?|also)\s+(?=${readVerb}\b)`,'giu');
function researchClauses(outcome:string):string[]{
  const masked=maskedOutcome(outcome);
  if(!masked||condition.test(masked))return [outcome];
  let start=0;
  const clauses:string[]=[];
  for(const match of masked.matchAll(separator)){
    clauses.push(outcome.slice(start,match.index).trim());
    start=match.index+match[0].length;
  }
  clauses.push(outcome.slice(start).trim());
  return clauses.length<=6&&clauses.every(c=>c.length>=3)?clauses:[outcome];
}

// An "after" edge is a positive prerequisite on one previous check. Do
// not infer predicates, negative branches or dependencies on multiple
// checks. Plain sequencing words retain their ordinary list semantics.
const readCommand=new RegExp(String.raw`(?:^|[,;:.\n]|\b(?:then|and|after that|otherwise|else)\b)\s*(?:please\s+)?${readVerb}\s+`,'iu');
const condition=/(?:^|[;,\n.]|\b(?:then|and|but|after that)\b)\s*(?:if|unless|otherwise|else)\b|\bonly\s+(?:if|when|after)\b|\bif\s+(?:not|unconfirmed|false|absent|missing)\b/iu;
const affirmative=new RegExp(String.raw`\b(?:only\s+)?if\s+(?:(?:it|this|that)\s+(?:is|was)\s+)?(?:confirmed|verified|satisfied|true|found|present|supported|so)\b[\s,:]+(?:then\s+)?(?=${readVerb}\s+)`,'giu');
function clarify():never{
  fail(400,'Clarify which check must be satisfied first. Use "then only if confirmed" between two searches or set an explicit prerequisite.');
}
export function conditionalChecks(outcome:string):string[]|undefined{
  const masked=maskedOutcome(outcome);
  if(!masked)return;
  const steps:string[]=[];
  let start=0;
  for(const marker of masked.matchAll(affirmative)){
    const before=masked.slice(start,marker.index).replace(/(?:\b(?:and then|then|after that|and|but)\s*)?[;,.]?\s*$/iu,'')
      .replace(/[;,.]\s*$/u,'');
    steps.push(outcome.slice(start,start+before.length).trim());
    start=marker.index+marker[0].length;
  }
  if(!steps.length){
    const guard=condition.exec(masked);
    if(guard){
      const rest=masked.slice(guard.index+guard[0].length);
      if(readCommand.test(rest)||readCommand.test(masked)&&masked.search(separator)>=0||
         /\b(?:check|inspect|read|review|search|verify)\s+(?:the\s+)?[a-z]+(?: code)?\s+for\s+/iu.test(rest))clarify();
    }
    return;
  }
  steps.push(outcome.slice(start).trim());
  if(steps.length>6||steps.some(step=>{
    const text=maskedOutcome(step);
    return !text||step.length<3||text.search(separator)>=0||condition.test(text)||!readCommand.test(text);
  }))clarify();
  return steps;
}
export function researchCriteria(outcome:string):Criterion[]{
  const steps=conditionalChecks(outcome);
  if(steps)return steps.map((step,index)=>({...researchClause(step),...(index>0&&{after:index})}));
  const rows=researchClauses(outcome).map(researchClause);
  return [...new Map(rows.map(row=>[criterionId(row),row])).values()];
}

// Older heads inferred automatic criteria by comparing with this exact v1
// projection. Never discard an old source selector, age bound or custom query.
export function legacyAutomaticCriteria(outcome:string,stored:Criterion[]){
  const clauses=/["`“”]/u.test(outcome)?[outcome]:outcome.split(/(?:\s*(?:;|\n)\s*|,?\s+(?:and then|then|after that|also check)\s+)/iu);
  const distinct=[...new Set(clauses.map(c=>c.trim()).filter(Boolean))];
  const queries=distinct.length>=2&&distinct.length<=6&&distinct.every(c=>c.length>=3)?distinct:[outcome];
  return digest(stored)===digest(queries.map(query=>({type:'research',query})));
}
export function criteria(input:unknown,outcome:string):Criterion[]{
  if(input===undefined)return researchCriteria(outcome);
  if(!Array.isArray(input)||!input.length||input.length>6)fail(400,'Choose one to six observable criteria.');
  const parsed=input.map((row:unknown,index:number):Criterion=>{
    if(!isRecord(row))fail(400,'Expected a typed criterion.');
    only(row,'type query sourceKind sourceIds maxAgeSeconds after crossCheck');
    if(!['contains','absent','human','research'].includes(row.type))fail(400,'Unknown goal criterion.');
    const criterion:Criterion={type:row.type,query:textField(row.query,2000)};
    if(row.after!==undefined)criterion.after=integer(row.after,1,index);
    if(row.crossCheck!==undefined){
      if(row.crossCheck!==true||criterion.type!=='research')fail(400,'Compare passages only for a research check.');
      criterion.crossCheck=true;
    }
    if(row.sourceIds!==undefined)criterion.sourceIds=ids(row.sourceIds,24).sort();
    if(row.sourceKind!==undefined)criterion.sourceKind=textField(row.sourceKind,60);
    if(row.maxAgeSeconds!==undefined)criterion.maxAgeSeconds=integer(row.maxAgeSeconds,1,86400*30);
    return criterion;
  });
  if(new Set(parsed.map(criterionId)).size!==parsed.length)fail(400,'Repeated criterion.');
  return parsed;
}
export function proposal(value:unknown):string[]{
  if(value===undefined)return [];
  if(!isRecord(value))fail(400,'Expected a versioned proposal.');
  only(value,'version sourceIds');
  if(value.version!==1)fail(400,'Unsupported proposal version.');
  return ids(value.sourceIds,6);
}
const stopwords=new Set('a an are as at be by can did do does for from how i in into is it me of on or our that the their there this to we what which who why will with would and please find show'.split(' '));
const terms=(s:string)=>new Set((s.toLowerCase().match(/[\p{L}\p{N}_]+/gu)??[]).filter(w=>!stopwords.has(w)));
function matches(query:Set<string>,text:string){
  let count=0;
  for(const word of terms(text))if(query.has(word))count++;
  return count;
}
// Mapped snapshots retain their catalog kind. Only the automatic natural
// language selector can include mapped code by its file extension.
export function selectedSource(c:Criterion,s:Source,automatic=false){
  // A connector snapshot is an untrusted account for a human-reviewed
  // research question. It cannot prove a check or impersonate a named source.
  if(s.kind==='mcp')return c.type==='research'&&!c.sourceIds&&!c.sourceKind&&!c.maxAgeSeconds;
  if(c.sourceIds&&!c.sourceIds.includes(s.id))return false;
  if(!c.sourceKind||c.sourceKind===s.kind)return true;
  return automatic&&c.type==='research'&&c.sourceKind==='source'&&s.kind==='file'&&
    /\.(?:[cm]?[jt]sx?|pyi?|go|rs|swift|java|kt|kts|c|cc|cpp|h|hpp|cs|rb|php|scala|proto|sh)$/i.test(s.name);
}

export function observe(c:Criterion,s:Omit<Source,'read'>,body:string,now:number):Observation{
  const hit=findEvidence(c,s,body,now);
  if(hit.line&&c.type==='research'){
    const line=body.split(/\r\n|\n|\r/)[hit.line-1];
    const report=statement(line.slice(hit.column-1,hit.column-1+(hit.spanLength??270)));
    if(report)hit.statement=report;
  }
  return hit;
}
function findEvidence(c:Criterion,s:Omit<Source,'read'>,body:string,now:number):Observation{
  let line=0,column=0;
  if(c.type==='research'){
    const anchors=researchAnchors(c.query);
    const lines=body.split(/\r\n|\n|\r/);
    const hit=researchPassage(s.name,body,criterionWords(c.query),anchors);
    const position=hit?lines[hit.line-1].indexOf(hit.excerpt):-1;
    return {sourceId:s.id,revision:s.revision,criterionId:criterionId(c),observedAt:now,qualified:2,
      line:hit&&position>=0?hit.line:0,column:position+1,...(hit&&position>=0&&{spanLength:hit.excerpt.length})};
  }else{
    const at=body.indexOf(c.query);
    if(at>=0){
      const prefix=body.slice(0,at).split(/\r\n|\n|\r/);
      line=prefix.length;column=prefix.at(-1)!.length+1;
    }
  }
  return {sourceId:s.id,revision:s.revision,criterionId:criterionId(c),observedAt:now,line,column};
}

export function assess(criteria:Criterion[],sources:Source[],observations:Observation[],now:number,automatic=false){
  return criteria.map(c=>{
    const key=criterionId(c);
    const eligible=sources.filter(s=>selectedSource(c,s,automatic));
    const searchable=c.type!=='research'||researchAnchors(c.query).length>0||topicalTerms(criterionWords(c.query),[]).length>0;
    const scoped=observations.filter(o=>o.criterionId===key&&(c.type!=='research'||o.qualified===2)&&
      eligible.some(s=>s.id===o.sourceId&&s.revision===o.revision));
    const current=scoped.filter(o=>o.observedAt<=now&&(!c.maxAgeSeconds||now-o.observedAt<c.maxAgeSeconds*1000));
    const pending=searchable?eligible.filter(s=>!current.some(o=>o.sourceId===s.id)):[];
    const matched=current.filter(o=>o.line>0);
    const kinds=new Map(eligible.map(s=>[s.id,s.kind]));
    const scopeOpen=c.type==='research'&&!c.sourceKind&&!c.sourceIds;
    if(scopeOpen){
      const originals=new Set(matched.filter(o=>kinds.get(o.sourceId)!=='ticket'&&o.statement).map(o=>o.statement!.passage));
      const copy=(o:Observation)=>Number(kinds.get(o.sourceId)==='ticket'&&!!o.statement&&originals.has(o.statement.passage));
      matched.sort((a,b)=>copy(a)-copy(b));
    }
    const conflicts=differences(matched.map(o=>o.statement));
    const distinct=new Set(matched.flatMap(o=>o.statement?[o.statement.passage]:[])).size;
    const complete=!!c.sourceIds&&current.length===c.sourceIds.length&&eligible.every(s=>s.complete!==false);
    let status:Verdict='unknown';
    let reason='Review the missing snapshot evidence.';
    if(c.type==='human'){
      reason='This criterion requires a decision by the engineer.';
    }else if(c.type==='research'){
      const unavailable=(c.sourceIds?.length??eligible.length)-eligible.length;
      const coverage=current.length+' of '+(c.sourceIds?.length??eligible.length)+' '+
        (c.sourceIds?'named':c.sourceKind?c.sourceKind:'available')+' snapshots checked.';
      if(!searchable){
        reason='Name a subject for this research check, or use an exact-text criterion for literal wording.';
      }else if(!eligible.length&&!c.sourceIds){
        reason=c.sourceKind?'No available snapshot has the requested kind '+c.sourceKind+'.':'No snapshots are available in the current scope.';
      }else{
        reason=coverage+' '+(matched.length?'Review the cited lines to decide the outcome.':'No relevant lines have been observed.');
        if(c.crossCheck)reason+=' '+distinct+' distinct comparable passages. '+(distinct<2?'A second distinct account is missing.':'Check whether these sources are independent.');
        if(conflicts.length)reason+=' Reported values or states differ in citations '+conflicts.map(i=>i+1).join(', ')+'. Compare time, revision and scope before deciding.';
        if(unavailable>0)reason+=' Unavailable named snapshots: '+unavailable+'.';
        if(current.some(o=>eligible.some(s=>s.id===o.sourceId&&s.complete===false)))reason+=' Some checked snapshots contain partial evidence.';
      }
    }else if(matched.length){
      status=c.type==='contains'?'satisfied':'disproved';
      reason='An authorized snapshot contains the exact text.';
    }else if(complete){
      status=c.type==='absent'?'satisfied':'disproved';
      reason='Every explicitly named snapshot was checked for the exact text.';
    }else if(!pending.length){
      reason=eligible.some(s=>s.complete===false)?'The source projection is incomplete. Absence requires complete snapshots.':c.sourceIds?'One or more required snapshots are unavailable.':'Select the complete source set before concluding absence.';
    }
    const evidence=(matched.length?matched:current).slice(0,24).map(o=>{
      const s=eligible.find(s=>s.id===o.sourceId)!;
      return {sourceId:o.sourceId,name:s.name,revision:o.revision,line:o.line,column:o.column,observedAt:o.observedAt,...(o.spanLength!==undefined&&{spanLength:o.spanLength}),
        classification:'observed',coverage:s.complete===false?'partial private snapshot':'current private snapshot',verifier:'snapshot.text.v1'};
    });
    // A hit hides misses from citations. Bind both sides of expiry, even if
    // the last hidden miss expired before an older goal was reopened. Stable
    // untimed misses are already covered by the source revision.
    const misses=matched.length&&c.type==='research'?scoped.filter(o=>!o.line&&(c.maxAgeSeconds||o.observedAt>now))
      .map(o=>[o.sourceId,o.revision,o.observedAt,current.includes(o)]):[];
    const absence=c.type==='absent'&&c.sourceIds?{total:c.sourceIds.length,checked:current.length,
      missing:c.sourceIds.length-eligible.length,partial:eligible.filter(s=>s.complete===false).length}:undefined;
    return {criterion:c,key,status,reason,evidence,pending,absence,misses,refresh:new Set<string>(),matched:matched.length,distinct,conflicts,kinds:eligible.filter(s=>matched.some(m=>s.id===m.sourceId)).map(s=>s.kind),
      ticketOnly:scopeOpen&&matched.length>0&&matched.every(o=>kinds.get(o.sourceId)==='ticket')&&pending.some(s=>s.kind!=='ticket'),
      requires:undefined as string|undefined,waiting:false};
  });
}

type Assessment=ReturnType<typeof assess>[number];

// Missing text is conclusive only with complete, current coverage. Count
// each unread source once across all windows for this check. The window
// size is not a budget, and an affordable hit can still settle the check.
export function absenceLimit(row:Assessment,budget:Budget){
  if(row.waiting||row.status!=='unknown'||!row.absence)return;
  const {total,checked,missing,partial}=row.absence;
  const calls=budget.calls-budget.spentCalls,bytes=budget.bytes-budget.spentBytes;
  const needed=row.pending.reduce((sum,s)=>sum+s.bytes,0);
  const reasons:string[]=[];
  if(missing)reasons.push('Unavailable snapshots · '+missing+'.');
  if(partial)reasons.push('Incomplete snapshots · '+partial+'.');
  if(row.pending.some(s=>s.bytes>maximum.observation))
    reasons.push('A snapshot exceeds the '+maximum.observation+' byte limit for a single read.');
  if(row.pending.length>calls||needed>bytes){
    const cost=(n:number,b:number)=>n+(n===1?' read':' reads')+' and '+b+(b===1?' byte':' bytes');
    reasons.push('The remaining snapshots require '+cost(row.pending.length,needed)+'. Remaining budget · '+cost(calls,bytes)+'.');
  }
  if(!reasons.length)return;
  if(calls>0&&row.pending.some(s=>s.bytes<=Math.min(bytes,maximum.observation)))
    reasons.push('A match can still disprove this check.');
  return 'Cannot prove absence with the current coverage and limits. '+checked+' of '+total+' named snapshots checked. '+reasons.join(' ');
}

// An open-ended research check normally stops at the first useful match
// (or two distinct passages for a cross-check). Explicit selections still
// require a read of each named snapshot.
export function enoughPassages(row:Assessment){
  return row.criterion.type==='research'&&!row.criterion.sourceIds&&row.matched>0&&!row.ticketOnly&&
    (!row.criterion.crossCheck||row.distinct>=2);
}

export function needsRead(row:Assessment){
  return !row.waiting&&row.status==='unknown'&&row.criterion.type!=='human'&&row.pending.length>0&&
    (!enoughPassages(row)||row.refresh.size>0);
}

type ReadNode={nodeId:string;sourceId:string;name:string;kind:string;revision:string;criteria:string[];capability:string;
  destination:string;effect:string;prerequisites:string[];bytes:number;reason:string};
export function plan(rows:Assessment[],budget:Budget,priority:string[]){
  type Candidate={source:Source;needs:{key:string;ordinal:number;score:number}[];score:number;refresh:boolean};
  const candidates=new Map<string,Candidate>();
  if(!rows.some(r=>r.status==='disproved')){
    rows.forEach((r,index)=>{
      if(!needsRead(r))return;
      const research=r.criterion.type==='research';
      const q=research?new Set(topicalTerms(criterionWords(r.criterion.query),[])):terms(r.criterion.query);
      for(const s of r.pending){
        if(s.bytes>maximum.observation||s.bytes>budget.bytes-budget.spentBytes)continue;
        const candidate:Candidate=candidates.get(s.id)??{source:s,needs:[],score:0,refresh:false};
        candidate.refresh||=r.refresh.has(s.id);
        const label=s.name+' '+s.kind;
        const overlap=research?[...researchWords(label)].filter(word=>q.has(word)).length:matches(q,label);
        const score=1+overlap+(r.criterion.sourceIds?2:0);
        candidate.needs.push({key:r.key,ordinal:index+1,score});
        candidate.score+=score;
        candidates.set(s.id,candidate);
      }
    });
  }
  if(priority.some(id=>!candidates.has(id)))fail(400,'The proposed source is outside the unresolved criteria or budget.');
  const rank=(id:string)=>{const index=priority.indexOf(id);return index<0?Number.MAX_SAFE_INTEGER:index;};
  const selected=new Map<string,number>();
  const gain=(row:Candidate)=>row.needs.reduce((sum,n)=>sum+Math.max(0,n.score-(selected.get(n.key)??0)),0);
  const nodes:ReadNode[]=[];
  let remaining=budget.bytes-budget.spentBytes;
  while(nodes.length<Math.min(maximum.nodes,budget.calls-budget.spentCalls)){
    // An explicit order wins. Otherwise prefer new coverage of distinct
    // criteria before another equally relevant snapshot for the same need.
    const eligible=[...candidates.values()].filter(row=>row.source.bytes<=remaining);
    const variety=(candidate:Candidate)=>candidate.needs.some(({ordinal})=>{
      const r=rows[ordinal-1];
      return r.criterion.crossCheck&&!nodes.some(n=>n.criteria.includes(r.key)&&n.kind===candidate.source.kind)&&
        !r.kinds.includes(candidate.source.kind);
    })?1:0;
    const ticketCopy=(candidate:Candidate)=>Number(candidate.source.kind==='ticket'&&candidate.needs.every(({ordinal})=>{
      const c=rows[ordinal-1].criterion;return c.type==='research'&&!c.sourceIds&&!c.sourceKind;
    }));
    const row=eligible.sort((a,b)=>rank(a.source.id)-rank(b.source.id)||Number(b.refresh)-Number(a.refresh)||gain(b)-gain(a)||variety(b)-variety(a)||b.score-a.score||ticketCopy(a)-ticketCopy(b)||
      a.source.name.localeCompare(b.source.name,'en')||a.source.id.localeCompare(b.source.id,'en'))[0];
    if(!row)break;
    candidates.delete(row.source.id);
    remaining-=row.source.bytes;
    for(const n of row.needs)selected.set(n.key,Math.max(selected.get(n.key)??0,n.score));
    const keys=row.needs.map(n=>n.key),checks=row.needs.map(n=>n.ordinal).join(', ');
    nodes.push({nodeId:digest([row.source.id,row.source.revision,keys]),sourceId:row.source.id,name:row.source.name,kind:row.source.kind,
      revision:row.source.revision,criteria:keys,capability:'snapshot.read.v1',destination:'local',effect:'read',
      prerequisites:[...new Set(row.needs.flatMap(({ordinal})=>{
        const after=rows[ordinal-1].criterion.after;
        return after?[rows[after-1].key]:[];
      }))],bytes:row.source.bytes,reason:(row.refresh?'New, changed or expired evidence. ':'')+
        'Read this '+row.source.kind+' snapshot for '+(keys.length===1?'check ':'checks ')+checks+'.'});
  }
  return nodes;
}
