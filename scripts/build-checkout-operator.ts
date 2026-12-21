// Offline packaging by the operator in a separately reviewed, disposable
// Linux build guest. These checks reject common misconfiguration. The
// operator supplies the isolated guest and independently reviews its image,
// toolchain and inputs. This does not provision a checkout or install trust.
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,renameSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {networkInterfaces} from 'node:os';

const root='/rig-operator',source=root+'/package',output=root+'/output';
function requireBuild(ok:unknown):asserts ok{if(!ok)throw Error()}
// Some Linux kernels create inactive tunnel templates even for
// --network none. Only accept known kernel defaults with no device,
// administrative link, route or address. An inactive veth still fails.
function networkOff(){
  const dormant=['erspan0','gre0','gretap0','ip6_vti0','ip6gre0','ip6tnl0','ip_vti0','sit0','tunl0'];
  const interfaces=networkInterfaces(),names=readdirSync('/sys/class/net');
  if(!names.includes('lo')||Object.keys(interfaces).some(name=>name!=='lo')||
    interfaces.lo?.some(address=>!address.internal))return false;
  const lines=(file:string)=>readFileSync(file,'utf8').trim().split('\n').filter(Boolean);
  if(lines('/proc/net/route').slice(1).some(row=>!/^lo\s/.test(row))||
    lines('/proc/net/ipv6_route').some(row=>!/\slo$/.test(row.trim())))return false;
  return names.every(name=>{
    const path='/sys/class/net/'+name;
    if(name==='lo')return true;
    if(name==='bonding_masters')return lstatSync(path).isFile()&&!readFileSync(path,'utf8').trim();
    if(!dormant.includes(name)||realpathSync(path)!=='/sys/devices/virtual/net/'+name||
      readFileSync(path+'/operstate','utf8').trim()!=='down')return false;
    const flags=readFileSync(path+'/flags','utf8').trim();
    return /^0x[0-9a-f]{1,8}$/.test(flags)&&(Number(flags)&0x41)===0;
  });
}
function isolated(){
  requireBuild(process.platform==='linux'&&process.argv.length===2&&!process.execArgv.length&&
    process.geteuid?.()&&process.geteuid()===process.getuid?.()&&process.getegid?.()===process.getgid?.()&&
    fileURLToPath(import.meta.url)===source+'/scripts/build-checkout-operator.ts');
  for(const path of [root,source]){
    const item=lstatSync(path);
    requireBuild(realpathSync(path)===path&&item.isDirectory()&&item.uid===process.geteuid?.()&&
      (item.mode&0o7777)===0o700&&item.dev===lstatSync('/').dev&&!lstatSync(path+'/.git',{throwIfNoEntry:false}));
  }
  const status=readFileSync('/proc/self/status','utf8');
  requireBuild(/^NoNewPrivs:[ \t]+1$/m.test(status)&&/^Seccomp:[ \t]+2$/m.test(status)&&
    ['Inh','Prm','Eff','Bnd','Amb'].every(name=>new RegExp('^Cap'+name+':[ \\t]+0+$','m').test(status))&&
    networkOff());
  for(const line of readFileSync('/proc/self/mountinfo','utf8').trimEnd().split('\n')){
    const path=line.split(' ')[4];
    requireBuild(path&&path!==root&&!path.startsWith(root+'/'));
  }
}
function bytes(path:string){
  const info=lstatSync(path);
  requireBuild(info.isFile()&&info.nlink===1&&info.size>0&&info.size<=4*1024*1024&&
    !(info.mode&0o022)&&realpathSync(path)===path);
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}
function stage(){
  isolated();
  process.umask(0o077);
  const cc='/usr/bin/cc',headers='/usr/local/include/node';
  for(const file of [realpathSync(cc),headers+'/node_api.h']){
    const stat=lstatSync(file);
    requireBuild(realpathSync(file)===file&&stat.isFile()&&stat.uid===0&&!(stat.mode&0o022));
  }
  const reader=source+'/src/folder-helper.c',broker=source+'/native/checkout-broker.c';
  const readerSource=bytes(reader),brokerSource=bytes(broker);
  // Fresh directory only. Interrupted builds never publish a partial pair.
  mkdirSync(output,{mode:0o700});
  const tmp=output+'/pending';
  mkdirSync(tmp,{mode:0o700});
  function compile(path:string,name:string,flags:string[]){
    const dest=tmp+'/'+name+'.node';
    const result=spawnSync(cc,['-std=c11','-O2','-fPIC','-shared','-I'+headers,
      '-Wl,-z,relro,-z,now,-z,noexecstack',...flags,path,'-o',dest],
      {cwd:tmp,env:{PATH:'/usr/bin:/bin',TMPDIR:tmp},stdio:'ignore',timeout:30000,killSignal:'SIGKILL'});
    requireBuild(result.status===0&&!result.error);
    return bytes(dest);
  }
  const folderHelperSha256=compile(reader,'folder-helper',['-DNODE_GYP_MODULE_NAME=folder_helper']);
  const checkoutBrokerSha256=compile(broker,'checkout-broker',['-DRIG_DISPOSABLE_BROKER=1']);
  isolated();
  requireBuild(readerSource===bytes(reader)&&brokerSource===bytes(broker)&&
    readdirSync(tmp).sort().join(',')==='checkout-broker.node,folder-helper.node');
  renameSync(tmp,output+'/build');
  return {version:1,installed:false,executionAllowed:false,boundary:1,readerSource,brokerSource,
    native:{folderHelperSha256,checkoutBrokerSha256}};
}
if(import.meta.main){
  try{process.stdout.write(JSON.stringify(stage())+'\n')}
  catch{
    process.stderr.write('Checkout packaging requires a fresh, reviewed offline Linux operator guest. No installation performed.\n');
    process.exitCode=1;
  }
}
