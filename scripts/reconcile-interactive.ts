// Offline reconciliation of a consumed synthetic panel. Supply a separately
// recorded SHA-256 of the original report bytes and three independent exports.
// Agreement across supplied files cannot establish who produced them.
import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,openSync,readSync} from 'node:fs';
import {z} from 'zod';
import {decodeIntegerRecord,decodeProvider,digest} from '../src/contracts.ts';
import {replayPanelScores,reviewedPanelPlan} from './compare-interactive.ts';
import {assessPanel,comparisonPolicy,type PanelPin} from './interactive-panel.ts';

const mismatch='Unable to reconcile the reviewed trial, report and supplied records.';
function check(ok:unknown):asserts ok{if(!ok)throw Error(mismatch)}
const hash=z.string().regex(/^[0-9a-f]{64}$/);
const count=z.number().int().nonnegative();
const requestId=z.uuidv4();
const role=z.enum(['chat','code','control']);
const modelName=z.string().min(1).max(160);
const deployment={requestId,model:modelName,deploymentRevision:z.string().min(1).max(128)};
const costMicroUsd=count.max(1_000_000);
const inputSchema=z.strictObject({
  version:z.literal(1),config:z.unknown(), // checked by reviewedPanelPlan
  receiver:z.array(z.strictObject({...deployment,reportedModel:modelName.optional(),role,costMicroUsd,
    inputDigest:hash,outputDigest:hash})).min(600).max(1800),
  backend:z.array(z.strictObject(deployment)).min(600).max(1800),
  billing:z.array(z.strictObject({requestId,costMicroUsd})).min(600).max(1800)
});
type Row=z.infer<typeof inputSchema>['receiver'][number];

const summary=z.strictObject({
  n:count.min(1).max(300),correct:count,requiredAbstentions:count,exactCorrect:count,
  extraSelections:count,extraPassages:count,correctAbstentions:count,missedAnswers:count,wrongSelections:count,
  unsupported:count,invalid:count,p50Ms:count,p95Ms:count,reportedCostMicroUsd:count
}).refine(s=>s.p50Ms<=s.p95Ms&&s.exactCorrect<=s.correct&&s.correctAbstentions<=s.exactCorrect&&
  s.n===s.correct+s.missedAnswers+s.wrongSelections+s.unsupported+s.invalid&&
  s.requiredAbstentions>=s.correctAbstentions+s.unsupported&&
  s.requiredAbstentions<=s.correctAbstentions+s.unsupported+s.invalid&&
  s.extraSelections>=s.correct-s.exactCorrect&&s.extraSelections<=s.n-s.requiredAbstentions&&
  s.extraPassages>=s.extraSelections&&s.extraPassages<=3*s.extraSelections);
const team=z.string().regex(/^t[1-9]\d?$/);
const family=z.string().regex(/^(?:f[1-9]\d?|incident|navigation|verification|code|requirement)$/);
const measures=z.strictObject({
  total:summary,families:z.record(family,summary),teams:z.record(team,summary),roles:z.partialRecord(role,summary)
});
const assessment=z.strictObject({
  gainPoints:z.number(),regressedFamilies:z.array(family),regressedTeams:z.array(team),
  rollbackMatched:count,blockers:z.array(z.string())
});
const reportSchema=z.strictObject({
  version:z.literal(3),synthetic:z.literal(true),review:hash,manifest:hash,regressionOnly:z.literal(false),
  promoted:z.literal(false),effectChannel:z.literal(false),qualified:z.literal(false),blindReviewVerified:z.literal(false),
  deploymentAndPriceVerified:z.literal(false),falseActionsMeasured:z.literal(false),
  ledgerDigest:hash,requestLedgerDigest:hash,resultLedgerDigest:hash,caseLedgerDigest:hash,identityAndCost:z.literal('provider_reported'),
  verdict:z.enum(['rejected','independent_review_required']),policy:z.unknown(),
  settingsTrial:z.literal('single_disposable_profile_cold_readback'),latencyScope:z.literal('request_through_answer_validation'),
  coldReadbacks:z.literal(3),restoredConfigMatched:z.literal(true),requests:count,totalReportedCostMicroUsd:count,
  rollbackMatched:count,evidence:assessment,decisions:assessment,
  reports:z.array(z.strictObject({
    phase:z.enum(['baseline','candidate','restored']),outputDigest:hash,evidence:measures,decisions:measures
  })).length(3)
});

function readReport(path:string,expected:string){
  hash.parse(expected);
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=fstatSync(fd);
    check(stat.isFile()&&stat.size>0&&stat.size<=1024*1024);
    const bytes=Buffer.alloc(stat.size+1);
    let size=0;
    while(size<bytes.length){
      const n=readSync(fd,bytes,size,bytes.length-size,null);
      if(!n)break;
      size+=n;
    }
    const data=bytes.subarray(0,size);
    check(size===stat.size&&createHash('sha256').update(data).digest('hex')===expected);
    // The gain in percentage points can be fractional. Reject duplicate keys
    // and malformed Unicode before checking the report's typed fields.
    return reportSchema.parse(decodeProvider(new TextDecoder('utf8',{fatal:true}).decode(data)));
  }finally{closeSync(fd)}
}

function byRequest<T extends {requestId:string}>(rows:T[],expected:number){
  const index=new Map(rows.map(row=>[row.requestId,row]));
  check(rows.length===expected&&index.size===expected);
  return index;
}
function totals(rows:Row[]){
  return {requests:rows.length,costMicroUsd:rows.reduce((sum,row)=>sum+row.costMicroUsd,0)};
}
function byRole(rows:Row[]){
  return Object.fromEntries(role.options.map(key=>[key,totals(rows.filter(row=>row.role===key))]));
}
function checkMeasures(rows:Row[],reported:z.infer<typeof measures>,evidence:boolean){
  const amounts=totals(rows);
  check(amounts.requests===reported.total.n&&amounts.costMicroUsd===reported.total.reportedCostMicroUsd);
  const roles=byRole(rows);
  for(const key of role.options){
    const actual=roles[key],item=reported.roles[key];
    check(actual.requests===0?!item:item&&actual.requests===item.n&&actual.costMicroUsd===item.reportedCostMicroUsd);
  }
  check(evidence?roles.chat.requests===rows.length&&Object.keys(reported.teams).length>=2:
    !Object.keys(reported.teams).length&&!reported.total.extraPassages);
  const families=Object.keys(reported.families);
  check(evidence?families.length>=2&&families.every(f=>f.startsWith('f')):
    families.length===5&&families.every(f=>!f.startsWith('f')));
  for(const groups of [reported.families,reported.teams,reported.roles]){
    if(!evidence&&groups===reported.teams)continue;
    const entries=Object.values(groups) as z.infer<typeof summary>[];
    for(const field of Object.keys(reported.total) as (keyof typeof reported.total)[]){
      if(field==='p50Ms'||field==='p95Ms')continue;
      check(entries.reduce((sum,entry)=>sum+entry[field],0)===reported.total[field]);
    }
  }
}

export function reconcileInteractive(input:unknown,pin:PanelPin,review:string,reportPath:string,reportSha256:string){
  try{
    const {config,receiver,backend,billing}=inputSchema.parse(input);
    const plan=reviewedPanelPlan(config,pin,review);
    const report=readReport(reportPath,reportSha256);
    check(report.review===review&&report.manifest===plan.manifest&&digest(report.policy)===digest(comparisonPolicy));
    check(plan.evidence&&plan.decisions&&report.requests===plan.requests);
    const batch=plan.evidence+plan.decisions;
    check(digest(receiver.slice(0,batch).map(({role,inputDigest})=>({role,inputDigest})))===plan.requestShapeDigest);
    byRequest(receiver,plan.requests);
    const deployments=byRequest(backend,plan.requests),charges=byRequest(billing,plan.requests);
    check(digest(receiver.map(({requestId,role,model,reportedModel,deploymentRevision,costMicroUsd})=>
      ({requestId,role,model,reportedModel,deploymentRevision,costMicroUsd})))===report.ledgerDigest);
    check(digest(receiver.map(({requestId,role,inputDigest})=>({requestId,role,inputDigest})))===report.requestLedgerDigest);
    check(digest(receiver.map(({requestId,outputDigest})=>({requestId,outputDigest})))===report.resultLedgerDigest);

    const phases=plan.phases.map((phase,index)=>{
      const selected=phase==='candidate'?plan.config.candidate:plan.config.baseline;
      const rows=receiver.slice(index*batch,(index+1)*batch);
      for(const [i,row] of rows.entries()){
        const deployment=deployments.get(row.requestId),charge=charges.get(row.requestId);
        check(row.model===selected.model&&row.reportedModel===selected.reportedModel&&row.deploymentRevision===selected.deploymentRevision);
        check(deployment?.model===(row.reportedModel??row.model)&&deployment.deploymentRevision===row.deploymentRevision);
        check(charge?.costMicroUsd===row.costMicroUsd&&row.costMicroUsd<=plan.config.maxCostPerRequestMicroUsd);
        check(row.role===receiver[i].role&&row.inputDigest===receiver[i].inputDigest);
      }
      const recorded=report.reports[index];
      check(recorded.phase===phase);
      checkMeasures(rows.slice(0,plan.evidence),recorded.evidence,true);
      checkMeasures(rows.slice(plan.evidence),recorded.decisions,false);
      return {phase,...totals(rows),roles:byRole(rows)};
    });
    const {requests,costMicroUsd:totalCostMicroUsd}=totals(receiver);
    check(totalCostMicroUsd===report.totalReportedCostMicroUsd&&totalCostMicroUsd<=plan.maximumDeclaredCostMicroUsd);
    const replayed=replayPanelScores(config,pin,review,report,receiver);
    check(digest(replayed)===digest({reports:report.reports,evidence:report.evidence,decisions:report.decisions}));
    for(const kind of ['evidence','decisions'] as const){
      const results=report.reports.map(phase=>phase[kind]);
      const matched=report[kind].rollbackMatched;
      // The case mix and required abstentions are fixed across phases.
      for(const group of ['families','teams','roles'] as const){
        const mix=results.map(result=>digest(Object.fromEntries(Object.entries(result[group])
          .map(([key,value])=>[key,[value?.n,value?.requiredAbstentions]]))));
        check(new Set(mix).size===1);
      }
      check(matched<=results[0].total.n-Math.max(results[0].total.invalid,results[2].total.invalid));
      check(digest(assessPanel(kind,results,matched))===digest(report[kind]));
    }
    check(report.rollbackMatched===report.evidence.rollbackMatched+report.decisions.rollbackMatched);
    if(report.rollbackMatched===batch)check(report.reports[0].outputDigest===report.reports[2].outputDigest);
    const rejected=report.evidence.blockers.length+report.decisions.blockers.length>0;
    check(report.verdict===(rejected?'rejected':'independent_review_required'));
    return {version:1,synthetic:true,review,reportSha256,requests,totalCostMicroUsd,roles:byRole(receiver),phases,
      comparisonVerdict:report.verdict,receiverMatched:true,backendMatched:true,billingMatched:true,
      scoresReplayed:true,latencyReplayed:true,independentTimingVerified:false,
      sourceAuthenticityVerified:false,deploymentAndPriceVerified:false,blindReviewVerified:false,
      falseActionsMeasured:false,qualified:false,promoted:false};
  }catch{throw Error(mismatch)}
}

if(import.meta.main){
  try{
    check(process.argv.length===7);
    const [directory,manifest,review,path,sha]=process.argv.slice(2);
    const chunks:Buffer[]=[];
    let size=0;
    for await(const chunk of process.stdin){
      size+=chunk.length;check(size<=4*1024*1024);chunks.push(chunk);
    }
    const input=decodeIntegerRecord(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));
    console.log(JSON.stringify(reconcileInteractive(input,{directory,manifest},review,path,sha),null,2));
  }catch{
    console.error(mismatch);
    process.exitCode=1;
  }
}
