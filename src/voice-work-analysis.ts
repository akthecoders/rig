import {digest,type Data} from './contracts.ts';
import {readMetrics} from './delivery/evidence.ts';
import {trendRows,trendDetail} from './incident-trends.ts';
import {researchCriteria} from './goals/planner.ts';
import {sensitive} from './local-search.ts';
import {privateEvidenceRequest,privateEvidenceHint} from './assistant-context.ts';
import {Fault} from './registry.ts';
import {deliveryBlock,deliveryFacts,deliveryInquiry,deliveryReadiness,privateDeliveryQuestion} from './voice-delivery.ts';
import type {VoiceWork,VoiceResult} from './voice-work.ts';

const rows=(value:unknown):Data[]=>Array.isArray(value)?value:[];
const words=(value:unknown)=>typeof value==='string'?value.replaceAll('_',' '):'unknown';
const needsTask={summary:'Open a task to use its private plan and saved evidence.'};
const ordinals=['one','two','three','four','five','six','seven','eight','nine','ten'];

function display(value:unknown,limit=170):string{
  if(typeof value!=='string'||sensitive(value))return '';
  return value.replace(/\s+/gu,' ').trim().slice(0,limit).toWellFormed();
}

function label(row:Data,key:string,fallback:string,limit=170){
  return display(row[key],limit)||fallback;
}

function lines(items:string[]){
  return items.filter(Boolean).join('\n').slice(0,1600).toWellFormed();
}

function utterance(w:VoiceWork,part:string){
  const original=w.text.trim().replace(/[.!?]+$/u,'').trim();
  const index=original.toLowerCase().lastIndexOf(part);
  return index<0?part:original.slice(index,index+part.length);
}

type ChoiceKey='goalId'|'deliveryId'|'fileId';
const ordinal=(value:string)=>/^[1-9]\d?$/u.test(value)?Number(value)-1:ordinals.indexOf(value);
// A task-scoped list retains only fingerprints. Inserts or changes in another
// client must never redirect a number to a different row or revision.
function remember(w:VoiceWork,key:ChoiceKey,items:Data[]){
  const order=w.state.analysisOrder ??= {};
  order[key]=items.map(digest);
}
function choose(w:VoiceWork,items:Data[],value:string|undefined,key:ChoiceKey,selected?:string){
  if(!value)return selected?items.find(item=>item[key]===selected):items.length===1?items[0]:undefined;
  // A direct numbered read can be the first command. Retain that order too.
  if(!w.state.analysisOrder?.[key])remember(w,key,items);
  const proof=w.state.analysisOrder[key][ordinal(value)];
  return proof?items.find(item=>digest(item)===proof):undefined;
}

async function availableList(w:VoiceWork,op:string,key:string):Promise<Data[]|undefined>{
  try{return rows((await w.call(op))[key]);}
  catch(error){
    if(error instanceof Fault&&error.code==='NOT_AVAILABLE')return undefined;
    throw error;
  }
}

const checkBasis=(goal:Data)=>digest([goal.goalId,goal.revision,goal.reviewToken,rows(goal.results).map(r=>r.criterionId)]);
function goalStatus(w:VoiceWork,result:Data):VoiceResult{
  w.state.analysisChecks=checkBasis(result);
  const outcome=label(result,'outcome','Goal');
  const reason=display(result.reason);
  const results=rows(result.results);
  const next=rows(result.nodes);
  return {
    summary:outcome+'. Goal status is '+words(result.status)+'. '+
      (next.length?next.length+' local snapshot '+(next.length===1?'read is':'reads are')+' proposed.':reason),
    detail:lines([
      next.length?reason:'',
      ...results.slice(0,6).map((result,i)=>{
        const evidence=rows(result.evidence).slice(0,3).map(hit=>
          label(hit,'name','Saved source')+(Number.isInteger(hit.line)?', line '+hit.line:''));
        return 'Check '+(i+1)+' is '+words(result.status)+
          (evidence.length?'. Evidence from '+evidence.join(', '):'')+'. '+display(result.reason);
      }),
      ...next.slice(0,6).map(node=>'Proposed read of '+label(node,'name','a saved source')+'. '+display(node.reason))
    ])
  };
}

async function createGoal(w:VoiceWork,part:string,crossCheck=false):Promise<VoiceResult>{
  if(!w.focus.taskId)return needsTask;
  const outcome=utterance(w,part);
  if(!outcome||outcome.length>400||sensitive(outcome))
    return {summary:'State a short goal without credentials, URLs, or private paths.'};
  const task=await w.call('work.get');
  const criteria=researchCriteria(outcome).map(c=>crossCheck?{...c,crossCheck:true}:c);
  const input={expectedTaskRevision:task.taskRevision,outcome,...(crossCheck&&{criteria})};
  return w.review('Create a private goal',criteria.map((c,i)=>'Check '+(i+1)+'. '+c.query+(crossCheck?' Compare distinct passages.':'')).join('\n')+
    '. Rig will propose reads of saved evidence. You can review those reads before starting them.',
    [w.projectId,w.focus,'goal.open',input,task.checkpointRevision],async()=>{
      const result=await w.call('goal.open',input);
      w.state.analysisGoalId=result.goalId;
      return {...goalStatus(w,result),refresh:true};
    });
}

async function journeyStatus(w:VoiceWork,explicit=false):Promise<VoiceResult>{
  if(!w.focus.taskId)return needsTask;
  const journey=await w.call('journey.get');
  if(journey.revision==='0'){
    if(explicit)return {summary:'This task session has no engineering journey. Say “open engineering journey” to choose the starting evidence.'};
    const checkpoint=(await w.call('work.get')).checkpoint;
    const objective=display(checkpoint?.objective);
    const next=display(checkpoint?.nextStep);
    const blocker=display(checkpoint?.blocker);
    return {
      summary:objective?'The saved task objective is '+objective+'. '+(next?'Your next step is '+next+'.':''):
        'This task has no saved plan. Say “plan how to” followed by what you want to investigate.',
      detail:blocker?'Blocker. '+blocker:undefined
    };
  }
  const stages=rows(journey.stages),current=stages.find(stage=>stage.stage===journey.currentStage);
  if(!current&&(journey.currentStage!==null||!stages.length||stages.some(stage=>stage.status!=='accepted')))
    return {summary:'I could not verify the current stage. Open the engineering journey to refresh it.'};
  return {
    summary:current?'The '+words(journey.kind)+' plan is at '+words(current.stage)+'. This stage is '+words(current.status)+'.'+
      (explicit&&current.nextAction?' '+display(current.nextAction):''):
      'All stages in the saved '+words(journey.kind)+' plan are accepted.',
    detail:current?lines([display(current.nextAction),...rows(current.blockers).map(blocker=>display(blocker))]):undefined
  };
}

async function goal(w:VoiceWork,action:string,index?:string,assignmentId?:string):Promise<VoiceResult>{
  if(!w.focus.taskId)return needsTask;
  const items=await availableList(w,'goal.list','goals');
  if(assignmentId&&!items?.some(item=>item.goalId===assignmentId))
    return {summary:'The original assignment goal is unavailable in this session. Reopen its intake before continuing.'};
  if(!items)return action==='plan'?journeyStatus(w):{summary:'Private goals are unavailable for this task.'};
  if(!items.length)return action==='plan'?journeyStatus(w):
    {summary:'This task has no goals. Say “create a goal to” followed by what you want to investigate.'};
  const selected=action==='list'?undefined:choose(w,items,index,'goalId',assignmentId??w.state.analysisGoalId);
  if(!selected){
    const listed=items.slice(0,10);
    remember(w,'goalId',listed);
    return {
      summary:index?'That goal number is unavailable or changed. Choose again from the refreshed list.':
        items.length+' goals in this task. Say “show goal one” to choose by number.',
      detail:lines(listed.map((item,i)=>(i+1)+'. '+label(item,'outcome','Goal')+' is '+words(item.status)+'.'))
    };
  }
  const goalId=selected.goalId;
  const current=await w.call('goal.get',{goalId});
  if(current.goalId!==goalId||current.revision!==selected.revision)return {summary:'That goal changed. Say “show goals” to refresh the list.'};
  w.state.analysisGoalId=goalId;
  if(action==='show'||action==='plan')return goalStatus(w,current);
  const input={goalId,expectedRevision:current.revision};
  if(action==='options'){
    if(!['open','partial','preview','blocked'].includes(current.status))
      return {summary:'Choose an active goal with unresolved checks.'};
    const options=await w.call('goal.options',{...input,reviewToken:current.reviewToken});
    const checks=rows(options.checks);
    const notes=checks.map(check=>{
      const lessons=rows(check.skills).map(skill=>label(skill,'title','Private skill'));
      return 'Check '+check.number+'. '+display(check.advice,320)+(lessons.length?' Possible skills include '+lessons.join(', ')+'.':'');
    });
    return {summary:notes[0]||'No unresolved checks found.',
      detail:lines([...notes,...(options.catalog?.token?['Use Compare MCP names in the goal to review connector names. No connector was contacted.']:[])])};
  }
  if(action==='decide'){
    const choice=/^mark (?:goal )?check (\w+) (?:as )?(satisfied|disproved) because (.+)$/u.exec(w.command);
    if(!choice)return {summary:'Name the check number, verdict and a short reason.'};
    if(w.state.analysisChecks!==checkBasis(current))return {summary:'Say “show my plan” to review the current checks before marking one.'};
    const position=ordinal(choice[1]);
    const row=current.results[position],reason=utterance(w,choice[3]);
    if(!row||row.waiting||['cancelled','paused'].includes(current.status))return {summary:'Choose a ready check in an active goal.'};
    const criterion=current.criteria[position];
    if(!['human','research'].includes(criterion.type))return {summary:'An exact text check is decided from snapshot evidence.'};
    if(!reason||reason.length>400||sensitive(reason)||sensitive(criterion.query)||sensitive(current.outcome))
      return {summary:'Use Work plan for this decision or give a short reason without credentials or paths.'};
    const payload={...input,criterionId:row.criterionId,verdict:choice[2],reason,reviewToken:current.reviewToken};
    const evidence=rows(row.evidence).map(e=>label(e,'name','Private snapshot')+(e.line?' at line '+e.line:' without a match'));
    return w.review('Mark check '+(position+1)+' '+choice[2],
      [current.outcome,criterion.query,display(row.reason,500),...evidence,'Your reason: '+reason,
        'This records your private judgment on this evidence. It does not approve execution or publication.'].join('\n'),
      [w.projectId,w.focus,'goal.decide',payload],async()=>({...goalStatus(w,await w.call('goal.decide',payload)),refresh:true}));
  }
  if(action==='revise'){
    const outcome=utterance(w,w.command.replace(/^(?:revise|change|update) (?:the )?(?:goal|plan) to /,''));
    if(!outcome||outcome.length>400||sensitive(outcome))return {summary:'Describe a revised goal without credentials or paths.'};
    // Each new clause must inherit the same source restrictions. Different
    // per-clause policies cannot safely be reassigned by an utterance.
    const policies=current.criteria.map(({query,...policy}:Data)=>policy);
    if(!policies.length||policies.some((policy:Data)=>policy.type!=='research'||JSON.stringify(policy)!==JSON.stringify(policies[0])))
      return {summary:'This goal has distinct evidence checks. Revise them individually in Work plan.'};
    const next={...input,outcome,criteria:researchCriteria(outcome).map(c=>({...c,...policies[0]}))};
    const policy=policies[0];
    return w.review('Revise the private goal',label(current,'outcome','Current goal')+' → '+outcome+
      '. This invalidates the prior read preview. Only unchanged evidence checks are retained.'+
      (policy.sourceIds?' Keep the same '+policy.sourceIds.length+' selected sources.':'')+
      (policy.sourceKind?' Keep the source type '+policy.sourceKind+'.':'')+
      (policy.maxAgeSeconds?' Keep the freshness limit of '+policy.maxAgeSeconds+' seconds.':''),[current.reviewToken,next],
      async()=>({...goalStatus(w,await w.call('goal.revise',next)),refresh:true}));
  }
  if(['report','saveReport','design','saveDesign'].includes(action)){
    const design=action==='design'||action==='saveDesign';
    const report=await w.call('goal.report',{...input,...(design&&{format:'design'})});
    const contents=report.blocks.map((b:Data)=>b.text).join('\n');
    if(action==='report'||action==='design')return {summary:report.title+'. '+words(current.status)+'. Review the proposed report before saving.',detail:contents};
    return w.review('Save private investigation report',report.title+'\n'+contents,
      [current.reviewToken,report.previewDigest,report.sources],async()=>{
        const saved=await w.call('document.create',{expectedRevision:'0',previewId:report.previewId,previewDigest:report.previewDigest});
        return {summary:'Saved the report with its checked sources.',refresh:true,tab:'documents',
          display:{kind:'document',documentId:saved.documentId,revision:saved.revision}};
      });
  }
  if(action==='preview'){
    if(current.previewId){
      const result=goalStatus(w,current);
      return assignmentId?{...result,summary:result.summary+' Say run assignment investigation to review the reads.'}:result;
    }
    const next=rows(current.nodes);
    if(!next.length)return goalStatus(w,current);
    return w.review('Save a preview of local goal reads',
      next.map(node=>'Propose reading '+label(node,'name','a saved source',220)+'. '+display(node.reason)).join('\n'),
      [w.projectId,w.focus,'goal.preview',input,current.reviewToken,next],async()=>{
        const preview=await w.call('goal.preview',input);
        const status=goalStatus(w,preview);
        const next=preview.previewId?'Say “run '+(assignmentId?'assignment':'goal')+' investigation” to review these exact reads.':'';
        return {...status,summary:status.summary+(assignmentId&&next?' '+next:''),detail:lines([status.detail??'',next]),refresh:true};
      });
  }
  if(action==='run'){
    if(!current.previewId)return {summary:'Say “preview '+(assignmentId?'assignment':'goal')+' reads” first to choose the exact saved snapshots.'};
    const next=rows(current.nodes);
    const payload={...input,previewId:current.previewId};
    return w.review('Run the private goal investigation',
      next.map(node=>'Read '+label(node,'name','a saved source',220)+'. '+display(node.reason)).join('\n'),
      [w.projectId,w.focus,'goal.start',payload,current.reviewToken,next],async()=>{
        const result=await w.call('goal.start',payload);
        return {...goalStatus(w,result),refresh:true};
      });
  }
  if(current.status==='cancelled')return goalStatus(w,current);
  if((action==='pause'&&current.status==='paused')||(action==='resume'&&current.status!=='paused'))return goalStatus(w,current);
  const operation=action==='stop'?'goal.stop':action==='pause'?'goal.pause':'goal.resume';
  return w.review(action==='stop'?'Permanently stop the private goal':action==='pause'?'Pause the private goal':'Resume the private goal',
    label(current,'outcome','Goal')+'. This clears any pending preview of proposed reads.',
    [w.projectId,w.focus,operation,input,current.reviewToken],async()=>{
      const result=await w.call(operation,input);
      return {...goalStatus(w,result),refresh:true};
    });
}

function evidenceLine(hit:Data,number:number,includeExcerpt=true){
  const name=label(hit,'title','Saved result');
  const project=display(hit.projectName);
  const revision=typeof hit.revision==='string'&&/^\d{1,10}$/u.test(hit.revision)?' revision '+hit.revision:'';
  const line=Number.isSafeInteger(hit.line)&&hit.line>0?' line '+hit.line:'';
  const excerpt=includeExcerpt?display(hit.excerpt,210):'';
  const library=hit.tier==='knowledge'?[display(hit.heading,100),display(hit.scope),display(hit.group,80),
    display(hit.purpose),display(hit.state)||'unverified'].filter(Boolean).join(' · '):'';
  return 'Passage '+number+'. '+name+(project?' from '+project:'')+revision+line+'.'+
    (library?' '+library+'.':'')+(excerpt?' '+excerpt:'');
}

// Retain citation labels for only the most recent local result. An ordinal
// can never select a fresh result list or authorize reading a connector.
async function citation(w:VoiceWork,number?:number):Promise<VoiceResult>{
  const active=w.state.analysisResearch;
  const labels=rows(active?.labels);
  const selected=number!==undefined?labels.find(row=>row.number===number):labels.find(row=>row.cited);
  if(active?.projectId!==w.projectId||!active.turnId||!selected)
    return {summary:'Ask a new research question, then choose a displayed passage number for its source.'};
  delete w.state.analysisResearch;
  const check=await w.project('research.check',{turnId:active.turnId});
  if(check.current!==true||active.validUntil&&Date.now()>=active.validUntil)
    return {summary:'The source changed or expired. Search again.'};
  active.cited=selected.cited;
  w.state.analysisResearch=active;
  return {summary:(selected.cited?'Cited source. ':'Search match only. ')+selected.label,
    detail:'Source details only. Open Research and search again to inspect the passages.'};
}

async function research(w:VoiceWork,action:'open'|'ask'|'widen'|'stop',part?:string,library=false):Promise<VoiceResult>{
  const active=w.state.analysisResearch;
  const turnId=active?.projectId===w.projectId?active.turnId:undefined;
  // Retire the old subject even if the replacement is invalid or interrupted.
  delete w.state.analysisResearch;
  if(action!=='open'&&!turnId)return {summary:'Begin a local search by saying “research” followed by your question.'};
  if(action==='stop'){
    await w.project('research.stop',{turnId});
    return {summary:'Stopped this private research thread.'};
  }
  const question=part===undefined?'':utterance(w,part);
  if(action!=='widen'&&(!question||question.length>300||sensitive(question)))
    return {summary:'State a short research question without credentials, URLs, or private paths.'};
  const libraryOnly=action==='open'?library:action==='ask'&&active.libraryOnly===true;
  const result=action==='open'?await w.project('research.open',{question,mode:libraryOnly?'private':'auto'}):
    action==='ask'?await w.project('research.ask',{turnId,question}):await w.project('research.widen',{turnId});
  const validUntil=result.knowledgeValidUntil;
  if(validUntil&&Date.now()>=validUntil)return {summary:'The source expired. Search again.'};
  const thread:Data={projectId:w.projectId,turnId:result.turnId,libraryOnly,validUntil};
  w.state.analysisResearch=thread;
  const entries=rows(result.results);
  const visible=entries.map((_,index)=>index+1).filter(n=>!libraryOnly||entries[n-1].tier==='knowledge');
  function details(intro:string[],order:number[],cited=new Set<number>()){
    const content=intro.filter(Boolean),labels:Data[]=[];
    for(const number of order.slice(0,4)){
      const row=entries[number-1],label=evidenceLine(row,number,false);
      if([...content,label].join('\n').length>1600)break;
      labels.push({number,cited:cited.has(number),label});
      content.push(evidenceLine(row,number,!cited.has(number)));
    }
    thread.labels=labels;
    return lines(content);
  }
  const {answer}=result;
  const citations=answer?.citations;
  const excerpt=answer?.text;
  const coverage=result.truncated?'The search reached its coverage limit.':'';
  if(answer?.kind==='passage'&&!result.truncated&&Array.isArray(citations)&&citations.length&&citations.length<=entries.length&&
    citations.every(number=>Number.isSafeInteger(number)&&visible.includes(number))&&
    typeof excerpt==='string'&&excerpt.length<=320&&excerpt.isWellFormed()&&display(excerpt,320)){
    const [number]=citations;
    const first=entries[number-1];
    const cited=new Set<number>(citations);
    if(cited.size===citations.length&&citations.every(index=>{
      const source=entries[index-1]?.excerpt;
      return typeof source==='string'&&source.trim()===excerpt&&
        (entries[index-1].tier!=='knowledge'||entries[index-1].state==='reviewed'&&entries[index-1].canQuote===true);
    })){
      thread.cited=true;
      const ordered=new Set([...cited,...visible]);
      return {
        summary:(first.tier==='knowledge'?evidenceLine(first,number,false):'Passage '+number+' from '+label(first,'title','a saved source')+'.')+' '+excerpt,
        detail:details(['Cited evidence '+[...cited].join(', '),excerpt],[...ordered],cited)
      };
    }
  }
  if(libraryOnly){
    const conflict=visible.some(n=>entries[n-1].state==='conflict');
    const summary=conflict?'Library statements conflict. Check the sources before relying on them.':
      visible.length?'I found library passages but cannot confirm an answer. Review their status and citations.':
      'No library passage was available in the bounded results.';
    return {summary,detail:details(['Showing only library matches from private saved work and library search.',coverage],visible)};
  }
  const reason=answer?.kind==='abstain'?display(result.reason,600):'';
  const summary=entries.length?'I cannot confirm an answer from the saved passages.':'I found no matching saved evidence.';
  return {
    summary:reason?summary+' '+reason:summary,
    detail:details([reason,coverage],visible)
  };
}

export async function voiceResearch(w:VoiceWork):Promise<VoiceResult|undefined>{
  const cmd=w.command;
  const ask=/^(?:research follow[- ]up|follow[- ]up research) (.+)$/u.exec(cmd);
  if(ask)return research(w,'ask',ask[1]);
  if(/^(?:widen|expand) (?:the )?research(?: scope)?$/u.test(cmd))return research(w,'widen');
  if(/^(?:stop|end) (?:the )?research$/u.test(cmd))return research(w,'stop');
  const open=/^(?:research|look up in (?:my |the )?saved work) (.+)$/u.exec(cmd);
  if(open)return research(w,'open',open[1]);
  const request=privateEvidenceRequest(cmd);
  if(request?.kind==='library'&&request.query)return research(w,'open',request.query,true);
  if(request?.kind==='source')return citation(w,request.number);
  const follow=cmd.replace(/^(who|what|where)'s /,'$1 is ');
  if(/^(?:who (?:owns|maintains|is on[ -]call for|handles escalations for|can approve) (?:it|this service|that service)|what (?:is|was) its (?:p\d{1,2} )?(?:latency|timeout|duration|size|retry limit)|where is it (?:enabled|available|disabled)|what does (?:it|this service|that service) depend on)$/u.test(follow)){
    const active=w.state.analysisResearch;
    if(!w.projectId||active?.projectId!==w.projectId||!active.cited)
      return {summary:'Name the service in a new research question. I need a current cited answer in the same project.'};
    return research(w,'ask',follow);
  }
  // An unrelated command must not silently carry the subject or numbering
  // into its answer. Keep only the turn for an explicit follow-up or stop.
  if(w.state.analysisResearch){
    delete w.state.analysisResearch.cited;
    delete w.state.analysisResearch.labels;
  }
  if(request)return {summary:privateEvidenceHint(request.kind)};
}

const intakeOnly={summary:'Open the original intake session for this assignment. No other task or session was used.'};

async function intakeFollowup(w:VoiceWork):Promise<VoiceResult>{
  if(!w.focus.taskId)return needsTask;
  const task=await w.call('work.get');
  if(!task.incoming||task.incoming.sessionId!==w.focus.sessionId)return intakeOnly;
  const {intakePlan:plan}=await w.call('goal.list');
  if(!plan)return {summary:'There is no new follow-up to review. Use show goals to see earlier plans.'};
  const input={expectedTaskRevision:task.taskRevision,intakeBasis:plan.basis};
  const detail=[plan.outcome,...rows(plan.inputs).map(row=>row.kind+'. '+row.freshness+'. Reported '+row.reportedAt+
      '. Received '+new Date(row.receivedAt).toISOString()+'.'),
    ...rows(plan.criteria).map(row=>row.query+' in '+row.sourceIds.length+' '+row.sourceKind+' snapshots.'),
    ...plan.gaps,plan.omitted?plan.omitted+' other observations are outside this review.':'',
    'This creates a separate private goal. Review its reads before starting.'].filter(Boolean).join('\n');
  return w.review('Create a private follow-up for the latest reported observations',detail,
    [w.projectId,w.focus,'goal.open',input,task.checkpointRevision,plan],async()=>{
      const result=await w.call('goal.open',input);
      w.state.analysisGoalId=result.goalId;
      return {...goalStatus(w,result),refresh:true};
    });
}

async function assignment(w:VoiceWork,action:'show'|'plan'|'preview'|'run'|'report'):Promise<VoiceResult>{
  if(!w.focus.taskId)return {summary:'Say list assignments and open one in its intake session.'};
  const view=await w.call('work.get');
  const source=view.incoming;
  if(!source||source.sessionId!==w.focus.sessionId)return intakeOnly;
  const goalId=source.requirementGoalId??source.goalId;
  if(action!=='show'){
    if(!goalId)return {summary:'No original goal is available for this assignment. Review its incoming evidence in Files.'};
    // Never infer this target from goal order or the last manually selected
    // plan. A confirmation reconstructs this same scoped association.
    return goal(w,action,undefined,goalId);
  }
  const assessment=source.providerHistory?.assessment;
  const summary=display(assessment?.summary??source.summary,420)||'Review the intake summary in this task.';
  const gaps=(assessment?.gaps??source.gaps??[]).map((gap:unknown)=>display(gap)).filter(Boolean);
  const next=goalId?'Say show assignment plan to inspect the original evidence checks.':'Review the supplied inputs in Files.';
  return {summary:'Incoming '+words(source.kind==='local'?'assignment':source.kind)+'. '+summary+' '+next,
    detail:lines([summary,display(assessment?.handoff,400),...gaps,next])};
}

const incidentKinds=new Set(['ticket','pager','metrics','logs','release','ci','decision']);

type Purpose='incident'|'review';
async function investigation(w:VoiceWork,action:'prepare'|'run'|'status',purpose?:Purpose):Promise<VoiceResult>{
  if(!w.focus.taskId)return needsTask;
  if(action==='prepare'){
    // A failed replacement must not leave an earlier plan runnable.
    delete w.state.analysisPlan;
    delete w.state.analysisInvestigation;
  }
  const saved=w.state.analysisPlan;
  const active=w.state.analysisInvestigation;
  const incident=(purpose??saved?.purpose??active?.purpose)==='incident';
  const again=incident?'Say “investigate this incident” for a fresh plan.':
    'Say “prepare local investigation” for a fresh plan.';
  if(action==='status'&&!saved){
    if(!active||purpose&&purpose!==active.purpose)return {summary:'There is no matching voice investigation in this task. '+again};
    const {investigationId}=active;
    try{
      const result=await w.call('investigation.get',{investigationId});
      if(result.status==='complete'||result.status==='partial'){
        const card=await w.call('assistant.card',{investigationId});
        return {summary:display(card.summary,260)||'The local investigation is '+words(result.status)+'.',
          detail:lines([...(card.gaps??[]).slice(0,4).map((gap:unknown)=>display(gap)),
            ...rows(card.citations).slice(0,4).map(cite=>'Evidence from '+label(cite,'name','a saved source')+'.')])};
      }
      return {summary:'The local investigation is '+words(result.status)+'.'};
    }catch(error){
      if(!(error instanceof Fault&&error.code==='NOT_AVAILABLE'))throw error;
      delete w.state.analysisInvestigation;
      return {summary:'This investigation expired or is unavailable. '+again};
    }
  }
  if(action!=='prepare'&&(!saved||purpose&&purpose!==saved.purpose))
    return {summary:'There is no matching prepared investigation. '+again};
  const task=await w.call('work.get');
  const evidence=await w.call('file.list');
  const files=rows(evidence.files);
  const incoming=incident&&(task.incoming||rows(task.sessions).some(row=>row.incomingAssignment));
  if(incoming&&(task.incoming?.sessionId!==w.focus.sessionId||task.incoming.kind!=='incident')){
    delete w.state.analysisPlan;
    return intakeOnly;
  }
  const journey=incoming?await w.call('journey.get'):undefined;
  const basis=[task.taskRevision,task.checkpointRevision,evidence.manifestDigest,journey?.revision];
  const describe=(step:Data)=>{
    const file=files.find(item=>item.fileId===step.fileId);
    const fallback=file?words(file.kind)+' snapshot '+(files.indexOf(file)+1)+' revision '+file.revision:'a saved snapshot';
    return 'Read '+label(step,'name',fallback,180)+(file?.hasDraft?' from its private draft':' from its saved snapshot')+
      '. '+display(step.reason);
  };
  if(action==='prepare'){
    delete w.state.analysisPlan;
    let candidates=files.filter(file=>file.kind!=='rehearsal'&&!file.conflict&&(!incident||incidentKinds.has(file.kind)));
    if(incoming){
      // Prefer the current provider observations and the selected diagnosis.
      // Unrelated project metrics must never fill an empty incident window.
      const diagnosis=rows(journey?.stages).find(step=>step.stage==='diagnosis'&&step.status!=='stale');
      const names=new Set<string>([...(task.incoming.providerHistory?.assessment?.evidenceFileIds??[]),
        ...rows(diagnosis?.files).map(file=>file.fileId)]);
      const attached=new Map(candidates.filter(file=>!file.hasDraft).map(file=>[file.fileId,file]));
      candidates=[...names].map(key=>attached.get(key)).filter((file):file is Data=>!!file);
      if(!candidates.length)return {summary:'This incident has no current linked reports. Refresh its intake before investigating.'};
    }
    if(!candidates.length)return {summary:'This task has no available '+(incident?'incident ':'')+'snapshots for a local investigation.'};
    const started=performance.now();
    const plan=await w.call('assistant.prepare',{
      expectedTaskRevision:task.taskRevision,purpose,transport:'local',
      ...(incident?{fileIds:candidates.slice(0,10).map(file=>file.fileId)}:{})
    });
    const steps=rows(plan.steps);
    if(!steps.length)return {summary:'Rig found no applicable saved evidence for this investigation.'};
    if(plan.manifestDigest!==evidence.manifestDigest||incoming&&steps.some(step=>!candidates.slice(0,10).some(file=>file.fileId===step.fileId)))
      return {summary:'The snapshots changed. '+again};
    w.state.analysisPlan={plan,basis,purpose,expires:started+plan.expiresInMs};
    return {
      summary:'The local investigation proposes '+steps.length+' saved snapshot '+(steps.length===1?'read.':'reads.')+
        (incoming&&candidates.length>steps.length?' '+(candidates.length-steps.length)+' other linked snapshots omitted.':'')+
        ' Say “run prepared investigation” to review them.',
      detail:lines(steps.map(describe))
    };
  }
  if(saved.expires<=performance.now()||saved.basis.some((value:unknown,i:number)=>value!==basis[i])){
    delete w.state.analysisPlan;
    return {summary:'The read plan expired or its evidence changed. '+again};
  }
  if(action==='status')return {summary:(incident?'An incident':'A local')+' read plan is ready for review. Say “run prepared investigation”.'};
  const input={planId:saved.plan.planId,planDigest:saved.plan.planDigest};
  return w.review('Run the prepared '+(incident?'incident':'local')+' investigation',
    rows(saved.plan.steps).map(describe).join('\n'),
    [w.projectId,w.focus,'investigation.start',saved.purpose,basis,input],async()=>{
      delete w.state.analysisPlan;
      const result=await w.call('investigation.start',input);
      w.state.analysisInvestigation={investigationId:result.investigationId,purpose:saved.purpose};
      return {summary:'The local investigation is '+words(result.status)+'. Say “show investigation status” to check the findings.'};
    });
}

function assessment(name:string,value:Data|undefined){
  return value?name+' is '+words(value.status)+'. '+display(value.reason):'';
}

const noDelivery={summary:'There are no saved deliveries in this task session.'};
async function deliverySelection(w:VoiceWork,index?:string,list=false):Promise<{draft:Data;number:number}|VoiceResult|undefined>{
  const items=await availableList(w,'delivery.list','items');
  if(!items)return {summary:'Delivery evidence is unavailable for this task.'};
  if(!items.length)return index||list||w.state.analysisDeliveryId||w.state.analysisOrder?.deliveryId?noDelivery:undefined;
  const state=w.state;
  const item=list||!index&&state.analysisDeliveryNeedsChoice?undefined:choose(w,items,index,'deliveryId',state.analysisDeliveryId);
  // A follow-up like “what needs retesting” stays on the exact revision
  // chosen in this conversation. An unrelated insert must not renumber it.
  const changed=!list&&!index&&(state.analysisDeliveryId?item?.revision!==state.analysisDeliveryRevision:
    item&&state.analysisOrder?.deliveryId&&!state.analysisOrder.deliveryId.includes(digest(item)));
  if(!item||changed){
    delete state.analysisDeliveryId;
    delete state.analysisDeliveryRevision;
    state.analysisDeliveryNeedsChoice=!!(index||changed||items.length>1);
    const listed=items.slice(0,10);
    remember(w,'deliveryId',listed);
    return {
      summary:changed?'The selected delivery changed. Choose again from the refreshed list.':
        index?'That delivery number is unavailable or changed. Choose again from the refreshed list.':
        items.length+' private delivery bundles. Say “review delivery one” to choose by number.',
      detail:lines(listed.map((row,i)=>(i+1)+'. Delivery '+row.deliveryId.slice(0,8)+' · revision '+row.revision+' · '+words(row.lastAction)))
    };
  }
  const draft=await w.call('delivery.get',{deliveryId:item.deliveryId});
  if(draft.deliveryId!==item.deliveryId||draft.revision!==item.revision){
    delete state.analysisDeliveryId;
    delete state.analysisDeliveryRevision;
    state.analysisDeliveryNeedsChoice=true;
    return {summary:'That delivery changed. Say “list deliveries” to refresh the list.'};
  }
  w.state.analysisDeliveryId=item.deliveryId;
  state.analysisDeliveryRevision=item.revision;
  delete state.analysisDeliveryNeedsChoice;
  const blocked=deliveryBlock(draft);
  if(blocked)return blocked;
  if(!w.state.analysisOrder?.deliveryId)remember(w,'deliveryId',items);
  return {draft,number:w.state.analysisOrder.deliveryId.indexOf(digest(item))+1};
}

async function deliveryReview(w:VoiceWork,index:string|undefined,record:boolean):Promise<VoiceResult>{
  if(!w.focus.taskId)return needsTask;
  const selection=await deliverySelection(w,index);
  if(!selection||'summary' in selection)return selection??noDelivery;
  const {draft,number}=selection;
  const {bundle,plan,critique,pr}=draft;
  const files=rows(bundle.files).map(({name,diff})=>({name,diff}));
  const {sequence,requirement,checksSummary,checkLines,boundary}=deliveryFacts(draft);
  // Keep the full source and proofs in the confirmation fingerprint. Speak
  // short references in the daemon findings without relaxing the credential
  // filter for any supplied text, including file names and the diff.
  const findings=critique.assessment.map((line:string)=>{
    for(const id of [bundle.requirement?.fileId,bundle.after?.deliveryId])
      if(id)line=line.replace(id,id.slice(0,8));
    return line;
  });
  const summary=[
    'Private review only. No execution, checkout change or submission.',
    bundle.repository+' from '+bundle.base+' to '+bundle.head+', revision '+draft.revision+'.',
    sequence,requirement,
    ...(bundle.snapshotRoot===undefined?[]:[
      'Private snapshots only. No checkout is linked to this mapping.',
      ...files.map(f=>bundle.snapshotRoot+'/'+f.name+' maps to repository path '+f.name+'.')]),
    'Plan. '+plan.summary,...plan.risks.map((s:string)=>'Risk. '+s),...plan.checks.map((s:string)=>'Proposed check. '+s),
    ...critique.findings,...critique.openQuestions,...findings,
    'Proposed pull request. '+pr.title+'. '+pr.body,'Rollback. '+pr.rollback,
    draft.repair?'This is a repair. Review the separate retest evidence.':'',
    boundary,checksSummary,...checkLines.slice(3),assessment('Release',draft.release)
  ].filter(Boolean).join('\n');
  const details=summary+'\n'+files.map(f=>f.diff).join('\n');
  if(!files.length||details.length>3400||sensitive(details)||rows(draft.links.order).some(step=>sensitive(step.repository))||
     draft.links.requirementName&&sensitive(draft.links.requirementName)||rows(draft.ci.checks).some(check=>sensitive(check.name)))
    return {summary:'Open Delivery review to inspect this larger or sensitive change. No review was recorded.'};
  if(!record)return {summary:(number?'Delivery '+number:'The selected delivery')+' changes '+files.length+' files. '+display(pr.title)+'. '+sequence+' '+requirement,
    detail:details};
  if(!draft.reviewDigest)return {summary:'This private review was already recorded.'};
  const input={deliveryId:draft.deliveryId,expectedTaskRevision:bundle.taskRevision,expectedRevision:draft.revision,reviewDigest:draft.reviewDigest};
  const basis=digest([bundle.bundleDigest,bundle.requirement,bundle.after,draft.links,draft.ci,draft.release,draft.repair]);
  return w.review('Record private delivery review',details,{op:'delivery.review',summary,files,input,basis},async()=>{
    const changed=await w.call('delivery.review',input);
    if(changed.deliveryId===draft.deliveryId&&changed.proof?.current)w.state.analysisDeliveryRevision=changed.revision;
    return {summary:changed.proof?.current?'Private review recorded. No code ran or left Rig.':'Check the delivery receipt before proceeding.',refresh:true};
  });
}

async function reviewEvidence(w:VoiceWork,kind:'delivery'|'test'|'ci'|'release'|'monitoring',index?:string):Promise<VoiceResult>{
  if(!w.focus.taskId)return needsTask;
  const selection=await deliverySelection(w,index);
  if(selection){
    if('summary' in selection)return selection;
    // Only delivery.get has checked freshness and correlated the observations
    // with the exact change. Project files can describe unrelated tasks.
    const {draft}=selection;
    if(kind==='delivery')return deliveryReadiness(draft,'readiness');
    const release=kind==='release'||kind==='monitoring';
    const ci=assessment('Saved CI evidence',draft.ci);
    const deployment=assessment('Saved release evidence',draft.release);
    return {
      summary:release?deployment+' Live monitoring is unavailable.':ci+' Rig ran no tests. Simulation cannot verify execution.',
      detail:lines([
        'Delivery '+draft.deliveryId.slice(0,8)+' · revision '+draft.revision,
        ...(release?rows(draft.release?.objectives).slice(0,5).map(row=>
          (display(row.objective?.name)||'Objective')+(Number.isSafeInteger(row.values?.candidate?.value)?
            ' recorded '+row.values.candidate.value:' has no candidate measurement')+'. '+words(row.status)+'.'):[]),
        ...((kind==='ci'||kind==='test')?rows(draft.ci?.checks).slice(0,6).map(check=>
          label(check,'name','Check')+' reports '+words(check.status)+'.'):[])
      ])
    };
  }
  if(kind==='delivery')return noDelivery;
  if(kind==='monitoring')return metrics(w);
  const kinds=kind==='release'?['release','metrics']:kind==='test'?['test','ci']:['ci'];
  const files=rows((await w.call('file.list')).files).filter(file=>kinds.includes(file.kind));
  const count=files.length+' saved '+(kind==='release'?'release or metrics':kind)+' '+(files.length===1?'snapshot.':'snapshots.');
  const ci=files.filter(file=>file.kind==='ci'&&!file.conflict);
  let observation='';
  if((kind==='test'||kind==='ci')&&ci.length===1){
    const data=await w.call('file.open',{fileId:ci[0].fileId});
    if(!data.conflict&&data.fileId===ci[0].fileId&&data.revision===ci[0].revision&&
       data.baseDigest===ci[0].baseDigest&&!/^\s*(?:\{|\[)/.test(data.base)){
      const excerpt=String(data.base).split(/\r?\n/).find(line=>/\b(?:failed|failures?|error|passed|skipped|success)\b/i.test(line));
      if(excerpt&&display(excerpt))observation=' Saved CI record, '+display(ci[0].name)+'. '+display(excerpt,220);
    }
  }
  return {
    summary:'Project snapshots only. No delivery is linked. '+(kind==='release'?'Live monitoring is unavailable. ':'')+count+observation,
    detail:lines([observation,...files.slice(0,8).map(file=>label(file,'name','Saved snapshot')+'.')])
  };
}

async function metrics(w:VoiceWork,index?:string):Promise<VoiceResult>{
  if(!w.focus.taskId)return needsTask;
  const files=rows((await w.call('file.list')).files).filter(file=>file.kind==='metrics'&&!file.conflict);
  if(!files.length)return {summary:'There are no saved metrics snapshots in this project view. Live monitoring is unavailable.'};
  const chosen=choose(w,files,index,'fileId');
  if(!chosen){
    const listed=files.slice(0,10);
    remember(w,'fileId',listed);
    return {
      summary:index?'That metrics number is unavailable or changed. Choose again from the refreshed list.':
        files.length+' saved project metrics snapshots. Say “show metrics snapshot one” to choose by number. Live monitoring is unavailable.',
      detail:lines(listed.map((file,i)=>(i+1)+'. '+label(file,'name','Saved metrics snapshot')+'.'))
    };
  }
  const opened=await w.call('file.open',{fileId:chosen.fileId});
  if(opened.fileId!==chosen.fileId||opened.conflict||opened.revision!==chosen.revision||opened.baseDigest!==chosen.baseDigest)
    return {summary:'The metrics snapshot changed. Ask for it again to review the saved revision.'};
  try{
    const observed=readMetrics(opened.base);
    const readings=observed.measurements.slice(0,8).map(row=>(display(row.name)||'Measurement')+
      ' recorded '+row.value+' across '+row.samples+' samples.');
    return {
      summary:'Project snapshot '+label(chosen,'name','of saved metrics')+'. Saved '+observed.cohort+' measurements for '+(display(observed.service)||'the selected service')+
        '. '+readings.slice(0,2).join(' ')+' Live monitoring is unavailable.',
      detail:lines([
        'Observed '+new Date(observed.start).toISOString()+' to '+new Date(observed.end).toISOString()+'.',
        ...readings
      ])
    };
  }catch{
    return {summary:'The selected snapshot has no readable structured metrics. You can review the saved file in this task.'};
  }
}

type ImpactDirection='incoming'|'outgoing'|'both';
const folded=(name:string)=>name.normalize('NFKC').toLowerCase();
function spokenRoute(part:string){
  const match=/^(?:the )?(?:(?:http )?(?:route|endpoint) )?(get|post|put|patch|delete|head|options) (.+?)(?: (?:on|in) (?:the )?(?:service )?(.+))?$/.exec(part);
  if(!match)return;
  const path=match[2].replace(/ *\bslash\b */g,'/').replace(/ *\/ */g,'/').replace(/ (?:dash|hyphen) /g,'-');
  if(!/^\/(?:[a-z0-9._~-]+\/)*[a-z0-9._~-]*$/.test(path)||path.split('/').some(p=>p==='..'||p==='.'))return;
  return {name:match[1]+' '+path,owner:match[3]};
}

async function impact(w:VoiceWork,part:string,direction:ImpactDirection='both'):Promise<VoiceResult>{
  if(!w.projectId)return {summary:'Open a project to review its saved service map.'};
  const route=spokenRoute(part);
  const kind=route?'endpoint':'service';
  if(!part||part.length>180||sensitive(part)||route&&sensitive(route.name))
    return {summary:'Name a service or a literal HTTP route from the project map.'};
  const matches:Data[]=[];
  let generation:unknown,cursor:unknown;
  for(let page=0;page<5;page++){
    const result=await w.project('graph.neighbors',{kind,...(generation===undefined?{}:{generation}),...(cursor?{cursor}:{})});
    generation=result.generation;
    cursor=result.cursor;
    for(const node of rows(result.nodes)){
      if(typeof node.name==='string'&&folded(node.name)===(route?.name??part))matches.push(node);
    }
    if(!cursor||matches.length>4)break;
  }
  const ambiguous={summary:route?'Several routes share that name. Include the owning service or select the route in the map.':
    'The project map has multiple services with that name. Select the specific service in the map.'};
  if(matches.length>4||matches.length>1&&!route?.owner)return ambiguous;
  if(cursor)return {summary:'The lookup reached its limit. Open the project map to select the '+kind+'.'};
  // Resolve the service through the same generation as the lookup. Identical
  // paths on different hosts cannot be disambiguated by result order.
  let selected:Data|undefined;
  for(const node of matches){
    const result=await w.project('impact.preview',{nodeId:node.id,generation,depth:3,direction,limit:6});
    if(route){
      const owners=rows(result.originServices);
      if(owners.length!==1||!display(owners[0].name))continue;
      if(route.owner&&folded(owners[0].name)!==route.owner)continue;
    }
    if(selected)return ambiguous;
    selected=result;
  }
  if(!selected)return {summary:'I could not identify that '+kind+' in the saved project map.'};
  const subject=display(selected.node.name,120)+(route?' on '+display(selected.originServices[0].name,70):'');
  const paths=rows(selected.paths);
  const warning=paths.some(p=>rows(p.transitions).some(step=>step.edge?.httpMatch==='host_only'));
  const tentative=paths.some(p=>p.classification==='unknown');
  const caveat=warning?' Some calls match only the service host. Verify the method and path.':
    tentative?' Some paths have missing or stale evidence.':'';
  const services=[...new Set(paths.filter(p=>p.hops===1).map(p=>display(p.service?.name,50)+(p.environment?' in '+display(p.environment,50):'')).filter(Boolean))];
  const relationship=direction==='incoming'?'direct dependents':direction==='outgoing'?'direct dependencies':'directly connected services';
  const description=route&&direction!=='incoming'?' Outgoing paths refer to the owning service.':'';
  const limited=selected.cursor||selected.coverage?.truncated?' Coverage is limited.':'';
  return {
    summary:(paths.length?'The saved map for '+subject+' shows '+relationship+' including '+(services.slice(0,3).join(', ')||'an unnamed service')+
      '. '+paths.length+(selected.cursor?' or more':'')+' possible '+(paths.length===1?'path':'paths')+' within three hops.':
      'I found no supporting impact path for '+subject+' in the saved map.')+description+caveat+limited,
    detail:lines([
      display(selected.coverage?.reason,400),
      ...paths.map(path=>(path.direction==='incoming'?'Dependent':'Dependency')+' · '+(display(path.service?.name)||'Mapped service')+(path.environment?' · '+display(path.environment,50):'')+
        ' · '+words(path.classification)+' at '+path.hops+(path.hops===1?' hop.':' hops.')),
      ...(selected.coverage?.sourceGaps??[]).slice(0,3).map((item:Data)=>display(item.gap))
    ])
  };
}

export const intakeFollowupRequest=(command:string)=>
  /^(?:plan|review|prepare|create|open) (?:a |the |my )?(?:latest |new )?(?:incident|assignment) follow[ -]?up$/u.test(command);

export async function analysis(w:VoiceWork):Promise<VoiceResult|undefined>{
  const cmd=w.command;
  if(intakeFollowupRequest(cmd))return intakeFollowup(w);
  if(/^(?:(?:show|read|review|summari[sz]e)(?: me)? (?:my |this |the )?(?:incoming )?assignment(?: brief| status)?|what (?:is my assignment|does (?:this|my) assignment require))$/u.test(cmd))
    return assignment(w,'show');
  if(/^(?:show|read|review) (?:the |my |this )?(?:assignment plan|plan for (?:my|this) assignment)$/u.test(cmd))return assignment(w,'plan');
  if(/^(?:preview (?:the |my )?assignment reads|investigate (?:this |my |the )?assignment)$/u.test(cmd))return assignment(w,'preview');
  if(/^run (?:the |my )?assignment investigation$/u.test(cmd))return assignment(w,'run');
  if(/^(?:show|preview|read) (?:my |the )?assignment report$/u.test(cmd))return assignment(w,'report');
  if(/\b(?:my|this|the|incoming) assignments?\b|\bassignment (?:plan|report|investigation|reads)\b/u.test(cmd))
    return {summary:'Use the current intake session. Say list assignments, review my assignment or show assignment plan.'};
  const changes=/^(?:what(?: has)? changed (?:in|on|for|since) (?:this |the |my )?(?:incident|page)|(?:read|show|summari[sz]e|review|describe)(?: me)? (?:this |the |my )?(?:latest )?(?:incident changes|incident update history|incident evidence timeline|next incident checks)|what (?:should i|can i|do i) check next (?:for|in|on) (?:this |the |my )?incident)$/u.test(cmd);
  if(changes){
    if(!w.focus.taskId)return needsTask;
    const {incoming}=await w.call('work.get');
    if(!incoming||incoming.kind!=='incident'||incoming.sessionId!==w.focus.sessionId)return intakeOnly;
    const view=incoming.investigation;
    if(!view||view.status==='unavailable')return {summary:'The linked incident evidence could not be verified. Reopen the intake session.'};
    const what=rows(view.changes),next=rows(view.nextChecks);
    const lead=cmd.includes('check')?next:cmd.endsWith('timeline')?rows(view.timeline):what;
    return {summary:lines([display(view.summary,280),...lead.slice(0,2).map(row=>display(row.summary,240))]).replace(/\n/g,' '),
      detail:lines(['Private incident review · '+new Date(view.asOf).toISOString(),
        ...what.map(row=>'Change · '+display(row.summary,350)),
        ...next.map(row=>'Check · '+display(row.summary,350)),
        ...rows(view.timeline).slice(0,8).map(row=>(row.reportedAt??'Event time unknown')+' · '+row.state+(row.late?' · late arrival':'')+' · '+display(row.summary,240))])};
  }
  const trends=/^(?:show|review|check|read|compare|describe) (?:me )?(?:the )?(?:(\d{1,4})[ -]seconds? )?(?:(?:p95 )?(latency|queue(?: depth)?|errors?|error rate|incident|metric|monitoring) )?trends?$/u.exec(cmd);
  const latency=/^(?:show|review|check|read) (?:the )?(?:p95 )?latency$/u.test(cmd);
  if(trends||latency){
    if(!w.focus.taskId)return needsTask;
    const task=await w.call('work.get'),source=task.incoming;
    if(!source||source.sessionId!==w.focus.sessionId||source.kind!=='incident')return intakeOnly;
    const name=trends?.[2];
    const metric=latency||name==='latency'?'latency':name?.startsWith('queue')?'queue':name?.startsWith('error')?'errors':undefined;
    const {selected,options,more}=trendRows(source.providerHistory?.assessment?.telemetry,metric,trends?.[1]);
    if(!selected.length)return {summary:options?'No match among the reported series. Available readings include '+options:
      'No comparable metrics in the current incident selection.'};
    if(selected.length>1)return {summary:'There are '+selected.length+' matching metric series. Choose the metric and window length. '+options};
    const series=selected[0];
    return {summary:series.label+' over '+series.windowSeconds+' seconds. '+series.summary+more,
      detail:lines([...series.points].reverse().map(p=>'· '+trendDetail(p)))};
  }
  const inspectTelemetry=/^(?:show|review|check|read) (?:the )?(?:telemetry|incident timeline|monitoring status|monitoring|current metrics)$/u.test(cmd);
  if(inspectTelemetry||/^(?:read|show|summari[sz]e|give me) (?:the )?(?:latest )?(?:incident handoff|provider assessment|incident updates?)$/u.test(cmd)){
    if(!w.focus.taskId)return needsTask;
    const task=await w.call('work.get');
    const source=task.incoming;
    if((source||rows(task.sessions).some(row=>row.incomingAssignment))&&source?.sessionId!==w.focus.sessionId)
      return intakeOnly;
    const assessment=source?.sessionId===w.focus.sessionId&&source.providerHistory?.assessment;
    if(assessment&&(!inspectTelemetry||assessment.telemetry)){
      const evidence=inspectTelemetry?assessment.telemetry:assessment;
      return {summary:display(evidence.summary,400)||'Review the latest reports in the incident.',
        detail:lines([display(evidence.handoff,600),...evidence.gaps.map((gap:string)=>display(gap)),
          ...rows(assessment.telemetry?.timeline).map(item=>display(item.at+' · '+item.freshness+' · '+item.summary,300))])};
    }
    if(source?.kind==='incident'){
      if(inspectTelemetry)return {summary:'No current telemetry is linked to this incident. Review its supplied handoff before relying on monitoring.'};
      return {summary:'Saved incident handoff. '+(display(source.summary,400)||'Review the incident evidence in Files.'),
        detail:lines((source.gaps??[]).map((gap:unknown)=>display(gap)))};
    }
    if(!inspectTelemetry)return {summary:'No provider assessment in this task session. Open the incident intake session.'};
  }
  const track=/^(?:stop tracking|stop refreshing) (?:repository|repo|source) (.+)$/u.exec(cmd);
  if(track||/^(?:show|list|review) (?:my |the )?(?:tracked repositories|tracked sources|repository tracking)$/u.test(cmd)){
    if(!w.projectId)return {summary:'Choose a private project first.'};
    const map=await w.project('context.list');
    const sources=rows(map.sources).filter(source=>source.tracking);
    if(!sources.length)return {summary:'No repository selections are being tracked for this project.'};
    if(!track){
      const descriptions=sources.map(source=>label(source,'name','Private source')+' · '+source.tracking.fileCount+' files · '+source.tracking.status);
      return {summary:descriptions.slice(0,3).join('. '),detail:lines(descriptions)};
    }
    const matches=sources.filter(source=>source.name.toLowerCase()===track[1]&&display(source.name)===source.name);
    if(matches.length!==1)return {summary:'Use a unique tracked name or stop tracking from the source map.'};
    const source=matches[0],request={sourceId:source.id,version:source.version,generation:map.generation,trackingId:source.tracking.id};
    return w.review('Stop tracking '+source.name,'Stop auto-refresh for '+source.tracking.fileCount+' selected files and keep the last available private snapshot.',
      [w.projectId,'context.trackStop',request],async()=>{
        await w.project('context.trackStop',request);
        return {summary:'Stopped tracking '+source.name+'.',refresh:true};
      });
  }
  if(/^mark (?:goal )?check /u.test(cmd))return goal(w,'decide');
  const compare=/^(?:cross[- ]?check|compare evidence (?:for|about)) (.+)$/u.exec(cmd);
  if(compare)return createGoal(w,compare[1],true);
  const create=/^(?:plan (?:how to|to)|(?:make|draft|prepare|create) (?:a )?plan (?:to|for)|(?:create|set|add) (?:a )?goal to) (.+)$/u.exec(cmd);
  if(create)return createGoal(w,create[1]);
  if(/^(?:show|read|describe)(?: me)? (?:my |the |this )?engineering journey(?: status)?$/u.test(cmd))return journeyStatus(w,true);
  if(/^(?:show (?:me )?(?:my |the )?plan|what(?:'s| is) (?:my |the )plan)$/u.test(cmd))return goal(w,'plan');
  if(/^(?:(?:show|find|list) (?:me )?(?:the |my )?(?:goal options|options for (?:this|the) goal|suggested skills)|what (?:tools|skills) can help with (?:this|the) goal)$/u.test(cmd))return goal(w,'options');
  if(/^(?:show|list) (?:my |the )?goals$/u.test(cmd))return goal(w,'list');
  const readGoal=/^(?:show|review) (?:my |the )?goal(?: status| (?:number )?(\w+))?$/u.exec(cmd);
  if(readGoal)return goal(w,'show',readGoal[1]);
  if(/^preview (?:the )?goal (?:reads|investigation)$/u.test(cmd))return goal(w,'preview');
  if(/^(?:revise|change|update) (?:the )?(?:goal|plan) to .+$/u.test(cmd))return goal(w,'revise');
  if(/^(?:show|preview|prepare|draft|read) (?:the |a )?design (?:document|draft) (?:from|for) (?:this|the) goal$/u.test(cmd))return goal(w,'design');
  if(/^save (?:the |a )?design (?:document|draft) (?:from|for) (?:this|the) goal$/u.test(cmd))return goal(w,'saveDesign');
  if(/^(?:show|preview|read) (?:the )?(?:goal|investigation) report$/u.test(cmd))return goal(w,'report');
  if(/^save (?:the )?(?:goal|investigation) report$/u.test(cmd))return goal(w,'saveReport');
  const changeGoal=/^(run|pause|resume|stop) (?:the )?goal(?: investigation| reads)?$/u.exec(cmd);
  if(changeGoal)return goal(w,changeGoal[1]);
  if(/^(?:show|review) (?:(?:the |my |this )?incident investigation|investigation status)$/u.test(cmd))
    return investigation(w,'status',cmd.includes('incident')?'incident':undefined);
  if(/^(?:investigate (?:this|the) incident|prepare (?:an? |the )?incident investigation)$/u.test(cmd))
    return investigation(w,'prepare','incident');
  if(/^prepare (?:a |the )?local investigation$/u.test(cmd))return investigation(w,'prepare','review');
  const run=/^run (?:the )?(prepared|local|incident) investigation$/u.exec(cmd);
  if(run)return investigation(w,'run',run[1]==='prepared'?undefined:run[1]==='incident'?'incident':'review');
  if(/^run (?:the )?tests$/u.test(cmd)){
    const result=await reviewEvidence(w,'test');
    return {...result,summary:'Test execution is unavailable in Work by voice. '+result.summary};
  }
  if(/^(?:show|review|check) (?:the )?(?:test (?:evidence|results|status)|ci and test (?:evidence|results))$/u.test(cmd))
    return reviewEvidence(w,'test');
  if(/^(?:show|review|check) (?:the )?ci(?: status| evidence)?$/u.test(cmd))return reviewEvidence(w,'ci');
  if(inspectTelemetry)return reviewEvidence(w,'monitoring');
  if(/^(?:show|review|check) (?:the )?(?:release status|release evidence|deployment status)$/u.test(cmd))
    return reviewEvidence(w,'release');
  const metric=/^(?:show|review) (?:the )?(?:saved )?metrics(?: snapshot(?: (\w+))?)?$/u.exec(cmd);
  if(metric)return metrics(w,metric[1]);
  if(/^(?:show|list) (?:the |my )?deliveries$/u.test(cmd)){
    if(!w.focus.taskId)return needsTask;
    const listing=await deliverySelection(w,undefined,true);
    return listing&&'summary' in listing?listing:noDelivery;
  }
  const inquiry=deliveryInquiry(cmd);
  if(inquiry){
    if(!w.focus.taskId)return needsTask;
    const selection=await deliverySelection(w,inquiry.index);
    if(!selection||'summary' in selection)return selection??noDelivery;
    return deliveryReadiness(selection.draft,inquiry.topic);
  }
  const inspectDelivery=/^(?:show|review|read) (?:the )?(?:delivery|patch) diff(?: (?:for delivery )?(\w+))?$/u.exec(cmd);
  const recordDelivery=/^(?:record|save) (?:a |the )?(?:private )?review for delivery(?: (\w+))?$/u.exec(cmd);
  if(inspectDelivery||recordDelivery)return deliveryReview(w,(inspectDelivery??recordDelivery)?.[1],!!recordDelivery);
  const delivery=/^(?:show|review|check) (?:the )?delivery(?: (?:draft|status))?(?: (\w+))?$/u.exec(cmd);
  if(delivery)return reviewEvidence(w,'delivery',delivery[1]);
  if(privateDeliveryQuestion(cmd))
    return {summary:'Use the current task and a saved delivery. Say “list deliveries” or “show delivery order for delivery one”.'};
  const callers=/^(?:who calls|what calls|which services call|what depends on|which services depend on|(?:show|list) (?:the )?(?:callers|dependents) (?:of|for)) (.+)$/u.exec(cmd);
  if(callers)return impact(w,callers[1],'incoming');
  const dependencies=/^(?:what does (.+) (?:call|depend on)|(?:show|list) (?:the )?dependencies (?:of|for) (.+))$/u.exec(cmd);
  if(dependencies)return impact(w,dependencies[1]??dependencies[2],'outgoing');
  const effect=/^(?:analy[sz]e (?:the )?impact of|show (?:the )?impact (?:of|for)) (.+)$/u.exec(cmd);
  if(effect)return impact(w,effect[1]);
}
