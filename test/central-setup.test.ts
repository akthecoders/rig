import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {createServer as http,request,type RequestListener,type Server} from 'node:http';
import {createServer as https} from 'node:https';
import {mkdtempSync,readdirSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {Enrollment,type Identity} from '../server/team-access.ts';
import {FixtureLedger} from '../server/ledger.ts';
import {fresh,versions} from '../server/team-state.ts';
import {teamFixture} from '../server/teams.ts';
import {teamClient} from '../src/teams/client.ts';
import {centralOrigin} from '../src/teams/endpoint.ts';
import type {Data} from '../src/contracts.ts';

const daemon=fileURLToPath(new URL('../src/daemon.ts',import.meta.url));
const inputFlag='--central-stdin';

test('central addresses require explicit opt-in and an unambiguous HTTPS authority',()=>{
  const token=randomUUID();
  for(const [address,normalized] of [
    ['Rig.Example:443','https://rig.example'],['https://rig.example:9443/','https://rig.example:9443'],
    ['192.0.2.15:8443','https://192.0.2.15:8443'],['::1','https://[::1]'],
    ['[2001:db8::1]:8888','https://[2001:db8::1]:8888'],['127.0.0.1','https://127.0.0.1']
  ]){
    assert.equal(centralOrigin(address),normalized);
    assert.throws(()=>teamClient({origin:normalized,token}),/loopback/);
  }
  assert.equal(centralOrigin('http://127.0.0.1:4512'),'http://127.0.0.1:4512');
  for(const bad of ['http://example.org','http://localhost:4512','http://127.0.0.1','http://127.1:4512',
    'http://2130706433:4512','http://[::1]:4512','https://a@b','https://@b','https://b?','https://b#',
    'https://a/..','https://b/path','https://b\\a','https://a:65536','https://a:0','https://a:',
    'https://foo bad','a%2fb','file:///tmp','bad..name','0x7f000001','https://host\n','https://host\t:443']){
    assert.throws(()=>teamClient({origin:bad,token,central:true}),/HTTPS/);
  }
  assert.throws(()=>teamClient({origin:'rig.example',token:token+'\r\nExtra',central:true}),/credential/);
  for(const expectedProfile of ['','a'.repeat(63),'A'.repeat(64),'z'.repeat(64),'a'.repeat(65)])
    assert.throws(()=>teamClient({origin:'rig.example',token,central:true,expectedProfile}),/profile/);
});

test('central bootstrap rejects fallback, mixed profiles and malformed or oversized input before opening a profile',t=>{
  const dir=mkdtempSync(join(tmpdir(),'rig-invalid-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const token=randomUUID(),origin='https://rig.example',valid=JSON.stringify({origin,token});
  const fixture={HARNESS_TEAM_URL:'http://127.0.0.1:4512',HARNESS_TEAM_TOKEN:token};
  function reject(input:string,env:NodeJS.ProcessEnv={},args=[inputFlag]){
    const child=spawnSync(process.execPath,[daemon,...args],{
      input,cwd:dir,env:{HOME:dir,HARNESS_HOME:dir,...env},encoding:'utf8',timeout:5000
    });
    assert.equal(child.status,1);
    assert.ok(!(child.stdout+child.stderr).includes(token));
    assert.deepEqual(readdirSync(dir),[]);
  }
  reject('',{...fixture,HARNESS_TEAM_URL:origin},[]);
  reject('',fixture);
  reject(valid,fixture);
  reject(valid,{},[inputFlag,'extra']);
  reject(valid+valid);
  reject(valid.padEnd(4097));
  reject(valid.replace('{','{"token":"'+token+'",'));
  reject(JSON.stringify({origin,token,central:false}));
  reject(JSON.stringify({origin,token,expectedProfile:null}));
});

function certificate(dir:string){
  const key=join(dir,'tls-key.pem'),cert=join(dir,'tls-cert.pem'),config=join(dir,'openssl.cnf');
  writeFileSync(config,'[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n'+
    '[dn]\nCN=127.0.0.1\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-config',config,'-keyout',key,'-out',cert],
    {cwd:dir,stdio:'pipe',timeout:10000,env:{HOME:dir,PATH:process.env.PATH}});
  return {key:readFileSync(key),cert:readFileSync(cert),path:cert};
}

async function rpc(dir:string,operation:string,input:Data={},projectId?:string){
  return new Promise<Data>((resolve,reject)=>{
    const req=request({socketPath:join(dir,'local.sock'),path:'/v2/rpc',method:'POST',agent:false,
      headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(6000)},res=>{
      const chunks:Buffer[]=[];
      res.on('data',b=>chunks.push(b)).on('error',reject).on('end',()=>{
        try{resolve(JSON.parse(Buffer.concat(chunks).toString()))}catch(e){reject(e)}
      });
    });
    req.on('error',reject);
    req.end(JSON.stringify({version:2,requestId:randomUUID(),operation,input,projectId}));
  });
}

async function connected(dir:string,ca:string,origin:string,token:string,run:(contextId:string)=>Promise<void>){
  const child=spawn(process.execPath,[daemon,inputFlag],{cwd:dir,env:{HOME:dir,HARNESS_HOME:dir,NODE_EXTRA_CA_CERTS:ca}});
  const exited=once(child,'close'),logs:Buffer[]=[];
  child.stdout.on('data',b=>logs.push(b));
  child.stderr.on('data',b=>logs.push(b));
  try{
    const ready=once(child.stdout,'data',{signal:AbortSignal.timeout(8000)});
    child.stdin.end(JSON.stringify({origin,token}).padEnd(4096));
    await Promise.race([ready,exited.then(()=>{throw Error('Central daemon failed to start.')})]);
    const list=await rpc(dir,'project.list');
    assert.equal(list.ok,true);
    await run(list.result.contextId);
  }finally{
    if(child.exitCode===null)child.kill();
    await exited;
    assert.ok(!Buffer.concat(logs).includes(token));
    for(const name of readdirSync(dir))assert.ok(!readFileSync(join(dir,name)).includes(token));
  }
}

test('trusted central TLS enrollment and local fixture preserve project visibility and pinned device identity',async t=>{
  const scratch=mkdtempSync(join(tmpdir(),'rig-tls-')),dir=mkdtempSync(join(scratch,'home-'));
  t.after(()=>rmSync(scratch,{recursive:true,force:true}));
  const tls=certificate(scratch),ledger=new FixtureLedger(':memory:');
  t.after(()=>ledger.close());
  const orgId=randomUUID(),projectId=randomUUID(),token=randomUUID(),enrollment=new Enrollment();
  function person():Identity{
    return {orgId,deviceId:randomUUID(),principalId:randomUUID(),credentialVersion:'1',policyVersion:'1',
      visibilityVersion:'1',active:true,expiresAt:Date.now()+120000};
  }
  const owner={...person(),canCreateProject:true},reader=person(),stranger=person();
  reader.roles={[projectId]:['view']};
  const state=fresh(orgId,ledger.epoch(orgId));
  const intakeBot:Identity={...person(),serviceKind:'fixture-intake'};
  const service=teamFixture({ledger,actors:[owner,reader,stranger,intakeBot],store:{async mutate(_org,_epoch,write){return write(state)}}});
  const events=[projectId,randomUUID()].map((id,i)=>({projectId:id,eventId:randomUUID(),eventVersion:1,
    type:'project.registered',expectedRevision:'0',sourceTime:new Date().toISOString(),
    payload:{offline:true,shareLabel:i?'Private backlog':'Dispatch'}}));
  await service.execute(owner,'sync/push',{version:2,requestId:randomUUID(),...versions(state,owner),input:{events}});

  let disclosedQuestion=false,legacy=false,promotions=0,stripAfter=0;
  let identity=reader,redirect=false,redirected=0,requests=0,changeAfterOpen=false;
  let afterBoardRead:(()=>Promise<void>)|undefined,afterDirectoryRead:(()=>void|Promise<void>)|undefined,assignRequests=0;
  const serve:RequestListener=async(req,res)=>{
    requests++;
    if(req.url==='/redirected'){redirected++;res.writeHead(404).end();return}
    if(redirect){res.writeHead(307,{Location:'/redirected'}).end();return}
    if(req.headers.authorization!=='Bearer '+token){res.writeHead(401).end();return}
    const chunks:Buffer[]=[];
    for await(const chunk of req)chunks.push(chunk);
    const q=JSON.parse(Buffer.concat(chunks).toString());
    if(JSON.stringify(q).toLowerCase().includes('privateorchid'))disclosedQuestion=true;
    try{
      if(req.url?.endsWith('/work/assign'))assignRequests++;
      if(req.url?.endsWith('/work/promote')){
        promotions++;
        assert.equal(q.input.publicationReview,1);
      }
      const result=await service.execute(enrollment.verify(identity),req.url!.slice(4),q,!legacy&&req.headers['x-rig-offline-view']==='1');
      if(req.url?.endsWith('/work/list')&&stripAfter>0&&!--stripAfter)delete result.publicationReview;
      if(req.url==='/v2/sync/browse'&&afterDirectoryRead){
        const change=afterDirectoryRead;
        afterDirectoryRead=undefined;
        await change();
      }
      if(req.url?.endsWith('/work/list')&&afterBoardRead){
        const change=afterBoardRead;
        afterBoardRead=undefined;
        await change();
      }
      if(changeAfterOpen&&req.url==='/v2/sync/open'){identity=stranger;changeAfterOpen=false;}
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({version:2,requestId:q.requestId,ok:true,result}));
    }catch{res.writeHead(401).end()}
  };
  async function listen(server:Server){
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{server.close();server.closeAllConnections()});
    const address=server.address();
    assert.ok(address&&typeof address==='object');
    return '127.0.0.1:'+address.port;
  }
  // The trusted enrollment issuer remains a loopback fixture. Both listeners
  // serve that same actor and real Rig v2 service over their own transports.
  const local='http://'+await listen(http(serve));
  const origin=await listen(https({key:tls.key,cert:tls.cert},serve));
  for(const actor of [reader,stranger])enrollment.consume(enrollment.begin(actor,local,token),local,token);
  await assert.rejects(teamClient({origin,token,central:true}).open());
  assert.equal(requests,0,'the untrusted certificate must fail before sending a bearer token');
  const fixture=teamClient({origin:local,token});
  assert.equal((await fixture.open()).principalId,reader.principalId);
  assert.deepEqual((await fixture.refresh()).map(p=>p.shareLabel),['Dispatch']);
  await t.test('a supplied identity pin covers first, raw and subsequent opens',async()=>{
    const expectedProfile=createHash('sha256').update(JSON.stringify([local,orgId,reader.principalId,reader.deviceId])).digest('hex');
    const pinned=teamClient({origin:local,token,expectedProfile});
    try{
      identity=stranger;
      await assert.rejects(pinned.open(),/PROFILE_MISMATCH/);
      await assert.rejects(pinned.call('sync/open'),/PROFILE_MISMATCH/);
      await assert.rejects(pinned.call('sync/snapshot'),/OPEN_REQUIRED/);
      identity=reader;
      assert.deepEqual((await pinned.refresh()).map(p=>p.shareLabel),['Dispatch']);
      identity=stranger;
      await assert.rejects(pinned.refresh(),/PROFILE_MISMATCH/);
      assert.deepEqual(pinned.historical(),[]);
    }finally{identity=reader}
  });
  await t.test('HTTPS installer shows only granted projects through the browser API',async sub=>{
    // Use an isolated short HOME for the default central profile and its Unix socket.
    const home=mkdtempSync(join(realpathSync('/tmp'),'rig-https-'));
    sub.after(()=>rmSync(home,{recursive:true,force:true}));
    const repo=new URL('../',import.meta.url);
    const env={HOME:home,TMPDIR:home,NODE_EXTRA_CA_CERTS:tls.path,npm_config_offline:'true',
      PATH:dirname(process.execPath)+':'+process.env.PATH};
    // An integration test should never bootstrap a runtime or change installed packages.
    const [major,minor]=process.versions.node.split('.').map(Number);
    assert.ok(major>24||major===24&&minor>=12);
    assert.equal(spawnSync('sh',['-c','command -v npm'],{env}).status,0);
    const manifest=(path:string)=>JSON.parse(readFileSync(new URL(path+'package.json',repo),'utf8'));
    for(const [name,version] of Object.entries(manifest('').dependencies))
      assert.equal(manifest('node_modules/'+name+'/').version,version);
    const install=(...args:string[])=>spawn('./install',['--central','https://'+origin,'--no-open','--no-voice',...args],
      {cwd:repo,env,timeout:process.env.RIG_JOINED_ACCESS==='1'?55000:30000});
    await sub.test('changing identity between setup and daemon cannot pin a fresh journal',async()=>{
      const before=requests;
      changeAfterOpen=true;
      const attempt=install('--check'),stopped=once(attempt,'close');
      let output='';
      attempt.stdout.on('data',part=>{output+=part});
      attempt.stderr.on('data',part=>{output+=part});
      attempt.stdin.on('error',()=>{});
      try{
        attempt.stdin.end(token+'\n');
        const [status]=await stopped;
        assert.equal(status,1);
        assert.ok(!output.includes(token)&&!output.includes('Ready.')&&!output.includes('#key='));
        assert.equal(requests-before,2,'Only setup and daemon opens are allowed before rejecting the change.');
      }finally{
        changeAfterOpen=false;
        identity=reader;
      }
    });
    // A second launch with the same HOME and the correct account must succeed.
    const child=install();
    const closed=once(child,'close');
    let out='',err='';
    child.stdin.on('error',()=>{});
    child.stderr.on('data',part=>{err+=part});
    const ready=new Promise<{base:string,key:string}>((resolve,reject)=>{
      child.stdout.on('data',part=>{
        out+=part;
        const link=/^(http:\/\/127\.0\.0\.1:\d+)\/#key=([0-9a-f]{64})$/m.exec(out);
        if(link)resolve({base:link[1],key:link[2]});
      });
      closed.then(()=>reject(Error('Central setup stopped before opening the workspace.')),reject);
    });
    child.stdin.end(token+'\n');
    const canary='Restricted worksheet K9';
    function checkFiles(){
      const files=readdirSync(home,{recursive:true,withFileTypes:true}).filter(entry=>entry.isFile());
      assert.ok(files.some(file=>file.name==='team.sqlite'),'Expected a central profile journal.');
      for(const file of files){
        const data=readFileSync(join(file.parentPath,file.name));
        assert.ok(!data.includes(token)&&!data.includes(canary));
      }
    }
    const terminal=async(args:string[],parent?:string)=>{
      const client=spawn('./rig',args,{cwd:repo,env:parent?{...env,HARNESS_HOME:parent}:env,timeout:9000});
      let text='';
      client.stdin.end();
      client.stdout.on('data',chunk=>text+=chunk);client.stderr.on('data',chunk=>text+=chunk);
      const [status]=await once(client,'close');
      assert.ok(!text.includes(token)&&!text.includes(canary));
      return {status,text};
    };
    let selector='';
    try{
      const {base,key}=await ready;
      for(let i=0;i<100&&!selector;i++){
        selector=out.match(/\.\/rig --central-profile ([a-f0-9]{16}-[a-f0-9]{32}) studio/)?.[1]??'';
        if(!selector)await new Promise(r=>setTimeout(r,20));
      }
      assert.ok(selector);
      const cli=['--central-profile',selector];
      const status=await terminal([...cli,'sync-status']);
      assert.equal(status.status,0);
      assert.ok(status.text.length>0);
      assert.equal((await terminal([...cli,'list'])).status,0);
      const wrong=selector.slice(0,-1)+(selector.endsWith('0')?'1':'0');
      for(const command of [['--central-profile',wrong,'list'],['list',...cli],[...cli,'daemon']]){
        assert.ok((await terminal(command)).status);
      }
      assert.ok((await terminal([...cli,'list'],home)).status);
      async function browser(path:string,body:Data):Promise<Data>{
        const response=await fetch(base+'/api/'+path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(7000),
          headers:{origin:base,'content-type':'application/json','x-rig-session':key},body:JSON.stringify(body)});
        const text=await response.text();
        assert.equal(response.status,200);
        assert.ok(!text.includes(token)&&!text.includes(key)&&!text.includes('Private backlog'));
        return JSON.parse(text);
      }
      assert.deepEqual(await browser('status',{}),{central:true,voice:false});
      const account=await browser('workspace',{op:'project.list'});
      assert.deepEqual(account.projects,[]);
      const sync=await browser('workspace',{op:'sync.start',input:{contextId:account.contextId}});
      assert.deepEqual(sync.projects,[{projectId,shareLabel:'Dispatch',revision:'1'}]);
      const live=await browser('workspace',{op:'team.directory',input:{contextId:account.contextId}});
      assert.equal(live.managedView.scopeId,'directory');
      assert.deepEqual(live.projects,sync.projects);
      const originalRoles=reader.roles;
      afterDirectoryRead=()=>{reader.roles={}};
      try{
        const denied=await fetch(base+'/api/workspace',{method:'POST',headers:{origin:base,'content-type':'application/json','x-rig-session':key},
          body:JSON.stringify({op:'team.directory',input:{contextId:account.contextId}})});
        assert.ok(!denied.ok);
        assert.doesNotMatch(await denied.text(),/Dispatch/);
      }finally{reader.roles=originalRoles}
      const command=async (action:string,input:Data)=>service.execute(owner,'projects/'+projectId+'/work/'+action,
        {version:2,requestId:randomUUID(),...versions(state,owner),input});
      const initial=await command('list',{});
      const assigned=await command('assign',{expectedRevision:initial.revision,title:'Investigate release timing',kind:'task',ownerId:reader.principalId});
      const board=await browser('workspace',{op:'team.list',projectId,input:{contextId:account.contextId}});
      assert.equal(board.managedView.contextId,account.contextId);
      assert.equal(board.managedView.scopeId,projectId);
      assert.equal(board.tasks[0].taskId,assigned.taskId);
      assert.equal(board.tasks[0].ownerId,reader.principalId);
      assert.ok(board.validForMs>0&&board.validForMs<=5000);
      assert.deepEqual(board.memberIds,[]);
      assert.deepEqual(board.knowledge,[]);
      // The first result is obsolete before delivery, even though the role
      // and device are unchanged. Its body must not reach the browser.
      afterBoardRead=async()=>{
        const latest=await command('list',{});
        await command('handoff',{expectedRevision:latest.revision,taskId:assigned.taskId,ownerId:owner.principalId});
      };
      const stale=await fetch(base+'/api/workspace',{method:'POST',headers:{origin:base,'content-type':'application/json','x-rig-session':key},
        body:JSON.stringify({op:'team.list',projectId,input:{contextId:account.contextId}})});
      assert.ok(!stale.ok);
      assert.doesNotMatch(await stale.text(),/Investigate release timing/);
      const fresh=await browser('workspace',{op:'team.list',projectId,input:{contextId:account.contextId}});
      assert.equal(fresh.tasks[0].ownerId,owner.principalId);
      // Keep project membership and board version fixed. Withdraw only the
      // reader's source between computation and delivery of the same view.
      const sourceId=randomUUID();
      const grant=()=>({id:randomUUID(),revision:'1',projectId,source:'knowledge',resource:sourceId,
        operation:'knowledge.read',purpose:'team-knowledge',destination:'team-board',
        active:true,upstream:true,expiresAt:reader.expiresAt});
      owner.roles={[projectId]:['view','admin','prepare']};
      owner.grants=[grant()];
      reader.grants=[grant()];
      reader.roles={[projectId]:['view','review']};
      const writerView=await command('list',{});
      await command('propose',{expectedRevision:writerView.revision,kind:'fact',taskId:assigned.taskId,
        sourceId,sourceRevision:'1',title:'Quarantined observation',text:canary});
      const read={op:'team.list',projectId,input:{contextId:account.contextId}};
      const visible=await browser('workspace',read);
      assert.equal(visible.knowledge[0].text,canary);
      const publishFrom=(review:Data)=>({op:'team.promote',projectId,input:{
        contextId:account.contextId,knowledgeId:visible.knowledge[0].knowledgeId,expectedRevision:review.revision,
        expectedView:[review.incarnation,review.policyVersion,review.visibilityVersion].join(':')
      }});
      const seedSearch=async(question='privateorchid worksheet')=>browser('workspace',
        {op:'research.open',input:{contextId:account.contextId,question}});
      const stage=(turnId:string,action:string,fields:Data={})=>({op:'research.stage',projectId,
        input:{contextId:account.contextId,turnId,action,...fields}});
      const hidden=async(body:Data)=>{
        const response=await fetch(base+'/api/workspace',{method:'POST',headers:{origin:base,'content-type':'application/json','x-rig-session':key},
          body:JSON.stringify(body)});
        assert.ok(!response.ok);assert.ok(!(await response.text()).includes(canary));
      };
      for(const index of [1,2]){
        stripAfter=index;
        await hidden(read);
        assert.equal(stripAfter,0);
      }
      const approvedView=await browser('workspace',read);
      legacy=true;
      await hidden(publishFrom(approvedView));
      const older=await browser('workspace',read);
      assert.equal(older.publicationReviewUnavailable,true);
      assert.deepEqual(older.knowledge,[]);
      assert.ok(!JSON.stringify(older).includes(visible.knowledge[0].knowledgeId));
      legacy=false;
      await hidden(publishFrom(older));
      assert.equal(promotions,0);
      const first=(await seedSearch()).turnId;
      await hidden(stage(first,'widen',{scope:'organization'}));
      await hidden(stage(first,'widen',{scope:'team',contextId:randomUUID()}));
      const pending=await browser('workspace',stage(first,'widen',{scope:'team'}));
      assert.deepEqual(pending.results,[]);
      await hidden(stage(first,'widen',{scope:'team'}));
      const promote=async(knowledgeId:string)=>{
        const latest=await browser('workspace',read);
        await service.execute(reader,'projects/'+projectId+'/work/promote',
          {version:2,requestId:randomUUID(),...versions(state,reader),input:{expectedRevision:latest.revision,knowledgeId}});
      };
      await promote(visible.knowledge[0].knowledgeId);
      await hidden(stage(pending.turnId,'check'));
      const unrelated=await browser('workspace',stage((await seedSearch()).turnId,'widen',{scope:'team'}));
      assert.deepEqual(unrelated.results,[],'a shared word cannot substitute for the missing subject');
      const published=async()=>browser('workspace',stage((await seedSearch('worksheet')).turnId,'widen',{scope:'team'}));
      const teamHit=await published();
      assert.ok(teamHit.results[0].excerpt.includes(canary));
      await hidden({...stage(teamHit.turnId,'check'),projectId:randomUUID()});
      await hidden({op:'research.ask',input:{contextId:account.contextId,turnId:teamHit.turnId,question:'worksheet'}});
      const proof=await browser('workspace',stage(teamHit.turnId,'check'));
      assert.equal(proof.checked,true);assert.ok(!('results' in proof));
      // Widen a question from one private project. No local project name,
      // excerpt or query belongs in the team response or on the server.
      async function keepPrivate(name:string,note:string){
        const contextId=account.contextId;
        const {id}=await browser('workspace',{op:'project.add',input:{contextId,name}});
        const run=(op:string,fields:Data)=>browser('workspace',{projectId:id,op,input:{contextId,...fields}});
        const {workItemId}=await run('work.create',{kind:'feature',title:'Check the latest evidence'});
        const {taskId}=await run('task.create',{workItemId,expectedRevision:'1',target:'checkout',objective:'Read the logs'});
        const {sessionId}=await run('session.open',{workItemId,taskId});
        const scope={workItemId,taskId,sessionId};
        const checkpoint=async(nextStep:string,baseRevision:string)=>{
          const draft=await run('work.saveDraft',{...scope,baseRevision,expectedRevision:'0',patch:{nextStep}});
          return run('work.save',{...scope,expectedRevision:baseRevision,draftId:draft.draftId,draftRevision:draft.revision});
        };
        await checkpoint(note,'0');
        return {id,checkpoint,run};
      }
      const local=await keepPrivate('Spruce','privateorchid worksheet for secretcedar');
      const excluded=await keepPrivate('Alder','carboniferous estimates for planner');
      const narrowed=await local.run('research.open',{question:'worksheet'});
      assert.ok(narrowed.results.some((r:Data)=>r.excerpt.includes('secretcedar')));
      const both=await browser('workspace',stage(narrowed.turnId,'widen',{scope:'team'}));
      assert.deepEqual(both.coverage.map((r:Data)=>[r.scope,r.matches]),[['private',1],['team',1]]);
      assert.equal(both.compareScopes,true);
      assert.equal(both.answer.kind,'abstain');
      assert.doesNotMatch(JSON.stringify(both),/Spruce|secretcedar|privateorchid/);
      assert.ok(!JSON.stringify(both).includes(local.id)&&!JSON.stringify(both).includes(excluded.id));
      const filtered=await browser('workspace',stage(both.turnId,'ask',{question:'carboniferous'}));
      assert.equal(filtered.coverage[0].matches,0);
      assert.equal(filtered.compareScopes,false);
      const again=await browser('workspace',stage(filtered.turnId,'ask',{question:'privateorchid worksheet'}));
      assert.equal(again.coverage[0].matches,1);
      await local.checkpoint('privateorchid worksheet for revisedcedar','1');
      await hidden(stage(again.turnId,'check'));
      await hidden(stage(again.turnId,'ask',{question:'worksheet'}));
      assert.equal(disclosedQuestion,false);
      const update=await command('propose',{expectedRevision:(await command('list',{})).revision,kind:'fact',
        taskId:assigned.taskId,sourceId,sourceRevision:'1',replaces:teamHit.results[0].knowledgeId,
        title:'Updated worksheet',text:'A corrected worksheet observation.'});
      assert.equal(typeof update.knowledgeId,'string');
      await promote(String(update.knowledgeId));
      await hidden(stage(teamHit.turnId,'ask',{question:'worksheet'}));
      const corrected=await published();
      assert.ok(corrected.results[0].correction);
      assert.ok(!JSON.stringify(corrected).includes(canary));
      const unchanged=structuredClone(state.boards![projectId]);
      afterBoardRead=async()=>{reader.grants![0].active=false};
      const changed=await fetch(base+'/api/workspace',{method:'POST',headers:{origin:base,'content-type':'application/json','x-rig-session':key},
        body:JSON.stringify(read)});
      assert.ok(!changed.ok);
      assert.ok(!(await changed.text()).includes(canary));
      const remaining=await browser('workspace',read);
      assert.deepEqual(remaining.knowledge,[]);
      assert.equal(remaining.tasks[0].taskId,assigned.taskId);
      assert.notEqual(remaining.revision,visible.revision);
      assert.deepEqual(state.boards![projectId],unchanged);
      await hidden(stage(corrected.turnId,'check'));
      reader.grants![0].active=true;
      await hidden(stage(corrected.turnId,'check'));
      reader.grants![0].active=false;
      const invisible=await published();
      assert.deepEqual(invisible.results,[]);
      const org=await browser('workspace',stage(invisible.turnId,'widen',{scope:'organization'}));
      assert.equal(org.status,'unknown');
      await hidden(stage(org.turnId,'widen',{scope:'connected',dataset:'other'}));
      const connected=await browser('workspace',stage(org.turnId,'widen',{scope:'connected',dataset:'relay'}));
      assert.equal(connected.synthetic,true);assert.equal(connected.status,'unknown');
      const matched=await browser('workspace',stage(connected.turnId,'ask',{question:'INC-42 latency'}));
      assert.ok(matched.results.length>0&&matched.results.every((row:Data)=>row.tier==='fictional'));
      const done=await browser('workspace',stage(matched.turnId,'stop'));
      assert.ok(done.stopped);await hidden(stage(matched.turnId,'check'));
      assert.equal(disclosedQuestion,false);
      // Build a real, separately reviewed organization manual. Only
      // the task ID goes to our local transient endpoint. The service
      // receives the usual filtered board read without a private query.
      reader.grants![0].active=true;
      reader.roles={[projectId]:['view','review']};
      const audience={version:1,level:'organization',purpose:'policy'};
      const policy=await command('propose',{expectedRevision:(await command('list',{})).revision,kind:'fact',
        taskId:assigned.taskId,sourceId,sourceRevision:'1',audience,title:'Release approvals',text:'# Schedule\nOwner: Distribution'});
      const outstanding=await browser('workspace',read);
      assert.equal(outstanding.onboarding,undefined);
      await service.execute(reader,'projects/'+projectId+'/work/promote',{version:2,requestId:randomUUID(),...versions(state,reader),
        input:{expectedRevision:outstanding.revision,knowledgeId:policy.knowledgeId,publicationReview:1,audienceReview:audience}});
      const focused={...read,input:{...read.input,briefTaskId:assigned.taskId}};
      const brief=(await browser('workspace',focused)).onboarding;
      assert.equal(brief.briefTaskId,assigned.taskId);
      assert.match(brief.points[0].text,/Distribution/);
      assert.equal(brief.points[0].citations[0].line,2);
      await hidden({...read,input:{...read.input,briefTaskId:randomUUID()}});
      await hidden({...read,input:{...read.input,briefTaskId:assigned.taskId,query:'privateorchid'}});
      reader.grants![0].active=false;
      await hidden(focused);
      assert.equal((await browser('workspace',read)).onboarding,undefined);
      assert.equal(disclosedQuestion,false);
      reader.roles=originalRoles;
      if(process.env.RIG_BOARD_UI==='1'){
        await sub.test('shared board clears on focus loss, then on loss of server authority',async()=>{
          const cli=process.env.RIG_PLAYWRIGHT;
          assert.ok(cli?.startsWith('/'));
          const {chromium}=createRequire(realpathSync(cli!))('playwright');
          const instance=await chromium.launch({headless:true,channel:'chrome',
            args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
          const page=await instance.newPage({serviceWorkers:'block'});
          const item=page.locator('.boardRows article').getByText('Investigate release timing',{exact:true}).first();
          // Use the real audio element and a silent, local WAV. Observe whether Rig
          // cancels playback before entering the managed view, without mic access.
          const pcm=Buffer.alloc(44+16000*2*20);
          pcm.write('RIFF');pcm.writeUInt32LE(pcm.length-8,4);pcm.write('WAVEfmt ',8);
          pcm.writeUInt32LE(16,16);pcm.writeUInt16LE(1,20);pcm.writeUInt16LE(1,22);
          pcm.writeUInt32LE(16000,24);pcm.writeUInt32LE(32000,28);pcm.writeUInt16LE(2,32);
          pcm.writeUInt16LE(16,34);pcm.write('data',36);pcm.writeUInt32LE(pcm.length-44,40);
          const speech:string[]=[];
          await page.route(base+'/api/provider-status',(route:any)=>route.fulfill({json:{chat:true,speak:true,speakLocal:true,chatLocal:true,talkLocal:true,revision:'7'.repeat(64)}}));
          await page.route(base+'/api/ask',(route:any)=>route.fulfill({json:{text:'No open work.'}}));
          await page.route(base+'/api/speak',(route:any)=>{
            speech.push(route.request().postData());
            return route.fulfill({contentType:'audio/wav',body:pcm});
          });
          await page.addInitScript(`{
            const AudioCtor=window.Audio;
            window.Audio=function(){
              const audio=window.fixtureAudio=new AudioCtor();
              audio.addEventListener('playing',()=>document.documentElement.dataset.fixturePlaying='true');
              return audio;
            };
          }`);
          const open=async()=>{
            await page.locator('[data-act=settings]').first().click();
            await page.locator('dialog [data-act=directory]').click();
            await page.locator('dialog [data-act=team-board]').click();
            await item.waitFor({timeout:5000});
          };
          try{
            page.setDefaultTimeout(7000);
            await page.goto(base+'/#key='+key);
            await page.locator('#spoken').check();
            await page.locator('#query').fill('What needs attention?');
            await page.locator('[data-act=send]').first().click();
            await page.locator('html[data-fixture-playing=true]').waitFor();
            assert.equal(await page.evaluate('window.fixtureAudio.paused'),false);
            await page.locator('[data-act=settings]').first().click();
            await page.locator('dialog [data-act=directory]').click();
            await page.locator('dialog [data-act=team-board]').waitFor();
            assert.equal(await page.evaluate('window.fixtureAudio.paused && !window.fixtureAudio.hasAttribute("src")'),true);
            assert.equal(speech.length,1);
            await page.evaluate('window.dispatchEvent(new Event("blur"))');
            assert.equal(await page.locator('dialog [data-act=team-board]').count(),0);
            await page.locator('[data-act=adaptive-research]').first().click();
            const ask=page.locator('[data-ad-form=research-ask]');
            await ask.locator('[name=question]').fill('privateorchid worksheet');
            await ask.locator('[type=submit]').click();
            await page.locator('[data-ad-action=research-team]').click();
            await page.getByRole('button',{name:'Search Dispatch',exact:true}).click();
            const widened=page.locator('[data-stage=team]');
            await widened.waitFor();
            assert.match(await widened.innerText(),/Private work · 1 match/);
            assert.doesNotMatch(await widened.innerText(),/revisedcedar|privateorchid/);
            await page.locator('[data-board-act=close]').click();
            assert.equal(disclosedQuestion,false);
            assert.equal(speech.length,1);
            await open();
            assert.ok(!(await page.locator('body').innerText()).includes(canary));
            assert.ok(!(await page.locator('body').ariaSnapshot()).includes(canary));
            assert.equal(await page.locator('[data-board-act=assign]').count(),0);
            const nextScope=page.locator('[data-board-act=research-next]');
            await page.locator('[data-board-act=research-start]').click();
            const question=page.locator('[data-research] [name=question]');
            await question.fill('privateorchid latency');await question.press('Enter');
            await nextScope.waitFor();
            await question.fill('Local note survives renewal');
            await new Promise(resolve=>setTimeout(resolve,5200));
            assert.equal(await question.inputValue(),'Local note survives renewal');
            assert.ok(await nextScope.isVisible());
            await question.clear();
            for(const name of ['team','organization','connected']){
              await nextScope.click();
              await page.locator('[data-stage='+name+']').waitFor();
            }
            await question.fill('INC-42');await question.press('Enter');
            await page.locator('[data-stage=connected] article').first().waitFor();
            await page.waitForFunction(()=>document.querySelector('[data-stage=connected]')!==null);
            await new Promise(resolve=>setTimeout(resolve,5200));
            assert.ok(await page.locator('[data-stage=connected] article').count()>0);
            assert.equal(disclosedQuestion,false);
            assert.equal(speech.length,1);
            await page.evaluate('window.dispatchEvent(new Event("blur"))');
            assert.equal(await page.locator('[data-stage]').count(),0);
            await open();
            await page.evaluate('window.dispatchEvent(new Event("blur"))');
            assert.equal(await item.count(),0);
            reader.grants![0].active=true;
            reader.roles={[projectId]:['view','review']};
            const revision=await command('propose',{expectedRevision:(await command('list',{})).revision,kind:'fact',
              taskId:assigned.taskId,sourceId,sourceRevision:'1',replaces:update.knowledgeId,
              title:'Review worksheet totals',text:'Validate both current totals.'});
            await open();
            const focus=page.locator('dialog [data-brief-task]');
            await focus.selectOption(String(assigned.taskId));
            await page.locator('[data-board-act=brief-task]').click();
            const selected=page.locator('[data-brief-title]').filter({hasText:'Investigate release timing'});
            await selected.waitFor();
            assert.match(await selected.locator('..').innerText(),/Distribution/);
            const ref=selected.locator('..').locator('details.boardReference').first();
            assert.ok(typeof policy.knowledgeId==='string');
            assert.ok((await ref.locator('summary').innerText()).includes('Publication '+policy.knowledgeId.slice(0,8)));
            assert.match(await ref.locator('summary').innerText(),/Organization · policy · Revision 1 · Line 2/);
            await ref.locator('summary').click();
            assert.ok((await ref.innerText()).includes(policy.knowledgeId));
            assert.ok((await ref.innerText()).includes(sourceId));
            assert.equal(await focus.inputValue(),assigned.taskId);
            await focus.selectOption('');
            await page.locator('[data-board-act=brief-task]').click();
            await page.locator('[data-brief-title]').waitFor();
            assert.equal(await focus.inputValue(),'');
            await page.locator('[data-board-act=promote]').click();
            const reviewText=await page.locator('dialog[open]').last().innerText();
            assert.match(reviewText,/supersedes the published item and closes any other pending corrections/);
            assert.match(reviewText,/Updated worksheet/);
            assert.ok(reviewText.includes(sourceId+' · Revision 1'));
            assert.match(reviewText,/Review worksheet totals/);
            assert.equal(promotions,0);
            await page.locator('[data-board-act=commit]').click();
            await page.getByText(/Change recorded/).waitFor();
            assert.equal(promotions,1);
            const persisted=await command('list',{});
            assert.ok(Array.isArray(persisted.knowledge)&&persisted.knowledge.some((row:Data)=>row.knowledgeId===revision.knowledgeId&&row.status==='published'));
            await page.evaluate('window.dispatchEvent(new Event("blur"))');
            reader.grants![0].active=false;
            reader.roles={[projectId]:['view','admin']};
            reader.teams=[{id:randomUUID(),active:true,roles:{[projectId]:['view']}}];
            reader.visibilityVersion='2';
            const eventId=randomUUID(),feed=randomUUID(),selector=randomUUID(),artifactId=randomUUID();
            const permission=(operation:string)=>({...grant(),resource:feed,source:'fixture-event',purpose:'synthetic-triage',operation});
            const evidence=permission('brief.read');
            reader.grants!.push(evidence);
            owner.grants!.push(permission('subscription.enroll'),permission('brief.read'));
            intakeBot.grants=[permission('event.deliver')];
            const intake=(actor:Identity,op:string,input:Data)=>service.execute(actor,'projects/'+projectId+'/intake/'+op,
              {version:2,requestId:randomUUID(),...versions(state,actor),input}) as Promise<Data>;
            const {leaseId}=await intake(owner,'enroll',{sourceId:feed,selector,deviceId:intakeBot.deviceId,
              previousLeaseId:null,expiresAt:Date.now()+90000});
            await intake(intakeBot,'deliver',{sourceId:feed,selector,leaseId,eventId,sequence:1,
              reading:{artifactId,releaseArtifactId:artifactId,metric:'duration_ms',value:2200,limit:400,observedAt:Date.now()}});
            await open();
            const boardControl=(id:string)=>page.locator('[data-board-act='+id+']').first();
            await boardControl('pattern').click();
            await page.locator('dialog [name=patternId]').selectOption('guide.query-logs');
            await page.locator('dialog [type=submit]').click();
            const readBoard=async()=>browser('workspace',{op:'team.list',projectId,input:{contextId:account.contextId}});
            assert.deepEqual((await readBoard()).patterns,[]);
            await boardControl('commit').click();
            await page.getByText(/Change recorded/).waitFor();
            assert.equal((await readBoard()).patterns[0].patternId,'guide.query-logs');
            assert.deepEqual((await command('list',{})).patterns,[]);
            await boardControl('reload').click();
            await boardControl('pattern-withdraw').click();
            await boardControl('commit').click();
            await page.getByText(/Change recorded/).waitFor();
            assert.deepEqual((await readBoard()).patterns,[]);
            await boardControl('reload').click();
            await boardControl('assign').click();
            await page.locator('dialog [name=title]').fill('Weekend watch');
            const kind=page.locator('dialog [name=kind]'),picker=page.locator('dialog [name=intakeEvent]');
            await kind.selectOption('oncall');
            assert.equal(await picker.inputValue(),'');
            await picker.selectOption(feed+'/'+eventId);
            await kind.selectOption('task');
            await kind.selectOption('oncall');
            assert.equal(await picker.inputValue(),'');
            await picker.selectOption(feed+'/'+eventId);
            await page.locator('dialog [name=ownerId]').selectOption(reader.principalId);
            await page.locator('dialog [type=submit]').click();
            assert.ok((await page.locator('.boardConfirmation').innerText()).includes(eventId));
            const reviewed=await command('list',{});
            assert.ok(Array.isArray(reviewed.tasks));
            assert.equal(reviewed.tasks.length,1,'Review alone must not change the team board.');
            await boardControl('commit').click();
            await page.getByText(/Change recorded/).waitFor();
            const assignedView=await command('list',{});
            const oncall=(assignedView.tasks as Data[]).find(t=>t.title==='Weekend watch')!;
            assert.deepEqual(oncall.intakeRef,{version:1,sourceId:feed,eventId});
            await boardControl('reload').click();
            const transfer=page.locator('[data-board-act=handoff][data-id="'+oncall.taskId+'"]');
            await transfer.click();
            assert.equal(await picker.count(),0);
            await page.locator('dialog [name=ownerId]').selectOption(owner.principalId);
            await page.locator('dialog [type=submit]').click();
            assert.ok((await page.locator('.boardConfirmation').innerText()).includes(eventId));
            await boardControl('commit').click();
            await page.getByText(/Change recorded/).waitFor();
            const committed=await command('list',{});
            assert.deepEqual((committed.tasks as Data[]).find(t=>t.taskId===oncall.taskId)?.intakeRef,oncall.intakeRef);
            assert.ok(Array.isArray(committed.tasks));
            assert.equal(committed.tasks.length,2);
            assert.ok(committed.tasks.some((t:Data)=>t.title==='Weekend watch'&&t.kind==='oncall'&&t.ownerId===owner.principalId));
            await boardControl('reload').click();
            await item.waitFor();
            await transfer.click();
            await page.locator('dialog [name=ownerId]').selectOption(reader.principalId);
            await page.locator('dialog [type=submit]').click();
            await boardControl('commit').waitFor();
            evidence.active=false;
            await boardControl('commit').waitFor({state:'detached',timeout:8000});
            assert.ok(!(await page.locator('body').innerText()).includes(eventId));
            assert.equal((await readBoard()).tasks.find((t:Data)=>t.taskId===oncall.taskId).intakeRef,undefined);
            assert.deepEqual((await command('list',{})).tasks,committed.tasks);
            await boardControl('reload').click();
            await item.waitFor();
            if(process.env.RIG_JOINED_ACCESS==='1'){
              assert.equal(process.platform,'darwin');
              const folders=readdirSync(join(home,'.rig')).filter(name=>/^team-[a-f0-9]{16}$/.test(name));
              assert.equal(folders.length,1);
              const profile=join(home,'.rig',folders[0]);
              const local={...env,HARNESS_HOME:profile,TERM:'dumb'};
              // Studio intentionally refuses links in a redirected terminal.
              // Use a private PTY with no recording file or user shell.
              const tty=`import os, pty, sys, select, subprocess
master,slave=pty.openpty()
proc=subprocess.Popen([sys.argv[1], 'src/cli.ts', 'studio'],stdin=slave,stdout=slave,stderr=slave,close_fds=True)
os.close(slave)
readers=[master,0]
try:
    while proc.poll() is None:
        for fd in select.select(readers,[],[],0.1)[0]:
            try: chunk=os.read(fd,4096)
            except OSError: chunk=b''
            if chunk: os.write(master if fd==0 else 1,chunk)
            else: readers.remove(fd)
finally:
    os.close(master)
    if proc.poll() is None: proc.terminate()
sys.exit(proc.wait())`;
              const studio=spawn('/usr/bin/python3',['-I','-c',tty,process.execPath],
                {env:local,cwd:repo,timeout:16000});
              let terminal='';
              studio.stdout.on('data',part=>{terminal+=part});
              studio.stderr.on('data',part=>{terminal+=part});
              studio.stdin.on('error',()=>{});
              const done=once(studio,'close');
              const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
              const gate=Promise.withResolvers<void>(),held=Promise.withResolvers<void>();
              try{
                studio.stdin.write('/team\n');
                for(let n=0;n<75&&!terminal.includes('team.html#key=');n++)await delay(40);
                const link=terminal.match(/(http:\/\/127\.0\.0\.1:\d+)\/team\.html#key=([a-f0-9]{64})/);
                assert.ok(link);
                const studioBoard=()=>fetch(link[1]+'/api/workspace',{method:'POST',headers:{origin:link[1],
                  'content-type':'application/json','x-rig-session':link[2]},body:JSON.stringify(read)});
                const admitted=await studioBoard();
                assert.ok(admitted.ok&&(await admitted.text()).includes('Investigate release timing'));
                afterDirectoryRead=async()=>{held.resolve();await gate.promise};
                const native=spawn('/usr/bin/swift',['test','--package-path','mac','--skip-build',
                  '--filter','heldManagedDirectoryAndRevokedReopen'],{cwd:repo,timeout:12500,env:{
                    ...local,RIG_MANAGED_BRIDGE:'1',RIG_FIXTURE_CONTEXT:account.contextId,RIG_FIXTURE_PROJECT:projectId}});
                const exited=once(native,'close');
                let output='';
                native.stdout.on('data',part=>{output+=part});
                native.stderr.on('data',part=>{output+=part});
                const ready=await Promise.race([held.promise.then(()=>true),exited.then(()=>false)]);
                if(!ready){
                  const at=output.match(/TeamDirectoryTests.swift:(\d+)/)?.[1]??'unknown';
                  throw new Error('Managed bridge failed',{cause:'bridge '+at});
                }
                const sent=assignRequests;
                await boardControl('assign').click();
                await page.locator('dialog [name=title]').fill('Queued handoff rehearsal');
                await page.locator('dialog [name=kind]').selectOption('task');
                await page.locator('dialog [name=ownerId]').selectOption(reader.principalId);
                await page.locator('dialog [type=submit]').click();
                const response=page.waitForResponse((r:any)=>r.url()===base+'/api/workspace'&&r.request().postDataJSON().op==='team.assign');
                await boardControl('commit').click();
                await page.getByText(/Sending your confirmed change/).waitFor();
                await delay(80);
                reader.active=false;
                gate.resolve();
                assert.ok(!(await response).ok());
                const [code]=await exited;
                assert.ok(code===0&&output.includes('heldManagedDirectoryAndRevokedReopen() passed'));
                assert.equal(assignRequests,sent);
                assert.deepEqual((await command('list',{})).tasks,committed.tasks);
                await boardControl('reload').click();
                await page.getByText(/Team access could not be verified/).waitFor();
                const denial=await studioBoard();
                assert.ok(!denial.ok&&!(await denial.text()).includes('Investigate release timing'));
                assert.ok([output,terminal].every(log=>!log.includes(canary)&&!log.includes('Investigate release timing')&&!log.includes(token)));
              }finally{
                gate.resolve();
                studio.stdin.write('/close-panel\n');
                await delay(80);
                studio.stdin.end('/quit\n');
                const [code]=await done;
                assert.equal(code,0,'Studio must close the private panel and exit cleanly.');
              }
            }else reader.active=false;
            await item.waitFor({state:'detached'});
            assert.ok(!(await page.locator('body').innerText()).includes('Investigate release timing'));
            assert.ok(!(await page.locator('body').ariaSnapshot()).includes('Investigate release timing'));
            assert.equal(speech.length,1);
            assert.ok(!speech[0].includes(canary)&&!speech[0].includes('Investigate release timing'));
          }catch(error){
            const line=error instanceof Error?error.stack?.match(/central-setup\.test\.ts:(\d+):/)?.[1]:undefined;
            throw Error('Shared board delivery or expiry failed at line '+(line??'unknown')+' ('+
              (error instanceof Error?error.name:'unknown')+', audio calls '+speech.length+
              (error instanceof Error&&/^bridge (?:[0-9]+|unknown)$/.test(String(error.cause))?', '+String(error.cause):'')+').');
          }finally{
            reader.active=true;delete reader.teams;reader.roles={[projectId]:['view']};reader.visibilityVersion='3';
            await instance.close();
          }
        });
      }
      checkFiles();
    }finally{
      child.kill('SIGTERM');
      const [code]=await closed;
      assert.ok(!out.includes(token)&&!err.includes(token),'Installer disclosed a device token.');
      assert.equal(code,0,'Central setup failed to stop cleanly.');
    }
    const stopped=await terminal(['--central-profile',selector,'list']);
    assert.equal(stopped.status,1);assert.match(stopped.text,/Central workspace unavailable/);
    checkFiles();
  });
  await connected(dir,tls.path,origin,randomUUID(),async contextId=>{
    assert.equal((await rpc(dir,'sync.start',{contextId})).error.code,'UNAUTHENTICATED');
  });
  await connected(dir,tls.path,origin,token,async contextId=>{
    const snapshot=await rpc(dir,'sync.start',{contextId});
    assert.deepEqual(snapshot.result?.projects,[{projectId,revision:'1',shareLabel:'Dispatch'}]);
    const board=await rpc(dir,'team.list',{contextId},projectId);
    assert.equal(board.ok,false,'Generic rpc is not a managed display.');
    assert.equal(board.result,undefined);
    redirect=true;
    const count=requests;
    assert.equal((await rpc(dir,'sync.status',{contextId})).ok,false);
    assert.equal(requests,count+1);
    assert.equal(redirected,0);
    redirect=false;
    identity=stranger;
    assert.equal((await rpc(dir,'sync.status',{contextId})).error.code,'PROFILE_MISMATCH');
  });
  await connected(dir,tls.path,origin,token,async contextId=>{
    const denied=await rpc(dir,'sync.status',{contextId});
    assert.equal(denied.error.code,'PROFILE_MISMATCH');
    assert.ok(!JSON.stringify(denied).includes('Dispatch'));
  });
});
