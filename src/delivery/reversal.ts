import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {digest, fail, id, missing, stale, type Data} from '../contracts.ts';
import {Fault} from '../registry.ts';
import {sourceWorkspace, unified} from '../source-files.ts';
import {verifyPatch, type PatchTarget} from './patch.ts';
import {reversalOrder} from './continuity.ts';

export const reversalSchema = `
CREATE TABLE adaptive_delivery_reversals (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  work_item_id TEXT NOT NULL, task_id TEXT NOT NULL, session_id TEXT NOT NULL, principal_id TEXT NOT NULL,
  delivery_id TEXT NOT NULL, review_id TEXT NOT NULL, preview_digest TEXT NOT NULL,
  reviewed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  receipt TEXT CHECK(receipt IS NULL OR json_valid(receipt)),
  PRIMARY KEY(project_id,work_item_id,task_id,session_id,principal_id,delivery_id,review_id),
  FOREIGN KEY(project_id,work_item_id,task_id,session_id) REFERENCES sessions ON DELETE CASCADE
) STRICT;`;

export function snapshotReversal(
  db: DatabaseSync, op: string, a: Data, exact: PatchTarget, ctx: Data,
  scope: string[], deliveryId: string, revision: string,
  workspace: ReturnType<typeof sourceWorkspace>, currentPatch: () => void,
): Data {
  verifyPatch(exact, scope);
  const bindings = [...scope, deliveryId];
  const where = 'project_id=? AND work_item_id=? AND task_id=? AND session_id=? AND principal_id=? AND delivery_id=?';
  const now = Date.now();
  const common = {schemaVersion: 1, mode: 'private_snapshot_reversal',
    deliveryId, bundleDigest: exact.bundleDigest, applicationAllowed: false, externalEffects: []};
  const report = (row: Data, status = row.receipt ? 'reversed' : row.expires_at <= now ? 'expired' : 'reviewed') =>
    ({...common, reviewId: row.review_id, previewDigest: row.preview_digest,
      reviewedAt: row.reviewed_at, reviewedBy: ctx.principalId, expiresAt: row.expires_at, status,
      ...(row.receipt && {receipt: JSON.parse(String(row.receipt))})});
  const read = (reviewId: string) => {
    const row = db.prepare('SELECT * FROM adaptive_delivery_reversals WHERE '+where+' AND review_id=?')
      .get(...bindings, reviewId);
    if (!row) missing();
    return row;
  };
  function prepare() {
    currentPatch();
    const downstream = reversalOrder(db, scope, exact);
    const selected = exact.files.map(file => {
      const current = workspace.open(file.fileId);
      return {fileId: file.fileId, path: file.name, baseRevision: current.revision, draftRevision: current.draftRevision,
        baseDigest: current.baseDigest, fromDigest: file.afterDigest, toDigest: file.beforeDigest,
        diff: unified(file.name, file.after, file.before)};
    });
    const previewDigest = digest(['delivery.snapshot-reversal.v1', scope, deliveryId, revision, exact.taskRevision,
      exact.bundleDigest, selected, ...(downstream ? [downstream] : [])]);
    return {selected, previewDigest, downstream};
  }
  if (op === 'delivery.reversalStatus') {
    const status = read(id(a.reviewId));
    if (status.receipt || Number(status.expires_at) <= now) return report(status);
    try {
      return report(status, prepare().previewDigest === status.preview_digest ? 'reviewed' : 'stale');
    } catch (error) {
      if (error instanceof Fault && (error.code === 'STALE_REVISION' || error.code === 'NOT_AVAILABLE' ||
          error.code === 'REVERSAL_ORDER')) return report(status, 'stale');
      throw error;
    }
  }
  const review = op === 'delivery.reversalApply' ? read(id(a.reviewId)) : undefined;
  if (review?.receipt) return report(review);
  const {selected, previewDigest, downstream} = prepare();
  if (op === 'delivery.reversalPreview') {
    return {...common, revision, status: 'preview', previewDigest, files: selected, downstream};
  }
  if (op === 'delivery.reversalReview') {
    if (a.previewDigest !== previewDigest) stale();
    const prior = db.prepare('SELECT * FROM adaptive_delivery_reversals WHERE '+where+
      ' AND preview_digest=? AND expires_at>? AND receipt IS NULL ORDER BY reviewed_at DESC LIMIT 1')
      .get(...bindings, previewDigest, now);
    if (prior) return report(prior);
    const count = db.prepare('SELECT count(*) AS n FROM adaptive_delivery_reversals WHERE '+where).get(...bindings)?.n;
    if (Number(count) >= 32) fail(413, 'Snapshot reversal history limit reached.');
    const reviewId = randomUUID(), expiresAt = now + 10 * 60_000;
    db.prepare('INSERT INTO adaptive_delivery_reversals VALUES (?,?,?,?,?,?,?,?,?,?,NULL)')
      .run(...bindings, reviewId, previewDigest, now, expiresAt);
    return report(read(reviewId));
  }
  if (!review || Number(review.expires_at) <= Date.now() || review.preview_digest !== previewDigest) stale();
  // The daemon holds an immediate transaction over every selected draft and
  // the receipt. Ambiguous replies can be looked up without repeating a write.
  const ids = new Set(selected.map(file => file.fileId));
  const readUntouched = db.prepare(`SELECT file_id,base_digest,original,content,CAST(revision AS TEXT) AS revision FROM source_drafts
    WHERE project_id=? AND work_item_id=? AND task_id=? AND session_id=?
      AND file_id IN (SELECT value FROM json_each(?)) ORDER BY file_id`);
  const unaffected = () => {
    const inventory=workspace.list().filter(file=>!ids.has(file.fileId));
    const draftIds=inventory.filter(file=>file.hasDraft).map(file=>file.fileId);
    const drafts=readUntouched.all(...scope.slice(0,4),JSON.stringify(draftIds));
    return digest([inventory,drafts]);
  };
  const unaffectedDigest = unaffected();
  const files = selected.map(file => {
    workspace.handle('file.discardDraft', {fileId: file.fileId, baseDigest: file.baseDigest,
      expectedRevision: file.draftRevision, expectedTaskRevision: ctx.taskRevision});
    const after = workspace.open(file.fileId);
    const nextRevision=String(BigInt(file.draftRevision)+1n);
    if (after.hasDraft || after.changed || after.conflict || after.draftRevision !== nextRevision ||
        after.revision !== file.baseRevision || after.baseDigest !== file.baseDigest ||
        after.text!==after.base || digest(after.text) !== file.toDigest) stale();
    return {fileId: file.fileId, draftRevision: after.draftRevision, resultDigest: file.toDigest};
  });
  if (unaffected() !== unaffectedDigest) stale();
  const reversedAt=Date.now(),receipt = {reviewId: review.review_id, previewDigest, reversedAt, files, unaffectedDigest, downstream};
  const wrote = db.prepare('UPDATE adaptive_delivery_reversals SET receipt=? WHERE '+where+' AND review_id=? AND receipt IS NULL AND expires_at>?')
    .run(JSON.stringify(receipt), ...bindings, review.review_id,reversedAt);
  if (Number(wrote.changes) !== 1) stale();
  return report(read(String(review.review_id)));
}
