// A trusted operator selects the disposable bare repository and exact
// names at startup. Never run Git, read a working tree, resolve alternates,
// inspect remotes or interpret repository hooks as commands.
import {closeSync,constants,fstatSync,openSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {pinCheckout} from '../checkout.ts';
import {digest,fail} from '../contracts.ts';
import {isGitObjectId} from '../delivery/git-index.ts';
import {readPinnedFile,recheckFile,statIdentity,type SafeReader} from '../delivery/git-read.ts';
import {readCommitTree} from '../delivery/git-tree.ts';
import {checkoutPaths} from '../delivery/patch.ts';
import {destination,fileCommitments,inspectSource,requireForge,type Conditions,type ForgeSource} from './basis.ts';

export type BareBinding={root:string;rootIdentity:string;repository:string;accountId:string;repoId:string;base:string;head:string};
type BareSource=BareBinding&Conditions&{paths:string[];protectionRevision:string};
type Native=SafeReader&{exactPath:(root:number,child:number,name:string)=>boolean};
type Refs={baseCommit:string;headCommit:string};

function pinned<T>(binding:BareBinding,read:(refs:Refs,reader:SafeReader,fd:number)=>T){
  const {root,rootIdentity,repository,accountId,repoId,base,head}=binding;
  destination(repository,accountId,repoId,base,head);
  requireForge(typeof root==='string'&&!root.includes('/.git/')&&!root.endsWith('/.git'));
  const pin=pinCheckout(root,false);
  let handle:number|undefined;
  try{
    const native:Native=createRequire(import.meta.url)(fileURLToPath(new URL('../../build/folder-helper.node',import.meta.url)));
    handle=openSync(root,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
    const fd=handle;
    requireForge(pin.rootId===rootIdentity&&statIdentity(fstatSync(fd,{bigint:true}))===rootIdentity&&
      pin.valid()&&native.ready(fd));
    const reader:SafeReader={ready:native.ready,openEntry(parent,path,dir,contents){
      const child=native.openEntry(parent,path,dir,contents);
      try{requireForge(native.exactPath(parent,child,path));return child}
      catch(error){closeSync(child);throw error}
    }};
    const ref=(name:string)=>{
      const path='refs/heads/'+name;
      const {bytes,version}=readPinnedFile(reader,fd,path,65);
      const oid=bytes.toString('latin1').replace(/\n$/,'');
      requireForge(isGitObjectId(oid));
      return {path,oid,version};
    };
    const left=ref(base),right=ref(head);
    requireForge(left.oid.length===right.oid.length);
    const result=read({baseCommit:left.oid,headCommit:right.oid},reader,fd);
    for(const item of [left,right])recheckFile(reader,fd,item.path,item.version);
    requireForge(pin.valid());
    return result;
  }finally{if(handle!==undefined)closeSync(handle);pin.close()}
}
function unavailable():never{
  fail(409,'The selected bare refs and exact change could not be verified. Recheck the approved source.','FORGE_SOURCE_UNAVAILABLE');
}
export function readBareRefs(binding:BareBinding){
  try{return pinned(binding,refs=>refs)}catch{return unavailable()}
}

// Direct one-parent change only. Every differing tree entry must be an
// approved regular file or its ancestor. Equal subtrees need no reads.
// Never materialize names or contents of unrelated blobs.
export function readBareForge(binding:BareSource):ForgeSource{
  try{
    const {repository,accountId,repoId,base,head,paths,revision,protectionRevision,checks,requiredChecks,observedAt}=binding;
    requireForge(Array.isArray(paths)&&paths.length>=1&&paths.length<=10);
    checkoutPaths(paths.map(name=>({name})));
    return pinned(binding,({baseCommit,headCommit},reader,root)=>{
      const before=readCommitTree(reader,root,baseCommit),after=readCommitTree(reader,root,headCommit);
      requireForge(after.simpleParent&&after.parents.length===1&&after.parents[0]===baseCommit);
      function compare(left:string,right:string,selected:string[][]){
        const a=before.entries(left),b=after.entries(right);
        requireForge(a.size===b.size);
        for(const [key,old] of a){
          const next=b.get(key);
          requireForge(next&&old.mode===next.mode);
          if(old.oid===next.oid)continue;
          const related=selected.filter(parts=>parts[0]===key);
          requireForge(related.length);
          if(old.mode==='40000'){
            requireForge(related.every(parts=>parts.length>1));
            compare(old.oid,next.oid,related.map(parts=>parts.slice(1)));
          }else requireForge(old.mode==='100644'&&related.length===1&&related[0].length===1);
        }
      }
      const selected=paths.map(path=>path.split('/').map(part=>Buffer.from(part).toString('hex')));
      requireForge(selected.every(parts=>parts.length<=16));
      compare(before.rootTree,after.rootTree,selected);
      const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
      const files=paths.map(path=>{
        const a=before.path(path),b=after.path(path);
        requireForge(a&&b&&a.mode==='100644'&&b.mode===a.mode&&a.oid!==b.oid);
        return {path,beforeDigest:digest(decoder.decode(before.blob(a.oid))),afterDigest:digest(decoder.decode(after.blob(b.oid)))};
      });
      const source:ForgeSource={
        target:{provider:'github',accountId,repoId,repository,base,head,baseCommit,headCommit,
          protectionRevision,...fileCommitments(files)},
        revision,observedAt,files,requiredChecks,checks};
      inspectSource(source);
      return source;
    });
  }catch{return unavailable()}
}
