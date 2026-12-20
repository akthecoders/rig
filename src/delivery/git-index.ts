import {createHash} from 'node:crypto';
import {UnverifiedGit} from './git-read.ts';

export const gitModes = {
  regular: 0o100644,
  executable: 0o100755,
  symlink: 0o120000,
  submodule: 0o160000,
};

export type IndexEntry = {stage: number; mode: number; oid: string; flags: number; extended: number};
type ObjectFormat = {algorithm: 'sha1' | 'sha256'; width: number};

export function isGitObjectId(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value) && !/^0+$/.test(value);
}

export function objectFormat(oid: string): ObjectFormat {
  return oid.length === 64 ? {algorithm: 'sha256', width: 32} : {algorithm: 'sha1', width: 20};
}

export function parseIndex(bytes: Buffer, format: ObjectFormat, selected: readonly string[]) {
  const {algorithm, width} = format;
  const end = bytes.length - width;
  const unsupported = () => {throw new UnverifiedGit('index_format_unsupported');};
  if (end < 12 || bytes.toString('latin1', 0, 4) !== 'DIRC') unsupported();
  const version = bytes.readUInt32BE(4), count = bytes.readUInt32BE(8);
  if ((version !== 2 && version !== 3) || count > 32_768) unsupported();
  const checksum = createHash(algorithm).update(bytes.subarray(0, end)).digest();
  if (!checksum.equals(bytes.subarray(end))) throw new UnverifiedGit('index_checksum_unverified');

  const wanted = new Map(selected.map(name => [name, Buffer.from(name)]));
  const entries = new Map<string, IndexEntry[]>();
  let offset = 12, previousPath: Buffer | undefined, previousStage = -1;
  for (let index = 0; index < count; index++) {
    const start = offset, fixedSize = 42 + width;
    if (start + fixedSize > end) unsupported();
    const mode = bytes.readUInt32BE(start + 24);
    const oid = bytes.toString('hex', start + 40, start + 40 + width);
    const flags = bytes.readUInt16BE(start + 40 + width);
    if (!Object.values(gitModes).includes(mode)) unsupported();
    offset += fixedSize;
    let extended = 0;
    if (flags & 0x4000) {
      if (version !== 3 || offset + 2 > end) unsupported();
      extended = bytes.readUInt16BE(offset);
      if (extended & ~0x6000) unsupported();
      offset += 2;
    }
    const length = bytes.subarray(offset, Math.min(end, offset + 4097)).indexOf(0);
    if (length <= 0 || Math.min(length, 0x0fff) !== (flags & 0x0fff)) unsupported();
    const path = bytes.subarray(offset, offset + length);
    if (path[0] === 47 || path.at(-1) === 47) unsupported();
    const stage = (flags & 0x3000) >>> 12;
    if (previousPath) {
      const order = previousPath.compare(path);
      if (order > 0 || order === 0 && stage <= previousStage) unsupported();
    }
    previousPath = path;
    previousStage = stage;
    const name = path.toString('utf8');
    if (wanted.get(name)?.equals(path)) {
      const byStage = entries.get(name) ?? [];
      byStage.push({stage, mode, oid, flags, extended});
      entries.set(name, byStage);
    }
    const afterName = offset + length + 1;
    offset = start + Math.ceil((afterName - start) / 8) * 8;
    if (offset > end || bytes.subarray(afterName, offset).some(byte => byte !== 0)) unsupported();
  }
  while (offset < end) {
    if (offset + 8 > end) unsupported();
    // Lowercase signatures require format-specific handling. Split and sparse
    // indexes are examples. Uppercase extensions are optional in Git's format.
    const tag = bytes.subarray(offset, offset + 4).toString('latin1');
    if (!/^[A-Z][A-Za-z]{3}$/.test(tag)) unsupported();
    const length = bytes.readUInt32BE(offset + 4);
    offset += 8 + length;
    if (offset > end) unsupported();
  }
  return {checksum: checksum.toString('hex'), entries};
}
