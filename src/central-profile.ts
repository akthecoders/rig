import {createHash} from 'node:crypto';
import {lstatSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute,join,resolve} from 'node:path';

// A locator for the already-running local client socket, never a credential.
// Changing the profile parent or restarting the daemon invalidates the hint.
function selectorFor(home:string){
  const path=resolve(home),suffix=/\/team-([0-9a-f]{16})$/.exec(path)?.[1];
  if(!suffix||!isAbsolute(home))throw Error('Invalid central profile.');
  const dir=lstatSync(path,{bigint:true}),socket=lstatSync(join(path,'local.sock'),{bigint:true});
  if(!dir.isDirectory()||Number(dir.uid)!==process.getuid?.()||(dir.mode&0o077n)||
      !socket.isSocket()||socket.uid!==dir.uid||(socket.mode&0o777n)!==0o600n)
    throw Error('Central profile is unavailable.');
  const stamp=createHash('sha256').update(JSON.stringify(['rig.central-socket.v1',path,
    ...[dir.uid,dir.dev,dir.ino,socket.dev,socket.ino,socket.birthtimeNs,socket.ctimeNs].map(String)]));
  return suffix+'-'+stamp.digest('hex').slice(0,32);
}

export function centralSelector(home:string){
  try{return selectorFor(home)}
  catch{throw Error('Cannot identify the running central profile. Restart the launcher.')}
}

if(import.meta.main){
  try{
    const selector=process.argv[2],suffix=/^([0-9a-f]{16})-[0-9a-f]{32}$/.exec(selector)?.[1];
    const parent=process.env.HARNESS_HOME??join(homedir(),'.rig');
    if(!suffix||process.argv.length!==3||!isAbsolute(parent))throw Error();
    const home=join(parent,'team-'+suffix);
    if(centralSelector(home)!==selector)throw Error();
    process.stdout.write(home);
  }catch{
    console.error('Central workspace unavailable. Use the current launch command and the same HARNESS_HOME parent.');
    process.exitCode=1;
  }
}
