import {isBranchPolicyPath} from '../direct/branch-policy.ts';
import {isGitObjectId} from './git-index.ts';
import {maxNodeEntries,nodeSource} from './verification-profile.ts';
import type {Data} from '../contracts.ts';

// Never place guidance inside a copyable reference. History remains
// inspectable even if this particular selection cannot be executed.
export function operatorGuidance({files,repository,base,head}:Data){
  const notes:string[]=[];
  if(!files.every(nodeSource))
    notes.push('This bundle cannot run in the Node worker. Review a separate change with only JavaScript or TypeScript source files. Supply tests separately.');
  if(files.length>maxNodeEntries)
    notes.push('The Node worker accepts up to '+maxNodeEntries+' source and support files together. Split the change before requesting verification.');
  if(!notes.length)
    notes.push('Node verification uses separate test inputs and allows up to '+maxNodeEntries+' source and support files together. This change has '+files.length+' source '+(files.length===1?'file.':'files.'));
  if(base===head||[base,head].some(ref=>isGitObjectId(ref)||
      !isBranchPolicyPath('/repos/'+repository+'/branches/'+encodeURIComponent(ref)+'/protection')))
    notes.push('To publish, review distinct base and head branch names in the paired repository. Commit IDs alone cannot identify the two branches.');
  return notes;
}
