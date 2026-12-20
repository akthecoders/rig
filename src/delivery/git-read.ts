import {closeSync, fstatSync, readSync, type BigIntStats} from 'node:fs';
import {stale} from '../contracts.ts';

export type SafeReader = {
  ready(fd: number): boolean;
  openEntry(root: number, path: string, directory: boolean, readContents: boolean): number;
};

export class UnverifiedGit extends Error {}

export const statIdentity = (stat: BigIntStats) => [stat.dev, stat.ino, stat.birthtimeNs].join(':');
const statStamp = (stat: BigIntStats) => [statIdentity(stat), stat.size, stat.nlink, stat.mode, stat.ctimeNs, stat.mtimeNs].join(':');

function available(reader: SafeReader, root: number, path: string, contents: boolean) {
  try {
    return reader.openEntry(root, path, false, contents);
  } catch {
    throw new UnverifiedGit('confined_file_unavailable');
  }
}

export function recheckFile(reader: SafeReader, root: number, path: string, version: string) {
  let fd: number;
  try {
    fd = available(reader, root, path, false);
  } catch {
    return stale();
  }
  try {
    if (statStamp(fstatSync(fd, {bigint: true})) !== version) stale();
  } finally {
    closeSync(fd);
  }
}

export function readPinnedFile(reader: SafeReader, root: number, path: string, limit: number) {
  const fd = available(reader, root, path, true);
  let version: string, mode: bigint, bytes: Buffer;
  try {
    const before = fstatSync(fd, {bigint: true});
    if (!before.isFile() || before.nlink !== 1n) throw new UnverifiedGit('unsupported_file_type');
    if (before.size > BigInt(limit)) throw new UnverifiedGit('file_exceeds_budget');
    version = statStamp(before);
    mode = before.mode;
    const buffer = Buffer.alloc(Number(before.size) + 1);
    let size = 0;
    try {
      while (size < buffer.length) {
        const count = readSync(fd, buffer, size, buffer.length - size, size);
        if (!count) break;
        size += count;
      }
    } catch {
      throw new UnverifiedGit('confined_read_failed');
    }
    if (BigInt(size) !== before.size || statStamp(fstatSync(fd, {bigint: true})) !== version) stale();
    bytes = buffer.subarray(0, size);
  } finally {
    closeSync(fd);
  }
  recheckFile(reader, root, path, version);
  return {bytes, version, mode};
}
