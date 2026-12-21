import {digest, fail, stale} from '../contracts.ts';
import {sourceName} from '../source-files.ts';

export type PatchFile = {
  fileId: string;
  name: string;
  kind: string;
  revision: string;
  draftRevision: string;
  before: string;
  after: string;
  beforeDigest: string;
  afterDigest: string;
  diff: string;
};

export type PatchTarget = {
  format: 'private-text-patch.v1';
  repository: string;
  snapshotRoot?: string;
  base: string;
  head: string;
  baseDigest: string;
  headDigest: string;
  taskRevision: string;
  bundleDigest: string;
  files: PatchFile[];
};

export function verifyPatch(exact: PatchTarget, scope: string[]) {
  const {bundleDigest, ...basis} = exact;
  if (bundleDigest !== digest(['delivery.patch.v1', scope, basis]) ||
      exact.files.some(file => digest(file.before) !== file.beforeDigest || digest(file.after) !== file.afterDigest) ||
      digest(exact.files.map(file => [file.name, file.beforeDigest])) !== exact.baseDigest ||
      digest(exact.files.map(file => [file.name, file.afterDigest])) !== exact.headDigest) stale();
  verifySnapshotMapping(exact);
}

export function checkoutPaths(files: readonly Pick<PatchFile, 'name'>[]) {
  const canonical = new Set<string>();
  for (const {name} of files) {
    const key = name.normalize('NFKC').toLowerCase();
    if (sourceName(name) !== name || sourceName(key) !== key ||
        /(?:^|\/)(?:inbox|aux|con|nul|prn|com[0-9]|lpt[0-9]|keychains?|kubeconfigs?|tokens?)(?:[./_-]|$)|\.(?:asc|gpg|pfx|jks|kdbx|sqlite3?|db|tfstate)(?:[./]|$)/i.test(key)) {
      fail(400, 'Choose checkout paths eligible for private file review.', 'CHECKOUT_PATH');
    }
    if (canonical.has(key)) fail(400, 'Choose distinct checkout paths.', 'CHECKOUT_PATH');
    canonical.add(key);
  }
  for (const key of canonical) {
    const parts = key.split('/');
    for (let n = 1; n < parts.length; n++) {
      if (canonical.has(parts.slice(0, n).join('/'))) fail(400, 'Choose non-overlapping checkout paths.', 'CHECKOUT_PATH');
    }
  }
}

// A private snapshot prefix is never a filesystem target. The only mapping
// is the exact removal of whole directory components picked at preparation.
export function snapshotRoot(value: unknown): string | undefined {
  if (value === undefined) return;
  const name = sourceName(value);
  checkoutPaths([{name}]);
  return name;
}

export function repositoryPath(snapshotName: string, root?: string): string {
  if (root === undefined) return snapshotName;
  const prefix = snapshotRoot(root) + '/';
  if (!snapshotName.startsWith(prefix) || snapshotName.length === prefix.length)
    fail(400, 'Choose snapshots under the same exact private directory.', 'SNAPSHOT_ROOT');
  const name = snapshotName.slice(prefix.length);
  checkoutPaths([{name}]);
  checkoutPaths([{name: snapshotName}]);
  return name;
}

export function snapshotName(file: Pick<PatchFile, 'name'>, root?: string): string {
  return root === undefined ? file.name : root + '/' + file.name;
}

export function verifySnapshotMapping(exact: {snapshotRoot?: string; files: readonly Pick<PatchFile, 'name'>[]}) {
  const root = snapshotRoot(exact.snapshotRoot);
  if (root === undefined) return;
  // Check both namespaces for normalized aliases and file/directory collisions.
  checkoutPaths(exact.files);
  checkoutPaths(exact.files.map(file => ({name: snapshotName(file, root)})));
}

// The one checkout registered on a project is not a binding to the
// repository named by a mapped bundle, even if the file bytes match.
export function requireCheckoutMapping(target: {snapshotRoot?: string; checkoutComparisonAllowed?: boolean}) {
  if (target.snapshotRoot !== undefined || target.checkoutComparisonAllowed === false)
    fail(409, 'This bundle maps private snapshots to repository paths. Export the patch for separate review. The project checkout is not linked to this mapping.', 'SNAPSHOT_MAPPING');
}

export const digestText = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
