// Single-purpose process. Its cwd is the selected metadata directory and
// descriptor 3 is the pinned directory. No Git config, aliases or hooks run.
import {fstatSync, lstatSync, openSync, constants, readSync, closeSync} from 'node:fs';
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.isDirectory()&&b.isDirectory();
const current=()=>lstatSync('.',{bigint:true});
if(!same(current(),fstatSync(3,{bigint:true})))throw Error('Changed checkout');
function read(name){
  const fd=openSync(name,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const file=fstatSync(fd);
    if(!file.isFile()||file.nlink!==1||file.size>1024)throw Error('Invalid ref');
    const bytes=Buffer.alloc(1025);
    const count=readSync(fd,bytes,0,1025,0);
    if(count!==file.size)throw Error('Changed ref');
    return bytes.subarray(0,count).toString('utf8').trim();
  }finally{closeSync(fd)}
}
let value=read('HEAD'),branch=null;
if(value.startsWith('ref: refs/heads/')){
  branch=value.slice('ref: refs/heads/'.length);
  const parts=value.slice(5).split('/');
  if(parts.length>24||parts.some(x=>!/^[-A-Za-z0-9_][-.A-Za-z0-9_]*$/.test(x)||x.includes('..')))throw Error('Unsupported ref');
  for(const dir of parts.slice(0,-1)){
    const expected=lstatSync(dir,{bigint:true});
    if(!expected.isDirectory())throw Error('Not a directory');
    process.chdir(dir);
    if(!same(expected,current()))throw Error('Changed directory');
  }
  value=read(parts.at(-1));
}
if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value))throw Error('Unsupported HEAD');
process.stdout.write(JSON.stringify({revision:value,branch}));
