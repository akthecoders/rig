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

export const digestText = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
