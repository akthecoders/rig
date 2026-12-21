import {decodeProvider,digest,fail,isRecord,only} from '../contracts.ts';

export type Summary={outcome:'failed'|'passed'|'unavailable';total:number;passed:number;failed:number;skipped:number};
export function summarize(passed:number,failed:number,skipped:number):Summary{
  const total=passed+failed+skipped;
  return {outcome:failed?'failed':skipped||!total?'unavailable':'passed',total,passed,failed,skipped};
}

// Decode timings as finite fractions while retaining duplicate-key, depth and
// Unicode checks. Neither importer interprets log text as test results.
type GoTest={paused:boolean;parent?:GoTest;children:number;failedChild:boolean};
type GoPackage={running:Map<string,GoTest>;closed:boolean;completed:number;failed:boolean};
function invalidGo():never{
  fail(400,'Supply complete go test -json output with a start and matching final result for every package and test.');
}
const goName=(name:unknown):name is string=>typeof name==='string'&&!!name&&!/[\s\p{Cc}]/u.test(name);
const interrupted=/^[ \t]*(?:panic: test timed out\b|signal: (?:interrupt|killed|terminated)\b|(?:context |test run )?cancell?ed\b|\[?(?:output )?truncated\b)/im;
export function parseGoSummary(text:string,cases?:string[]):Summary{
  const packages=new Map<string,GoPackage>();
  let passed=0,failed=0,skipped=0;
  for(const line of text.split(/\r?\n/)){
    if(!line.trim())continue;
    const event=decodeProvider(line);
    const {Package:name,Action:action,Time:time,Test:test,Elapsed:elapsed}=event;
    if(!goName(name)||time!==undefined&&(typeof time!=='string'||!Number.isFinite(Date.parse(time))))invalidGo();
    const fields='Time Package Action';
    const pkg=packages.get(name);
    if(action==='start'){
      only(event,fields);
      if(pkg)invalidGo();
      packages.set(name,{running:new Map(),closed:false,completed:0,failed:false});
      continue;
    }
    if(!pkg||pkg.closed||test!==undefined&&!goName(test))invalidGo();
    const current=pkg.running.get(test);
    if(action==='output'){
      only(event,fields+' Test Output');
      if(typeof event.Output!=='string'||test!==undefined&&!current||interrupted.test(event.Output))invalidGo();
      continue;
    }
    if(action==='run'){
      only(event,fields+' Test');
      if(!test||current)invalidGo();
      // A subtest name can itself contain slashes. Bind the longest active
      // enclosing name. A later run of the same completed test is a new result.
      let parent:GoTest|undefined;
      if(test.includes('/')){
        let length=0;
        for(const [key,entry] of pkg.running){
          if(key.length>length&&test.startsWith(key+'/')){parent=entry;length=key.length}
        }
        if(!parent||parent.paused)invalidGo();
        parent.children++;
      }
      pkg.running.set(test,{paused:false,parent,children:0,failedChild:false});
      continue;
    }
    if(action==='pause'||action==='cont'){
      only(event,fields+' Test');
      if(!current||current.paused===(action==='pause'))invalidGo();
      current.paused=action==='pause';
      continue;
    }
    if(action==='attr'||action==='artifacts'){
      if(!current||current.paused)invalidGo();
      if(action==='attr'){
        only(event,fields+' Test Key Value');
        if(!goName(event.Key)||event.Value!==undefined&&typeof event.Value!=='string')invalidGo();
      }else{
        only(event,fields+' Test Path');
        if(typeof event.Path!=='string'||!event.Path)invalidGo();
      }
      continue;
    }
    only(event,fields+' Test Elapsed');
    if(!['pass','fail','skip'].includes(action)||elapsed!==undefined&&(typeof elapsed!=='number'||elapsed<0))invalidGo();
    if(test===undefined){
      // A build error, crash or cancellation alone cannot substantiate a
      // failed test. An empty package contributes one unavailable result.
      if(pkg.running.size||pkg.failed!==(action==='fail')||action==='skip'&&pkg.completed)invalidGo();
      if(!pkg.completed){skipped++;cases?.push(digest([name,null]))}
      pkg.closed=true;
      continue;
    }
    if(!current||current.paused||current.children||current.failedChild&&action!=='fail')invalidGo();
    if(current.parent){
      current.parent.children--;
      if(action==='fail')current.parent.failedChild=true;
    }
    pkg.running.delete(test);
    pkg.completed++;
    cases?.push(digest([name,test]));
    if(action==='fail'){failed++;pkg.failed=true}
    else if(action==='pass')passed++;
    else skipped++;
  }
  if(!packages.size||[...packages.values()].some(pkg=>!pkg.closed))invalidGo();
  return summarize(passed,failed,skipped);
}

function invalidPytest():never{
  fail(400,'Supply a full pytest-json-report with all collected tests, complete stages, matching totals and exit code.');
}
function phase(value:unknown){
  if(!isRecord(value)||!['passed','failed','skipped'].includes(value.outcome)||
    value.duration!==undefined&&(typeof value.duration!=='number'||value.duration<0))invalidPytest();
  return value.outcome;
}
export function parsePytestSummary(text:string,cases?:string[]):Summary{
  const report=decodeProvider(text);
  only(report,'created duration exitcode root environment summary tests collectors warnings');
  const {summary,tests,collectors,exitcode}=report;
  if(!isRecord(summary)||!Array.isArray(tests)||summary.total!==tests.length||summary.collected!==tests.length||
    summary.deselected!==undefined&&summary.deselected!==0)invalidPytest();
  if(collectors!==undefined&&(!Array.isArray(collectors)||collectors.some(c=>!isRecord(c)||c.outcome!=='passed')))invalidPytest();
  const counts={passed:0,failed:0,error:0,skipped:0,xfailed:0,xpassed:0};
  only(summary,'total collected deselected '+Object.keys(counts).join(' '));
  const seen=new Set<string>();
  for(const test of tests){
    if(!isRecord(test)||typeof test.nodeid!=='string'||!test.nodeid.trim()||seen.has(test.nodeid))invalidPytest();
    seen.add(test.nodeid);
    cases?.push(digest([test.nodeid]));
    const setup=phase(test.setup),teardown=phase(test.teardown);
    if(setup!=='passed'&&test.call!==undefined)invalidPytest();
    const call=setup==='passed'?phase(test.call):undefined;
    const outcome=setup==='failed'||teardown==='failed'?'error':call==='failed'?'failed':
      [setup,call,teardown].includes('skipped')?(test.outcome==='xfailed'?'xfailed':'skipped'):
      test.outcome==='xpassed'?'xpassed':'passed';
    if(test.outcome!==outcome)invalidPytest();
    counts[outcome]++;
  }
  for(const [key,count] of Object.entries(counts)){
    if(summary[key]!==count&&(count||summary[key]!==undefined))invalidPytest();
  }
  const failed=counts.failed+counts.error;
  if(exitcode!==(failed?1:tests.length?0:5))invalidPytest();
  return summarize(counts.passed,failed,counts.skipped+counts.xfailed+counts.xpassed);
}
