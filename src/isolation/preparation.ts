import {digest, fail, id, isRecord, only, stale, textField, type Data} from '../contracts.ts';
import {digestText, type PatchTarget} from '../delivery/patch.ts';
import {gateDigest, probeDigest, specDigest, WORKER_SPEC, workerPermission} from '../isolation.ts';
import {assessRuntimeEvidence,runtimeClaim} from './runtime-evidence.ts';

const limits = {maxInputFiles: 10, maxPreparedBytes: 240_000, maxRepairAttempts: 1};
const maximumAge = 7 * 86400_000;
const kinds = ['admissionDenied', 'effectCommitted', 'noEffectFinal', 'runtime'];

// This describes the timestamp window only. A checkpoint still requires
// its exact packet, policy, sources and report assessment on every resume.
export function runnerAttemptWindow(requestedAt: number, now: number) {
  if (!Number.isSafeInteger(now) || now < 1 || !Number.isSafeInteger(requestedAt) || requestedAt < 1)
    return 'unavailable';
  if (requestedAt > now) return 'future';
  return requestedAt < now - maximumAge ? 'expired' : 'within_window';
}

function time(value: unknown, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    fail(400, 'Choose a bounded timestamp for the reported rehearsal.');
  return value;
}

function label(value: unknown) {
  const name = textField(value, 120);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:@-]*$/.test(name)) fail(400, 'Use an opaque rehearsal identifier.');
  return name;
}

function assurance() {
  const {gate} = workerPermission();
  let fingerprints: {specification: string; probe: string; launcherAndEvaluators: string} | undefined;
  try {fingerprints = {specification: specDigest(), probe: probeDigest(), launcherAndEvaluators: gateDigest()};} catch {}
  return {
    gate, fingerprints, specification: WORKER_SPEC,
    coverage: {
      'SAFE-1': gate.state === 'passed' ? 'recorded_guest_only' : gate.state,
      'SAFE-2': gate.state === 'passed' ? 'recorded_guest_only' : gate.state,
      'RUN-2': 'rehearsal_contract_only', 'AGENT-1': 'disabled',
    },
    boundaries: {
      behavior: 'fixed in-guest fixture and policy evaluation',
      credentials: 'empty except image defaults and isolated HOME',
      pathAccess: ['read-only exported inputs', 'dedicated returned artifacts'],
      network: 'none', dockerSocket: 'absent',
      cancellation: 'deny dispatch and reconcile supplied attempt observations without retry',
      cleanup: 'recorded gate disposable resources only',
      unverified: ['worker permissions', 'untrusted code and tools', 'live VM-to-host boundary', 'live cancellation and restoration'],
    },
  };
}

function observations(value: unknown, attempt: Data, packetDigest: string, now: number) {
  if (!Array.isArray(value) || value.length > 16) fail(400, 'Provide a bounded set of supplied rehearsal observations.');
  const byReceipt = new Map<string, Data>();
  for (const row of value) {
    if (!isRecord(row)) fail(400, 'Invalid rehearsal observation.');
    only(row, 'observerId receiptId attemptId epoch packetDigest observedAt kind resultDigest fenceDigest runtime');
    const {kind, resultDigest, fenceDigest} = row;
    if (row.attemptId !== attempt.attemptId || row.epoch !== attempt.epoch || row.packetDigest !== packetDigest) stale();
    if (!kinds.includes(kind) || (kind==='runtime') !== (row.runtime!==undefined) ||
        (kind === 'effectCommitted' ? !digestText(resultDigest) : resultDigest !== undefined) ||
        (kind === 'noEffectFinal' ? !digestText(fenceDigest) : fenceDigest !== undefined)) {
      fail(400, 'Report one result, final no-effect fence, prestart denial or runtime observation per receipt.');
    }
    const observedAt=time(row.observedAt, attempt.requestedAt, now);
    const evidence = {kind, resultDigest, fenceDigest, attemptId: attempt.attemptId, epoch: attempt.epoch,
      packetDigest, receiptId: label(row.receiptId), observerId: label(row.observerId), observedAt,
      ...(kind==='runtime' && {runtime:runtimeClaim(row.runtime,attempt,observedAt)})};
    const prior = byReceipt.get(evidence.receiptId);
    if (prior && digest(prior) !== digest(evidence)) fail(409, 'A duplicate rehearsal receipt contradicts the first one.', 'RECEIPT_CONFLICT');
    byReceipt.set(evidence.receiptId, evidence);
  }
  return [...byReceipt.values()].sort((a,b) => a.receiptId < b.receiptId ? -1 : a.receiptId === b.receiptId ? 0 : 1);
}

export function runnerPreparation(
  a: Data, manifest: Data, exact: PatchTarget, scope: string[], deliveryId: string, revision: string, reconcile: boolean,
  repair?: {previousDeliveryId:string; previousRevision:string; assessmentDigest:string; retest:string[]},
): Data {
  const runtime = assurance();
  const files = exact.files.map(({fileId, name, revision, draftRevision, beforeDigest, afterDigest}) =>
    ({fileId, path: name, revision, draftRevision, beforeDigest, afterDigest}));
  const policy = manifest.policy;
  const recipe = {toolchain: policy.toolchain, runtimeQualification: 'unqualified',
    // The successor keeps the original baseline. Its last stage repeats
    // each failed check against the new bytes under the same definition.
    stages: repair ? ['candidate', 'withheld', 'retest'] : ['baseline', 'candidate', 'withheld'],
    checks: {candidate: policy.checks, withheld: policy.withheld,
      ...(repair ? {retest: repair.retest} : {baseline: policy.checks})},
    ...(repair && {repair: {previousDeliveryId: repair.previousDeliveryId, previousRevision: repair.previousRevision,
      assessmentDigest: repair.assessmentDigest, remainingAttempts: 0}}),
    ceilings: {...limits, maxSteps: policy.maxSteps, maxSeconds: policy.maxSeconds, maxOutputBytes: policy.maxOutputBytes,
      maxMemoryBytes: WORKER_SPEC.memoryBytes, maxProcesses: WORKER_SPEC.pidsLimit, maxCpus: WORKER_SPEC.cpus},
    inputPolicy: 'exact read-only hash-pinned private text snapshots',
    outputPolicy: 'bounded structure and independently reconciled receipts',
  };
  const packetDigest = digest(['delivery.runner-packet.v1', scope, deliveryId, revision, exact.bundleDigest, manifest.manifestDigest,
    runtime.fingerprints, runtime.gate, files, recipe]);
  const common = {schemaVersion: 1, mode: 'disabled_runner_preparation', deliveryId, revision,
    bundleDigest: exact.bundleDigest, packetDigest, executionAllowed: false, applicationAllowed: false,
    effects: [], admission: {decision: 'denied', beforeLaunch: true, reason: 'AGENT-1 execution is disabled.'}};
  if (!reconcile) return {...common, runtime, recipe, files, status: 'prepared_for_private_review'};
  if (a.packetDigest !== packetDigest) stale();
  const input = a.attempt;
  if (!isRecord(input)) fail(400, 'Provide the exact attempt for the rehearsal.');
  only(input, 'attemptId epoch state requestedAt');
  if (!['denied','reserved','unknown','cancelled'].includes(input.state) ||
      typeof input.epoch !== 'number' || !Number.isSafeInteger(input.epoch) || input.epoch < 1)
    fail(400, 'Use a supported rehearsal state and positive attempt epoch.');
  const now = Date.now(), attempt = {attemptId: id(input.attemptId), epoch: input.epoch, state: input.state,
    requestedAt: input.requestedAt};
  if (runnerAttemptWindow(attempt.requestedAt, now) !== 'within_window')
    fail(400, 'Choose a bounded timestamp for the reported rehearsal.');
  const supplied = observations(a.observations, attempt, packetDigest, now);
  const runtimeEvidence=assessRuntimeEvidence([{attempt,observations:supplied,recipe}]);
  const results = new Set(supplied.filter(row => row.kind === 'effectCommitted').map(row => row.resultDigest));
  const fences = new Set(supplied.filter(row => row.kind === 'noEffectFinal').map(row => row.fenceDigest));
  const denied = supplied.some(row => row.kind === 'admissionDenied');
  const conflict = runtimeEvidence.status==='conflict' || results.size > 1 || fences.size > 1 ||
    !!(results.size && (fences.size || denied || attempt.state === 'denied'));
  const reportedStatus = conflict ? 'conflict' : results.size ? 'reported_committed' :
    fences.size || denied && attempt.state === 'denied' ? 'reported_no_effect' : 'needs_reconciliation';
  return {...common, runtime, runtimeEvidence, recipe, verification: 'supplied_rehearsal_only', attempt, observations: supplied, reportedStatus,
    realResolution: 'none', retryAllowed: false};
}
