import type {Data} from '../contracts.ts';
import {discoveryTerms,normalize} from '../lab/intents.ts';
import {topicalTerms} from '../research-evidence.ts';
import {sensitive} from '../retrieval/runtime-rank.ts';
import type {reviewedLessons} from '../skills/index.ts';
import type {Criterion} from './planner.ts';

type Entry={name:string;source:string;kind:string};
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
function profile(text:string,question=false){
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
  return {topics,verb,intent,ambiguous};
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
  if(query.intent==='change'||candidate.intent==='change'){
    if(query.verb!==candidate.verb)return 0;
  }
  const common=candidate.topics.filter(term=>query.topics.includes(term));
  if(!common.some(term=>/\p{L}/u.test(term)))return 0;
  return common.length*4+Number(query.intent===candidate.intent)+Number(!!query.verb&&query.verb===candidate.verb);
}

function best<T>(rows:{value:T;score:number;key:string}[]){
  return rows.filter(row=>row.score>0)
    .sort((a,b)=>b.score-a.score||(a.key<b.key?-1:a.key>b.key?1:0))
    .slice(0,3).map(row=>row.value);
}

function names(entries:Entry[]){
  const seen=new Set<string>();
  return entries.flatMap(({name,source,kind})=>{
    // Project just the displayed identifier. Do not relay prose, replacement
    // characters from sanitization, schemes, control text or additional fields.
    if(!/^[\p{L}\p{N}][\p{L}\p{N}._-]{0,159}$/u.test(name)||sensitive(name)||
      !/^[a-z][a-z0-9-]{0,31}$/.test(source)||!['tool','resource','template','prompt','skill'].includes(kind))return [];
    const key=JSON.stringify([name,source,kind]);
    if(seen.has(key))return [];
    seen.add(key);
    return [{value:{name,source,kind},key,label:profile(name)}];
  });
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

export function optionChecks(goal:Data,lessons:Lessons,entries:Entry[]=[]){
  const procedures=lessons.map(({title,intent,skillId,revision,requires,excludes})=>({
    value:{title,skillId,revision,requires,excludes},key:skillId,labels:[profile(title),profile(intent)]
  }));
  const catalog=names(entries);
  return unresolved(goal).map(check=>{
    const query=subject(check);
    const skills=query?best(procedures.map(({value,key,labels})=>{
      const conflict=labels.some(p=>p.ambiguous||p.intent==='change'&&p.verb!==query.verb);
      return {value,key,score:conflict?0:Math.max(...labels.map(p=>score(query,p)))};
    })):[];
    const connectors=query?best(catalog.map(({value,key,label})=>{
      const related=!label.ambiguous&&label.topics.every(term=>query.topics.includes(term));
      return {value,key,score:related?score(query,label):0};
    })):[];
    let advice=guidance(goal,check);
    if(skills.length)advice+=' Recheck skill conditions, inputs and controls before use.';
    if(connectors.length)advice+=' MCP names are unverified. They grant no access and provide no evidence.';
    return {number:check.number,advice,skills,connectors};
  });
}
