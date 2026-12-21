import {readbackMatches,readbackTitle,comparisonLine,patchRehearsalSummary,operatorReferenceText} from '../ui/workspace/checkout-readback.js';
import {adaptiveFields} from './adaptive-operations.ts';
import {studioPlaybooks} from './studio-playbooks.ts';
import {pinLabel} from './model/identity.ts';
import {directSourceTarget,type DirectSuggestion} from './direct/catalog.ts';
import {directEndpoint,directReviewFields,directTarget,type DirectTarget} from './direct/index.ts';
import {isGitObjectId} from './delivery/git-index.ts';
import {destination} from './forge/basis.ts';
import {incidentInstant,millisecondsToNs} from './incident-time.ts';
import {decode,decodeIntegerRecord,digest,id as requireId,isRecord,only,type Data} from './contracts.ts';

const capabilities:Record<string,string>={
  playbook:'playbooks.v1',goal:'adaptiveGoals.v1',trigger:'adaptiveGoals.v1',context:'projectContext.v1',graph:'projectContext.v1',
  impact:'projectContext.v1',research:'research.v1',skill:'skills.v1',delivery:'delivery.v1'
};
const commands:Record<string,string>={
  '/playbooks':'playbook','/playbook':'playbook','/goals':'goal','/goal':'goal','/context-map':'context','/graph':'graph','/impact':'impact','/research':'research',
  '/deliveries':'delivery','/delivery':'delivery'
};
export const adaptiveHelp=[
  'Playbooks    /playbooks   /playbook help   /playbook show N   /playbook start N   /playbook confirm',
  'Goals        /goals   /goal N   /goal new OUTCOME   /goal preview   /goal run confirm',
  'Options      /goal options [RESOURCE FILTER] (local)   /goal connectors (compare MCP names after reviewing sources)',
  'Skills       /adaptive skill.list   /adaptive skill.get {"skillId":"..."}',
  'Requirement  /goal brief FILE_ID   /goal brief confirm   /proposal-files lists file IDs',
  'Evidence     /goal compare QUESTION   /goal checks {"outcome":"...","criteria":[...]}   /goal decide N satisfied|disproved REASON',
  'Goal edits   /goal revise OUTCOME (regenerates automatic checks)   /goal revise-checks {"criteria":[...],"outcome":"..."}   /goal pause   /goal resume   /goal stop confirm',
  'Goal report  /goal report   /goal design   /goal save-report confirm',
  'Updates      /goals   /goal follow-up confirm (only after reviewing new provider observations)',
  'Resources    /goal resource N   /goal keep-resource confirm   /goal forget-resource N   /goal forget-resource confirm',
  'Revisions    /context-map revisions SERVICE_N REPO_N PORT REF [SERVICE ENV] [watch INTERVAL SECONDS]',
  'Watch        /context-map revisions-apply confirm   /context-map revisions-status   /context-map revisions-stop confirm',
  'Sources      /context-map   /context-map add repo|folder|link|service NAME   /context-map bind confirm',
  'GitHub refs  /context-map forge   /context-map forge-read confirm   /context-map forge-apply confirm',
  'Snapshots    /context-map scan N [ABSOLUTE_ROOT]   /context-map scan-confirm FILE_NUMBER...   /context-map remove N confirm',
  'Task files   /context-map import N ["FILE_ID", ...]   /proposal-files lists file IDs',
  'Map          /graph   /graph N   /graph next   /impact [1–3] [incoming|outgoing|both]',
  'Research     /research QUESTION   /research project QUESTION   /research private QUESTION   /research follow QUESTION',
  'Direct       /research direct PROVIDER PORT PROJECT NUMBER [TENANT]   /research direct confirm',
  'Page         /research direct confluence_page PORT SPACE_ID PAGE_ID TENANT   (synthetic Rig relay)',
  'Connected    /research sources [FILTER]   /research discover confirm   /research resource N confirm   /research dismiss',
  'Chat         /research answer   /research answer confirm   /research review   /research select confirm',
  'Rehearsal    /deliveries   /delivery N   /delivery manifest POLICY_JSON   /delivery reversal   /delivery simulate RECEIPTS_JSON',
  'Checks       /delivery assess {"evidenceFileIds":["ID"],"policy":{...}}   Uses the reviewed manifest policy if omitted',
  'Repair       /delivery repair-model RECEIPT_ID   /delivery repair-send confirm   /delivery save-repair confirm',
  'Design       /delivery designs   /delivery design N   /delivery change-open help',
  'Draft set    /delivery change-open help   /delivery change-preview JSON   /delivery change-save confirm',
  'Bundle       /proposal-files   /adaptive delivery.prepare help   Optional snapshotRoot previews repository paths',
  'Test receipt  /delivery tap-preview help   /delivery tap-preview JSON   /delivery tap-save confirm   /delivery cancel-preview',
  'Preparation  /delivery runner POLICY_JSON   /delivery runner-reconcile JSON   /delivery runner-save confirm',
  'Check result /delivery runner-resume FILE_ID   /delivery runner-handoff JSON',
  'Check review /delivery runner-assess   /delivery runner-save conflict confirm',
  'Recovery     /delivery runner-resume FILE_ID   /delivery patch remaining   /delivery patch undo-partial   /delivery correlate JSON',
  'Proposal     /delivery readback   /delivery readback confirm   /delivery readback-recheck confirm',
  'Git read     /delivery git   /delivery git confirm   /delivery git-recheck confirm   /delivery cancel-preview',
  'Local undo   /delivery preview-reversal   /delivery review-reversal confirm   /delivery apply-reversal confirm   /delivery reversal-status',
  'More         /research widen   /research stop   /research compare relay|work|media QUESTION   /adaptive [OPERATION [JSON]]'
];
export function isAdaptiveCommand(command:string){return command==='/adaptive'||Object.hasOwn(commands,command)}
export function adaptiveCapability(name:string){return capabilities[name.split('.')[0]]}

type Call=(operation:string,input?:Data,researchProject?:string,signal?:AbortSignal)=>Promise<Data>;
type Say=(...args:unknown[])=>void;
type ModelCall=(action:string,body?:Data,revision?:string)=>Promise<Data>;
type ResearchTurn={id:string;projectId?:string;reviewBasis?:string[];answerBasis?:string[];canBrowseResources?:boolean;canReadDirect?:boolean;directSources?:DirectSuggestion[]};
type ResearchDirect={turn:ResearchTurn;project?:string;target:DirectTarget;token:string;expiresAt:number};
type ResearchCatalog={turn:ResearchTurn;project?:string;filter?:string;expiresAt:number;sources:Data[];
  connectorToken?:string;resources?:Data[]};
type ResearchReview={turn:ResearchTurn;project?:string;previewId:string;previewDigest:string;ordinals:Set<number>;passages:string[];
  answering:boolean;model:string;fallbackModel?:string};
type ConnectorReview={projectId:string;goalId:string;revision:string;reviewToken:string;expiresAt:number;sources:string[];token:string;resourceFilter?:string};
type GitReview={record:Data;readback?:boolean;comparison?:Data;projectId:string;root:string;paths:string[];expiresAt:number;
  consentId?:string;verifyId?:string;previewDigest?:string;observation?:string};
type ForgeReview={projectId:string;scope?:string;basis:string;review:Data;deadline:number;started:number;
  preview?:{previewId:string;updated:string[]}};
const gitOperations=new Set(['delivery.checkoutPreview','delivery.checkoutVerify']);
const shortlistOperations=new Set(['research.review','research.cancel','research.select','research.answer']);
const resourceOperations=new Set(['research.resources','research.resourceRead','research.directReview','research.directRead']);
function resourceMethod(row:Data){
  if(typeof row?.name==='string'){
    const marked=row.name.startsWith('Tool read - ');
    if(row.readMethod===undefined&&!marked)return 'resources/read';
    if(row.readMethod==='tools/call'&&marked&&row.mimeType==='text/plain')return 'tools/call · rig_read_record (read-only)';
  }
  throw Error('The connector read method is ambiguous. Refresh the catalog with a current daemon.');
}
function validChatRoute(route:unknown){
  if(!isRecord(route)||![route.destination,route.model].every(value=>typeof value==='string'&&value.trim()&&
    value.isWellFormed()&&!/[\p{Cc}\p{Cf}]/u.test(value)))return false;
  try{
    const url=new URL(route.destination);
    return !url.username&&!url.password&&!url.search&&!url.hash&&(url.protocol==='https:'||
      url.protocol==='http:'&&['127.0.0.1','[::1]'].includes(url.hostname));
  }catch{return false}
}
const canFindOptions=(goal:Data)=>goal.goalId&&goal.revision&&goal.reviewToken&&['open','partial','preview','blocked'].includes(goal.status);
// Show control characters, line breaks and directional overrides literally.
const visible=(text:string)=>JSON.stringify(text).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu,c=>
  c.split('').map(unit=>'\\u'+unit.charCodeAt(0).toString(16).padStart(4,'0')).join(''));
type ChangeSelection={input:Data;fileIds:Set<string>;requirement?:string;repairKey?:string};
type ChangeRequest={format:'coordinated-v1'|'regions-v1';text:string;context:string};
function changeRequest(value:unknown):ChangeRequest{
  if(!isRecord(value)||value.format!=='coordinated-v1'&&value.format!=='regions-v1'||typeof value.text!=='string'||!value.text||value.text.length>1000||
    typeof value.context!=='string'||!value.context||value.context.length>6000)throw Error('A model request is unavailable for this selection. Review manual edits with /delivery change-preview.');
  only(value,'format text context');
  return {format:value.format,text:value.text,context:value.context};
}
function itemAt(rows:Data[],value:string,description:string){
  const item=rows[Number(value)-1];
  if(!/^[1-9]\d*$/.test(value)||!item)throw Error('Choose '+description+' from the displayed list.');
  return item;
}
function validUntil(expiresAt:unknown){
  if(typeof expiresAt!=='number')return '';
  const instant=new Date(expiresAt).toJSON();
  return !instant?'Invalid review date. Renew before reuse.':
    (expiresAt<=Date.now()?'Review expired ':'Review expires ')+instant;
}
function word(text:string){
  const space=text.search(/\s/);
  return space<0?[text,''] as const:[text.slice(0,space),text.slice(space).trimStart()] as const;
}

function requireMap(ok:unknown):asserts ok{
  if(!ok)throw Error('The repository selection changed or expired. Refresh /context-map and review the exact reads again.');
}
const pairedRef=(name:string)=>/^(?:refs|heads|remotes|tags|origin)\//.test(name)||/_HEAD$/.test(name)||isGitObjectId(name)
  ?'refs/heads/'+name:name;
function forgeBindings(review:Data,sources:Data[]){
  const {origin,organization,subject}=review;
  const local=typeof origin==='string'&&/^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})$/.exec(origin);
  requireMap(review.available===true&&review.version===1&&requireId(review.reviewId)&&
    (origin==='https://api.github.com'||local&&Number(local[1])>=1024&&Number(local[1])<=65535)&&
    [organization,subject].every(s=>typeof s==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(s))&&
    Array.isArray(review.sources)&&review.sources.length>0&&review.sources.length<=8);
  const map=new Map(sources.map(s=>[s.id,s]));
  requireMap(map.size===sources.length);
  const used=new Set<string>(),names=new Set<string>(),repos=new Set<string>();
  function binding(id:string,kind:string,mode:string){
    const source=map.get(requireId(id));
    requireMap(source&&source.kind===kind&&source.mode===mode&&!used.has(id)&&typeof source.name==='string'&&
      (source.expiresAt==null||source.expiresAt>=review.expiresAt));
    used.add(id);
    return source;
  }
  for(const s of review.sources){
    const {sourceId,repository,accountId,repoId,base,head,baseCommit,headCommit,local}=s;
    destination(repository,accountId,repoId,base,head);
    const repo=binding(sourceId,'repo','snapshot'),path='/repos/'+repository;
    requireMap(!names.has(repository.toLowerCase())&&!repos.has(repoId)&&
      Array.isArray(s.paths)&&digest(s.paths)===digest([path,path+'/git/ref/heads/'+base,path+'/git/ref/heads/'+head])&&
      isGitObjectId(baseCommit)&&isGitObjectId(headCommit)&&baseCommit.length===headCommit.length&&
      repo.checkout&&isGitObjectId(local?.commit)&&local.commit.length===baseCommit.length&&
      repo.checkout.commit===local.commit&&repo.checkout.branch===local.branch&&repo.checkedAt===local.checkedAt&&
      Number.isSafeInteger(local.checkedAt)&&local.checkedAt>0&&local.checkedAt<=Date.now()&&
      (local.branch===null||typeof local.branch==='string')&&(s.baseServiceId||s.headServiceId));
    names.add(repository.toLowerCase());repos.add(repoId);
    for(const side of ['base','head']){
      const key=s[side+'ServiceId'];
      if(key===undefined)continue;
      const service=binding(key,'service','reference'),old=service.remote;
      requireMap((!service.deployment||service.deployment.repositorySourceId===sourceId)&&
        (!old||old.repositorySourceId===sourceId&&[pairedRef(s[side]),'refs/heads/'+s[side]].includes(old.ref)&&
          isGitObjectId(old.commit)&&old.commit.length===baseCommit.length&&Number.isSafeInteger(old.observedAt)));
    }
  }
  return map;
}

// Reconstruct the entire local update from the reviewed service slots.
// In particular the display name of a service is never its identity.
function forgeChanges(review:Data,map:Map<string,Data>,result:Data,started:number){
  const {rows,proposals,previewId,retryAfterSeconds}=result;
  requireMap(result.version===1&&result.generation===review.generation&&result.expiresAt===review.expiresAt&&
    Array.isArray(rows)&&rows.length===review.sources.length&&Array.isArray(proposals)&&proposals.length<=16&&
    (retryAfterSeconds===undefined||Number.isSafeInteger(retryAfterSeconds)&&retryAfterSeconds>0));
  const changes:Data[]=[];
  for(const [i,row] of rows.entries()){
    const s=review.sources[i];
    requireMap(row?.sourceId===s.sourceId);
    if(['unavailable','rate_limited'].includes(row.status)){
      requireMap(row.revision===undefined&&row.observedAt===undefined);
      continue;
    }
    const moved=['base','head'].filter(side=>row.revision?.[side+'Commit']!==s[side+'Commit']);
    requireMap(row.status===(moved.length?'moved':'matched')&&Number.isSafeInteger(row.observedAt)&&
      row.observedAt>=started&&row.observedAt<=Date.now());
    for(const side of ['base','head']){
      const commit=row.revision?.[side+'Commit'],sourceId=s[side+'ServiceId'];
      requireMap(isGitObjectId(commit)&&commit.length===s.baseCommit.length&&row[side+'Moved']===moved.includes(side));
      if(!sourceId||retryAfterSeconds)continue;
      const old=map.get(sourceId)!.remote,name=s[side];
      if(old&&old.commit===commit&&old.observedAt>=row.observedAt-7*86400000)continue;
      requireMap(!old||old.observedAt<row.observedAt);
      changes.push({sourceId,repositorySourceId:s.sourceId,ref:old?.ref??pairedRef(name),commit,
        observedAt:row.observedAt,...(old&&{previousCommit:old.commit})});
    }
  }
  requireMap(digest(changes)===digest(proposals)&&(changes.length?
    requireId(previewId)!==review.reviewId:previewId===undefined));
  return changes;
}

export function studioAdaptive(call:Call,project:()=>string|undefined,has:(capability:string)=>boolean,say:Say,taskRevision?:()=>Promise<string>,modelCall?:ModelCall,
  deliveryScope?:()=>string|undefined,operatorScope?:()=>Data|undefined){
  const playbooks=studioPlaybooks(call,say,project,taskRevision);
  let brief:Data|undefined;
  let goals:Data[]=[],goal:Data|undefined,report:Data|undefined;
  let sources:Data[]=[],mapGeneration:number|undefined,mapPreview:Data|undefined,scan:Data|undefined;
  let sourceProject:string|undefined;
  let nodes:Data[]=[],selected:Data|undefined,graphRequest:Data={},graphCursor:string|undefined;
  let researchTurn:ResearchTurn|undefined,researchReview:ResearchReview|undefined;
  let researchCatalog:ResearchCatalog|undefined,resourceRequest:AbortController|undefined,directReview:ResearchDirect|undefined;
  let connectorReview:ConnectorReview|undefined,reviewEpoch=0;
  // These invitations last one command only. Do not retain raw resource text.
  let pendingResource:Data|undefined,pendingRevision:Data|undefined,pendingIntake:Data|undefined;
  let pendingGit:GitReview|undefined;
  let pendingForge:ForgeReview|undefined,forgeRequest:AbortController|undefined;
  let forgeTimer:ReturnType<typeof setTimeout>|undefined;
  function cancelReviews(sending?:ResearchReview){
    const pending=researchReview;
    resourceRequest?.abort();researchCatalog=undefined;directReview=undefined;
    researchReview=connectorReview=undefined;
    pendingResource=pendingRevision=pendingIntake=undefined;
    pendingGit=undefined;
    clearTimeout(forgeTimer);
    pendingForge=undefined;
    forgeRequest?.abort();
    reviewEpoch++;
    // Revoke only this handle. A later preview may already be open when
    // the daemon sees this notification.
    if(pending&&pending!==sending)void call('research.cancel',{turnId:pending.turn.id,previewId:pending.previewId},
      pending.turn.projectId).catch(()=>{});
  }
  let deliveries:Data[]=[],delivery:Data|undefined,manifest:Data|undefined;
  let draftSelection:{taskRevision:string;pins:Map<string,string>;names:Map<string,string>;scope?:string}|undefined;
  let mappedReview:{scope:string;request:string;deadline:number;expiresAt:number;timer:ReturnType<typeof setTimeout>}|undefined;
  function cancelMapping(){
    clearTimeout(mappedReview?.timer);
    mappedReview=undefined;
  }
  function showMapping(bundle:Data|undefined){
    if(!bundle?.snapshotRoot)return;
    say('Private snapshot → repository path');
    for(const file of bundle.files)say(visible(bundle.snapshotRoot+'/'+file.name),'→',visible(file.name));
    say('Portable patches use repository paths. Checkout comparisons are unavailable for mapped bundles.');
  }
  function rememberDrafts(listing?:Data){
    cancelMapping();
    draftSelection=undefined;
    if(!listing||!has('delivery.v1')||!project())return;
    const offer=listing.deliveryDraftPins;
    if(!offer)return say('Update the local daemon to prepare a delivery from exact draft revisions.');
    const eligible=listing.files.filter((f:Data)=>f.hasDraft&&f.changed&&!f.conflict&&['source','test','contract','ci'].includes(f.kind));
    const invalid='Draft selection unavailable. Reopen the task and run /proposal-files again.';
    if(offer.version!==1||typeof offer.taskRevision!=='string'||!offer.taskRevision||
       !Array.isArray(offer.files)||offer.files.length!==eligible.length)return say(invalid);
    const pins=new Map<string,string>();
    for(const row of offer.files){
      if(!isRecord(row)||typeof row.fileId!=='string'||!row.fileId||pins.has(row.fileId)||
         typeof row.pin!=='string'||!/^[a-f0-9]{64}$/.test(row.pin))return say(invalid);
      pins.set(row.fileId,row.pin);
    }
    const names=new Map<string,string>();
    for(const file of eligible){
      if(!pins.has(file.fileId)||names.has(file.fileId)||typeof file.name!=='string'||!file.name)return say(invalid);
      names.set(file.fileId,file.name);
    }
    draftSelection={taskRevision:offer.taskRevision,pins,names,scope:deliveryScope?.()};
    if(pins.size)say('Choose changed source, test, contract or CI drafts by file ID. Use /adaptive delivery.prepare help.');
  }
  let failureBasis:Data|undefined,repair:Data|undefined;
  let designHeads:Data[]=[],selectedDesign:Data|undefined;
  let changeSet:ChangeSelection|undefined,changeReview:Data|undefined,tapReview:Data|undefined;
  let modelEpoch=0,modelSend:AbortController|undefined;
  let modelReview:{selection:ChangeSelection;epoch:number;projectId:string;request:ChangeRequest;revision:string;destination:string;
    sendKey:string;repairKey?:string}|undefined;
  let repairReview:{assessment:Data;input:Data;epoch:number;projectId:string;proof:string;revision:string;destination:string;
    sendKey:string}|undefined;
  function cancelModel(){
    modelReview=repairReview=undefined;
    modelEpoch++;
    modelSend?.abort();
    modelSend=undefined;
  }
  let portable:Data|undefined,fileConsent:string|undefined,comparisonId:string|undefined,checkReview:Data|undefined;
  let pendingRunner:Data|undefined;
  let runner:Data|undefined,reversal:Data|undefined,reversalReview:Data|undefined,reversalPending=false;
  function clearDeliveryPreparation(){
    cancelModel();
    designHeads=[];
    selectedDesign=undefined;
    fileConsent=comparisonId=undefined;
    pendingGit=undefined;
    checkReview=portable=failureBasis=repair=manifest=runner=pendingRunner=reversal=reversalReview=undefined;
    changeSet=changeReview=tapReview=undefined;
    reversalPending=false;
  }
  function clearDeliverySelection(){
    delivery=undefined;
    deliveries=[];
    clearDeliveryPreparation();
  }

  function showIntake(plan:Data){
    if(plan.version!==1||!plan.inputs?.length||!plan.basis)throw Error('Reopen the intake and review current evidence.');
    for(const input of plan.inputs)say('Provider',input.kind,visible(input.transition),input.freshness,
      '· reported',visible(input.reportedAt),'· received',new Date(input.receivedAt).toISOString(),'·',input.fileId);
    for(const gap of plan.gaps)say('Gap',visible(gap));
    if(plan.omitted)say('Other observations outside the selection',plan.omitted);
    if(plan.validUntil)say('Next freshness check',new Date(plan.validUntil).toISOString());
  }
  function presentGoal(result:Data){
    connectorReview=undefined;
    report=undefined;
    goal=result;
    say(result.outcome,'·',result.status,'· revision',result.revision,'·',result.goalId);
    if(result.reason)say(result.reason);
    if(result.intake)showIntake(result.intake);
    for(const [i,resultRow] of (result.results??[]).entries()){
      say('Check',i+1,result.criteria[i].query,'·',resultRow.status,resultRow.reason);
      for(const cite of resultRow.evidence??[])say('Evidence',cite.name??cite.sourceId,'· revision',cite.revision,
        cite.line?'· line '+cite.line:'',cite.excerpt??'');
    }
    for(const [i,r] of (result.resources??[]).entries())
      say('Private copy',i+1,visible(r.name),'·',visible(r.source),'·',r.bytes,'bytes ·',new Date(r.observedAt).toISOString(),'· /goal forget-resource '+(i+1));
    if(result.budget)say('Read budget',result.budget.spentCalls,'of',result.budget.calls,'reads ·',result.budget.spentBytes,'of',result.budget.bytes,'bytes');
    for(const node of result.nodes??[])say('Read',node.name??node.sourceId,'·',node.bytes,'bytes');
    if(result.previewId)say('Use /goal run confirm to approve the displayed reads.');
    else if(result.nodes?.length)say('Use /goal preview to review proposed reads.');
    if(canFindOptions(result))say('Use /goal options for local suggestions about open checks.');
  }
  async function goalOptions(selected:Data,compare:boolean,review?:ConnectorReview,query=''){
    const resourceFilter=compare?review?.resourceFilter:query.trim()||undefined;
    const {goalId,revision,reviewToken}=selected,projectId=project(),epoch=reviewEpoch;
    if(!projectId||!canFindOptions(selected))throw Error('Open an active goal with unresolved checks first.');
    if(compare&&(!review||review.projectId!==projectId||review.goalId!==goalId||review.revision!==revision||
      review.reviewToken!==reviewToken||review.expiresAt<=Date.now()))
      throw Error('Use /goal options first and review the MCP sources before comparing names.');
    const result=await call('goal.options',{goalId,expectedRevision:revision,reviewToken,...(resourceFilter&&{resourceFilter}),
      ...(compare&&review&&{connectorToken:review.token})});
    const {checks,catalog,expiresAt}=result;
    if(epoch!==reviewEpoch||projectId!==project()||goal!==selected||result.version!==1||
      result.goalId!==goalId||result.revision!==revision||result.reviewToken!==reviewToken||
      !Number.isSafeInteger(expiresAt)||expiresAt<=Date.now()||!Array.isArray(catalog?.sources)||
      catalog.sources.some((name:unknown)=>typeof name!=='string'||!name)||
      review&&(review.expiresAt<=Date.now()||JSON.stringify(review.sources)!==JSON.stringify(catalog.sources))||
      !Array.isArray(checks)||checks.some(row=>!Number.isInteger(row.number)||!selected.criteria[row.number-1]||
        !Array.isArray(row.skills)||!Array.isArray(row.connectors)||!compare&&row.connectors.length))
      throw Error('The goal or MCP sources changed. Refresh with /goal and use /goal options again.');
    const offer=!compare&&catalog.sources.length&&typeof catalog.token==='string'&&catalog.token;
    say('Options for open checks · MCP catalog',catalog.status);
    say('This comparison is valid until',new Date(expiresAt).toISOString());
    if(catalog.sources.length)say('MCP sources ·',catalog.sources.map(visible).join(', '));
    if(offer)say('Use /goal connectors next to request metadata from these sources and compare names locally. Goal text stays in Rig.');
    say('Suggestions run no tools, grant no access and add no evidence.');
    if(!checks.length)say('No open checks to compare.');
    for(const check of checks){
      say('Check',check.number,'·',visible(selected.criteria[check.number-1].query));
      say(check.advice);
      for(const skill of check.skills){
        say('Private skill',visible(skill.title),'· approved revision',skill.revision,'·',skill.skillId);
        if(skill.requires.length)say('Requires',skill.requires.map(visible).join(', '));
        if(skill.excludes.length)say('Excludes',skill.excludes.map(visible).join(', '));
      }
      for(const item of check.connectors)say('Advertised MCP name',visible(item.name),'·',item.kind,'·',visible(item.source));
    }
    if(checks.some(row=>row.skills.length))say('Recheck skill conditions and controls with /adaptive skill.get {"skillId":"..."}.');
    if(resourceFilter)say('Local resource filter',compare?'· '+catalog.matchedResources+' matches':'· Applied to names and source IDs on this device.');
    if(compare&&catalog.resources?.length){
      for(const [i,r] of catalog.resources.entries())
        say('Resource',i+1,visible(r.name),'·',visible(r.source),'·',visible(r.endpoint),'·',visible(r.mimeType),'·',resourceMethod(r));
      say('Use /goal resource N next to approve the listed method once for the selected record. Your goal text stays in Rig.');
      if(catalog.omittedResources)say('Other text resources outside this list',catalog.omittedResources);
      pendingResource={projectId,selected,expiresAt,choices:catalog.resources,resourceFilter};
    }
    if(compare&&(catalog.omittedResources||resourceFilter))say('Use /goal options FILTER to narrow names, or /goal options to see the full selection again.');
    if(offer)connectorReview={projectId,goalId,revision,reviewToken,expiresAt,resourceFilter,sources:[...catalog.sources],token:catalog.token};
  }
  async function goalResult(operation:string,input:Data){
    const result=await call(operation,input);
    if(!result.recovered)return presentGoal(result);
    const goalId=result.goalId??input.goalId;
    if(!goalId)throw Error('The local change was recovered. Use /goals to reopen the latest result.');
    return presentGoal(await call('goal.get',{goalId}));
  }
  async function resourceCommand(selected:Data,action:string,rest:string,pending?:Data){
    const projectId=project(),epoch=reviewEpoch;
    if(!projectId)throw Error('Open a local project first.');
    const base={goalId:selected.goalId,expectedRevision:selected.revision,reviewToken:selected.reviewToken};
    report=undefined;
    if(action==='forget-resource'&&rest!=='confirm'){
      const item=itemAt(selected.resources??[],rest,'a saved resource');
      say('Remove the private copy of',visible(item.name),'from',visible(item.source),'and invalidate related evidence and decisions?');
      pendingResource={projectId,selected,expiresAt:Date.now()+60000,forget:{resourceId:item.resourceId,resourceRevision:item.revision}};
      say('Use /goal forget-resource confirm next to remove this copy.');
      return;
    }
    if(!pending||pending.projectId!==projectId||pending.selected!==selected||pending.expiresAt<=Date.now())
      throw Error('Review the current goal and the selected resource again.');
    if(action==='resource'&&pending.choices){
      const choice=itemAt(pending.choices,rest,'a resource');
      const preview=await call('goal.resourcePreview',{...base,resourceToken:choice.resourceToken,
        ...(choice.readMethod&&{readMethod:choice.readMethod}),
        ...(pending.resourceFilter&&{resourceFilter:pending.resourceFilter})});
      const {previewId,previewDigest,expiresAt}=preview;
      if(epoch!==reviewEpoch||goal!==selected||project()!==projectId||preview.goalId!==base.goalId||
        preview.revision!==base.expectedRevision||preview.verification!=='supplied_text_only'||
        !Number.isSafeInteger(expiresAt)||expiresAt<=Date.now()||pending.expiresAt<=Date.now()||
        ['name','source','endpoint','protocol','mimeType','readMethod'].some(key=>choice[key]!==preview[key]))
        throw Error('The selection changed. Compare names again.');
      say('Untrusted supplied text ·',visible(choice.name),'·',visible(choice.source),'·',visible(choice.endpoint),'·',resourceMethod(choice));
      say(visible(preview.text));
      say('Use /goal keep-resource confirm next to save this private copy for this goal. This replaces an earlier copy and resets related decisions. Text is excluded from designs and reports.');
      pendingResource={projectId,selected,expiresAt,keep:{previewId,previewDigest}};
      return;
    }
    const save=action==='keep-resource',fields=save?pending.keep:pending.forget;
    if(!fields||rest!=='confirm'||!['keep-resource','forget-resource'].includes(action))
      throw Error('Review the selected resource again before confirming.');
    await call(save?'goal.resourceSave':'goal.resourceForget',{...base,...fields});
    goal=undefined;
    return presentGoal(await call('goal.get',{goalId:base.goalId}));
  }
  async function goalCommand(cmd:string,arg:string,review?:ConnectorReview,resource?:Data,intake?:Data){
    if(cmd==='/goals'){
      const result=await call('goal.list');
      goals=result.goals;
      if(result.intakePlan){
        const plan=result.intakePlan;
        say('Review a separate goal for later incident observations.',visible(plan.outcome));
        showIntake(plan);
        for(const check of plan.criteria)say('Check',check.sourceKind,visible(check.query),...check.sourceIds);
        say('Use /goal follow-up confirm next to create this private goal without starting any reads.');
        pendingIntake={projectId:project(),basis:plan.basis,expires:Math.min(plan.validUntil??Infinity,Date.now()+60000)};
      }
      for(const [i,row] of goals.entries())say(i+1,row.outcome,'·',row.status,'·',row.goalId);
      say(goals.length?'Use /goal N to inspect, or /goal new OUTCOME.':'Create a goal with /goal new OUTCOME.');
      return;
    }
    if(arg==='follow-up confirm'){
      if(!intake||intake.projectId!==project()||intake.expires<=Date.now())throw Error('Review new incident observations with /goals first.');
      return goalResult('goal.open',{intakeBasis:intake.basis});
    }
    if(/^\d+$/.test(arg))return presentGoal(await call('goal.get',{goalId:itemAt(goals,arg,'a goal number').goalId}));
    const [action,rest]=word(arg);
    if(action==='brief'){
      const previous=brief;
      brief=undefined;
      if(rest==='confirm'){
        if(!previous)throw Error('Use /goal brief FILE_ID and review the proposed checks first.');
        const {outcome,criteria,brief:basis}=previous;
        return goalResult('goal.open',{outcome,criteria,brief:basis});
      }
      const proposal=await call('goal.brief',{fileId:rest});
      say('Requirement',proposal.name,'· excluded from supporting evidence ·',proposal.outcome);
      for(const [index,check] of proposal.criteria.entries())say(index+1,check.query);
      say('Omitted lines',proposal.omitted,'· /goal brief confirm to create a private goal. No other sources will be read until review.');
      brief=proposal;
      return;
    }
    brief=undefined;
    if(action==='compare'&&rest)return goalResult('goal.open',{outcome:rest,criteria:[{type:'research',query:rest,crossCheck:true}]});
    if(action==='checks'&&rest){
      const {outcome,criteria}=decode(rest);
      return goalResult('goal.open',{outcome,criteria});
    }
    if(action==='new'&&rest)return goalResult('goal.open',{outcome:rest});
    if(!goal)throw Error('Use /goals and /goal N, or /goal new OUTCOME.');
    const base={goalId:goal.goalId,expectedRevision:goal.revision};
    if(!action)return presentGoal(await call('goal.get',{goalId:goal.goalId}));
    if(['resource','keep-resource','forget-resource'].includes(action))return resourceCommand(goal,action,rest,resource);
    if(action==='options'||action==='connectors'&&!rest)return goalOptions(goal,action==='connectors',review,rest);
    if((action==='report'||action==='design')&&!rest){
      report=await call('goal.report',{...base,...(action==='design'&&{format:'design'})});
      say(report.title);
      for(const block of report.blocks??[])if(block.text)say(block.text);
      say('Use /goal save-report confirm to save this preview as a private document.');
      return;
    }
    if(action==='save-report'&&rest==='confirm'){
      if(!report)throw Error('Review the draft with /goal report first.');
      const {previewId,previewDigest}=report;
      report=undefined;
      const saved=await call('document.create',{expectedRevision:'0',previewId,previewDigest});
      say('Saved private document',saved.title??saved.documentId,'· /docs');
      return;
    }
    if(action==='decide'){
      const [index,choice]=word(rest),[verdict,reason]=word(choice);
      const row=itemAt(goal.results,index,'a check number');
      if(!['satisfied','disproved'].includes(verdict)||!reason||row.waiting)throw Error('Choose a ready check, verdict and reason.');
      return goalResult('goal.decide',{...base,criterionId:row.criterionId,reviewToken:goal.reviewToken,verdict,reason});
    }
    if(action==='preview'&&!rest)return goalResult('goal.preview',base);
    if(action==='revise-checks'&&rest){
      const record=decode(rest);
      only(record,'outcome criteria');
      if(!Array.isArray(record.criteria)||!record.criteria.length)throw Error('Supply the full set of checks to replace.');
      return goalResult('goal.revise',{...base,reviewToken:goal.reviewToken,...record});
    }
    if(action==='revise'&&rest){
      if(!goal.automaticCriteria)
        say('Changing the outcome only. Explicit checks stay the same. Use /goal revise-checks to replace them.');
      return goalResult('goal.revise',{...base,reviewToken:goal.reviewToken,outcome:rest});
    }
    if(action==='run'&&rest==='confirm'&&goal.previewId){
      const {previewId}=goal;
      goal=undefined;
      return goalResult('goal.start',{...base,previewId});
    }
    if((['pause','resume'].includes(action)&&!rest)||(action==='stop'&&rest==='confirm'))
      return goalResult('goal.'+action,base);
    throw Error('Use /goal options, /goal connectors, /goal preview, /goal run confirm, /goal revise OUTCOME, /goal report, /goal pause, /goal resume or /goal stop confirm.');
  }

  async function showSources(){
    const projectId=project(),epoch=reviewEpoch;
    const result=await call('context.list');
    requireMap(epoch===reviewEpoch&&projectId===project());
    sourceProject=projectId;
    mapGeneration=result.generation;
    sources=result.sources;
    say('Project context · generation',mapGeneration);
    for(const [i,source] of sources.entries()){
      say(i+1,source.kind,source.name,'·',source.mode,source.revision??'',source.checkedAt?'· checked '+new Date(source.checkedAt).toLocaleString():'',
        '·',source.id,...(result.sourceRefs?.[source.id]?['· #'+result.sourceRefs[source.id]]:[]));
      if(source.tracking)say('Auto-refresh',source.tracking.status,'·',source.tracking.fileCount,'files · /context-map stop-tracking '+(i+1)+' confirm');
      if(source.checkout)say('Local HEAD',source.checkout.branch===null?'detached':source.checkout.branch||'branch unknown',
        '·',source.checkout.commit??'commit unknown');
      for(const gap of source.gaps??[])say('Coverage',gap);
    }
    const names=new Map(sources.map(source=>[source.id,source.name]));
    for(const row of result.revisionComparisons??[]){
      const ref=row.kind==='remote_ref';
      say(names.get(row.repositorySourceId),ref?'· reported remote ref':'· reported deployment',
        '·',row.reported.environment??row.reported.ref??'unknown','·',row.reported.commit??'unknown',
        '· commit',row.status??'unknown',...(ref?['· branch name',row.branchStatus??'unknown']:[]));
      if(row.reported.artifact)say('Artifact',row.reported.artifact,'· deployment',row.reported.deploymentId);
    }
    if(!sources.length)say('Use /context-map add KIND NAME to review a binding.');
    else say('Use /context-map scan N to review a local folder or /graph to open the map.');
    if(sources.some(s=>s.kind==='repo'&&s.checkout))
      say('Use /context-map forge to review operator-paired GitHub references. No network read until confirmation.');
  }
  async function forgeCommand(action:string,rest:string,pending?:ForgeReview){
    const projectId=project(),epoch=reviewEpoch,scope=deliveryScope?.(),generation=mapGeneration;
    if(!projectId||sourceProject!==projectId||!Number.isSafeInteger(generation))
      throw Error('List the selected project with /context-map first.');
    const basis=digest([generation,sources]);
    const started=Date.now(),mono=performance.now();
    const request=forgeRequest=new AbortController();
    function current(){
      requireMap(epoch===reviewEpoch&&project()===projectId&&deliveryScope?.()===scope&&
        !request.signal.aborted&&has('projectContext.v1'));
    }
    function live(item:ForgeReview){
      current();
      requireMap(item.projectId===projectId&&item.scope===scope&&item.review.generation===generation&&
        item.basis===basis&&digest([mapGeneration,sources])===basis&&Date.now()>=item.started&&
        Date.now()<item.review.expiresAt&&performance.now()<item.deadline);
    }
    function offer(item:ForgeReview){
      live(item);
      pendingForge=item;
      forgeTimer=setTimeout(()=>{if(pendingForge===item)pendingForge=undefined},
        Math.max(0,Math.min(item.deadline-performance.now(),item.review.expiresAt-Date.now()))).unref();
    }
    try{
      if(action==='forge'&&!rest){
        const review=structuredClone(await call('context.forgeReview',{generation}));
        current();
        if(review.available===false){
          say('No eligible repository and service pair. An operator can pair specific references at startup.');
          return;
        }
        requireMap(Number.isSafeInteger(review.expiresAt)&&review.expiresAt<=Date.now()+60000);
        const item={projectId,scope,basis,review,deadline:mono+Math.min(60000,review.expiresAt-started),started};
        live(item);
        const map=forgeBindings(review,sources);
        say('Review repository reads ·',review.organization,'·',review.subject,'·',review.origin);
        for(const s of review.sources){
          say(visible(map.get(s.sourceId)!.name),s.sourceId,'→',s.repository,'· owner',s.accountId,'· repository',s.repoId);
          say('Saved HEAD',s.local.branch===null?'detached':visible(s.local.branch),s.local.commit,
            '· checked',new Date(s.local.checkedAt).toISOString());
          for(const side of ['base','head']){
            const service=map.get(s[side+'ServiceId']);
            say(side,s[side],'· expected',s[side+'Commit'],...(service?['→',visible(service.name),service.id]:['· compare only']));
          }
          for(const path of s.paths)say('GET',review.origin+path);
        }
        say('Each path is read twice to detect movement. No file contents sent, no checkout or map changes.');
        say('/context-map forge-read confirm next ·',validUntil(review.expiresAt),'· Any other command cancels.');
        offer(item);
        return;
      }
      if(!pending||rest!=='confirm')throw Error('Use /context-map forge, then confirm the displayed request immediately.');
      live(pending);
      const {review,preview}=pending,map=forgeBindings(review,sources);
      if(action==='forge-read'&&!preview){
        const observation=await call('context.forgeRead',{reviewId:review.reviewId},undefined,request.signal);
        live(pending);
        const changes=forgeChanges(review,map,observation,started);
        say('Reported commits · compared with paired expectations ·',review.organization,review.subject,review.origin);
        for(const [i,row] of observation.rows.entries()){
          const s=review.sources[i];
          say(s.repository,'·',row.status,row.observedAt?new Date(row.observedAt).toISOString():'');
          if(row.revision)for(const side of ['base','head'])
            say(side,s[side],row.revision[side+'Commit'],'·',row[side+'Moved']?'moved':'matched');
        }
        if(observation.retryAfterSeconds)say('Rate limited. Wait at least',observation.retryAfterSeconds,'seconds before reviewing again.');
        if(!changes.length){say('No eligible local updates. Nothing saved.');return}
        say('Proposed service observations · an unchanged commit can refresh a week-old report.');
        for(const p of changes){
          const service=map.get(p.sourceId)!;
          say(visible(service.name),p.sourceId,'·',p.ref,'·',p.previousCommit??'unrecorded','→',p.commit,
            '·',new Date(p.observedAt).toISOString());
        }
        say('Saving repeats each GET twice for affected repositories only. Changed evidence stops the local update.');
        for(const s of review.sources)if(changes.some(p=>p.repositorySourceId===s.sourceId))
          for(const path of s.paths)say('GET',review.origin+path);
        say('No checkout changes. /context-map forge-apply confirm next ·',validUntil(review.expiresAt),'· Any other command cancels.');
        offer({...pending,preview:{previewId:observation.previewId,updated:changes.map(p=>p.sourceId)}});
        return;
      }
      if(action!=='forge-apply'||!preview)throw Error('Confirm the exact repository reads before reviewing local changes.');
      // Consume the selection before a write, including a lost reply.
      // Inspect the ordinary receipt and reload the map, never retry.
      sources=nodes=[];mapGeneration=sourceProject=selected=scan=mapPreview=graphCursor=undefined;
      graphRequest={};
      const result=await call('context.forgeApply',{previewId:preview.previewId});
      current();
      if(result.recovered===true)say('A map update receipt was recovered. Check /context-map for the latest references.');
      else if(result.version===1&&result.generation===review.generation+preview.updated.length&&
        Array.isArray(result.updated)&&digest(result.updated)===digest(preview.updated))
        say('Saved',preview.updated.length,'service observations locally. Use /context-map to inspect the updated references.');
      else say('The update could not be confirmed. Check the receipt and /context-map before another change.');
    }finally{if(forgeRequest===request)forgeRequest=undefined}
  }
  async function revisionCommand(action:string,rest:string,pending?:Data){
    const projectId=project(),epoch=reviewEpoch;
    if(!projectId)throw Error('Open a local project first.');
    if(action==='revisions-status'&&!rest){
      const row=await call('context.revisionStatus');
      say('Revision watch',row.state,'·',row.polls??0,'polls ·',row.changes??0,'updates',row.error??'');
      if(row.running&&epoch===reviewEpoch&&projectId===project()){
        say('Watching',visible(row.target.repository),'·',visible(row.target.ref),'until',new Date(row.deadline).toISOString());
        pendingRevision={projectId,watchId:row.watchId,expiresAt:row.deadline};
        say('Use /context-map revisions-stop confirm next to stop this watch.');
      }
      return;
    }
    if(rest==='confirm'&&pending&&pending.projectId===projectId&&pending.expiresAt>Date.now()){
      if(action==='revisions-stop'&&pending.watchId){
        await call('context.revisionStop',{watchId:pending.watchId});
        say('Revision watch stopped.');
        return;
      }
      if(action==='revisions-apply'&&pending.previewId){
        const row=await call('context.revisionApply',{previewId:pending.previewId});
        say(row.recovered?'Review the current revision state.':'Saved supplied observations locally.');
        if(row.watchId||row.recovered)say('Use /context-map revisions-status to check the watch.');
        return showSources();
      }
    }
    if(action!=='revisions')throw Error('Review a preview or use /context-map revisions-status immediately before confirmation.');
    const parts=rest.split(/\s+/);
    const watch=parts.at(-3)==='watch'?{interval:Number(parts.at(-2)),seconds:Number(parts.at(-1))}:undefined;
    if(watch)parts.splice(-3);
    if(![4,6].includes(parts.length)||!/^\d+$/.test(parts[2]))throw Error('Use /context-map revisions SERVICE_N REPO_N PORT REF [SERVICE ENV] [watch INTERVAL SECONDS].');
    const [sourceNumber,repoNumber,port,ref,service,environment]=parts;
    const source=itemAt(sources,sourceNumber,'a service reference'),repo=itemAt(sources,repoNumber,'a repository');
    const request={generation:mapGeneration,sourceId:source.id,version:source.version,repositorySourceId:repo.id,
      port:Number(port),ref,...(service&&{service,environment}),...(watch&&{watch})};
    const row=await call('context.revisionPreview',request);
    const {target,expiresAt,previewId}=row;
    if(epoch!==reviewEpoch||projectId!==project()||row.generation!==mapGeneration||row.verification!=='supplied_observation'||
      !target||target.sourceId!==source.id||target.repositorySourceId!==repo.id||target.repository!==repo.name||
      target.port!==request.port||target.ref!==ref||target.service!==service||target.environment!==environment||
      row.watch?.interval!==watch?.interval||row.watch?.seconds!==watch?.seconds||!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now())
      throw Error('Refresh /context-map and review the revision source again.');
    say('Supplied by http://127.0.0.1:'+target.port+'/rig/v1/revisions · review before saving. No checkout or deployment changes.');
    say(visible(source.name),'·',visible(repo.name),'·',visible(row.remote.ref),'·',row.remote.commit,'·',new Date(row.remote.observedAt).toISOString());
    if(row.deployment)say('Deployment',visible(row.deployment.service),visible(row.deployment.environment),visible(row.deployment.deploymentId),
      row.deployment.commit,visible(row.deployment.artifact),new Date(row.deployment.observedAt).toISOString());
    if(watch)say('Refresh this selection every',watch.interval,'seconds for up to',watch.seconds,'seconds while Rig runs.');
    pendingRevision={projectId,previewId,expiresAt};
    say('Use /context-map revisions-apply confirm next to save these reports'+(watch?' and start watching.':'.'));
  }
  async function contextCommand(arg:string,pending?:Data,forge?:ForgeReview){
    const [action,rest]=word(arg);
    if(!action)return showSources();
    if(action.startsWith('forge'))return forgeCommand(action,rest,forge);
    if(action.startsWith('revisions'))return revisionCommand(action,rest,pending);
    if(action==='add'){
      const [kind,name]=word(rest);
      if(!['repo','folder','link','service'].includes(kind)||!name)throw Error('Use /context-map add repo|folder|link|service NAME.');
      mapPreview=await call('context.preview',{kind,name});
      say('Review source',mapPreview.source.kind,mapPreview.source.name,'·',mapPreview.source.mode);
      say('Use /context-map bind confirm to add this source.');
      return;
    }
    if(action==='bind'&&rest==='confirm'){
      if(!mapPreview)throw Error('Preview a source with /context-map add KIND NAME first.');
      const {previewId,generation}=mapPreview;
      mapPreview=undefined;
      await call('context.apply',{previewId,generation});
      return showSources();
    }
    if(action==='scan-confirm'||action==='track-confirm'){
      if(!scan)throw Error('Use /context-map scan N to review eligible files first.');
      const files=rest.split(/\s+/).map(n=>itemAt(scan!.files.map((path:string)=>({path})),n,'a file number').path);
      if(new Set(files).size!==files.length)throw Error('Choose each file once.');
      const {previewId}=scan;
      scan=undefined;
      const result=await call('context.scanApply',{previewId,files,...(action==='track-confirm'&&{track:true})});
      if(result.recovered)say('Recovered the committed snapshot import.');
      else say('Snapshot',result.source.revision,'·',result.stats.parsed,'parsed ·',result.stats.reused,'reused');
      return showSources();
    }
    if(['scan','import','remove','stop-tracking'].includes(action)){
      const [n,tail]=word(rest),source=itemAt(sources,n,'a source number');
      const inputs={generation:mapGeneration,sourceId:source.id,version:source.version};
      if(action==='scan'){
        scan=await call('context.scanPreview',{...inputs,...(tail&&{root:tail})});
        say('Review directory',scan.root);
        if(source.kind==='repo')say('Use /context-map track-confirm FILE_NUMBER... to remember this local directory and refresh only those files while Rig runs, including after restart. A one-time import stops previous tracking.');
        say(scan.limits);
        if(scan.truncated)say('Coverage Directory listing reached its limit.');
        for(const [i,path] of (scan.files as string[]).entries())say(i+1,path);
        say('Use /context-map scan-confirm FILE_NUMBER... to import the selected paths.');
        return;
      }
      if(action==='stop-tracking'){
        if(!source.tracking||tail!=='confirm')throw Error('Review active sources, then use /context-map stop-tracking N confirm.');
        await call('context.trackStop',{...inputs,trackingId:source.tracking.id});
        return showSources();
      }
      if(action==='import'){
        const {fileIds}=decode('{"fileIds":'+tail+'}');
        if(!Array.isArray(fileIds)||!fileIds.length)throw Error('Choose explicit snapshot IDs from /proposal-files.');
        const result=await call('context.import',{...inputs,fileIds});
        if(result.recovered)say('Recovered the committed snapshot import.');
        else say('Snapshot',result.source.revision,'·',result.stats.parsed,'parsed ·',result.stats.reused,'reused');
        return showSources();
      }
      if(tail!=='confirm')throw Error('Confirm removal with /context-map remove N confirm.');
      await call('context.remove',inputs);
      nodes=[];
      selected=graphCursor=undefined;
      return showSources();
    }
    throw Error('Use /context-map, /context-map add KIND NAME, /context-map scan N, /context-map import N ["FILE_ID"], or /context-map remove N confirm.');
  }

  async function showGraph(request:Data){
    const result=await call('graph.neighbors',request);
    mapGeneration=result.generation;
    graphRequest={...request,generation:result.generation};
    delete graphRequest.cursor;
    nodes=result.nodes;
    graphCursor=result.cursor??undefined;
    say(selected?'Neighbors of '+selected.name:'Project map','· generation',mapGeneration);
    for(const [i,node] of nodes.entries())say(i+1,node.kind,node.name,'·',node.id);
    const names=new Map(nodes.map(node=>[node.id,node.name]));
    if(selected)names.set(selected.id,selected.name);
    for(const edge of result.edges??[])say(names.get(edge.from)??edge.from,'→',names.get(edge.to)??edge.to,'·',edge.kind,edge.certainty);
    if(!nodes.length)say('No mapped neighbors in this view.');
    if(nodes.length)say('Use /graph N to inspect a node.');
    if(graphCursor)say('Use /graph next for more nodes.');
  }
  async function graphCommand(arg:string){
    if(!arg){
      selected=undefined;
      return showGraph({});
    }
    if(arg==='next'){
      if(!graphCursor)throw Error('There is no next map page.');
      return showGraph({...graphRequest,cursor:graphCursor});
    }
    const node=itemAt(nodes,arg,'a node number');
    const detail=await call('graph.detail',{nodeId:node.id,generation:mapGeneration});
    selected=detail.node;
    say(detail.node.kind,detail.node.name,detail.node.environment??'',detail.node.version??'');
    for(const cite of detail.evidence??[])say('Source',cite.path??cite.sourceId,cite.line?'· line '+cite.line:'',
      cite.revision?'· revision '+cite.revision:'',cite.excerpt??'');
    await showGraph({nodeId:node.id,generation:detail.generation});
    say('Use /impact to trace service relationships for this selection.');
  }
  async function impactCommand(arg:string){
    if(!selected)throw Error('Choose a node with /graph and /graph N.');
    const [depth,direction]=word(arg);
    if(depth&&!/^[1-3]$/.test(depth)||direction&&!['incoming','outgoing','both'].includes(direction))
      throw Error('Use /impact [1–3] [incoming|outgoing|both].');
    const result=await call('impact.preview',{nodeId:selected.id,generation:mapGeneration,
      depth:depth?Number(depth):1,direction:direction||'both'});
    say('Impact for',result.node.name,'·',result.coverage.reason);
    for(const path of result.paths){
      say(path.service.name+(path.environment?' · '+path.environment:''),'·',path.classification,'·',path.direction,'·',path.hops,'hop(s)');
      for(const step of path.transitions){
        const [from,to]=step.edge.from===step.from.id?[step.from,step.to]:[step.to,step.from];
        say(from.name,'→',to.name,'·',step.edge.kind,step.edge.certainty,'·',step.flow+(step.environment?' · '+step.environment:''));
        for(const cite of step.evidence??[])say('Source',cite.path??cite.sourceId,cite.line?'· line '+cite.line:'',
          cite.revision?'· revision '+cite.revision:'');
      }
    }
    if(!result.paths.length)say('No supporting service path in this view.');
    for(const item of result.coverage.sourceGaps??[])say('Coverage',item.gap);
    if(result.coverage.truncated)say('The impact traversal reached its limit.');
    if(result.cursor)say('Additional paths are available via /adaptive impact.preview with the returned cursor.');
    if(result.cursor)say(result.cursor);
  }

  function showResearch(result:Data){
    say(result.status,'·',result.reason);
    if(result.checked?.length)say('Checked',result.checked.join(', '));
    if(result.answer?.kind==='passage'&&result.results?.length)say('Saved excerpt · From evidence',result.answer.citations.join(', '),'·',result.answer.text);
    if(result.answer?.kind==='abstain')say('No supported answer yet.');
    for(const [index,match] of (result.results??[]).entries())say(index+1,match.projectName,'·',match.title,'·',match.tier,
      ...(match.tier==='context'&&match.sourceRef?['·',visible(match.sourceLabel),'· #'+match.sourceRef]:[]),
      match.revision?'· revision '+match.revision:'',match.line?'· line '+match.line:'',
      ...(match.tier==='knowledge'?[match.heading,match.scope,match.group,match.purpose,match.state].filter(Boolean).map(visible):[]),
      match.excerpt??'');
    if(result.knowledgeValidUntil)say('Recheck the private library by',new Date(result.knowledgeValidUntil).toISOString());
    if(result.truncated)say('Additional results may exist beyond the search limit.');
  }
  async function researchChat(arg:string,reviewed?:ResearchReview){
    const turn=researchTurn,atProject=project(),epoch=reviewEpoch;
    const answering=arg==='answer'||arg==='answer confirm';
    const basis=answering?turn?.answerBasis:turn?.reviewBasis;
    if(!turn||!basis||turn.projectId&&turn.projectId!==atProject)
      throw Error(answering?'Start a new eligible search with /research QUESTION and a connected Chat model.':
        'Start a new eligible search with /research QUESTION and a local Chat model.');
    const current=()=>{
      if(epoch!==reviewEpoch||turn!==researchTurn||atProject!==project())
        throw Error('The research context changed. Review the current evidence again.');
    };
    if(arg==='review'||arg==='answer'){
      const preview=await call('research.review',{turnId:turn.id,...(answering&&{purpose:'answer'})},turn.projectId);
      current();
      const validText=(x:unknown)=>typeof x==='string'&&x.isWellFormed()&&!!x.trim();
      const {previewId,previewDigest,destination,model,fallback,question,passages,purpose}=preview;
      const ordinals=new Set<number>();
      if(preview.version!==1||![previewId,previewDigest,destination,model,question].every(validText)||
        (answering?purpose!=='answer'||!validChatRoute(preview)||fallback!==undefined&&!validChatRoute(fallback):
          purpose!==undefined&&purpose!=='select'||fallback!==undefined)||
        !Array.isArray(passages)||passages.length!==basis.length)throw Error('The evidence preview is unavailable.');
      for(const [index,row] of passages.entries()){
        if(!isRecord(row)||row.ordinal!==index+1||!validText(row.text)||basis[index]!==digest([question,row.text]))
          throw Error('The evidence preview is invalid.');
        ordinals.add(row.ordinal);
      }
      say(answering?'Review Chat answer request · nothing sent yet':'Experimental evidence selection · nothing sent yet');
      say('Destination',visible(destination),'· Chat model',visible(model+pinLabel(preview.pin)));
      if(fallback)say('If unavailable, the same request may go to',visible(fallback.destination),'· Fallback model',visible(fallback.model+pinLabel(fallback.pin)));
      say('Question',visible(question));
      for(const row of passages)say('Passage',row.ordinal,visible(row.text));
      say('Use /research '+(answering?'answer':'select')+' confirm to send this question and these passages once. Any other command cancels.');
      researchReview={turn,project:atProject,previewId,previewDigest,ordinals,passages:passages.map(row=>row.text),answering,model,fallbackModel:fallback?.model};
      return;
    }
    if(arg!==(answering?'answer confirm':'select confirm')||!reviewed||reviewed.answering!==answering||
      reviewed.turn!==turn||reviewed.project!==atProject)
      throw Error(answering?'Use /research answer first, then /research answer confirm.':
        'Use /research review first, then /research select confirm.');
    // Consume consent before sending, even if the response is lost.
    delete turn.reviewBasis;
    delete turn.answerBasis;
    const {previewId,previewDigest,ordinals}=reviewed;
    let result:Data;
    try{
      result=await call(answering?'research.answer':'research.select',{turnId:turn.id,previewId,previewDigest},turn.projectId);
    }catch(error){
      if(!answering)throw error;
      throw Object.assign(Error('Could not verify the Chat answer. The request may have been sent. Search again before retrying.'),
        {code:(error as Data)?.code});
    }
    current();
    const selected=result.ordinals;
    if(result.version!==1||!Array.isArray(selected)||selected.length>3||selected.some(n=>!ordinals.has(n))||
      new Set(selected).size!==selected.length)throw Error('Chat returned invalid citations.');
    if(answering){
      const {model,text,usedFallback,quotes}=result;
      if(!Array.isArray(quotes)||quotes.length!==selected.length||
        quotes.some((quote,i)=>typeof quote!=='string'||!quote.trim()||!reviewed.passages[selected[i]-1].includes(quote)))
        throw Error('The cited text differs from the reviewed passages.');
      if((usedFallback!==undefined&&typeof usedFallback!=='boolean')||typeof model!=='string'||
        model!==(usedFallback?reviewed.fallbackModel:reviewed.model)||typeof text!=='string'||
        (selected.length?!text.trim():text!==''))throw Error('Chat returned an invalid answer.');
      say('Chat synthesis ·',usedFallback?'Fallback assignment':'Chat assignment',visible(model),'· No actions were taken.');
      if(!selected.length){say('Chat could not support an answer from these passages.');return}
      say(visible(text));
      for(const [i,quote] of quotes.entries())say('Evidence',selected[i],visible(quote));
      say('Verify the cited passages and revisions · Evidence',selected.join(', '));
      return;
    }
    if(!selected.length){say('Local Chat abstained. No passages selected.');return}
    say('Experimental shortlist · verify each passage before drawing a conclusion.');
    for(const n of selected)say('+','Suggested passage',n);
  }
  async function browseResearch(action:string,rest:string,prior?:ResearchCatalog){
    const turn=researchTurn,atProject=project(),epoch=reviewEpoch;
    if(!turn?.id||!turn.canBrowseResources||turn.projectId&&turn.projectId!==atProject)
      throw Error('Start with an eligible private question using /research QUESTION.');
    const discover=action==='discover',read=action==='resource';
    const current=()=>!prior||prior.turn===turn&&prior.project===atProject&&prior.expiresAt>Date.now();
    if((discover||read)&&(!prior||!current()))
      throw Error('Review the endpoints with /research sources first. Any intervening command cancels the review.');
    if(discover&&(rest!=='confirm'||!prior?.connectorToken))throw Error('Use /research sources and then /research discover confirm.');
    const selection=read&&/^([1-9]\d*) confirm$/.exec(rest);
    const item=selection&&prior?.resources?.[Number(selection[1])-1];
    if(read&&!item)throw Error('Review the catalog and select a listed resource with /research resource N confirm.');
    const filter=action==='sources'?rest.trim()||undefined:prior?.filter;
    if(filter&&(filter.length>96||!/^[\p{L}\p{N} ._-]+$/u.test(filter)||!/[\p{L}\p{N}]/u.test(filter)))
      throw Error('Use up to 96 characters with at least one letter or number. Spaces, dots, hyphens and underscores are allowed.');
    const controller=resourceRequest=new AbortController();
    let result:Data;
    try{
      result=await call(read?'research.resourceRead':'research.resources',{turnId:turn.id,...(filter&&{resourceFilter:filter}),
        ...(discover&&{connectorToken:prior!.connectorToken}),...(item&&{resourceToken:item.resourceToken}),
        ...(item&&item.readMethod&&{readMethod:item.readMethod})},turn.projectId,controller.signal);
    }finally{if(resourceRequest===controller)resourceRequest=undefined}
    const {expiresAt,sources,resources,omittedResources,connectorToken}=result;
    if(controller.signal.aborted||epoch!==reviewEpoch||turn!==researchTurn||project()!==atProject||
      result.version!==1||result.turnId!==turn.id||!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now()||
      expiresAt>8640000000000000||(discover||read)&&!current())
      throw Error('The research turn or source review changed. Start again with /research sources.');
    const origin=(entry:Data)=>[entry.source,entry.endpoint,entry.protocol];
    const token=(value:unknown)=>typeof value==='string'&&!!value.trim();
    if(item){
      const {status,observedAt,stamp,passages,limited}=result;
      if(!['source','endpoint','protocol','name','mimeType','readMethod'].every(key=>result[key]===item[key])||
        !Number.isSafeInteger(observedAt)||observedAt<1||observedAt>expiresAt||typeof stamp!=='string'||!/^[0-9a-f]{64}$/.test(stamp)||
        status==='limited'&&!limited||status==='no_match'&&limited||
        !['matched','no_match','limited'].includes(status)||typeof limited!=='boolean'||!Array.isArray(passages)||
        passages.length>5||(status==='matched')!==!!passages.length||passages.some(p=>!Number.isSafeInteger(p?.line)||p.line<1||
          !Number.isSafeInteger(p.endLine)||p.endLine<p.line||!token(p.text)||p.text.length>320))
        throw Error('The resource response could not be matched to the selection. Review the sources again.');
      say('One read consumed · Unverified source text',visible(item.name),item.mimeType,'·',resourceMethod(item));
      say('Source',...origin(item).map(visible),'· observed',new Date(observedAt).toISOString(),'· stamp',stamp);
      say('These excerpts stay out of saved work and Chat. Terminal scrollback may retain printed text.');
      if(status==='no_match')say('No matching passage in this resource.');
      if(limited)say('Coverage limited. Some text could not be shown.');
      for(const p of passages)say(p.line===p.endLine?'Line '+p.line:'Lines '+p.line+'–'+p.endLine,visible(p.text));
      say('Use /research sources to review a new request.');
      return;
    }
    if(!Array.isArray(sources)||!sources.length||sources.length>8||new Set(sources.map(row=>row?.source)).size!==sources.length||
      sources.some(row=>!token(row?.source)||!['current','legacy'].includes(row.protocol)||
        !/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}\/mcp$/.test(row.endpoint))||!discover&&(!token(connectorToken)||resources)||
      discover&&(digest(sources.map(origin))!==digest(prior!.sources.map(origin))||!Array.isArray(resources)||
        resources.length>32||!Number.isSafeInteger(omittedResources)||omittedResources<0||
        resources.some(row=>!token(row?.name)||!token(row.resourceToken)||!['text/plain','text/markdown','application/json'].includes(row.mimeType)||
          !sources.some(entry=>digest(origin(row))===digest(origin(entry))))||
        new Set(resources.map(row=>row.resourceToken)).size!==resources.length||
        new Set(resources.map(row=>digest([row.source,row.name]))).size!==resources.length))
      throw Error('Could not verify the configured catalog. Review the endpoints again with /research sources.');
    const review={turn,project:atProject,filter,expiresAt,sources};
    if(!discover){
      say('Review configured endpoints · Your question and filter stay on this device.');
      for(const source of sources)say('Source',...origin(source).map(visible));
      say('Allow listing names and metadata once. No resource content or tool execution.');
      say('/research discover confirm ·',validUntil(expiresAt),'· Any other command cancels.');
      researchCatalog={...review,connectorToken};
      return;
    }
    if(!resources.length)say('No matching text resources. Try another filter with /research sources FILTER.');
    for(const [i,row] of resources.entries())say(i+1,visible(row.name),row.mimeType,'·',...origin(row).map(visible),'·',resourceMethod(row));
    if(omittedResources)say(omittedResources,'additional resources omitted. Narrow the filter with /research sources FILTER.');
    if(!resources.length)return;
    say('Rig rechecks the catalog and uses the listed method once for your selected record. Treat the resulting text as untrusted.');
    say('/research resource N confirm ·',validUntil(expiresAt),'· Any other command cancels.');
    researchCatalog={...review,resources};
  }
  async function inspectDirect(rest:string,prior?:ResearchDirect){
    const turn=researchTurn,at=project(),epoch=reviewEpoch;
    if(!turn?.id||!turn.canReadDirect||turn.projectId&&turn.projectId!==at)
      throw Error('Start with an eligible question in private Research.');
    const confirm=rest==='confirm';
    if(confirm&&(!prior||prior.turn!==turn||prior.project!==at||prior.expiresAt<=Date.now()))
      throw Error('Review the direct read again. Confirmation must be the next command.');
    let target:DirectTarget;
    if(confirm)target=prior!.target;
    else if(rest.startsWith('use ')){
      const [,alias,number,...extra]=rest.trim().split(/\s+/);
      const source=turn.directSources?.find(item=>item.id===alias);
      if(extra.length||!source||!number&&!source.number||number!==undefined&&!/^[1-9]\d{0,15}$/.test(number))
        throw Error('Choose one displayed source and an exact number with /research direct use ALIAS NUMBER.');
      target=directSourceTarget(source,number?Number(number):source.number!);
    }else{
      const args=rest.trim().split(/\s+/);
      const [provider,port,project,number,tenant]=args;
      if(args.length!==(['jira_issue','confluence_page'].includes(provider)?5:4)||!/^\d{4,5}$/.test(port)||!(/^[1-9]\d{0,15}$/.test(number)))
        throw Error('Use /research direct PROVIDER PORT PROJECT NUMBER [TENANT]. Choose github_issue or github_pull with owner/repo, gitlab_issue with project ID, jira_issue with project key and tenant slug, or confluence_page with numeric space and page IDs and tenant slug.');
      target=directTarget({provider,port:Number(port),project,number:Number(number),...(tenant&&{tenant})});
    }
    const endpoint=directEndpoint(target),controller=resourceRequest=new AbortController();
    let result:Data;
    try{
      result=await call(confirm?'research.directRead':'research.directReview',
        {turnId:turn.id,...(confirm?{directToken:prior!.token}:{target})},turn.projectId,controller.signal);
    }finally{if(resourceRequest===controller)resourceRequest=undefined}
    const {expiresAt,directToken,observedAt,recordId,updatedAt,stamp,status,limited,passages}=result;
    if(controller.signal.aborted||epoch!==reviewEpoch||turn!==researchTurn||project()!==at||result.version!==1||
      result.turnId!==turn.id||!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now()||expiresAt>Date.now()+60_000||
      result.endpoint!==endpoint||digest(directTarget(result.target))!==digest(target)||
      confirm&&expiresAt!==prior!.expiresAt)
      throw Error('The selected question, relay or permission changed. Review the record again.');
    const page=target.provider==='confluence_page';
    if(!confirm){
      if(typeof directToken!=='string'||!/^[a-f0-9-]{36}$/.test(directToken)||result.recordState!==undefined||
        result.pageVersion!==undefined||result.passages!==undefined||
        JSON.stringify(result.fields)!==JSON.stringify(directReviewFields(target)))throw Error('Cannot verify this review.');
      directReview={turn,project:at,target,expiresAt,token:directToken};
      say('One local relay request · GET',endpoint,...(target.tenant?[page?'· Confluence tenant':'· Jira tenant',target.tenant]:[]));
      if(page){
        say('Synthetic Rig relay only · space',target.project,'· page',target.number);
        say('Confirm only a public sample page you may read. A paired relay can check the linked assignment before and after fetching the page. Rig searches the title and plain text and shows the supplied page status and version.');
      }else say('Only confirm a relay you control and a record you may read. Rig searches the title and description, and shows the reported status separately.');
      say('Your question stays local. A paired relay receives its session authorization. No remote search or writes. Terminal scrollback may retain printed passages.');
      say('/research direct confirm ·',validUntil(expiresAt),'· Any other command cancels.');
      return;
    }
    const states={github_issue:['open','closed'],github_pull:['open','closed','merged'],gitlab_issue:['opened','closed'],
      jira_issue:['to_do','in_progress','done'],confluence_page:['current']}[target.provider];
    const blocked=['older','conflict','replaced'].includes(result.drift);
    if(result.recordState!==undefined&&(!states.includes(result.recordState)||blocked)||
      page&&recordId!==String(target.number)||
      (page&&!blocked?result.recordState!=='current'||!Number.isSafeInteger(result.pageVersion)||result.pageVersion<1:
        result.pageVersion!==undefined)||
      !['first','unchanged','updated','older','conflict','replaced'].includes(result.drift)||
      typeof result.changeNote!=='string'||!result.changeNote||result.changeNote.length>160||
      blocked&&status!=='limited'||
      directToken!==undefined||typeof updatedAt!=='string'||!Number.isFinite(Date.parse(updatedAt))||
      typeof recordId!=='string'||!/^[1-9]\d{0,15}$/.test(recordId)||typeof stamp!=='string'||!/^[0-9a-f]{64}$/.test(stamp)||
      !Number.isSafeInteger(observedAt)||observedAt<expiresAt-60_000||observedAt>=expiresAt||
      page&&(!updatedAt.endsWith('Z')||!(Date.parse(updatedAt)>0)||incidentInstant(updatedAt).ns>millisecondsToNs(observedAt))||
      !Array.isArray(passages)||passages.length>5||typeof limited!=='boolean'||
      status!==(passages.length?'matched':limited?'limited':'no_match')||
      passages.some(p=>!Number.isSafeInteger(p?.line)||p.line<1||!Number.isSafeInteger(p.endLine)||p.endLine<p.line||
        typeof p.text!=='string'||!p.text.trim()||p.text.length>320))
      throw Error('The relay returned an unexpected result. Review the record again.');
    say('Supplied by a local relay ·',endpoint,'· record',recordId,'· reported update',visible(updatedAt));
    say('Retrieved',new Date(observedAt).toISOString(),'· stamp',stamp);
    say(visible(result.changeNote));
    if(page&&!blocked)say('Synthetic page · reported version',result.pageVersion,'· reported status current · freshness unverified.');
    else if(result.recordState)say('Reported state ·',result.recordState.replaceAll('_',' '),'· Verify the outcome separately.');
    say('Unverified excerpts · Rig does not save them or send them to Chat.');
    if(status==='no_match')say('No matching passage in this record.');
    if(limited)say('Limited coverage. Some text was withheld.');
    for(const p of passages)say(p.line===p.endLine?'Line '+p.line:'Lines '+p.line+'–'+p.endLine,visible(p.text));
  }
  async function researchCommand(arg:string,reviewed?:ResearchReview,catalog?:ResearchCatalog,direct?:ResearchDirect){
    if(!arg)throw Error('Use /research QUESTION, /research follow QUESTION, /research widen or /research stop.');
    const [action,rest]=word(arg);
    if(action==='dismiss'){say('Source review dismissed.');return}
    if(action==='direct')return inspectDirect(rest,direct);
    if(['sources','discover','resource'].includes(action))return browseResearch(action,rest,catalog);
    if(arg==='review'||action==='select'||arg==='answer'||arg==='answer confirm')return researchChat(arg,reviewed);
    if(action==='compare'){
      const [dataset,question]=word(rest);
      if(!['relay','work','media'].includes(dataset)||!question)throw Error('Use /research compare relay|work|media QUESTION.');
      researchTurn=undefined;
      return showResearch(await call('research.compare',{dataset,question}));
    }
    const continuing=['follow','widen','stop'].includes(action);
    if(continuing&&!researchTurn)throw Error('Start with /research QUESTION.');
    if((action==='follow'&&!rest)||(['widen','stop'].includes(action)&&rest))
      throw Error('Use /research follow QUESTION, /research widen or /research stop.');
    const scope=continuing?researchTurn?.projectId:action==='project'?project():undefined;
    if(action==='project'&&!scope)throw Error('Open a project first, or use /research QUESTION to search permitted projects.');
    if(action==='stop'){
      const turnId=researchTurn!.id;
      researchTurn=undefined;
      await call('research.stop',{turnId},scope);
      say('Research session ended.');
      return;
    }
    const input=continuing?{turnId:researchTurn!.id,...(action==='follow'&&{question:rest})}
      :{question:['private','project'].includes(action)?rest:arg,...(action==='private'&&{mode:'private'})};
    if('question' in input&&!input.question)throw Error('Enter a research question.');
    const operation=continuing?action==='widen'?'research.widen':'research.ask':'research.open';
    researchTurn=undefined;
    const epoch=reviewEpoch;
    const result=await call(operation,input,scope);
    if(epoch!==reviewEpoch||scope&&project()!==scope)throw Error('The research context changed. Start a new search.');
    researchTurn={id:result.turnId,projectId:scope,canBrowseResources:result.canBrowseResources===true,canReadDirect:result.canReadDirect===true,
      directSources:result.canReadDirect===true?result.directSources:undefined};
    // Verify the question and each numbered excerpt without caching either.
    if(!continuing&&result.canReview===true&&result.results?.length&&'question' in input)
      researchTurn.reviewBasis=result.results.map((hit:Data)=>digest([input.question,hit.excerpt]));
    if(result.canAnswer===true&&result.results?.length&&typeof result.modelQuestion==='string'&&result.modelQuestion.trim()){
      if('question' in input&&input.question&&result.modelQuestion!==input.question){
        say('Original question',visible(input.question));
        say('Resolved question for Chat',visible(result.modelQuestion));
      }
      researchTurn.answerBasis=result.results.map((hit:Data)=>digest([result.modelQuestion,hit.excerpt]));
      say('Answer with Chat · /research answer previews the question, passages and destination before sending.');
    }
    showResearch(result);
    if(researchTurn.directSources?.length){
      say('Saved sources · ranked locally for this question. Select one to review with /research direct use ALIAS NUMBER.');
      for(const row of researchTurn.directSources){
        say(visible(row.id),'·',visible(row.provider),visible(row.project),...(row.tenant?[visible(row.tenant)]:[]),
          '·',visible(row.reason),...(row.number?['Try /research direct use',visible(row.id),row.number]:[]));
      }
    }
    if(researchTurn.canReadDirect)say('Optional · /research direct PROVIDER PORT PROJECT NUMBER [TENANT] reviews one ticket, pull request or synthetic Confluence page through a local relay.');
    if(researchTurn.canBrowseResources)say('Optional · /research sources [FILTER] reviews configured endpoints before listing names.');
    if(researchTurn.reviewBasis)say('Optional · /research review previews a request for the local Chat model to suggest relevant passages.');
    say(result.canWiden?'Use /research follow QUESTION or /research widen.':'Use /research follow QUESTION or /research stop.');
  }
  function presentChange(selection:ChangeSelection,preview:Data,manual?:Data[]){
    if(changeSet!==selection||preview.version!==1||preview.basis!==selection.input.basis||!preview.previewDigest||
      !Array.isArray(preview.files)||preview.files.length!==selection.fileIds.size||new Set(preview.files.map(f=>f.fileId)).size!==selection.fileIds.size||
      preview.files.some(f=>!selection.fileIds.has(f.fileId)||typeof f.text!=='string'||manual&&!manual.some(e=>e.fileId===f.fileId&&e.text===f.text)))
      throw Error('The returned preview differs from the selected files. Open the selection again.');
    say('Compare each diff with the requirement. Static checks do not test behavior.');
    if(selection.requirement)for(const line of selection.requirement.split('\n'))say(line);
    if(selection.input.instruction)say('Request',selection.input.instruction);
    for(const file of preview.files){
      say('Draft change',file.kind,file.name,'·',file.fileId);
      if(file.diff)for(const line of file.diff.split('\n'))say(line);
      else if(file.designRefresh||file.requirementRefresh){
        const what=file.designRefresh&&file.requirementRefresh?'design and requirement links':file.designRefresh?'design link':'requirement link';
        say('Saving refreshes the '+what+' and advances this draft revision without changing the text.');
      }
      else say('Unchanged');
      say('Static checks',file.checks.status,'·',file.checks.summary);
      for(const issue of file.checks.issues)say(issue);
    }
    const check=preview.typeCheck;
    selection.repairKey=check?.repair?.key;
    if(check){
      say(check.compiler,'·',check.status,'·',check.summary);
      if(check.status!=='unavailable')say('Errors before',check.baselineCount,'· Proposed',check.candidateCount);
      say('Type checked',check.typedFiles,'· Parsing only',check.syntaxOnlyFiles,'· Missing references',check.missingDependencies,
        '· Removed references',check.droppedDependencies);
      say('Selected files only. No project configuration, external dependencies or project code execution.');
      for(const row of check.findings)say(row.status,'TS'+row.code,visible(row.name),row.line+':'+row.column,visible(row.message));
      if(check.truncated)say('Showing the first 24 findings.');
      if(selection.repairKey)say('Use /delivery change-repair to review a one-time Code request based on these errors.');
    }
    if(preview.files.some((file:Data)=>(file.diff||file.designRefresh||file.requirementRefresh)&&file.checks.issues.length)){
      say('Resolve the reported issues and use /delivery change-preview to review the revisions.');
      return;
    }
    const edits=preview.files.map(({fileId,text}:Data)=>({fileId,text}));
    changeReview={...selection.input,edits,previewDigest:preview.previewDigest};
    say('Use /delivery change-save confirm to save the reviewed changes as private drafts.');
  }
  async function codeRoute(current:()=>void,reviewed?:{revision:string;destination:string}){
    if(!modelCall)throw Error('Connect a coding model in Settings.');
    const result=await modelCall('status');
    current();
    if(result?.code!==true||typeof result.codeDestination!=='string'||!result.codeDestination||typeof result.revision!=='string'||!result.revision)
      throw Error('Connect a coding model in Settings.');
    if(reviewed&&(reviewed.revision!==result.revision||reviewed.destination!==result.codeDestination))
      throw Error('The coding destination changed. Review the request again.');
    return {revision:result.revision as string,destination:result.codeDestination as string};
  }
  async function changeModel(action:string,body:string){
    const reviewed=modelReview;
    modelReview=undefined;
    changeReview=tapReview=undefined;
    const selection=changeSet,projectId=project(),epoch=modelEpoch;
    if(!selection||!projectId||!modelCall)throw Error('Open a private task and select its files using /delivery change-open.');
    const sending=action==='change-send';
    if(sending&&(body!=='confirm'||!reviewed||reviewed.selection!==selection||reviewed.epoch!==epoch||reviewed.projectId!==projectId))
      throw Error('Review the request with /delivery change-model before using /delivery change-send confirm.');
    if(!sending&&body)throw Error('Use /delivery change-model to review the selected request.');
    const current=()=>{
      if(changeSet!==selection||project()!==projectId||modelEpoch!==epoch)throw Error('The selection changed. Review the model request again.');
    };
    const repairKey=sending?reviewed?.repairKey:action==='change-repair'?selection.repairKey:undefined;
    if(action==='change-repair'&&!repairKey)throw Error('Preview a change with an eligible TypeScript error first.');
    const {basis,...openFields}=selection.input;
    if(repairKey)openFields.repairKey=repairKey;
    const {revision,destination}=await codeRoute(current,reviewed);
    // Issue the one-use key only for the visible review. Confirmation
    // reopens the same inputs without minting a replacement approval.
    const opened=await call('delivery.changeOpen',sending?openFields:{...openFields,routeRevision:revision});
    current();
    if(opened.basis!==basis)throw Error('The selected files changed. Reopen the selection to review the latest revisions.');
    const request=changeRequest(opened.modelRequest);
    if(!!openFields.focus!==(request.format==='regions-v1')||digest(openFields.focus??null)!==digest(opened.focus??null))
      throw Error('The selection changed. Choose line ranges again.');
    if(!sending){
      const {sendKey}=opened;
      if(typeof sendKey!=='string'||!sendKey)throw Error('The coding request is unavailable. Review the selection again.');
      say('Coding model',visible(destination),'· request format',request.format);
      say('Instruction',visible(request.text));
      say('Context',visible(request.context));
      say('Use /delivery change-send confirm to send these exact fields or /delivery cancel-preview to discard.');
      modelReview={selection,epoch,projectId,request,revision,destination,sendKey,repairKey};
      return;
    }
    if(request.format!==reviewed!.request.format||request.text!==reviewed!.request.text||request.context!==reviewed!.request.context)
      throw Error('The model request changed. Review the request again.');
    selection.repairKey=undefined;
    const controller=modelSend=new AbortController();
    try{
      const preview=await call('delivery.changeSuggest',{...selection.input,routeRevision:revision,
        sendKey:reviewed!.sendKey,...(repairKey&&{repairKey})},undefined,controller.signal);
      current();
      await codeRoute(current,reviewed);
      current();
      if(preview.usedFallback===true)say('The configured Code fallback supplied this proposal.');
      presentChange(selection,preview);
    }finally{
      if(modelSend===controller)modelSend=undefined;
    }
  }

  async function inspectDesign(action:string,body:string){
    const heads=designHeads;
    clearDeliveryPreparation();
    if(action==='designs'){
      if(body)throw Error('Use /delivery designs to see the saved documents in this task.');
      const result=await call('delivery.designList');
      designHeads=result.documents;
      for(const [i,row] of designHeads.entries())say(i+1,visible(row.title),'· revision',row.revision);
      if(result.truncated)say('Showing the 25 most recent eligible documents.');
      say(designHeads.length?'Use /delivery design N to inspect passages and discussions.':'No current saved designs in this task.');
      return;
    }
    const {documentId,revision}=itemAt(heads,body,'a design number');
    const result=await call('delivery.designRead',{documentId,documentRevision:revision});
    if(result.documentId!==documentId||result.revision!==revision)throw Error('Reopen the design list.');
    designHeads=heads;
    selectedDesign=result;
    say('Saved design',visible(result.title),'· revision',result.revision);
    let n=0;
    for(const [i,section] of result.sections.entries()){
      say('Section',i+1,section.kind,visible(section.text));
      for(const thread of section.threads){
        say('Discussion',++n,'· revision',thread.revision,visible(thread.quote));
        for(const message of thread.messages)say(visible(message));
      }
    }
    if(result.omittedBlocks||result.omittedThreads)say('Omitted blocks',result.omittedBlocks,'· omitted discussions',result.omittedThreads);
    say('Select 1–8 sections and up to 4 whole discussions within them. Example · /delivery change-open {"fileIds":["FILE_ID"],"sections":[1],"discussions":[1]}');
  }
  function selectedPassages(sections:unknown,discussions:unknown=[]){
    if(!selectedDesign)throw Error('Use /delivery designs and /delivery design N to inspect saved passages first.');
    const {documentId,revision,sections:blocks}=selectedDesign;
    function pick(numbers:unknown,rows:Data[],label:string){
      if(!Array.isArray(numbers)||!numbers.every(Number.isSafeInteger)||new Set(numbers).size!==numbers.length)
        throw Error('Select each '+label+' number once.');
      return numbers.map(n=>itemAt(rows,String(n),'a '+label+' number'));
    }
    const blockIds=pick(sections,blocks,'section').map(row=>row.id);
    const entries=blocks.flatMap((row:Data)=>row.threads.map((t:Data)=>({...t,blockId:row.id})));
    const threads=pick(discussions,entries,'discussion').map(({threadId,revision,blockId})=>{
      if(!blockIds.includes(blockId))throw Error('Include the section for each selected discussion.');
      return {threadId,revision};
    });
    return {version:1,documentId,revision,blockIds,threads};
  }

  async function fileChangeCommand(action:string,body:string){
    if(body==='help'){
      say('Optional · /delivery designs then /delivery design N. Add "sections":[1] and optionally "discussions":[1] to change-open.');
      say('Choose one to six existing source, test or contract IDs from /proposal-files. For a requirement, choose a ticket or decision without a draft.');
      say('Delivery keeps the saved requirement link. To refresh it, select the current requirement and preview the affected drafts, even if the text is unchanged.');
      say('Use /delivery change-open {"fileIds":["FILE_ID"],"requirementFileId":"OPTIONAL_ID"}');
      say('For selected lines, include "focus":{"version":1,"ranges":[{"fileId":"FILE_ID","startLine":4,"endLine":7}]} with one inclusive range per file in order. Only those lines and explicit context go to Code.');
      say('Then /delivery change-preview {"edits":[{"fileId":"FILE_ID","text":"complete replacement text"}]}. Include every selected file once, including unchanged files.');
      say('Enter newlines inside JSON strings as \\n. To request a model proposal, include an instruction, design sections or requirementFileId when opening the files, then use /delivery change-model.');
      say('Review each diff and check, then /delivery change-save confirm. Use /delivery cancel-preview to discard this review.');
      return;
    }
    if(action==='change-model'||action==='change-repair'||action==='change-send')return changeModel(action,body);
    if(action==='change-open'){
      changeSet=changeReview=tapReview=undefined;
      const {sections,discussions,...fields}=decode(body);
      only(fields,'fileIds requirementFileId instruction focus');
      if(sections!==undefined||discussions!==undefined)fields.design=selectedPassages(sections,discussions);
      const {fileIds,requirementFileId}=fields;
      if(!Array.isArray(fileIds)||fileIds.length<1||fileIds.length>6||fileIds.some(id=>typeof id!=='string'||!id)||
        new Set(fileIds).size!==fileIds.length||requirementFileId!==undefined&&typeof requirementFileId!=='string')
        throw Error('Select one to six distinct IDs from /proposal-files and an optional requirementFileId.');
      if(!taskRevision)throw Error('Open a task in Studio first.');
      const epoch=modelEpoch,projectId=project();
      const input={...fields,expectedTaskRevision:await taskRevision()};
      if(epoch!==modelEpoch||projectId!==project())throw Error('The selection changed. Open the files again.');
      const opened=await call('delivery.changeOpen',input);
      if(epoch!==modelEpoch||projectId!==project())throw Error('The selection changed. Open the files again.');
      if(digest(opened.focus??null)!==digest(fields.focus??null))throw Error('Reopen and review the selected lines.');
      if(fields.design){
        if(!opened.design||opened.design.revision!==fields.design.revision||opened.design.selection.documentId!==fields.design.documentId)
          throw Error('The saved design changed. Choose the passages again.');
        say('Selected design',visible(opened.design.title),'· revision',opened.design.revision,visible(opened.design.text));
      }
      if(opened.requirement){
        say('Requirement',opened.requirement.name,'·',opened.requirement.fileId,'· revision',opened.requirement.revision,'· draft',opened.requirement.draftRevision);
        for(const line of opened.requirement.text.split('\n'))say(line);
      }
      for(const [index,file] of opened.files.entries()){
        const range=opened.focus?.ranges[index];
        if(range)say('Selected lines',range.startLine,'through',range.endLine,'· surrounding text must stay unchanged.');
        say(file.kind,file.name,'·',file.fileId,'· revision',file.revision,'· draft',file.draftRevision);
        for(const line of file.text.split('\n'))say(line);
      }
      changeSet={input:{...input,basis:opened.basis},fileIds:new Set(fileIds),requirement:[opened.requirement?.text,opened.design&&visible(opened.design.text)].filter(Boolean).join('\n')};
      say('Use /delivery change-preview {"edits":[{"fileId":"FILE_ID","text":"complete replacement text"}]}');
      if(opened.modelRequest)say('Use /delivery change-model to review a coding model request for these files.');
      return;
    }
    if(action==='change-preview'){
      changeReview=tapReview=undefined;
      if(!changeSet)throw Error('Select the private files with /delivery change-open first.');
      const fields=decode(body);
      only(fields,'edits');
      const {edits}=fields;
      if(!Array.isArray(edits)||edits.length!==changeSet.fileIds.size||edits.some(e=>!isRecord(e)||typeof e.text!=='string'||!changeSet!.fileIds.has(e.fileId))||
        new Set(edits.map(e=>e.fileId)).size!==edits.length)throw Error('Supply one complete replacement per selected file, including unchanged files.');
      edits.forEach(e=>only(e,'fileId text'));
      const selection=changeSet;
      selection.repairKey=undefined;
      return presentChange(selection,await call('delivery.changePreview',{...selection.input,edits}),edits);
    }
    if(body!=='confirm'||!changeReview)throw Error('Review the exact draft set with /delivery change-preview, then use /delivery change-save confirm.');
    const input=changeReview;
    clearDeliverySelection();
    const saved=await call('delivery.changeSave',input);
    say(saved.recovered?'Recovered the saved private draft set.':'Saved private draft set.');
    for(const file of saved.files??[])say(file.fileId,'· draft revision',file.revision);
    say('Use /proposal-files to inspect the current drafts or /deliveries to reopen a bundle.');
  }

  async function tapCommand(action:string,body:string){
    if(body==='help'){
      say('Open the delivery with /deliveries and /delivery N. Review its policy with /delivery manifest POLICY_JSON.');
      say('Use /delivery tap-preview {"selection":{"stage":"candidate","checkId":"unit","checkDigest":"CHECK_DEFINITION_DIGEST","observer":"engineer","receiptId":"run-1","observedAt":1700000000000},"raw":"COMPLETE TEST REPORT"}');
      say('Choose a test check and paste the matching report as a JSON string. Escape quotes and encode newlines as \\n.');
      say('Node accepts flat TAP v13 with plan and totals. Go accepts complete go test -json streams. Subtests and repeats count separately. Empty packages count as skipped.');
      say('For complete JUnit XML, include "format":"junit-xml" inside selection. Swift and JVM require this choice.');
      say('Python accepts full pytest-json-report output with every collected test and its stages. Expected failures and unexpected passes count as skipped.');
      say('Use the actual observation time in epoch milliseconds, the check definition digest, and output you already have. Optional diagnostic fields are fileId, line and message.');
      say('Optional policy, previousDeliveryId and evidenceFileIds select the retest basis. For repairs, include the original and subsequent report IDs together. Defaults use the saved repair and reviewed policy.');
      say('Review the receipt, then /delivery tap-save confirm to save it privately.');
      return;
    }
    if(!delivery)throw Error('Choose a delivery with /deliveries and /delivery N first.');
    if(action==='tap-preview'){
      tapReview=changeSet=changeReview=undefined;
      const fields=decode(body);
      only(fields,'selection raw policy evidenceFileIds previousDeliveryId');
      if(!isRecord(fields.selection)||typeof fields.raw!=='string')throw Error('Provide a test report and observer selection. See /delivery tap-preview help.');
      only(fields.selection,'stage checkId checkDigest observer receiptId observedAt diagnostic format');
      const policy=fields.policy??manifest?.policy??delivery.repair?.policy;
      if(!policy)throw Error('Supply a policy or review one with /delivery manifest POLICY_JSON.');
      const evidenceFileIds=fields.evidenceFileIds??delivery.repair?.evidenceFileIds;
      const previousDeliveryId=fields.previousDeliveryId??delivery.repair?.previousDeliveryId;
      if(!taskRevision)throw Error('Open a task in Studio first.');
      const input={deliveryId:delivery.deliveryId,expectedRevision:delivery.revision,expectedTaskRevision:await taskRevision(),
        policy,selection:fields.selection,raw:fields.raw,...(evidenceFileIds!==undefined&&{evidenceFileIds}),
        ...(previousDeliveryId!==undefined&&{previousDeliveryId})};
      const preview=await call('delivery.tapPreview',input);
      const {total,passed,failed,skipped,outcome}=preview.summary;
      say('Supplied test report',outcome,'·',total,'total ·',passed,'passed ·',failed,'failed ·',skipped,'skipped');
      if(previousDeliveryId)say('Previous delivery',previousDeliveryId);
      if(evidenceFileIds?.length)say('Included evidence',...evidenceFileIds);
      for(const line of JSON.stringify(preview.report,null,2).split('\n'))say(line);
      tapReview={...input,previewDigest:preview.previewDigest};
      say('Use /delivery tap-save confirm to save this receipt in your private project Files across tasks, or /delivery cancel-preview.');
      return;
    }
    if(body!=='confirm'||!tapReview)throw Error('Review the supplied test report with /delivery tap-preview, then use /delivery tap-save confirm.');
    const input=tapReview;
    tapReview=failureBasis=repair=undefined;
    const saved=await call('delivery.tapSave',input);
    say(saved.recovered?'Recovered the saved private check receipt.':'Saved private check receipt.',saved.fileId??'',saved.revision?'· revision '+saved.revision:'');
    say('Use /delivery assess with the applicable receipt IDs to review coverage.');
  }

  function presentRepair(fields:Data,edit:Data){
    if(!failureBasis||failureBasis.assessmentDigest!==fields.assessmentDigest||edit.version!==1||
      edit.assessmentDigest!==fields.assessmentDigest||edit.previousDeliveryId!==fields.deliveryId||
      edit.previousRevision!==fields.expectedRevision||edit.receiptId!==fields.receiptId||
      typeof edit.previewDigest!=='string'||!edit.previewDigest||typeof edit.diff!=='string'||!edit.diff||
      !Array.isArray(edit.checks?.issues)||typeof fields.text!=='string')
      throw Error('The repair differs from the assessed failure. Review the reports again.');
    say('Private repair ·',edit.name,'·',edit.checkId,'· line',edit.line);
    if(edit.snapshotName)say('Private snapshot → repository path',visible(edit.snapshotName),'→',visible(edit.name));
    for(const line of edit.diff.split('\n'))say(line);
    say(edit.checks.summary);
    for(const issue of edit.checks.issues)say(issue);
    if(!edit.checks.issues.length){
      repair={...fields,previewDigest:edit.previewDigest};
      say('Use /delivery save-repair confirm to save the draft and a new private delivery. A retest is required.');
    }
  }
  async function repairModel(action:string,body:string){
    const reviewed=repairReview,assessment=failureBasis,epoch=modelEpoch,projectId=project();
    repairReview=repair=undefined;
    const sending=action==='repair-send';
    if(sending&&(body!=='confirm'||!reviewed||reviewed.epoch!==epoch||reviewed.assessment!==assessment||reviewed.projectId!==projectId))
      throw Error('Review the request with /delivery repair-model RECEIPT_ID before using /delivery repair-send confirm.');
    if(!assessment||!projectId)throw Error('Assess a current candidate failure with a diagnostic first.');
    if(!sending&&!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(body))throw Error('Use /delivery repair-model RECEIPT_ID.');
    const input:Data=reviewed?.input??{...assessment,receiptId:body};
    const current=()=>{
      if(epoch!==modelEpoch||projectId!==project()||failureBasis!==assessment||delivery?.deliveryId!==input.deliveryId)
        throw Error('The selected failure changed. Assess the delivery again.');
    };
    const {revision,destination}=await codeRoute(current,reviewed);
    const {sendKey,...failure}=await call('delivery.repairPreview',sending?input:{...input,routeRevision:revision});
    current();
    const request=failure.modelRequest;
    if(failure.version!==1||failure.stage!=='candidate'||failure.receiptId!==input.receiptId||
      failure.previousDeliveryId!==input.deliveryId||failure.previousRevision!==input.expectedRevision||
      failure.assessmentDigest!==input.assessmentDigest||!isRecord(request)||typeof request.text!=='string'||!request.text||
      typeof request.context!=='string'||!request.context||request.context.length>6000)
      throw Error('A Code request is unavailable for this failure. Review a manual edit with /delivery repair.');
    only(request,'text context');
    const proof=digest(failure);
    if(!reviewed){
      if(typeof sendKey!=='string'||!sendKey)throw Error('Review the selected failure again.');
      say('Failed candidate',visible(failure.name),'·',failure.checkId,'· line',failure.line,'· receipt',visible(input.receiptId));
      if(failure.snapshotName)say('Private snapshot → repository path',visible(failure.snapshotName),'→',visible(failure.name));
      say('Coding model',visible(destination));
      say('Instruction',visible(request.text));
      say('Context',visible(request.context));
      say('Use /delivery repair-send confirm to send these exact fields or /delivery cancel-preview to discard.');
      repairReview={assessment,input,epoch,projectId,proof,revision,destination,sendKey};
      return;
    }
    if(proof!==reviewed.proof)throw Error('The failure or model request changed. Review the request again.');
    const controller=modelSend=new AbortController();
    try{
      const edit=await call('delivery.repairSuggest',{...input,routeRevision:revision,sendKey:reviewed.sendKey},undefined,controller.signal);
      current();
      await codeRoute(current,reviewed);
      current();
      if(edit.stage!=='candidate'||edit.fileId!==failure.fileId||edit.line!==failure.line||edit.checkId!==failure.checkId)
        throw Error('The proposed repair targets a different failure. Assess the delivery again.');
      if(edit.usedFallback===true)say('The configured Code fallback supplied this repair.');
      presentRepair({...input,text:edit.text},edit);
    }finally{
      if(modelSend===controller)modelSend=undefined;
    }
  }
  function printAttempts(rows:Data[]=[]){
    if(!rows.length)return;
    const inWindow=(row:Data)=>row.attemptWindow===undefined||row.attemptWindow==='within_window';
    say(rows.some(inWindow)?'Saved private runner checkpoints · /delivery runner-resume FILE_ID':'Saved private runner checkpoints');
    for(const entry of rows){
      say(entry.fileId,'·',visible(entry.attemptId),'epoch',entry.epoch,'·',entry.state,
        '·',entry.observations,'observations ·',entry.selectedReports,'reports ·',new Date(entry.requestedAt).toLocaleString());
      const counts=entry.reportedReceipts;
      if(counts)say('  Supplied receipts ·',counts.admissionDenied,'denials ·',counts.noEffectFinal,'final fences ·',
        counts.effectCommitted,'commitments ·',counts.runtime,'runtime observations');
      if(entry.checkpointDigest)say('  Checkpoint digest ·',visible(entry.checkpointDigest));
      if(!inWindow(entry))say('  History only.',entry.attemptWindow==='expired'?'The seven-day window for this request has closed.':
        entry.attemptWindow==='future'?'A request or observation is ahead of the clock. Check the timestamps.':
          'The request window is unavailable.','Inspect the saved inputs in project Files.');
    }
  }
  async function gitCheckout(record:Data,arg:string,review?:GitReview){
    const projectId=project(),epoch=reviewEpoch,{bundle,proof,deliveryId,revision}=record;
    const readback=arg.startsWith('readback'),mode=readback?'readback':'git';
    const open=arg===mode,verify=arg===mode+'-recheck confirm';
    if(!projectId||record.status!=='reviewed'||!proof?.current||!bundle?.files?.length||proof.bundleDigest!==bundle.bundleDigest)
      throw Error('Choose a current, privately reviewed delivery first.');
    if(!open&&(!review||review.projectId!==projectId||review.record!==record||review.expiresAt<=Date.now()||
      review.readback!==readback||!(verify?review.verifyId&&review.previewDigest:arg===mode+' confirm'&&review.consentId)))
      throw Error('Use /delivery git or /delivery readback and review the read scope. Each confirmation must be the next command.');
    const base={deliveryId,expectedRevision:revision,proofId:proof.proofId,selection:readback?'readback':'reviewed'};
    const result=verify?await call('delivery.checkoutVerify',{...base,readGit:true,previewDigest:review!.previewDigest,verifyId:review!.verifyId}):
      await call('delivery.checkoutPreview',open?base:{...base,readGit:true,consentId:review!.consentId});
    const {expiresAt,status}=result;
    if(projectId!==project()||delivery!==record||epoch!==reviewEpoch||!Number.isSafeInteger(expiresAt)||
      expiresAt<=Date.now()||!new Date(expiresAt).toJSON())
      throw Error('Git review changed or expired. Reopen the comparison.');
    function invite(next:GitReview){
      if(readback)say('Compare the selected files with the base and reviewed proposal. A match cannot establish who made the change.');
      say('Allow one local read of these files and modes, Git HEAD and refs, index, commit trees and selected blobs?');
      say('Root',visible(next.root));
      for(const path of next.paths)say('Path',visible(path));
      say('Other paths and filters are unchecked. No checkout writes or tests.',validUntil(next.expiresAt));
      say('Next command only ·','/delivery '+mode+(next.consentId?' confirm':'-recheck confirm'),'or /delivery cancel-preview');
      pendingGit=next;
    }
    if(open){
      const {root,paths,consentId}=result;
      if(result.version!==1||status!=='consent'||typeof root!=='string'||!root||typeof consentId!=='string'||!consentId||
        JSON.stringify(paths)!==JSON.stringify(bundle.files.map((file:Data)=>file.name)))throw Error('Could not verify the requested paths.');
      if(readback?result.mode!=='checkout_readback_only'||expiresAt>Date.now()+60000:result.mode!==undefined)throw Error('Unexpected comparison scope.');
      return invite({record,projectId,root,paths,expiresAt,consentId,readback});
    }
    const {target,cleanliness,files,paths,previewDigest,verifyId}=result;
    const invalid=()=>Error('Could not verify the comparison against this delivery. Reopen it with /delivery N.');
    if(readback){
      if(!review||!readbackMatches(result,record,review.expiresAt,review.comparison))throw invalid();
      say(readbackTitle(result.readback),'· Observed HEAD',target.observedCommit);
      for(const file of files)say(visible(file.path),'·',comparisonLine(file));
      say('Selected paths only. A match is not proof of application. No changes or tests.');
      if(status==='blocked')return say('Incomplete Git evidence. Reopen /delivery readback before checking again.');
      if(verify)return say('Same selected files and Git evidence observed again.');
      return invite({record,projectId,root:review.root,paths:review.paths,expiresAt,verifyId,previewDigest,readback,comparison:result});
    }
    if(!review||result.schemaVersion!==1||result.deliveryId!==deliveryId||result.revision!==revision||
      result.bundleDigest!==bundle.bundleDigest||result.provenance!=='authorized_checkout'||result.mode!=='checkout_preview_only'||
      result.coverage!=='selected_paths'||result.applicationAllowed!==false||!Array.isArray(result.effects)||result.effects.length||
      !target||!['repository','base','head'].every(k=>target[k]===bundle[k])||!/^(?:[\da-f]{40}|[\da-f]{64})$/.test(target.observedCommit)||
      target.observedBranch!=null&&typeof target.observedBranch!=='string'||!Array.isArray(cleanliness?.paths)||
      cleanliness.paths.length!==review.paths.length||!cleanliness.paths.every((row:Data,i:number)=>
        row?.path===review.paths[i]&&['dirty','verified_clean','unknown'].includes(row.status)))throw invalid();
    const dirty=cleanliness.paths.some((row:Data)=>row.status==='dirty');
    if(cleanliness.status!==(dirty?'dirty':cleanliness.paths.some((row:Data)=>row.status==='unknown')?'unknown':'verified_clean'))throw invalid();
    if(status==='blocked'){
      if(verify||files!==undefined||!Array.isArray(paths)||!paths.length||paths.some(path=>!review.paths.includes(path))||
        !['selected_path_differs_from_imported_base','selected_path_differs_from_head_or_index'].includes(result.reason))throw invalid();
    }else{
      if(dirty||!/^[\da-f]{64}$/.test(previewDigest)||
        (verify?status!=='basis_rechecked'||previewDigest!==review.previewDigest||digest([target,cleanliness])!==review.observation:
          status!=='preview'||typeof verifyId!=='string'||!verifyId)||
        !Array.isArray(files)||files.length!==bundle.files.length||!files.every((row,i)=>{
          const file=bundle.files[i];
          return row?.path===file.name&&row.fileId===file.fileId&&row.beforeDigest===file.beforeDigest&&
            row.afterDigest===file.afterDigest&&row.diff===file.diff&&typeof row.reversalDiff==='string';
        }))throw invalid();
    }
    say('Observed HEAD',target.observedCommit,'·',target.observedBranch===null?'detached':
      target.observedBranch===undefined?'branch unknown':visible(target.observedBranch));
    const state=(row:Data)=>[row.status==='dirty'?'Differs from Git':row.status==='verified_clean'?'Matches Git':'Git status unknown',
      row.reason?'· '+visible(String(row.reason).replaceAll('_',' ')):''].join(' ');
    say('Selected paths only',state(cleanliness),'·',visible(review.root));
    if(cleanliness.status==='verified_clean')say('Selected bytes and executable modes match the Git index and HEAD.');
    for(const row of cleanliness.paths)say(visible(row.path),'·',state(row));
    if(status==='blocked'){
      say('Comparison blocked ·',result.reason.replaceAll('_',' '));
      for(const path of paths)say('Conflict',visible(path));
    }else if(verify)say('Same selected basis observed again.');
    else{
      say('Selected files match the imported base.');
      invite({record,projectId,root:review.root,paths:review.paths,expiresAt,verifyId,previewDigest,readback,observation:digest([target,cleanliness])});
    }
    if(verify||status==='blocked')say('Other paths and Git filters were unchecked. Rig made no changes and ran no tests.');
    for(const file of files??[]){
      say('Proposed patch',visible(file.path));
      for(const line of file.diff.split('\n'))say('  ',visible(line));
      say('Reverse diff',visible(file.path));
      for(const line of file.reversalDiff.split('\n'))say('  ',visible(line));
    }
  }

  async function deliveryCommand(cmd:string,arg:string,git?:GitReview){
    if(cmd==='/deliveries'){
      clearDeliverySelection();
      const listing=deliveries;
      const available=await call('delivery.list');
      if(listing!==deliveries)throw Error('The selection changed. Run /deliveries again.');
      deliveries=available.items;
      if(available.predecessors?.length){
        say('Reviewed predecessors in this work item · private draft order only');
        for(const prior of available.predecessors)
          say(visible(prior.repository),'· afterDeliveryId',prior.deliveryId,'· afterProofId',prior.proofId);
        say('Include both identifiers in plan when preparing a linked delivery.');
      }
      for(const [i,row] of deliveries.entries())say(i+1,row.deliveryId,'· revision',row.revision,'·',row.lastAction);
      say(deliveries.length?'Use /delivery N to inspect a bundle.':'Prepare a private bundle with /adaptive delivery.prepare help.');
      return;
    }
    if(/^\d+$/.test(arg)){
      clearDeliveryPreparation();
      delivery=undefined;
      if(!deliveries.length)throw Error('Use /deliveries and /delivery N first.');
      const listing=deliveries,deliveryId=itemAt(listing,arg,'a delivery number').deliveryId;
      if(typeof deliveryId!=='string'||!deliveryId)throw Error('The selection changed. Run /deliveries again.');
      const selected=await call('delivery.get',{deliveryId});
      if(listing!==deliveries||selected.deliveryId!==deliveryId)
        throw Error('The selection changed. Run /deliveries again.');
      delivery=selected;
      const {bundle}=delivery;
      say('Delivery',delivery.deliveryId,'· revision',delivery.revision,'·',delivery.status);
      if(!bundle)return;
      if(delivery.evidenceBlock)say('Delivery evidence',visible(delivery.evidenceBlock),'· Inspect a runner packet before continuing.');
      if(delivery.reversal){
        const {status,reviewId,draftsCurrent}=delivery.reversal;
        say('Last private reversal',status,'·',reviewId,'· /delivery reversal-status');
        if(status==='reversed')say(draftsCurrent?'The reversed draft revisions are current.':'Drafts have changed since this receipt.');
        if(status==='reviewed')say('Use /delivery preview-reversal to inspect the current diff before any action.');
      }
      say(bundle.repository,'·',bundle.base,'→',bundle.head);
      if(bundle.requirement)say('Requirement',bundle.requirement.fileId,'· revision',bundle.requirement.source.revision);
      if(bundle.after)say('Follows',visible(bundle.after.repository),'· private review order',...bundle.after.order);
      for(const file of bundle.files??[])say(file.kind,file.name);
      showMapping(bundle);
      for(const finding of delivery.critique?.assessment??[])say('•',finding);
      if(delivery.repair)say('Repair of',delivery.repair.previousDeliveryId,'· retest',delivery.repair.checkId,'with /delivery assess. Retain the original report IDs',...delivery.repair.evidenceFileIds);
      if(delivery.reviewedChecks){
        say('Supplied checks in this private review. Rig ran no tests.');
        for(const row of delivery.reviewedChecks.observations){
          say(row.trial,row.stage,row.checkId,row.outcome,visible(row.observer),visible(row.receiptId));
          const t=row.testReport;
          if(t)say('Supplied',t.format,'·',t.total,'total ·',t.passed,'passed ·',t.failed,'failed ·',t.skipped,'skipped');
        }
      }
      if(delivery.proof?.current){
        const reference=operatorReferenceText(delivery,operatorScope?.());
        if(reference){
          say('Private operator reference · Keep these IDs on this device. The operator must recheck this selection.');
          say('This fragment grants no execution or checkout access.');
          for(const line of delivery.operatorGuidance??[])say(line);
          for(const line of reference.split('\n'))say(line);
        }
        say('Use /delivery patch or /delivery patch reverse to inspect a private Git patch.');
        if(!bundle.snapshotRoot){
          say('/delivery compare previews a one-time folder read.');
          say('Use /delivery git to check the base or /delivery readback to compare with the reviewed proposal.');
        }
      }
      say('Use /delivery manifest help, /delivery runner help, /delivery correlate help or /delivery preview-reversal.');
      return;
    }
    const [action,body]=word(arg);
    if(action==='designs'||action==='design')return inspectDesign(action,body);
    if(['change-open','change-preview','change-model','change-repair','change-send','change-save'].includes(action))return fileChangeCommand(action,body);
    if(action==='tap-preview'||action==='tap-save')return tapCommand(action,body);
    if(action==='cancel-preview'&&!body){
      clearDeliveryPreparation();
      say('Cleared the delivery previews and pending Git reads.');
      return;
    }
    if(body!=='help')changeSet=changeReview=tapReview=undefined;
    if((action==='manifest'||action==='runner')&&body==='help'){
      say('Example /delivery manifest {"toolchain":"node","checks":["unit"],"withheld":["negative-case"],"maxSteps":3,"maxSeconds":60,"maxOutputBytes":8192}');
      say('Toolchains node, go, python, swift. Checks unit and contract, plus typecheck for node or python and build for go or swift.');
      return;
    }
    if(action==='correlate'&&body==='help'){
      say('Use /delivery correlate {"branchPolicyFileId":"UUID","pipelineFileId":"UUID"}.');
      say('Optional releaseFileId, metricFileIds, forgeFileId and forgeLedgerFileId select separate saved evidence. /proposal-files lists IDs.');
      say('To compare staging reports choose a release and up to three separate v2 metric reports, without plain cohort files.');
      say('For each observer stamp a supplied record using ./rig rollout-observation < report.json and import the output as metrics.');
      say('Supply schemaVersion 2, source rollout_observation, stage staging, observer, receiptId, observedAt in ms, repository, headDigest, commit, build, artifact, deployment and cohorts of v1 readings.');
      say('For independent ref comparison, save a version 3 branch policy snapshot.');
      say('GitHub Actions input · Save a CI file with schemaVersion 1, source github_actions, target, observedAt in ms, run, perPage and jobPages [{page,response}].');
      say('Use the same-repository PR workflow run and all job pages for one attempt. Supply testedBases [{jobId,baseCommit}] separately. Missing proof or a rerun cannot establish a pass.');
      say('For history use schemaVersion 2, source github_actions, target, observedAt, currentRun and attempts [{run,perPage,jobPages,testedBases}] starting at 1.');
      say('Link a release with build {id,repository,repoId,workflowId,runId,attempt,jobId,commit,artifact,observedAt} for the latest successful job and exact sha256: artifact digest.');
      say('Collect branchTips.base and branchTips.head after the policy and CI inventory.');
      say('Each tip has source "branch_ref", provider, accountId, repoId, repository,');
      say('ref, commit, and observedAt in epoch milliseconds. Record the tested');
      say('baseCommit on each CI attempt.');
      return;
    }
    if(action==='runner-reconcile'&&body==='help'){
      say('After /delivery runner POLICY_JSON, supply an attempt object and observations array from the inert rehearsal.');
      say('For a selected attempt or checkpoint, paste ./rig producer-result --handoff output after /delivery runner-handoff.');
      say('Optional kind runtime adds runtime {version:1,runId,requestedAt,startedAt} with times in ms and cancelRequestedAt when known.');
      say('After stop include stoppedAt, stopReason, cleanedAt and usage {steps,outputBytes,peakMemoryBytes,peakProcesses}. Keep missing facts unreported.');
      say('See /adaptive delivery.runnerReconcile help for the supported arguments.');
      return;
    }
    if(!delivery)throw Error('Use /deliveries and /delivery N first.');
    if(delivery.bundle?.snapshotRoot&&(['git','git-recheck','readback','readback-recheck','compare'].includes(action)||
       action==='patch'&&(['remaining','undo-partial'].includes(body)||body==='bytes confirm'&&portable?.recovery)))
      throw Error('Checkout comparisons are unavailable for mapped bundles. Use /delivery patch for a portable preview.');
    if(['git','git-recheck','readback','readback-recheck'].includes(action))return gitCheckout(delivery,arg,git);
    const base={deliveryId:delivery.deliveryId,expectedRevision:delivery.revision};
    if(action==='compare'){
      const consentId=body==='confirm'?fileConsent:undefined;
      fileConsent=comparisonId=portable=undefined;
      if(!delivery.proof?.current||body&&!consentId)throw Error('Preview the current private review with /delivery compare first.');
      const result=await call('delivery.compareFiles',{...base,proofId:delivery.proof.proofId,consentId});
      if(result.consentId){
        say('Read these files once under',visible(result.root));
        for(const name of result.paths)say(visible(name));
        say('Use /delivery compare confirm within a minute or /delivery cancel-preview.');
        fileConsent=result.consentId;
      }else{
        for(const file of result.files)say(visible(file.name),'·',file.state);
        say(result.message);
        if(result.comparisonId){
          comparisonId=result.comparisonId;
          say('Use /delivery patch remaining or /delivery patch undo-partial for this comparison.');
        }
        say('Compared selected file contents only. Git history and modes were outside this check.');
      }
      return;
    }
    if(action==='patch'){
      const previous=portable;
      portable=undefined;
      if(!delivery.proof?.current||!['','reverse','bytes confirm','remaining','undo-partial'].includes(body))
        throw Error('Choose a current private review. Use /delivery patch or /delivery patch reverse.');
      const bytes=body==='bytes confirm';
      if(bytes&&!previous)throw Error('Preview the patch first.');
      const fields={...base,proofId:delivery.proof.proofId,
        direction:bytes?previous!.direction:['reverse','undo-partial'].includes(body)?'reverse':'forward',
        ...(bytes&&{previewDigest:previous!.previewDigest})};
      let result:Data;
      if(bytes?previous!.recovery:['remaining','undo-partial'].includes(body)){
        if(!comparisonId)throw Error('Compare all selected files and inspect the partial result first.');
        const id=comparisonId;
        if(bytes)comparisonId=undefined;
        result=await call('delivery.recoveryPatch',{...fields,comparisonId:id,...(bytes&&{confirmId:previous!.confirmId})});
      }else result=await call('delivery.patch',fields);
      const bundle=delivery.bundle;
      if(bundle?.snapshotRoot&&(result.checkoutComparisonAllowed!==false||result.recovery||
        result.deliveryId!==delivery.deliveryId||result.revision!==delivery.revision||result.proofId!==delivery.proof.proofId||
        result.bundleDigest!==bundle.bundleDigest||result.direction!==fields.direction||!Array.isArray(result.files)||
        result.files.length!==bundle.files.length||result.files.some((file,i)=>file?.name!==bundle.files[i].name)))
        throw Error('Could not confirm the mapped patch. Reopen the delivery.');
      if(bytes){
        if(result.previewDigest!==previous!.previewDigest||result.text!==previous!.text)throw Error('Review this patch again.');
        say('Base64',Buffer.from(result.text,'utf8').toString('base64'));
        return;
      }
      say(result.filename,'·',result.byteLength,'bytes · SHA-256',result.sha256);
      showMapping(delivery.bundle);
      const rehearsal=patchRehearsalSummary(result);
      if(rehearsal)say(rehearsal);
      for(const line of result.text.split('\n'))say(visible(line));
      if(result.recovery){
        say('Confirming within one minute authorizes a fresh read of all these files under',visible(result.root));
        for(const name of result.paths)say(visible(name));
      }
      say('Private patch preview. /delivery patch bytes confirm prints the exact patch as base64 in terminal history.');
      portable=result;
      return;
    }
    if(action==='runner-save'){
      const reviewed=pendingRunner;
      pendingRunner=undefined;
      if(!reviewed||body!==(reviewed.conflictDigest?'conflict confirm':'confirm')||reviewed.deliveryId!==base.deliveryId||reviewed.expectedRevision!==base.expectedRevision)
        throw Error('Inspect a reconciliation before saving a private checkpoint.');
      clearDeliveryPreparation();
      delivery=undefined;
      const saved=await call('delivery.runnerSave',reviewed);
      if(!saved.fileId||saved.status!=='saved'||saved.deliveryId!==base.deliveryId||saved.checkpointDigest!==reviewed.checkpointDigest)
        throw Error('Save outcome unknown. Check project Files before trying another save.');
      say('Saved private rehearsal checkpoint',saved.fileId,'· /delivery runner-resume '+saved.fileId);
      const fresh=await call('delivery.get',{deliveryId:base.deliveryId});
      if(fresh.deliveryId!==base.deliveryId||fresh.revision!==base.expectedRevision||!fresh.bundle)
        throw Error('This delivery changed. Use /deliveries to check the latest review.');
      delivery=fresh;
      say('Refreshed delivery ·',visible(fresh.status),'· Reopen the checkpoint to inspect the updated evidence.');
      return;
    }
    if(action==='runner'){
      runner=pendingRunner=checkReview=failureBasis=repair=undefined;
      if(!body)throw Error('Supply the verification policy with /delivery runner POLICY_JSON.');
      const {evidenceFileIds,...policy}=decodeIntegerRecord(body);
      runner={...await call('delivery.runnerPacket',{...base,policy,evidenceFileIds}),policy};
      say('Runner packet',runner.packetDigest,'·',runner.admission.reason);
      if(runner.producerPacket){
        say('Portable check packet · v2 · ./rig producer-result compares reports offline. No worker runs.');
        say(JSON.stringify(runner.producerPacket));
      }
      printAttempts(runner.runnerCheckpoints);
      say('Recorded gate',runner.runtime.gate.state,'·',runner.runtime.gate.reason);
      say('Toolchain',runner.recipe.toolchain,'·',runner.recipe.runtimeQualification);
      for(const [key,value] of Object.entries(runner.recipe.ceilings))say(key,value);
      if(runner.next?.message)say(visible(runner.next.message));
      for(const stage of runner.recipe.stages??[])say('Stage',stage);
      say('Review supplied observations with /delivery runner-reconcile JSON.');
      return;
    }
    if(action==='runner-reconcile'||action==='runner-resume'||action==='runner-handoff'){
      pendingRunner=checkReview=failureBasis=repair=undefined;
      const resume=action==='runner-resume',supplied=action==='runner-handoff',prior=runner;
      // Never leave an earlier recommendation selectable if the replacement
      // input fails to parse or its checkpoint cannot be reopened.
      runner=undefined;
      if(!resume){
        if(!prior||prior.deliveryId!==base.deliveryId||prior.revision!==base.expectedRevision)
          throw Error('Prepare the exact packet with /delivery runner POLICY_JSON.');
        const {deliveryId,revision,policy,packetDigest,evidenceFileIds,checkpointFileId}=prior;
        runner={deliveryId,revision,policy,packetDigest,evidenceFileIds,checkpointFileId,
          ...(supplied&&{attempt:prior.attempt,observations:prior.observations})};
      }
      if(!body)throw Error('Supply the checkpoint ID, observations or handoff to inspect.');
      if(supplied&&!runner?.attempt)
        throw Error('Select an attempt or resume its private checkpoint first.');
      const input:Data=resume?{checkpointFileId:body}:supplied?
        {attempt:runner!.attempt,observations:runner!.observations,handoffText:body}:decodeIntegerRecord(body);
      if(Object.keys(input).some(key=>!['attempt','observations','evidenceFileIds','checkpointFileId','handoff','handoffText'].includes(key)))
        throw Error('Supply an attempt and observations or a checkpointFileId, with optional evidenceFileIds and handoff.');
      const fields={...base,...(!resume&&{policy:runner!.policy,packetDigest:runner!.packetDigest,
        evidenceFileIds:runner!.evidenceFileIds,checkpointFileId:runner!.checkpointFileId}),...input};
      const result=await call('delivery.runnerReconcile',fields);
      runner={...result,checkpointFileId:fields.checkpointFileId};
      say('Attempt',result.attempt.attemptId,'· epoch',result.attempt.epoch,'·',result.observations.length,'observations.');
      for(const key of ['policy','packetDigest','attempt','evidenceFileIds','observations'])
        say(key,visible(JSON.stringify(result[key])));
      const legacyCommit=result.legacyCheckpoint&&result.observations.some((row:Data)=>row.kind==='effectCommitted');
      if(!legacyCommit)say('Paste a supplied result with /delivery runner-handoff JSON. A match cannot establish who ran a check.');
      if(result.legacyCheckpoint)say(legacyCommit?'Legacy commitment · read-only. Use a separate comparison for new evidence.':
        'Legacy checkpoint · read-only. Additional observations or a handoff create a separate v2 comparison.');
      if(result.checkpointUnchanged)say('The supplied records are already saved.');
      const history=result.attemptHistory;
      printAttempts(history?.checkpoints);
      if(history&&history.status!=='consistent')
        say('Attempt history',history.status,'·',history.reasons.map((r:string)=>r.replaceAll('_',' ')).join(', '));
      if(result.resultVersion===2&&!result.legacyCheckpoint&&result.checkpointDigest&&!result.checkpointUnchanged&&
         history?.status===(result.conflictDigest?'conflict':'consistent')){
        say('If the save is interrupted, look for this digest in saved checkpoints ·',visible(result.checkpointDigest));
        if(result.conflictDigest)say('Use /delivery runner-save conflict confirm only to preserve this contradiction. It cannot authorize review, repair or retry.');
        else say('Use /delivery runner-save confirm to keep these supplied records in private project Files. No worker will run.');
        pendingRunner={...fields,checkpointDigest:result.checkpointDigest,...(result.conflictDigest&&{conflictDigest:result.conflictDigest})};
      }
      if(result.next?.review||result.next?.repairs?.length)say('Use /delivery runner-assess to inspect the supplied checks and diff.');
      say('Supplied rehearsal',result.reportedStatus.replaceAll('_',' '),'·',result.admission.reason);
      const runtime=result.runtimeEvidence;
      if(runtime&&(runtime.status!=='unreported'||result.runtimeBlock)){
        say('Supplied runtime',visible(runtime.status),'·',visible(runtime.message));
        const issues=new Set<string>([...(runtime.issues??[]),...(result.runtimeBlock?.issues??[])]);
        if(issues.size)say('Review',visible([...issues].join(', ').replaceAll('_',' ')));
        if(runtime.runId)say('Run',visible(runtime.runId),'·',visible(runtime.stopReason??'no stop reported'),
          '· cleanup',runtime.cleanedAt?new Date(runtime.cleanedAt).toISOString():'unknown');
        if(runtime.elapsedMs!==undefined)say('Elapsed',runtime.elapsedMs,'ms');
        if(runtime.cancelRequestedAt!==undefined)say('Cancellation requested',new Date(runtime.cancelRequestedAt).toISOString());
        if(history?.reasons?.includes('attempt_changed')){
          say('Records disagree about the packet or request time. Check each original record before comparing limits.');
          if(runtime.usage)say('Usage',visible(JSON.stringify(runtime.usage)));
        }else if(runtime.usage)say('Usage',visible(JSON.stringify(runtime.usage)),'· ceilings',visible(JSON.stringify(result.recipe?.ceilings??{})));
        if(result.runtimeBlock)say('Runtime review required. No retry.',visible(result.runtimeBlock.message));
      }
      if(result.next?.message)say('Evidence',result.resultStatus,'·',visible(result.next.message));
      if(result.expectedResultDigest)say('Expected result digest',result.expectedResultDigest);
      for(const observation of result.observations)say(observation.kind,observation.observerId,observation.receiptId);
      return;
    }
    if(action==='correlate'&&body){
      const input=decode(body);
      if(Object.keys(input).some(key=>!['branchPolicyFileId','pipelineFileId','releaseFileId','metricFileIds','forgeFileId','forgeLedgerFileId'].includes(key)))
        throw Error('Supply only saved evidence IDs. See /delivery correlate help.');
      const result=await call('delivery.correlate',{...base,...input});
      say('Supplied evidence · CI',result.ci.status,'· release',result.release.status,'· forge',result.forge.status);
      const github=result.ci.githubActions;
      if(github)say('GitHub Actions export · workflow',github.workflowId,'· run',github.runId,'· attempt',github.attempt,
        '·',github.totalCount,'jobs ·',github.suppliedTestedBases,'reported test bases. No live readback.');
      for(const step of github?.history??[])say('Attempt',step.attempt,'·',step.conclusion??step.status,'·',step.totalCount,
        'jobs ·',step.suppliedTestedBases,'reported test bases ·',new Date(step.updatedAt).toISOString());
      if(github?.build){
        const build=github.build;
        say('Build',visible(build.id),'· attempt',build.attempt,'· job',build.jobId,'·',build.status);
        if(build.reason)say(build.reason);
      }
      if(result.release.signalStatus)say('Release signals',result.release.signalStatus,'· CI',result.release.ciStatus);
      const rollout=result.release.rollout;
      if(rollout){
        const {correlation,minimumSamples}=result.release;
        say('Supplied labels · declared stage',visible(rollout.declaredStage),'· release environment',
          correlation?visible(correlation.environment):'unbound','· service',correlation?visible(correlation.service):'unbound');
        say('Staging comparison ·',visible(rollout.status),'· required observers',rollout.requiredObservers,
          '· reading coverage',rollout.coverageComplete?'complete':'incomplete');
        if(minimumSamples!=null)say('Minimum samples per cohort and objective',minimumSamples);
        say(visible(rollout.reason));
        for(const row of rollout.reports){
          say('Report',visible(row.observer),'·',visible(row.receiptId),'·',new Date(row.observedAt).toISOString(),'·',visible(row.status));
          say(' ',visible(row.reason),'· file',row.fileId);
          for(const signal of row.signals){
            say(' ',visible(signal.name),'·',visible(signal.status));
            for(const key of ['candidate','baseline','control']){
              const reading=signal.values[key];
              say('   ',key,signal.missing.includes(key)?'missing':signal.insufficient.includes(key)?
                'below minimum · '+signal.sampleCounts[key]+' samples':reading?reading.value+' · '+reading.samples+' samples':'unknown');
            }
          }
        }
        for(const objective of rollout.objectives)say('Objective',visible(objective.name),objective.direction,objective.limit,
          '· regression limit',objective.maxRegression,'·',visible(objective.status));
        say('Supplied reports only. Rig cannot verify staging or observer independence, deploy or roll back.');
      }
      const tips=result.ci.branchTips;
      if(tips){
        say('Supplied branch ref observations ·',tips.status.replaceAll('_',' '));
        say('Base observed',new Date(tips.baseObservedAt).toLocaleString());
        say('Head observed',new Date(tips.headObservedAt).toLocaleString());
      }else say(result.schemaVersion===3?'Independent branch ref comparison unavailable for this target.':
        'This policy supplies no independent branch ref observations.');
      for(const check of result.ci.checks??[])say(check.name,check.status,'·',check.attempts.length,'attempt(s)');
      if(result.release.lineage)say('Release lineage',result.release.lineage.commit,result.release.lineage.build,result.release.lineage.artifact,result.release.lineage.deployment);
      if(result.forge.intent)say('Forge witness identity',JSON.stringify(result.forge.intent));
      for(const part of [result.ci,result.release,result.forge])if(part.reason)say(part.reason);
      return;
    }
    if(action==='review-checks'&&body==='confirm'){
      const selected=checkReview;
      clearDeliveryPreparation();
      if(!selected||!delivery.reviewDigest)throw Error('Review the delivery and assess a complete set of reports first.');
      delivery=await call('delivery.review',{...base,reviewDigest:delivery.reviewDigest,checkReview:selected});
      say('Private delivery review recorded. Reopen the delivery to inspect the attached reports.');
      return;
    }
    if(action==='runner-assess'&&!body){
      checkReview=failureBasis=repair=undefined;
      const opened=runner;
      if(!opened||opened.deliveryId!==base.deliveryId||opened.revision!==base.expectedRevision||
         opened.resultStatus!=='matched'||(!opened.next?.review&&!opened.next?.repairs?.length))
        throw Error('Inspect a matched runner reconciliation first.');
      runner=undefined;
      // Looking up only the selected reports misses new, disjoint receipts
      // about this attempt, including cancellation or conflicting effects.
      const {policy,evidenceFileIds,previousDeliveryId,packetDigest,attempt,observations,checkpointFileId}=opened;
      const current=await call('delivery.runnerReconcile',{...base,policy,evidenceFileIds,packetDigest,attempt,observations,checkpointFileId});
      if(current.resultStatus!=='matched'||current.attemptHistory?.status!=='consistent'||current.runtimeBlock||
         current.checkpointDigest!==opened.checkpointDigest||current.assessmentDigest!==opened.assessmentDigest||
         current.executionAllowed!==false||current.applicationAllowed!==false||current.retryAllowed!==false||
         digest(current.next)!==digest(opened.next)||digest(current.runtimeEvidence)!==digest(opened.runtimeEvidence))
        throw Error('Runner evidence changed. Reconcile the supplied records again.');
      const next=current.next;
      const report=await call('delivery.assessChecks',{...base,policy,evidenceFileIds,previousDeliveryId});
      say('Supplied checks · no execution or checkout approval');
      for(const row of report.observations)say(row.trial,row.stage,row.checkId,row.outcome,visible(row.observer??''),visible(row.receiptId??''));
      for(const gap of report.gaps)say(visible(gap));
      if(report.evidenceBlock||report.assessmentDigest!==current.assessmentDigest)
        throw Error('Runner evidence changed. Inspect the attempt history again.');
      showMapping(delivery.bundle);
      for(const file of delivery.bundle.files)say(visible(file.diff));
      if(next.review){
        if(!report.checkReview||delivery.reviewDigest!==next.review.reviewDigest)throw Error('The delivery changed. Reopen it before reviewing.');
        checkReview=next.review.checkReview;
        say('Use /delivery review-checks confirm after inspecting this exact private review.');
      }else{
        const {receiptId,...assessment}=next.repairs[0];
        failureBasis=assessment;
        for(const row of next.repairs)say('Failed receipt',visible(row.receiptId));
        say('Use /delivery repair {"receiptId":"failed-receipt","text":"complete replacement"} or /delivery repair-model RECEIPT_ID.');
      }
      runner=opened;
      return;
    }
    if(action==='assess'&&body){
      checkReview=undefined;
      const {policy,evidenceFileIds,previousDeliveryId=delivery.repair?.previousDeliveryId}=decode(body);
      failureBasis=repair=undefined;
      const assessment={...base,policy:policy??manifest?.policy??delivery.repair?.policy,evidenceFileIds};
      const report=await call('delivery.assessChecks',{...assessment,previousDeliveryId});
      if(!report.evidenceBlock&&!previousDeliveryId&&!delivery.repair&&report.observations.some((row:Data)=>row.diagnostic&&row.outcome==='failed'&&['candidate','withheld'].includes(row.stage))){
        failureBasis={...assessment,expectedTaskRevision:delivery.bundle.taskRevision,assessmentDigest:report.assessmentDigest};
        say('Use /delivery repair {"receiptId":"failed-receipt","text":"complete replacement"} to preview an edit.');
        if(report.observations.some((row:Data)=>row.diagnostic&&row.outcome==='failed'&&row.stage==='candidate'))
          say('For a candidate failure in source code, use /delivery repair-model RECEIPT_ID to review a Code request.');
      }
      if(report.checkReview&&delivery.reviewDigest){
        checkReview=report.checkReview;
        showMapping(delivery.bundle);
        for(const file of delivery.bundle.files)say(visible(file.diff));
        say('Use /delivery review-checks confirm to record this private review with these supplied checks, or /delivery cancel-preview.');
      }
      say('Supplied checks only · no execution or checkout approval');
      say(JSON.stringify(report,null,2));
      return;
    }
    if(action==='repair-model'||action==='repair-send')return repairModel(action,body);
    if(action==='repair'&&body){
      if(!failureBasis)throw Error('Assess a current failed delivery with a diagnostic first.');
      repair=undefined;
      const {receiptId,text}=decode(body);
      if(typeof text!=='string'||typeof receiptId!=='string')throw Error('Provide the failed receiptId and complete replacement text.');
      const fields={...failureBasis,receiptId,text};
      const edit=await call('delivery.repairPreview',fields);
      return presentRepair(fields,edit);
    }
    if(action==='save-repair'&&body==='confirm'){
      if(!repair)throw Error('Review an eligible repair first.');
      const fields=repair;
      clearDeliveryPreparation();
      const saved=await call('delivery.repairSave',fields);
      say('Saved private repair',saved.deliveryId,'· review the new delivery and supply retest evidence.');
      delivery=await call('delivery.get',{deliveryId:saved.deliveryId});
      return;
    }
    if(action==='preview-reversal'&&!body){
      reversal=reversalReview=undefined;
      reversalPending=false;
      const preview=await call('delivery.reversalPreview',base),{bundle}=delivery;
      if(bundle?.snapshotRoot&&(preview.deliveryId!==base.deliveryId||preview.revision!==base.expectedRevision||
         preview.bundleDigest!==bundle.bundleDigest||!Array.isArray(preview.files)||preview.files.length!==bundle.files.length||
         preview.files.some((row,i)=>row?.fileId!==bundle.files[i].fileId||row.repositoryPath!==bundle.files[i].name||
           row.path!==bundle.snapshotRoot+'/'+row.repositoryPath)))throw Error('Could not verify the mapped paths. Reopen the delivery.');
      reversal=preview;
      say('Private snapshot reversal');
      if(delivery.bundle?.snapshotRoot)say('Private snapshot → repository path. The diff uses the private snapshot name.');
      for(const file of reversal.files){
        if(file.repositoryPath)say(visible(file.path),'→',visible(file.repositoryPath));
        else say(file.path);
        for(const line of file.diff.split('\n'))say(line);
      }
      say('Use /delivery review-reversal confirm to record review of these exact draft removals.');
      return;
    }
    const showReversal=(status:Data,reviewedHere=true)=>{
      if(reviewedHere){
        reversalReview=status;
        reversalPending=false;
      }
      say('Private reversal',status.status,'·',status.reviewId);
      if(status.status==='reviewed')say(reviewedHere?'Use /delivery apply-reversal confirm to discard the reviewed drafts.':
        'Use /delivery preview-reversal to inspect the current diff and review it again.');
      if(status.receipt)say('Receipt verified against',status.receipt.files.length,'local draft result(s).');
    };
    if(action==='review-reversal'&&body==='confirm'){
      if(!reversal)throw Error('Open the exact diff with /delivery preview-reversal first.');
      const reviewed=await call('delivery.reversalReview',{...base,previewDigest:reversal.previewDigest});
      return showReversal(reviewed.recovered?await call('delivery.reversalStatus',{deliveryId:base.deliveryId,reviewId:reviewed.reviewId}):reviewed);
    }
    if(action==='apply-reversal'&&body==='confirm'){
      if(reversalPending)throw Error('Check /delivery reversal-status before attempting another local change.');
      if(reversalReview?.status!=='reviewed')throw Error('Review the exact private snapshot reversal before applying it.');
      const {reviewId}=reversalReview;
      reversalPending=true;
      const result=await call('delivery.reversalApply',{...base,reviewId});
      return showReversal(result.recovered?await call('delivery.reversalStatus',{deliveryId:base.deliveryId,reviewId}):result);
    }
    if(action==='reversal-status'){
      const reviewId=body||reversalReview?.reviewId||delivery.reversal?.reviewId;
      if(!reviewId)throw Error('Supply the prior review ID or record the exact reversal review.');
      const status=await call('delivery.reversalStatus',{deliveryId:base.deliveryId,reviewId});
      return showReversal(status,!!reversal&&reviewId===reversalReview?.reviewId&&status.previewDigest===reversal.previewDigest);
    }
    if(action==='review-reversal'||action==='apply-reversal')throw Error('Use /delivery '+action+' confirm after reviewing the exact diff.');
    if(action==='manifest'&&body){
      manifest=undefined;
      manifest=await call('delivery.manifest',{...base,policy:decode(body)});
      say('Inert rehearsal',manifest.target.repository,'·',manifest.target.base,'→',manifest.target.head);
      say('Manifest',manifest.manifestDigest);
      say('Toolchain',manifest.policy.toolchain,'·',manifest.runtime.state);
      say('Suggested checks',manifest.policy.checks.join(', '),'· separate cases',manifest.policy.withheld.join(', '));
      for(const input of manifest.permits.inputs) say('Input',input.name,'· snapshot',input.revision,'· draft',input.draftRevision);
      say('Use /delivery reversal to inspect the reversal diff or /delivery simulate help to supply sample outcomes.');
      return;
    }
    if(action==='simulate'&&body==='help'){
      say('Use /delivery simulate {"receipts":[{"checkId":"unit","stage":"baseline","outcome":"failed"},{"checkId":"unit","stage":"candidate","outcome":"passed"},{"checkId":"negative-case","stage":"withheld","outcome":"passed"}]}');
      say('Receipts are reported rehearsal data. Repair assessment accepts an optional repairAttempts of 0 or 1.');
      return;
    }
    if(!manifest)throw Error('Review a verification manifest with /delivery manifest POLICY_JSON first.');
    if(action==='reversal'&&!body){
      say('Reversal preview ·',manifest.reversal.requiredHeadDigest,'→',manifest.reversal.resultBaseDigest);
      showMapping(delivery.bundle);
      for(const file of manifest.reversal.files){
        say(file.path);
        for(const line of file.diff.split('\n'))say(line);
      }
      return;
    }
    if(action==='simulate'&&body){
      const input=decode(body);
      if(Object.keys(input).some(key=>key!=='receipts'&&key!=='repairAttempts'))throw Error('Use the reviewed manifest and supply only simulated receipts and repair attempts.');
      const result=await call('delivery.simulate',{...base,policy:manifest.policy,manifestDigest:manifest.manifestDigest,...input});
      say('Reported simulation ·',result.status.replaceAll('_',' '));
      for(const receipt of result.observations)say(receipt.stage,receipt.checkId,receipt.outcome,receipt.note??'');
      for(const gap of result.gaps)say('Coverage',gap);
      say('Repair review',result.repair.recommendation.replaceAll('_',' '));
      return;
    }
    throw Error('Use /delivery N, /delivery manifest POLICY_JSON, /delivery reversal or /delivery simulate RECEIPTS_JSON.');
  }
  async function advanced(arg:string,review?:typeof mappedReview){
    const [operation,body]=word(arg);
    // A new preparation leaves the previously selected bundle, even when
    // parsing fails, a mapping is cancelled or a write reply is lost.
    if(operation==='delivery.prepare')clearDeliverySelection();
    if(!operation){
      for(const name of Object.keys(adaptiveFields))if(!/^(playbook\.|goal\.resource|context\.(?:revision|forge|pairing))/.test(name)&&!['goal.options','delivery.changeSuggest','delivery.repairSuggest'].includes(name)&&
        !shortlistOperations.has(name)&&!resourceOperations.has(name)&&!gitOperations.has(name)&&(project()||name.startsWith('research.'))&&has(adaptiveCapability(name)))say(name);
      say('Use /adaptive OPERATION JSON for an available operation.');
      return;
    }
    if(operation.startsWith('playbook.'))throw Error('Use /playbooks to inspect a private playbook and /playbook help to review changes.');
    if(shortlistOperations.has(operation))throw Error('Use /research answer followed by /research answer confirm, or /research review followed by /research select confirm.');
    if(operation==='research.directReview'||operation==='research.directRead')throw Error('Use /research direct and review the exact GET first.');
    if(resourceOperations.has(operation))throw Error('Use /research sources to review configured endpoints before selecting a resource.');
    if(gitOperations.has(operation))throw Error('Use /delivery git and review the displayed scope before each local read.');
    if(operation==='context.pairing')throw Error('Type /pairing by itself in a private terminal.');
    if(operation.startsWith('context.forge'))throw Error('Use /context-map forge to review the exact repository reads and service bindings first.');
    if(/^(goal\.resource|context\.revision)/.test(operation))throw Error('Use /goal or /context-map to review the selected source and its scope first.');
    if(operation==='goal.open'&&body&&decode(body).intakeBasis!==undefined)throw Error('Use /goals to review later observations before creating a follow-up.');
    if(operation==='goal.options')throw Error('Use /goal options and review the listed sources before /goal connectors.');
    if(!Object.hasOwn(adaptiveFields,operation))throw Error('Unknown operation. Use /adaptive for available operations.');
    if(operation==='delivery.compareFiles'||operation==='delivery.recoveryPatch')throw Error('Use /delivery compare after recording a private delivery review.');
    if(operation==='delivery.patch')throw Error('Use /delivery patch after recording a private delivery review.');
    if(operation==='delivery.changeSuggest')throw Error('Use /delivery change-model or /delivery change-repair followed by /delivery change-send confirm.');
    if(operation==='delivery.repairSuggest')throw Error('Use /delivery repair-model RECEIPT_ID followed by /delivery repair-send confirm.');
    if(operation==='delivery.changeSave')throw Error('Use /delivery change-preview followed by /delivery change-save confirm.');
    if(operation==='delivery.runnerSave')throw Error('Use /delivery runner-reconcile followed by /delivery runner-save confirm.');
    if(operation==='delivery.tapSave')throw Error('Use /delivery tap-preview followed by /delivery tap-save confirm.');
    if(operation==='delivery.repairSave')throw Error('Use /delivery repair followed by /delivery save-repair confirm.');
    if(operation==='delivery.reversalReview'||operation==='delivery.reversalApply')
      throw Error('Use /delivery preview-reversal and the explicit local review or apply confirmation.');
    const permitted=adaptiveFields[operation].split(' ').filter(field=>field&&!['workItemId','taskId','sessionId','routeRevision','sendKey','draftPins'].includes(field));
    if(body==='help'){
      say(operation,permitted.join(' '));
      if(operation==='delivery.prepare'){
        say('Run /proposal-files first. Choose one to ten changed drafts using fileIds. Rig checks their displayed revisions when preparing the bundle.');
        say('Keep full names by default. To remove a shared directory from patch paths, set snapshotRoot to its exact name without a leading or trailing slash. Review the mapping before confirming.');
      }
      return;
    }
    const confirming=operation==='delivery.prepare'&&body==='confirm';
    if(confirming&&(!review||review.scope!==deliveryScope?.()||performance.now()>=review.deadline||Date.now()>=review.expiresAt))
      throw Error('Run /proposal-files and review a fresh path mapping before confirming.');
    const input:Data=confirming?decode(review!.request):body?decode(body):{};
    if(!confirming&&Object.keys(input).some(key=>!permitted.includes(key)))throw Error('Unexpected field. Use /adaptive '+operation+' help.');
    if(operation==='delivery.prepare'&&!confirming){
      const selection=draftSelection,ids=input.fileIds;
      if(!selection||selection.scope!==deliveryScope?.()||input.expectedTaskRevision!==undefined&&input.expectedTaskRevision!==selection.taskRevision)
        throw Error('Run /proposal-files for the current task before preparing a delivery.');
      if(!Array.isArray(ids)||!ids.length||ids.length>10||new Set(ids).size!==ids.length||
         ids.some(id=>typeof id!=='string'||!selection.pins.has(id)))
        throw Error('Select one to ten different changed implementation drafts from /proposal-files.');
      input.expectedTaskRevision=selection.taskRevision;
      input.draftPins=ids.map(fileId=>({fileId,pin:selection.pins.get(fileId)}));
      if(input.snapshotRoot!==undefined){
        const {snapshotRoot,repository,base,head}=input;
        if(!selection.scope||typeof snapshotRoot!=='string'||!snapshotRoot||![repository,base,head].every(label=>typeof label==='string'&&label.length>0&&label.length<=120))
          throw Error('Choose a repository label, base, head and shared snapshot directory in the current task.');
        const prefix=snapshotRoot+'/';
        const names=ids.map(id=>selection.names.get(id)!);
        if(names.some(name=>!name.startsWith(prefix)||name.length===prefix.length))
          throw Error('Choose an exact directory shared by all selected drafts. Match case and omit the trailing slash.');
        const request=JSON.stringify(input);
        if(Buffer.byteLength(request)>256000)throw Error('Shorten the delivery notes before reviewing the mapping.');
        say('Review repository paths for',visible(repository),'·',visible(base),'→',visible(head));
        showMapping({snapshotRoot,files:names.map(name=>({name:name.slice(prefix.length)}))});
        say('Use /adaptive delivery.prepare confirm as your next command within one minute to prepare this private bundle.');
        mappedReview={scope:selection.scope,request,deadline:performance.now()+60000,expiresAt:Date.now()+60000,
          timer:setTimeout(cancelMapping,60000).unref()};
        draftSelection=undefined;
        return;
      }
      draftSelection=undefined;
    }
    if(operation.startsWith('delivery.'))changeSet=changeReview=tapReview=undefined;
    if(['research.open','research.ask','research.widen','research.compare','research.stop'].includes(operation))researchTurn=undefined;
    const result=await call(operation,input);
    if(operation.startsWith('delivery.'))showMapping(result.bundle);
    if(operation==='skill.list'){
      if(!result.items.length)say('No private skills in this project.');
      for(const row of result.items){
        say('Private skill',row.skillId,'· record revision',row.revision);
        if(row.withdrawn){say('Withdrawn');continue}
        if(row.activeRevision)say('Approved · Active revision',row.activeRevision,visible(row.activeTitle??'Title unavailable'));
        if(row.activeExpiresAt!==undefined)say(validUntil(row.activeExpiresAt));
        if(row.candidateRevision!==row.activeRevision)say(row.activeRevision?'Correction pending review':'Review pending',
          '· Candidate revision',row.candidateRevision,visible(row.title));
      }
      if(!result.demonstrations?.length)return;
      say('Saved demonstration templates');
      for(const line of JSON.stringify(result.demonstrations,null,2).split('\n'))say(line);
      say('Copy a saved demonstration as a draft with /adaptive skill.teach and its expectedTaskRevision and demonstration {templateId,revision}. Approval is separate.');
      return;
    }
    if(operation==='skill.use'&&result.expiresAt!==undefined)say(validUntil(result.expiresAt));
    if(operation==='skill.get'&&result.candidate?.lesson?.expiresAt!==undefined)
      say('Candidate ·',validUntil(result.candidate.lesson.expiresAt));
    for(const line of JSON.stringify(result,null,2).split('\n'))say(line);
    if(operation==='delivery.prepare')say('Use /deliveries and /delivery N to select the bundle for review.');
  }
  return {
    rememberDrafts,cancelMapping,
    // Studio calls this hook for every command outside the adaptive workspace.
    cancelModel,cancelResearchReview(){cancelMapping();playbooks.cancel();pendingRunner=undefined;cancelReviews()},
    researchAction:()=>researchReview?(researchReview.answering?'answer-confirm':'confirm'):
      researchTurn?.answerBasis?'answer':researchTurn?.reviewBasis?'review':undefined,
    async command(cmd:string,arg:string){
      const mapping=cmd==='/adaptive'&&arg==='delivery.prepare confirm'?mappedReview:undefined;
      cancelMapping();
      if(cmd!=='/delivery'||!['runner-save confirm','runner-save conflict confirm'].includes(arg))pendingRunner=undefined;
      const reviewed=cmd==='/research'&&(arg==='select confirm'||arg==='answer confirm')?researchReview:undefined;
      const connectors=cmd==='/goal'&&arg==='connectors'?connectorReview:undefined;
      const resource=pendingResource,revision=pendingRevision,intake=pendingIntake,catalog=researchCatalog,direct=directReview,git=pendingGit;
      const forge=pendingForge;
      cancelReviews(reviewed);
      if(cmd!=='/delivery'||!(arg==='change-send confirm'&&modelReview||arg==='repair-send confirm'&&repairReview))cancelModel();
      const books=cmd==='/playbook'||cmd==='/playbooks';
      if(!books)playbooks.cancel();
      if(cmd==='/adaptive')return advanced(arg,mapping);
      if(!has(capabilities[commands[cmd]]))throw Error('This profile does not provide that operation.');
      if(books)return playbooks.command(cmd,arg);
      if(cmd==='/goals'||cmd==='/goal')return goalCommand(cmd,arg,connectors,resource,intake);
      if(cmd==='/context-map')return contextCommand(arg,revision,forge);
      if(cmd==='/graph')return graphCommand(arg);
      if(cmd==='/impact')return impactCommand(arg);
      if(cmd==='/delivery'||cmd==='/deliveries')return deliveryCommand(cmd,arg,git);
      return researchCommand(arg,reviewed,catalog,direct);
    },
    reset(full=false){
      cancelMapping();
      draftSelection=undefined;
      playbooks.reset();
      cancelReviews();
      goals=sources=nodes=deliveries=[];
      brief=goal=report=mapPreview=scan=selected=graphCursor=undefined;
      delivery=undefined;
      clearDeliveryPreparation();
      mapGeneration=sourceProject=undefined;
      graphRequest={};
      if(full||researchTurn?.projectId)researchTurn=undefined;
    },
    async clear(){
      cancelMapping();
      draftSelection=undefined;
      playbooks.reset();
      cancelReviews();
      cancelModel();
      changeSet=changeReview=tapReview=undefined;
      const prior=researchTurn;
      researchTurn=undefined;
      if(prior)await call('research.stop',{turnId:prior.id},prior.projectId).catch(()=>{});
    }
  };
}
