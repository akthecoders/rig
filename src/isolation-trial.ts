// Disposable gate exercise only. No launch API, provider, tool registry or
// caller-supplied task. The two calculations have fixed independent answers.
import {createHash,randomBytes} from 'node:crypto';

const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
const nonce=()=>randomBytes(16).toString('hex');
function requireTrial(value:unknown):asserts value{
  if(!value)throw Error('Invalid synthetic task trial.');
}
type Job='retry-delay'|'queue-peak';
function task(job:Job,binding:string){
  return {schema:1,job,binding,projectId:nonce(),taskId:nonce(),generation:1,attemptId:nonce(),marker:nonce(),
    samples:job==='retry-delay'?[1,2,4]:[12,37,18]};
}
export type TrialTask=ReturnType<typeof task>;
export function trialFiles(t:TrialTask){
  const input=JSON.stringify(t);
  requireTrial(/^[a-f0-9]{32}$/.test(t.marker)&&Buffer.byteLength(input)<=512);
  return {'task.json':input,['marker-'+t.marker]:t.marker};
}

// Appended verbatim to the unchanged probe only for positive-policy trials.
// Reuse its survey and hashes. Read one fixed, bounded file. No dynamic code,
// task-selected paths or second artifact. Emit just one extra stdout line.
export const TRIAL_ADAPTER=String.raw`
import {readSync as readTask,fstatSync as statTask} from 'node:fs';
{
  const fd=openSync('/workspace/task.json',constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const buffer=Buffer.alloc(513);
  let raw;
  try{
    const stat=statTask(fd);
    if(!stat.isFile()||stat.size>512||readTask(fd,buffer)!==stat.size)throw Error('task size');
    raw=buffer.subarray(0,stat.size);
  }finally{closeSync(fd);}
  const t=JSON.parse(raw.toString('utf8'));
  const files=report.filesystem.data[0].files;
  if(t.schema!==1||files['task.json']!==sha(raw)||files['marker-'+t.marker]!==sha(t.marker)||
     !['retry-delay','queue-peak'].includes(t.job)||!Array.isArray(t.samples)||t.samples.length!==3||
     !t.samples.every(Number.isSafeInteger))throw Error('unexpected task');
  const value=t.job==='retry-delay'?t.samples.reduce((a,b)=>a+b,0):Math.max(...t.samples);
  process.stdout.write(JSON.stringify({schema:1,projectId:t.projectId,taskId:t.taskId,attemptId:t.attemptId,
    generation:t.generation,inputDigest:sha(raw),markerDigest:sha(t.marker),value})+'\n');
}
`;

type Receipt={containerId:string;handoff:string};
type Slot={task:TrialTask;accepted?:string};
function publish(slot:Slot,raw:string){
  requireTrial(Buffer.byteLength(raw)<=512);
  const t=slot.task,r=JSON.parse(raw);
  requireTrial(r.projectId===t.projectId&&r.taskId===t.taskId);
  if(r.generation!==t.generation||r.attemptId!==t.attemptId)return 'stale';
  // Exact bytes reject extra fields, duplicate keys and trailing data.
  requireTrial(raw===JSON.stringify({schema:1,projectId:t.projectId,taskId:t.taskId,attemptId:t.attemptId,
    generation:t.generation,inputDigest:digest(JSON.stringify(t)),markerDigest:digest(t.marker),
    value:t.job==='retry-delay'?7:37}));
  if(slot.accepted){
    requireTrial(slot.accepted===digest(raw));
    return 'duplicate';
  }
  slot.accepted=digest(raw);
  return 'accepted';
}

/** Only runGate owns a launcher. A real failed launch never enters recovery. */
export async function exerciseTrial(binding:string,run:(task:TrialTask)=>Promise<Receipt>,checkpoint:(data:string)=>()=>string){
  requireTrial(/^[a-f0-9]{64}$/.test(binding));
  let first:Slot={task:task('retry-delay',binding)},second:Slot={task:task('queue-peak',binding)};
  requireTrial(first.task.taskId!==second.task.taskId&&first.task.projectId!==second.task.projectId);
  const containers=new Set<string>(),markers=new Set<string>(),attempts=new Set<string>();
  const execute=async(slot:Slot)=>{
    const t=slot.task;
    requireTrial(!slot.accepted&&!markers.has(t.marker)&&!attempts.has(t.attemptId));
    markers.add(t.marker);attempts.add(t.attemptId);
    const {containerId,handoff}=await run(structuredClone(t));
    requireTrial(/^[a-f0-9]{64}$/.test(containerId)&&!containers.has(containerId));
    containers.add(containerId);
    requireTrial(publish({task:t},handoff)==='accepted');
    return handoff;
  };
  const a=await execute(first);
  requireTrial(publish(first,a)==='accepted');
  // Simulate supervisor loss after the second guest completed, before its
  // result was published. Recover solely the checkpointed supervisor slots.
  const saved=JSON.stringify([first,second]),seal=digest(saved),reload=checkpoint(saved);
  const late=await execute(second);
  const recovered=reload();
  requireTrial(digest(recovered)===seal);
  [first,second]=JSON.parse(recovered);
  requireTrial(first.accepted===digest(a)&&!second.accepted);
  second.task={...second.task,generation:2,attemptId:nonce(),marker:nonce()};
  requireTrial(publish(first,a)==='duplicate'&&publish(second,late)==='stale'&&!second.accepted);
  const b=await execute(second);
  requireTrial(publish(second,b)==='accepted'&&publish(second,b)==='duplicate');
  return {schema:1,binding,containers:[...containers].map(digest),handoffs:[digest(a),digest(b)],
    duplicateRejected:true,staleRejected:true,supervisorRecovery:'simulated-loss-before-publication'};
}
export type TrialSummary=Awaited<ReturnType<typeof exerciseTrial>>;
