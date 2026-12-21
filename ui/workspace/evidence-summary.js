import {esc} from './views.js';

const words=value=>String(value??'unknown').replaceAll('_',' ');
const badge=status=>`<span class="ad-status" data-result="${esc(status)}">${esc(words(status))}</span>`;
const fields=entries=>`<dl class="ad-digests">${entries.map(([label,value])=>
  `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`).join('')}</dl>`;
const unknown='Unreported';
function time(value){
  if(!Number.isSafeInteger(value)||value<1||value>253402300799999)return unknown;
  return new Date(value).toISOString().replace('T',' ').replace('Z',' UTC');
}

function reportSummary(report){
  return `<div class="ad-note" data-rollout-report>
    <div class="ad-row"><strong class="ad-wrap">${esc(report.observer)}</strong>${badge(report.status)}</div>
    <small>${esc(time(report.observedAt))}</small>
    <p class="ad-wrap">${esc(report.reason)}</p>
    <details><summary>Report identifiers</summary>
      ${fields([['Receipt',report.receiptId],['File',report.fileId],['Stamp',report.sourceDigest]])}
    </details>
  </div>`;
}

function reading(signal,cohort){
  const samples=signal.sampleCounts?.[cohort];
  if(signal.missing.includes(cohort))return 'Missing';
  const count=`${samples} ${samples===1?'sample':'samples'}`;
  if(signal.insufficient.includes(cohort))return `Below minimum · ${count}`;
  const value=signal.values?.[cohort]?.value;
  return value==null?unknown:`${value} · ${count}`;
}

// Keep observations separate even if the reported values agree. A missing
// cohort or a reading excluded by the sample floor has no comparable value.
function objectiveSummary(objective,reports){
  const direction=objective.direction==='atMost'?'≤':'≥';
  return `<details class="ad-card">
    <summary class="ad-wrap">${esc(objective.name)} · ${esc(words(objective.status))}</summary>
    <p>Target ${direction} ${esc(objective.limit)} · Maximum regression ${esc(objective.maxRegression)}</p>
    ${reports.map(report=>{
      const signal=report.signals.find(row=>row.name===objective.name);
      return `<div><strong class="ad-wrap">${esc(report.observer)} · ${esc(report.receiptId)}</strong>
        ${signal?`<small>${esc(words(signal.status))}</small>
          ${fields([['Candidate',reading(signal,'candidate')],['Baseline',reading(signal,'baseline')],['Control',reading(signal,'control')]])}`:
          `<small>No comparison · ${esc(words(report.status))}</small>`}
      </div>`;
    }).join('')}
  </details>`;
}

export function rolloutSummary(release){
  const rollout=release?.rollout;
  if(!rollout)return '';
  const {reports,objectives,requiredObservers,status,coverageComplete,repeated}=rollout;
  const complete=reports.filter(row=>row.complete).length;
  const {correlation,minimumSamples}=release;
  return `<section class="ad-stack" data-rollout-status="${esc(status)}">
    <div class="ad-row"><h4>Supplied staging reports</h4>${badge(status)}</div>
    <p class="ad-wrap">Supplied labels · Declared stage ${esc(rollout.declaredStage)} · Release environment ${esc(correlation?.environment??'unbound')} · Service ${esc(correlation?.service??'unbound')}</p>
    <p>Reports with complete readings · ${complete} of ${reports.length}. At least ${esc(requiredObservers)} distinct observers required.</p>
    ${repeated.length?`<p class="ad-caution">Repeated evidence · ${esc(repeated.map(words).join(', '))}. Compare the original receipts and select separate reports.</p>`:''}
    <small>Coverage ${coverageComplete?'complete':'incomplete'}${minimumSamples!=null?` · Minimum ${esc(minimumSamples)} samples per cohort and objective`:''}</small>
    ${correlation?`<details><summary class="ad-wrap">Windows · ${esc(correlation.service)} · ${esc(correlation.environment)}</summary>
      ${fields(['candidate','baseline','control'].map(key=>{
        const row=correlation[key];
        return [key[0].toUpperCase()+key.slice(1),`${row.deployment} · ${time(row.start)} – ${time(row.end)}`];
      }))}
    </details>`:''}
    ${reports.map(reportSummary).join('')}
    <h4>Objectives · ${objectives.length}</h4>
    ${objectives.map(objective=>objectiveSummary(objective,reports)).join('')}
    <small>Each report stands alone. Complete readings can disagree. Labels and stamps cannot verify staging, observer independence or a deployment. No rollout or rollback is authorized.</small>
  </section>`;
}

const runtimeIssues=new Map([
  ['different_runtime','Run identity or start times disagree'],
  ['different_stop','Stop times or reasons disagree'],
  ['different_usage','Resource counts disagree'],
  ['different_cleanup','Cleanup times disagree'],
  ['cancellation_after_stop','Cancellation was requested after the reported stop'],
  ['started_after_denial','A start and an admission denial were both reported'],
  ['commit_before_start','A commit was reported before the start'],
  ['time_limit','Elapsed time exceeds the limit'],
  ['step_limit','Step count exceeds the limit'],
  ['output_limit','Output exceeds the byte limit'],
  ['memory_limit','Peak memory exceeds the limit'],
  ['process_limit','Peak process count exceeds the limit'],
  ['stop_unconfirmed','Stop unconfirmed'],
  ['cleanup_unconfirmed','Cleanup unconfirmed'],
  ['usage_unreported','Usage unreported'],
  ['cancellation_unconfirmed','Cancellation unconfirmed'],
  ['runtime_reused','Run ID reused across attempts'],
  ['observation_reused','Observation receipt reused across attempts'],
  ['check_receipt_reused','Check receipt reused across attempts']
]);

function usageSummary(report,limits){
  const {elapsedMs,usage}=report;
  const counter=(value,limit,unit='')=>(value==null?unknown:value+unit)+
    (limit==null?'':' · limit '+limit+unit);
  const durationLimit=Number.isSafeInteger(limits.maxSeconds)?limits.maxSeconds*1000:undefined;
  return fields([
    ['Elapsed',counter(elapsedMs,durationLimit,' ms')],
    ['Steps',counter(usage?.steps,limits.maxSteps)],
    ['Output',counter(usage?.outputBytes,limits.maxOutputBytes,' bytes')],
    ['Peak memory',counter(usage?.peakMemoryBytes,limits.maxMemoryBytes,' bytes')],
    ['Peak processes',counter(usage?.peakProcesses,limits.maxProcesses)]
  ]);
}

export function runtimeSummary(result){
  const report=result?.runtimeEvidence,block=result?.runtimeBlock;
  if(!report||report.status==='unreported'&&!block)return '';
  const disputed=result.attemptHistory?.reasons?.includes('attempt_changed');
  const legacyCommit=result.legacyCheckpoint&&result.observations?.some(row=>row.kind==='effectCommitted');
  const issues=[...new Set([...report.issues,...(block?.issues??[])])];
  const messages=[...new Set([block?.message,report.message])].filter(text=>text&&text!==result.next?.message);
  const times=[['Run ID',report.runId],['Requested',time(report.requestedAt)],['Started',time(report.startedAt)]];
  if(report.cancelRequestedAt!=null)times.push(['Cancel request',time(report.cancelRequestedAt)]);
  times.push(['Stopped',time(report.stoppedAt)],['Cleaned up',time(report.cleanedAt)]);
  return `<section class="ad-card" data-runtime-status="${esc(report.status)}">
    <div class="ad-row"><h4>Supplied runtime evidence</h4>${badge(report.status)}</div>
    ${block?'<strong class="ad-caution" data-runtime-block>Runtime review required · Do not retry</strong>':''}
    ${disputed?'<p>Records disagree about the packet or request time. Inspect the individual receipts before comparing limits.</p>':''}
    ${messages.map(message=>`<p class="ad-wrap">${esc(message)}</p>`).join('')}
    ${issues.length?`<ul class="ad-plan">${issues.map(issue=>`<li>${esc(runtimeIssues.get(issue)??words(issue))}</li>`).join('')}</ul>`:''}
    ${report.runId?`<p>Reported stop · ${report.stopReason?esc(words(report.stopReason)):'unconfirmed'} · Cleanup ${report.cleanedAt?'reported':'unconfirmed'}</p>
      ${usageSummary(report,disputed?{}:result.recipe?.ceilings??result.policy??{})}
      <details><summary>Run and timestamps</summary>${fields(times)}</details>`:''}
    ${report.status==='incomplete'&&!legacyCommit&&result.attemptHistory?.status==='consistent'?'<p>Recover the original receipts for this attempt. Supply any missing facts as additional observations with new receipt IDs.</p>':''}
    <small>Private receipt comparison only. A cancellation request alone cannot confirm a stop. Execution and limit enforcement remain unverified.</small>
  </section>`;
}
