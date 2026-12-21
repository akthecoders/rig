import {digest, fail, id, isRecord, only, stale, type Data} from '../contracts.ts';
import {unified} from '../source-files.ts';
import type {GitCleanliness} from './git-selection.ts';
import {isGitObjectId} from './git-index.ts';
import {checkoutPaths, digestText, requireCheckoutMapping, verifyPatch, type PatchTarget} from './patch.ts';
import {selectedReadback} from './checkout-readback.ts';

type Selection = {fileId: string; previewId: string; version: string};
export type CheckoutBasis = {
  generation: string;
  instance: string;
  head: string;
  branch?: string | null;
  headVersion?: string;
  provenance?: 'authorized_checkout' | 'controlled_fixture';
  files: {fileId: string; name: string; text: string; version: string}[];
  cleanliness?: GitCleanliness;
};
export type CheckoutObserver = (
  request: {grantId: string; files: Selection[]},
  required: {fileId: string; name: string}[],
) => CheckoutBasis;

export function checkoutPreview(
  a: Data, exact: PatchTarget, scope: string[], deliveryId: string, revision: string, verified: boolean,
  observe: CheckoutObserver | undefined,
): Data {
  verifyPatch(exact, scope);
  requireCheckoutMapping(exact);
  checkoutPaths(exact.files);
  const readback = a.selection === 'readback';
  if (readback && (a.readGit !== true || a.expectedRevision !== revision || !a.proofId)) stale();
  if (!observe) fail(503, 'A current authorized checkout observation is unavailable.', 'CHECKOUT_UNAVAILABLE');
  const grantId = id(a.grantId);
  const required = exact.files.map(({fileId, name}) => ({fileId, name}));
  if (!Array.isArray(a.files) || a.files.length !== required.length)
    fail(400, 'Provide one live folder preview for each patch path.');
  const selected = new Map<string, Selection>();
  const used = new Set<string>();
  for (const item of a.files) {
    if (!isRecord(item)) fail(400, 'Invalid live folder selection.');
    only(item, 'fileId previewId version');
    const fileId = id(item.fileId), previewId = id(item.previewId), {version} = item;
    if (!digestText(version) || selected.has(fileId) || used.has(previewId))
      fail(400, 'Choose distinct current file and preview IDs.');
    selected.set(fileId, {fileId, previewId, version});
    used.add(previewId);
  }
  const files = required.map(({fileId}) => {
    const item = selected.get(fileId);
    if (!item) fail(400, 'Choose live previews for the exact reviewed patch paths.');
    return item;
  });
  const basis = observe({grantId, files}, required);
  const provenance = basis?.provenance ?? 'authorized_checkout';
  if (!basis || typeof basis.generation !== 'string' || !/^(?:0|[1-9][0-9]{0,18})$/.test(basis.generation) ||
      !digestText(basis.instance) || !isGitObjectId(basis.head) ||
      (basis.headVersion !== undefined && !digestText(basis.headVersion)) ||
      (basis.branch !== undefined && basis.branch !== null &&
        (typeof basis.branch !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.\/-]{0,239}$/.test(basis.branch))) ||
      !['authorized_checkout','controlled_fixture'].includes(provenance) ||
      !Array.isArray(basis.files) || basis.files.length !== required.length) stale();
  const observed = new Map(basis.files.map(row => [row.fileId, row]));
  const dirty: string[] = [];
  const inputs = exact.files.map(file => {
    const row = observed.get(file.fileId);
    if (!row || row.name !== file.name || row.version !== selected.get(file.fileId)?.version ||
        typeof row.text !== 'string' || row.text.length > 128_000) stale();
    const beforeDigest = digest(row.text);
    if (beforeDigest !== file.beforeDigest) dirty.push(file.name);
    return {fileId: file.fileId, path: file.name, version: row.version, beforeDigest};
  });
  const cleanliness: GitCleanliness = basis.cleanliness ?? {status:'unknown',reason:'git_tree_and_index_unavailable',
    paths:required.map(({name})=>({path:name,status:'unknown'}))};
  const gitDirty=cleanliness.paths.filter(row=>row.status==='dirty').map(row=>row.path);
  const pathStatus=gitDirty.length?'dirty':cleanliness.paths.some(row=>row.status==='unknown')?'unknown':'verified_clean';
  if (cleanliness.paths.length!==required.length||cleanliness.paths.some((row,index)=>row.path!==required[index].name||
      !['verified_clean','dirty','unknown'].includes(row.status))||cleanliness.status!==pathStatus||
      cleanliness.status==='verified_clean'&&(!digestText(cleanliness.indexEvidenceDigest)||!digestText(cleanliness.evidenceDigest)||
        !isGitObjectId(cleanliness.tree)||cleanliness.tree.length!==basis.head.length)) stale();
  const target = {repository: exact.repository, base: exact.base, head: exact.head,
    checkoutGeneration: basis.generation, checkoutInstance: basis.instance, observedCommit: basis.head,
    observedBranch: basis.branch, headEvidenceDigest: basis.headVersion};
  const common = {schemaVersion: 1, deliveryId, revision, bundleDigest: exact.bundleDigest, target, provenance, cleanliness,
    mode: 'checkout_preview_only', coverage: 'selected_paths', applicationAllowed: false, effects: []};
  if (readback) {
    if (basis.provenance !== 'authorized_checkout' || !digestText(basis.headVersion)) stale();
    const {complete, ...comparison} = selectedReadback(exact, observed, cleanliness);
    const report = {...common, mode:'checkout_readback_only', executionAllowed:false, ...comparison,
      notes:['Only the selected paths were compared. Other files and Git filters were not checked.',
        'Mode compares the executable bit with the current Git tree and index.',
        'Matching content does not establish who changed it, when, or how.']};
    if (!complete) {
      if (verified) stale();
      return {...report, status:'blocked', reason:'incomplete_selected_git_evidence'};
    }
    if (!digestText(cleanliness.indexEvidenceDigest) || !digestText(cleanliness.evidenceDigest) ||
        !isGitObjectId(cleanliness.tree) || cleanliness.tree.length !== basis.head.length) stale();
    const previewDigest = digest(['delivery.checkout-readback.v1', scope, deliveryId, revision, exact.taskRevision,
      id(a.proofId), exact.bundleDigest, target, provenance, grantId, inputs, cleanliness, comparison]);
    if (verified && a.previewDigest !== previewDigest) stale();
    return {...report, status:verified?'basis_rechecked':'preview', previewDigest};
  }
  if (dirty.length||gitDirty.length) {
    if (verified) stale();
    return {...common, status: 'blocked', reason: dirty.length?'selected_path_differs_from_imported_base':'selected_path_differs_from_head_or_index',
      paths:[...new Set([...dirty,...gitDirty])]};
  }
  const previewDigest = digest(['delivery.checkout-preview.v2', scope, deliveryId, revision, exact.taskRevision,
    exact.bundleDigest, target, provenance, grantId, inputs, cleanliness]);
  if (verified && a.previewDigest !== previewDigest) stale();
  return {...common, status: verified ? 'basis_rechecked' : 'preview', previewDigest,
    notes: ['The observed commit and selected file bytes are pinned for review.',
      cleanliness.status==='verified_clean'?'The selected bytes and executable modes match the pinned Git index and commit tree.':
        'The selected paths have no verified Git cleanliness result.',
      'Unselected paths and Git filters are outside this observation.'],
    files: exact.files.map(file => ({fileId: file.fileId, path: file.name, beforeDigest: file.beforeDigest,
      afterDigest: file.afterDigest, diff: file.diff, reversalDiff: unified(file.name, file.after, file.before)}))};
}
