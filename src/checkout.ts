import {openSync, fstatSync, closeSync, constants, realpathSync, lstatSync} from 'node:fs';
import {join} from 'node:path';

const directory=constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW;
export function identity(root:string) {
  if(realpathSync(root)!==root) throw new Error('Root changed');
  const stat=lstatSync(root,{bigint:true});
  if(!stat.isDirectory())throw new Error('Not a directory');
  return [stat.dev,stat.ino,stat.birthtimeNs].join(':');
}
export function pinCheckout(root:string,git:boolean){
  const handles:number[]=[];
  const check=(path:string)=>{
    const id=identity(path),fd=openSync(path,directory);
    handles.push(fd);
    const st=fstatSync(fd,{bigint:true});
    if(id!==[st.dev,st.ino,st.birthtimeNs].join(':'))throw new Error('Changed during consent');
    return id;
  };
  const close=()=>{for(const fd of handles.splice(0))closeSync(fd)};
  try{
    const rootId=check(root),gitId=git?check(join(root,'.git')):undefined;
    return {rootId,gitId,gitHandle:handles[1],close,valid(){
      try{return handles.length>0&&rootId===identity(root)&&(!git||gitId===identity(join(root,'.git')))}catch{return false}
    }};
  }catch(e){close();throw e}
}
