import {decodeObservation, digest, fail, isRecord, only, textField, type Data} from '../contracts.ts';
import {digestText} from './patch.ts';

const day = 86400_000;
const digestFields = ['targetDigest','requestDigest','operationKey'] as const;

export type ForgeIntent = {targetDigest: string; requestDigest: string; operationKey: string};

export function forgeIntent(
  scope: string[], deliveryId: string, revision: string, bundleDigest: string, target: Data, pr: Data,
): ForgeIntent {
  const targetDigest = digest(target);
  const requestDigest = digest(['delivery.review-request.v2', targetDigest, bundleDigest, pr]);
  return {targetDigest, requestDigest, operationKey: digest(['delivery.forge-operation.v2', scope, deliveryId, revision, requestDigest])};
}

function opaque(value: unknown) {
  const label = textField(value, 120);
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:/@-]*$/.test(label)) fail(400, 'Use an opaque forge receipt identifier.');
  return label;
}

function timestamp(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) fail(400, 'Provide a forge observation time.');
  return value;
}

export function readForgeSnapshot(text: string) {
  const {input, exact} = decodeObservation(text);
  only(input, 'schemaVersion source targetDigest requestDigest operationKey observedAt complete receipts fence');
  // A fractional timestamp rounded by JSON.parse must not change which
  // receipt was already visible to a complete inventory.
  exact(input, ['schemaVersion', 'observedAt']);
  const {source, targetDigest, requestDigest, operationKey, complete} = input;
  if (input.schemaVersion !== 2 || source !== 'provider' && source !== 'independent_ledger' ||
      !digestText(targetDigest) || !digestText(requestDigest) || !digestText(operationKey) || typeof complete !== 'boolean' ||
      !Array.isArray(input.receipts) || input.receipts.length > 16) fail(400, 'Provide a bounded version 2 forge observation.');
  const receipts = input.receipts.map((row: unknown) => {
    if (!isRecord(row)) fail(400, 'Provide a forge receipt.');
    only(row, 'receiptId pullRequestId responseDigest observedAt');
    exact(row, ['observedAt']);
    if (!digestText(row.responseDigest)) fail(400, 'Provide an exact forge response digest.');
    return {receiptId: opaque(row.receiptId), pullRequestId: opaque(row.pullRequestId),
      responseDigest: row.responseDigest, observedAt: timestamp(row.observedAt)};
  });
  let fence: {receiptId:string; observedAt:number} | undefined;
  if (input.fence !== undefined) {
    if (source !== 'independent_ledger' || !isRecord(input.fence)) fail(400, 'A final fence requires an independent ledger snapshot.');
    only(input.fence, 'receiptId observedAt');
    exact(input.fence, ['observedAt']);
    fence = {receiptId: opaque(input.fence.receiptId), observedAt: timestamp(input.fence.observedAt)};
  }
  return {source, targetDigest, requestDigest, operationKey, complete, receipts, fence, observedAt: timestamp(input.observedAt)};
}

type Witness = ReturnType<typeof readForgeSnapshot>;

/** Evaluate separately captured forge readbacks. This adapter has no submission operation. */
export function reconcileForge(intent: ForgeIntent, pullRequestId: string, now: number,
  provider?: Witness, ledger?: Witness): Data {
  const common = {origin: 'supplied_snapshots', intent, retryAllowed: false, submissionAllowed: false};
  const sources = [provider, ledger].filter((row): row is Witness => row !== undefined);
  if (provider && provider.source !== 'provider' || ledger && ledger.source !== 'independent_ledger' ||
      sources.some(row => digestFields.some(field => row[field] !== intent[field]))) {
    return {...common, status: 'mismatch', reason: 'The witness does not identify this exact review request and destination.'};
  }
  if (!Number.isSafeInteger(now) || now <= 0 || sources.some(row => row.observedAt > now || row.observedAt < now-day ||
      row.receipts.some(receipt => receipt.observedAt > row.observedAt || receipt.observedAt < row.observedAt-7*day) ||
      row.fence && (row.fence.observedAt > row.observedAt || row.fence.observedAt < row.observedAt-7*day))) {
    return {...common, status: 'needs_reconciliation', reason: 'Current bounded forge observations are required.'};
  }
  const receipts = new Map<string, Witness['receipts'][number]>();
  for (const source of sources) {
    for (const receipt of source.receipts) {
      const prior = receipts.get(receipt.receiptId);
      if (receipt.pullRequestId !== pullRequestId || prior && prior.responseDigest !== receipt.responseDigest) {
        return {...common, status: 'conflict', reason: 'A receipt contradicts the exact destination or result.'};
      }
      receipts.set(receipt.receiptId, receipt);
    }
  }
  if (receipts.size > 1 || receipts.size && ledger?.fence) {
    return {...common, status: 'conflict', reason: 'The supplied records assert multiple or inconsistent effects.'};
  }
  // A complete empty inventory speaks only through its observation time.
  // An affirmative receipt still counts even in a partial inventory. Check
  // each observation before deduplication can obscure an earlier sighting.
  for (const empty of sources) {
    if (empty.complete && !empty.receipts.length &&
        sources.some(row => row.receipts.some(receipt => receipt.observedAt <= empty.observedAt))) {
      return {...common, status: 'conflict',
        reason: 'One source reports a receipt missing from a complete inventory observed at the same time or later.'};
    }
  }
  if (ledger?.complete && ledger.receipts.length) {
    const {receiptId, responseDigest, observedAt} = ledger.receipts[0];
    return {...common, status: 'reported_once', receipt: {receiptId, responseDigest, observedAt, pullRequestId},
      recoveredFromLedger: !provider?.receipts.length};
  }
  if (ledger?.complete && ledger.fence && receipts.size === 0) {
    return {...common, status: 'reported_fenced_no_effect', fence: ledger.fence};
  }
  return {...common, status: 'needs_reconciliation', reason: 'An independent complete effect or a final no-effect fence is required.'};
}
