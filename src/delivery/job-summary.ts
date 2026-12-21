import type {Receipt} from '../isolation/supervisor.ts';
import {hash,integer,type NodeJob} from '../isolation/supervisor-policy.ts';
import type {VerificationInput} from './node-verification.ts';

// This projection is for an operator reading a current, exact review.
// Withheld cases stay opaque even when repeated during the visible re-test.
// Never surface arbitrary exception text or guest paths on a status read.
export function jobSummary(input:VerificationInput,{stage,checkId,receipt}:Pick<NodeJob,'stage'|'checkId'>&{receipt?:Receipt}){
  const status=receipt?.status??'waiting',detail=receipt?.diagnostic;
  const result=detail?.class;
  const safe={stage,status,...(result&&{result})};
  if(!receipt||receipt.evidence!=='admitted'||stage==='withheld'||checkId!=='unit'&&checkId!=='contract')return safe;
  const check=input.checks.find(c=>c.checkId===checkId);
  const {exitCode,startedAt,stoppedAt,outputBytes,outputDigest,jobDigest,runId}=receipt;
  if(!check||!hash(jobDigest)||!integer(exitCode,0,255)||!integer(startedAt,1)||!integer(stoppedAt,startedAt)||
    !integer(outputBytes,0,Math.floor(input.maxOutputBytes/input.maxSteps))||!hash(outputDigest)||!detail||
    ![detail.tests,detail.passed,detail.failed].every(n=>integer(n,0,999999))||
    detail.passed+detail.failed!==detail.tests||!['completed','blocked'].includes(status))return safe;
  const {tests,passed,failed,location}=detail;
  function highlight(){
    if(!location||result!=='failed')return;
    const {path,line,column}=location;
    if(!integer(line,1,999999)||!integer(column,1,999999))return;
    const source=input.candidate.exact.files.find(f=>f.name===path);
    if(source)return {input:'source',fileId:source.fileId,line,column};
    if(path===check!.path)return {input:'check',line,column};
    const index=input.support.findIndex(f=>f.path===path);
    if(index!==-1)return {input:'support',index,line,column};
  }
  const at=highlight();
  return {...safe,observation:{version:1,runId,jobDigest,checkId,exitCode,durationMs:stoppedAt-startedAt,
    outputBytes,outputDigest,tests,passed,failed,...(at&&{location:at})}};
}
