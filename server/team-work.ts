import {randomUUID} from 'node:crypto';
import {knowledgeParser} from '../src/onboarding/core.ts';
import {intakeProjection,linkIntakeAssignment,type IntakeState} from './team-intake.ts';
import {digest,fields,requireThat,role,validId,validLabel,type Data,type Grant,type Identity} from './team-access.ts';
import {bump,type Project,type State} from './team-state.ts';
import {applyPattern,patternProjection,sweepPatterns,type PatternState} from './team-patterns.ts';

type Assignment={taskId:string;title:string;kind:'task'|'oncall';teamId?:string;ownerId?:string;updatedAt:number};
type KnowledgeKind='fact'|'runbook'|'procedure';
type Audience={version:1;level:'team'|'organization';teamId?:string;purpose:'practice'|'policy'};
type Knowledge={audience?:Audience;knowledgeId:string;taskId:string;kind:KnowledgeKind;title?:string;text?:string;
  sourceId:string;sourceRevision:string;status:'proposed'|'published'|'superseded'|'withdrawn';
  authorId:string;reviewerId?:string;replaces?:string};
type Audit={action:string;actorId:string;at:number;taskId?:string;knowledgeId?:string;sourceId?:string;
  sourceRevision?:string;teamId?:string;ownerId?:string};
export type Board={revision:string;tasks:Record<string,Assignment>;knowledge:Record<string,Knowledge>;audit:Audit[];
  withdrawn:Record<string,boolean>;patterns?:PatternState;intake?:IntakeState};

const empty=():Board=>({revision:'0',tasks:{},knowledge:{},audit:[],withdrawn:{}});
const {audienceIndex}=knowledgeParser(digest,()=>{throw new Error('ONBOARDING_FORMAT')});
const version=(value:unknown):value is string=>typeof value==='string'&&/^[1-9]\d{0,18}$/.test(value)&&BigInt(value)<=9223372036854775807n;
const active=(a:Identity,org:string,now:number)=>a.orgId===org&&a.active===true&&a.expiresAt>now;
const view=(a:Identity,p:Project)=>p.admin===a.principalId||role(a,p.projectId,'view');
const admin=(a:Identity,p:Project)=>p.admin===a.principalId||role(a,p.projectId,'admin');
const hasTeam=(actor:Identity,p:Project,teamId:string)=>actor.teams?.some(team=>
  team.id===teamId&&team.active===true&&team.roles?.[p.projectId]?.includes('view'));
const ids=(values:string[])=>[...new Set(values)].sort();

function permits(a:Identity,p:Project,audience?:Audience){
  if(audience===undefined)return true;
  if(audience?.version!==1||!['practice','policy'].includes(audience.purpose))return false;
  return audience.level==='team'?validId(audience.teamId)&&!!hasTeam(a,p,audience.teamId):
    audience.level==='organization'&&audience.teamId===undefined;
}
function checkAudience(value:unknown,a:Identity,p:Project):Audience|undefined{
  if(value===undefined)return;
  requireThat(!!value&&typeof value==='object'&&!Array.isArray(value));
  const audience=value as Audience;
  fields(audience,['version','level','purpose','teamId']);
  requireThat(permits(a,p,audience),'ACCESS_DENIED',403);
  return audience;
}
const sameAudience=(a?:Audience,b?:Audience)=>digest(a??null)===digest(b??null);

function grants(a:Identity,p:Project,now:number){
  const latest=new Map<string,{grant:Grant;conflict:boolean}>();
  const uncertain=new Set<string>();
  for(const grant of a.grants??[]){
    if(grant.projectId!==p.projectId||grant.source!=='knowledge'||grant.operation!=='knowledge.read'||
      grant.purpose!=='team-knowledge'||grant.destination!=='team-board'||!validId(grant.resource))continue;
    if(!version(grant.revision)){
      uncertain.add(grant.resource);
      continue;
    }
    const previous=latest.get(grant.resource);
    if(!previous||BigInt(previous.grant.revision)<BigInt(grant.revision))
      latest.set(grant.resource,{grant,conflict:false});
    else if(previous.grant.revision===grant.revision&&(previous.grant.id!==grant.id||
      previous.grant.active!==grant.active||previous.grant.upstream!==grant.upstream||
      previous.grant.expiresAt!==grant.expiresAt))previous.conflict=true;
  }
  const current=new Map<string,Grant>();
  for(const [resource,{grant,conflict}] of latest){
    if(!conflict&&!uncertain.has(resource)&&grant.active===true&&grant.upstream===true&&validId(grant.id)&&
      Number.isSafeInteger(grant.expiresAt)&&grant.expiresAt>now)current.set(resource,grant);
  }
  return current;
}

// A correction changes two records. The same person on the same device
// must be able to see both exact citations. A newer grant for the same
// source does not authorize superseding its now-hidden earlier revision.
function proposalAccess(board:Board,record:Knowledge,access:Map<string,Grant>){
  const source=access.get(record.sourceId);
  if(!source||source.revision!==record.sourceRevision||board.withdrawn[record.sourceId])return;
  if(record.replaces===undefined)return source.expiresAt;
  const prior=board.knowledge[record.replaces];
  if(!prior||prior.status!=='published'||!sameAudience(prior.audience,record.audience)||prior.taskId!==record.taskId||prior.kind!==record.kind||
     board.withdrawn[prior.sourceId])return;
  const previous=access.get(prior.sourceId);
  if(previous?.revision===prior.sourceRevision)return Math.min(source.expiresAt,previous.expiresAt);
}

function scope(s:State,a:Identity,projectId:string,now:number,actors:Identity[]){
  const project=s.projects[projectId];
  requireThat(project?.state==='active'&&active(a,s.orgId,now)&&view(a,project),'NOT_AVAILABLE',404);
  const board=s.boards?.[projectId]??empty();
  const roster=actors.filter(actor=>!actor.serviceKind&&active(actor,s.orgId,now)&&view(actor,project));
  const sourceGrants=grants(a,project,now);
  const allowed=(sourceId:string,sourceRevision:string)=>sourceGrants.get(sourceId)?.revision===sourceRevision;
  const allows=(record:Knowledge)=>permits(a,project,record.audience)&&allowed(record.sourceId,record.sourceRevision)&&!board.withdrawn[record.sourceId];
  const currentAuthor=(record:Knowledge)=>roster.some(actor=>actor.principalId===record.authorId&&
    role(actor,projectId,'prepare')&&permits(actor,project,record.audience)&&proposalAccess(board,record,grants(actor,project,now))!==undefined);
  return {project,board,roster,sourceGrants,allows,allowed,currentAuthor};
}

export function workBoard(s:State,a:Identity,projectId:string,now:number,actors:Identity[]){
  const {project,board,roster,sourceGrants,allows,allowed,currentAuthor}=scope(s,a,projectId,now,actors);
  const canAdmin=admin(a,project),canReview=role(a,projectId,'review'),canPrepare=role(a,projectId,'prepare');
  const roles=['view',...(canAdmin?['admin']:[]),...(canPrepare?['prepare']:[]),...(canReview?['review']:[])];
  const memberIds=canAdmin?ids(roster.map(actor=>actor.principalId)):[];
  const teamIds=canAdmin?ids(roster.flatMap(actor=>(actor.teams??[]).filter(team=>
    validId(team.id)&&hasTeam(actor,project,team.id)).map(team=>team.id))):[];
  const sources=canPrepare?[...sourceGrants.values()].filter(grant=>!board.withdrawn[grant.resource])
    .map(grant=>({sourceId:grant.resource,sourceRevision:grant.revision})).sort((x,y)=>x.sourceId.localeCompare(y.sourceId)):[];
  const {briefs,investigations,assignmentRefs,admission:intakeAdmission}=intakeProjection(s,project,a,actors,now);
  const tasks=Object.values(board.tasks).sort((x,y)=>x.updatedAt-y.updatedAt||x.taskId.localeCompare(y.taskId)).map(task=>{
    const intakeRef=assignmentRefs.get(task.taskId);
    return intakeRef?{...task,intakeRef}:task;
  });
  const knowledge=Object.values(board.knowledge).filter(record=>record.status==='published'&&allows(record)||
    record.status==='proposed'&&permits(a,project,record.audience)&&proposalAccess(board,record,sourceGrants)!==undefined&&
      (record.authorId===a.principalId||canReview&&currentAuthor(record))).map(record=>{
      const {replaces,...visible}=record;
      const prior=replaces?board.knowledge[replaces]:undefined;
      return prior&&allows(prior)?{...visible,replaces}:visible;
    });
  const visibleKnowledge=new Set(knowledge.map(row=>row.knowledgeId));
  const audit=board.audit.filter(event=>{
    if(event.knowledgeId&&!permits(a,project,board.knowledge[event.knowledgeId]?.audience))return false;
    if(!event.sourceId)return true;
    if(event.action==='withdraw')return sourceGrants.has(event.sourceId);
    if(!event.sourceRevision||!allowed(event.sourceId,event.sourceRevision))return false;
    if(event.action==='propose'&&event.knowledgeId&&board.knowledge[event.knowledgeId]?.status==='proposed')
      return visibleKnowledge.has(event.knowledgeId);
    return event.action!=='propose'||event.actorId===a.principalId||canReview;
  });
  const {view:patterns,admission}=patternProjection(board.patterns,s.orgId,project,a,actors,now);
  const revision=patterns.patternCatalog.length?digest([tasks,knowledge,audit,patterns.patterns,patterns.patternCatalog,patterns.catalogPatterns,admission]):patterns.patterns.length?digest([tasks,knowledge,audit,patterns.patterns,admission]):
    tasks.length||knowledge.length||audit.length?digest([tasks,knowledge,audit]):'0';
  const observedRevision=intakeAdmission.length?digest([revision,briefs,investigations,intakeAdmission]):revision;
  return {shareLabel:project.shareLabel,revision:observedRevision,tasks,knowledge,audit,memberIds,teamIds,roles,sources,...patterns,
    ...(canPrepare&&sources.length?{knowledgeAudiences:{version:1,teams:ids((a.teams??[]).filter(t=>validId(t.id)&&hasTeam(a,project,t.id)).map(t=>t.id))}}:{}),
    ...(briefs.length?{intakeBriefs:briefs}:{}),...(investigations.length?{intakeInvestigations:investigations}:{})};
}

export function workLease(s:State,a:Identity,projectId:string,now:number,actors:Identity[]){
  const {project,board,roster,sourceGrants}=scope(s,a,projectId,now,actors);
  const patternExpiry=patternProjection(board.patterns,s.orgId,project,a,actors,now).expiresAt;
  const expiries=[a.expiresAt,patternExpiry,intakeProjection(s,project,a,actors,now).expiresAt,...[...sourceGrants.values()].map(grant=>grant.expiresAt)];
  if(admin(a,project))expiries.push(...roster.map(actor=>actor.expiresAt));
  if(role(a,projectId,'review')){
    for(const record of Object.values(board.knowledge)){
      if(record.status!=='proposed'||record.authorId===a.principalId||proposalAccess(board,record,sourceGrants)===undefined)continue;
      for(const author of roster){
        if(author.principalId!==record.authorId||!role(author,projectId,'prepare'))continue;
        const expiry=proposalAccess(board,record,grants(author,project,now));
        if(expiry!==undefined)expiries.push(author.expiresAt,expiry);
      }
    }
  }
  return Math.max(0,Math.min(12000,Math.min(...expiries)-now));
}

// Called under the existing organization transaction, before handling a
// request. An observed offboarding permanently removes its old consent.
export function sweepWorkPatterns(s:State,now:number,actors:Identity[]){
  for(const [projectId,board] of Object.entries(s.boards??{})){
    if(!board.patterns)continue;
    const project=s.projects[projectId];
    if(project?.state!=='active'){
      delete board.patterns;
      board.revision=bump(board.revision);
    }else if(sweepPatterns(board.patterns,s.orgId,project,actors,now)){
      if(!board.patterns.teams.length&&!Object.keys(board.patterns.catalog??{}).length)delete board.patterns;
      board.revision=bump(board.revision);
    }
  }
}

function ownership(input:Data,project:Project,roster:Identity[]){
  const {ownerId,teamId}=input;
  requireThat(ownerId!==undefined||teamId!==undefined);
  requireThat(teamId===undefined||validId(teamId),'NOT_AVAILABLE',404);
  if(teamId!==undefined){
    requireThat(roster.some(actor=>hasTeam(actor,project,teamId)),'NOT_AVAILABLE',404);
  }
  if(ownerId!==undefined){
    requireThat(validId(ownerId)&&roster.some(actor=>actor.principalId===ownerId&&(!teamId||hasTeam(actor,project,teamId))),'NOT_AVAILABLE',404);
  }
  return {...(typeof ownerId==='string'?{ownerId}:{}),...(typeof teamId==='string'?{teamId}:{})};
}

function validText(value:unknown):value is string{
  return typeof value==='string'&&value===value.trim()&&value.isWellFormed()&&value.length>0&&value.length<=3000&&
    !/[\x00-\x08\x0b-\x1f\x7f-\x9f]|\p{Bidi_Control}/u.test(value)&&
    !/-----BEGIN [^-]+PRIVATE KEY-----|\b(?:password|access[_-]?token|api[_-]?key|client[_-]?secret)\s*[:=]\s*\S+/i.test(value);
}

export function workOperation(s:State,a:Identity,projectId:string,op:string,input:Data,now:number,actors:Identity[]):Data{
  const snapshot=workBoard(s,a,projectId,now,actors);
  if(op==='work/list'){
    fields(input,['publicationReview']);
    if(input.publicationReview===undefined)return snapshot;
    requireThat(input.publicationReview===1);
    return {...snapshot,publicationReview:1};
  }
  requireThat(input.expectedRevision===snapshot.revision,'REVISION_CONFLICT',409);
  const {project,board,roster,sourceGrants,allows,allowed,currentAuthor}=scope(s,a,projectId,now,actors);
  if(op==='work/pattern'){
    const result=applyPattern(board.patterns,s.orgId,project,a,actors,now,input);
    if(result.changed){
      if(result.ledger.teams.length||Object.keys(result.ledger.catalog??{}).length)board.patterns=result.ledger;
      else delete board.patterns;
      board.revision=bump(board.revision);
      (s.boards??={})[projectId]=board;
    }
    return {status:result.status,revision:workBoard(s,a,projectId,now,actors).revision};
  }
  requireThat(board.audit.length<1024,'TOO_LARGE',413);
  const event={actorId:a.principalId,at:now};
  let audit:Audit,status:string;
  if(op==='work/assign'){
    fields(input,['expectedRevision','title','kind','teamId','ownerId','intakeRef']);
    requireThat(admin(a,project),'ACCESS_DENIED',403);
    requireThat(validLabel(input.title)&&(input.kind==='task'||input.kind==='oncall'));
    requireThat(Object.keys(board.tasks).length<128,'TOO_LARGE',413);
    const selection=ownership(input,project,roster),taskId=randomUUID();
    if(input.intakeRef!==undefined){
      requireThat(input.kind==='oncall');
      linkIntakeAssignment(s,project,a,taskId,input.intakeRef,actors,now);
    }
    board.tasks[taskId]={taskId,title:input.title,kind:input.kind,...selection,updatedAt:now};
    audit={...event,action:'assign',taskId,...selection};status='assigned';
  }else if(op==='work/handoff'){
    fields(input,['expectedRevision','taskId','teamId','ownerId','intakeRef']);
    requireThat(admin(a,project),'ACCESS_DENIED',403);
    requireThat(validId(input.taskId)&&board.tasks[input.taskId],'NOT_AVAILABLE',404);
    const selection=ownership(input,project,roster),taskId=input.taskId;
    const {title,kind}=board.tasks[taskId];
    if(input.intakeRef!==undefined){
      requireThat(kind==='oncall');
      linkIntakeAssignment(s,project,a,taskId,input.intakeRef,actors,now);
    }
    board.tasks[taskId]={taskId,title,kind,...selection,updatedAt:now};
    audit={...event,action:kind==='oncall'?'rotate':'handoff',taskId,...selection};status=kind==='oncall'?'rotated':'handed-off';
  }else if(op==='work/propose'){
    fields(input,['expectedRevision','taskId','kind','title','text','sourceId','sourceRevision','replaces','audience']);
    requireThat(role(a,projectId,'prepare'),'ACCESS_DENIED',403);
    const {kind,title,text,taskId,sourceId,sourceRevision,replaces}=input;
    const audience=checkAudience(input.audience,a,project);
    requireThat(validId(taskId)&&board.tasks[taskId],'NOT_AVAILABLE',404);
    requireThat((kind==='fact'||kind==='runbook'||kind==='procedure')&&validLabel(title)&&validText(text));
    requireThat(validId(sourceId)&&version(sourceRevision)&&allowed(sourceId,sourceRevision)&&!board.withdrawn[sourceId],'ACCESS_DENIED',403);
    if(replaces!==undefined){
      requireThat(validId(replaces),'NOT_AVAILABLE',404);
      const previous=board.knowledge[replaces];
      requireThat(previous?.status==='published'&&previous.taskId===taskId&&previous.kind===kind&&sameAudience(previous.audience,audience)&&
        allows(previous),'NOT_AVAILABLE',404);
    }
    requireThat(Object.keys(board.knowledge).length<160,'TOO_LARGE',413);
    const knowledgeId=randomUUID();
    if(audience)requireThat(audienceIndex(title,text,knowledgeId),'ONBOARDING_FORMAT');
    board.knowledge[knowledgeId]={knowledgeId,title,text,kind,taskId,sourceId,sourceRevision,status:'proposed',authorId:a.principalId,...(audience&&{audience}),
      ...(typeof replaces==='string'?{replaces}:{})};
    audit={...event,action:'propose',knowledgeId,taskId,sourceId,sourceRevision};status='proposed';
  }else if(op==='work/promote'){
    // A negotiated client sends this on both list and promotion. A legacy
    // replica rejects the extra field instead of accepting a weaker review.
    fields(input,['expectedRevision','knowledgeId','publicationReview','audienceReview']);
    requireThat(input.publicationReview===undefined||input.publicationReview===1);
    requireThat(role(a,projectId,'review'),'ACCESS_DENIED',403);
    requireThat(validId(input.knowledgeId),'NOT_AVAILABLE',404);
    const record=board.knowledge[input.knowledgeId];
    requireThat(record?.status==='proposed'&&proposalAccess(board,record,sourceGrants)!==undefined&&currentAuthor(record),'NOT_AVAILABLE',404);
    requireThat(sameAudience(record.audience,checkAudience(input.audienceReview,a,project))&&
      (!record.audience||input.publicationReview===1),'ACCESS_DENIED',403);
    requireThat(a.principalId!==record.authorId,'ACCESS_DENIED',403);
    // Legacy proposals can predate the onboarding checks. Reject before
    // retiring the currently published version or any sibling correction.
    if(record.audience)requireThat(audienceIndex(record.title,record.text,record.knowledgeId),'ONBOARDING_FORMAT');
    if(record.replaces){
      const previous=board.knowledge[record.replaces];
      requireThat(previous?.status==='published'&&allows(previous),'REVISION_CONFLICT',409);
      previous.status='superseded';
      delete previous.title;delete previous.text;
      for(const pending of Object.values(board.knowledge)){
        if(pending!==record&&pending.replaces===previous.knowledgeId&&pending.status==='proposed'){
          pending.status='superseded';
          delete pending.title;delete pending.text;
        }
      }
    }
    record.reviewerId=a.principalId;record.status='published';
    audit={...event,action:'promote',knowledgeId:record.knowledgeId,taskId:record.taskId,
      sourceId:record.sourceId,sourceRevision:record.sourceRevision};
    status='published';
  }else if(op==='work/withdraw'){
    fields(input,['expectedRevision','sourceId']);
    requireThat(admin(a,project),'ACCESS_DENIED',403);
    const {sourceId}=input;
    requireThat(validId(sourceId)&&!board.withdrawn[sourceId],'NOT_AVAILABLE',404);
    requireThat(snapshot.sources.some(row=>row.sourceId===sourceId)||
      snapshot.knowledge.some(record=>record.sourceId===sourceId),'NOT_AVAILABLE',404);
    board.withdrawn[sourceId]=true;
    for(const record of Object.values(board.knowledge)){
      if(record.sourceId!==sourceId)continue;
      record.status='withdrawn';
      delete record.title;delete record.text;
    }
    audit={...event,action:'withdraw',sourceId};status='withdrawn';
  }else{
    requireThat(false,'NOT_AVAILABLE',404);
  }
  board.revision=bump(board.revision);
  board.audit.push(audit);
  (s.boards??={})[projectId]=board;
  return {status,revision:workBoard(s,a,projectId,now,actors).revision,
    ...(audit.taskId?{taskId:audit.taskId}:{}),...(audit.knowledgeId?{knowledgeId:audit.knowledgeId}:{})};
}
