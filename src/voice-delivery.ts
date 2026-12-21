import type {Data} from './contracts.ts';
import {sensitive} from './local-search.ts';
import type {VoiceResult} from './voice-work.ts';

type Topic='order'|'requirement'|'checks'|'readiness'|'risks'|'retest';

export function deliveryInquiry(command:string):{topic:Topic;index?:string}|undefined{
  const question=command.replace(/^what's /,'what is ');
  const ask=question.replace(/^(?:(?:show|read|review|list|check|explain)(?: me)?|what (?:is|are)) (?:the |my |this )?(?:current )?/,'');
  const suffix=/ (?:for|of|on) (?:this |the |my )?delivery(?: (?:number )?(\w+))?$/u.exec(ask)??
    / (?:number )?(one|two|three|four|five|six|seven|eight|nine|ten|\d+)$/u.exec(ask);
  const topic=suffix?ask.slice(0,suffix.index):ask;
  const index=suffix?.[1];
  if(/^(?:(?:delivery|review|change) (?:risks?|open questions)|what could go wrong with (?:this|the) delivery)$/u.test(topic)||
     suffix?.[0].includes('delivery')&&/^(?:risks?|open questions|review findings|risks and open questions)$/u.test(topic))
    return {topic:'risks',index};
  if(/^(?:(?:delivery |repair )?retests?(?: evidence| status| results)?|what (?:needs retesting|needs to be retested|should (?:i|we) retest)|did (?:the |this )?repair pass(?: its retests?)?)$/u.test(topic))
    return {topic:'retest',index};
  if(/^(?:(?:delivery|repository|repo|review) order|delivery (?:dependencies|links|chain|predecessors)|linked (?:deliveries|changes|repositories))$/u.test(topic)||
     suffix&&suffix[0].includes('delivery')&&/^(?:dependencies|order)$/u.test(topic)||
     /^(?:what does (?:this|the) delivery depend on|which (?:repo|repository) (?:goes|comes) first)$/u.test(question))
    return {topic:'order',index};
  if(/^(?:delivery )?(?:requirement (?:proof|link|snapshot|revision)|linked requirement)$/u.test(topic)||
     /^(?:is (?:the |this )?(?:linked )?requirement current|(?:what|which) requirement is linked(?: to this delivery)?)$/u.test(question))
    return {topic:'requirement',index};
  if(/^(?:(?:pending|required|remaining) (?:delivery )?(?:checks|tests)|delivery (?:pending )?checks|(?:what|which) (?:checks|tests) are (?:still )?pending)$/u.test(topic))
    return {topic:'checks',index};
  if(/^delivery (?:readiness|next steps?|blockers)$/u.test(topic)||
     suffix&&suffix[0].includes('delivery')&&/^(?:next|next steps?|left|readiness)$/u.test(topic)||
     /^(?:what is blocking (?:this|the|my) delivery|is (?:this|the|my) delivery ready(?: for (?:private )?review)?)$/u.test(question))
    return {topic:'readiness',index};
}

// An unrecognized qualifier (for example another task or project) must
// never turn a private delivery question into a general Chat request.
export function privateDeliveryQuestion(command:string){
  if(/\b(?:retests?|retesting|retested|repair (?:evidence|status|results)|delivery risks?|review risks?|risks? for delivery|delivery open questions)\b/u.test(command))return true;
  return /\b(?:delivery (?:order|links?|chain|predecessors?|dependencies|readiness|(?:pending )?checks|review|diff|blockers|status|next steps?|draft)|linked (?:deliveries|repositories|requirement|changes)|requirement (?:proof|link|revision|snapshot|current|is linked)|(?:pending|remaining|required) (?:delivery )?(?:checks|tests)|(?:checks|tests) are (?:still )?pending|(?:repository|repo|review) order|(?:repo|repository) (?:goes|comes) first|(?:this|my|the|for|of|on) delivery)\b/u.test(command);
}

const short=(id:string)=>id.slice(0,8);
const status=(value:string)=>value.replaceAll('_',' ');
function name(value:string,fallback:string){
  return sensitive(value)?fallback:value.replace(/\s+/gu,' ').trim()||fallback;
}

// Only delivery.get can validate the chain. Never follow an ID into another
// task, or treat the available predecessor choices as the selected order.
export function deliveryBlock(draft:Data):VoiceResult|undefined{
  const {bundle,links}=draft;
  if(!bundle||draft.status==='unavailable')return {summary:'This delivery is unavailable. Check access in this task.'};
  const reasons=[];
  if(bundle.designs?.length&&!links?.designCurrent)
    reasons.push('A linked design or discussion changed. Review the selected passages again.');
  if(bundle.requirement&&!links?.requirementCurrent)
    reasons.push('The linked requirement changed or is unavailable. Compare the current requirement.');
  if(bundle.after&&!links?.priorCurrent)
    reasons.push('An earlier linked review changed or is unavailable. Refresh the predecessor reviews in their own tasks.');
  if(reasons.length)return {summary:'This delivery is stale. '+reasons.join(' ')+' Then prepare a new delivery here.'};
  if(!['draft','reviewed'].includes(draft.status))
    return {summary:'This delivery is stale. '+(draft.canReviseEvidence?'Refresh the attached evidence and review it again.':
      'Compare the task and file revisions before preparing a new delivery.')};
}

const boundary='Only supplied snapshots count here. Simulation cannot verify execution. Rig ran no tests.';

function decision(draft:Data,topic:'risks'|'retest'):VoiceResult{
  const heading='Delivery '+short(draft.deliveryId)+' · revision '+draft.revision;
  const lines:string[]=[];
  if(topic==='risks'){
    const describe=(label:string,value:string)=>lines.push(label+'. '+name(value,'Inspect this item in Delivery review.'));
    for(const file of draft.sourceChecks)if(file.status==='issues')describe('Static findings',file.name+' · '+file.summary);
    if(draft.ci.status!=='reported_pass')lines.push('CI evidence is '+status(draft.ci.status)+'.');
    if(draft.release.status==='reported_degraded')lines.push('Supplied release evidence reports a regression.');
    for(const question of draft.critique.openQuestions)describe('Open question',question);
    for(const risk of draft.plan.risks)describe('Planned risk',risk);
    for(const finding of draft.critique.findings)describe('Review finding',finding);
    if(!lines.length)lines.push('No open questions, recorded risks or findings here. Other risks may remain.');
  }else{
    const repair=draft.repair;
    if(repair){
      const check=name(repair.checkId,'the selected check');
      lines.push('Repair for a reported '+repair.stage+' failure in '+check+'.');
      const reports:Data[]=draft.proof?.current?draft.reviewedChecks?.observations??[]:[];
      const failures=reports.filter(row=>row.trial==='original'&&['candidate','withheld'].includes(row.stage)&&row.outcome==='failed');
      if(!failures.length){
        lines.push('No current reviewed retest evidence. Supply the original failure, the repaired candidate and independent withheld results, and a later retest of each original failure.');
      }
      for(const failure of failures){
        const retest=reports.find(row=>row.trial==='current'&&row.stage==='retest'&&row.checkId===failure.checkId&&
          row.observedAt>failure.observedAt);
        lines.push(name(failure.checkId,'Selected check')+' · original '+failure.stage+' failed. '+
          (retest?'The supplied retest reports '+status(retest.outcome)+'.':'A later retest is missing.'));
      }
    }else{
      lines.push('This delivery has no linked repair. Review a failed candidate before comparing retests.');
      for(const check of draft.ci.checks??[])if(check.status==='reported_failed')
        lines.push('Reported CI failure · '+name(check.name,'Unnamed check')+'.');
    }
    for(const check of draft.plan.checks)lines.push('Proposed check only · '+name(check,'Private check')+'.');
  }
  const brief=lines.join(' ');
  return {summary:heading+'. '+boundary+' '+(brief.length>530?brief.slice(0,500).toWellFormed()+'… See details.':brief),
    detail:[heading,boundary,...lines].join('\n')};
}

export function deliveryFacts(draft:Data){
  const {bundle,links,ci,plan,proof,sourceChecks,critique,release}=draft;
  const order:Data[]=links.order;
  const repository=name(bundle.repository,'the selected repository');
  const earlier=order.map(step=>name(step.repository,'a linked repository')+', revision '+step.revision+', review '+short(step.proofId));
  const current=repository+', revision '+draft.revision+(proof?.current?', review '+short(proof.proofId):', draft');
  const sequence=order.length?'Private review order. '+[...earlier,current].join('. Then ')+'.':
    current+'. No predecessor is linked.';
  const requirement=bundle.requirement?'Current requirement snapshot '+
    (links.requirementName?name(links.requirementName,'')+' ':'')+short(bundle.requirement.fileId)+
    ', revision '+bundle.requirement.source.revision+'. This link alone does not establish that the change meets the requirement.':
    'No requirement snapshot is linked to this delivery.';
  const checks:Data[]=ci.checks??[];
  const pending=checks.filter(row=>row.status!=='reported_passed')
    .sort((a,b)=>Number(b.status==='reported_failed')-Number(a.status==='reported_failed'));
  const checkLines=pending.map(row=>name(row.name,'Unnamed check')+' is '+status(row.status)+'.');
  const reported=draft.reviewedChecks;
  const supplied=reported?'This private review includes '+reported.observations.length+' supplied '+reported.toolchain+
    ' observations, including '+reported.observations.filter((row:Data)=>row.trial==='current'&&row.stage!=='baseline'&&row.outcome==='passed').length+
    ' reported passes for the current change. ':'';
  const checksSummary=supplied+(checks.length?pending.length?
    pending.length+' of '+checks.length+' required checks without a reported pass. '+checkLines.slice(0,3).join(' '):
    'The saved CI snapshot reports all '+checks.length+' required checks passed.':
    'CI evidence is '+status(ci.status)+'. '+ci.reason);
  const issues=sourceChecks.some((check:Data)=>check.status==='issues');
  const next=issues?'Inspect the static findings in the delivery diff.':
    ci.status==='reported_fail'?'Inspect the reported failures and supply fresh results for the exact change.':
    ci.status==='mismatch'?'Replace the policy or CI snapshot with one matching these revisions.':
    ci.status==='missing'?'Attach a branch policy and CI snapshot for this change.':
    pending.length?'Refresh the open checks with current CI observations for this change.':
    draft.repair&&!reported?'Compare the failed change with its separate retest evidence.':
    release.status==='reported_degraded'?'Investigate the reported release regression.':
    critique.openQuestions.length?'Resolve the open review questions.':
    !plan.checks.length?'Add verification checks to the plan.':
    proof?.current?'Keep the current review private. Check the separate execution evidence before relying on the result.':
    'Say “show delivery diff” before recording a private review.';
  return {sequence,requirement,checksSummary,next,boundary,checkLines};
}

export function deliveryReadiness(draft:Data,topic:Topic):VoiceResult{
  if(topic==='risks'||topic==='retest')return decision(draft,topic);
  const {sequence,requirement,checksSummary,next,boundary,checkLines}=deliveryFacts(draft);
  const proposed:string[]=draft.plan.checks.map((check:string)=>name(check,'Private check'));
  const planned=proposed.length?'Proposed only. '+proposed.join('. '):'No checks are proposed in the plan.';
  const review=draft.proof?.current?'The private review is current.':'The private review is still open.';
  const detail=['Delivery '+short(draft.deliveryId)+' · revision '+draft.revision,sequence,requirement,review,boundary,
    checksSummary,...checkLines.slice(3),planned,
    'Saved release evidence is '+status(draft.release.status)+'. '+(draft.release.reason??''),next];
  const summary=topic==='order'?sequence+' No checkout change was verified.':
    topic==='requirement'?requirement+' '+review:
    topic==='checks'?boundary+' '+checksSummary+' '+planned:
    (draft.release.status==='reported_degraded'?'Warning. Saved release evidence indicates a regression. ':'')+
    review+' '+next+' '+boundary+' '+checksSummary;
  return {summary:summary.length>720?summary.slice(0,655).toWellFormed()+'… See the full list in the details.':summary,
    detail:detail.join('\n')};
}
