import {digest,type Data} from './contracts.ts';

type Call=(operation:string,input?:Data)=>Promise<Data>;
type Say=(...parts:unknown[])=>void;
type Proposal={operation:string;input:Data;expires:number;at:string};
const usage='Use /playbooks to review this task. Use /playbook help for editing and decisions.';
function number(value:string,items:Data[]){
  if(!/^[1-9]\d?$/.test(value)||!items[Number(value)-1])throw Error('Choose a displayed number. '+usage);
  return items[Number(value)-1];
}
function part(line:string):[string,string]{
  const index=line.search(/\s/);
  return index<0?[line,'']:[line.slice(0,index),line.slice(index).trim()];
}

// Template numbers are local to a displayed list. Recheck the reviewed
// version on prepare and use a single expiring confirmation on the next line.
export function studioPlaybooks(call:Call,say:Say,project:()=>string|undefined,revision?:()=>Promise<string>){
  let last:Data|undefined,scope:string|undefined,proposal:Proposal|undefined;
  let turn=0;
  function reset(){
    turn++;
    last=scope=proposal=undefined;
  }
  function cancel(){turn++;proposal=undefined}
  function showDefinition(definition:Data){
    say(definition.name,'·',definition.steps.length,'steps');
    for(const step of definition.steps){
      say(' ',step.id,'·',step.label,'·',step.required?'required':'optional','·',step.stage??step.evidence,
        step.after.length?'after '+step.after.join(', '):'');
      say('   ',JSON.stringify(step.prompt));
    }
  }
  function showRun(run:Data){
    say('Private playbook ·',run.definition.name,'·',run.status,'· template revision',run.templateRevision,'· run revision',run.revision);
    for(const step of run.definition.steps){
      const row=run.progress.find((p:Data)=>p.stepId===step.id);
      if(!row)throw Error('Incomplete progress. '+usage);
      say(' ',row.state,'·',step.id,'·',step.label,'·',step.required?'required':'optional','·',step.stage??step.evidence,
        step.after.length?'after '+step.after.join(', '):'');
      say('   ',JSON.stringify(step.prompt));
      say('   ',row.detail);
      if(row.goalId){
        const i=run.goals.findIndex((goal:Data)=>goal.goalId===row.goalId);
        if(i<0)throw Error('The linked goal is unavailable. '+usage);
        say('    Linked goal',i+1,'· revision',run.goals[i].revision);
      }
      if(row.reason)say('    Your reason',JSON.stringify(row.reason));
    }
    for(const [index,goal] of (run.goals??[]).entries())say('    Goal',index+1,JSON.stringify(goal.outcome),'· revision',goal.revision);
    say('Progress here never grants permission to use a tool or approve another review.');
  }
  async function current(check:()=>void){
    const list=await call('playbook.list');
    check();
    if(!Array.isArray(list.templates)||!(list.run===null||list.run?.runId))throw Error(usage);
    return list;
  }
  function display(at:string,list:Data){
    last=list;
    scope=at;
    say('Project playbooks ·',list.templates.length);
    for(const [i,row] of list.templates.entries())say(i+1,row.definition.name,'· revision',row.revision,'·',row.definition.steps.length,'steps');
    for(const [i,entry] of (list.history??[]).entries())
      say('  Stopped',i+1,entry.name,'· template revision',entry.templateRevision,'· /playbook history',i+1);
    if(list.run)showRun(list.run);
    else say('Use /playbook show N to review, /playbook start N to begin or /playbook import JSON to add a definition.');
    say('/playbook help shows editing and decision commands.');
  }
  async function command(cmd:string,arg:string){
    const prior=proposal;
    cancel();
    const [verb,text]=part(arg);
    if(verb==='help'){
      say('/playbooks   /playbook show N   /playbook export N   /playbook start N');
      say('/playbook import JSON   /playbook edit N JSON   /playbook remove N');
      say('/playbook record STEP_ID REASON   /playbook record STEP_ID goal N REASON');
      say('/playbook skip STEP_ID REASON   /playbook reopen STEP_ID REASON   /playbook stop');
      say('Only /playbook confirm on the next line saves the displayed decision. Other commands cancel it.');
      say('Definition format ·',JSON.stringify({version:1,name:'Review',steps:[{id:'scope',label:'Scope',
        prompt:'What is the intended outcome?',evidence:'note',required:true,after:[]}]}));
      say('Use note, goal or journey for evidence. A journey step also names a stage. Prerequisites in after use step IDs.');
      say('Use neutral definitions. No tools, source IDs, model prompts or approvals are imported.');
      return;
    }
    const at=project();
    if(!at||!revision)throw Error('Open a private task first.');
    if(scope!==at)reset();
    // A workspace reset can select another session in the same project.
    // A delayed read must never restore its list or open a new approval.
    const selected=turn;
    const check=()=>{if(turn!==selected||project()!==at)throw Error(usage)};
    if(cmd==='/playbooks'||!arg||verb==='list'){
      const list=await current(check);
      check();
      return display(at,list);
    }
    if(arg==='confirm'){
      if(!prior||prior.at!==at||performance.now()>=prior.expires)throw Error('Review a change immediately before confirming.');
      last=scope=undefined;
      const saved=await call(prior.operation,prior.input);
      check();
      if(saved.recovered){say('An earlier request was recorded. Check /playbooks before doing anything else.');return}
      say('Private playbook change recorded. Use /playbooks to check current progress.');
      return;
    }
    const expectedTaskRevision=await revision();
    check();
    const propose=(operation:string,input:Data)=>{
      check();
      scope=at;
      proposal={operation,input:{expectedTaskRevision,...input},expires:performance.now()+60_000,at};
      say('Review only · use /playbook confirm next within one minute or another command to cancel.');
    };
    if(verb==='import'){
      const {definition}=await call('playbook.preview',{definition:text});
      check();
      showDefinition(definition);
      say('Create this private project template.');
      return propose('playbook.save',{definition});
    }
    if(!last||scope!==at)throw Error(usage);
    const fresh=await current(check);
    check();
    if(verb==='history'){
      const seen=number(text,last.history??[]),entry=number(text,fresh.history??[]);
      if(entry.runId!==seen.runId||entry.revision!==seen.revision)throw Error('The history changed. '+usage);
      const previous=await call('playbook.get',{runId:entry.runId});
      check();
      if(previous.runId!==seen.runId||previous.status!=='stopped'||previous.revision!==seen.revision)throw Error(usage);
      showRun(previous);
      return;
    }
    if(['show','export','edit','start','remove'].includes(verb)){
      const [n,raw]=part(text);
      if(verb!=='edit'&&raw)throw Error(usage);
      const row=number(n,last.templates),item=number(n,fresh.templates);
      if(digest(row)!==digest(item))throw Error('The template list changed. '+usage);
      const selection={templateId:item.templateId,expectedRevision:item.revision};
      if(verb==='export'){say(JSON.stringify(item.definition));return}
      showDefinition(item.definition);
      if(verb==='show')return;
      if(verb==='edit'){
        const {definition}=await call('playbook.preview',{definition:raw});
        check();
        say('New definition for future runs only');
        showDefinition(definition);
        return propose('playbook.save',{...selection,definition});
      }
      if(verb==='start'){
        if(fresh.run)throw Error('Stop this session’s existing playbook before replacing it.');
        say('Start this version for the current task session.');
        return propose('playbook.start',selection);
      }
      say('Remove this template from the project. Started runs keep their frozen copies.');
      return propose('playbook.remove',selection);
    }
    const run=fresh.run;
    if(!run||run.reviewToken!==last.run?.reviewToken)throw Error('The playbook or its evidence changed. '+usage);
    const selection={runId:run.runId,expectedRevision:run.revision,reviewToken:run.reviewToken};
    if(arg==='stop'){
      say('Stop this playbook in the current session ·',run.definition.name);
      return propose('playbook.stop',selection);
    }
    const [stepId,content]=part(text),step=run.definition.steps.find((s:Data)=>s.id===stepId);
    const row=run.progress.find((s:Data)=>s.stepId===stepId);
    if(!step||!row||!(verb==='record'&&row.canRecord||verb==='skip'&&row.canSkip||verb==='reopen'&&row.canReopen))
      throw Error('Choose an available step and decision. '+usage);
    const fields:Data={...selection,stepId,decision:verb};
    let reason=content;
    if(verb==='record'&&step.evidence==='goal'){
      const [head,rest]=part(content),[n,details]=part(rest);
      if(head!=='goal')throw Error('Use /playbook record STEP_ID goal N REASON.');
      const goal=number(n,run.goals);
      fields.goalId=goal.goalId;
      reason=details;
      say('Link verified goal ·',JSON.stringify(goal.outcome),'· revision',goal.revision);
    }
    if(!reason)throw Error('Give a reason. '+usage);
    say(verb,step.id,'·',step.label,'·',step.stage??step.evidence,'·',JSON.stringify(reason));
    if(verb==='reopen'){
      const affected=new Set([stepId]);
      for(let size=0;size!==affected.size;){
        size=affected.size;
        for(const item of run.definition.steps)if(item.after.some((id:string)=>affected.has(id)))affected.add(item.id);
      }
      const cleared=run.progress.filter((item:Data)=>item.stepId!==stepId&&affected.has(item.stepId)&&(item.canReopen||item.reason));
      if(cleared.length)say('Also clears dependent decisions and reasons on steps',cleared.map((item:Data)=>item.stepId).join(', '));
    }
    return propose('playbook.decide',{...fields,reason});
  }
  return {cancel,command,reset};
}
