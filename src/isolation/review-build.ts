// This is the installed operator package, never the candidate checkout.
// Review once when issuing or installing a declaration. The operator
// protects this tree against replacement for the life of each process.
import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,openSync,readdirSync,readSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {digest} from '../contracts.ts';

const base=fileURLToPath(new URL('../../',import.meta.url));
function requireSafe(value:unknown):asserts value{
  if(!value)throw Error('Unable to identify the complete installed worker package.');
}
function stamp(info:ReturnType<typeof identity>){
  return [info.dev,info.ino,info.size,info.mode,info.mtimeNs,info.ctimeNs].join('/');
}
function identity(path:string){return lstatSync(path,{bigint:true})}
type Entry=[string,number,string];

// The F21 installation declaration covers these exact bytes. A worker
// without the optional checkout package may still run its approved tests.
// Never load an addon in order to find out what it is.
function nativeInventory(){
  const directory=join(base,'build');
  const before=lstatSync(directory,{throwIfNoEntry:false,bigint:true});
  const owned=(st:ReturnType<typeof identity>)=>(st.uid===0n||st.uid===BigInt(process.geteuid!()))&&!(st.mode&0o022n);
  if(before)requireSafe(before.isDirectory()&&realpathSync(directory)===directory);
  function binary(name:string){
    const path=join(directory,name+'.node');
    const file=lstatSync(path,{throwIfNoEntry:false,bigint:true});
    if(!file)return null;
    requireSafe(before&&owned(before)&&file.isFile()&&file.nlink===1n&&owned(file)&&
      file.size>0n&&file.size<=4n*1024n*1024n);
    const fd=openSync(path,constants.O_NOFOLLOW|constants.O_RDONLY|constants.O_NONBLOCK);
    try{
      const bytes=Buffer.alloc(Number(file.size)+1);
      const current=()=>stamp(fstatSync(fd,{bigint:true}))===stamp(file);
      requireSafe(current()&&readSync(fd,bytes)===Number(file.size)&&current()&&stamp(identity(path))===stamp(file));
      return createHash('sha256').update(bytes.subarray(0,-1)).digest('hex');
    }finally{closeSync(fd)}
  }
  const folderHelperSha256=binary('folder-helper'),checkoutBrokerSha256=binary('checkout-broker');
  if(checkoutBrokerSha256)requireSafe(folderHelperSha256&&folderHelperSha256!==checkoutBrokerSha256&&
    !lstatSync(join(directory,'checkout-qualification.node'),{throwIfNoEntry:false}));
  requireSafe(before?stamp(identity(directory))===stamp(before):!lstatSync(directory,{throwIfNoEntry:false}));
  return {folderHelperSha256,checkoutBrokerSha256};
}

// Once a signed installation is evaluated or a checkout is opened, the
// loaded instance cannot migrate to another package, even across dlopen's
// module cache. Read-only receipt inspection does not need either addon.
let pinned:string|undefined,withdrawn=false;
function checkedNative(){
  try{
    requireSafe(!withdrawn);
    const native=nativeInventory();
    const pin=digest(['rig.checkout-native.v1',native]);
    pinned??=pin;
    requireSafe(pin===pinned);
    return {native,pin};
  }catch{
    withdrawn=true;
    throw Error('Review the installed native package and restart the operator.');
  }
}
export function requireCheckoutPackage(){
  const {native,pin}=checkedNative();
  requireSafe(process.platform==='linux'&&process.geteuid?.()&&native.checkoutBrokerSha256&&native.folderHelperSha256);
  return pin;
}

export function reviewBuild(){
  const root=realpathSync(base);
  const scratch=Buffer.alloc(128*1024);
  const observations=new Map<string,string>();
  let size=0;
  function read(path:string,name:string,limit=32*1024*1024):Entry{
    const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const stat=fstatSync(fd,{bigint:true});
      requireSafe(stat.isFile()&&stat.nlink===1n&&stat.size<=limit&&
        (size+=Number(stat.size))<=768*1024*1024);
      const hash=createHash('sha256');
      let count=0;
      while(count<stat.size){
        const bytes=readSync(fd,scratch,0,Math.min(scratch.length,Number(stat.size)-count),null);
        requireSafe(bytes>0);
        hash.update(scratch.subarray(0,bytes));count+=bytes;
      }
      requireSafe(stamp(stat)===stamp(fstatSync(fd,{bigint:true})));
      observations.set(path,stamp(stat));
      return [name,count,hash.digest('hex')];
    }finally{closeSync(fd)}
  }
  const source:Entry[]=[],dependencies:Entry[]=[];
  function walk(relative:string,output:Entry[],depth=0){
    const path=join(root,relative),first=identity(path);
    requireSafe(first.isDirectory()&&realpathSync(path)===path&&depth<=32);
    observations.set(path,stamp(first));
    for(const item of readdirSync(path,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
      requireSafe(observations.size<=30000&&item.name.isWellFormed()&&!/[\p{Cc}\p{Cf}]/u.test(item.name));
      // Executables from npm's bin links are never launched by this profile.
      if(item.name==='.bin'&&output===dependencies&&item.isDirectory())continue;
      const child=relative+'/'+item.name;
      if(item.isDirectory())walk(child,output,depth+1);
      else{
        requireSafe(item.isFile());
        if(/\.(?:[cm]?[jt]sx?|node|wasm|json|sql|c|h)$/i.test(item.name))output.push(read(join(root,child),child));
      }
    }
  }
  try{
    const {native,pin}=checkedNative();
    for(const dir of ['src','server','native','scripts','ui/workspace','fixtures'])walk(dir,source);
    walk('node_modules',dependencies);
    const manifest=read(join(root,'package.json'),'package.json');
    const lock=read(join(root,'package-lock.json'),'package-lock.json');
    const runtime=read(realpathSync(process.execPath),'node',512*1024*1024);
    requireSafe(dependencies.length&&manifest[1]&&lock[1]&&runtime[1]&&
      source.some(([name])=>name==='src/isolation/supervisor.ts'));
    for(const [path,saved] of observations)requireSafe(stamp(identity(path))===saved);
    requireSafe(checkedNative().pin===pin);
    const measurement={version:2 as const,native,sourceFiles:source.length,sourceDigest:digest(source),
      dependencyFiles:dependencies.length,dependencyDigest:digest(dependencies),
      manifestSha256:manifest[2],lockSha256:lock[2],runtimeSha256:runtime[2],
      platform:process.platform,architecture:process.arch,node:process.version,versions:digest(process.versions)};
    return {...measurement,buildDigest:digest(['rig.worker-build.v2',measurement])};
  }finally{scratch.fill(0)}
}
