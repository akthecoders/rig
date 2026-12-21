import {decodeIntegerRecord, digest, fail, isRecord, only, textField, type Data} from '../contracts.ts';
import {readPipeline} from '../delivery/correlation.ts';
import {readGitHubRun} from '../delivery/github-actions.ts';
import {isGitObjectId} from '../delivery/git-index.ts';
import type {PullBasis} from '../delivery/pull-observation.ts';
import {directTarget} from './index.ts';
import {relayBytes} from './relay.ts';
import {preserveConnectorPause} from '../connector-pacing.ts';

export type ActionsTarget = {
  provider:'github_actions'; port:number; project:string; runId:string; workflowId:string; attempt:number;
};

function invalid(): never {
  fail(400, 'Choose one GitHub Actions workflow run bound to the reviewed pull request and complete version 2 history.');
}

function positive(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) invalid();
  return value;
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || String(positive(Number(value))) !== value) invalid();
  return value;
}

// Accept the same repository and loopback port grammar as the reviewed PR
// reader. No URL from an attachment or relay can select the destination.
function path(target: ActionsTarget) {
  only(target, 'provider port project runId workflowId attempt');
  const {provider, port, project, runId, workflowId, attempt} = target;
  if (provider !== 'github_actions' || positive(attempt) > 32) invalid();
  identifier(workflowId);
  const number = Number(identifier(runId));
  directTarget({provider:'github_pull', port, project, number});
  // Reading an attempt-specific URL could conceal a rerun.
  return '/repos/'+project+'/actions/runs/'+runId;
}

export function actionsEndpoint(target: ActionsTarget) {
  return 'http://127.0.0.1:'+target.port+path(target);
}

// Internal only. The caller supplies the same private CI attachment used
// for the current PullBasis, after policy, proof and CI correlation checks.
export function actionsBasis(pull: PullBasis, text: string) {
  const pipeline = readPipeline(text);
  if (!('githubActions' in pipeline) || pipeline.githubActions?.schemaVersion !== 2 ||
      !pipeline.complete || digest(pipeline.target) !== digest(pull.target) ||
      pipeline.observedAt > positive(pull.evidenceAt)) invalid();
  const raw = decodeIntegerRecord(text);
  const {runId, workflowId, attempt, created, start, updated, status, conclusion} =
    readGitHubRun(raw.currentRun, pull.target, pipeline.observedAt);
  const latest = pipeline.githubActions.history.at(-1);
  if (!latest || latest.attempt !== attempt) invalid();
  // readPipeline has checked these optional identities across all attempts.
  // Retain the pins even if only an earlier export included them.
  const runs: Data[] = [raw.currentRun, ...raw.attempts.map((row: Data) => row.run)];
  const workflowPath = runs.find(run => run.path !== undefined)?.path;
  const runNumber = runs.find(run => run.run_number !== undefined)?.run_number;
  const pullId = runs.find(run => run.pull_requests[0].id !== undefined)?.pull_requests[0].id;
  if (pullId !== undefined && String(pullId) !== pull.recordId) invalid();
  const snapshot = {runId, workflowId, created, attempt, start, updated, status, conclusion,
    jobs:latest.totalCount, observedAt:pipeline.observedAt,
    pathPin:workflowPath === undefined ? undefined : digest(workflowPath),
    runNumber:runNumber === undefined ? undefined : positive(runNumber)};
  return {...pull, snapshot, pin:digest(['delivery.actions-read.v1', pull.pin, snapshot])};
}

export type ActionsBasis = ReturnType<typeof actionsBasis>;

export function actionsTarget(basis: ActionsBasis, port: unknown): ActionsTarget {
  const {runId, workflowId, attempt} = basis.snapshot;
  const target: ActionsTarget = {provider:'github_actions', port:positive(port), project:basis.target.repository,
    runId, workflowId, attempt};
  path(target);
  return target;
}

function side(value: unknown, width: number) {
  if (!isRecord(value) || !isGitObjectId(value.sha) || value.sha.length !== width) invalid();
  const ref = textField(value.ref, 120);
  if (!ref.split('/').every(part => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part) &&
      !part.endsWith('.') && !part.endsWith('.lock') && !part.includes('..'))) invalid();
  return {ref, sha:value.sha};
}

// A run observation does not establish branch tips, job membership, tested
// bases, artifacts, release health or permission to publish or retry.
export function compareActionsObservation(basis: ActionsBasis, input: unknown, now = Date.now()) {
  if (!isRecord(input)) invalid();
  only(input, 'version observedAt run');
  const {run} = input, observedAt = positive(input.observedAt);
  if (input.version !== 1 || !isRecord(run) || 'error' in run || 'errors' in run ||
      !Array.isArray(run.pull_requests) || run.pull_requests.length !== 1 || !isRecord(run.pull_requests[0])) invalid();
  const {target, snapshot, ciStatus} = basis;
  const pr = run.pull_requests[0], width = target.headCommit.length;
  const base = side(pr.base, width), head = side(pr.head, width);
  // Allow the two ref names and SHAs to differ for comparison. All other
  // identity checks, including the head repository, still use the review.
  const current = readGitHubRun(run, {...target, base:base.ref, baseCommit:base.sha,
    head:head.ref, headCommit:head.sha}, observedAt);
  const {runId, workflowId, created, attempt, start, updated, status:runStatus, conclusion} = current;
  const recordId = pr.id === undefined ? undefined : String(positive(pr.id));
  const pathPin = run.path === undefined ? undefined : digest(textField(run.path, 512));
  const number = run.run_number === undefined ? undefined : positive(run.run_number);
  if (runId !== snapshot.runId || workflowId !== snapshot.workflowId || created !== snapshot.created ||
      (basis.recordId !== undefined && recordId !== basis.recordId) ||
      (snapshot.pathPin !== undefined && pathPin !== snapshot.pathPin) ||
      (snapshot.runNumber !== undefined && number !== snapshot.runNumber) ||
      (run.html_url !== undefined && run.html_url !== 'https://github.com/'+target.repository+'/actions/runs/'+runId))
    invalid();
  const common = {version:1, origin:'supplied_relay', ciStatus, reviewedAttempt:snapshot.attempt,
    reviewedStatus:snapshot.status, reviewedConclusion:snapshot.conclusion, reviewedUpdatedAt:snapshot.updated,
    reviewedJobs:snapshot.jobs, submissionAllowed:false, retryAllowed:false, applicationAllowed:false,
    executionAllowed:false, effects:[]} as const;
  if (!Number.isSafeInteger(now) || observedAt > now || observedAt < Math.max(now-60_000, basis.evidenceAt) ||
      snapshot.observedAt < now-86_400_000)
    return {...common, status:'unknown' as const, reason:'Refresh the supplied history and collect a current observation after the branch evidence.'};
  const refsMatch = base.ref === target.base && head.ref === target.head;
  const baseMoved = base.sha !== target.baseCommit, headMoved = head.sha !== target.headCommit;
  const result = <S extends 'reported_match'|'needs_review'|'rerun'|'retargeted'|'moved'|'changed'|'older'>(status: S, reason: string) =>
    ({...common, status, reason, observedAt, attempt, runStatus, conclusion, startedAt:start, updatedAt:updated,
      refsMatch, baseMoved, headMoved});
  if (attempt < snapshot.attempt || updated < snapshot.updated)
    return result('older', 'The relay reports an earlier attempt or update. Refresh the run and its complete history.');
  if (attempt > snapshot.attempt)
    return result('rerun', 'The relay reports another attempt. Review the complete history including any new failures.');
  if (!refsMatch) return result('retargeted', 'The workflow run names different pull request branches.');
  if (baseMoved || headMoved) return result('moved', 'The workflow run reports different pull request commits.');
  if (updated !== snapshot.updated || start !== snapshot.start || runStatus !== snapshot.status ||
      conclusion !== snapshot.conclusion)
    return result('changed', 'Timing or outcome changed for this attempt. Review a fresh export including jobs.');
  if (ciStatus !== 'reported_pass' || conclusion !== 'success')
    return result('needs_review', 'The run fields match. Supplied CI evidence still needs review.');
  return result('reported_match', 'The relay reports matching run fields. Job and build evidence remains supplied separately.');
}

export type ActionsObservation = ReturnType<typeof compareActionsObservation>;

export async function readActionsObservation(target: ActionsTarget, basis: ActionsBasis, abort: AbortSignal, scope?:string) {
  const route = path(target);
  if (digest(target) !== digest(actionsTarget(basis, target.port))) invalid();
  const signal = AbortSignal.any([abort, AbortSignal.timeout(4000)]);
  try {
    signal.throwIfAborted();
    const bytes = await relayBytes(target.port, route, signal, scope);
    signal.throwIfAborted();
    const raw = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes);
    const result = compareActionsObservation(basis, decodeIntegerRecord(raw));
    signal.throwIfAborted();
    return result;
  } catch (error) {
    preserveConnectorPause(error,signal);
    fail(503, 'The local relay did not supply a complete GitHub Actions comparison for the reviewed run.');
  }
}
