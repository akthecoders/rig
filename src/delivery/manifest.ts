import {digest,fail,isRecord,only,stale,textField,type Data} from '../contracts.ts';
import {unified} from '../source-files.ts';
import {verifySnapshotMapping} from './patch.ts';

const toolchains={
  node:['typecheck','unit','contract'],
  go:['build','unit','contract'],
  python:['typecheck','unit','contract'],
  swift:['build','unit','contract'],
  jvm:['build','unit','contract']
} as const;
const withheldChecks=['independent-unit','independent-contract','negative-case'] as const;
export function checkCatalog(toolchain:unknown){
  if(typeof toolchain!=='string'||!Object.hasOwn(toolchains,toolchain))fail(400,'Choose node, go, python, swift or jvm for the inert plan.');
  return {toolchain:toolchain as Toolchain,visible:toolchains[toolchain as Toolchain],withheld:withheldChecks};
}
const stages=['baseline','candidate','withheld'] as const;
const outcomes=['passed','failed','unavailable'] as const;
const roles={baseline:'baseline observer',candidate:'candidate reviewer',withheld:'independent-case reviewer'} as const;
type Stage=typeof stages[number];
type Outcome=typeof outcomes[number];
type Toolchain=keyof typeof toolchains;
type ManifestTarget={
  format:'private-text-patch.v1';repository:string;base:string;head:string;baseDigest:string;headDigest:string;
  taskRevision:string;bundleDigest:string;snapshotRoot?:string;
  files:{fileId:string;name:string;kind:string;revision:string;draftRevision:string;
    before:string;after:string;beforeDigest:string;afterDigest:string}[];
};
type Policy={toolchain:Toolchain;checks:string[];withheld:string[];maxSteps:number;maxSeconds:number;maxOutputBytes:number};
type Receipt={checkId:string;stage:Stage;outcome:Outcome;note:string|null};

function integer(value:unknown,min:number,max:number):number{
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)
    fail(400,'Use a verification budget within the supported limits.');
  return value;
}
function options(value:unknown,allowed:readonly string[],max:number):string[]{
  if(!Array.isArray(value)||value.length<1||value.length>max||new Set(value).size!==value.length||
    value.some(check=>typeof check!=='string'||!allowed.includes(check)))
    fail(400,'Choose a distinct set of named verification checks.');
  return [...value].sort();
}
function policy(value:unknown):Policy{
  if(!isRecord(value))fail(400,'Provide a bounded verification policy.');
  only(value,'toolchain checks withheld maxSteps maxSeconds maxOutputBytes');
  const {toolchain,visible,withheld:independent}=checkCatalog(value.toolchain);
  const checks=options(value.checks,visible,3),withheld=options(value.withheld,independent,3);
  const maxSteps=integer(value.maxSteps,2*checks.length+withheld.length,12);
  return {toolchain,checks,withheld,maxSteps,maxSeconds:integer(value.maxSeconds,1,180),
    maxOutputBytes:integer(value.maxOutputBytes,1024,65536)};
}
function note(value:unknown):string|null{
  if(value===undefined)return null;
  const text=textField(value,300);
  if(/\p{Cf}|\p{Cc}|-----BEGIN .*PRIVATE KEY-----|\b(?:password|secret|access[_-]?token|api[_-]?key|cookie|authorization)\s*[:=]\s*\S+/iu.test(text))
    fail(400,'Keep simulated receipt notes free of sensitive material.');
  return text;
}
function receipts(value:unknown,plan:Policy):Map<string,Receipt>{
  if(!Array.isArray(value)||value.length>plan.maxSteps)fail(400,'Provide a bounded set of simulated receipts.');
  const entries=new Map<string,Receipt>();
  for(const input of value){
    if(!isRecord(input))fail(400,'Invalid simulated receipt.');
    only(input,'stage checkId outcome note');
    const {stage,checkId,outcome}=input;
    if(!stages.includes(stage)||!outcomes.includes(outcome)||typeof checkId!=='string'||
      !(stage==='withheld'?plan.withheld:plan.checks).includes(checkId))
      fail(400,'A simulated receipt must match its assigned check and stage.');
    const key=stage+'/'+checkId;
    if(entries.has(key))fail(400,'Provide one receipt per stage and check.');
    entries.set(key,{stage,checkId,outcome,note:note(input.note)});
  }
  return entries;
}

export function deliveryManifest(a:Data,exact:ManifestTarget,scope:string[],deliveryId:string,revision:string,simulate:boolean):Data{
  const {bundleDigest,...basis}=exact;
  if(bundleDigest!==digest(['delivery.patch.v1',scope,basis])||
    exact.files.some(file=>digest(file.before)!==file.beforeDigest||digest(file.after)!==file.afterDigest)||
    digest(exact.files.map(file=>[file.name,file.beforeDigest]))!==exact.baseDigest||
    digest(exact.files.map(file=>[file.name,file.afterDigest]))!==exact.headDigest)stale();
  // The bundle digest pins the private prefix. The inert plan and its
  // reverse diff use the same repository paths as the portable patch.
  verifySnapshotMapping(exact);
  const rules=policy(a.policy);
  const target={repository:exact.repository,base:exact.base,head:exact.head,baseDigest:exact.baseDigest,headDigest:exact.headDigest,
    taskRevision:exact.taskRevision};
  const inputs=exact.files.map(({fileId,name,kind,revision,draftRevision,beforeDigest,afterDigest})=>
    ({fileId,name,kind,revision,draftRevision,beforeDigest,afterDigest}));
  const manifestDigest=digest(['delivery.inert-manifest.v1',scope,deliveryId,revision,bundleDigest,target,inputs,rules]);
  const common={schemaVersion:1,mode:'inert_rehearsal',deliveryId,revision,manifestDigest,bundleDigest,target,executionAllowed:false,
    applicationAllowed:false,effects:[]};
  if(!simulate){
    return {...common,policy:rules,
      permits:{inputs,scope:'private review',rolePermissions:[
        {role:roles.baseline,stage:'baseline',actions:['describe synthetic baseline results']},
        {role:roles.candidate,stage:'candidate',actions:['compare synthetic candidate results']},
        {role:roles.withheld,stage:'withheld',actions:['review separate synthetic cases']}
      ],commands:[],workspaceWrites:[],networkDestinations:[],credentialAccess:[]},
      runtime:{toolchain:rules.toolchain,state:'unqualified'},
      reversal:{status:'preview',requiredHeadDigest:exact.headDigest,resultBaseDigest:exact.baseDigest,
        files:exact.files.map(file=>({path:file.name,fromDigest:file.afterDigest,toDigest:file.beforeDigest,
          diff:unified(file.name,file.after,file.before)}))}};
  }
  if(a.manifestDigest!==manifestDigest)stale();
  const supplied=receipts(a.receipts,rules),repairAttempts=a.repairAttempts===undefined?0:integer(a.repairAttempts,0,1);
  const observations=stages.flatMap(stage=>(stage==='withheld'?rules.withheld:rules.checks).map(checkId=>{
    const receipt=supplied.get(stage+'/'+checkId);
    return receipt?{...receipt,role:roles[stage],source:'supplied_simulation'}:
      {stage,checkId,outcome:'missing',note:null,role:roles[stage],source:'missing_simulation'};
  }));
  const missing=observations.filter(item=>item.outcome==='missing'||item.outcome==='unavailable');
  const failed=observations.filter(item=>item.stage!=='baseline'&&item.outcome==='failed');
  const baseline=new Map(observations.filter(item=>item.stage==='baseline').map(item=>[item.checkId,item.outcome]));
  const changedFailures=failed.filter(item=>item.stage==='candidate'&&baseline.get(item.checkId)==='passed').map(item=>item.checkId);
  const simulatedFixes=observations.filter(item=>item.stage==='candidate'&&item.outcome==='passed'&&baseline.get(item.checkId)==='failed').map(item=>item.checkId);
  const reviewable=!missing.length&&!failed.length;
  return {...common,status:reviewable?'eligible_for_private_review':'blocked',observations,simulatedFixes,
    verification:'reported_simulation_only',
    repair:{attempts:repairAttempts,limit:1,newCandidateRequired:true,changedFailures,
      recommendation:repairAttempts?'budget_exhausted':changedFailures.length&&!missing.length?'inspect_candidate':'insufficient_basis'},
    gaps:['No qualified worker or independent test execution was observed.',
      'Recorded outcomes are supplied rehearsal data.',
      ...(missing.length?['One or more expected simulation receipts are missing or unavailable.']:[]),
      ...(failed.length?['One or more candidate or independent rehearsal checks reported failures.']:[])]};
}
