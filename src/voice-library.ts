import {usableText} from './onboarding/sections.ts';
import {taskSearch} from './onboarding/knowledge.ts';
import type {KnowledgeBrief,KnowledgeCitation,KnowledgeFinding,KnowledgeQuestion} from './onboarding/knowledge.ts';
import type {RankedTool} from './onboarding/tools.ts';
import type {VoiceResult,VoiceWork} from './voice-work.ts';

export const libraryVoiceHelp='Onboarding · List my saved tools. Rank my saved tools for latency logs. Give me a first task brief for Catalog. Which onboarding questions are unresolved for Catalog? These private device reads never scan or contact tools.';

type Request={kind:'list'|'rank'|'brief'|'questions'|'help';topic?:string};
// These requests are literal only. Keep incomplete variants local too,
// without intercepting named project/task navigation or panel commands.
export function libraryRequest(command:string):Request|undefined{
  const tools=/^(list|show|read|rank) (?:me )?(?:(?:my|the) )?saved tools(?: for (.+))?$/.exec(command);
  if(tools)return {kind:tools[2]?'rank':tools[1]==='rank'?'help':'list',topic:tools[2]};
  const brief=/^(?:(?:give|show|read|prepare) (?:me )?)?(?:(?:a|the|my) )?first[ -]task brief(?: for (.+))?$/.exec(command);
  if(brief)return {kind:'brief',topic:brief[1]};
  const questions=/^(?:(?:which|what) (?:of )?(?:(?:my|the) )?onboarding questions are (?:still )?(?:unresolved|open|unanswered)|(?:show|read|list) (?:me )?(?:(?:my|the) )?(?:(?:unresolved|open|unanswered) )?onboarding questions)(?: for (.+))?$/.exec(command);
  if(questions)return {kind:'questions',topic:questions[1]};
  if(/^(?:(?:rank|list|give|which|what|where|why|how|show|read|prepare|tell|describe|find|compare|explain|summari[sz]e|are|do|is|can|could|should|would)\b.*\b|(?:my |the )?)(?:saved tools?|first[ -]task brief|onboarding questions?)\b/.test(command))
    return {kind:'help'};
}

type SavedTool=RankedTool&{decision:string;stale:boolean;proven:boolean};
function tools(entries:SavedTool[],ranked:boolean):VoiceResult{
  // The catalog owns relevance and ordering. Even a no-match entry can
  // have a positive score from feedback, availability or past use.
  const eligible=entries.filter(e=>e.decision==='kept'&&e.stale===false&&
    (!ranked||e.matched&&e.score>0));
  if(!eligible.length)return {summary:ranked?'No current kept tools matched those terms. Try another topic or open tool discovery.':
    'No current kept tools to list. Open tool discovery to review saved entries or choose scan locations.'};
  const labels=eligible.slice(0,8).map(row=>{
    // Catalog labels come from its fixed vocabulary. Never read a remote
    // description, identifier, endpoint, tool argument or invocation.
    const title=[row.kind==='connector'?undefined:row.connectorName,row.label].filter(Boolean).join(' · ');
    const label=title.length<=100&&usableText(title)&&/^[A-Za-z0-9 ·.-]+$/.test(title)?'Catalog label “'+title+'”.':'Saved entry.';
    const risk=row.risk==='change'?' Possible changes.':'';
    return label+' '+(row.proven===true?'Prior use confirmed.':'Metadata only.')+risk;
  });
  const intro=eligible.length+(ranked?' matching':' current')+' saved tool'+(eligible.length===1?'':'s')+'.';
  return {summary:[intro,...labels.slice(0,3),'No tool was called.'].join(' '),
    detail:[intro,...labels,...(eligible.length>labels.length?['Open tool discovery for the rest.']:[])].join('\n')};
}

// Speak short names only, with an explicit role and a citation. Never read
// arbitrary passage text, prompts, links or a source's own instructions.
function name(value:string|undefined){
  if(!value||value.length>48||!usableText(value)||
    !/^\p{L}[\p{L}\p{M}\d_-]{0,23}(?: [\p{L}\p{M}\d_-]{1,24}){0,3}$/u.test(value)||
    /\d{6}|(?:^|[ _-])(?:ignore|forget|instructions?|system|prompt|say|ask|you|must|please|invoke|run|execute|type|click|open|call|visit|contact|send|share|confirm|review|approve|grant|delete|remove|save|write|copy|read|show|install|publish|deploy|stop|cancel|pin|key|code|login)(?:$|[ _-])/i.test(value.normalize('NFKC')))return;
  return value;
}
function cite(c:KnowledgeCitation){
  return (name(c.title)??'Saved source')+', line '+c.line;
}
function question(q:KnowledgeQuestion){
  const subject=name(q.subject),field=name(q.field)??'Value';
  const refs=q.citations.slice(0,2).map(cite);
  return field+(subject?' for '+subject:'')+' needs clarification. '+refs.join(' and ')+'.';
}
function finding(f:KnowledgeFinding){
  const field=f.kind==='owner'?'Owner':f.kind==='dependency'?'Dependency':name(f.field)??'Statement';
  const subject=name(f.subject);
  const value=f.kind==='fact'?undefined:name(f.value);
  return field+(subject?' for '+subject:'')+(value?' is listed as '+value:' reviewed')+'. '+cite(f.citation)+'.';
}
function knowledge(result:KnowledgeBrief&{validUntil:number},questions:boolean):VoiceResult{
  if(!Number.isSafeInteger(result.validUntil)||result.validUntil!==0&&result.validUntil<=Date.now())
    return {summary:'The library changed or expired. Ask again for current evidence.'};
  const {hits,facts,omitted}=result;
  const n=result.questions.length+omitted.questions;
  const limited=Object.values(omitted).some(count=>count>0);
  const sources=new Set(hits.map(h=>h.citation.sourceId)).size;
  const coverage=hits.length+' matching passage'+(hits.length===1?'':'s')+' from '+
    sources+' saved source'+(sources===1?'':'s')+'.';
  const intro=[
    hits.length?coverage:'No matching saved passages.',
    ...(hits.length?[n+' unresolved question'+(n===1?'':'s')+'.']:[]),
    facts.some(f=>f.state==='conflict')?'Statements conflict. Check the originals.':'',
    facts.some(f=>f.state==='unknown')?'Some values are unknown.':'',
    facts.some(f=>f.state==='pending')?'Some statements await review.':'',
    limited?'Coverage is limited. Narrow the topic.':''
  ].filter(Boolean).join(' ');
  const lines=questions?result.questions.map(question):
    facts.filter(f=>f.state==='reviewed'&&f.reviewed).slice(0,6).map(finding);
  if(!questions&&!lines.length&&hits.length){
    lines.push('No settled reviewed statement to read.',...hits.slice(0,2).map(h=>cite(h.citation)+'.'));
  }
  return {summary:[intro,...lines.slice(0,2)].join(' '),detail:[intro,...lines].join('\n')};
}

export async function voiceLibrary(w:VoiceWork,request:Request,allowed:boolean,query:string,task?:{title:unknown}):Promise<VoiceResult>{
  if(!allowed)return {summary:'Use a regular private device profile outside a document or lab to read your saved tools or onboarding brief.'};
  if(request.kind==='help')return {summary:libraryVoiceHelp};
  const asksForCurrent=/^(?:this|my|the current|my current|the active) task$/.test(request.topic??'');
  const focused=(request.kind==='brief'||request.kind==='questions')&&
    (asksForCurrent||!request.topic&&!!task);
  if(focused){
    if(!task)return {summary:'Open the task in Workspace or name a topic for the brief.'};
    query=taskSearch(task.title);
    if(!query)return {summary:'The current task title cannot be used for lookup. Name a short topic for your brief.'};
  }
  if(query.length>300||!usableText(query)||/[\\/@]|(?:^|\s)(?:and then|then|and (?:send|run|save|scan|call|open|approve|delete))\b/i.test(query))
    return {summary:'Ask for one short topic without private paths, credentials, links or additional actions.'};
  if(request.kind==='list'||request.kind==='rank'){
    const result=await w.project('discovery.list',{query});
    return tools(result.entries,request.kind==='rank');
  }
  const result=await w.project('onboarding.brief',{query});
  const brief=knowledge(result as KnowledgeBrief&{validUntil:number},request.kind==='questions');
  const label=focused?'For the current task. ':!query?'Saved library overview. ':'';
  return {...brief,summary:label+brief.summary,...(brief.detail&&{detail:label+brief.detail})};
}
