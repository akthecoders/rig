import {closeSync,constants,fstatSync,openSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {pinCheckout} from '../checkout.ts';
import {digest,stale} from '../contracts.ts';
import {readPinnedHead} from '../delivery/basis.ts';
import {readPinnedFile,statIdentity,type SafeReader} from '../delivery/git-read.ts';
import {sourceName} from '../source-files.ts';
import {pathField,recipe,sourceRecipe,type LocalCheckout} from './model.ts';

// This record is daemon-local. Only scanApply can issue it, from the subset
// whose contents were actually admitted. Clients cannot supply stored paths.
export type TrackingGrant={version:1;root:string;rootIdentity:string;checkoutGeneration:string;
  instance:string;paths:string[];gaps:string[]};
type Sample={signature:string;checkout?:LocalCheckout;files?:{path:string;text:string}[];revision?:string;recheck:()=>void};
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});

export function withTrackedRead<T>(p:string,actor:string,grant:TrackingGrant,previous:string|null,apply:(sample:Sample)=>T){
  if(grant.version!==1||!grant.paths.length||grant.paths.length>150||new Set(grant.paths).size!==grant.paths.length||
    grant.paths.some(path=>sourceName(path)!==path||pathField(path)!==path))stale();
  const native:SafeReader=createRequire(import.meta.url)(fileURLToPath(new URL('../../build/folder-helper.node',import.meta.url)));
  const pin=pinCheckout(grant.root,true);
  let root:number|undefined;
  try{
    if(pin.rootId!==grant.rootIdentity||pin.gitHandle===undefined||!pin.gitId||!pin.valid())stale();
    const git={fd:pin.gitHandle,identity:pin.gitId};
    const instance=digest(['context.checkout.v1',p,actor,grant.checkoutGeneration,pin.rootId,git.identity]);
    if(instance!==grant.instance)stale();
    root=openSync(grant.root,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
    const fd=root;
    if(statIdentity(fstatSync(fd,{bigint:true}))!==pin.rootId||!native.ready(fd))stale();
    const head=readPinnedHead(git);
    function stamp(path:string){
      const file=native.openEntry(fd,path,false,true);
      try{
        const s=fstatSync(file,{bigint:true});
        if(!s.isFile()||s.nlink!==1n||s.size>96000n)stale();
        return [statIdentity(s),s.size,s.nlink,s.mode,s.ctimeNs,s.mtimeNs].join(':');
      }finally{closeSync(file)}
    }
    const stamps=grant.paths.map(stamp);
    const signature=digest([recipe,sourceRecipe(grant.paths),head.headVersion,grant.paths,stamps]);
    function recheck(){
      if(!pin.valid()||grant.paths.some((path,i)=>stamp(path)!==stamps[i])||
        readPinnedHead(git).headVersion!==head.headVersion||!pin.valid())stale();
    }
    if(signature===previous){
      recheck();
      return apply({signature,recheck});
    }
    let bytes=0;
    const files=grant.paths.map((path,i)=>{
      const {bytes:data,version}=readPinnedFile(native,fd,path,96000);
      if(stamps[i]!==version)stale();
      bytes+=data.length;
      if(bytes>384000)stale();
      const text=decoder.decode(data);
      if([...text].length>24000)stale();
      return {path,text};
    });
    recheck();
    const selectionDigest=digest(files);
    const checkout={instance,commit:head.head,branch:head.branch,selectionDigest};
    return apply({signature,files,checkout,revision:head.head+':tree-'+selectionDigest.slice(0,24),recheck});
  }finally{if(root!==undefined)closeSync(root);pin.close()}
}
