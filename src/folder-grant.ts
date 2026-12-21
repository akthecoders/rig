import {randomUUID} from 'node:crypto';
import {type BigIntStats, closeSync, constants, fstatSync, openSync, readSync} from 'node:fs';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {parse} from 'node:path';
import {fileURLToPath} from 'node:url';
import {identity} from './checkout.ts';
import {digest, fail, id, stale} from './contracts.ts';
import {sourceName, sourceText} from './source-files.ts';

export type FolderScope = {
  projectId: string;
  workItemId: string;
  taskId: string;
  sessionId: string;
  principalId: string;
  contextId: string;
  root: string;
  rootIdentity: string;
  checkoutGeneration: string;
};

type Native = {
  ready(fd: number): boolean;
  openEntry(root: number, path: string, directory: boolean, readContents: boolean): number;
  exactPath?(root: number, child: number, path: string): boolean;
  names(fd: number): {names: Buffer[]; truncated: boolean};
};
type Entry = {entryId: string; parentId: string | null; path: string; directory: boolean; stamp: string};
type Grant = {
  scope: FolderScope;
  root: number;
  deadline: number;
  timeout: ReturnType<typeof setTimeout>;
  rootDirectoryId: string;
  entries: Map<string, Entry>;
  paths: Map<string, string>;
  previews: Map<string, {entryId: string; version: string}>;
  exact?: boolean;
};

const LIVE_MS = 5 * 60 * 1000;
const MAX_GRANTS = 16;
const MAX_ENTRIES = 512;
const MAX_VISIBLE = 128;
const MAX_PREVIEWS = 32;
const MAX_BYTES = 96000;
const utf8 = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const folderMissing = () => fail(404, 'Folder grant or entry is unavailable. Reopen the folder or refresh this listing.', 'FOLDER_UNAVAILABLE');
const folderUnsupported = () => fail(503, 'Safe live folder access is unavailable on this installation.');
const fileUnsupported = () => fail(422, 'Choose a supported UTF-8 source file within the size limit.', 'FILE_UNAVAILABLE');

function nativeHelper(): Native {
  try {
    return createRequire(import.meta.url)(fileURLToPath(new URL('../build/folder-helper.node', import.meta.url)));
  } catch {
    return folderUnsupported();
  }
}

function actor(scope: FolderScope) {
  const {contextId, principalId, projectId, workItemId, taskId, sessionId} = scope;
  return [contextId, principalId, projectId, workItemId, taskId, sessionId].join('\0');
}

function nodeIdentity(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function fileStamp(stat: BigIntStats) {
  return [nodeIdentity(stat), stat.size, stat.ctimeNs, stat.mtimeNs, stat.nlink].join(':');
}

function eligibleName(path: string) {
  // The source workspace validates logical paths again when committing.
  // Exclude common secret stores and extensions even when their contents are small.
  if (/(?:^|\/)(?:\.ssh|\.aws|\.gnupg|keychains?|kubeconfig|kubeconfigs|id_(?:dsa|ecdsa|ed25519|rsa)|credentials?|secrets?|tokens?)(?:[./_-]|$)|\.(?:asc|gpg|pfx|jks|kdbx|sqlite3?|db|tfstate)(?:[./]|$)/i.test(path)) {
    return false;
  }
  try {
    return sourceName(path) === path;
  } catch {
    return false;
  }
}

function validRoot(scope: FolderScope) {
  if (scope.root === parse(scope.root).root || scope.root === homedir() ||
      /(?:^|\/)(?:\.ssh|\.aws|\.gnupg|keychains?)(?:\/|$)|^\/(?:private\/)?(?:etc|dev|proc|sys)(?:\/|$)/i.test(scope.root)) return false;
  try {
    return identity(scope.root) === scope.rootIdentity;
  } catch {
    return false;
  }
}

function entryWithFd<T>(native: Native, grant: Grant, path: string, directory: boolean, read: boolean,
    action: (fd: number, stat: BigIntStats) => T): T {
  let fd: number;
  try {
    fd = native.openEntry(grant.root, path || '.', directory, read);
  } catch {
    return folderMissing();
  }
  try {
    if (grant.exact && path) {
      if (!native.exactPath) return folderUnsupported();
      if (!native.exactPath(grant.root, fd, path)) stale();
    }
    return action(fd, fstatSync(fd, {bigint: true}));
  } finally {
    closeSync(fd);
  }
}

export function createFolderGrants() {
  const grants = new Map<string, Grant>();
  let native: Native | undefined;

  function remove(grantId: string) {
    const grant = grants.get(grantId);
    if (!grant) return;
    grants.delete(grantId);
    clearTimeout(grant.timeout);
    grant.entries.clear();
    grant.paths.clear();
    grant.previews.clear();
    closeSync(grant.root);
  }

  function current(grantId: string, grant: Grant) {
    if (performance.now() >= grant.deadline) {
      remove(grantId);
      folderMissing();
    }
    if (!validRoot(grant.scope)) {
      remove(grantId);
      stale();
    }
  }

  function authorized(scope: FolderScope, value: unknown) {
    const grantId = id(value), grant = grants.get(grantId);
    if (!grant || actor(scope) !== actor(grant.scope)) return folderMissing();
    if (scope.root !== grant.scope.root || scope.rootIdentity !== grant.scope.rootIdentity ||
        scope.checkoutGeneration !== grant.scope.checkoutGeneration) {
      remove(grantId);
      return stale();
    }
    current(grantId, grant);
    return {grantId, grant};
  }

  function grant(scope: FolderScope) {
    if (!validRoot(scope)) return fail(409, 'Relink a stable project folder first.', 'RELINK_REQUIRED');
    const helper = native ??= nativeHelper();
    for (const [grantId, prior] of grants) {
      if (actor(scope) === actor(prior.scope) || performance.now() >= prior.deadline) remove(grantId);
    }
    if (grants.size >= MAX_GRANTS) fail(413, 'Too many open folder grants.');
    let root: number;
    try {
      root = openSync(scope.root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    } catch {
      return fail(409, 'Relink a stable project folder first.', 'RELINK_REQUIRED');
    }
    try {
      if (nodeIdentity(fstatSync(root, {bigint: true})) !== scope.rootIdentity || !validRoot(scope)) stale();
      if (!helper.ready(root)) return folderUnsupported();
      const grantId = randomUUID(), rootDirectoryId = randomUUID();
      const timeout = setTimeout(() => remove(grantId), LIVE_MS).unref();
      const rootEntry = {entryId: rootDirectoryId, parentId: null, path: '', directory: true, stamp: scope.rootIdentity};
      grants.set(grantId, {
        scope: {...scope}, root, deadline: performance.now() + LIVE_MS, timeout, rootDirectoryId,
        entries: new Map([[rootDirectoryId, rootEntry]]), paths: new Map([['', rootDirectoryId]]), previews: new Map(),
      });
      return {grantId, rootDirectoryId, expiresAt: new Date(Date.now() + LIVE_MS).toISOString()};
    } catch (error) {
      closeSync(root);
      throw error;
    }
  }

  function choose(grant: Grant, entryId: unknown, directory: boolean) {
    const entry = grant.entries.get(id(entryId));
    if (!entry || entry.directory !== directory) return folderMissing();
    return entry;
  }

  function alias(grant: Grant, parentId: string, path: string, directory: boolean, stamp: string) {
    const previousId = grant.paths.get(path);
    const previous = previousId ? grant.entries.get(previousId) : undefined;
    if (previous?.parentId === parentId && previous.directory === directory && previous.stamp === stamp) return previous.entryId;
    if (previousId) grant.entries.delete(previousId);
    if (grant.entries.size >= MAX_ENTRIES) return undefined;
    const entryId = randomUUID();
    grant.entries.set(entryId, {entryId, parentId, path, directory, stamp});
    grant.paths.set(path, entryId);
    return entryId;
  }

  function checkAncestors(grant: Grant, entry: Entry) {
    let parentId = entry.parentId;
    while (parentId) {
      const parent = choose(grant, parentId, true);
      const unchanged = entryWithFd(native!, grant, parent.path, true, false,
        (_fd, stat) => nodeIdentity(stat) === parent.stamp);
      if (!unchanged) stale();
      parentId = parent.parentId;
    }
  }

  function list(scope: FolderScope, a: {grantId?: unknown; directoryId?: unknown}) {
    const {grantId, grant} = authorized(scope, a.grantId), helper = native!;
    if (grant.exact) return folderMissing();
    const parent = choose(grant, a.directoryId ?? grant.rootDirectoryId, true);
    checkAncestors(grant, parent);
    const snapshot = entryWithFd(helper, grant, parent.path, true, false, (fd, stat) => {
      if (nodeIdentity(stat) !== parent.stamp) return stale();
      return {result: helper.names(fd), stamp: fileStamp(stat)};
    });
    const names = snapshot.result.names.flatMap(raw => {
      try {
        const name = utf8.decode(raw);
        const path = parent.path ? parent.path + '/' + name : name;
        return eligibleName(path) ? [{name, path}] : [];
      } catch {
        return [];
      }
    });
    const counts = new Map<string, number>();
    for (const {name} of names) {
      const key = name.toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    let truncated = snapshot.result.truncated;
    const candidates: {name: string; path: string; directory: boolean; stamp: string}[] = [];
    for (const {name, path} of names.sort((a, b) => a.name.localeCompare(b.name))) {
      if (counts.get(name.toLowerCase()) !== 1) continue;
      let fd: number;
      let directory = true;
      try {
        fd = helper.openEntry(grant.root, path, true, false);
      } catch {
        directory = false;
        try {fd = helper.openEntry(grant.root, path, false, false)} catch {continue}
      }
      try {
        const stat = fstatSync(fd, {bigint: true});
        if (!directory && stat.size > MAX_BYTES) continue;
        if (candidates.length === MAX_VISIBLE) {
          truncated = true;
          break;
        }
        candidates.push({name, path, directory, stamp: directory ? nodeIdentity(stat) : fileStamp(stat)});
      } finally {
        closeSync(fd);
      }
    }
    const unchanged = entryWithFd(helper, grant, parent.path, true, false,
      (_fd, stat) => snapshot.stamp === fileStamp(stat));
    if (!unchanged) stale();
    checkAncestors(grant, parent);
    current(grantId, grant);
    const entries = candidates.flatMap(({name, path, directory, stamp}) => {
      const entryId = alias(grant, parent.entryId, path, directory, stamp);
      if (!entryId) {
        truncated = true;
        return [];
      }
      return [{entryId, name, kind: directory ? 'directory' as const : 'file' as const}];
    });
    return {directoryId: parent.entryId, parentDirectoryId: parent.parentId, entries, truncated};
  }

  function read(grantId: string, grant: Grant, entry: Entry) {
    checkAncestors(grant, entry);
    const bytes = entryWithFd(native!, grant, entry.path, false, true, (fd, before) => {
      if (fileStamp(before) !== entry.stamp) return stale();
      if (before.size > MAX_BYTES) return fileUnsupported();
      const buffer = Buffer.alloc(Number(before.size) + 1);
      let length = 0;
      while (length < buffer.length) {
        const count = readSync(fd, buffer, length, buffer.length - length, length);
        if (count === 0) break;
        length += count;
      }
      if (BigInt(length) !== before.size || fileStamp(fstatSync(fd, {bigint: true})) !== entry.stamp) return stale();
      return buffer.subarray(0, length);
    });
    const unchanged = entryWithFd(native!, grant, entry.path, false, false,
      (_fd, stat) => fileStamp(stat) === entry.stamp);
    if (!unchanged) stale();
    checkAncestors(grant, entry);
    current(grantId, grant);
    let decoded: string;
    try {
      decoded = utf8.decode(bytes);
    } catch {
      return fileUnsupported();
    }
    const text = sourceText(decoded);
    if (/(?:AKIA|ASIA)[0-9A-Z]{16}|\b(?:gh[pousr]_[\w]{30,}|github_pat_[\w]{30,}|xox[baprs]-[\w-]{16,})\b/.test(text)) {
      return fail(400, 'Remove sensitive material before adding a snapshot.');
    }
    return {name: entry.path, text, version: digest([grantId, entry.entryId, entry.stamp, text])};
  }

  function preview(scope: FolderScope, a: {grantId?: unknown; entryId?: unknown}) {
    const {grantId, grant} = authorized(scope, a.grantId);
    if (grant.exact) return folderMissing();
    const entry = choose(grant, a.entryId, false);
    const result = read(grantId, grant, entry);
    for (const [previewId, prior] of grant.previews) {
      if (prior.entryId === entry.entryId) return {previewId, ...result};
    }
    if (grant.previews.size >= MAX_PREVIEWS) fail(413, 'Folder review limit reached. Open a fresh folder grant.');
    const previewId = randomUUID();
    grant.previews.set(previewId, {entryId: entry.entryId, version: result.version});
    return {previewId, ...result};
  }

  function prepareImport(scope: FolderScope, a: {grantId?: unknown; previewId?: unknown; version?: unknown}) {
    const {grantId, grant} = authorized(scope, a.grantId);
    const saved = grant.previews.get(id(a.previewId));
    if (!saved) return folderMissing();
    if (saved.version !== a.version) return stale();
    const {name, text, version} = read(grantId, grant, choose(grant, saved.entryId, false));
    if (version !== saved.version) return stale();
    return {name, text};
  }

  function revoke(scope: FolderScope, a: {grantId?: unknown}) {
    const grantId = id(a.grantId), prior = grants.get(grantId);
    if (!prior || actor(scope) !== actor(prior.scope)) return folderMissing();
    remove(grantId);
    return {revoked: true};
  }

  function revokeProject(projectId: string) {
    for (const [grantId, grant] of grants) {
      if (grant.scope.projectId === projectId) remove(grantId);
    }
  }

  function close() {
    for (const grantId of grants.keys()) remove(grantId);
  }

  // Internal, one selection on an unused private grant. Open only prefixes
  // of the reviewed paths. The normal selected() read below then checks
  // every recorded ancestor, file stamp and exact spelling again.
  function exactPaths(scope: FolderScope, grantId: string, paths: readonly string[]) {
    const {grant} = authorized(scope, grantId);
    if (!native?.exactPath) return folderUnsupported();
    if (grant.exact || grant.entries.size !== 1 || !paths.length || paths.length > 10) stale();
    const helper = native;
    grant.exact = true;
    const deadline = performance.now() + 4000;
    const names = new Map<string, string>();
    const selected = new Set<string>();
    return paths.map(name => {
      if (!eligibleName(name) || selected.has(name)) stale();
      selected.add(name);
      const parts = name.split('/');
      let parentId = grant.rootDirectoryId, path = '';
      const ancestors: string[] = [];
      for (const [index, part] of parts.entries()) {
        if (performance.now() >= deadline) stale();
        path = path ? path + '/' + part : part;
        const key = path.normalize('NFKC').toLowerCase();
        if (!eligibleName(path) || names.has(key) && names.get(key) !== path) stale();
        names.set(key, path);
        if (names.size > 128) fail(413, 'Choose fewer or shallower checkout paths.');
        const directory = index < parts.length - 1;
        const stamp = entryWithFd(helper, grant, path, directory, false, (_fd, stat) => {
          if (!directory && stat.size > MAX_BYTES) return fileUnsupported();
          return directory ? nodeIdentity(stat) : fileStamp(stat);
        });
        const prior = grant.paths.get(path);
        const entryId = alias(grant, parentId, path, directory, stamp);
        if (!entryId || prior && prior !== entryId) stale();
        if (directory) ancestors.push(stamp);
        parentId = entryId;
      }
      return {entryId: parentId, ancestry: digest(ancestors)};
    });
  }

  // For an already confirmed batch selection. Do not issue unused individual
  // import tokens. The same entry stamps and content filters apply.
  function selected(scope:FolderScope,a:{grantId:string;entryId:string}){
    const {grantId,grant}=authorized(scope,a.grantId);
    const entry=choose(grant,a.entryId,false);
    const result=read(grantId,grant,entry);
    // Internal only. A new one-shot grant rotates the public version even
    // when the underlying file is identical. Never export the file stamp.
    return {...result,observation:digest([entry.path,entry.stamp,result.text])};
  }
  return {grant, list, preview, selected, exactPaths, prepareImport, revoke, revokeProject, close};
}
