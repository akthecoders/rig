// Offline review only. No private keys, worker I/O, Docker calls, key
// installation, trust switches or release publication are available here.
import {createPublicKey,verify} from 'node:crypto';
import {constants,closeSync,fstatSync,openSync,readSync} from 'node:fs';
import {z} from 'zod';
import {canonical,decodeIntegerRecord,digest,only,type Data} from '../src/contracts.ts';
import {evidencePath,gateStatus} from '../src/isolation.ts';
import {fixedJobSigningBytes,fixedJobSubject,reviewCommitment,reviewControls,reviewRoot} from '../src/isolation/installation.ts';
import {reviewBuild} from '../src/isolation/review-build.ts';
import {ensure,sha,supervisorDigest} from '../src/isolation/supervisor-policy.ts';
import {privatePipe} from './private-pipe.ts';

const denied={version:1 as const,executionAllowed:false as const,trustInstalled:false as const};
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const publicKey=z.string().regex(/^[A-Za-z0-9+/]{59}=$/);
const enrollment=z.strictObject({
  installationId:z.uuidv4(),projectId:z.uuidv4(),endpoint:z.enum(['system-socket','docker-desktop-socket']),
  operatorSpki:publicKey,reviewerSpki:publicKey,anchor:hash,runtimeDigest:hash,buildDigest:hash,supervisorDigest:hash
});
function key(value:string){
  const bytes=Buffer.from(publicKey.parse(value),'base64');
  const result=createPublicKey({format:'der',type:'spki',key:bytes});
  ensure(result.asymmetricKeyType==='ed25519'&&result.export({format:'der',type:'spki'}).toString('base64')===value);
  return result;
}
function gateRecord(){
  const fd=openSync(evidencePath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=fstatSync(fd);
    ensure(stat.isFile()&&stat.nlink===1&&stat.size>0&&stat.size<=256*1024);
    const raw=Buffer.alloc(stat.size+1);
    ensure(readSync(fd,raw)===stat.size);
    return decodeIntegerRecord(new TextDecoder('utf-8',{fatal:true}).decode(raw.subarray(0,-1)));
  }finally{closeSync(fd)}
}

export function workerManifest(){
  const build=reviewBuild(),gate=gateStatus();
  const measured=gate.state==='passed'?gateRecord():undefined;
  return {...denied,build,rootStatus:reviewRoot(),
    checkoutPackage:build.platform!=='linux'?'linux-required':
      build.native.checkoutBrokerSha256?'present':'broker-missing',
    supervisorDigest:supervisorDigest(),gate:gate.state,controls:reviewControls,
    ...(measured&&hash.safeParse(measured.runtimeDigest).success&&
      {recorded:{runtimeDigest:measured.runtimeDigest,mode:measured.requestedMode,endpoint:measured.guest.endpoint}})};
}

const reports=z.strictObject({
  observedAt:z.number().int().positive(),
  checks:z.array(z.strictObject({control:z.enum(reviewControls),result:z.literal('passed'),reportSha256:hash,
    reportBase64:z.string().min(4).max(128*1024)})).length(reviewControls.length)
});
const basic='version action installation';
export function inspectWorker(input:Data){
  const {version,action}=input;
  ensure(version===1&&['identify','prepare','verify'].includes(action));
  only(input,basic+(action==='identify'?'':' epoch issuedAt expiresAt reports'+(action==='verify'?' signatures':'')));
  const {operatorSpki,reviewerSpki,anchor,buildDigest,supervisorDigest:supervisor,...target}=enrollment.parse(input.installation);
  const actor={...target,operatorKey:key(operatorSpki),reviewerKey:key(reviewerSpki)};
  const subject=fixedJobSubject(actor,anchor);
  ensure(subject.buildDigest===buildDigest&&subject.supervisorDigest===supervisor&&operatorSpki!==reviewerSpki);
  const subjectDigest=digest(subject);
  if(action==='identify')return {...denied,rootStatus:reviewRoot(target.installationId),subject,subjectDigest,controls:reviewControls};
  const {epoch,issuedAt,expiresAt}=input;
  const gate=gateRecord();
  ensure(gateStatus().state==='passed'&&gate.requestedMode==='tasks'&&gate.runtimeDigest===target.runtimeDigest&&
    gate.guest?.endpoint===target.endpoint&&Date.parse(gate.recordedAt)<=issuedAt&&
    issuedAt<=Date.now()&&Date.now()<expiresAt);
  const {observedAt,checks}=reports.parse(input.reports);
  ensure(observedAt>=Date.parse(gate.recordedAt));
  const reviewEvidence={version:1,subjectDigest,epoch,observedAt,checks:checks.map(({reportBase64,...row})=>{
    const bytes=Buffer.from(reportBase64,'base64');
    try{
      ensure(bytes.length&&bytes.toString('base64')===reportBase64&&sha(bytes)===row.reportSha256);
      return row;
    }finally{bytes.fill(0)}
  })};
  const reviewEvidenceDigest=reviewCommitment(reviewEvidence,subject,epoch,issuedAt);
  const statement={...subject,epoch,issuedAt,expiresAt,reviewEvidenceDigest};
  const owner=fixedJobSigningBytes(statement,'owner'),independent=fixedJobSigningBytes(statement,'independent');
  ensure(supervisorDigest()===supervisor&&Date.now()<expiresAt);
  if(action==='prepare')return {...denied,rootStatus:reviewRoot(target.installationId,epoch),statement,reviewEvidence,
    signingBytes:{owner:owner.toString('base64'),independent:independent.toString('base64')}};
  const {ownerSpki,independentSpki,ownerSignature,independentSignature}=input.signatures;
  only(input.signatures,'ownerSpki independentSpki ownerSignature independentSignature');
  ensure(new Set([operatorSpki,reviewerSpki,ownerSpki,independentSpki]).size===4);
  for(const [spki,value,bytes] of [[ownerSpki,ownerSignature,owner],[independentSpki,independentSignature,independent]] as const){
    ensure(typeof value==='string'&&value.length===88);
    const signature=Buffer.from(value,'base64');
    ensure(signature.length===64&&signature.toString('base64')===value&&verify(null,bytes,key(spki),signature));
  }
  const declaration={statement,ownerSignature,independentSignature};
  // A match to supplied public keys cannot install trust in the application.
  return {...denied,rootStatus:reviewRoot(target.installationId,epoch,{ownerSpki,independentSpki}),signaturesMatch:true,signers:[sha(Buffer.from(ownerSpki,'base64')),sha(Buffer.from(independentSpki,'base64'))],
    declaration:canonical(declaration),declarationDigest:digest(declaration),reviewEvidence};
}

if(import.meta.main){
  try{
    const output=process.argv.length===3&&process.argv[2]==='--manifest'?workerManifest():
      inspectWorker(await privatePipe(1536*1024));
    process.stdout.write(JSON.stringify(output)+'\n');
  }catch{
    process.stderr.write('Worker review is incomplete. Check the package, gate, exact observations and independent signatures.\n');
    process.exitCode=1;
  }
}
