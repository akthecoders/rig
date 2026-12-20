import {spawn} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

type Action='read_upload_contract'|'read_git_revision';
export type Observation={branch?:string|null;kind:'mcp_contract'|'git_revision';source:string;value:string;verification:'fixture_read'|'local_revision'};
const fixture=fileURLToPath(new URL('../fixtures/mcp.ts',import.meta.url));
const safeEnv={PATH:'/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin',LANG:'C',GIT_CONFIG_NOSYSTEM:'1',
  GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1'};
function capture(exe:string,args:string[],cwd:string,input?:string,dir?:number):Promise<string> {
  return new Promise((ok,bad)=>{
    const child=spawn(exe,args,{cwd,env:safeEnv,stdio:['pipe','pipe','ignore',dir??'ignore']});
    let size=0,done=false; const chunks:Buffer[]=[];
    const finish=(err?:Error)=>{
      if(done)return;done=true;clearTimeout(timer);
      if(err){child.kill('SIGKILL');bad(err);}else ok(Buffer.concat(chunks).toString('utf8'));
    };
    const timer=setTimeout(()=>finish(new Error('Evidence read timed out.')),4000);
    child.on('error',()=>finish(new Error('Evidence source unavailable.')));
    child.stdout!.on('data',(b:Buffer)=>{
      size+=b.length;if(size>16384)return finish(new Error('Evidence response too large.'));
      chunks.push(b);
    });
    child.stdin!.on('error',()=>{});
    child.stdin!.end(input??'');
    child.on('close',code=>finish(code===0?undefined:new Error('Evidence read failed.')));
  });
}
export async function observe(root:string,action:Action,pinnedGit?:number):Promise<Observation>{
  // Refuse replaced or linked roots; legitimate relocation goes through relink.
  if(realpathSync(root)!==root)throw new Error('Project folder changed; relink it first.');
  if(action==='read_upload_contract'){
    const requests=[
      {jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'rig-fixture',version:'0.1'}}},
      {jsonrpc:'2.0',method:'notifications/initialized'},
      {jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'read_upload_contract',arguments:{service:'fixture-media'}}}
    ];
    const answers=(await capture(process.execPath,[fixture],root,requests.map(x=>JSON.stringify(x)).join('\n')+'\n'))
      .trim().split('\n').map(x=>JSON.parse(x));
    if(answers[0]?.id!==1||answers[0]?.result?.serverInfo?.name!=='fictional-media-fixture')
      throw new Error('Unexpected MCP fixture.');
    if(answers[1]?.id!==2)throw new Error('Missing MCP response.');
    const x=JSON.parse(answers[1].result.content[0].text);
    if(x.synthetic!==true||x.service!=='fixture-media'||x.revision!=='fixture-v1'||
        x.reference!=='fixture://media/upload-contract/v1'||typeof x.path!=='string'||typeof x.maxBytes!=='number'||
        !Array.isArray(x.acceptedTypes)||!x.acceptedTypes.every((v:unknown)=>typeof v==='string'))
      throw new Error('Invalid MCP fixture contract.');
    return {kind:'mcp_contract',source:x.reference,verification:'fixture_read',
      value:JSON.stringify({service:x.service,revision:x.revision,method:x.method,path:x.path,maxBytes:x.maxBytes,acceptedTypes:x.acceptedTypes})};
  }
  if(action!=='read_git_revision')throw new Error('Unapproved evidence action.');
  const dotgit=join(root,'.git');
  if(pinnedGit===undefined)throw new Error('No live checkout grant.');
  const helper=fileURLToPath(new URL('./read-head.mjs',import.meta.url));
  const {revision,branch}=JSON.parse(await capture(process.execPath,[helper],dotgit,undefined,pinnedGit));
  if(typeof revision!=='string'||branch!==null&&(typeof branch!=='string'||!/^[A-Za-z0-9./_-]+$/.test(branch)))throw new Error('Invalid HEAD.');
  if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision))throw new Error('Invalid Git revision.');
  return {kind:'git_revision',branch,source:'git:'+revision,value:revision,verification:'local_revision'};
}
