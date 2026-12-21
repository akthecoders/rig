import {createHash} from 'node:crypto';
import {createFolderGrants,type FolderScope} from '../folder-grant.ts';
import {fail,stale} from '../contracts.ts';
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
      const {text,name,version}=grants.selected(scope,{grantId,entryId});
      if(file.name!==name)stale();
      const hash=createHash('sha256').update(text).digest('hex');
      return {name,version,state:hash===file.fromSha256?'original':hash===file.toSha256?'proposed':'different'};
    });
    const files=results.map(({name,version,state},i)=>{
      if(performance.now()-start>5000||grants.selected(scope,{grantId,entryId:picks[i].entryId}).version!==version)stale();
      return {name,state};
    });
    return {version:1,deliveryId:patch.deliveryId,revision:patch.revision,bundleDigest:patch.bundleDigest,
      comparedAt:Date.now(),files,coverage:'selected_file_content_only',applicationAllowed:false,executionAllowed:false,effects:[]};
  }finally{grants.close()}
}
