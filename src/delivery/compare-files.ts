import {createHash} from 'node:crypto';
import {createFolderGrants,type FolderScope} from '../folder-grant.ts';
import {digest,fail,stale} from '../contracts.ts';
import {Fault} from '../registry.ts';
import type {portablePatch} from './portable.ts';
import {rehearsedSubset} from './patch-rehearsal.ts';
import {requireCheckoutMapping} from './patch.ts';

// The one-shot grant opens only the reviewed files and their ancestors.
// Directory listings and unrelated entries are outside this comparison.
export function compareFiles(scope:FolderScope,patch:ReturnType<typeof portablePatch>){
  requireCheckoutMapping(patch);
  const grants=createFolderGrants();
  const start=performance.now();
  try {
    const paths=patch.files.map(file=>file.name);
    const folders=new Set(['']);
    for(const path of paths){
      for(let i=path.indexOf('/');i>=0;i=path.indexOf('/',i+1)){
        folders.add(path.slice(0,i));
        if(folders.size>40)fail(413,'Select fewer or shallower paths for this comparison.');
      }
    }
    const {grantId}=grants.grant(scope);
    let picks:ReturnType<typeof grants.exactPaths>;
    try{
      picks=grants.exactPaths(scope,grantId,paths);
    }catch(error){
      if(error instanceof Fault&&error.code==='FOLDER_UNAVAILABLE')
        fail(409,'A selected project path is absent, renamed or unavailable for safe reading.');
      throw error;
    }
    if(performance.now()-start>4000)stale();
    function read(index:number){
      if(performance.now()-start>5000)stale();
      const {entryId,ancestry}=picks[index];
      const {text,name,version,observation}=grants.selected(scope,{grantId,entryId});
      if(name!==paths[index]||performance.now()-start>5000)stale();
      // The grant and entry handles rotate on confirmation. Pin only the
      // stable directory chain, exact file path, file stamp and contents.
      return {text,name,version,observation:digest([ancestry,observation])};
    }
    const results=patch.files.map((file,index)=>{
      const {text,name,version,observation}=read(index);
      const hash=createHash('sha256').update(text).digest('hex');
      return {name,version,observation,state:hash===file.fromSha256?'original':hash===file.toSha256?'proposed':'different'};
    });
    const files=results.map(({name,version,state},i)=>{
      if(read(i).version!==version)stale();
      return {name,state};
    });
    const status=files.some(f=>f.state==='different')?'conflict':files.every(f=>f.state==='original')?'original':
      files.every(f=>f.state==='proposed')?'proposed':'partial';
    const message={
      conflict:'Some files contain other edits. Resolve those differences before preparing a recovery patch.',
      original:'All selected files match the original contents.',
      proposed:'All selected files match the proposed contents. No forward changes remain.',
      partial:'Only part of the proposal is present. Review a patch for the remaining files or reverse just the matching changes.'
    }[status];
    return {observation:digest(results.map(row=>row.observation)),report:{
      version:1,deliveryId:patch.deliveryId,revision:patch.revision,bundleDigest:patch.bundleDigest,status,message,
      comparedAt:Date.now(),files,coverage:'selected_file_content_only',applicationAllowed:false,executionAllowed:false,effects:[]}};
  }finally{grants.close()}
}

// The daemon freshly verified the portable artifact and, for reverse
// patches, checked dependency order. Restrict it to whole files.
export function recoveryPatch(patch:ReturnType<typeof portablePatch>,report:ReturnType<typeof compareFiles>['report'],observation:string){
  requireCheckoutMapping(patch);
  if(report.status!=='partial'||patch.bundleDigest!==report.bundleDigest||patch.revision!==report.revision||
      patch.deliveryId!==report.deliveryId||patch.files.length!==report.files.length)stale();
  const indices:number[]=[];
  for(const [index,file] of patch.files.entries()){
    const applied=report.files[index];
    if(applied.name!==file.name||!['original','proposed'].includes(applied.state))stale();
    if(applied.state!==(patch.direction==='forward'?'original':'proposed'))continue;
    indices.push(index);
  }
  if(!indices.length||indices.length===patch.files.length)stale();
  const {text,rehearsal}=rehearsedSubset(patch,indices);
  const files=indices.map(index=>patch.files[index]),sha256=rehearsal.patchSha256;
  return {...patch,files,text,sha256,byteLength:Buffer.byteLength(text),recovery:true,rehearsal,
    previewDigest:digest(['delivery.recovery.v1',patch.previewDigest,observation,files,sha256]),
    filename:'rig-'+patch.deliveryId.slice(0,8)+'-partial-'+patch.direction+'-'+sha256.slice(0,12)+'.patch'};
}
