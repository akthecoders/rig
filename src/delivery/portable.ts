import {digest,fail,stale} from '../contracts.ts';
import {unified} from '../source-files.ts';
import {checkSource,sensitiveModelInput} from '../source-checks.ts';
import {checkoutPaths,verifyPatch,type PatchTarget} from './patch.ts';
import {rehearsePatch} from './patch-rehearsal.ts';

// Git's quoted pathnames use octal bytes, not JS or Unicode escape sequences.
// checkoutPaths has already rejected control characters, quotes and backslashes.
function gitPath(prefix:string,name:string) {
  const path=prefix+'/'+name;
  if(/^[\x21-\x7e]+$/.test(path))return path;
  return '"'+Array.from(Buffer.from(path),n=>n>126?'\\'+n.toString(8).padStart(3,'0'):String.fromCharCode(n)).join('')+'"';
}

// A portable, user-requested artifact only. No target path, file I/O, external
// command, executable mode, new files or checkout permission in this protocol.
export function portablePatch(exact:PatchTarget,scope:string[],deliveryId:string,revision:string,proofId:string,
  direction:unknown,previewDigest?:unknown){
  if(direction!=='forward'&&direction!=='reverse')fail(400,'Choose a forward or reverse patch.');
  verifyPatch(exact,scope);
  checkoutPaths(exact.files);
  let text='';
  for(const file of exact.files){
    const {name,before,after}=file;
    if(!before||!after||before===after||[before,after].some(s=>sensitiveModelInput(s)||
        !s.isWellFormed()||/\r(?!\n)|\0|[\p{Cf}]/u.test(s))||checkSource(name,before,after).issues.length)
      fail(409,'Check the selected files for private values, unsupported text or unresolved static findings before exporting.','PATCH_CONTENT');
    const [left,right]=direction==='forward'?[before,after]:[after,before];
    const diff=unified(name,left,right);
    const header='--- a/'+name+'\n+++ b/'+name+'\n';
    if(!diff.startsWith(header+'@@ ')||file.diff!==unified(name,before,after))stale();
    const from=gitPath('a',name),to=gitPath('b',name);
    text+='diff --git '+from+' '+to+'\n--- '+from+'\n+++ '+to+'\n'+diff.slice(header.length);
  }
  const {files,rehearsal}=rehearsePatch(text,exact.files,direction);
  const hash=rehearsal.patchSha256;
  const pin=digest(['delivery.portable.v1',scope,deliveryId,revision,proofId,exact.bundleDigest,direction,hash,files]);
  if(previewDigest!==undefined&&previewDigest!==pin)stale();
  return {version:1,deliveryId,revision,proofId,bundleDigest:exact.bundleDigest,repository:exact.repository,
    ...(exact.snapshotRoot!==undefined&&{checkoutComparisonAllowed:false as const}),
    direction,files,previewDigest:pin,sha256:hash,byteLength:Buffer.byteLength(text),text,rehearsal,
    filename:'rig-'+deliveryId.slice(0,8)+'-'+direction+'-'+hash.slice(0,12)+'.patch',
    applicationAllowed:false,executionAllowed:false,effects:[]};
}
