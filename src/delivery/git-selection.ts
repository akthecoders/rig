import {createHash} from 'node:crypto';
import {digest, stale} from '../contracts.ts';
import {gitModes, objectFormat, parseIndex} from './git-index.ts';
import {readPinnedFile, recheckFile, UnverifiedGit, type SafeReader} from './git-read.ts';
import {readCommitTree} from './git-tree.ts';

type PathCleanliness = {path: string; status: 'verified_clean' | 'dirty' | 'unknown'; reason?: string};
export type GitCleanliness = {
  status: PathCleanliness['status'];
  reason?: string;
  paths: PathCleanliness[];
  tree?: string;
  indexEvidenceDigest?: string;
  evidenceDigest?: string;
};

const maxIndex = 4*1024*1024;
const maxFile = 96*1024;

// This evidence belongs to the exact in-process observation. Keep the blob
// commitment off the wire, including for ordinary clean-base previews.
const compared = new WeakMap<PathCleanliness,{commitment:string;mode:'same'|'changed'}>();
const commitment = (bytes:Buffer|string) => createHash('sha256').update(bytes).digest('hex');

export function compareObservedGit(row:PathCleanliness, base:string, proposed:string) {
  const observed = compared.get(row);
  if (!observed) return;
  const head = observed.commitment===commitment(base)?'base':
    observed.commitment===commitment(proposed)?'proposed':'different';
  return {head,mode:observed.mode} as const;
}

export function verifyGitSelection(reader: SafeReader, gitFd: number, rootFd: number, head: string,
  files: readonly {name: string; text: string}[]) {
  let tree: string | undefined, indexEvidenceDigest: string | undefined;
  const checks: {fd: number; path: string; version: string}[] = [];
  const evidence: {path: string; oid: string; mode: number; version: string}[] = [];
  const recheck = () => {
    for (const {fd,path,version} of checks) recheckFile(reader,fd,path,version);
  };
  const report = (paths: PathCleanliness[], reason?: string) => {
    const status = paths.some(row=>row.status==='dirty')?'dirty':
      paths.some(row=>row.status==='unknown')?'unknown':'verified_clean';
    const cleanliness: GitCleanliness = {status,paths,reason,tree,indexEvidenceDigest,
      evidenceDigest:digest(['delivery.selected-git.v1',head,tree,indexEvidenceDigest,paths,evidence])};
    return {cleanliness,recheck};
  };
  try {
    let index: ReturnType<typeof readPinnedFile>;
    try {
      index=readPinnedFile(reader,gitFd,'index',maxIndex);
    } catch (error) {
      if(error instanceof UnverifiedGit&&error.message==='confined_file_unavailable')throw new UnverifiedGit('git_index_unavailable');
      throw error;
    }
    checks.push({fd:gitFd,path:'index',version:index.version});
    indexEvidenceDigest=digest(['delivery.git-index.v1',index.version,createHash('sha256').update(index.bytes).digest('hex')]);
    const {entries} = parseIndex(index.bytes,objectFormat(head),files.map(file=>file.name));
    const selected = readCommitTree(reader,gitFd,head);
    tree=selected.rootTree;
    const paths=files.map(({name:path,text}):PathCleanliness=>{
      try {
        const tracked=selected.path(path), staged=entries.get(path);
        if (!tracked) return {path,status:'dirty',reason:'selected_path_missing_from_head'};
        if (!staged) return {path,status:'dirty',reason:'selected_path_missing_from_index'};
        if (staged.length!==1||staged[0].stage!==0) return {path,status:'dirty',reason:'selected_path_unmerged'};
        const indexEntry=staged[0];
        if (tracked.mode!=='100644'&&tracked.mode!=='100755')
          return {path,status:'unknown',reason:'selected_tree_entry_is_not_a_regular_file'};
        const mode=tracked.mode==='100755'?gitModes.executable:gitModes.regular;
        if(indexEntry.oid!==tracked.oid||indexEntry.mode!==mode)
          return {path,status:'dirty',reason:'index_differs_from_head'};
        if(indexEntry.extended||(indexEntry.flags&0x8000))
          return {path,status:'unknown',reason:'selected_index_flags_unsupported'};
        const committed=selected.blob(tracked.oid);
        const live=readPinnedFile(reader,rootFd,path,maxFile);
        checks.push({fd:rootFd,path,version:live.version});
        if (!live.bytes.equals(Buffer.from(text))) stale();
        const liveMode=(live.mode&0o100n)?gitModes.executable:gitModes.regular;
        evidence.push({path,oid:tracked.oid,mode:liveMode,version:live.version});
        const row:PathCleanliness = !live.bytes.equals(committed)||liveMode!==mode ?
          {path,status:'dirty',reason:'worktree_bytes_or_mode_differ_from_head'} : {path,status:'verified_clean'};
        compared.set(row,{commitment:commitment(committed),mode:liveMode===mode?'same':'changed'});
        return row;
      } catch (error) {
        if (error instanceof UnverifiedGit) return {path,status:'unknown',reason:error.message};
        throw error;
      }
    });
    const reason=paths.some(row=>row.status==='dirty')?'selected_path_differs_from_head_or_index':
      paths.some(row=>row.status==='unknown')?'selected_path_git_state_unverified':undefined;
    return report(paths,reason);
  } catch (error) {
    if (error instanceof UnverifiedGit) {
      return report(files.map(file=>({path:file.name,status:'unknown',reason:error.message})),error.message);
    }
    throw error;
  }
}
