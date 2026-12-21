import {isRecord,type Data} from './contracts.ts';

// Only a request about the focused task. A name, task number, second clause
// or action must stay with the ordinary routing and confirmation logic.
const subject=/(?:(?:the|my|our|this) )?(?:(?:current|active|selected|open) )?(?:task|project task|work item|ticket)|(?:my|our|this|the current) work/;
const about=new RegExp(' (?:on|for|with|in|of|about) (?:'+subject.source+')$','u');
const taskStatus=new RegExp('^(?:'+subject.source+")(?:'s)? (?:status|progress)(?: (?:report|update))?$",'u');
const howGoing=new RegExp('^(?:how is (?:'+subject.source+') (?:going|progressing|coming along)|how far along is (?:'+subject.source+'))$','u');
export function progressRequest(text:string):boolean{
  if(typeof text!=='string'||text.length>280||/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(text))return false;
  const words=text.normalize('NFKC').toLowerCase().replace(/[’‘]/gu,"'").replace(/\s+/gu,' ').trim()
    .replace(/[.!?]+$/u,'').trim().replace(/\b(what|how|where)'s\b/gu,'$1 is').replace(/^whats /u,'what is ')
    .replace(/^(?:(?:hey )?rig[, ]+|please[, ]+|(?:can|could|will|would) you[, ]+){1,3}/u,'')
    .replace(/[, ]+please$/u,'').replace(/ (?:right now|now|so far)$/u,'')
    .replace(/^(?:tell|show) (?:me|us) (?=what |where |how )/u,'');
  if(howGoing.test(words))return true;
  const question=words.replace(about,'');
  if(/^(?:where did (?:we|i) leave off|how far along (?:am i|are we)|how (?:am i|are we) doing|where (?:am i|are we) (?:at|up to)|where do (?:we|i) stand|(?:what|how much) progress (?:have (?:we|i) made|has been made))$/u.test(question))
    return question!==words||!/^how (?:am i|are we) doing$|^where (?:am i|are we) at$/u.test(question);
  if(/^(?:what|how much) (?:work )?(?:(?:still )?remains|is (?:still )?(?:left|outstanding|pending|unfinished|remaining)|(?:still )?needs to be done|do (?:i|we) (?:still )?have left)(?: (?:for (?:me|us) )?to (?:do|finish|complete))?$/u.test(question)||
    /^what do (?:i|we) still need to (?:do|finish|complete)$/u.test(question)||
    /^(?:is there )?anything (?:still )?(?:pending|left|outstanding)(?: to do)?$/u.test(question))return true;
  const request=question.replace(/^(?:what is|show(?: me| us)?|tell (?:me|us)|give(?: me| us)?|read(?: me)?|summari[sz]e|can i get|could i get) /u,'');
  if(taskStatus.test(request))return question===words;
  if(/^(?:(?:a|an|the|our|my|this) )?(?:(?:current|latest|quick|brief) )?(?:progress(?: report| update)?|update on (?:my|our|the) progress|remaining work|outstanding work|pending work)$/u.test(request))
    return request!==words||request!=='progress';
  return question!==words&&/^(?:the |a )?(?:current )?status(?: update)?$/u.test(request);
}

export type TaskProgressInput={
  goals?:Data[];
  run?:Data|null;
  journey?:Data;
  documents?:{total:number;openThreads:number;pendingSuggestions:number};
  deliveries?:{total:number;latest?:Data};
  gaps:string[];
};
type Category='goals'|'playbook'|'journey'|'documents'|'deliveries'|'coverage';
type Section={category:Category;summary:string};
type Reading=Section&{priority:number;next?:string;detail?:string};
const count=(n:number)=>Number.isSafeInteger(n)&&n>=0&&n<=999999;
const plural=(n:number,word:string)=>n+' '+word+(n===1?'':'s');

const goalStates=['open','preview','partial','paused','cancelled','stale','blocked','disproved','verified'];
function goalProgress(rows:Data[]):Reading|undefined{
  if(!rows.length||rows.length>64)return;
  const totals=new Map(goalStates.map(status=>[status,0]));
  for(const row of rows){
    if(!isRecord(row)||!totals.has(row.status))return;
    totals.set(row.status,totals.get(row.status)!+1);
  }
  const n=(status:string)=>totals.get(status)??0;
  const verified=n('verified'),stale=n('stale'),disproved=n('disproved'),blocked=n('blocked');
  const label=(status:string)=>status==='preview'?'awaiting read review':status==='cancelled'?'stopped':status;
  const counts=goalStates.flatMap(status=>status==='verified'||!n(status)?[]:[n(status)+' '+label(status)]);
  const summary=rows.length===1?'One goal is '+label(rows[0].status)+'.':
    verified+' of '+rows.length+' goals verified.'+(counts.length?' '+counts.join(', ')+'.':'');
  const [priority,next]:[number,string?]=stale?[1,'Refresh the stale goal evidence.']:
    disproved?[2,'Review the disproved goal criteria.']:blocked?[3,'Check what the blocked goals need.']:
    n('preview')?[5,'Review the pending goal reads.']:n('partial')?[6,'Check the remaining goal criteria.']:
    n('open')?[7,'Preview the open goal checks.']:n('paused')?[8,'Decide whether to resume the paused work.']:[10];
  return {category:'goals',priority,next,summary,
    detail:verified?'Goal verification can include human decisions.':undefined};
}

const stepStates=['recorded','skipped','stale','ready','blocked'];
function playbookProgress(run:Data):Reading|undefined{
  const steps=run.definition?.steps,progress=run.progress;
  if(!Array.isArray(steps)||!steps.length||steps.length>12||!Array.isArray(progress)||progress.length!==steps.length||
    steps.some((step,i)=>!isRecord(step)||typeof step.id!=='string'||typeof step.required!=='boolean'||
      progress[i]?.stepId!==step.id||!stepStates.includes(progress[i]?.state)||step.required&&progress[i].state==='skipped')||
    new Set(steps.map(step=>step.id)).size!==steps.length)return;
  const required=progress.filter((_,i)=>steps[i].required),total=required.length;
  const recorded=required.filter(row=>row.state==='recorded').length;
  if(!total||run.status!==(total===recorded?'complete':'open'))return;
  const position=(state:string)=>progress.findIndex((row,i)=>steps[i].required&&row.state===state)+1;
  const stale=position('stale'),ready=position('ready'),blocked=position('blocked');
  const [priority,next]:[number,string?]=stale?[1,'Reopen playbook step '+stale+' for review.']:
    ready?[5,'Review playbook step '+ready+' next.']:blocked?[6,'Check the prerequisites for playbook step '+blocked+'.']:[10];
  const waiting=required.filter(row=>row.state==='blocked').length;
  const summary=total===1?(recorded?'Required playbook step recorded.':'One required playbook step remains.'):
    recorded+' of '+total+' required playbook steps recorded.';
  const optional=progress.filter((row,i)=>!steps[i].required&&row.state!=='recorded'&&row.state!=='skipped').length;
  return {category:'playbook',priority,next,summary:summary+(stale?' A step is stale.':waiting?' '+waiting+' blocked.':'')+
    (optional?' '+plural(optional,'optional step')+' still open.':'')};
}

const stageNames=new Map([
  ['ticket','requirements'],['diagnosis','diagnosis'],['questions','questions'],['evidence','research'],
  ['design','design'],['implementation','implementation'],['testing','testing'],['critique','critique'],['handover','handover']
]);
function journeyProgress(rows:Data[]):Reading|undefined{
  if(rows.length>stageNames.size||rows.some(row=>!isRecord(row)||!stageNames.has(row.stage)||
    !['accepted','pending','ready','waiting','changes_requested','stale'].includes(row.status))||
    new Set(rows.map(row=>row.stage)).size!==rows.length)return;
  const current=rows.find(row=>row.status!=='accepted');
  if(!current)return {category:'journey',priority:10,summary:plural(rows.length,'journey stage')+' accepted.'};
  const stage=stageNames.get(current.stage),testing=current.testingEvidence?.status;
  const [priority,description,next]:[number,string,string]=current.status==='stale'?[1,'needs fresh evidence','Refresh the evidence']:
    current.status==='changes_requested'?[3,'needs changes','Review the requested changes']:
    testing==='conflict'?[1,'has conflicting reports','Compare the test reports']:
    testing==='incomplete'||Array.isArray(current.blockers)&&current.blockers.length?[3,'has unresolved blockers','Check the blockers']:
    current.status==='pending'?[4,'awaits review','Review the submitted work']:
    current.status==='ready'?[6,'is ready to start','Review the next requirements']:[7,'is waiting','Check the prerequisites'];
  return {category:'journey',priority,summary:'The '+stage+' stage '+description+'.',next:next+' in the '+stage+' stage.'};
}

function documentProgress({total,openThreads,pendingSuggestions}:NonNullable<TaskProgressInput['documents']>):Reading|undefined{
  if(![total,openThreads,pendingSuggestions].every(count)||!total)return;
  const issues=[openThreads&&plural(openThreads,'open thread'),pendingSuggestions&&plural(pendingSuggestions,'pending suggestion')].filter(Boolean);
  const summary=plural(total,'task document')+(issues.length?' with '+issues.join(' and '):' with no open threads or pending suggestions')+'.';
  return {category:'documents',summary,priority:issues.length?4:11,
    next:openThreads?'Review the open document discussions.':pendingSuggestions?'Review the document suggestions.':undefined};
}

function deliveryProgress({total,latest}:NonNullable<TaskProgressInput['deliveries']>):Reading|undefined{
  if(!count(total)||!total||total>32||!isRecord(latest)||!['draft','stale','reviewed'].includes(latest.status))return;
  const {status,evidenceBlock}=latest;
  const title=total===1?'The delivery':'The latest of '+total+' deliveries';
  const ci=latest.ci?.status,degraded=latest.release?.status==='reported_degraded';
  if(evidenceBlock!==undefined&&!['conflict','runtime','unavailable'].includes(evidenceBlock)||
    status==='reviewed'&&latest.proof?.current!==true||
    !['missing','mismatch','reported_fail','incomplete','reported_pass','needs_review'].includes(ci))return;
  const stale=status==='stale'||!!evidenceBlock;
  const state=stale?' is stale.':status==='draft'?' awaits private review.':' has a private review.';
  const block=evidenceBlock==='conflict'?' Test reports conflict.':evidenceBlock==='runtime'?' Runtime evidence blocks review.':
    evidenceBlock==='unavailable'?' Test history is unavailable.':'';
  // A passing report on an old change cannot establish a current result.
  const report=ci==='reported_fail'?' CI reports a failure.':ci==='mismatch'?' CI evidence does not match.':
    ci==='needs_review'?' CI needs review.':stale?'':ci==='reported_pass'?' CI reports a pass.':' CI evidence is incomplete.';
  const [priority,next]:[number,string?]=evidenceBlock?[1,'Inspect the saved test history.']:
    stale?[1,'Refresh the delivery evidence.']:degraded?[2,'Investigate the release readings.']:
    ci==='reported_fail'?[2,'Review the failed CI checks.']:ci!=='reported_pass'?[3,'Check the supplied CI evidence.']:
    status==='draft'?[5,'Review the delivery draft.']:[10];
  return {category:'deliveries',priority,next,summary:title+state+block+report+
    (degraded?' Release readings report degradation.':'')+' Execution is unverified.'};
}

// Only aggregate known local states. Neither the speech nor the expanded
// sections echo user labels, source text, provider guidance or read errors.
export function taskProgress(input:TaskProgressInput,budget=500):{summary:string;sections:Section[];empty?:true}{
  const {goals,run,journey,documents,deliveries,gaps}=input;
  const readings:Reading[]=[],missing:string[]=[];
  function add(category:string,reading:Reading|undefined){
    if(reading)readings.push(reading);
    else missing.push(category);
  }
  if(!Array.isArray(goals)||goals.length)add('goals',Array.isArray(goals)?goalProgress(goals):undefined);
  if(run!==null)add('playbook',isRecord(run)?playbookProgress(run):undefined);
  const stages=journey?.stages;
  if(!Array.isArray(stages)||stages.length)add('journey',Array.isArray(stages)?journeyProgress(stages):undefined);
  if(documents?.total!==0||documents.openThreads!==0||documents.pendingSuggestions!==0)
    add('documents',isRecord(documents)?documentProgress(documents):undefined);
  if(deliveries?.total!==0||deliveries.latest!==undefined)
    add('deliveries',isRecord(deliveries)?deliveryProgress(deliveries):undefined);
  const partial=!!missing.length||!Array.isArray(gaps)||gaps.length>0;
  if(!readings.length&&!partial){
    const summary='I found no tracked goals, current playbook, journey, visible task documents or deliveries here. Review the checkpoint or set a goal to track progress.';
    return {summary,empty:true,sections:[{category:'coverage',summary}]};
  }
  readings.sort((a,b)=>a.priority-b.priority);
  const sections:Section[]=readings.map(({category,summary,detail,next})=>({
    category,summary:[summary,detail,next].filter(Boolean).join(' ')
  }));
  let summary=partial?'Partial update for this task session.':'Progress in this task session.';
  if(partial){
    const coverage=missing.length?'I could not check '+missing.join(', ')+'.':'Some records were unavailable.';
    summary+=' '+coverage;
    sections.unshift({category:'coverage',summary:coverage});
  }
  const next=readings.find(row=>row.next)?.next??(partial?'Check the unavailable records before relying on this update.':undefined);
  // Keep complete observations and the most important next step together.
  const omitted=' Some details omitted.';
  const limit=budget-(next?next.length+1:0);
  const fullLength=readings.reduce((length,row)=>length+row.summary.length+1,summary.length);
  for(const row of readings){
    if(fullLength>limit&&summary.length+row.summary.length+1+omitted.length>limit){
      summary+=omitted;
      break;
    }
    summary+=' '+row.summary;
  }
  if(next)summary+=' '+next;
  return {summary,sections};
}
