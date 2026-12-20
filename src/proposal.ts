import type {Data} from './contracts.ts';
import {boundaryTest,comparisonText,limitEvidence} from './proposal-values.ts';
import {bestStatement,contextualTests,contractStatement,implementationEvidence} from './proposal-source.ts';
import {ciEvidence,incidentEvidence,ownershipEvidence,rolloutEvidence} from './proposal-observations.ts';

export type EvidenceLine={entry:Data;line:number;text:string;indent:number};
export type ProposalWriter={
  write:(text:string)=>void;
  report:(label:string,line:EvidenceLine)=>void;
  cite:(line:EvidenceLine)=>string;
  gap:(message:string)=>void;
};

const clean=(value:unknown,max=240)=>Array.from(String(value??'')
  .replace(/\p{Cc}|\p{Bidi_Control}/gu,' ').trim()).slice(0,max).join('').toWellFormed();
const rolloutIntent=/\b(?:rollout|roll(?:ed)? back|rollback|feature[ -]flag|canary|exposure|deploy\w*)\b/i;
const approval=/\b(?:approved|rejected|defer\w*|decision|chosen|accepted|supersed\w*|constraint|agreed|declined|blocked)\b/i;

function diffCount(diff:string){
  let added=0,removed=0;
  for(const line of diff.split('\n').slice(2)){
    if(line.startsWith('+'))added++;
    if(line.startsWith('-'))removed++;
  }
  return {added,removed};
}

export function proposal(purpose:string,task:Data,entries:Data[]):{title:string;summary:string;text:string;gaps:string[];citations:Data[]}{
  const incident=purpose==='incident';
  const title=clean((incident?'Incident review':purpose==='review'?'Change review':purpose==='design'?'RFC outline':'Change proposal')
    +' · '+(task.title??'Selected work'),150);
  const rows=entries.slice(0,10);
  let shortened=false;
  const evidence=rows.flatMap(entry=>String(entry.text??'').split(/\r\n|[\r\n]/).flatMap((text,i)=>{
    const trimmed=text.trim();
    if(!trimmed)return [];
    shortened||=trimmed.length>2048;
    return [{entry,line:i+1,text:trimmed.slice(0,2048),indent:text.length-text.trimStart().length}];
  }));
  const byKind=(...kinds:string[])=>evidence.filter(e=>kinds.includes(e.entry.kind));
  const citations:Data[]=[],sections:string[]=[],gaps:string[]=[];
  const write=(line:string)=>{sections.push(clean(line,600));};
  const cite=(line:EvidenceLine)=>{
    let index=citations.findIndex(c=>c.fileId===line.entry.fileId&&c.revision===line.entry.revision&&c.line===line.line);
    if(index<0&&citations.length<24){
      index=citations.length;
      citations.push({fileId:line.entry.fileId,name:clean(line.entry.name,180),revision:line.entry.revision,line:line.line,excerpt:clean(line.text,180)});
    }
    return clean(line.entry.name,180)+':'+line.line+(line.entry.changed?' draft':'')+(index<0?'':' ['+(index+1)+']');
  };
  const report=(label:string,line:EvidenceLine)=>write(clean(label,100)+' '+clean(line.text,230)+' ('+cite(line)+')');
  const gap=(message:string)=>{
    const bounded=clean(message,500);
    if(bounded&&!gaps.includes(bounded))gaps.push(bounded);
  };
  const writer={write,cite,report,gap};
  const ticket=byKind('ticket'),contracts=byKind('contract'),source=byKind('source'),tests=byKind('test'),directory=byKind('directory');
  const pager=byKind('pager'),release=byKind('release');
  const decisions=byKind('decision');
  const taskText=clean([task.title,task.objective].filter(Boolean).join(' '),540);
  const selectedIntent=[...ticket.slice(0,24),...contracts.slice(0,24)].map(line=>line.text.slice(0,600)).join(' ');
  const conflicts=rows.filter(row=>row.conflict);
  write(title);
  if(task.reference)write('Work reference '+clean(task.reference,110));
  if(task.objective)write('Task objective '+clean(task.objective,390));
  if(task.blocker)write('Recorded blocker '+clean(task.blocker,340));
  if(task.nextStep)write('Recorded next step '+clean(task.nextStep,340));
  if(!evidence.length)gap('No snapshot evidence was selected.');
  if(shortened)gap('Some source lines exceed the analysis preview. Inspect the full cited snapshots before review.');
  if(conflicts.length)gap('Resolve the changed base for '+conflicts.map(row=>clean(row.name,100)).join(', ')+' before recommending its draft.');

  if(incident){
    incidentEvidence(pager,byKind('metrics'),byKind('logs'),release,writer);
    ownershipEvidence([...pager,...directory],directory,true,writer);
  }else{
    write('Requirement and current contract');
    const requirement=bestStatement(ticket),current=contractStatement(contracts);
    const limits=limitEvidence(ticket,contracts);
    if(requirement&&!limits.after.some(value=>value.line===requirement))report('Recorded requirement',requirement);
    else if(!requirement)gap('No ticket snapshot was selected. Confirm the acceptance criteria.');
    if(current&&!limits.before.some(value=>value.line===current))report('Recorded contract',current);
    else if(!current)gap('No contract snapshot was selected. The existing behavior and boundary are unverified.');
    const requestedLines=[...new Set(limits.after.map(value=>value.line))];
    const documentedLines=[...new Set(limits.before.map(value=>value.line))];
    const compareRequested=limits.comparisons.map(pair=>pair.requested.line);
    const compareCurrent=limits.comparisons.map(pair=>pair.current.line);
    for(const line of [...new Set([...compareRequested,...requestedLines])].slice(0,2))
      report(limits.after.some(value=>value.line===line&&value.dimension==='bytes')?'Requested capacity':'Recorded target boundary',line);
    for(const line of [...new Set([...compareCurrent,...documentedLines])].slice(0,2))
      report(limits.before.some(value=>value.line===line&&value.dimension==='bytes')?'Documented capacity':'Recorded current boundary',line);
    for(const {requested,current} of limits.comparisons.slice(0,2))
      write(comparisonText(requested,current)+' ('+cite(requested.line)+' and '+cite(current.line)+')');
    if(limits.unmatched.length){
      const labels=[...new Set(limits.unmatched.map(({requested})=>requested.label))].slice(0,3).map(label=>clean(label,40));
      gap('The documented boundary for '+labels.join(', ')+' could not be matched uniquely to the request. Confirm the operation, unit and scope.');
    }

    write('Callers and implementation boundary');
    const matched=implementationEvidence([...ticket.slice(0,20),...contracts.slice(0,20)],taskText,source,tests);
    for(const route of matched.routes.slice(0,2)){
      const name=[route.verifiedVerb?route.method:'',route.path].filter(Boolean).join(' ');
      report('Source references '+name+(route.verifiedVerb?'':' (method unverified)'),route.line);
    }
    for(const declaration of matched.declarations.slice(0,2))report('Recorded implementation candidate '+declaration.name,declaration.line);
    for(const call of matched.callers.slice(0,3))report(call.caller?'Candidate caller '+call.caller+' references '+call.callee:
      'Candidate call site references '+call.callee,call.line);
    if(!matched.callers.length){
      if(matched.targets.length)report('Inspect this source reference',matched.targets[0]);
      gap('Affected callers have not been established from the selected source.');
    }
    const endpoint=matched.endpoints[0];
    const subject=endpoint?clean([endpoint.verb,endpoint.path].filter(Boolean).join(' '),110):
      clean(matched.callers[0]?.callee??matched.declarations[0]?.name,110);
    if(requirement||current){
      write('Alternatives');
      if(limits.comparisons.some(pair=>pair.requested.amount>pair.current.amount)){
        write('Keep the documented boundary and revise the requirement, or change the boundary after checking affected callers and the next downstream limit.');
      }else if(/\b(?:rename|remove|replace|deprecate|required|breaking)\b/i.test(requirement?.text??'')){
        write('Keep the existing behavior for current callers while introducing the requested behavior, or coordinate a versioned cutover with the affected owners.');
      }else if(current){
        write('Check whether the documented behavior satisfies the ticket. If a change is needed, compare a change at the confirmed boundary with a caller-side adaptation.');
      }else{
        write('Identify the current behavior before choosing an implementation or proposing a compatibility change.');
      }
    }

    write('Focused test plan');
    for(const example of matched.tests.slice(0,2))report(example.match?'Existing test references the requested scope':'Existing test source, coverage unverified',example.line);
    if(!tests.length)gap('No test snapshot was selected. Existing coverage is unverified.');
    else if(!matched.tests.some(example=>example.match))gap('The selected test snapshots do not establish coverage for the requested scope.');
    for(const {requested,current} of limits.comparisons.slice(0,2))write(boundaryTest(requested,current));
    const requirementText=[taskText,...ticket.slice(0,16).map(line=>line.text.slice(0,600))].join(' ');
    const contractText=contracts.slice(0,16).map(line=>line.text.slice(0,600)).join(' ');
    const checks=contextualTests(requirementText,contractText,subject);
    for(const check of checks)write(check);
    if(!checks.length&&!limits.comparisons.length){
      if(requirement)write('Turn the recorded requirement into a reproducible regression'+(subject?' through '+subject:'')+
        '. Record the expected behavior before changing the implementation and retain an unchanged caller case.');
      else gap('A concrete acceptance example is needed before defining expected test results.');
    }
    ownershipEvidence([...ticket,...contracts,...decisions,...directory],directory,false,writer);
  }

  if(decisions.length){
    write('Prior decision evidence');
    for(const line of (decisions.some(line=>approval.test(line.text))?decisions.filter(line=>approval.test(line.text)):decisions).slice(0,2))
      report('Recorded decision',line);
  }
  ciEvidence(byKind('ci'),source,writer);
  rolloutEvidence(release,incident||rolloutIntent.test(taskText+' '+selectedIntent),writer);

  if(!incident){
    write('Draft pull request description');
    write((task.reference?clean(task.reference,100)+' · ':'')+clean(task.title??'Proposed change',200));
    const requirement=bestStatement(ticket);
    if(requirement)report('Requested change',requirement);
    const changed=rows.filter(row=>row.changed);
    if(changed.length)write('Private drafts to review '+changed.map(row=>clean(row.name,90)).join(', ')+'.');
    write('Review the affected callers and record focused results against the exact proposed revision.');
  }
  write('Selected snapshot and diff summary');
  for(const row of rows){
    const diff=typeof row.diff==='string'&&row.diff?diffCount(row.diff):undefined;
    write(clean(row.name,180)+' · '+clean(row.kind,30)+' · snapshot '+clean(row.revision,24)+' · base '+clean(row.baseDigest,64)+
      (diff?' · +'+diff.added+' / -'+diff.removed:row.changed?' · draft changed, diff unavailable':'')+(row.conflict?' · changed base':''));
  }
  if(!rows.length)write('No snapshots attached.');

  const summary=rows.length
    ?(incident?'Incident review':'Engineering proposal')+' using '+rows.length+' selected snapshot'+(rows.length===1?'':'s')+'. '+gaps.length+' open evidence gap'+(gaps.length===1?'':'s')+'.'
    :'Draft outline awaiting selected evidence.';
  const gapText=gaps.length?'\nOpen evidence gaps\n'+gaps.join('\n'):'';
  const result:string[]=[];
  let length=gapText.length;
  for(const line of sections){
    if(length+line.length+1>10000)break;
    result.push(line);
    length+=line.length+1;
  }
  return {title,summary,text:result.join('\n')+gapText,gaps,citations};
}
