import {randomUUID} from 'node:crypto';
import {authorized,binding,digest,fields,requireThat,role,validId,type Data,type Identity} from './team-access.ts';
import type {Project} from './team-state.ts';

import {patternIds,procedure,procedureSteps,validPatternCommand,validPatternId} from './pattern-catalog.ts';
export {patternIds};
type PatternId=string;
type Consent={id:string;authority:string};
type TeamPattern={patternId:PatternId;teamId:string;consents:Record<string,Consent>;approval?:{id:string;basis:string[];reviewer?:string}};
export type PatternState={
  teams:TeamPattern[];organizations:Partial<Record<PatternId,string[]>>;
  catalog?:Record<string,{id:string;reviewer:string}>;organizationReviewers?:Record<string,string>
};
type Credentials={people:Map<string,Map<string,Map<string,number>>>;reviewers:Map<string,number>};
type Contribution={person:string;consentId:string;expiresAt:number};
type TeamProof={entry:TeamPattern;current:Contribution[];approved:Contribution[];approvalId?:string};
type Approval=TeamProof&{approvalId:string};
type Row={patternId:PatternId;level:'personal'|'team'|'organization';status:'shared'|'ready'|'approved';teamId?:string};

const minimum=3, consentLimit=256, teamLimit=128;
function members(actor:Identity,project:Project){
  if(!Array.isArray(actor.teams))return [];
  const teamIds=new Map<string,number>();
  for(const team of actor.teams){
    if(validId(team?.id))teamIds.set(team.id,(teamIds.get(team.id)??0)+1);
  }
  return actor.teams.filter(team=>{
    const roles=team?.roles?.[project.projectId];
    return team?.active===true&&teamIds.get(team.id)===1&&Array.isArray(roles)&&roles.includes('view');
  });
}
function projectReview(actor:Identity,project:Project){
  const roles=actor.roles?.[project.projectId];
  return Array.isArray(roles)&&roles.includes('review');
}
const canReviewTeam=(actor:Identity,project:Project,team:ReturnType<typeof members>[number])=>
  team.roles[project.projectId].includes('review')||projectReview(actor,project);
const canReviewOrganization=(actor:Identity,project:Project)=>projectReview(actor,project)||
  (project.admin===actor.principalId||role(actor,project.projectId,'admin'))&&role(actor,project.projectId,'review');
const participant=(actor:Identity,project:Project)=>digest(['work-pattern-member.v1',actor.orgId,project.projectId,actor.principalId]);
const authority=(actor:Identity,project:Project,team:ReturnType<typeof members>[number])=>
  digest(['work-pattern-authority.v1',actor.deviceId,actor.credentialVersion,actor.visibilityVersion,actor.policyVersion,team.id,
    [...new Set(team.roles[project.projectId])].sort()]);

function reviewer(actor:Identity,project:Project,teamId?:string){
  return digest(['work-pattern-reviewer.v1',binding(actor),actor.credentialVersion,actor.visibilityVersion,actor.policyVersion,
    project.projectId,teamId??'project']);
}

function credentials(orgId:string,project:Project,actors:Identity[],now:number):Credentials{
  const roster=actors.filter(actor=>!actor.serviceKind&&actor.orgId===orgId&&actor.active===true);
  const bindings=new Map<string,number>();
  for(const actor of roster){
    const key=binding(actor);
    bindings.set(key,(bindings.get(key)??0)+1);
  }
  const result:Credentials={people:new Map(),reviewers:new Map()};
  for(const actor of roster){
    if(bindings.get(binding(actor))!==1)continue;
    try{authorized(actor,now)}catch{continue}
    if(actor.principalId!==project.admin&&!role(actor,project.projectId,'view'))continue;
    if(canReviewOrganization(actor,project))result.reviewers.set(reviewer(actor,project),actor.expiresAt);
    const who=participant(actor,project);
    for(const team of members(actor,project)){
      if(canReviewTeam(actor,project,team))result.reviewers.set(reviewer(actor,project,team.id),actor.expiresAt);
      const scoped=result.people.get(team.id)??new Map<string,Map<string,number>>();
      result.people.set(team.id,scoped);
      const proofs=scoped.get(who)??new Map<string,number>();
      scoped.set(who,proofs);
      const epoch=authority(actor,project,team);
      proofs.set(epoch,Math.max(actor.expiresAt,proofs.get(epoch)??0));
    }
  }
  return result;
}

function activePatterns(state:PatternState,allowed:Credentials):string[]{
  return [...patternIds,...Object.entries(state.catalog??{}).filter(([id,owner])=>procedure(id)&&allowed.reviewers.has(owner.reviewer)).map(([id])=>id)];
}

function proofs(state:PatternState,allowed:Credentials):TeamProof[]{
  const active=new Set(activePatterns(state,allowed));
  return state.teams.filter(entry=>active.has(entry.patternId)).map(entry=>{
    const roster=allowed.people.get(entry.teamId);
    const current=Object.entries(entry.consents).flatMap(([person,consent])=>{
      const expiresAt=roster?.get(person)?.get(consent.authority);
      return expiresAt===undefined?[]:[{person,consentId:consent.id,expiresAt}];
    });
    const basis=new Set(entry.approval?.basis);
    const approved=current.filter(consent=>basis.has(consent.consentId));
    return {entry,current,approved,approvalId:approved.length>=minimum&&allowed.reviewers.has(entry.approval?.reviewer??'')?entry.approval?.id:undefined};
  });
}

function approvedTeams(rows:TeamProof[],patternId:PatternId,basis?:string[]){
  return rows.filter((team):team is Approval=>team.entry.patternId===patternId&&!!team.approvalId&&
    (basis===undefined||basis.includes(team.approvalId)));
}

// Each team already has three approved people. Six distinct people across
// the pair ensure that each team can supply a separate group of three.
function independent(teams:TeamProof[]){
  return teams.some((left,i)=>teams.slice(i+1).some(right=>left.entry.teamId!==right.entry.teamId&&
    new Set([...left.approved,...right.approved].map(share=>share.person)).size>=minimum*2));
}

export function patternProjection(state:PatternState|undefined,orgId:string,project:Project,actor:Identity,actors:Identity[],now:number){
  const patterns:Row[]=[];
  const memberships=members(actor,project);
  const patternTeams=memberships.map(team=>({teamId:team.id,canReview:canReviewTeam(actor,project,team)}))
    .sort((a,b)=>a.teamId.localeCompare(b.teamId));
  const patternOrganizationReview=canReviewOrganization(actor,project);
  let expiresAt=actor.expiresAt;
  const catalogPatterns:Row[]=[];
  const patternCatalog:NonNullable<ReturnType<typeof procedure>>[]=[];
  const admission:string[]=[];
  const view={patterns,patternTeams,patternOrganizationReview,catalogPatterns,patternCatalog,
    ...(patternOrganizationReview?{procedureSteps}:{})};
  if(!state)return {view,expiresAt,admission};
  const allowed=credentials(orgId,project,actors,now);
  const active=activePatterns(state,allowed);
  for(const id of active){
    const entry=procedure(id);
    if(!entry)continue;
    patternCatalog.push(entry);
    admission.push(state.catalog![id].id);
    expiresAt=Math.min(expiresAt,allowed.reviewers.get(state.catalog![id].reviewer)!);
  }
  const all=proofs(state,allowed);
  const principal=participant(actor,project);
  function expiresWith(shares:Contribution[]){
    for(const share of shares)expiresAt=Math.min(expiresAt,share.expiresAt);
  }
  for(const row of all){
    const {patternId,teamId}=row.entry;
    const team=patternTeams.find(team=>team.teamId===teamId);
    if(!team)continue;
    const own=row.current.find(share=>share.person===principal);
    if(own){
      patterns.push({patternId,teamId,level:'personal',status:'shared'});
      expiresWith([own]);
      admission.push(own.consentId);
    }
    if(row.approvalId){
      patterns.push({patternId,teamId,level:'team',status:'approved'});
      expiresWith(row.approved);
      admission.push(row.approvalId);
      expiresAt=Math.min(expiresAt,allowed.reviewers.get(row.entry.approval!.reviewer!)!);
    }else if(team.canReview&&row.current.length>=minimum){
      patterns.push({patternId,teamId,level:'team',status:'ready'});
      expiresWith(row.current);
      admission.push(...row.current.map(c=>c.consentId));
    }
  }
  for(const patternId of active){
    const previous=state.organizations[patternId];
    const orgReviewer=state.organizationReviewers?.[patternId];
    const published=previous&&orgReviewer&&allowed.reviewers.has(orgReviewer)?approvedTeams(all,patternId,previous):[];
    if(independent(published)){
      patterns.push({patternId,level:'organization',status:'approved'});
      expiresAt=Math.min(expiresAt,allowed.reviewers.get(orgReviewer!)!);
      for(const row of published){
        admission.push(row.approvalId);
        expiresWith(row.approved);
        expiresAt=Math.min(expiresAt,allowed.reviewers.get(row.entry.approval!.reviewer!)!);
      }
    }else if(patternOrganizationReview){
      const ready=approvedTeams(all,patternId);
      if(independent(ready)){
        patterns.push({patternId,level:'organization',status:'ready'});
        for(const row of ready){
          admission.push(row.approvalId);
          expiresWith(row.approved);
          expiresAt=Math.min(expiresAt,allowed.reviewers.get(row.entry.approval!.reviewer!)!);
        }
      }
    }
  }
  patterns.sort((a,b)=>a.patternId.localeCompare(b.patternId)||a.level.localeCompare(b.level)||
    (a.teamId??'').localeCompare(b.teamId??''));
  // Older clients decode a closed enum. Keep extensible rows in their own field.
  catalogPatterns.push(...patterns.filter(r=>procedure(r.patternId)));
  view.patterns=patterns.filter(r=>!procedure(r.patternId));
  return {view,expiresAt,admission:admission.sort()};
}

function prune(state:PatternState,allowed:Credentials){
  let changed=false;
  for(const [id,owner] of Object.entries(state.catalog??{})){
    if(allowed.reviewers.has(owner.reviewer)&&procedure(id))continue;
    delete state.catalog![id];
    changed=true;
  }
  const active=new Set(activePatterns(state,allowed));
  for(const row of proofs(state,allowed)){
    const survivors=new Set(row.current.map(share=>share.person));
    for(const principal of Object.keys(row.entry.consents)){
      if(survivors.has(principal))continue;
      delete row.entry.consents[principal];
      changed=true;
    }
    if(row.entry.approval&&!row.approvalId){
      delete row.entry.approval;
      changed=true;
    }
  }
  const teams=state.teams.filter(team=>active.has(team.patternId)&&Object.keys(team.consents).length);
  if(teams.length!==state.teams.length){state.teams=teams;changed=true}
  const remaining=proofs(state,allowed);
  for(const patternId of Object.keys(state.organizations)){
    const basis=state.organizations[patternId];
    if(basis&&(!allowed.reviewers.has(state.organizationReviewers?.[patternId]??'')||!independent(approvedTeams(remaining,patternId,basis)))){
      if(state.organizationReviewers)delete state.organizationReviewers[patternId];
      delete state.organizations[patternId];
      changed=true;
    }
  }
  return changed;
}

export function sweepPatterns(state:PatternState,orgId:string,project:Project,actors:Identity[],now:number){
  return prune(state,credentials(orgId,project,actors,now));
}

export function applyPattern(state:PatternState|undefined,orgId:string,project:Project,actor:Identity,
    actors:Identity[],now:number,input:Data){
  fields(input,['expectedRevision','patternId','level','teamId','decision']);
  const {patternId,level,teamId,decision}=input;
  requireThat(validPatternId(patternId)&&validPatternCommand(input));
  const pattern=patternId;
  const ledger:PatternState=state?structuredClone(state):{teams:[],organizations:{}};
  const allowed=credentials(orgId,project,actors,now);
  let changed=prune(ledger,allowed);
  if(level==='catalog'){
    const authority=reviewer(actor,project);
    requireThat(canReviewOrganization(actor,project)&&allowed.reviewers.has(authority),'ACCESS_DENIED',403);
    const catalog=ledger.catalog??={};
    if(decision==='approve'){
      if(catalog[pattern])return {status:'approved',ledger,changed};
      requireThat(Object.keys(catalog).length<48,'TOO_LARGE',413);
      catalog[pattern]={id:randomUUID(),reviewer:authority};
      return {status:'approved',ledger,changed:true};
    }
    requireThat(catalog[pattern],'NOT_AVAILABLE',404);
    delete catalog[pattern];
    prune(ledger,allowed);
    return {status:'withdrawn',ledger,changed:true};
  }
  requireThat(activePatterns(ledger,allowed).includes(pattern),'NOT_AVAILABLE',404);
  if(level==='organization'){
    requireThat(canReviewOrganization(actor,project)&&allowed.reviewers.has(reviewer(actor,project)),'ACCESS_DENIED',403);
    const current=approvedTeams(proofs(ledger,allowed),pattern);
    const already=ledger.organizations[pattern];
    if(already&&independent(current.filter(team=>already.includes(team.approvalId))))
      return {status:'approved',ledger,changed};
    requireThat(independent(current),'NOT_AVAILABLE',404);
    (ledger.organizationReviewers??={})[pattern]=reviewer(actor,project);
    ledger.organizations[pattern]=current.map(team=>team.approvalId).sort();
    return {status:'approved',ledger,changed:true};
  }
  const team=members(actor,project).find(team=>team.id===teamId);
  requireThat(team,'NOT_AVAILABLE',404);
  const who=participant(actor,project),epoch=authority(actor,project,team);
  requireThat(allowed.people.get(team.id)?.get(who)?.has(epoch),'ACCESS_DENIED',403);
  const row=ledger.teams.find(row=>row.patternId===pattern&&row.teamId===team.id);
  if(level==='team'){
    requireThat(canReviewTeam(actor,project,team)&&allowed.reviewers.has(reviewer(actor,project,team.id)),'ACCESS_DENIED',403);
    requireThat(row,'NOT_AVAILABLE',404);
    const [proof]=proofs({...ledger,teams:[row]},allowed);
    if(proof.approvalId)return {status:'approved',ledger,changed};
    requireThat(proof.current.length>=minimum,'NOT_AVAILABLE',404);
    row.approval={id:randomUUID(),reviewer:reviewer(actor,project,team.id),basis:proof.current.map(share=>share.consentId).sort()};
    return {status:'approved',ledger,changed:true};
  }
  if(decision==='withdraw'){
    if(row?.consents[who]){
      delete row.consents[who];
      prune(ledger,allowed);
      changed=true;
    }
    return {status:'withdrawn',ledger,changed};
  }
  if(row?.consents[who])return {status:'shared',ledger,changed};
  requireThat(ledger.teams.reduce((n,row)=>n+Object.keys(row.consents).length,0)<consentLimit,'TOO_LARGE',413);
  const entry:TeamPattern=row??{patternId:pattern,teamId:team.id,consents:{}};
  if(!row){
    requireThat(ledger.teams.length<teamLimit,'TOO_LARGE',413);
    ledger.teams.push(entry);
  }
  entry.consents[who]={id:randomUUID(),authority:epoch};
  return {status:'shared',ledger,changed:true};
}
