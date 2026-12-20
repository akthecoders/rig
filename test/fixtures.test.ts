import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

test('dummy MCP negotiates and returns only a synthetic read-only contract',{timeout:5000},async()=>{
 const fixture=spawn(process.execPath,[fileURLToPath(new URL('../fixtures/mcp.ts',import.meta.url))],{stdio:['pipe','pipe','pipe']});
 const lines=createInterface({input:fixture.stdout})[Symbol.asyncIterator]();
 const send=(method:string,params:object,id?:number)=>fixture.stdin.write(JSON.stringify({jsonrpc:'2.0',method,params,id})+'\n');
 async function receive(){const line=await lines.next();assert.equal(line.done,false);return JSON.parse(line.value);}
 try {
   send('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'smoke',version:'1'}},1);
   assert.equal((await receive()).result.protocolVersion,'2025-11-25');
   send('notifications/initialized',{});
   send('tools/list',{},2);assert.deepEqual((await receive()).result.tools.map((x:{name:string})=>x.name),['read_upload_contract']);
   send('tools/call',{name:'read_upload_contract',arguments:{service:'fixture-media'}},3);
   assert.equal(JSON.parse((await receive()).result.content[0].text).synthetic,true);
   send('tools/call',{name:'write_upload_contract',arguments:{service:'fixture-media'}},4);
   assert.equal((await receive()).error.code,-32602);
 }finally{const done=once(fixture,'exit');fixture.stdin.end();await done;}
});

test('private Git fixture uses a local bare remote and disposable checkout',()=>{
 const base=mkdtempSync('/tmp/harness-git-'), seed=join(base,'seed'),remote=join(base,'private.git'),client=join(base,'checked');
 mkdirSync(seed);
 const env={PATH:process.env.PATH,HOME:base,GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0'};
 function git(cwd:string,...args:string[]){
   const result=spawnSync('git',args,{cwd,encoding:'utf8',env,timeout:8000});
   assert.equal(result.status,0,result.stderr);return result.stdout.trim();
 }
 try{
   git(base,'init','--bare','--initial-branch=main',remote);
   git(seed,'init','--initial-branch=main');
   writeFileSync(join(seed,'CONTRACT.md'),'fictional upload contract\n');
   git(seed,'add','CONTRACT.md');git(seed,'-c','user.name=Harness Fixture','-c','user.email=fixture@example.invalid','commit','-m','Fixture contract');
   git(seed,'push',remote,'main');
   git(base,'clone',remote,client);
   git(client,'fetch','origin','main');
   assert.equal(git(client,'rev-parse','HEAD'),git(seed,'rev-parse','HEAD'));
   assert.equal(readFileSync(join(client,'CONTRACT.md'),'utf8'),'fictional upload contract\n');
 }finally{rmSync(base,{recursive:true,force:true});}
});
