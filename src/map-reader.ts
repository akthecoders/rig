import {randomUUID} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {realpathSync} from 'node:fs';
import type {TrackingGrant} from './context/tracked-read.ts';
import {identity,pinCheckout} from './checkout.ts';
import {readPinnedHead} from './delivery/basis.ts';
import {createFolderGrants,type FolderScope} from './folder-grant.ts';
import {digest,fail,id,missing,stale,textField,type Data} from './contracts.ts';

const supported=/\.(?:[mc]?[jt]sx?|py|swift|java|go|rs|kt|css|vue|html|scala|cpp|cs|rb|php|c|h|json|toml|proto|graphql|ya?ml|md|sql)$/i;
const ignored=/^(?:dist|build|out|target|coverage|Pods|vendor|node_modules|__pycache__)$/i;
type Selection={scope:FolderScope;grantId:string;entries:Map<string,string>;source:Data;generation:number;expires:number;truncated:boolean};

// Listing reveals only candidate names. Contents are imported after the second,
// explicit request. A pinned root and entry stamps fence path replacements.
export function mapReader(){
  const grants=createFolderGrants(),pending=new Map<string,Selection>();
  function discard(k:string){
    const item=pending.get(k);
    if(!item)return;
    pending.delete(k);
    try{grants.revoke(item.scope,{grantId:item.grantId})}catch{/* expired or already replaced */}
  }
  function preview(p:string,principal:string,a:Data,info:Data,source:Data,defaultRoot:string,pin?:string){
    if(!source||!['repo','folder'].includes(source.kind))missing();
    const raw=a.root===undefined?defaultRoot:textField(a.root,1024);
    if(!isAbsolute(raw)||/[\p{Cc}\p{Cf}]/u.test(raw))fail(400,'Choose an absolute directory.');
    let root:string,rootIdentity:string;
    try{root=realpathSync(raw);rootIdentity=identity(root)}catch{fail(404,'Directory unavailable.')}
    if(pin&&pin!==rootIdentity)fail(409,'Choose the previously reviewed directory or add a separate source.');
    for(const [key,item] of pending)if(item.expires<=performance.now()||item.scope.contextId===a.contextId)discard(key);
    if(pending.size>=16)fail(413,'Close a previous folder preview first.');
    const scope={projectId:p,principalId:principal,root,rootIdentity,checkoutGeneration:info.checkoutGeneration,
      contextId:a.contextId,workItemId:source.id,taskId:source.id,sessionId:source.id};
    const {grantId,rootDirectoryId}=grants.grant(scope);
    const previewId=randomUUID(),entries=new Map<string,string>();
    const selection:Selection={scope,grantId,entries,source,generation:a.generation,expires:performance.now()+60000,truncated:false};
    pending.set(previewId,selection);
    try{
      const queue:{id:string;path:string}[]=[{id:rootDirectoryId,path:''}];
      for(let i=0;i<queue.length;i++){
        if(i>=64||entries.size>=150){selection.truncated=true;break}
        const dir=queue[i],page=grants.list(scope,{grantId,directoryId:dir.id});
        selection.truncated||=page.truncated;
        for(const item of page.entries){
          const path=dir.path+item.name;
          if(source.scope&&!path.startsWith(source.scope+'/')&&
            !(item.kind==='directory'&&(path===source.scope||source.scope.startsWith(path+'/'))))continue;
          if(item.kind==='directory'){
            if(!ignored.test(item.name))queue.push({id:item.entryId,path:path+'/'});
          }else if(supported.test(item.name)||item.name==='go.mod'||item.name==='setup.cfg'){
            if(entries.size<150)entries.set(path,item.entryId);
            else selection.truncated=true;
          }
        }
      }
      if(!entries.size)fail(400,'No eligible source files. Import selected snapshots instead.');
      return {previewId,root,sourceId:source.id,files:[...entries.keys()],truncated:selection.truncated,
        limits:'Selected text only · 24,000 characters per file · 384,000 bytes total · 60 seconds to confirm'};
    }catch(e){discard(previewId);throw e}
  }
  async function capture(p:string,a:Data,validate:(selection:Selection)=>void){
    const key=id(a.previewId),s=pending.get(key);
    if(!s||s.scope.contextId!==a.contextId||s.scope.projectId!==p||s.expires<=performance.now())stale();
    if(!Array.isArray(a.files)||!a.files.length||a.files.length>s.entries.size||new Set(a.files).size!==a.files.length||
      a.files.some((path:unknown)=>typeof path!=='string'||!s.entries.has(path)))fail(400,'Confirm the listed files.');
    if(a.track!==undefined&&(typeof a.track!=='boolean'||a.track&&s.source.kind!=='repo'))
      fail(400,'Tracking requires a reviewed Git repository selection.');
    const {scope,grantId,source}=s;
    pending.delete(key);
    let pin:ReturnType<typeof pinCheckout>|undefined;
    try{
      validate(s);
      if(source.kind==='repo'){
        try {
          pin=pinCheckout(scope.root,true);
        } catch {
          fail(409,'Cannot pin this local Git checkout. Use a folder snapshot for an unversioned tree.');
        }
        if(pin.rootId!==scope.rootIdentity||!pin.valid())stale();
      }
      const git=pin?.gitHandle!==undefined&&pin.gitId!==undefined?{fd:pin.gitHandle,identity:pin.gitId}:undefined;
      const instance=git?digest(['context.checkout.v1',scope.projectId,scope.principalId,scope.checkoutGeneration,
        scope.rootIdentity,git.identity]):undefined;
      const priorInstance=source.checkout?.instance??source.checkoutFence;
      if(priorInstance&&instance!==priorInstance)stale();
      const before=git?readPinnedHead(git):undefined;
      const paths=(a.files as string[]).slice().sort();
      const files:{path:string;text:string}[]=[],versions:string[]=[];
      let bytes=0,skipped=0;
      for(const path of paths){
        const entryId=s.entries.get(path)!;
        try{
          const r=grants.selected(scope,{grantId,entryId});
          if([...r.text].length>24000||bytes+Buffer.byteLength(r.text)>384000){skipped++;continue}
          bytes+=Buffer.byteLength(r.text);files.push({path,text:r.text});versions.push(r.version);
        }catch(e){if([400,422].includes((e as Data).status)){skipped++;continue}throw e}
      }
      if(!files.length)fail(400,'No eligible contents. Select smaller, non-sensitive text files.');
      for(const [i,file] of files.entries())
        if(grants.selected(scope,{grantId,entryId:s.entries.get(file.path)!}).version!==versions[i])stale();
      if(git&&(!pin?.valid()||before?.headVersion!==readPinnedHead(git).headVersion||!pin.valid()))stale();
      validate(s);
      if(performance.now()>=s.expires)stale();
      const selectionDigest=digest(files);
      const checkout=before&&instance?{instance,commit:before.head,branch:before.branch,selectionDigest}:undefined;
      const revision=(before?before.head+':':'')+'tree-'+selectionDigest.slice(0,24);
      const gaps=['Selected local files only. Working changes may differ from the commit.'];
      if(s.truncated)gaps.push('Directory listing was bounded.');
      if(skipped)gaps.push(skipped+' selected files omitted by content or size limits.');
      if(a.track&&skipped)fail(400,'Tracking requires every selected file to pass the snapshot limits. Review a smaller selection.');
      const trackingGrant:TrackingGrant|undefined=a.track&&checkout?{version:1,root:scope.root,rootIdentity:scope.rootIdentity,
        checkoutGeneration:scope.checkoutGeneration,instance:checkout.instance,paths:files.map(f=>f.path),gaps}:undefined;
      return {rootIdentity:scope.rootIdentity,checkoutGeneration:scope.checkoutGeneration,checkout,trackingGrant,
        snapshot:{sourceId:source.id,version:source.version,generation:s.generation,files,revision,gaps}};
    }finally{
      pin?.close();
      try{grants.revoke(scope,{grantId})}catch{/* expired */}
    }
  }
  return {preview,capture,clear(p:string){grants.revokeProject(p);for(const [k,v] of pending)if(v.scope.projectId===p)discard(k)},
    close(){pending.clear();grants.close()}};
}
