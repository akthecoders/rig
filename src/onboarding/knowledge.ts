import {digest,fail,stale} from '../contracts.ts';
import {normalizeResearch,researchAnchorMatches,researchAnchors} from '../retrieval/runtime-rank.ts';
import {intactIndex,usableText,validSourceId,type KnowledgeFact,type KnowledgeIndex,type KnowledgeSection} from './sections.ts';
export {indexKnowledge,type KnowledgeChanges,type KnowledgeFact,type KnowledgeIndex,type KnowledgeSection} from './sections.ts';

export type KnowledgeSource={
  sourceId:string;revision:string;title:string;scope:'personal'|'team'|'organization';
  purpose:'policy'|'practice'|'preference';group?:string;owner?:string;updatedAt:number;expiresAt?:number;
  index:KnowledgeIndex;reviewedFactIds:string[];
  answerTo?:{subject:string;field:string;parents:string[];citedFacts?:{sourceId:string;factId:string}[]};
};
export type KnowledgeCitation=Pick<KnowledgeSource,'sourceId'|'revision'|'title'|'scope'|'purpose'|'group'>&{
  sectionId:string;heading:string;line:number;endLine:number;
};
export type KnowledgeHit={citation:KnowledgeCitation;excerpt:string;reason:string};
export type KnowledgeFinding=KnowledgeFact&{
  citation:KnowledgeCitation;reviewed:boolean;state:'reviewed'|'conflict'|'unknown'|'pending'|'superseded';
};
export type KnowledgeQuestion={
  questionId:string;prompt:string;subject:string;field:string;owner?:string;citations:KnowledgeCitation[];
};
export type KnowledgePoint={text:string;citations:KnowledgeCitation[]};
export type KnowledgePlaybook={version:1;name:string;steps:{
  id:string;label:string;prompt:string;required:boolean;after:string[];evidence:'note'|'goal';
}[]};
export type KnowledgeBrief={
  version:1;basis:string;hits:KnowledgeHit[];facts:KnowledgeFinding[];questions:KnowledgeQuestion[];
  answerPassages?:{factId:string;text:string}[];
  brief:KnowledgePoint[];playbook:KnowledgePlaybook;omitted:{hits:number;facts:number;questions:number};
};

const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
const instant=(n:number)=>Number.isSafeInteger(n)&&n>=0;
const label=(value:string)=>typeof value==='string'&&!!value.trim()&&value.length<=120&&usableText(value);
function current(sources:readonly KnowledgeSource[],asOf:number):KnowledgeSource[]{
  if(!Array.isArray(sources)||!instant(asOf)||sources.length>160||
    sources.length>64&&sources.some(s=>s.scope==='personal'))fail(400,'Choose a bounded set of current knowledge sources.');
  const seen=new Set<string>();
  const live:KnowledgeSource[]=sources.filter((source:KnowledgeSource)=>{
    const {sourceId,revision,title,scope,purpose,group,owner,updatedAt,expiresAt,index,reviewedFactIds}=source;
    if(!validSourceId(sourceId)||seen.has(sourceId)||!instant(updatedAt)||expiresAt!==undefined&&!instant(expiresAt))stale();
    seen.add(sourceId);
    if(updatedAt>asOf||expiresAt!==undefined&&expiresAt<=asOf)return false;
    if(typeof revision!=='string'||!/^[1-9]\d{0,18}$/.test(revision)||!label(title)||owner!==undefined&&!label(owner)||
      group!==undefined&&!label(group)||!['personal','team','organization'].includes(scope)||!['policy','practice','preference'].includes(purpose)||
      !intactIndex(index,sourceId)||!Array.isArray(reviewedFactIds)||new Set(reviewedFactIds).size!==reviewedFactIds.length)stale();
    const ids=new Set(index.sections.flatMap(section=>section.facts.map(f=>f.factId)));
    if(!reviewedFactIds.every(id=>ids.has(id)))stale();
    return true;
  }).sort((a:KnowledgeSource,b:KnowledgeSource)=>cmp(a.sourceId,b.sourceId));
  // The library checks the project, audience and exact parent revisions.
  // A dangling, cyclic or expired answer is ineligible even as a text hit.
  const eligible=new Map<string,KnowledgeSource>();
  for(let pass=0;pass<live.length;pass++){
    const size=eligible.size;
    for(const source of live){
      const {answerTo:a}=source;
      if(a&&(!Array.isArray(a.parents)||!a.parents.length||new Set(a.parents).size!==a.parents.length||
        !a.parents.every(id=>{
          const parent=eligible.get(id);
          return parent&&parent.scope===source.scope&&parent.group===source.group&&parent.purpose===source.purpose;
        })))continue;
      eligible.set(source.sourceId,source);
    }
    if(size===eligible.size)break;
  }
  return [...eligible.values()];
}
function citation(s:KnowledgeSource,row:KnowledgeSection,line:number):KnowledgeCitation{
  const {sourceId,revision,title,scope,purpose,group}=s;
  return {sourceId,revision,title,scope,purpose,...(group&&{group}),sectionId:row.sectionId,heading:row.heading,line,endLine:line};
}

const glue=new Set('a an and are can could do does for from how i in is it me my of on or our please show tell that the this to we what when where which who why with would you'.split(' '));
function words(text:string){
  const tokens=normalizeResearch(text).match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu)??[];
  return new Set(tokens.filter(t=>!glue.has(t)).map(t=>/^(?:owners?|owns|owned|ownership)$/.test(t)?'owner':
    /^(?:depends|dependencies|dependency)$/.test(t)?'dependency':t));
}
// A managed task may have an external title unsafe for search. Retain
// its explicit publication links without converting that title into a query.
export function taskSearch(title:unknown){
  return typeof title==='string'&&title.length<=400&&usableText(title)&&researchAnchors(title).length<=8?title.trim():'';
}
function search(query:string){
  if(typeof query!=='string'||query.length>400||!usableText(query))fail(400,'Use a short task description without links or sensitive values.');
  const terms=[...words(query)],anchors=researchAnchors(query);
  if(anchors.length>8)fail(400,'Use up to eight explicit terms such as quoted phrases, environments or ticket numbers.');
  const subject=terms.filter(term=>!['owner','dependency','policy','practice','preference','team','service','task','project'].includes(term));
  const purpose=/\b(?:preference|prefer|personal)\b/i.test(query)?'preference':
    /\b(?:practice|how|team|owner|owns|dependencies)\b/i.test(query)?'practice':'policy';
  return (source:KnowledgeSource,section:KnowledgeSection,line:string)=>{
    const authority=source.scope==='organization'?3:source.scope==='team'?2:1;
    const policy=source.purpose==='policy'&&source.scope==='organization';
    const base=1+(policy?10:0)+(purpose===source.purpose?8:0)+authority;
    if(!query.trim())return base;
    // Never combine qualifiers found in separate body lines into a match.
    const labels=[source.title,section.heading];
    if(!anchors.every(a=>[...labels,line].some(value=>researchAnchorMatches(a,value))))return 0;
    const found=words([...labels,line].join(' '));
    const n=terms.filter(t=>found.has(t)).length;
    if(!n&&!anchors.length||subject.length&&!subject.some(t=>found.has(t)))return 0;
    return base+n*100;
  };
}

type Candidate={source:KnowledgeSource;score:number;fact:KnowledgeFact;citation:KnowledgeCitation;reviewed:boolean;unknown:boolean};
type Passage={hit:KnowledgeHit;score:number;updatedAt:number};
// Recognize status markers in Markdown without rewriting the value, quote,
// or fact identity. Never use this projection to merge names or services.
function marker(value:string){
  return normalizeResearch(value).replace(/^[*_`\[\s]+|[*_`\]\s.]+$/gu,'');
}
function uncertain(value:string){
  const status=marker(value);
  return !status||/\?|^-+$|^~~/.test(status)||
    /^(?:unknown|not (?:known|set|specified|yet decided)|tbd|tba|to be (?:confirmed|determined)|unassigned|unclear|pending|tentative|maybe)(?:\b|_+(?!\w))/.test(status);
}
const fieldOf=(f:KnowledgeFact)=>f.kind==='owner'?'Owner':f.kind==='dependency'?'Depends on':f.field;
const subjectOf=(s:KnowledgeSource,f:KnowledgeFact)=>f.subject||s.title;
function family(source:KnowledgeSource,f:KnowledgeFact){
  return JSON.stringify([normalizeResearch(subjectOf(source,f)),f.kind,normalizeResearch(fieldOf(f))]);
}

// A new answer has no authority just because its author linked it. Only
// the explicitly reviewed, unambiguous labeled answer supersedes statements
// in the cited parents. Another line for the same field (e.g. a second
// dependency) remains active unless the question actually cited it.
const statementKey=(s:KnowledgeSource,f:KnowledgeFact)=>s.sourceId+':'+f.factId;
function replacements(sources:KnowledgeSource[]){
  const byId=new Map(sources.map(s=>[s.sourceId,s]));
  const replaced=new Set<string>();
  for(const s of sources){
    const a=s.answerTo;
    if(!a)continue;
    const statements=s.index.sections.flatMap(row=>row.facts);
    const match=statements.find(f=>f.subject===a.subject&&fieldOf(f)===a.field);
    if(!match||!s.reviewedFactIds.includes(match.factId)||uncertain(match.value))continue;
    const key=family(s,match);
    if(statements.filter(f=>family(s,f)===key).length!==1)continue;
    const cited=new Set<string>(),{citedFacts}=a;
    if(!a.parents.every(id=>{
      const parent=byId.get(id)!;
      const rows=parent.index.sections.flatMap(row=>row.facts).filter(f=>family(parent,f)===key);
      // Legacy links pin the parent revision only. Do not guess which of
      // several matching lines the engineer saw when answering.
      if(!citedFacts&&rows.length!==1)return false;
      const matches=citedFacts?rows.filter(f=>citedFacts.some(c=>c.sourceId===id&&c.factId===f.factId)):rows;
      for(const f of matches)cited.add(statementKey(parent,f));
      return matches.length>0;
    }))continue;
    if(citedFacts&&cited.size!==citedFacts.length)continue;
    for(const id of cited)replaced.add(id);
  }
  return replaced;
}

function collect(sources:KnowledgeSource[],query:string,replaced:Set<string>,linked?:ReadonlySet<string>){
  const score=search(query),groups=new Map<string,Candidate[]>(),passages=new Map<string,Passage>();
  for(const source of sources){
    const reviewed=new Set(source.reviewedFactIds);
    for(const section of source.index.sections){
      const key=source.sourceId+' '+section.sectionId;
      const obsolete=new Set(section.facts.filter(f=>replaced.has(statementKey(source,f))).map(f=>f.line));
      const scores=section.text.split('\n').map((line,offset)=>{
        if(obsolete.has(section.line+offset))return 0;
        // Keep *all* current sources in the conflict groups, even when
        // only one of them is explicitly attached to this assignment.
        const direct=linked?.has(source.sourceId);
        const n=direct?100+score(source,section,line):linked&&!query?0:score(source,section,line);
        if(n>(passages.get(key)?.score??0)){
          const excerpt=line.length<=400?line:line.slice(0,398).toWellFormed()+'…';
          const hit={citation:citation(source,section,section.line+offset),excerpt,
            reason:source.scope+' '+source.purpose+(query.trim()?' · task match':' · current source')};
          passages.set(key,{hit,score:n,updatedAt:source.updatedAt});
        }
        return n;
      });
      for(const fact of section.facts){
        const id=family(source,fact),rows=groups.get(id)??[];
        rows.push({source,score:scores[fact.line-section.line],fact,citation:citation(source,section,fact.line),
          reviewed:reviewed.has(fact.factId),unknown:uncertain(fact.value)});
        groups.set(id,rows);
      }
    }
  }
  return {groups,passages};
}

// A reported dependency is additive. Two named dependencies can both be
// required. A denial of any dependency conflicts with a named dependency.
function disagreement(rows:Candidate[]){
  const values=new Set(rows.filter(r=>!r.unknown).map(r=>normalizeResearch(r.fact.value)));
  if(values.size<2)return false;
  const {kind,field}=rows[0].fact;
  if(kind==='dependency'){
    const none=[...values].filter(v=>/^(?:none|nothing|no dependencies)$/.test(marker(v))).length;
    return none>0&&none<values.size;
  }
  return kind==='owner'||!/^(?:facts?|notes?|examples?|steps?|tips?|references?)$/i.test(field);
}

// Draft contains only neutral prompts. Neither source instructions nor a
// person's task description become reusable actions, even after review.
function draft(facts:KnowledgeFinding[],questions:KnowledgeQuestion[],available:boolean):KnowledgePlaybook{
  const steps:KnowledgePlaybook['steps']=[];
  function add(id:string,label:string,prompt:string){
    steps.push({id,label,prompt,required:true,after:steps.length?[steps.at(-1)!.id]:[],evidence:'note'});
  }
  add('outcome','Define the first outcome','Describe one small result, its acceptance criteria and anything outside the task.');
  add('sources','Check the evidence',available?
    'Check each relevant citation against its original passage. Separate binding policy, team practice and personal preference.':
    'Identify an approved source and verify who maintains it. Leave unsupported details open.');
  if(facts.some(f=>f.kind==='owner'))add('ownership','Confirm responsibility','Verify the current responsible team and where to request review.');
  if(questions.length)add('clarify','Resolve open questions','Record which uncertainties affect the outcome and what evidence would settle each one. Leave blocked decisions open.');
  if(facts.some(f=>f.kind==='dependency'))add('dependencies','Check dependencies','Trace the affected inputs and consumers. Confirm their constraints and the smallest safe verification step.');
  add('evidence','Review the result','Record the evidence for the outcome, what remains unchecked and how the next person can resume.');
  steps.push({id:'goal',label:'Link an existing verified goal',prompt:'If a verified goal covers this outcome, review its evidence before linking it.',
    required:false,after:['evidence'],evidence:'goal'});
  return {version:1,name:'First task review',steps};
}

function rank(rows:Candidate[],removed:Set<string>,passages:Map<string,Passage>){
  const superseded=(r:Candidate)=>removed.has(statementKey(r.source,r.fact));
  const live=rows.filter(r=>!superseded(r));
  if(!live.some(r=>r.score>0))return;
  const support=new Map<string,Set<string>>();
  for(const r of live)if(r.reviewed&&!r.unknown){
    const set=support.get(r.fact.value)??new Set<string>();
    set.add(r.source.sourceId);
    support.set(r.fact.value,set);
  }
  const conflict=disagreement(live);
  for(const row of live){
    if(!row.reviewed||row.unknown||!row.score)continue;
    const count=support.get(row.fact.value)!.size;
    // Corroboration counts other reviewed documents, never repeated lines.
    // Identical wording alone cannot establish independent authorship.
    row.score+=5+Math.min(3,count-1);
    const passage=passages.get(row.source.sourceId+' '+row.citation.sectionId)!;
    if(row.score>passage.score){
      passage.score=row.score;
      passage.hit={citation:row.citation,excerpt:row.fact.quote,
        reason:row.source.scope+' '+row.source.purpose+(conflict?' · conflicting statements':
          count>1?' · same value in '+count+' reviewed sources':' · reviewed statement')};
    }
  }
  live.sort((a,b)=>b.score-a.score||b.source.updatedAt-a.source.updatedAt||cmp(a.fact.factId,b.fact.factId));
  // Include both sides even if the query explicitly names only one value.
  const relevant=live.filter(r=>r.score>0);
  const first=relevant.find(r=>!r.unknown)??(conflict?live.find(r=>!r.unknown):undefined)??relevant[0];
  const other=conflict?live.find(r=>!r.unknown&&disagreement([first,r])):undefined;
  const order=[...new Set([first,...(other?[other]:[]),...relevant,...(conflict?live:[])])];
  const obsolete=rows.filter(superseded);
  const findings:KnowledgeFinding[]=[...order,...obsolete].map(row=>({
    ...row.fact,citation:row.citation,reviewed:row.reviewed,state:superseded(row)?'superseded':
      row.unknown?'unknown':conflict?'conflict':row.reviewed?'reviewed':'pending'
  }));
  return {score:live[0].score,updatedAt:live[0].source.updatedAt,order,findings,conflict};
}
type Ranked=NonNullable<ReturnType<typeof rank>>;

// Review the selected source against *all* current statements before any
// search or display truncation. Under the wire cap, surface both sides of
// each disagreement before including further supporting rows.
export function conflictsFor(input:readonly KnowledgeSource[],sourceId:string,asOf:number):KnowledgeFinding[]{
  const sources=current(input,asOf),replaced=replacements(sources);
  const {groups,passages}=collect(sources,'',replaced);
  const pairs:KnowledgeFinding[]=[],further:KnowledgeFinding[]=[];
  for(const rows of groups.values()){
    if(!rows.some(row=>row.source.sourceId===sourceId))continue;
    const group=rank(rows,replaced,passages);
    if(!group?.conflict)continue;
    const selected=group.order.find(r=>r.source.sourceId===sourceId&&!r.unknown);
    if(!selected)continue;
    const witnesses=group.order.filter(r=>disagreement([selected,r]));
    const witness=witnesses.find(r=>r.source.sourceId!==sourceId)??witnesses[0];
    if(!witness)continue;
    pairs.push(group.findings[group.order.indexOf(selected)],group.findings[group.order.indexOf(witness)]);
    for(const [i,row] of group.order.entries()){
      if(!row.unknown&&row!==selected&&row!==witness)further.push(group.findings[i]);
    }
  }
  const result:KnowledgeFinding[]=[];
  let remaining=512*1024-2;
  for(let i=0;i<pairs.length;i+=2){
    const pair=pairs.slice(i,i+2);
    remaining-=Buffer.byteLength(JSON.stringify(pair));
    if(remaining<0||result.length>=160)return result;
    result.push(...pair);
  }
  for(const row of further){
    remaining-=Buffer.byteLength(JSON.stringify(row))+1;
    if(remaining<0||result.length>=160)break;
    result.push(row);
  }
  return result;
}

function clarification(group:Ranked):KnowledgeQuestion|undefined{
  const {order,conflict}=group;
  const unknown=order.filter(f=>f.unknown);
  if(!conflict&&!unknown.length)return;
  const rows=conflict?order.filter(f=>!f.unknown):unknown;
  const {source,fact}=rows[0],subject=subjectOf(source,fact),field=fieldOf(fact);
  const owners=new Set(rows.map(r=>r.source.owner));
  const citations=rows.slice(0,6).map(r=>r.citation);
  const prompt=conflict?'Which value for “'+field+'” applies to “'+subject+'”, and which source confirms it?':
    fact.kind==='owner'?'Which team currently owns “'+subject+'”?':
    'What is the current value for “'+field+'” in “'+subject+'”?';
  const questionId=digest(['knowledge.question.v1',subject,field,conflict,
    rows.map(r=>[r.source.sourceId,r.source.revision,r.fact.factId,r.reviewed]).sort((a,b)=>cmp(String(a[2]),String(b[2])))]);
  return {questionId,subject,field,prompt,...(owners.size===1&&source.owner&&{owner:source.owner}),citations};
}

function summarize(ranked:Ranked[],hits:KnowledgeHit[]){
  const brief:KnowledgePoint[]=[];
  for(const group of ranked){
    if(brief.length===6)break;
    const {order,conflict}=group;
    const r=order[0],topic=subjectOf(r.source,r.fact);
    if(conflict){
      brief.push({text:'Sources disagree on “'+fieldOf(r.fact)+'” for “'+topic+'”. Confirm before relying on it.',
        citations:order.slice(0,2).map(x=>x.citation)});
      continue;
    }
    const displayed=new Set<string>();
    for(const {source,fact,reviewed,unknown} of order){
      if(!reviewed||unknown||displayed.has(fact.value))continue;
      displayed.add(fact.value);
      brief.push({text:subjectOf(source,fact)+' · '+source.scope+' '+source.purpose+' · “'+fact.quote+'”',
        citations:order.filter(x=>x.reviewed&&x.fact.value===fact.value).slice(0,3).map(x=>x.citation)});
      if(brief.length===6||fact.kind!=='dependency')break;
    }
  }
  if(!brief.length&&hits.length)brief.push({text:'Review the matching passages. No settled reviewed statement was found for this task.',
    citations:hits.slice(0,3).map(hit=>hit.citation)});
  return brief;
}

function rankedPassages(sources:KnowledgeSource[],query:string,replaced:Set<string>,linked?:ReadonlySet<string>){
  const {groups,passages}=collect(sources,query,replaced,linked);
  const ordered=(a:{score:number;updatedAt:number},b:typeof a)=>b.score-a.score||b.updatedAt-a.updatedAt;
  const ranked=[...groups.values()].map(rows=>rank(rows,replaced,passages))
    .filter((item):item is Ranked=>!!item).sort(ordered);
  const hits=[...passages.values()].sort(ordered).slice(0,10).map(p=>p.hit);
  return {ranked,hits,passages,ordered};
}

// A linked answer needs its current parents, and a parent can have retired
// statements. Resolve both before restricting lexical search to one source.
export function firstSourceSection(input:readonly KnowledgeSource[],sourceId:string,query:string,asOf:number){
  const sources=current(input,asOf),source=sources.find(s=>s.sourceId===sourceId);
  if(!source)stale();
  return rankedPassages([source],query,replacements(sources)).hits[0]?.citation.sectionId;
}

// The caller supplies current, permission-filtered heads on every invocation.
// This projection has no cache, model, action dispatch or persistence.
export function briefKnowledge(input:readonly KnowledgeSource[],query:string,asOf:number,linked?:ReadonlySet<string>):KnowledgeBrief{
  const sources=current(input,asOf);
  const {ranked,hits,passages,ordered}=rankedPassages(sources,query,replacements(sources),linked);
  const basis=digest(['knowledge.brief.v1',query,...(linked?[[...linked].sort()]:[]),sources.map(s=>[s.sourceId,s.revision,s.scope,s.purpose,
    s.title,s.group??null,s.owner??null,s.updatedAt,s.expiresAt??null,s.index.digest,[...s.reviewedFactIds].sort(),s.answerTo??null])]);
  const all=ranked.flatMap(group=>group.findings),facts=all.slice(0,20);
  const open=[...ranked].sort((a,b)=>Number(b.conflict)-Number(a.conflict)||ordered(a,b))
    .map(clarification).filter((q):q is KnowledgeQuestion=>!!q);
  const questions=open.slice(0,6),brief=summarize(ranked,hits);
  return {version:1,basis,hits,facts,questions,brief,playbook:draft(facts,questions,!!hits.length),
    omitted:{hits:passages.size-hits.length,facts:all.length-facts.length,questions:open.length-questions.length}};
}
