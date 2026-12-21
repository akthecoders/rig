import {fail,type Data} from '../contracts.ts';
import {compareDiscoveryScope,discoveryLabel,discoveryScope,discoveryTerms,normalize} from '../lab/intents.ts';
import {topicalTerms} from '../research-evidence.ts';
import {sensitive} from '../retrieval/runtime-rank.ts';
import type {reviewedLessons} from '../skills/index.ts';
import type {Criterion} from './planner.ts';

type Entry={name:string;source:string;kind:string;identity?:string;mimeType?:string};
export type ListingPreferences=ReadonlyMap<object,number>;
type Lessons=ReturnType<typeof reviewedLessons>;
type Check={number:number;criterion:Criterion;result:Data};

function unresolved(goal:Data):Check[]{
  return goal.criteria.flatMap((criterion:Criterion,i:number)=>{
    const result=goal.results[i];
    return result.status==='unknown'?[{number:i+1,criterion,result}]:[];
  });
}

// Future selectors must be reviewed before their checks can discover names.
function unrestricted(c:Criterion){
  return c.type==='research'&&Object.keys(c).every(key=>['type','query','crossCheck'].includes(key));
}

const generic=new Set(('also any available capability connector current data detail discover evidence explain goal help identify '+
  'information investigate latest local mcp more option private research result skill snapshot source task tool trace use using').split(' '));
function profile(text:string,question=false,source=''){
  const {terms,verb,intent}=discoveryTerms(text,question);
  const words=topicalTerms(new Set(terms),[]).filter(term=>!generic.has(term))
    .map(term=>({term,action:discoveryTerms(term).intent}));
  // Discovery strips "es" after z. Compare the same stem for size/sizes.
  const topics=[...new Set(words.filter(w=>w.action==='unknown').map(w=>w.term.replace(/([a-y]z)e$/u,'$1')))];
  // A question about a change is a lookup. A change request must start
  // with that verb, and a second effect makes a name ambiguous.
  const indirect=intent==='change'&&normalize(text).replace(/^please /,'').split(/[^\p{L}]+/u)[0]!==verb;
  const asking=question&&intent==='lookup'&&!verb;
  const ambiguous=indirect||!asking&&words.some(w=>w.action==='change');
  return {topics,verb,intent,ambiguous,scope:discoveryScope(source+' '+text)};
}
type Profile=ReturnType<typeof profile>;

function subject({criterion,result}:Check){
  if(result.waiting||!unrestricted(criterion))return;
  const query=profile(criterion.query,true);
  if(!query.ambiguous&&query.topics.some(term=>/\p{L}/u.test(term)))return query;
}

export function canDiscover(goal:Data):boolean{
  return unresolved(goal).some(check=>!!subject(check));
}

function score(query:Profile,candidate:Profile){
  const {conflict,matches}=compareDiscoveryScope(query.scope,candidate.scope);
  if(conflict)return 0;
  if(query.intent==='change'||candidate.intent==='change'){
    if(query.verb!==candidate.verb)return 0;
  }
  const common=candidate.topics.filter(term=>query.topics.includes(term));
  if(!common.some(term=>/\p{L}/u.test(term)))return 0;
  return common.length*4+matches*3+Number(query.intent===candidate.intent)+Number(!!query.verb&&query.verb===candidate.verb);
}

function best<T>(rows:{value:T;score:number;key:string;preference?:number}[]){
  return rows.filter(row=>row.score>0)
    .sort((a,b)=>b.score-a.score||(b.preference??0)-(a.preference??0)||(a.key<b.key?-1:a.key>b.key?1:0))
    .slice(0,3).map(row=>row.value);
}

function names<T extends Entry>(entries:T[]){
  const unique=new Map<string,T|null>();
  for(const entry of entries){
    const key=JSON.stringify([discoveryLabel(entry.name),entry.source,entry.kind]);
    unique.set(key,unique.has(key)?null:entry);
  }
  return [...unique].flatMap(([key,entry])=>{
    if(!entry)return [];
    const {name,source,kind}=entry;
    const readable=kind==='resource'&&!!entry.identity&&!!entry.mimeType;
    // Project just the displayed identifier. Do not relay prose, replacement
    // characters or schemes. Only allow spaces in a vetted resource title.
    const safe=readable?/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,95}$/u:/^[\p{L}\p{N}][\p{L}\p{N}._-]{0,159}$/u;
    if(!safe.test(name)||sensitive(name)||
      !/^[a-z][a-z0-9-]{0,31}$/.test(source)||!['tool','resource','template','prompt','skill'].includes(kind))return [];
    return [{entry,value:{name,source,kind},key,label:profile(name,false,source),sourceTerms:discoveryTerms(source).terms,readable}];
  });
}

function nameScore(query:Profile,{label,sourceTerms,readable}:ReturnType<typeof names>[number],manual=false){
  if(label.ambiguous)return 0;
  const base=score(query,label);
  if(!base)return 0;
  const common=label.topics.filter(term=>query.topics.includes(term));
  const extra=label.topics.length-common.length;
  // Allow a descriptive suffix on a text title when multiple subject
  // terms match. A source label alone never establishes relevance.
  if(extra&&(!readable||common.length<2)){
    // A single title word can still help locate a manual choice below
    // closer matches. Do not advertise it as a capability suggestion.
    return manual&&readable&&common.some(term=>!['production','prod','staging','sandbox','development'].includes(term))?1:0;
  }
  const source=sourceTerms.some(term=>query.topics.includes(term)&&!common.includes(term));
  return base+Number(source)*2+Number(!extra)*2;
}

export function goalResourceFilter(value:unknown):string|undefined{
  if(value===undefined)return;
  if(typeof value!=='string'||value.length>96||value.trim()!==value||!/[\p{L}\p{N}]/u.test(value)||
    /[^\p{L}\p{N} ._-]/u.test(value))fail(400,'Filter by source or resource name using up to 96 letters, numbers, spaces, dots, underscores or hyphens.');
  return value;
}

// Literal matching over visible labels only. A filter can narrow already
// readable choices. It never searches a URI or any returned resource text.
function filterScore(entry:Entry,filter:string|undefined){
  if(!filter)return 1;
  const title=discoveryLabel(entry.name);
  const both=entry.source+' '+title;
  if(title===filter||both===filter)return 2;
  return filter.split(' ').every(term=>both.includes(term))?1:0;
}

// The three suggestions for a check may all be tools. Rank readable
// resources separately and reserve a best match for every eligible check
// before the daemon applies its choice limit. This never initiates a read.
export function rankGoalResources<T extends Entry>(goal:Data,entries:T[],resourceFilter?:string,preferences?:ListingPreferences):T[]{
  const queries=unresolved(goal).map(subject).filter(query=>query!==undefined);
  return rankResources(queries,entries,resourceFilter,preferences);
}

export function rankQuestionResources<T extends Entry>(question:string,entries:T[],resourceFilter?:string,preferences?:ListingPreferences):T[]{
  const query=profile(question,true);
  return rankResources([query],entries,resourceFilter,preferences,query.scope);
}

function rankResources<T extends Entry>(queries:Profile[],entries:T[],resourceFilter?:string,preferences?:ListingPreferences,scope?:Profile['scope']):T[]{
  const filter=resourceFilter&&discoveryLabel(resourceFilter);
  const rows=names(entries.filter(entry=>entry.kind==='resource')).flatMap(row=>{
    if(scope&&compareDiscoveryScope(scope,row.label.scope).conflict)return [];
    const choice=row.readable&&filterScore(row.entry,filter);
    if(!choice)return [];
    const scores=queries.map(query=>nameScore(query,row,true));
    return [{entry:row.entry,key:row.key,scores,maximum:Math.max(0,...scores),exact:choice===2,
      preference:preferences?.get(row.entry)??0}];
  }).sort((a,b)=>b.maximum-a.maximum||b.preference-a.preference||(a.key<b.key?-1:a.key>b.key?1:0));
  const ordered=new Set<T>();
  for(const row of rows)if(row.exact)ordered.add(row.entry);
  for(const i of queries.keys()){
    const high=Math.max(0,...rows.map(row=>row.scores[i]));
    if(high)ordered.add(rows.find(row=>row.scores[i]===high)!.entry);
  }
  for(const row of rows)ordered.add(row.entry);
  return [...ordered];
}

function guidance(goal:Data,{criterion:c,result:r}:Check){
  if(r.waiting)return 'Wait for check '+c.after+' to be satisfied using current evidence.';
  if(c.type==='human')return 'Review the evidence yourself and record your decision and reason.';
  const planned=goal.nodes.some((n:Data)=>n.criteria.includes(r.criterionId));
  const advice:string[]=[];
  if(r.compareCitations?.length)advice.push('The citations conflict. Compare their dates, revisions and scope before deciding.');
  if(planned)advice.push(goal.status==='preview'?'Review the local reads in the current preview before confirming.':
    'Preview the proposed local snapshot reads for this check.');
  if(c.type==='absent'||c.type==='contains'){
    advice.push('Check the exact text. Proving absence requires complete snapshots for every named source.');
  }else{
    if(!unrestricted(c))advice.push('Keep the original evidence limits and prerequisites for this check.');
    if(c.crossCheck)advice.push('Compare two distinct passages and verify that their sources are independent.');
    if(!planned&&!r.evidence.some((e:Data)=>e.line))advice.push('Check the read budget and look for a relevant private snapshot within scope.');
    advice.push('Review the evidence and record your decision.');
  }
  return advice.join(' ');
}

export function optionChecks(goal:Data,lessons:Lessons,entries:Entry[]=[],preferences?:ListingPreferences){
  const procedures=lessons.map(({title,intent,skillId,revision,requires,excludes})=>({
    value:{title,skillId,revision,requires,excludes},key:skillId,labels:[profile(title),profile(intent)]
  }));
  const catalog=names(entries);
  return unresolved(goal).map(check=>{
    const query=subject(check);
    const skills=query?best(procedures.map(({value,key,labels})=>{
      const conflict=labels.some(p=>p.ambiguous||compareDiscoveryScope(query.scope,p.scope).conflict||
        p.intent==='change'&&p.verb!==query.verb);
      return {value,key,score:conflict?0:Math.max(...labels.map(p=>score(query,p)))};
    })):[];
    const connectors=query?best(catalog.map(row=>({value:row.value,key:row.key,score:nameScore(query,row),
      preference:preferences?.get(row.entry)}))):[];
    let advice=guidance(goal,check);
    if(skills.length)advice+=' Recheck skill conditions, inputs and controls before use.';
    if(connectors.length)advice+=' MCP names are unverified. They grant no access and provide no evidence.';
    return {number:check.number,advice,skills,connectors};
  });
}
