import {digest,fail,isRecord,missing,stale,type Data} from '../contracts.ts';
import {compareServiceEvidence,controlledEvidenceBasis,type FixtureAgreement} from '../controlled-research.ts';
import {sensitive} from '../local-search.ts';
import {researchSubject,type ResearchAnchor,type ResearchBasis,type ResearchTurn} from '../research.ts';
import {supportsContext,supportsTopic,topicalTerms} from '../research-evidence.ts';
import {answerRestriction,contextFocus,differentAccounts,evidenceFocus,focusedPassage,groundedAnswer,type Focus,type Restriction} from '../research-answer.ts';
import {procedure} from '../../server/pattern-catalog.ts';

const phases=['team','organization','connected'] as const;
type Stage=(typeof phases)[number];
const datasets=['relay','work','media'] as const;
type Dataset=(typeof datasets)[number];
const maxResults=16;
const maxLease=5000;
const labels={team:'Shared project',organization:'Approved project-wide patterns',connected:'Fictional connected services'};
const patternNames=new Map([
  ['incident.compare-signals','Compare incident signals'],
  ['design.compare-contract','Compare the proposed change with the contract'],
  ['review.check-callers','Check affected callers'],
  ['guide.query-logs','Find the relevant logs'],
]);
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const counter=(value:unknown):value is string=>typeof value==='string'&&/^\d{1,19}$/.test(value);
const revision=(value:unknown):value is string=>value==='0'||typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);

type View={incarnation:string;policyVersion:string;visibilityVersion:string;generation:string};
type BoardSnapshot={board:Data;view:View;basis:string;until:number;checkedAt:number};
export type StagedResearchTurn=Focus&{restriction?:Restriction;kind:'staged-research';projectId:string;scope:Stage;words:string[];lookup:string[];anchors:ResearchAnchor[];focus?:string[];
  boardBasis:string;view:View;privateBasis:ResearchBasis;dataset?:Dataset;connectedBasis?:string;agreement?:FixtureAgreement};
export function isStagedResearch(value:unknown):value is StagedResearchTurn{
  return isRecord(value)&&value.kind==='staged-research';
}
type Access={readBoard:()=>Promise<Data>;checkAccess:()=>void;checkPrivate:(basis:ResearchBasis)=>void};

async function freshBoard(access:Access,previous?:StagedResearchTurn):Promise<BoardSnapshot>{
  access.checkAccess();
  const started=performance.now();
  let board:Data;
  try{board=await access.readBoard()}
  catch{access.checkAccess();return previous?stale():missing()}
  access.checkAccess();
  const {principalId,incarnation,policyVersion,visibilityVersion,validForMs,revision:generation}=board;
  if(!uuid(principalId)||!uuid(incarnation)||!counter(policyVersion)||!counter(visibilityVersion)||!revision(generation)||
    !Number.isSafeInteger(validForMs)||validForMs<1||validForMs>maxLease)missing();
  const until=started+validForMs;
  if(performance.now()>=until)stale();
  const view={incarnation,policyVersion,visibilityVersion,generation};
  const basis=digest([principalId,view,board.shareLabel,board.knowledge,board.patterns??[],board.catalogPatterns??[],board.patternTeams??[]]);
  if(previous&&basis!==previous.boardBasis)stale();
  return {board,view,basis,until,checkedAt:Date.now()};
}

function managed(a:Data,projectId:string,view:View,validForMs:number){
  return {validForMs,managedView:{...view,scopeId:projectId,contextId:a.contextId,validForMs}};
}

function rows(value:unknown,max:number):Data[]{
  if(!Array.isArray(value)||value.length>max||value.some(row=>!isRecord(row)))missing();
  return value;
}

function sharedHits(projectId:string,stage:'team'|'organization',board:Data,lookup:string[],anchors:ResearchAnchor[],focus:string[],policy:Focus){
  const words=new Set(lookup),hits:Data[]=[];
  const projectName=typeof board.shareLabel==='string'&&board.shareLabel.length<=240&&!sensitive(board.shareLabel)
    ?board.shareLabel:'Shared project';
  if(stage==='team'){
    for(const row of rows(board.knowledge,160)){
      const {title,text,knowledgeId,sourceId,sourceRevision}=row;
      if(row.status!=='published'||!['fact','runbook','procedure'].includes(row.kind)||!uuid(knowledgeId)||!uuid(sourceId)||
        !counter(sourceRevision)||typeof title!=='string'||title.length>240||typeof text!=='string'||text.length>6000||
        sensitive(title)||sensitive(text))continue;
      const hit=focusedPassage(title,text,words,anchors,focus,policy);
      if(hit)hits.push({...hit,projectId,projectName,title,tier:stage,kind:row.kind,sourceId,knowledgeId,
        revision:sourceRevision,boardRevision:board.revision,...(uuid(row.replaces)?{correction:true}:{})});
    }
  }
  const memberships=stage==='team'?new Set(rows(board.patternTeams??[],256).map(row=>row.teamId)):undefined;
  const seen=new Set<string>();
  for(const row of [...rows(board.patterns??[],512),...rows(board.catalogPatterns??[],512)]){
    if(row.status!=='approved'||row.level!==stage||stage==='team'&&!memberships?.has(row.teamId)||
      typeof row.patternId!=='string')continue;
    const canonical=procedure(row.patternId),title=canonical?.label??patternNames.get(row.patternId);
    if(!title||seen.has(row.patternId))continue;
    seen.add(row.patternId);
    const hit=focusedPassage(row.patternId,title,words,anchors,focus,policy);
    if(hit)hits.push({terms:hit.terms,excerpt:title,projectId,projectName,title,tier:stage,kind:'approved pattern',
      sourceId:row.patternId,revision:board.revision});
  }
  return hits.sort((a,b)=>b.terms-a.terms||a.title.localeCompare(b.title)||a.sourceId.localeCompare(b.sourceId));
}

// This handler is for the leased managed display. A turn retains coordinates
// and search terms. Rows are reread into the current call and never saved.
export async function stagedResearch(a:Data,projectId:string,previous:ResearchTurn|StagedResearchTurn,access:Access):
  Promise<{result:Data;next?:StagedResearchTurn}>{
  const prior=isStagedResearch(previous)?previous:undefined;
  const privateBasis=prior?.privateBasis??privateSeed(previous);
  if(prior&&projectId!==prior.projectId)missing();
  const {action,scope,dataset,question}=a;
  if(!['widen','ask','check','stop'].includes(action)||action!=='widen'&&(scope!==undefined||dataset!==undefined)||
    action!=='ask'&&question!==undefined)fail(400,'Review the scope before continuing research.');
  if(!prior&&action!=='widen'&&action!=='check')missing();
  access.checkAccess();
  if(action==='stop')return {result:{stopped:true,...managed(a,projectId,prior!.view,1)}};
  const approvedScope=prior?phases[phases.indexOf(prior.scope)+1]:phases[0];
  if(action==='widen'&&(!approvedScope||scope!==approvedScope||
    (scope==='connected'?!datasets.includes(dataset):dataset!==undefined)))fail(400,'Approve the next research scope.');
  access.checkPrivate(privateBasis);
  const start=await freshBoard(access,prior);
  const lease=(until:number)=>{
    access.checkAccess();
    const validForMs=Math.floor(until-performance.now());
    if(validForMs<=0)stale();
    return managed(a,projectId,start.view,validForMs);
  };
  const check=()=>{access.checkAccess();if(performance.now()>=start.until)stale()};
  if(action==='check'){
    if(prior?.scope==='connected'&&(!prior.dataset||!prior.connectedBasis||
      await controlledEvidenceBasis(prior.dataset,check)!==prior.connectedBasis))stale();
    access.checkPrivate(privateBasis);
    return {result:{checked:true,checkedAt:start.checkedAt,scope:prior?.scope??'private',...lease(start.until)}};
  }

  const nextScope=action==='widen'?approvedScope:prior!.scope;
  const {words,lookup,anchors}=action==='ask'?researchSubject(question,prior!.words,prior!.anchors):previous;
  const policy=action==='ask'?contextFocus(question,anchors,prior!):{facet:previous.facet,subjects:previous.subjects};
  const request=action==='ask'?question:isStagedResearch(previous)?'':previous.question;
  const priorRestriction=previous.restriction??(!isStagedResearch(previous)?answerRestriction(previous.question,previous.anchors):undefined);
  const restriction=action==='ask'?answerRestriction(question,anchors,priorRestriction):priorRestriction;
  const focus=action==='ask'?evidenceFocus(question,anchors,policy.facet,policy.subjects):previous.focus??[];
  const connectedDataset=nextScope==='connected'?(prior?.dataset??dataset) as Dataset:undefined;
  let result:Data,until=start.until,connectedBasis:string|undefined,agreement:FixtureAgreement|undefined;
  if(connectedDataset){
    const topics=new Set(focus.length?focus:topicalTerms(new Set(lookup),anchors));
    const subjects=policy.subjects?new Set(policy.subjects):undefined;
    const accept=(text:string)=>!!(topics.size||anchors.length)&&!sensitive(text)&&supportsContext(anchors,text,[])&&
      supportsTopic(text,topics)&&(!subjects||subjects.size>0&&supportsTopic(text,subjects));
    const comparison=await compareServiceEvidence({question:lookup.join(' '),dataset:connectedDataset},check,start.until,anchors,
      {accept,agreement:prior?.agreement});
    check();
    if(prior?.connectedBasis&&comparison.basis!==prior.connectedBasis)stale();
    const latest=await freshBoard(access,prior);
    if(latest.basis!==start.basis)stale();
    until=Math.min(until,latest.until);
    connectedBasis=comparison.basis;
    agreement=comparison.agreement;
    result={...comparison.result,synthetic:true,answer:{kind:'abstain',citations:[]}};
  }else{
    if(nextScope==='connected')missing();
    const hits=sharedHits(projectId,nextScope,start.board,lookup,anchors,focus,policy),results=hits.slice(0,maxResults);
    const answer=groundedAnswer(request,lookup,anchors,results,!!restriction||hits.length>maxResults,policy.facet,focus);
    const reason=answer.kind==='passage'?'Passage '+answer.citations[0]+' records the requested detail in the published revision.':differentAccounts(results)?
      'The published passages give distinct accounts. Compare the cited revisions.':results.some(hit=>hit.competingPassages)?
      'Published passages contain competing or qualified observations. Review the cited revision.':results.some(hit=>hit.correction)?'A published correction matched. Check the cited revision.':
      results.length?'Published evidence matched. Check the cited revisions before reaching a conclusion.':
      'No matching published evidence was visible in this scope.';
    result={status:results.length?'partial':'unknown',reason,answer,checked:[labels[nextScope]],terms:lookup,
      results,truncated:hits.length>maxResults,externalReads:0};
  }
  access.checkPrivate(privateBasis);
  const nextStage=phases[phases.indexOf(nextScope)+1];
  const next:StagedResearchTurn={kind:'staged-research',projectId,scope:nextScope,words,lookup,anchors,focus,...policy,restriction,privateBasis,
    boardBasis:start.basis,view:start.view,dataset:connectedDataset,connectedBasis,agreement};
  return {next,result:{...result,checkedAt:start.checkedAt,scope:nextScope,canWiden:!!nextStage,nextScope:nextStage,...lease(until)}};
}

function privateSeed(previous:ResearchTurn|StagedResearchTurn):ResearchBasis{
  if(isStagedResearch(previous)||previous.filter!==undefined||!Array.isArray(previous.basis)||
    !Array.isArray(previous.lookup)||!Array.isArray(previous.words)||!Array.isArray(previous.anchors)||
    !isRecord(previous.evidenceBasis)||typeof previous.localBasis!=='string')missing();
  const {lookup,anchors,focus,facet,subjects,scopeTruncated,localBasis,localProof,evidenceBasis}=previous;
  const basis=previous.basis.map(({id,generation})=>({id,generation}));
  return {lookup,anchors,focus,facet,subjects,scopeTruncated,localBasis,localProof,evidenceBasis,basis};
}
