import {stale} from '../contracts.ts';
import {compareObservedGit, type GitCleanliness} from './git-selection.ts';
import type {PatchTarget} from './patch.ts';

// Live text is classified against the two reviewed strings. A change from
// the base to the proposal can be a normal, unstaged worktree difference.
// It never excuses a staged change, another HEAD or an executable-bit change.
export function selectedReadback(exact:PatchTarget, observations:ReadonlyMap<string,{text:string}>, git:GitCleanliness) {
  let conflict=false, complete=true;
  const files=exact.files.map(({fileId,name:path,before,after},i)=>{
    const row=git.paths[i],live=observations.get(fileId);
    if(!live||!row||row.path!==path||before===after)stale();
    const content=live.text===before?'base':live.text===after?'proposed':'different';
    const evidence=compareObservedGit(row,before,after);
    if(content==='different')conflict=true;
    if(!evidence){
      // The existing reader short-circuits on unsupported Git data, a
      // missing path, an unmerged entry or a staged difference. There is
      // no complete mode and blob observation to recheck in these cases.
      if(row.status==='verified_clean'||row.reason==='worktree_bytes_or_mode_differ_from_head')stale();
      complete=false;
      if(row.status==='dirty')conflict=true;
      const indexConflict=row.status==='dirty'&&['index_differs_from_head','selected_path_missing_from_index',
        'selected_path_unmerged'].includes(row.reason??'');
      return {fileId,path,content,head:'unknown',mode:'unknown',index:indexConflict?'conflict':'unknown'};
    }
    const {head,mode}=evidence;
    if(mode==='changed'||head==='different'||head==='proposed'&&content==='base')conflict=true;
    return {fileId,path,content,head,mode,index:'matches_head'};
  });
  const readback=conflict?'conflict':!complete?'unavailable':files.every(file=>file.content==='base')?'still_base':
    files.every(file=>file.content==='proposed')?'already_proposed':'mixed';
  return {readback,files,complete};
}
