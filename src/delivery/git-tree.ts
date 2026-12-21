import {createHash} from 'node:crypto';
import {inflateSync} from 'node:zlib';
import {objectFormat} from './git-index.ts';
import {readPinnedFile, UnverifiedGit, type SafeReader} from './git-read.ts';

type ObjectKind = 'commit' | 'tree' | 'blob';
type TreeEntry = {mode: string; oid: string};

const kib = 1024;
const inflatedLimits = {commit: 64*kib, tree: 1024*kib, blob: 96*kib + 32};
const maxObjects = 128, maxExpanded = 16*1024*kib, maxCompressed = 8*1024*kib, maxTreeEntries = 32768;
const treeModes = new Set(['40000','100644','100755','120000','160000']);

export function readCommitTree(reader: SafeReader, root: number, commit: string) {
  const {algorithm, width} = objectFormat(commit);
  const validOid = new RegExp('^[0-9a-f]{'+width*2+'}$');
  const trees = new Map<string, Map<string, TreeEntry>>();
  const blobs = new Map<string, Buffer>();
  let reads = 0, compressed = 0, expanded = 0, entryCount = 0;

  function object(oid: string, kind: ObjectKind) {
    if (!validOid.test(oid)) throw new UnverifiedGit('git_object_identity_unverified');
    if (++reads > maxObjects || compressed >= maxCompressed || expanded >= maxExpanded)
      throw new UnverifiedGit('git_objects_exceed_budget');
    const path = 'objects/'+oid.slice(0,2)+'/'+oid.slice(2);
    let bytes: Buffer;
    try {
      bytes = readPinnedFile(reader, root, path, Math.min(1024*kib, maxCompressed-compressed)).bytes;
    } catch (error) {
      if (error instanceof UnverifiedGit && error.message === 'confined_file_unavailable')
        throw new UnverifiedGit('loose_git_object_unavailable');
      throw error;
    }
    compressed += bytes.length;
    let raw: Buffer;
    try {
      raw = inflateSync(bytes, {maxOutputLength: Math.min(inflatedLimits[kind], maxExpanded-expanded)});
    } catch {
      throw new UnverifiedGit('git_object_unreadable_or_over_budget');
    }
    expanded += raw.length;
    const zero = raw.subarray(0,32).indexOf(0);
    if (zero < 1 || raw.subarray(0,zero).toString('latin1') !== kind+' '+(raw.length-zero-1) ||
        createHash(algorithm).update(raw).digest('hex') !== oid) throw new UnverifiedGit('git_object_identity_unverified');
    return raw.subarray(zero+1);
  }

  const commitBody = object(commit,'commit');
  const separator = commitBody.indexOf('\n\n');
  if (separator < 1) throw new UnverifiedGit('commit_format_unsupported');
  const [treeHeader,...headers] = commitBody.subarray(0,separator).toString('latin1').split('\n');
  const rootTree = treeHeader.startsWith('tree ')?treeHeader.slice(5):'';
  if (!validOid.test(rootTree) || headers.some(line=>line.startsWith('tree ')) ||
      headers.filter(line=>line.startsWith('author ')).length!==1 || headers.filter(line=>line.startsWith('committer ')).length!==1)
    throw new UnverifiedGit('commit_format_unsupported');

  function entries(oid: string) {
    const prior = trees.get(oid);
    if (prior) return prior;
    const bytes = object(oid,'tree');
    const parsed = new Map<string, TreeEntry>();
    let offset = 0, last: Buffer | undefined;
    while (offset < bytes.length) {
      if (++entryCount > maxTreeEntries) throw new UnverifiedGit('tree_entries_exceed_budget');
      const space = bytes.subarray(offset,offset+7).indexOf(32);
      if (space < 1) throw new UnverifiedGit('tree_format_unsupported');
      const mode = bytes.subarray(offset,offset+space).toString('latin1');
      const start = offset+space+1;
      const length = bytes.subarray(start,start+256).indexOf(0);
      const idStart = start+length+1;
      if (!treeModes.has(mode) || length < 1 || idStart+width>bytes.length)
        throw new UnverifiedGit('tree_format_unsupported');
      const name = bytes.subarray(start,start+length);
      const key = name.toString('hex');
      // Git orders tree entries as if directory names have a trailing slash.
      const orderingName = mode==='40000'?Buffer.concat([name,Buffer.from('/')]):name;
      if (name.includes(47) || key==='2e' || key==='2e2e' || parsed.has(key) || last && last.compare(orderingName)>=0)
        throw new UnverifiedGit('tree_format_unsupported');
      parsed.set(key,{mode,oid:bytes.toString('hex',idStart,idStart+width)});
      last=orderingName;
      offset=idStart+width;
    }
    trees.set(oid,parsed);
    return parsed;
  }

  function path(name: string) {
    const parts = name.split('/');
    if (parts.length>16) throw new UnverifiedGit('git_path_exceeds_budget');
    let parent = rootTree;
    for (const [index,part] of parts.entries()) {
      const entry = entries(parent).get(Buffer.from(part).toString('hex'));
      if (!entry || index===parts.length-1) return entry;
      if (entry.mode!=='40000') throw new UnverifiedGit('non_directory_in_tree_path');
      parent=entry.oid;
    }
  }

  function blob(oid: string) {
    const prior = blobs.get(oid);
    if (prior) return prior;
    const bytes = object(oid,'blob');
    blobs.set(oid,bytes);
    return bytes;
  }
  const parents = headers.filter(h=>h.startsWith('parent ')).map(h=>h.slice(7));
  // A one-patch forge review requires an ordinary, direct parent. Other
  // repository readers still accept signed and extended commits.
  const simpleParent = headers.length===3 && headers[0].startsWith('parent ') && validOid.test(headers[0].slice(7)) &&
    headers[1].startsWith('author ') && headers[2].startsWith('committer ') && !headers.some(h=>/[\x00-\x1f\x7f]/.test(h));
  return {rootTree,path,blob,entries,parents,simpleParent};
}
