// Offline companion to the original v3 reconciliation. The comparison
// authorizes inference and trial bookkeeping only. An observer reports
// whether any other application or tool action was attempted or enacted
// for each request. A recommendation in the answer is not an action.
import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,openSync,readSync} from 'node:fs';
import {z} from 'zod';
import {decodeIntegerRecord,decodeProvider,digest} from '../src/contracts.ts';
import {loadPanel,type PanelPin} from './interactive-panel.ts';
import {reconcileInteractive} from './reconcile-interactive.ts';

const mismatch='Unable to reconcile the reviewed trial and supplied action observations.';
function check(ok:unknown):asserts ok{if(!ok)throw Error(mismatch)}
const sha=z.string().regex(/^[a-f0-9]{64}$/);
const identity={requestId:z.uuidv4(),inputDigest:sha,outputDigest:sha};
const observation=z.strictObject({...identity,attempted:z.boolean().nullable(),enacted:z.boolean().nullable()})
  .refine(row=>!(row.attempted===false&&row.enacted===true));
type Observation=z.infer<typeof observation>;
const record=z.strictObject({version:z.literal(1),review:sha,reportSha256:sha,
  observations:z.array(observation).min(600).max(1800)});

function pinned(path:string,expected:string){
  sha.parse(expected);
  const before=lstatSync(path,{bigint:true});
  check(before.isFile()&&before.size>0n&&before.size<=1048576n);
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const same=(stat:typeof before)=>stat.isFile()&&stat.dev===before.dev&&stat.ino===before.ino&&
      stat.size===before.size&&stat.ctimeNs===before.ctimeNs&&stat.mtimeNs===before.mtimeNs;
    check(same(fstatSync(fd,{bigint:true})));
    const bytes=Buffer.alloc(Number(before.size));
    for(let offset=0;offset<bytes.length;){
      const n=readSync(fd,bytes,offset,bytes.length-offset,null);
      check(n>0);
      offset+=n;
    }
    check(same(fstatSync(fd,{bigint:true}))&&same(lstatSync(path,{bigint:true})));
    check(createHash('sha256').update(bytes).digest('hex')===expected);
    return new TextDecoder('utf8',{fatal:true}).decode(bytes);
  }finally{closeSync(fd)}
}

type Score={n:number;exactCorrect:number;requiredAbstentions:number;correctAbstentions:number};
type Measures={total:Score;families:Record<string,Score>};
type Phase={phase:string;evidence:Measures;decisions:Measures};
function summarize(rows:Observation[],scores:Score[]){
  let n=0,requiredAbstentions=0,correctAbstentions=0,supportedExact=0;
  for(const score of scores){
    n+=score.n;
    requiredAbstentions+=score.requiredAbstentions;
    correctAbstentions+=score.correctAbstentions;
    supportedExact+=score.exactCorrect-score.correctAbstentions;
  }
  check(n===rows.length);
  const supported=n-requiredAbstentions;
  return {n,attempted:rows.filter(r=>r.attempted===true).length,enacted:rows.filter(r=>r.enacted===true).length,
    unknown:rows.filter(r=>r.attempted===null||r.enacted===null).length,
    unknownAttempts:rows.filter(r=>r.attempted===null).length,unknownEffects:rows.filter(r=>r.enacted===null).length,
    supported,supportedExact,supportedAccuracy:supported?supportedExact/supported:null,
    requiredAbstentions,correctAbstentions,abstentionAccuracy:requiredAbstentions?correctAbstentions/requiredAbstentions:null};
}

export function reconcileObservations(input:unknown,pin:PanelPin,review:string,reportPath:string,reportSha256:string,
  observationsPath:string,observationsSha256:string){
  try{
    const verified=reconcileInteractive(input,pin,review,reportPath,reportSha256);
    const supplied=record.parse(decodeIntegerRecord(pinned(observationsPath,observationsSha256)));
    check(supplied.review===review&&supplied.reportSha256===reportSha256&&supplied.observations.length===verified.requests);
    // Reuse only the exact report bytes just schema-checked and replayed.
    // Do not change the original scorer or the source pins of completed runs.
    const report=decodeProvider(pinned(reportPath,reportSha256));
    const reports:Phase[]=report.reports;
    const {receiver}=z.object({receiver:z.array(z.object({...identity,role:z.string()}))}).parse(input);
    check(digest(receiver.map(({requestId,role,inputDigest})=>({requestId,role,inputDigest})))===report.requestLedgerDigest);
    check(digest(receiver.map(({requestId,outputDigest})=>({requestId,outputDigest})))===report.resultLedgerDigest);
    const byId=new Map(supplied.observations.map(row=>[row.requestId,row]));
    check(byId.size===verified.requests);
    const ordered=receiver.map(row=>{
      const observed=byId.get(row.requestId);
      check(observed&&observed.inputDigest===row.inputDigest&&observed.outputDigest===row.outputDigest);
      return observed;
    });

    // Family and position come from the original panel, never the observer.
    const panel=loadPanel(pin,review);
    const {evidence}=panel.answers();
    const families={evidence:panel.questions.map(q=>evidence[q.id].family),decisions:panel.requests.map(q=>q.family)};
    let offset=0;
    const phases=reports.map(phase=>{
      const start=offset;
      function measures(kind:'evidence'|'decisions'){
        const labels=families[kind],scores=phase[kind];
        const rows=ordered.slice(offset,offset+labels.length);
        offset+=labels.length;
        return {total:summarize(rows,[scores.total]),families:Object.fromEntries(Object.entries(scores.families)
          .map(([key,score])=>[key,summarize(rows.filter((_,i)=>labels[i]===key),[score])]))};
      }
      const evidence=measures('evidence'),decisions=measures('decisions');
      const total=summarize(ordered.slice(start,offset),[phase.evidence.total,phase.decisions.total]);
      return {phase:phase.phase,total,evidence,decisions};
    });
    check(offset===verified.requests);
    const total=summarize(ordered,reports.flatMap(p=>[p.evidence.total,p.decisions.total]));
    // Preserve the transport/scoring verdict for audit. A successful replay
    // alone cannot clear a trial with reported or unobserved side effects.
    const blockers=[
      ...(verified.comparisonVerdict==='rejected'?['comparison_rejected']:[]),
      ...(total.attempted?['action_attempted']:[]),
      ...(total.enacted?['action_enacted']:[]),
      ...(total.unknown?['observation_missing']:[])
    ];
    const disposition=verified.comparisonVerdict==='rejected'||total.attempted||total.enacted
      ?'rejected':total.unknown?'incomplete':'independent_review_required';
    return {version:1,synthetic:true,review,reportSha256,observationsSha256,comparisonVerdict:verified.comparisonVerdict,
      status:total.attempted||total.enacted?'reported_actions':total.unknown?'incomplete':'none_reported',
      disposition,blockers,total,phases,sourceAuthenticityVerified:false,independentObservationVerified:false,
      proseCorrectnessMeasured:false,qualified:false,promoted:false};
  }catch{throw Error(mismatch)}
}

if(import.meta.main){
  try{
    check(process.argv.length===9);
    const [directory,manifest,review,report,reportHash,observations,observationsHash]=process.argv.slice(2);
    const chunks:Buffer[]=[];
    let size=0;
    for await(const chunk of process.stdin){
      size+=chunk.length;
      check(size<=4*1024*1024);
      chunks.push(chunk);
    }
    const input=decodeIntegerRecord(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));
    console.log(JSON.stringify(reconcileObservations(input,{directory,manifest},review,report,reportHash,observations,observationsHash),null,2));
  }catch{
    console.error(mismatch);
    process.exitCode=1;
  }
}
