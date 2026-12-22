import {decodeObservation, decodeIntegerRecord, digest, fail, isRecord, only, textField, type Data, type ObservationPrecision} from '../contracts.ts';
import {assessRelease, readMetrics, readRelease} from './evidence.ts';
import {readGitHubActions} from './github-actions.ts';
import {githubBuildLink, readGitHubHistory} from './github-history.ts';
import {isGitObjectId} from './git-index.ts';
import {digestText, type PatchTarget} from './patch.ts';

const targetKeys = 'provider accountId repoId pullRequestId repository base head baseDigest headDigest baseCommit headCommit protectionRevision';
const day = 86400_000;
const origin = 'supplied_snapshot';
const states = ['passed','failed','pending','cancelled'];
const artifactId = /^sha256:[a-f0-9]{64}$/;

function label(value: unknown) {
  const label = textField(value, 120);
  if (label !== label.trim() || /[\p{Cc}\p{Cf}]/u.test(label)) fail(400, 'Use a bounded evidence label.');
  return label;
}

function opaque(value: unknown) {
  const key = textField(value, 120);
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:/@-]*$/.test(key)) fail(400, 'Use an opaque evidence identifier.');
  return key;
}

function date(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) fail(400, 'Provide an observation time.');
  return value;
}

function commit(value: unknown) {
  if (!isGitObjectId(value)) fail(400, 'Provide an exact Git commit identifier.');
  return value;
}

function rows(value: unknown, max: number): Data[] {
  if (!Array.isArray(value) || value.length > max || !value.every(isRecord)) fail(400, 'Provide bounded observation rows.');
  return value;
}

function target(row: unknown) {
  if (!isRecord(row)) fail(400, 'Provide a CI source and exact revision.');
  only(row, targetKeys);
  const {baseDigest, headDigest} = row;
  if (!digestText(baseDigest) || !digestText(headDigest)) fail(400, 'Bind each side of the change to exact snapshot bytes.');
  const baseCommit = commit(row.baseCommit), headCommit = commit(row.headCommit);
  if (baseCommit === headCommit || baseCommit.length !== headCommit.length) fail(400, 'Choose distinct comparable base and head commits.');
  return {provider: opaque(row.provider), accountId: opaque(row.accountId), repoId: opaque(row.repoId),
    pullRequestId: opaque(row.pullRequestId), repository: opaque(row.repository), base: opaque(row.base), head: opaque(row.head),
    baseDigest, headDigest, baseCommit, headCommit, protectionRevision: opaque(row.protectionRevision)};
}

function branchTip(row: unknown, exact: ObservationPrecision) {
  if (!isRecord(row)) fail(400, 'Provide each independent branch ref observation.');
  only(row, 'source provider accountId repoId repository ref commit observedAt');
  exact(row, ['observedAt']);
  if (row.source !== 'branch_ref') fail(400, 'Choose observations collected by reading the branch refs directly.');
  return {provider: opaque(row.provider), accountId: opaque(row.accountId), repoId: opaque(row.repoId),
    repository: opaque(row.repository), ref: opaque(row.ref), commit: commit(row.commit), observedAt: date(row.observedAt)};
}

export function readBranchPolicy(text: string) {
  const {input:row, exact} = decodeObservation(text);
  exact(row, ['schemaVersion', 'observedAt']);
  const tipsRequired = row.schemaVersion === 3;
  if (!tipsRequired && row.schemaVersion !== 2) fail(400, 'Choose a version 2 or 3 branch policy snapshot.');
  only(row, 'schemaVersion target requiredChecks observedAt' + (tipsRequired ? ' branchTips' : ''));
  if (!Array.isArray(row.requiredChecks) || !row.requiredChecks.length || row.requiredChecks.length > 32)
    fail(400, 'Provide a bounded required-check inventory.');
  const requiredChecks = row.requiredChecks.map(label);
  if (new Set(requiredChecks).size !== requiredChecks.length) fail(400, 'Provide distinct required checks.');
  const current = target(row.target);
  if (!tipsRequired) return {target: current, requiredChecks, observedAt: row.observedAt === undefined ? undefined : date(row.observedAt)};
  if (!isRecord(row.branchTips)) fail(400, 'Provide independent base and head branch ref observations.');
  only(row.branchTips, 'base head');
  return {target: current, requiredChecks, observedAt: date(row.observedAt),
    branchTips: {base: branchTip(row.branchTips.base, exact), head: branchTip(row.branchTips.head, exact)}};
}

function attempt(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 32)
    fail(400, 'Provide an attempt number between 1 and 32.');
  return value;
}

function entry(row: Data) {
  return {jobId: opaque(row.jobId), name: label(row.name), attempt: attempt(row.attempt)};
}

export function readPipeline(text: string) {
  const {input:row, exact} = decodeObservation(text);
  if (row.source === 'github_actions') {
    // Require literal integer IDs without changing accepted legacy snapshots.
    if (Buffer.byteLength(text) > 96_000) fail(413, 'Choose a smaller GitHub Actions export.');
    const parsed = decodeIntegerRecord(text), current = target(parsed.target);
    return parsed.schemaVersion === 2 ? readGitHubHistory(parsed, current) : readGitHubActions(parsed, current);
  }
  only(row, 'schemaVersion target complete observedAt inventory attempts build');
  exact(row, ['schemaVersion', 'observedAt']);
  if (row.schemaVersion !== 2) fail(400, 'Choose a version 2 correlation snapshot.');
  if (typeof row.complete !== 'boolean') fail(400, 'Report whether the provider inventory is complete.');
  const inventory = rows(row.inventory, 96).map(item => {
    only(item, 'jobId name attempt');
    exact(item, ['attempt']);
    return entry(item);
  });
  const attempts = rows(row.attempts, 96).map(item => {
    only(item, 'jobId name attempt runId baseCommit headCommit result receipt observedAt');
    exact(item, ['attempt', 'observedAt']);
    if (!states.includes(item.result)) fail(400, 'Provide a supported observed check state.');
    return {...entry(item), runId: opaque(item.runId), headCommit: commit(item.headCommit),
      ...(item.baseCommit === undefined ? {} : {baseCommit: commit(item.baseCommit)}),
      result: String(item.result), receipt: opaque(item.receipt), observedAt: date(item.observedAt)};
  });
  let build: {id:string; artifact:string; receipt:string} | undefined;
  if (row.build !== undefined) {
    if (!isRecord(row.build)) fail(400, 'Provide the CI build and immutable artifact.');
    only(row.build, 'id artifact receipt');
    const artifact = opaque(row.build.artifact);
    if (!artifactId.test(artifact)) fail(400, 'Bind the build to a SHA-256 artifact digest.');
    build = {id: opaque(row.build.id), artifact, receipt: opaque(row.build.receipt)};
  }
  return {target: target(row.target), observedAt: date(row.observedAt), complete: row.complete, inventory, attempts, build};
}

type BranchPolicy = ReturnType<typeof readBranchPolicy>;
type Pipeline = ReturnType<typeof readPipeline>;
type Release = ReturnType<typeof readRelease>;
type Metrics = ReturnType<typeof readMetrics>;

function hasGitHubHistory(pipeline: Pipeline): pipeline is ReturnType<typeof readGitHubHistory> {
  return 'githubActions' in pipeline && pipeline.githubActions?.schemaVersion === 2;
}

function correlateBranchTips(policy: BranchPolicy, pipeline: Pipeline, now: number) {
  if (!policy.branchTips) return;
  const {base, head} = policy.branchTips, current = policy.target;
  const evidence = {origin, source: 'branch_ref', baseObservedAt: base.observedAt, headObservedAt: head.observedAt};
  if (base.ref !== current.base || head.ref !== current.head || [base, head].some(tip =>
    tip.provider !== current.provider || tip.accountId !== current.accountId ||
    tip.repoId !== current.repoId || tip.repository !== current.repository)) {
    return {...evidence, status: 'mismatch', reason: 'The supplied branch refs identify a different review destination.'};
  }
  // A branch read made before the policy or job inventory cannot check whether
  // those snapshots still describe the two branch tips.
  const earliest = Math.max(now - day, policy.observedAt ?? 0, pipeline.observedAt);
  if ([base, head].some(tip => tip.observedAt < earliest || tip.observedAt > now)) {
    return {...evidence, status: 'incomplete', reason: 'Read both branch refs again after collecting the policy and job inventory.'};
  }
  if (base.commit !== current.baseCommit || head.commit !== current.headCommit) {
    return {...evidence, status: 'mismatch', reason: 'The supplied branch tips differ from the policy and pipeline commits.'};
  }
  return {...evidence, status: 'reported_match'};
}

function jobHistory(pipeline: Pipeline, name: string) {
  const attempts = pipeline.attempts.filter(row => row.name === name).sort((a,b) => a.attempt-b.attempt);
  const jobId = attempts[0]?.jobId;
  // Only the complete GitHub import binds a stable, unique name to each
  // attempt while requiring a different execution ID on every rerun.
  const history = hasGitHubHistory(pipeline);
  const ambiguous = history && attempts.length !== pipeline.githubActions.attempt ||
    pipeline.inventory.some(row => row.jobId === jobId && row.name !== name) ||
    attempts.some((row, index) => !history && row.jobId !== jobId || row.attempt !== index+1 ||
      index>0 && row.observedAt<attempts[index-1].observedAt);
  return {attempts, ambiguous};
}

// A build can come from an optional job. Its receipt must identify that
// job's latest attempt, even when it is absent from the required checks.
function confirmsBuild(policy: BranchPolicy, pipeline: Pipeline, now: number) {
  const {build} = pipeline;
  if (!build) return false;
  const pinned = pipeline.attempts.find(row => row.receipt === build.receipt);
  if (!pinned || pinned.runId !== build.id || pinned.result !== 'passed' || pinned.observedAt < now - day) return false;
  const {attempts, ambiguous} = jobHistory(pipeline, pinned.name);
  return !ambiguous && attempts.at(-1) === pinned &&
    (!policy.branchTips || attempts.every(row => row.baseCommit === policy.target.baseCommit));
}

function correlateCI(exact: PatchTarget, policy: BranchPolicy, pipeline: Pipeline, now: number): Data {
  const current = policy.target;
  if (current.repository !== exact.repository || current.base !== exact.base || current.head !== exact.head ||
      current.baseDigest !== exact.baseDigest || current.headDigest !== exact.headDigest || digest(current) !== digest(pipeline.target)) {
    return {origin, target: current, coverageComplete: false, status: 'mismatch',
      reason: 'The policy, pipeline or patch identifies a different review target.'};
  }
  const branchTips = correlateBranchTips(policy, pipeline, now);
  const githubActions = 'githubActions' in pipeline ? pipeline.githubActions : undefined;
  const common = {origin, target: current, coverageComplete: false, ...(branchTips ? {branchTips} : {}),
    ...(githubActions && {githubActions})};
  if (branchTips && 'reason' in branchTips) {
    return {...common, status: branchTips.status, reason: branchTips.reason};
  }
  if (githubActions && !branchTips)
    return {...common, status: 'incomplete', reason: 'Pair the GitHub Actions export with a version 3 policy and current branch refs.'};
  if ('problem' in pipeline && pipeline.problem)
    return {...common, status: 'incomplete', reason: pipeline.problem};
  if (!pipeline.complete || pipeline.observedAt > now || pipeline.observedAt < now - day ||
      policy.observedAt === undefined || policy.observedAt > now || policy.observedAt < now - day) {
    return {...common, status: 'incomplete', reason: 'Current complete branch policy and job inventory coverage is unavailable.'};
  }
  const history = hasGitHubHistory(pipeline);
  if (history && pipeline.attempts.some(row => row.attempt === pipeline.githubActions.attempt && row.observedAt < now - day))
    return {...common, status: 'incomplete', reason: 'The latest GitHub Actions job observations are stale.'};
  // A green head-only result can predate a base branch move. GitHub history
  // checks independent producer links separately, including optional jobs.
  if (pipeline.attempts.some(row => row.baseCommit !== undefined
    ? row.baseCommit !== current.baseCommit
    : branchTips && (policy.requiredChecks.includes(row.name) || !history && row.receipt === pipeline.build?.receipt))) {
    return {...common, status: 'incomplete', reason: 'The tested base commit is unconfirmed or differs from the current base.'};
  }
  const key = (row: {jobId:string; attempt:number}) => row.jobId+'#'+row.attempt;
  const inventory = new Map(pipeline.inventory.map(row => [key(row), row]));
  const attempts = new Map(pipeline.attempts.map(row => [key(row), row]));
  if (inventory.size !== pipeline.inventory.length || attempts.size !== pipeline.attempts.length || inventory.size !== attempts.size ||
      new Set(pipeline.attempts.map(row => row.receipt)).size !== attempts.size ||
      pipeline.attempts.some(row => inventory.get(key(row))?.name !== row.name || row.headCommit !== current.headCommit ||
        row.observedAt > pipeline.observedAt || row.observedAt < pipeline.observedAt - 7*day)) {
    return {...common, status: 'incomplete', reason: 'Attempt coverage is missing, contradictory or for a different commit.'};
  }
  const checks = policy.requiredChecks.map(name => {
    const {attempts: matching, ambiguous} = jobHistory(pipeline, name);
    if (!matching.length) return {name, status: 'missing', attempts: matching};
    if (ambiguous) return {name, status: 'ambiguous', attempts: matching};
    const latest = matching.at(-1)!;
    const incomplete = matching.some(row => row.result === 'pending' || row.result === 'cancelled');
    const status = latest.observedAt < now - day ? 'stale' : latest.result === 'failed' ? 'reported_failed' :
      latest.result === 'passed' && matching.some(row => row.result === 'failed') ? 'reported_rerun' :
      !incomplete && latest.result === 'passed' ? 'reported_passed' : 'pending';
    return {name, status, attempts: matching};
  });
  const coverageComplete = !checks.some(row => row.status === 'missing' || row.status === 'ambiguous');
  const status = !coverageComplete ? 'incomplete' : checks.some(row => row.status === 'reported_failed') ? 'reported_fail' :
    checks.some(row => row.status === 'reported_rerun') ? 'needs_review' :
    checks.some(row => row.status !== 'reported_passed') ? 'incomplete' : 'reported_pass';
  if (githubActions && (status === 'reported_pass' || status === 'needs_review') && githubActions.conclusion !== 'success')
    return {...common, status: 'incomplete', checks, observedAt: pipeline.observedAt,
      reason: 'A GitHub Actions job outside the required checks failed.'};
  if (history && (status === 'reported_pass' || status === 'needs_review') &&
      pipeline.githubActions.history.some(run => run.conclusion === 'failure'))
    return {...common, status: 'needs_review', coverageComplete, checks, observedAt: pipeline.observedAt,
      reason: 'A later GitHub Actions attempt succeeded. Review the earlier failure before relying on this run.'};
  return {...common, status, coverageComplete, checks, observedAt: pipeline.observedAt};
}

export function correlateDelivery(exact: PatchTarget, policy: BranchPolicy, pipeline: Pipeline, release: Release|undefined,
  metrics: Metrics[], now: number): Data {
  const ci = correlateCI(exact, policy, pipeline, now);
  const history = hasGitHubHistory(pipeline) ? pipeline : undefined;
  const link = history && githubBuildLink(history, ci.status, now);
  if (link && ci.githubActions) ci.githubActions = {...ci.githubActions, build:link};
  let result: Data = {origin, status: 'missing', reason: 'Attach the release and independent cohort evidence for this exact build.'};
  if (release) {
    const {build, target} = pipeline;
    if (release.repository !== exact.repository || release.head !== exact.head || release.headDigest !== exact.headDigest ||
        release.commit !== target.headCommit) {
      result = {origin, status: 'unrelated', reason: 'The release does not identify this repository, commit and build artifact.'};
    } else if (history && link?.status !== 'reported_match') {
      result = {origin, status:'unknown', reason:link?.reason ?? 'Attach independent build evidence for a successful job on the latest attempt.'};
    } else if (build && (release.build !== build.id || release.candidate.artifact !== build.artifact)) {
      result = {origin, status: 'unrelated', reason: 'The release does not identify this repository, commit and build artifact.'};
    } else if (link?.status === 'reported_match' && release.candidate.start < link.completedAt) {
      result = {origin, status:'unknown', reason:'The supplied deployment window starts before the successful build job finished.'};
    } else if (!build || !ci.coverageComplete || !history && !confirmsBuild(policy, pipeline, now)) {
      result = {origin, status: 'unknown', reason: 'Supply complete CI and build history with a current passing receipt for the latest build attempt.'};
    } else {
      const minimumSamples = 3;
      const eligible = metrics.map(cohort => ({...cohort, measurements:cohort.measurements.filter(row => row.samples >= minimumSamples)}));
      const assessment = assessRelease(exact, release, eligible, now);
      result = {...assessment, minimumSamples,
        lineage: {commit: target.headCommit, build: build.id, artifact: build.artifact, deployment: release.candidate.deployment,
          ...(history && link && {workflowId:history.githubActions.workflowId, runId:history.githubActions.runId,
            attempt:link.attempt, jobId:link.jobId})}};
      // A passing producer can identify the deployed artifact while
      // required checks still fail or need review. Keep that distinction
      // for ordinary pipeline exports as well as Actions histories.
      if (history || ci.status !== 'reported_pass') {
        result.ciStatus = ci.status;
        result.signalStatus = assessment.status;
        if (assessment.status === 'unknown' && !result.reason)
          result.reason = 'Independent release measurements are missing or have too few samples.';
        if (ci.status !== 'reported_pass') {
          if (assessment.status === 'reported_healthy') result.status = 'needs_review';
          result.reason = [result.reason, ci.reason ?? 'Required CI checks still need review.'].filter(Boolean).join(' ');
        }
      }
    }
  }
  return {schemaVersion: policy.branchTips ? 3 : 2, verification: 'supplied_snapshots_only', bundleDigest: exact.bundleDigest,
    ci, release: result, applicationAllowed: false, executionAllowed: false, effects: []};
}
