import {closeSync, constants, fstatSync, openSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {identity} from '../checkout.ts';
import {digest, fail, stale} from '../contracts.ts';
import type {createFolderGrants, FolderScope} from '../folder-grant.ts';
import type {CheckoutObserver} from './checkout-preview.ts';
import {isGitObjectId} from './git-index.ts';
import {readPinnedFile, statIdentity, UnverifiedGit, type SafeReader} from './git-read.ts';
import {verifyGitSelection} from './git-selection.ts';

type GitGrant = {fd: number; identity: string};
type Folders = Pick<ReturnType<typeof createFolderGrants>, 'prepareImport'>;
const branchPart = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}$/;
const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const maxMetadata = 1024;

function nativeHelper(): SafeReader {
  try {
    return createRequire(import.meta.url)(fileURLToPath(new URL('../../build/folder-helper.node', import.meta.url)));
  } catch {
    return fail(503, 'Safe checkout observation is unavailable on this installation.', 'CHECKOUT_UNAVAILABLE');
  }
}

export function checkCheckoutPin(scope: FolderScope, git: GitGrant) {
  try {
    const stat = fstatSync(git.fd, {bigint: true});
    if (stat.isDirectory() && statIdentity(stat) === git.identity &&
        identity(scope.root) === scope.rootIdentity && identity(join(scope.root, '.git')) === git.identity) return;
  } catch {}
  stale();
}

function readMetadata(native: SafeReader, root: number, path: string) {
  try {
    const {bytes,version}=readPinnedFile(native,root,path,maxMetadata);
    let line: string;
    try {line = decoder.decode(bytes).replace(/\n$/, '');} catch {return stale();}
    if (!line || /[\r\n]/.test(line)) stale();
    return {line, version};
  } catch (error) {
    if (error instanceof UnverifiedGit) {
      return fail(409, 'A bounded ordinary Git HEAD and loose ref are required.', 'CHECKOUT_HEAD_UNAVAILABLE');
    }
    throw error;
  }
}

function observeHead(native: SafeReader, git: GitGrant) {
  const head = readMetadata(native, git.fd, 'HEAD');
  const prefix = 'ref: refs/heads/';
  if (!head.line.startsWith(prefix)) {
    if (!isGitObjectId(head.line)) stale();
    return {head: head.line, branch: null, headVersion: digest([git.identity, head])};
  }
  const branch = head.line.slice(prefix.length), parts = branch.split('/');
  if (branch.length > 240 || parts.length > 20 ||
      !parts.every(part => branchPart.test(part) && !part.includes('..') && !part.endsWith('.') && !part.endsWith('.lock'))) stale();
  const ref = readMetadata(native, git.fd, 'refs/heads/' + branch);
  if (!isGitObjectId(ref.line)) stale();
  return {head: ref.line, branch, headVersion: digest([git.identity, head, ref])};
}

// The caller owns the pinned .git descriptor and rechecks its enclosing
// checkout around the observation. This reader does not resolve a repo path.
export function readPinnedHead(git: GitGrant) {
  const native = nativeHelper();
  if (!native.ready(git.fd)) fail(503, 'Safe checkout metadata access is unavailable.', 'CHECKOUT_UNAVAILABLE');
  return observeHead(native, git);
}

/** Both grants are issued and checked in the authenticated daemon before this observer is used. */
export function checkoutBasis(scope: FolderScope, git: GitGrant, folders: Folders): CheckoutObserver {
  return ({grantId, files}, required) => {
    checkCheckoutPin(scope, git);
    const native = nativeHelper();
    if (!native.ready(git.fd)) fail(503, 'Safe checkout metadata access is unavailable.', 'CHECKOUT_UNAVAILABLE');
    const initial = observeHead(native,git);
    const chosen = files.map(({fileId, previewId, version}, index) => {
      const {name, text} = folders.prepareImport(scope, {grantId, previewId, version});
      if (required[index]?.fileId !== fileId || required[index].name !== name) stale();
      return {fileId, name, text, version};
    });
    let root: number;
    try {root=openSync(scope.root,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);} catch {return stale();}
    try {
      const rootStat=fstatSync(root,{bigint:true});
      if (!rootStat.isDirectory()||statIdentity(rootStat)!==scope.rootIdentity) stale();
      if (!native.ready(root)) fail(503,'Safe live checkout access is unavailable.','CHECKOUT_UNAVAILABLE');
      const observation=verifyGitSelection(native,git.fd,root,initial.head,chosen);
      for (const [index, {previewId, version}] of files.entries()) {
        const again = folders.prepareImport(scope, {grantId, previewId, version});
        if (again.name !== chosen[index].name || again.text !== chosen[index].text) stale();
      }
      const final = observeHead(native,git);
      if (initial.headVersion !== final.headVersion) stale();
      observation.recheck();
      checkCheckoutPin(scope, git);
      const instance = digest(['delivery.checkout-instance.v1', scope.projectId, scope.principalId,
        scope.checkoutGeneration, scope.rootIdentity, git.identity]);
      return {...final, instance, generation: scope.checkoutGeneration, provenance: 'authorized_checkout',
        files: chosen, cleanliness:observation.cleanliness};
    } finally {
      closeSync(root);
    }
  };
}
