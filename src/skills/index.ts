import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {guideTemplate} from '../guide-templates.ts';
import {digest, expected, fail, id, isRecord, missing, only, stale, textField, type Data} from '../contracts.ts';

export const skillSchema = `
CREATE TABLE adaptive_skill_events (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  principal_id TEXT NOT NULL, skill_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
  action TEXT NOT NULL CHECK(action IN ('taught','corrected','reviewed','withdrawn')),
  created_at INTEGER NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),
  PRIMARY KEY(project_id,principal_id,skill_id,revision)
) STRICT;`;

type Value = string | number | boolean;
type Input = {
  taskKind:string; facts:string[]; values:Record<string,Value>; controls:Record<string,string>;
  observedOutcomes?:Record<string,string>;
};
type Parameter = {name:string; type:'text'|'integer'|'boolean'|'choice'; choices?:string[]; min?:number; max?:number};
type Step = {
  action:'read'|'compare'|'record'; control:string; controlRevision:string; parameterNames:string[];
  instruction:string; expectedOutcome:string;
};
type Lesson = {
  title:string; intent:string; applicability:{taskKinds:string[]; requires:string[]; excludes:string[]};
  parameters:Parameter[]; steps:Step[]; demonstration:Input; expiresAt?:number;
};
type Origin = {taskId:string; taskRevision:string; sessionId:string; recordedAt:number;
  demonstration?:{templateId:string;revision:string;adapted:boolean}};
type Version = {revision:string; lesson:Lesson; origin:Origin; reason?:string};
type Status = 'ready'|'inactive'|'paused';
type ReviewCase = {kind:'fresh'|'negative'|'drift'; input:Input; expected:Status};
type Skill = {
  revision:string; candidate:Version; activeRevision:string|null; withdrawn:boolean;
  review?:{revision:string; reviewedAt:number; comparisons:Data[]; origin?:Origin};
};

function label(value:unknown) {
  if(typeof value!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(value)||
    ['__proto__','prototype','constructor'].includes(value))fail(400,'Use a short semantic identifier.');
  return value;
}

function privateText(value:unknown,limit:number) {
  const text=textField(value,limit);
  if(/[\x01-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(text)||
    /-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:password|secret|access[_-]?token|api[_-]?key|cookie|authorization)\s*[:=]\s*\S+|\bbearer\s+[a-z0-9_./+-]{12,}/i.test(text))
    fail(400,'Remove sensitive material before saving a skill.');
  return text;
}

function records(value:unknown,min:number,max:number) {
  if(!Array.isArray(value)||value.length<min||value.length>max||!value.every(isRecord))fail(400,'Invalid skill records.');
  return value as Data[];
}

function labels(value:unknown,min:number,max:number) {
  if(!Array.isArray(value)||value.length<min||value.length>max)fail(400,'Invalid semantic identifiers.');
  const entries=value.map(label);
  if(new Set(entries).size!==entries.length)fail(400,'Use unique semantic identifiers.');
  return entries;
}

function input(value:unknown):Input {
  if(!isRecord(value))fail(400,'Provide scoped skill inputs.');
  only(value,'taskKind facts values controls observedOutcomes');
  const {values,controls,observedOutcomes}=value;
  if(!isRecord(values)||Object.keys(values).length>12||!isRecord(controls)||Object.keys(controls).length>12||
    observedOutcomes!==undefined&&(!isRecord(observedOutcomes)||Object.keys(observedOutcomes).length>12))
    fail(400,'Provide bounded parameter values and semantic control observations.');
  const bindings:Record<string,Value>=Object.fromEntries(Object.entries(values).map(([key,val])=>{
    if(typeof val==='boolean'||typeof val==='number'&&Number.isSafeInteger(val))return [label(key),val];
    return [label(key),privateText(val,320)];
  }));
  return {
    taskKind:label(value.taskKind),facts:labels(value.facts,0,24),values:bindings,
    controls:Object.fromEntries(Object.entries(controls).map(([key,val])=>[label(key),label(val)])),
    ...(observedOutcomes&&{observedOutcomes:Object.fromEntries(Object.entries(observedOutcomes).map(([key,val])=>[label(key),label(val)]))}),
  };
}

function parameter(raw:Data):Parameter {
  only(raw,'name type choices min max');
  const {type,choices,min,max}=raw;
  const name=label(raw.name);
  if(type==='choice'){
    if(min!==undefined||max!==undefined)fail(400,'Choice parameters use explicit choices.');
    return {name,type,choices:labels(choices,1,12)};
  }
  if(choices!==undefined)fail(400,'Only choice parameters have explicit choices.');
  if(type==='boolean'){
    if(min!==undefined||max!==undefined)fail(400,'Boolean parameters have no numeric bounds.');
    return {name,type};
  }
  if(type==='text'||type==='integer'){
    const low=type==='text'?1:Number.MIN_SAFE_INTEGER;
    const high=type==='text'?320:Number.MAX_SAFE_INTEGER;
    const lower=min===undefined?low:min,upper=max===undefined?high:max;
    if(!Number.isSafeInteger(lower)||!Number.isSafeInteger(upper)||lower<low||upper>high||lower>upper)
      fail(400,'Invalid parameter bounds.');
    return {name,type,min:lower,max:upper};
  }
  return fail(400,'Choose a typed parameter.');
}

function matches(parameter:Parameter,value:Value|undefined) {
  switch(parameter.type){
    case 'boolean':return typeof value==='boolean';
    case 'choice':return typeof value==='string'&&parameter.choices!.includes(value);
    case 'integer':return typeof value==='number'&&value>=parameter.min!&&value<=parameter.max!;
    case 'text':return typeof value==='string'&&[...value].length>=parameter.min!&&[...value].length<=parameter.max!;
  }
}

function assess(lesson:Lesson,example:Input):{status:Status; reasons:string[]; step?:number} {
  const {taskKinds,requires,excludes}=lesson.applicability;
  const missingFacts=requires.filter(fact=>!example.facts.includes(fact));
  const excludedFacts=excludes.filter(fact=>example.facts.includes(fact));
  if(!taskKinds.includes(example.taskKind)||missingFacts.length||excludedFacts.length)return {
    status:'inactive',reasons:[
      ...(!taskKinds.includes(example.taskKind)?['The task kind is outside this skill’s scope.']:[]),
      ...missingFacts.map(fact=>'Required fact missing: '+fact),
      ...excludedFacts.map(fact=>'Excluded fact present: '+fact),
    ],
  };
  if(lesson.expiresAt!==undefined&&lesson.expiresAt<=Date.now())return {status:'paused',reasons:['The skill review expired.']};
  const wrongValues=lesson.parameters.filter(entry=>!matches(entry,example.values[entry.name]));
  const unknownValues=Object.keys(example.values).filter(key=>!lesson.parameters.some(entry=>entry.name===key));
  if(wrongValues.length||unknownValues.length)return {
    status:'paused',
    reasons:[...wrongValues.map(entry=>'Missing or incompatible parameter: '+entry.name),
      ...unknownValues.map(key=>'Unexpected parameter: '+key)],
  };
  for(const [index,step] of lesson.steps.entries()){
    if(example.controls[step.control]!==step.controlRevision)
      return {status:'paused',step:index+1,reasons:['The expected control is absent or changed: '+step.control]};
    if(example.observedOutcomes&&Object.hasOwn(example.observedOutcomes,step.control)&&
      example.observedOutcomes[step.control]!==step.expectedOutcome)
      return {status:'paused',step:index+1,reasons:['The observed result changed: '+step.control]};
  }
  return {status:'ready',reasons:[]};
}

function lesson(value:unknown):Lesson {
  if(!isRecord(value)||!isRecord(value.applicability))fail(400,'Provide a typed lesson and applicability.');
  only(value,'title intent applicability parameters steps demonstration expiresAt');
  only(value.applicability,'taskKinds requires excludes');
  const {taskKinds,requires,excludes}=value.applicability;
  const applicability={taskKinds:labels(taskKinds,1,8),requires:labels(requires,0,12),excludes:labels(excludes,0,12)};
  if(applicability.requires.some(fact=>applicability.excludes.includes(fact)))fail(400,'Skill conditions conflict.');
  const parameters=records(value.parameters,0,12).map(parameter);
  const names=parameters.map(entry=>entry.name);
  if(new Set(names).size!==names.length)fail(400,'Use distinct parameter names.');
  const steps=records(value.steps,1,12).map((raw):Step=>{
    only(raw,'action control controlRevision parameterNames instruction expectedOutcome');
    const {action}=raw;
    if(action!=='read'&&action!=='compare'&&action!=='record')fail(400,'Choose a guidance operation.');
    const parameterNames=labels(raw.parameterNames,0,12);
    if(parameterNames.some(name=>!names.includes(name)))fail(400,'Bind only declared parameters.');
    return {action,control:label(raw.control),controlRevision:label(raw.controlRevision),parameterNames,
      instruction:privateText(raw.instruction,600),expectedOutcome:label(raw.expectedOutcome)};
  });
  if(names.some(name=>!steps.some(step=>step.parameterNames.includes(name))))fail(400,'Bind each parameter to a taught step.');
  const controls=new Map<string,Step>();
  for(const step of steps){
    const prior=controls.get(step.control);
    if(prior&&(prior.controlRevision!==step.controlRevision||prior.expectedOutcome!==step.expectedOutcome))
      fail(400,'A semantic control must have a consistent revision and outcome.');
    controls.set(step.control,step);
  }
  const {expiresAt}=value;
  if(expiresAt!==undefined&&(!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now()||!Number.isFinite(new Date(expiresAt).getTime())))fail(400,'Choose a future review expiry.');
  const candidate={title:privateText(value.title,120),intent:privateText(value.intent,600),applicability,parameters,steps,
    demonstration:input(value.demonstration),...(expiresAt!==undefined&&{expiresAt})};
  if(assess(candidate,candidate.demonstration).status!=='ready')fail(400,'The demonstration must satisfy the proposed skill.');
  return candidate;
}

const comparisonKinds={fresh:'ready',negative:'inactive',drift:'paused'} as const;

function compare(candidate:Lesson,prior:Lesson|undefined,value:unknown) {
  const cases=records(value,3,12).map((record):ReviewCase=>{
    only(record,'kind input expected');
    const {kind,expected}=record;
    if((kind!=='fresh'&&kind!=='negative'&&kind!=='drift')||comparisonKinds[kind as keyof typeof comparisonKinds]!==expected)
      fail(400,'Supply a transfer, exclusion and drift test with their expected outcomes.');
    return {kind,expected,input:input(record.input)};
  });
  if(Object.keys(comparisonKinds).some(kind=>!cases.some(record=>record.kind===kind)))
    fail(400,'Supply transfer, exclusion and drift examples.');
  return cases.map(record=>{
    const {kind,input,expected}=record;
    const observed=assess(candidate,input);
    const demonstrated=candidate.demonstration;
    const fresh=candidate.parameters.length?digest(input.values)!==digest(demonstrated.values):
      digest([input.taskKind,[...input.facts].sort()])!==digest([demonstrated.taskKind,[...demonstrated.facts].sort()]);
    if(observed.status!==expected||
      kind==='fresh'&&!fresh||
      kind==='drift'&&observed.step===undefined)
      fail(409,'A typed example does not support the proposed skill.','SKILL_CASE');
    return {kind,input,expected,candidate:observed,previous:prior?assess(prior,input):null};
  });
}

function skillHeads(db:DatabaseSync,p:string,principal:string){
  return db.prepare(`SELECT e.skill_id,e.action,e.body FROM adaptive_skill_events e
    WHERE e.project_id=? AND e.principal_id=? AND e.revision=(SELECT max(s.revision) FROM adaptive_skill_events s
      WHERE s.project_id=e.project_id AND s.principal_id=e.principal_id AND s.skill_id=e.skill_id)
    ORDER BY e.created_at DESC,e.skill_id`).all(p,principal).map(entry=>({
      skillId:String(entry.skill_id),action:entry.action,state:JSON.parse(String(entry.body)) as Skill
    }));
}

// Called after a correction or withdrawal in the same transaction. The old
// candidate and review can belong to distinct private sessions. Return only
// their scope, never a lesson, demonstration, comparison or parameter value.
export function priorSkillSteps(db:DatabaseSync,p:string,principal:string,skillId:string){
  const row=db.prepare(`SELECT action,
    json_extract(body,'$.candidate.revision') AS candidate,
    json_extract(body,'$.candidate.origin.taskId') AS teachTask,
    json_extract(body,'$.candidate.origin.sessionId') AS teachSession,
    json_extract(body,'$.review.origin.taskId') AS reviewTask,
    json_extract(body,'$.review.origin.sessionId') AS reviewSession
    FROM adaptive_skill_events WHERE project_id=? AND principal_id=? AND skill_id=?
    ORDER BY revision DESC LIMIT 1 OFFSET 1`).get(p,principal,skillId);
  if(!row)return [];
  const steps:{op:string;taskId:string;sessionId:string}[]=[];
  // The initial teaching is the only positive teach event. A correction
  // already interrupted the previous candidate's sequence.
  if(row.candidate==='1'&&typeof row.teachTask==='string'&&typeof row.teachSession==='string')
    steps.push({op:'skill.teach',taskId:row.teachTask,sessionId:row.teachSession});
  if(row.action==='reviewed'&&typeof row.reviewTask==='string'&&typeof row.reviewSession==='string')
    steps.push({op:'skill.review',taskId:row.reviewTask,sessionId:row.reviewSession});
  return steps;
}

// Discovery is stricter than manual reuse. A pending correction may indicate
// changed conditions, so never recommend its candidate or its older approval.
export function reviewedLessons(db:DatabaseSync,p:string,ctx:Data,now:number){
  return skillHeads(db,p,ctx.principalId).flatMap(({skillId,action,state})=>{
    const {candidate,activeRevision,review,withdrawn}=state;
    if(action!=='reviewed'||withdrawn||!activeRevision||activeRevision!==candidate.revision||
      review?.revision!==activeRevision||review.reviewedAt>now)return [];
    const {title,intent,applicability,expiresAt}=candidate.lesson;
    const {taskKinds,requires,excludes}=applicability;
    if(!taskKinds.includes(ctx.kind)||expiresAt!==undefined&&expiresAt<=now)return [];
    return [{skillId,revision:activeRevision,title,intent,requires,excludes,...(expiresAt!==undefined&&{expiresAt})}];
  });
}

export function skills(db:DatabaseSync,p:string,ctx:Data) {
  const scope=[p,ctx.principalId];
  const where='project_id=? AND principal_id=? AND skill_id=?';
  const row=(skillId:string,revision?:string)=>{
    const state=revision===undefined
      ?db.prepare('SELECT body FROM adaptive_skill_events WHERE '+where+' ORDER BY revision DESC LIMIT 1').get(...scope,skillId)
      :db.prepare('SELECT body FROM adaptive_skill_events WHERE '+where+' AND revision=?').get(...scope,skillId,revision);
    if(!state)missing();
    return JSON.parse(String(state.body)) as Skill;
  };
  const revisionOf=(state:Skill)=>String(Number(state.revision)+1);
  const origin=():Origin=>({taskId:ctx.taskId,taskRevision:ctx.taskRevision,sessionId:ctx.sessionId,recordedAt:Date.now()});
  const reviewDigest=(skillId:string,state:Skill)=>digest(['private-skill.v1',scope,skillId,state.revision,
    ctx.taskId,ctx.taskRevision,ctx.sessionId,state.activeRevision,state.candidate]);
  const view=(skillId:string,state:Skill):Data=>{
    const {candidate,activeRevision,revision,withdrawn,review}=state;
    if(withdrawn)return {schemaVersion:1,skillId,revision,withdrawn,activeRevision:null};
    const history=db.prepare('SELECT revision,action,created_at FROM adaptive_skill_events WHERE '+where+' ORDER BY revision DESC')
      .all(...scope,skillId).map(entry=>({revision:String(entry.revision),action:entry.action,at:entry.created_at}));
    const previous=activeRevision!==null&&activeRevision!==candidate.revision?row(skillId,activeRevision).candidate:undefined;
    return {schemaVersion:1,skillId,revision,withdrawn,activeRevision,candidate,review,history,
      comparisonSource:'supplied_examples',previous,
      ...(activeRevision!==candidate.revision&&{reviewDigest:reviewDigest(skillId,state)})};
  };
  function save(skillId:string,state:Skill,action:string) {
    // Reserve a final withdrawal event even for skills already at the cap.
    if(Number(state.revision)>(action==='withdrawn'?33:32))fail(413,'Skill history limit reached.');
    const body=JSON.stringify(state);
    if(Buffer.byteLength(body)>64000)fail(413,'Review a smaller private skill.');
    db.prepare('INSERT INTO adaptive_skill_events VALUES (?,?,?,?,?,?,?)')
      .run(...scope,skillId,Number(state.revision),action,Date.now(),body);
    return view(skillId,state);
  }
  function fromTemplates(){
    // Offer an editable starting point from an intentionally saved, same-
    // session demonstration. No browser handles or authority are transferred.
    return guideTemplate(db,'guide.template.list',ctx,{}).templates.map((template:Data)=>{
      const controls:Data={},values:Data={},observedOutcomes:Data={},parameters:Data[]=[];
      const services=new Map<string,string>();
      const steps=template.steps.map((step:Data,index:number)=>{
        const control=step.target+'.step'+(index+1),parameterNames:string[]=[];
        if(step.parameter==='service'){
          // A choice changes every occurrence of that demonstrated service,
          // without coupling it to an independently selected second service.
          let name=services.get(step.service);
          if(!name){
            name='service'+(index+1);
            services.set(step.service,name);
            parameters.push({name,type:'choice',choices:['routing','media','identity']});
            values[name]=step.service;
          }
          parameterNames.push(name);
        }
        controls[control]='guide.v1';
        observedOutcomes[control]=step.expectedOutcome;
        return {control,controlRevision:'guide.v1',expectedOutcome:step.expectedOutcome,action:'read',
          parameterNames,instruction:step.parameter?'Check '+step.level+' logs for the selected service.':'Inspect '+step.target+'.'};
      });
      return {templateId:template.templateId,revision:template.revision,lesson:{title:template.name,
        intent:'Review the observed outcome of the attached demonstration.',parameters,steps,
        applicability:{taskKinds:[ctx.kind],requires:['attached.fixture'],excludes:[]},
        demonstration:{taskKind:ctx.kind,facts:['attached.fixture'],controls,values,observedOutcomes}}};
    });
  }
  function handle(op:string,a:Data):Data {
    if(op==='skill.list'){
      const items=skillHeads(db,p,ctx.principalId).map(({skillId,state})=>{
        const {revision,withdrawn,activeRevision,candidate}=state;
        if(withdrawn)return {skillId,revision,withdrawn,activeRevision:null};
        const active=activeRevision&&state.review?.revision===activeRevision?
          (activeRevision===candidate.revision?candidate:row(skillId,activeRevision).candidate):undefined;
        return {skillId,revision,withdrawn,activeRevision:active?.revision??null,candidateRevision:candidate.revision,
          title:candidate.lesson.title,...(active&&{activeTitle:active.lesson.title}),
          ...(active?.lesson.expiresAt!==undefined&&{activeExpiresAt:active.lesson.expiresAt})};
      });
      const demonstrations=fromTemplates();
      return {schemaVersion:1,items,demonstrations};
    }
    if(op==='skill.teach'){
      expected(a.expectedTaskRevision,ctx.taskRevision);
      const count=db.prepare('SELECT count(*) AS n FROM adaptive_skill_events WHERE project_id=? AND principal_id=? AND revision=1')
        .get(...scope)?.n;
      if(Number(count)>=64)fail(413,'Private skill limit reached.');
      const revision='1',source=origin();
      let proposed=a.lesson;
      if(a.demonstration!==undefined){
        only(a.demonstration,'templateId revision adapt');
        const {templateId,revision:version,adapt}=a.demonstration;
        if(adapt!==undefined&&adapt!==true)fail(400,'Invalid demonstration option.');
        const current=fromTemplates().find((item:Data)=>item.templateId===id(templateId));
        if(!current||version!==current.revision)stale();
        if(proposed===undefined)proposed=current.lesson;
        const adapted=digest(current.lesson)!==digest(proposed);
        if(adapted&&!adapt)stale();
        source.demonstration={templateId,revision:version,adapted};
      }
      return save(randomUUID(),{revision,candidate:{revision,lesson:lesson(proposed),origin:source},activeRevision:null,
        withdrawn:false},'taught');
    }
    const skillId=id(a.skillId);
    const state=row(skillId);
    if(op==='skill.get')return view(skillId,state);
    expected(a.expectedTaskRevision,ctx.taskRevision);
    if(state.withdrawn)missing();
    if(op==='skill.use'){
      if(!state.activeRevision||state.review?.revision!==state.activeRevision)
        fail(409,'Review a skill version before using it.','SKILL_REVIEW');
      expected(a.revision,state.activeRevision);
      const {lesson}=row(skillId,state.activeRevision).candidate;
      const example=input(a.input);
      if(example.taskKind!==ctx.kind)fail(409,'Select the actual work type of this task.');
      const outcome=assess(lesson,example);
      return {schemaVersion:1,skillId,revision:state.activeRevision,taskId:ctx.taskId,taskRevision:ctx.taskRevision,
        mode:'guidance_only',...(lesson.expiresAt!==undefined&&{expiresAt:lesson.expiresAt}),...outcome,...(outcome.status==='ready'&&{
          steps:lesson.steps.map(({parameterNames,...step})=>({...step,
            parameters:Object.fromEntries(parameterNames.map(name=>[name,example.values[name]]))})),
        })};
    }
    expected(a.expectedRevision,state.revision);
    const revision=revisionOf(state);
    if(op==='skill.withdraw')return save(skillId,{candidate:state.candidate,revision,activeRevision:null,withdrawn:true},'withdrawn');
    if(op==='skill.correct'){
      const reason=privateText(a.reason,600),correction=lesson(a.lesson);
      if(digest(correction)===digest(state.candidate.lesson))fail(400,'Describe the changed skill expectations.');
      return save(skillId,{...state,revision,candidate:{revision,lesson:correction,origin:origin(),reason}},'corrected');
    }
    if(op==='skill.review'){
      if(state.activeRevision===state.candidate.revision||a.reviewDigest!==reviewDigest(skillId,state))stale();
      const active=state.activeRevision===null?undefined:row(skillId,state.activeRevision).candidate.lesson;
      if(assess(state.candidate.lesson,state.candidate.lesson.demonstration).status!=='ready')stale();
      const comparisons=compare(state.candidate.lesson,active,a.cases);
      const reviewed=origin();
      return save(skillId,{...state,revision,activeRevision:state.candidate.revision,
        review:{revision:state.candidate.revision,reviewedAt:reviewed.recordedAt,origin:reviewed,comparisons}},'reviewed');
    }
    return missing();
  }
  return {handle};
}
