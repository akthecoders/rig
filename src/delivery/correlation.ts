import {decode, digest, fail, isRecord, only, textField, type Data} from '../contracts.ts';
import {assessRelease, readMetrics, readRelease} from './evidence.ts';
import {isGitObjectId} from './git-index.ts';
import {digestText, type PatchTarget} from './patch.ts';

const targetKeys = 'provider accountId repoId pullRequestId repository base head baseDigest headDigest baseCommit headCommit protectionRevision';
const day = 86400_000;
const origin = 'supplied_snapshot';
const states = ['passed','failed','pending','cancelled'];
const artifactId = /^sha256:[a-f0-9]{64}$/;

function versioned(text: string, fields: string) {
  const row = decode(text);
  only(row, 'schemaVersion '+fields);
  if (row.schemaVersion !== 2) fail(400, 'Choose a version 2 correlation snapshot.');
  return row;
}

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

export function readBranchPolicy(text: string) {
  const row = versioned(text, 'target requiredChecks observedAt');
  if (!Array.isArray(row.requiredChecks) || !row.requiredChecks.length || row.requiredChecks.length > 32)
    fail(400, 'Provide a bounded required-check inventory.');
  const requiredChecks = row.requiredChecks.map(label);
  if (new Set(requiredChecks).size !== requiredChecks.length) fail(400, 'Provide distinct required checks.');
  return {target: target(row.target), requiredChecks, observedAt: row.observedAt === undefined ? undefined : date(row.observedAt)};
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
  const row = versioned(text, 'target complete observedAt inventory attempts build');
  if (typeof row.complete !== 'boolean') fail(400, 'Report whether the provider inventory is complete.');
  const inventory = rows(row.inventory, 96).map(item => {
    only(item, 'jobId name attempt');
    return entry(item);
  });
  const attempts = rows(row.attempts, 96).map(item => {
    only(item, 'jobId name attempt runId headCommit result receipt observedAt');
    if (!states.includes(item.result)) fail(400, 'Provide a supported observed check state.');
    return {...entry(item), runId: opaque(item.runId), headCommit: commit(item.headCommit),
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

function correlateCI(exact: PatchTarget, policy: BranchPolicy, pipeline: Pipeline, now: number): Data {
  const current = policy.target;
  const common = {origin, target: current, coverageComplete: false};
  if (current.repository !== exact.repository || current.base !== exact.base || current.head !== exact.head ||
      current.baseDigest !== exact.baseDigest || current.headDigest !== exact.headDigest || digest(current) !== digest(pipeline.target)) {
    return {...common, status: 'mismatch', reason: 'The policy, pipeline or patch identifies a different review target.'};
  }
  if (!pipeline.complete || pipeline.observedAt > now || pipeline.observedAt < now - day ||
      policy.observedAt === undefined || policy.observedAt > now || policy.observedAt < now - day) {
    return {...common, status: 'incomplete', reason: 'Current complete branch policy and job inventory coverage is unavailable.'};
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
    const matching = pipeline.attempts.filter(row => row.name === name).sort((a,b) => a.attempt-b.attempt);
    const jobId = matching[0]?.jobId;
    if (!matching.length) return {name, status: 'missing', attempts: matching};
    if (pipeline.inventory.some(row => row.jobId === jobId && row.name !== name) ||
        matching.some((row, index) => row.jobId !== jobId || row.attempt !== index+1 ||
          index>0 && row.observedAt<matching[index-1].observedAt)) return {name, status: 'ambiguous', attempts: matching};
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
  return {...common, status, coverageComplete, checks, observedAt: pipeline.observedAt};
}

export function correlateDelivery(exact: PatchTarget, policy: BranchPolicy, pipeline: Pipeline, release: Release|undefined,
  metrics: Metrics[], now: number): Data {
  const ci = correlateCI(exact, policy, pipeline, now);
  let result: Data = {origin, status: 'missing', reason: 'Attach the release and independent cohort evidence for this exact build.'};
  if (release) {
    const {build, target} = pipeline;
    if (release.repository !== exact.repository || release.head !== exact.head || release.headDigest !== exact.headDigest ||
        release.commit !== target.headCommit || build && (release.build !== build.id || release.candidate.artifact !== build.artifact)) {
      result = {origin, status: 'unrelated', reason: 'The release does not identify this repository, commit and build artifact.'};
    } else if (!build || !ci.coverageComplete ||
        !pipeline.attempts.some(row => row.runId === build.id && row.receipt === build.receipt && row.result === 'passed')) {
      result = {origin, status: 'unknown', reason: 'Complete CI coverage and a successful exact-build receipt are required for lineage.'};
    } else {
      const minimumSamples = 3;
      const eligible = metrics.map(cohort => ({...cohort, measurements:cohort.measurements.filter(row => row.samples >= minimumSamples)}));
      result = {...assessRelease(exact, release, eligible, now), minimumSamples,
        lineage: {commit: target.headCommit, build: build.id, artifact: build.artifact, deployment: release.candidate.deployment}};
    }
  }
  return {schemaVersion: 2, verification: 'supplied_snapshots_only', bundleDigest: exact.bundleDigest,
    ci, release: result, applicationAllowed: false, executionAllowed: false, effects: []};
}
