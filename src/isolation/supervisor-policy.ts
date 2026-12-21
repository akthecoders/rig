// One Node invocation, one immutable private source set. Nothing received
// from a project can specify a grant, endpoint, image, command or mount.
import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,openSync,readSync} from 'node:fs';
import {digest,fail,id,only} from '../contracts.ts';
import {checkoutPaths} from '../delivery/patch.ts';
import {sourceText} from '../source-files.ts';
import {evidencePath,gateDigest,probeDigest,specDigest} from '../isolation.ts';

const visible=['unit','contract'] as const;
const withheld=['independent-unit','independent-contract','negative-case'] as const;
export type NodeJob={
  version:1;projectId:string;packetDigest:string;attemptId:string;epoch:number;
  stage:'baseline'|'candidate'|'withheld'|'retest';
  checkId:typeof visible[number]|typeof withheld[number];
  files:{path:string;text:string}[];testPath:string;maxSeconds:number;maxOutputBytes:number;
};

export function ensure(value:unknown):asserts value{
  if(!value)fail(409,'The exact execution and its containment could not be verified.','ISOLATION_REQUIRED');
}
export const sha=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
export const hash=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export const integer=(value:unknown,min=0,max=Number.MAX_SAFE_INTEGER):value is number=>
  typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max;

// An independent reviewer must pin the actual supervisor sources as well
// as the gate. A historical gate alone never approves this launch profile.
function fingerprint(path:string|URL){
  const fd=openSync(path,constants.O_NOFOLLOW|constants.O_RDONLY|constants.O_NONBLOCK);
  try{
    const stat=fstatSync(fd);
    ensure(stat.isFile()&&stat.nlink===1&&integer(stat.size,1,1048576));
    const bytes=Buffer.alloc(stat.size+1);
    ensure(readSync(fd,bytes)===stat.size);
    const after=fstatSync(fd);
    ensure(stat.mtimeMs===after.mtimeMs&&stat.ctimeMs===after.ctimeMs);
    return sha(bytes.subarray(0,-1));
  }finally{closeSync(fd)}
}
function snapshot(){
  const sources=['supervisor.ts','supervisor-control.ts','supervisor-policy.ts','supervisor-archive.ts',
    'supervisor-journal.ts','installation.ts','review-build.ts','approvals.ts','../../package.json','../../package-lock.json','../delivery/verification-service.ts',
    '../delivery/node-verification.ts','../delivery/verification-profile.ts','../delivery/job-summary.ts','../delivery/operator-handoff.ts','../delivery/checkout-operator.ts',
    '../delivery/portable.ts','../contracts.ts','../delivery/patch.ts','../source-files.ts','../delivery/manifest.ts',
    '../delivery/basis.ts','../snapshot-evidence.ts','../source-checks.ts'];
  let evidence:string|null=null;
  try{evidence=fingerprint(evidencePath)}catch{/* A missing gate cannot grant permission. */}
  return digest(['rig.node-supervisor.v1',gateDigest(),probeDigest(),specDigest(),evidence,
    sources.map(name=>[name,fingerprint(new URL(name,import.meta.url))])]);
}
// The installation is independently reviewed and immutable. Detect a
// replacement after module evaluation and quarantine this loaded instance.
let installed:string|undefined;
try{installed=snapshot()}catch{/* Remain unavailable. */}
export function supervisorDigest():string{
  try{
    ensure(installed&&snapshot()===installed);
    return installed;
  }catch{
    installed=undefined;
    fail(409,'Restart after independently reviewing the installed supervisor and gate.','ISOLATION_REQUIRED');
  }
}

export function supervisorJob(job:NodeJob){
  only(job,'version projectId packetDigest attemptId epoch stage checkId files testPath maxSeconds maxOutputBytes');
  const {version,projectId,packetDigest,attemptId,epoch,stage,checkId,files,testPath,maxSeconds,maxOutputBytes}=job;
  ensure(version===1&&id(projectId)&&id(attemptId)&&hash(packetDigest)&&integer(epoch,1)&&
    ['baseline','candidate','withheld','retest'].includes(stage)&&
    (stage==='withheld'?withheld.includes(checkId as typeof withheld[number]):
      visible.includes(checkId as typeof visible[number])||stage==='retest'&&withheld.includes(checkId as typeof withheld[number]))&&
    integer(maxSeconds,1,180)&&integer(maxOutputBytes,1024,65536)&&
    Array.isArray(files)&&integer(files.length,1,10));
  let size=0;
  const entries=[];
  for(const file of files){
    only(file,'path text');
    const {path,text}=file;
    // Bounded plain ustar names. No extensions, links, glob syntax,
    // options, absolute names, package installation or path guessing.
    ensure(typeof path==='string'&&path.length<=96&&/^[a-zA-Z0-9_@. /-]+$/.test(path)&&
      /\.(?:[cm]?[jt]s|json)$/.test(path)&&typeof text==='string'&&text.length<=96000);
    sourceText(text);
    size+=Buffer.byteLength(text);
    ensure(size<=240000);
    entries.push([path,sha(Buffer.from(text))]);
  }
  checkoutPaths(files.map(file=>({name:file.path})));
  ensure(files.some(file=>file.path===testPath)&&/\.[cm]?[jt]s$/.test(testPath));
  const inputsDigest=digest(['rig.node-inputs.v1',entries]);
  const slot=digest(['rig.node-job.v1',projectId,attemptId,epoch,stage,checkId]);
  const jobDigest=digest([slot,packetDigest,inputsDigest,testPath,maxSeconds,maxOutputBytes]);
  return {version,projectId,packetDigest,attemptId,epoch,stage,checkId,maxSeconds,maxOutputBytes,inputsDigest,slot,jobDigest};
}
export type JobPin=ReturnType<typeof supervisorJob>;
export type Review=JobPin&{runId:string;requestedAt:number;supervisorDigest:string};
export type Admission={
  version:1;runId:string;jobDigest:string;supervisorDigest:string;approvalId:string;
  runtimeDigest:string;reviewDigest:string;endpoint:'system-socket'|'docker-desktop-socket';expiresAt:number;
};
export type Authority={
  // Supplied only by trusted installation code. consume must atomically
  // spend a reviewed non-reusable grant. No HTTP or model grants here.
  consume:(request:Review)=>Admission|undefined;
  current:(lease:Admission)=>boolean;
};
export function validateLease(lease:Admission,r:Review){
  only(lease,'version runId jobDigest supervisorDigest approvalId runtimeDigest reviewDigest endpoint expiresAt');
  ensure(lease.version===1&&lease.runId===r.runId&&lease.jobDigest===r.jobDigest&&
    lease.supervisorDigest===r.supervisorDigest&&id(lease.approvalId)&&
    hash(lease.runtimeDigest)&&hash(lease.reviewDigest)&&
    ['system-socket','docker-desktop-socket'].includes(lease.endpoint)&&
    integer(lease.expiresAt,r.requestedAt+1,r.requestedAt+300000));
}

export type Diagnostic={class:'passed'|'failed'|'incomplete';tests:number;passed:number;failed:number;
  location?:{path:string;line:number;column:number}};

// Only the fixed Node TAP reporter's final counters are retained. This
// describes output, not independent proof of test quality or coverage.
export function diagnostic(job:NodeJob,output:Uint8Array,exitCode:number):Diagnostic{
  const text=new TextDecoder('utf-8',{fatal:true}).decode(output);
  const incomplete:Diagnostic={class:'incomplete',tests:0,passed:0,failed:0};
  const report=/^1\.\.([1-9][0-9]{0,5})\n# tests \d+\n# suites \d+\n# pass \d+\n# fail \d+\n# cancelled \d+\n# skipped \d+\n# todo \d+\n# duration_ms \d+(?:\.\d+)?\n?$/m.exec(text);
  if(!report||report.index+report[0].length!==text.length||!text.startsWith('TAP version 13\n')||
    (text.match(/^1\.\./gm)??[]).length!==1)return incomplete;
  const results=[...text.matchAll(/^(not )?ok ([1-9][0-9]*) - (.+)$/gm)];
  if(results.length!==Number(report[1])||results.some((row,i)=>Number(row[2])!==i+1)||
    results.some(row=>row[1])!==(exitCode===1))return incomplete;
  // Node can report a file with no explicit test as a single success.
  if(results.length===1&&[job.testPath,'/workspace/'+job.testPath].includes(results[0][3]))return incomplete;
  const counts=['tests','pass','fail','cancelled','skipped','todo'].map(key=>{
    const rows=[...text.matchAll(new RegExp('^# '+key+' (0|[1-9][0-9]{0,5})$','gm'))];
    return rows.length===1?Number(rows[0][1]):-1;
  });
  const [tests,passed,failed,cancelled,skipped,todo]=counts;
  if(!tests||counts.some(n=>n<0)||cancelled||skipped||todo||
    tests!==passed+failed||exitCode!==Number(failed>0))return incomplete;
  const result:Diagnostic={class:failed?'failed':'passed',tests,passed,failed};
  if(failed&&visible.includes(job.checkId as typeof visible[number])){
    for(const match of text.matchAll(/(?:file:\/\/)?\/workspace\/([a-zA-Z0-9_@. /-]{1,96}):(\d{1,6}):(\d{1,6})/g)){
      const file=job.files.find(f=>f.path===match[1]);
      const line=Number(match[2]),column=Number(match[3]);
      const row=file?.text.split(/\r\n?|\n/)[line-1];
      if(file&&row!==undefined&&integer(column,1,row.length+1)){
        result.location={path:file.path,line,column};
        break;
      }
    }
  }
  return result;
}
