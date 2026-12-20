import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,renameSync,rmSync,writeFileSync,readFileSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
const daemon=fileURLToPath(new URL('../src/daemon.ts',import.meta.url));
const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
test('launch anywhere, separate project histories, restart and relink',async()=>{
 const base=mkdtempSync(join('/tmp','harness-test-')), home=join(base,'state'), a=join(base,'A'), b=join(base,'B'), outside=join(base,'A-other');
 for(const dir of [a,b,outside,join(a,'nested')])mkdirSync(dir);
 writeFileSync(join(a,'untouched.txt'),'original');
 const env={...process.env,HARNESS_HOME:home};
 let child:ReturnType<typeof spawn>|undefined;
 async function start(){
   child=spawn(process.execPath,[daemon],{env,stdio:['ignore','pipe','pipe']});
   await new Promise<void>((ok,bad)=>{
    const timer=setTimeout(()=>bad(new Error('Daemon not ready')),5000);
    child!.stdout!.once('data',()=>{clearTimeout(timer);ok();});
    child!.once('exit',code=>{clearTimeout(timer);bad(new Error('Daemon exited: '+code));});
   });
 }
 async function stop(){if(child&&child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;} child=undefined;}
 function issue(args:string[],cwd=outside){return spawnSync(process.execPath,[cli,...args],{cwd,env,encoding:'utf8',timeout:7000});}
 function read(args:string[],cwd=outside){const r=issue(args,cwd);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);}
 try{
   await start();
   assert.equal(statSync(home).mode&0o777,0o700);
   const pa=read(['add',a]),pb=read(['add',b]);
   assert.notEqual(pa.id,pb.id);
   assert.equal(read(['add',a]).id,pa.id);
   assert.equal(read(['list']).suggestedId,null);
   assert.equal(read(['list'],join(a,'nested')).suggestedId,pa.id);
   assert.equal(read(['resume',pa.id,'1','Chapter A']).next,'Chapter A');
   assert.equal(read(['resume',pb.id,'1','Chapter B']).next,'Chapter B');
   assert.match(issue(['resume',pa.id,'1','stale']).stderr,/Refresh/);
   assert.deepEqual(read(['knowledge',pa.id]).entries,[]);
   assert.match(issue(['observe',pa.id,'read_upload_contract']).stderr,/not enabled/);
   const enabled=read(['evidence-policy',pa.id,'2','read_upload_contract','on']);
   const reported=read(['observe',pa.id,'read_upload_contract']).entries;
   assert.equal(reported[0].verification,'fixture_read');
   assert.equal(reported[0].source,'fixture://media/upload-contract/v1');
   assert.equal(read(['observe',pa.id,'read_upload_contract']).entries.length,1);
   assert.match(issue(['observe',pb.id,'read_upload_contract']).stderr,/not enabled/);
   assert.deepEqual(read(['knowledge',pb.id]).entries,[]);
   assert.match(issue(['observe',pa.id,'write_upload_contract']).stderr,/not enabled/);
   const git=(...args:string[])=>{
     const answer=spawnSync('git',args,{cwd:b,encoding:'utf8',timeout:7000,env:{PATH:process.env.PATH,HOME:base,GIT_CONFIG_NOSYSTEM:'1'}});
     assert.equal(answer.status,0,answer.stderr);return answer.stdout.trim();
   };
   git('init','--initial-branch=main');
   git('-c','user.name=Rig Fixture','-c','user.email=rig@example.invalid','commit','--allow-empty','-m','Synthetic evidence');
   const allowGit=read(['evidence-policy',pb.id,'2','read_git_revision','on']);
   const gitEvidence=read(['observe',pb.id,'read_git_revision']).entries;
   assert.equal(gitEvidence[0].value,git('rev-parse','HEAD'));
   read(['evidence-policy',pb.id,String(allowGit.revision),'read_git_revision','off']);
   assert.match(issue(['observe',pb.id,'read_git_revision']).stderr,/not enabled/);
   await stop();await start();
   assert.equal(read(['get',pb.id]).next,'Chapter B');
   assert.equal(read(['get',pa.id]).next,'Chapter A');
   const moved=join(base,'renamed');renameSync(a,moved);
   assert.equal(read(['get',pa.id]).available,false);
   assert.match(issue(['relink',pa.id,String(enabled.revision),b]).stderr,/already linked/);
   const movedProject=read(['relink',pa.id,String(enabled.revision),moved]);
   assert.equal(movedProject.next,'Chapter A');
   assert.match(issue(['observe',pa.id,'read_upload_contract']).stderr,/not enabled/);
   assert.equal(read(['knowledge',pa.id]).entries.length,1);
   assert.equal(read(['archive',pa.id,String(movedProject.revision)]).archived,true);
   assert.match(issue(['knowledge',pa.id]).stderr,/not found/);
   assert.equal(read(['list']).projects.length,1);
   assert.equal(readFileSync(join(moved,'untouched.txt'),'utf8'),'original');
 }finally{await stop();rmSync(base,{recursive:true,force:true});}
});
