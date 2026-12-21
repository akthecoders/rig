import {createHash} from 'node:crypto';
import {createFolderGrants,type FolderScope} from '../folder-grant.ts';
import {digest,fail,stale} from '../contracts.ts';
import type {portablePatch} from './portable.ts';

// Restrict the one-shot folder grant to reviewed paths, independent of any
// open browser grant. File contents and unrelated names stay in the daemon.
export function compareFiles(scope:FolderScope,patch:ReturnType<typeof portablePatch>){
  const grants=createFolderGrants();
  const start=performance.now();
  try {
    const {grantId,rootDirectoryId}=grants.grant(scope);
    const folders=new Map<string,ReturnType<typeof grants.list>>();
    const picks=patch.files.map(file=>{
      let directoryId:string=rootDirectoryId;
      const parts=file.name.split('/');
      for(const [index,name] of parts.entries()){
        if(performance.now()-start>4000||folders.size>=40)fail(413,'Select fewer or shallower paths for this comparison.');
        let list=folders.get(directoryId);
        if(!list){
          list=grants.list(scope,{grantId,directoryId});
          folders.set(directoryId,list);
        }
        if(list.truncated)fail(409,'The project directory listing is incomplete. Review the paths manually.');
        const item=list.entries.find(entry=>entry.name===name);
        if(!item||item.kind!==(index===parts.length-1?'file':'directory'))
          fail(409,'A selected project path is absent, renamed or unavailable for safe reading.');
        directoryId=item.entryId;
      }
      return {file,entryId:directoryId};
    });
    const results=picks.map(({file,entryId})=>{
      const {text,name,version,observation}=grants.selected(scope,{grantId,entryId});
      if(file.name!==name)stale();
      const hash=createHash('sha256').update(text).digest('hex');
      return {name,version,observation,state:hash===file.fromSha256?'original':hash===file.toSha256?'proposed':'different'};
    });
    const files=results.map(({name,version,state},i)=>{
      if(performance.now()-start>5000||grants.selected(scope,{grantId,entryId:picks[i].entryId}).version!==version)stale();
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

// The daemon generated and verified the complete portable artifact and,
// for reverse patches, checked dependency order. Restrict it to whole files.
// Every actual hunk line has a diff prefix, so it cannot begin a Git header.
export function recoveryPatch(patch:ReturnType<typeof portablePatch>,report:ReturnType<typeof compareFiles>['report'],observation:string){
  if(report.status!=='partial'||patch.bundleDigest!==report.bundleDigest||patch.revision!==report.revision||
      patch.deliveryId!==report.deliveryId||patch.files.length!==report.files.length)stale();
  const sections=patch.text.split(/(?<=\n)(?=diff --git )/);
  if(sections.length!==patch.files.length)stale();
  const files=[];
  let text='';
  for(const [index,file] of patch.files.entries()){
    const applied=report.files[index];
    if(applied.name!==file.name||!['original','proposed'].includes(applied.state)||!sections[index].startsWith('diff --git '))stale();
    if(applied.state!==(patch.direction==='forward'?'original':'proposed'))continue;
    files.push(file);
    text+=sections[index];
  }
  if(!files.length||files.length===patch.files.length)stale();
  const sha256=createHash('sha256').update(text,'utf8').digest('hex');
  return {...patch,files,text,sha256,byteLength:Buffer.byteLength(text),recovery:true,
    previewDigest:digest(['delivery.recovery.v1',patch.previewDigest,observation,files,sha256]),
    filename:'rig-'+patch.deliveryId.slice(0,8)+'-partial-'+patch.direction+'-'+sha256.slice(0,12)+'.patch'};
}
