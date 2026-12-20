// Optional, in-tree helper. No downloaded compiler, headers, lifecycle scripts or shell.
import {spawnSync} from 'node:child_process';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {existsSync,lstatSync,mkdirSync,renameSync,unlinkSync,realpathSync} from 'node:fs';
const root=realpathSync(fileURLToPath(new URL('../',import.meta.url)));
const out=join(root,'build'),candidate=join(out,'.folder-'+randomUUID()+'.node');
const source=join(root,'src/folder-helper.c');
const final=join(out,'folder-helper.node');
try{
  const darwin=process.platform==='darwin';
  const headers=[join(dirname(realpathSync(process.execPath)),'../include/node'),'/usr/include/node','/usr/local/include/node']
    .find(p=>existsSync(join(p,'node_api.h')));
  if(!headers||!existsSync('/usr/bin/cc')||(!darwin&&process.platform!=='linux'))throw Error();
  if(darwin&&spawnSync('/usr/bin/xcode-select',['-p'],{stdio:'ignore'}).status!==0)throw Error();
  mkdirSync(out,{recursive:true,mode:0o700});
  const stat=lstatSync(out);
  if(!stat.isDirectory()||stat.uid!==process.getuid()||stat.mode&0o022||realpathSync(source)!==source)throw Error();
  const previous=existsSync(final)&&lstatSync(final);
  if(previous&&previous.isFile()&&previous.mtimeMs>Math.max(lstatSync(source).mtimeMs,lstatSync(fileURLToPath(import.meta.url)).mtimeMs))process.exit(0);
  const args=['-shared','-fPIC','-O2','-DNODE_GYP_MODULE_NAME=folder_helper','-I'+headers,...(darwin?['-Wl,-undefined,dynamic_lookup']:[]),source,'-o',candidate];
  const result=spawnSync('/usr/bin/cc',args,{env:{PATH:'/usr/bin:/bin'},timeout:30000,stdio:'inherit'});
  if(result.status!==0)throw Error();
  renameSync(candidate,final);
}catch{
  try{unlinkSync(candidate)}catch{}
  console.error('Rig could not build safe folder access. Manual source import remains available.');
  if(process.argv.includes('--required'))process.exitCode=1;
}
