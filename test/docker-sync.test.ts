import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {newWorkspace} from '../src/rpc.ts';
import {newRegistry} from '../src/registry.ts';
import {teamClient} from '../src/teams/client.ts';

const projectDir=fileURLToPath(new URL('..',import.meta.url));
const daemon=join(projectDir,'src/daemon.ts'), cli=join(projectDir,'src/cli.ts');
test('disposable Compose: replay, scoped feeds, two devices and archive', {skip:process.env.HARNESS_DOCKER_TEST!=='1',timeout:300000},async()=>{
 const secret=()=>randomBytes(32).toString('hex');
 const A=secret(),B=secret(),C=secret(),D=secret(),E=secret();
 const teamProject=randomUUID(),orgId=randomUUID();
 const actor=()=>({orgId,principalId:randomUUID(),deviceId:randomUUID(),credentialVersion:'1',policyVersion:'1',
   visibilityVersion:'1',expiresAt:Date.now()+3600000,active:true});
 const admin={...actor(),canCreateProject:true,roles:{[teamProject]:['view','prepare']}};
 const reader={...actor(),roles:{[teamProject]:['view']}};
 const inactive=secret(),expired=secret(),dormant=secret();
 const stack='harness-test-'+randomBytes(5).toString('hex');
 const base=mkdtempSync('/tmp/harness-sync-');
 const children=new Set<ReturnType<typeof spawn>>();
 const env={...process.env,HARNESS_PORT:'0',HARNESS_DB_PASSWORD:secret(),
   HARNESS_FIXTURE_IDENTITIES:JSON.stringify({[A]:'owner-a',[B]:'owner-a',[C]:'owner-c',[D]:admin,[E]:reader,
     [inactive]:{...actor(),active:false},[expired]:{...actor(),expiresAt:Date.now()-1000},
     [dormant]:{...actor(),active:false,orgId:randomUUID()}})};
 function docker(args:string[]){
   const r=spawnSync('docker',['compose','--project-name',stack,...args],{cwd:projectDir,env,encoding:'utf8',timeout:220000});
   assert.equal(r.status,0,[r.error?.message,r.stdout,r.stderr].filter(Boolean).join('\n'));return r.stdout;
 }
 try{
   docker(['up','--build','--wait','--wait-timeout','90']);
   const host=docker(['port','control','8080']).trim();
   assert.match(host,/^127\.0\.0\.1:\d+$/);
   const origin='http://'+host;
   const server=(path:string,token:string,events?:unknown[])=>fetch(origin+path,{method:events?'POST':'GET',
     headers:{Authorization:'Bearer '+token,...(events?{'Content-Type':'application/json'}:{})},
     body:events?JSON.stringify({events}):undefined,signal:AbortSignal.timeout(7000)});
   assert.equal((await server('/v1/sync/pull','wrong')).status,401);
   for(const token of [inactive,expired,dormant]){
     const response=await fetch(origin+'/v2/sync/open',{method:'POST',signal:AbortSignal.timeout(7000),
       headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
       body:JSON.stringify({version:2,requestId:randomUUID(),input:{}})});
     assert.equal(response.status,401);
   }
   const team=teamClient({origin,token:D}),teammate=teamClient({origin,token:E});
   assert.deepEqual(await team.refresh(),[]);
   const registration={eventId:randomUUID(),projectId:teamProject,eventVersion:1,type:'project.registered',
     expectedRevision:'0',payload:{shareLabel:'Fixture alias',offline:true},sourceTime:new Date().toISOString()};
   const accepted=await team.call('sync/push',{events:[registration]});
   assert.equal((accepted.receipts as {status:string}[])[0].status,'accepted');
   assert.deepEqual(await teammate.refresh(),[{projectId:teamProject,state:'active',shareLabel:'Fixture alias',revision:'1'}]);
   const route='projects/'+teamProject+'/';
   const close={eventId:randomUUID(),expectedRevision:'1',sourceTime:new Date().toISOString()};
   await assert.rejects(teammate.call(route+'archive',close),/NOT_AVAILABLE/);
   const taskId=randomUUID();
   await team.call(route+'runs/submit',{taskId,workItemId:randomUUID(),inputDigest:secret(),targetId:'fixture-ledger',requiresTaskIds:[]});
   assert.equal((await team.call(route+'runs/claim')).taskId,taskId);
   const linked=mkdtempSync(join(base,'team-link-')),folder=join(linked,'private-local-checkout');
   mkdirSync(folder);
   const registry=newRegistry(join(linked,'registry.sqlite'));
   const peer=newWorkspace(registry,linked,{origin,token:E});
   try{
     const {contextId}=await peer({version:2,requestId:randomUUID(),operation:'project.list',input:{}});
     const call=(operation:string,input:object={},requestId=randomUUID())=>peer({
       version:2,requestId,operation,input:{contextId,...input},projectId:['sync.start','sync.lifecycle','sync.status'].includes(operation)?undefined:teamProject
     });
     const choice={root:folder,name:'Local title',sharedRevision:'1',expectedRevision:'0',checkoutGeneration:'0'};
     await call('sync.start');
     const resolver=await peer.transient({version:2,requestId:randomUUID(),operation:'team.resolutions',input:{contextId}});
     assert.ok('cases' in resolver);
     assert.deepEqual(resolver.cases,[]);
     assert.equal(resolver.managedView.generation,'1');
     await assert.rejects(call('sync.link',{...choice,sharedRevision:'2'}),{code:'STALE_REVISION'});
     const requestId=randomUUID();
     assert.equal((await call('sync.link',choice,requestId)).detached,false);
     assert.equal((await call('sync.link',choice,requestId)).recovered,true);
     assert.equal((await call('project.get')).authority,'shared');
     const work=await call('work.create',{title:'Private task'});
     const {taskId,workItemId}=await call('task.create',{workItemId:work.workItemId,objective:'Keep this',expectedRevision:'1',target:'checkout'});
     const {sessionId}=await call('session.open',{workItemId,taskId});
     const scope={workItemId,taskId,sessionId};
     await call('work.saveDraft',{...scope,expectedRevision:'0',baseRevision:'0',patch:{nextStep:'Private scratch'}});
     registry.evidencePolicy(teamProject,1,'read_upload_contract',true);
     await assert.rejects(call('sync.unlink',{expectedRevision:'1',checkoutGeneration:'1'}),{code:'STALE_REVISION'});
     assert.equal((await call('sync.unlink',{expectedRevision:'2',checkoutGeneration:'1'})).detached,true);
     assert.equal(registry.db.prepare('SELECT 1 FROM evidence_policy').get(),undefined);
     assert.equal((await call('project.get')).available,false);
     await assert.rejects(call('project.archive',{expectedRevision:'3',authority:'local'}),{status:409});
     await assert.rejects(call('project.relink',{expectedRevision:'3',checkoutGeneration:'2',root:folder}),{status:409});
     const again={expectedRevision:'3',checkoutGeneration:'2',root:folder,sharedRevision:'1'};
     assert.equal((await call('sync.link',again)).checkoutGeneration,'3');
     await call('sync.unlink',{expectedRevision:'4',checkoutGeneration:'3'});
     await team.call(route+'archive',close);
     assert.equal((await call('sync.lifecycle')).projects[0].state,'archived');
     assert.deepEqual((await call('sync.status')).historical,[]);
     await assert.rejects(call('sync.link',{...again,expectedRevision:'5',checkoutGeneration:'4'}),{code:'NOT_AVAILABLE'});
     assert.equal((await call('work.get',scope)).drafts[0].body.nextStep,'Private scratch');
     assert.doesNotMatch(JSON.stringify(registry.db.prepare('SELECT * FROM local_receipts').all()),/private-local-checkout|Local title|Private scratch/);
   }finally{peer.close();registry.close()}
   await assert.rejects(teammate.call(route+'runs/status',{taskId}),/RESYNC_REQUIRED/);
   assert.deepEqual(await teammate.refresh(),[]);
   const root=join(base,'private-local-path');mkdirSync(root);
   const profile=mkdtempSync(join(base,'v2-')),local=newRegistry(join(profile,'registry.sqlite'));
   const dispatch=newWorkspace(local,profile,{origin,token:D});
   try{
     const projectId=local.add(root,'Exclusive to device').id;
     const {contextId}=await dispatch({version:2,requestId:randomUUID(),operation:'project.list',input:{}});
     const call=(operation:string,input:object={},p?:string)=>dispatch({version:2,operation,input:{contextId,...input},projectId:p,requestId:randomUUID()});
     const {previewId}=await call('sync.preview',{expectedRevision:'1',shareLabel:'Shared label',offline:true},projectId);
     await assert.rejects(call('sync.share',{previewId},randomUUID()),{status:404});
     assert.equal((await call('sync.share',{previewId},projectId)).status,'installed');
     assert.deepEqual((await call('sync.start')).projects,[{projectId,revision:'1',shareLabel:'Shared label'}]);
     assert.equal((await call('sync.lifecycle')).projects[0].state,'active');
     await assert.rejects(call('project.archive',{expectedRevision:'1',authority:'local'},projectId),{status:409});
     assert.doesNotMatch(JSON.stringify(await call('sync.status')),/Exclusive to device|private-local-path/);
   }finally{dispatch.close();local.close()}
   const start=async(suffix:string,token:string)=>{
     const device={...process.env,HARNESS_HOME:join(base,suffix),HARNESS_SYNC_URL:origin,HARNESS_SYNC_TOKEN:token};
     const child=spawn(process.execPath,[daemon],{env:device,stdio:['ignore','pipe','pipe']});children.add(child);
     await new Promise<void>((ok,bad)=>{
       let stderr='';child.stderr!.on('data',x=>stderr+=x);
       const timer=setTimeout(()=>bad(new Error('daemon did not start')),6000);
       child.stdout!.once('data',()=>{clearTimeout(timer);ok();});
       child.once('exit',code=>{clearTimeout(timer);bad(new Error('daemon '+code+' '+stderr));});
     });
     return (...args:string[])=>{
       const r=spawnSync(process.execPath,[cli,...args],{cwd:base,env:device,encoding:'utf8',timeout:12000});
       assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
     };
   };
   const first=await start('a',A), second=await start('b',B), other=await start('c',C);
   const project=first('add',root,'Private local label');
   first('resume',project.id,'1','local-only-note');
   assert.deepEqual(first('sync'),{pushed:0,pulled:0});
   assert.deepEqual(second('sync'),{pushed:0,pulled:0});
   assert.deepEqual(second('synced').projects,[]);
   first('share',project.id,'2','Sample');
   assert.deepEqual(first('sync'),{pushed:1,pulled:1});
   assert.deepEqual(second('sync'),{pushed:0,pulled:1});
   assert.deepEqual(second('synced').projects,[{id:project.id,name:'Sample'}]);
   assert.deepEqual(other('sync'),{pushed:0,pulled:0});
   assert.deepEqual(second('list').projects,[]);
   const linkedRoot=join(base,'different-checkout'); mkdirSync(linkedRoot);
   assert.equal(second('link',project.id,linkedRoot).id,project.id);
   assert.equal(second('get',project.id).next,'');
   const page=await (await server('/v1/sync/pull',B)).json();
   assert.equal(page.events.length,1);
   assert.doesNotMatch(JSON.stringify(page),/private-local-path|local-only-note|Private local label/);
   const {position,...event}=page.events[0];
   const lookup='/v1/sync/receipt?id='+event.id;
   assert.deepEqual(await (await server(lookup,A)).json(),{receipt:page.events[0]});
   for(const peer of [B,C])assert.deepEqual(await (await server(lookup,peer)).json(),{receipt:null});
   const replay=await (await server('/v1/sync/push',A,[event])).json();
   assert.equal(replay.receipts[0].status,'duplicate');
   assert.equal(replay.receipts[0].position,position);
   const collision=await server('/v1/sync/push',A,[{...event,name:'Changed'}]);assert.equal(collision.status,409);
   const unrelated=await (await server('/v1/sync/pull',C)).json();
   assert.deepEqual(unrelated.events,[]);
   assert.equal((await server('/v1/sync/push',B,[{...event,id:randomUUID(),kind:'project.archived'}])).status,403);
   first('archive',project.id,'3');first('sync');second('sync');
   assert.deepEqual(second('synced').projects,[]);
   assert.deepEqual(second('list').projects,[]);
   const two=[1,2].map(n=>({id:randomUUID(),projectId:randomUUID(),kind:'project.registered',name:'Concurrent '+n}));
   const parallel=await Promise.all(two.map(e=>server('/v1/sync/push',A,[e])));
   assert.deepEqual(parallel.map(r=>r.status),[200,200]);
   const feed=await (await server('/v1/sync/pull',A)).json();
   assert.deepEqual(feed.events.map((e:{position:string})=>e.position),['1','2','3','4']);
   const action=(name:string,token:string,body:object)=>fetch(origin+'/v1/tasks/'+name,{
      method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
   const job1={id:randomUUID(),projectId:two[0].projectId,title:'Fixture A'};
   const job2={id:randomUUID(),projectId:two[1].projectId,title:'Fixture B'};
   assert.equal((await action('submit',C,job1)).status,404);
   for(const job of [job1,job2,job1])assert.equal((await action('submit',A,job)).status,200);
   const claimed1=await (await action('claim',A,{projectId:job1.projectId,leaseMs:1000})).json();
   const claimed2=await (await action('claim',B,{projectId:job2.projectId})).json();
   assert.equal(claimed1.job.id,job1.id);assert.equal(claimed2.job.id,job2.id);
   assert.equal((await action('finish',B,{id:job1.id,generation:1})).status,409);
   assert.equal((await action('finish',B,{id:job2.id,generation:1})).status,200);
   await new Promise(r=>setTimeout(r,1100));
   assert.equal((await action('finish',A,{id:job1.id,generation:1})).status,409);
   const {jobs}=await (await action('list',A,{})).json();
   assert.equal(jobs.find((j:{id:string})=>j.id===job1.id).phase,'needs_reconciliation');
   assert.deepEqual(await (await action('list',C,{})).json(),{jobs:[]});
   const job3={id:randomUUID(),projectId:two[1].projectId,title:'Archive while leased'};
   assert.equal((await action('submit',A,job3)).status,200);
   const lease=await (await action('claim',A,{projectId:job3.projectId})).json();
   assert.equal(lease.job.id,job3.id);
   assert.equal((await server('/v1/sync/push',A,[{...two[1],id:randomUUID(),kind:'project.archived'}])).status,200);
   assert.equal((await action('heartbeat',A,{id:job3.id,generation:lease.job.generation})).status,409);
   const afterArchive=await (await action('list',A,{})).json();
   assert.equal(afterArchive.jobs.find((j:{id:string})=>j.id===job3.id).phase,'needs_reconciliation');


 }finally{
   await Promise.all([...children].filter(c=>c.exitCode===null&&c.signalCode===null).map(async c=>{const p=once(c,'exit');c.kill();await p;}));
   try{docker(['down','--volumes','--remove-orphans']);}finally{rmSync(base,{recursive:true,force:true});}
 }
});
