// Offline synthetic recovery artifacts. The operator retains the latest witness
// digest outside both directories and quiesces the old service before recovery.
import {randomUUID} from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readSync,
  realpathSync, renameSync, unlinkSync, writeFileSync
} from 'node:fs';
import {basename, dirname, isAbsolute, join} from 'node:path';
import {bytesDigest, requireThat} from './team-access.ts';

export type RecoveryPaths = {backupPath:string; witnessPath:string};
const maximum = 8 * 1024 * 1024;

function privateFile(path:string) {
  requireThat(isAbsolute(path), 'INVALID_RECOVERY_PATH');
  const parent = dirname(path);
  const folder = lstatSync(parent);
  requireThat(folder.isDirectory() && folder.uid === process.getuid?.() && (folder.mode & 0o777) === 0o700,
    'INVALID_RECOVERY_DIRECTORY');
  return join(realpathSync(parent), basename(path));
}

export function privatePaths(paths:RecoveryPaths):RecoveryPaths {
  const backupPath = privateFile(paths.backupPath);
  const witnessPath = privateFile(paths.witnessPath);
  requireThat(dirname(backupPath) !== dirname(witnessPath), 'SEPARATE_WITNESS_REQUIRED');
  return {backupPath, witnessPath};
}

export function readArtifact(path:string) {
  path = privateFile(path);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    requireThat(info.isFile() && info.nlink === 1 && info.uid === process.getuid?.() && (info.mode & 0o777) === 0o600 &&
      info.size > 0 && info.size <= maximum, 'INVALID_RECOVERY_FILE');
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length-offset, null);
      requireThat(count > 0, 'INCOMPLETE_RECOVERY_FILE');
      offset += count;
    }
    requireThat(readSync(fd, Buffer.alloc(1), 0, 1, null) === 0, 'INVALID_RECOVERY_FILE');
    return bytes;
  } finally { closeSync(fd); }
}

// The single writer starts with new file names. A replacement requires the
// exact previous artifact. A torn pair cannot match the external witness pin.
export function publishArtifact(path:string, document:unknown, previous:string|undefined) {
  path = privateFile(path);
  const bytes = Buffer.from(JSON.stringify(document));
  requireThat(bytes.length <= maximum, 'RECOVERY_FILE_TOO_LARGE');
  if (previous !== undefined) requireThat(bytesDigest(readArtifact(path)) === previous, 'STALE_RECOVERY_FILE');
  const dir = dirname(path), temporary = join(dir, '.rig-recovery-'+randomUUID());
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try { writeFileSync(fd, bytes); fsyncSync(fd); }
    finally { closeSync(fd); }
    if (previous === undefined) {
      linkSync(temporary, path);
      unlinkSync(temporary);
    } else { renameSync(temporary, path); }
    const folder = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY);
    try { fsyncSync(folder); } finally { closeSync(folder); }
  } finally {
    try { unlinkSync(temporary); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  return bytesDigest(bytes);
}
