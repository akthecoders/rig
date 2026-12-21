import {digest,fail,only,type Data} from '../contracts.ts';
import {readCheckReport,reportFormat} from './check-evidence.ts';
import {parseGoSummary,parsePytestSummary,summarize,type Summary} from './json-test-reports.ts';
import {parseJUnitSummary} from './junit-reports.ts';

const footerKeys=['tests','suites','pass','fail','cancelled','skipped','todo','duration_ms'];
const invalid=():never=>fail(400,'Supply a complete flat Node TAP v13 report with matching test results and totals.');

export function parseTapSummary(text:string,cases?:string[]):Summary{
  if(typeof text!=='string'||text.length>256*1024||!text.isWellFormed()||/\0|\r(?!\n)/.test(text))invalid();
  const lines=text.split(/\r?\n/);
  if(lines.shift()!=='TAP version 13')invalid();
  let total=0,passed=0,failed=0,skipped=0,todo=0,plan:number|undefined;
  let heading:string|undefined,afterPoint=false,diagnostics=false,footerIndex=0;
  for(const line of lines){
    if(diagnostics){
      if(line==='  ...')diagnostics=false;
      else if((line&&!line.startsWith('  '))||/^  (?:type: ['"]?suite\b|failureType: ['"]?(?:testTimeoutFailure|cancelledByParent|testAborted|subtestsFailed)\b|code: ['"]?ERR_TEST_TIMEOUT\b)/.test(line))invalid();
      continue;
    }
    if(!line)continue;
    if(plan!==undefined){
      const field=/^# ([a-z_]+) (\S+)$/.exec(line);
      if(!field||field[1]!==footerKeys[footerIndex])return invalid();
      if(field[1]==='duration_ms'){
        if(!/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(field[2])||!Number.isFinite(Number(field[2])))invalid();
      }else if(field[2]!==String([total,0,passed,failed,0,skipped,todo][footerIndex]))invalid();
      footerIndex++;
      continue;
    }
    if(line==='  ---'&&afterPoint){
      diagnostics=true;
      afterPoint=false;
      continue;
    }
    afterPoint=false;
    if(line.startsWith('# Subtest: ')){
      if(heading!==undefined)invalid();
      heading=line.slice('# Subtest: '.length);
      continue;
    }
    if(line.startsWith('# ')){
      if(/^# (?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms|Bail out!|Interrupted while running:)(?:\s|$)/i.test(line)||
        /^# (?:timeout\b|timed out\b|\[?(?:output )?truncated\b)/i.test(line))invalid();
      continue;
    }
    if(line.startsWith('1..')){
      if(heading!==undefined||line!=='1..'+total)invalid();
      plan=total;
      continue;
    }
    const directiveAt=line.indexOf(' #');
    const point=/^(ok|not ok) ([1-9]\d*)(?: - (.*))?$/u.exec(directiveAt<0?line:line.slice(0,directiveAt));
    if(!point||point[2]!==String(total+1)||heading!==undefined&&heading!==(point[3]??''))return invalid();
    cases?.push(digest([point[3]??null]));
    heading=undefined;
    afterPoint=true;
    total++;
    if(directiveAt>=0){
      const directive=/^ # (SKIP|TODO)(?: .*)?$/iu.exec(line.slice(directiveAt));
      if(!directive)return invalid();
      if(directive[1].toUpperCase()==='SKIP')skipped++;
      else todo++;
    }else if(point[1]==='ok')passed++;
    else failed++;
  }
  if(diagnostics||plan===undefined||footerIndex!==footerKeys.length)invalid();
  return summarize(passed,failed,skipped+todo);
}

// The existing tapPreview/tapSave wire operations reparse the supplied bytes
// using the exact reviewed manifest on both calls. No format auto-detection.
export function buildTapReport(target:Data,selection:Data,raw:string,now:number,toolchain:string,scope:string[]=[]){
  only(target,'schemaVersion kind deliveryId revision bundleDigest manifestDigest contentDigest stage checks');
  only(selection,'stage checkId checkDigest observer receiptId observedAt diagnostic format');
  const {checks,...header}=target;
  const {stage,checkId,checkDigest,observer,receiptId,observedAt,diagnostic}=selection;
  if(stage!==header.stage||!Array.isArray(checks)||!checks.includes(checkId))
    fail(400,'Choose a check from this delivery stage.');
  if(!Number.isSafeInteger(now)||!Number.isSafeInteger(observedAt)||observedAt>now)
    fail(400,'Supply an observation time at or before the current time.');
  if(checkId==='build'||checkId==='typecheck')fail(400,'Choose a test check for this report.');
  if(typeof raw!=='string'||raw.length>65536||!raw.isWellFormed()||/\0|\r(?!\n)/.test(raw))
    fail(400,'Use a complete test report of at most 65,536 UTF-16 units.');
  const format=reportFormat(toolchain,selection.format);
  const cases:string[]=[];
  const summary=({'go-json':parseGoSummary,'pytest-json':parsePytestSummary,'node-tap':parseTapSummary,
    'junit-xml':parseJUnitSummary})[format](raw,cases);
  const {outcome,...totals}=summary;
  // Scope one sorted multiset to the private task/session. Keep repetitions,
  // but exclude locations, timings, outcomes, output and execution order.
  if(cases.length!==summary.total)fail(400,'The reported test identities do not match the total.');
  const caseSetDigest=digest(['delivery.test-cases.v1',scope,format,cases.sort()]);
  const parsed=readCheckReport(JSON.stringify({...header,observer,checks:[{checkId,checkDigest,outcome,receiptId,observedAt,
    diagnostic,testReport:{format,...totals,caseSetDigest}}]}));
  return {report:{schemaVersion:1,kind:'delivery-checks',...parsed},summary};
}
