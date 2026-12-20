// Worker isolation gate entry point. Exit status is 0 only when the gate passes.
// `node src/gate.ts` verifies and prints a summary; `--record` also writes docs/evidence.
// `--tasks` adds fixed calculations and simulated supervisor loss before publication.
import {recordGate,runGate} from './isolation.ts';

const args=process.argv.slice(2);
if(args.some(arg=>arg!=='--record'&&arg!=='--tasks')||new Set(args).size!==args.length)
  throw Error('Usage: node src/gate.ts [--tasks] [--record]');
const result=await runGate({tasks:args.includes('--tasks')});
if(args.includes('--record'))recordGate(result);
const summary={
  verdict:result.verdict,
  requestedMode:result.requestedMode,
  recordedAt:result.recordedAt,
  guest:result.guest,
  problems:result.problems,
  taskTrial:result.taskTrial,
  trialDigest:result.trialDigest,
  hardenedRun:Object.fromEntries(result.positive.map(c=>[c.name,c.ok?'pass':'FAIL: '+c.detail])),
  negativeControls:Object.fromEntries(result.negativeControls.map(c=>[c.id,{rejected:c.rejected,detectorProven:c.detectorProven,failedChecks:c.failedChecks}]))
};
console.log(JSON.stringify(summary,null,2));
process.exitCode=result.verdict==='passed'?0:1;
