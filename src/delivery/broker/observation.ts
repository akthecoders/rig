import {createHash} from 'node:crypto';
import {closeSync,fstatSync,lstatSync,readSync,realpathSync,type BigIntStats} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {identity} from '../../checkout.ts';
import {requireCheckoutPackage} from '../../isolation/review-build.ts';
import {digest,id} from '../../contracts.ts';
import {readPinnedHead} from '../basis.ts';
import {statIdentity,type SafeReader} from '../git-read.ts';
import {compareObservedGit,verifyGitSelection} from '../git-selection.ts';
import {matchesExchange,requireBroker,type ApprovedCheckout,type CheckoutObservation,type CheckoutCheckpoint,type SealedStage} from './plan.ts';
import {isOperatorProvision} from '../checkout-operator.ts';
import {isRecoveryProvision} from '../checkout-broker.ts';
import {isQualification} from './qualification.ts';
import type {CleanupPacket,Provision} from './journal.ts';

type Reader=SafeReader&{exactPath(root:number,file:number,name:string):boolean};
type Native={
  boundary():number;
  acquire(path:string):number;release():number;
  entry(path:string,directory:boolean):number;
  names(path:string):{name:Buffer;directory:boolean}[];
  exchange(path:string,fd:number,before:Buffer,after:Buffer,stage:string,mark:(fd:number,parent:number,swapped:boolean)=>boolean,
    deadline:bigint,expiresAt:bigint):number;
  discard(path:string,fd:number,stageFd:number,parent:number,leaf:string,keep:Buffer,remove:Buffer,
    deadline:bigint,expiresAt:bigint):number;
};
function load(name:'folder-helper'|'checkout-broker'|'checkout-qualification',root:string){
  const path=fileURLToPath(new URL('../../../build/'+name+'.node',import.meta.url));
  requireBroker(!path.startsWith(root+'/')&&realpathSync(path)===path);
  for(const item of [dirname(path),path]){
    const st=lstatSync(item);
    requireBroker((item===path?st.isFile()&&st.nlink===1:st.isDirectory())&&
      (st.uid===0||st.uid===process.geteuid!())&&!(st.mode&0o022));
  }
  return createRequire(import.meta.url)(path);
}
const stat=(fd:number)=>fstatSync(fd,{bigint:true});
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const stable=(s:BigIntStats)=>[statIdentity(s),s.mode,s.uid,s.gid].join(':');
const version=(s:BigIntStats)=>digest([stable(s),s.size,s.ctimeNs,s.mtimeNs,s.nlink].join(':'));
// Unlike ctime, birth and last content modification survive a rename.
function fileIdentity(s:BigIntStats){
  requireBroker(s.birthtimeNs>0n&&s.isFile()&&s.nlink===1n);
  return digest([stable(s),s.size,s.mtimeNs].join(':'));
}
function contents(fd:number,s:BigIntStats){
  const bytes=Buffer.alloc(Number(s.size));
  for(let i=0;i<bytes.length;){
    const n=readSync(fd,bytes,i,bytes.length-i,i);
    requireBroker(n>0);
    i+=n;
  }
  requireBroker(version(stat(fd))===version(s));
  return bytes;
}
type Stage={path:string;identity:string};

// This volume is a dedicated, bounded disposable copy. Include hidden,
// ignored and untracked files, the actual index, refs and loose objects.
// Directory mtimes legitimately change during our sibling exchanges.
function inventory(native:Native,reader:Reader,root:number,value:ApprovedCheckout,stage?:Stage){
  const chosen=new Map(value.exact.files.map(file=>[file.name,Math.max(Buffer.byteLength(file.before),Buffer.byteLength(file.after))]));
  const selected=new Map<string,{text:string;file:CheckoutObservation['files'][number]}>();
  const rows:string[][]=[];
  let count=0,remaining=32*1024*1024,seenStage=false;
  function visit(parent:string,depth:number){
    requireBroker(depth<=24);
    const names=new Set<string>();
    for(const item of native.names(parent||'.')){
      const leaf=decoder.decode(item.name),key=leaf.normalize('NFKC').toLowerCase();
      const path=parent?parent+'/'+leaf:leaf;
      requireBroker(++count<=2049&&!names.has(key)&&!['','.','..'].includes(key)&&!/[\/\\\0]/.test(key));
      names.add(key);
      if(key==='.git')requireBroker(path==='.git'&&item.directory);
      if(path.startsWith('.git/'))requireBroker(!key.endsWith('.lock')&&
        !/^\.git\/(?:MERGE_HEAD|REVERT_HEAD|CHERRY_PICK_HEAD|BISECT_START|rebase-merge|rebase-apply|sequencer|commondir|objects\/info\/alternates)$/.test(path));
      const fd=native.entry(path,item.directory);
      try{
        const before=stat(fd);
        if(key.startsWith('.rig-broker-')){
          requireBroker(stage&&path===stage.path&&!seenStage&&fileIdentity(before)===stage.identity);
          seenStage=true;
        }else if(item.directory){
          rows.push([path,stable(before)]);
          visit(path,depth+1);
          requireBroker(version(stat(fd))===version(before));
        }else{
          requireBroker(before.size>=0n&&before.size<=BigInt(remaining));
          // Reserve the larger side of every change, including when a
          // partial application would be larger than either final tree.
          remaining-=Math.max(Number(before.size),chosen.get(path)??0);
          requireBroker(remaining>=0);
          const bytes=contents(fd,before);
          if(chosen.has(path)){
            const mode=Number(before.mode&0o7777n);
            requireBroker((mode===0o644||mode===0o755)&&bytes.length<=96*1024&&reader.exactPath(root,fd,path));
            const text=decoder.decode(bytes);
            selected.set(path,{text,file:{path,mode,version:version(before),identity:fileIdentity(before),
              contentDigest:digest(text),headDigest:''}});
          }else rows.push([path,version(before),createHash('sha256').update(bytes).digest('hex')]);
        }
      }finally{closeSync(fd)}
    }
  }
  const before=stat(root);
  visit('',0);
  requireBroker(count<=2048+Number(seenStage)&&Boolean(stage)===seenStage&&selected.size===chosen.size&&
    version(stat(root))===version(before));
  rows.sort(([a],[b])=>a<b?-1:a>b?1:0);
  return {selected,unaffectedDigest:digest([stable(before),rows])};
}

export function pinVolume(config:Provision,value:ApprovedCheckout){
  const fixture=isQualification(config),recovery=isRecoveryProvision(config),path=config.root;
  requireBroker((fixture?!value.admission:(isOperatorProvision(config)||recovery)&&!!value.admission)&&config.exclusive()===true);
  const {target,exact}=value;
  const pin=()=>{
    if(!fixture)requireBroker(value.admission?.nativeDigest===requireCheckoutPackage());
    requireBroker(identity(path)===target.rootIdentity&&identity(join(path,'.git'))===target.gitIdentity);
  };
  pin();
  const native:Native=load(fixture?'checkout-qualification':'checkout-broker',path),reader:Reader=load('folder-helper',path);
  pin();
  requireBroker(native.boundary()===(fixture?2:1));
  const root=native.acquire(path);
  let gitFd:number|undefined;
  function close(){
    try{if(gitFd!==undefined)closeSync(gitFd)}finally{native.release()}
  }
  try{
    const git={fd:gitFd=native.entry('.git',true),identity:target.gitIdentity};
    function check(){
      pin();
      requireBroker(statIdentity(stat(root))===target.rootIdentity&&statIdentity(stat(git.fd))===target.gitIdentity&&
        reader.ready(root)&&reader.ready(git.fd));
    }
    check();
    function observe(stage?:Stage):CheckoutObservation{
      check();
      const {head,branch,headVersion}=readPinnedHead(git);
      requireBroker(branch===target.branch&&head===target.commit);
      const {selected,unaffectedDigest}=inventory(native,reader,root,value,stage);
      const live=exact.files.map(({name})=>({name,text:selected.get(name)!.text}));
      const verification=verifyGitSelection(reader,git.fd,root,head,live);
      const {paths,tree,indexEvidenceDigest:indexDigest}=verification.cleanliness;
      requireBroker(tree&&indexDigest&&paths.length===live.length);
      const files=exact.files.map(({name,before,after,beforeDigest},i)=>{
        const proof=compareObservedGit(paths[i],before,after);
        requireBroker(paths[i].path===name&&proof?.head==='base'&&proof.mode==='same');
        return {...selected.get(name)!.file,headDigest:beforeDigest};
      });
      verification.recheck();
      requireBroker(readPinnedHead(git).headVersion===headVersion);
      check();
      return {head,branch,headVersion,tree,indexDigest,unaffectedDigest,files};
    }
    function exchange(current:CheckoutObservation,index:number,reverse:boolean,requestId:string,
      mark:(identity:string,record:SealedStage)=>void,authorized:()=>void,
      deadline:bigint,expiresAt:bigint){
      const {name,before,after}=exact.files[index],expected=current.files[index];
      const [from,to]=reverse?[after,before]:[before,after];
      const leaf='.rig-broker-'+id(requestId),stage=join(dirname(name),leaf);
      const fd=native.entry(name,false);
      try{
        requireBroker(reader.exactPath(root,fd,name)&&expected.version===version(stat(fd))&&expected.contentDigest===digest(from));
        authorized();
        check();
        let sealed:string|undefined;
        requireBroker(native.exchange(name,fd,Buffer.from(from),Buffer.from(to),leaf,(candidate,parent,swapped)=>{
          const info=stat(candidate),identity=fileIdentity(info);
          if(swapped===false){
            requireBroker(!sealed);
            mark(identity,{leaf,parent:digest(stable(stat(parent))),version:version(info)});
            sealed=identity;
          }else requireBroker(swapped===true&&sealed===identity);
          authorized();
          const actual=observe({path:stage,identity:swapped?expected.identity:identity});
          requireBroker(swapped?matchesExchange(current,actual,index,identity,digest(to)):digest(actual)===digest(current));
          authorized();
          check();
          return true;
        },deadline,expiresAt)===1);
      }finally{closeSync(fd)}
    }
    function orphan(last?:CheckoutCheckpoint){
      requireBroker(recovery&&last?.stage&&last.stagedIdentity&&last.remaining.length);
      const {name}=exact.files[last.remaining[0]],{leaf,parent}=last.stage;
      requireBroker(leaf==='.rig-broker-'+id(leaf.slice(12)));
      const path=join(dirname(name),leaf),dir=native.entry(dirname(name),true);
      try{
        requireBroker(digest(stable(stat(dir)))===parent);
        const fd=native.entry(path,false);
        try{
          const info=stat(fd),identity=fileIdentity(info);
          requireBroker(info.size<=96n*1024n&&(identity===last.stagedIdentity||identity===last.observed.files[last.remaining[0]].identity));
          const contentDigest=digest(decoder.decode(contents(fd,info)));
          const observed=observe({path,identity});
          requireBroker(version(stat(fd))===version(info)&&digest(stable(stat(dir)))===parent);
          return {observed,orphan:{identity,contentDigest,version:version(info)}};
        }finally{closeSync(fd)}
      }finally{closeSync(dir)}
    }
    function discard(packet:CleanupPacket,authorized:()=>void,deadline:bigint){
      requireBroker(recovery);
      const {index,stage,observed,orphan}=packet,{name,before,after,beforeDigest}=exact.files[index];
      const current=observed.files[index];
      const [keep,remove]=current.contentDigest===beforeDigest?[before,after]:[after,before];
      const fds:number[]=[];
      function open(path:string,directory=false){
        const fd=native.entry(path,directory);
        fds.push(fd);return fd;
      }
      try{
        const dir=open(dirname(name),true),fd=open(name),temporary=open(join(dirname(name),stage.leaf));
        authorized();check();
        requireBroker(digest(stable(stat(dir)))===stage.parent&&version(stat(fd))===current.version&&
          version(stat(temporary))===orphan.version&&digest(remove)===orphan.contentDigest&&
          native.discard(name,fd,temporary,dir,stage.leaf,Buffer.from(keep),Buffer.from(remove),deadline,
            BigInt(packet.recovery.permit.expiresAt))===1);
      }finally{for(const fd of fds)closeSync(fd)}
    }
    return {observe,exchange,orphan,discard,close};
  }catch(error){close();throw error}
}
