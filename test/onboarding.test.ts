import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {newWorkspace} from '../src/rpc.ts';
import {stagedResearch} from '../src/context/research-stages.ts';
import {researchSubject} from '../src/research.ts';
import {contextFocus,evidenceFocus} from '../src/research-answer.ts';
import {newRegistry} from '../src/registry.ts';
import {type Data} from '../src/contracts.ts';
import {indexKnowledge,briefKnowledge,type KnowledgeSource} from '../src/onboarding/knowledge.ts';
import {boardBrief} from '../src/onboarding/managed.ts';
import {scanTools,rankTools} from '../src/onboarding/discovery.ts';
import {studioLibrary} from '../src/onboarding/studio.ts';
import {startGateway,demoService} from '../src/gateway/index.ts';
import {pairGateway,discoverGoalNames,readGoalResource} from '../src/lab/manifest.ts';
import {workBoard,workOperation} from '../server/team-work.ts';
import {fresh,versions} from '../server/team-state.ts';
import type {Identity} from '../server/team-access.ts';
import type {WorkModels} from '../src/voice-work.ts';

function folder(t:TestContext){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'rig-library-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}
async function local(t:TestContext,models?:Partial<WorkModels>){
  const root=folder(t),db=join(root,'rig.sqlite');
  const open=()=>{
    const store=newRegistry(db,'fixture');
    return {store,dispatch:newWorkspace(store,root,undefined,undefined,models as WorkModels)};
  };
  let {store,dispatch}=open();
  const list=()=>dispatch({operation:'project.list',input:{},version:2,requestId:randomUUID()});
  const create=(name:string)=>{
    const path=join(root,name);mkdirSync(path);return store.add(path,name).id;
  };
  const project=create('Oak'),other=create('Pine');
  let {contextId}=await list();
  const call=(operation:string,input:Data={},projectId?:string,requestId:string=randomUUID())=>
    dispatch({operation,input:{...input,contextId},projectId,version:2,requestId});
  const preview=(entry:Data,p?:string)=>call('onboarding.preview',{entry},p);
  const add=async(entry:Data,p?:string)=>{
    const {index,review}=await preview(entry,p);
    const reviewedFactIds=index.sections.flatMap((s:Data)=>s.facts.map((f:Data)=>f.factId));
    return call('onboarding.save',{entry,review,reviewedFactIds},p);
  };
  const restart=async()=>{
    dispatch.close();store.close();
    ({store,dispatch}=open());({contextId}=await list());
  };
  t.after(()=>{dispatch.close();store.close()});
  return {call,project,other,preview,add,restart,list,db:()=>store.db};
}
const note={title:'Support manual',origin:'Manual note',scope:'team',group:'Platform',purpose:'practice',projectOnly:true,
  text:'# Catalog\nOwner: Release team\nDepends on: Inventory\n\n# Retention\nHistory: 7 days'};
test('private library compares exact sources, rejects stale scope and recovers a receipt without retaining excluded lines',async t=>{
  const {call,project,other,preview,add,restart,db}=await local(t);
  const entry={...note,text:note.text+'\n\n```js\nconst excludedMarker = true;\n```'};
  const review=await preview(entry,project);
  assert.equal(review.added,2);assert.equal(review.excluded,3);
  assert.doesNotMatch(JSON.stringify(review),/excludedMarker/);
  const first=review.index.sections[0].facts[0].factId;
  const input={entry,review:review.review,reviewedFactIds:[first]};
  await assert.rejects(call('onboarding.save',input,other));
  await assert.rejects(call('onboarding.save',{...input,entry:{...entry,group:'Other'}},project));
  await assert.rejects(call('onboarding.save',{...input,reviewedFactIds:[randomUUID()]},project));
  const requestId=randomUUID(),saved=await call('onboarding.save',input,project,requestId);
  assert.deepEqual(await call('onboarding.save',input,project,requestId),{...saved,recovered:true});
  await assert.rejects(call('onboarding.save',input,project));
  const stored=await call('onboarding.get',saved,project);
  assert.doesNotMatch(stored.text,/excludedMarker/);
  assert.equal((await call('onboarding.list')).sources.length,0);
  assert.equal((await call('onboarding.list',{},other)).sources.length,0);
  await assert.rejects(call('onboarding.get',saved,other));
  const fixed={...note,sourceId:saved.sourceId,expectedRevision:'1',text:note.text.replace('7 days','14 days')};
  const changes=await preview(fixed,project);
  assert.deepEqual([changes.changed,changes.unchanged,changes.source.reviewedFactIds],[1,1,[first]]);
  assert.deepEqual((await preview({...fixed,title:'New title'},project)).source.reviewedFactIds,[]);
  await add({...note,projectOnly:false,title:'Profile manual',scope:'personal',group:undefined,text:'Editor: Tabs'});
  await assert.rejects(call('onboarding.save',{entry:fixed,review:changes.review,reviewedFactIds:[]},project));
  await add(fixed,project);
  await restart();
  await assert.rejects(call('onboarding.get',saved,project));
  assert.equal((await call('onboarding.list',{},project)).sources.length,2);
  assert.equal((await call('onboarding.list',{},other)).sources.length,1);
  for(const table of ['local_receipts','device_events'])assert.doesNotMatch(JSON.stringify(db().prepare('SELECT * FROM '+table).all()),/Release team|excludedMarker|14 days|Support manual/);
  await assert.rejects(preview({...note,origin:'/private/file.md'},project));
  await assert.rejects(preview({...note,text:'password: unsafe-example-test-value'},project));
});
test('owner conflict, linked clarification, saved private template and immediate source withdrawal',async t=>{
  const {call,project,add,preview}=await local(t);
  const a=await add(note,project);
  const b={...note,text:'# Catalog\nOwner: Blue team',title:'Second manual'};
  const review=await preview(b,project);
  assert.equal(review.conflicts.length,2);
  await add(b,project);
  const query='Catalog',search=()=>call('onboarding.brief',{query},project);
  const before=await search(),question=before.questions.find((q:Data)=>q.field==='Owner');
  assert.ok(question);assert.equal(question.citations.length,2);
  const answer={...note,origin:'Private clarification',title:'Owner response',text:'# Catalog\nOwner: Green team',
    answerTo:{query,basis:before.basis,questionId:question.questionId}};
  await assert.rejects(preview({...answer,projectOnly:false},project));
  await assert.rejects(preview({...answer,group:'Other'},project));
  await add(answer,project);
  const after=await search();
  assert.equal(after.facts.find((f:Data)=>f.value==='Green team')?.state,'reviewed');
  assert.equal(after.facts.filter((f:Data)=>f.state==='superseded').length,2);
  const {workItemId}=await call('work.create',{title:'Catalog handover',kind:'feature'},project);
  const {taskId}=await call('task.create',{workItemId,expectedRevision:'1',objective:'Find the owner',target:'checkout'},project);
  const {sessionId}=await call('session.open',{taskId,workItemId},project);
  const scope={taskId,workItemId,sessionId},input={...scope,expectedTaskRevision:'1',query,basis:after.basis,definition:after.playbook};
  const template=await call('onboarding.playbook',input,project);
  assert.ok(template.templateId);
  assert.equal((await call('playbook.list',scope,project)).run,null);
  const links=await preview({...note,sourceId:a.sourceId,expectedRevision:'1'},project);
  assert.equal(links.dependentAnswers,1);
  await call('onboarding.withdraw',{sourceId:a.sourceId,expectedRevision:'1'},project);
  assert.doesNotMatch(JSON.stringify(await search()),/Green team|Release team/);
  await assert.rejects(call('onboarding.playbook',input,project));
  assert.equal((await call('onboarding.list',{},project)).sources.length,1);
});
test('incremental index keeps original lines, expired facts vanish and contradicted claims stay unresolved',()=>{
  const sourceId=randomUUID(),one=indexKnowledge(note.text,undefined,sourceId);
  const next=indexKnowledge('Intro text\n\n'+note.text,one.index,sourceId);
  assert.equal(next.unchanged,2);assert.equal(next.added,1);
  assert.equal(next.index.sections[1].facts[0].line,4);
  assert.equal(next.index.sections[1].facts[0].factId,one.index.sections[0].facts[0].factId);
  const source:KnowledgeSource={sourceId,title:'Catalog',purpose:'policy',scope:'organization',updatedAt:100,expiresAt:111,
    index:one.index,revision:'1',reviewedFactIds:[one.index.sections[0].facts[0].factId]};
  assert.ok(briefKnowledge([source],'Catalog',110).hits.length);
  assert.deepEqual(briefKnowledge([source],'Catalog',111).hits,[]);
  assert.throws(()=>briefKnowledge([source,source],'Catalog',110));
  assert.throws(()=>briefKnowledge([{...source,reviewedFactIds:['invented']}],'Catalog',110));
});
test('connected question prioritization requires one exact review, invalidates changes and never shares the full library',async t=>{
  const requests:string[]=[];
  const route={revision:'1',destination:'http://127.0.0.1:9981',model:'fixture'};
  const {project,call,add}=await local(t,{research:{route:()=>route,select:async()=>{throw Error()},
    answer:async(r,input,signal,check,validate)=>{
      check();requests.push(input.text);
      const raw=JSON.stringify({version:1,ids:['p1']});validate?.(raw);
      return {raw,model:r.model,usedFallback:false};
    }}});
  await add({...note,text:'# Catalog\nOwner: TBD\n\n# Network\nDepends on: Unrelated reference'},project);
  const query='Catalog',result=await call('onboarding.brief',{query},project);
  const input={query,basis:result.basis,purpose:'questions'};
  const first=await call('onboarding.adviceReview',input,project);
  assert.equal(requests.length,0);
  route.revision='2';
  await assert.rejects(call('onboarding.advice',{...input,previewId:first.previewId},project));
  const {previewId}=await call('onboarding.adviceReview',input,project);
  const response=await call('onboarding.advice',{...input,previewId},project);
  assert.equal(response.questions.length,1);
  await assert.rejects(call('onboarding.advice',{...input,previewId},project));
  assert.equal(requests.length,1);assert.doesNotMatch(requests[0],/Unrelated reference|Support manual/);
});
test('independent organizations and team transfer exclude foreign manuals, proposals and withdrawn citations',async()=>{
  const projectId=randomUUID(),sourceId=randomUUID(),teamId=randomUUID(),now=Date.now();
  function org(owner:string,company=false){
    const orgId=randomUUID(),state=fresh(orgId,randomUUID());
    function user():Identity{
      return {orgId,principalId:randomUUID(),deviceId:randomUUID(),active:true,credentialVersion:'1',policyVersion:'1',visibilityVersion:'1',
        expiresAt:now+60000,roles:{[projectId]:['view','admin','prepare','review']},
        teams:[{id:teamId,active:true,roles:{[projectId]:['view']}}],
        grants:[{id:randomUUID(),projectId,resource:sourceId,revision:'1',active:true,upstream:true,source:'knowledge',
          operation:'knowledge.read',purpose:'team-knowledge',destination:'team-board',expiresAt:now+60000}]};
    }
    const lead=user(),reader=user(),actors=[lead,reader];
    state.projects[projectId]={projectId,admin:lead.principalId,shareLabel:'Warehouse',offline:false,revision:'1',state:'active'};
    const board=(a:Identity)=>workBoard(state,a,projectId,now,actors);
    const act=(a:Identity,op:string,args:Data)=>workOperation(state,a,projectId,'work/'+op,{...args,expectedRevision:board(a).revision},now,actors);
    const {taskId}=act(lead,'assign',{title:'Reduce delivery time',kind:'task',ownerId:reader.principalId});
    const audience=company?{level:'organization',version:1,purpose:'policy'}:{level:'team',teamId,version:1,purpose:'practice'};
    const proposal={title:'Directory',kind:'fact',taskId,sourceId,sourceRevision:'1',audience};
    const auditBefore=board(lead).audit.length;
    for(const text of ['# Assembly','https://example.invalid','# Assembly\nOwner: Platform\nhttps://example.invalid',
      '# Assembly\nOwner: Delivery\n```\nOwner: Platform\n```']){
      assert.throws(()=>act(lead,'propose',{...proposal,text}),/ONBOARDING_FORMAT/);
      assert.equal(board(lead).audit.length,auditBefore);
      assert.equal(board(reader).knowledge.length,0);
    }
    const {knowledgeId}=act(lead,'propose',{title:'Directory',kind:'fact',taskId,text:'# Assembly\nOwner: '+owner,sourceId,sourceRevision:'1',audience});
    assert.equal(boardBrief(board(reader),now),undefined);
    assert.throws(()=>act(lead,'promote',{knowledgeId,publicationReview:1,audienceReview:audience}));
    assert.throws(()=>act(reader,'promote',{knowledgeId,publicationReview:1}));
    act(reader,'promote',{knowledgeId,publicationReview:1,audienceReview:audience});
    const pending=act(lead,'propose',{...proposal,text:'# Assembly\nOwner: Pending',replaces:knowledgeId});
    assert.ok(typeof pending.knowledgeId==='string'&&typeof knowledgeId==='string');
    const legacy=state.boards![projectId].knowledge[pending.knowledgeId];
    legacy.text='# Assembly\nOwner: Pending\nhttps://example.invalid';
    assert.throws(()=>act(reader,'promote',{knowledgeId:pending.knowledgeId,publicationReview:1,
      audienceReview:audience}),/ONBOARDING_FORMAT/);
    assert.equal(state.boards![projectId].knowledge[knowledgeId].status,'published');
    assert.equal(legacy.status,'proposed');
    return {board,act,reader,lead,versions:()=>versions(state,reader)};
  }
  const a=org('Platform'),b=org('Fulfilment'),c=org('Logistics',true);
  const stages=async(space:ReturnType<typeof org>,transform=(rows:Data[])=>rows)=>{
    const access={checkAccess(){},checkPrivate(){},readBoard:async()=>{
      const board=space.board(space.reader);
      return {...board,...space.versions(),principalId:space.reader.principalId,validForMs:3000,knowledge:transform(board.knowledge)};
    }};
    const start={...researchSubject('Assembly'),mode:'auto',basis:[],scopeTruncated:false,localBasis:'empty',evidenceBasis:{}};
    const team=await stagedResearch({action:'widen',scope:'team'},projectId,start,access);
    const company=await stagedResearch({action:'widen',scope:'organization'},projectId,team.next!,access);
    return {team:team.result.results,company:company.result.results,
      current:()=>stagedResearch({action:'check'},projectId,company.next!,access)};
  };
  for(const [question,text,kind] of [
    ['Who owns Atlas?','Atlas is owned by Core.','passage'],
    ['Who owns Atlas?','Atlas dashboard is owned by Reporting.','abstain'],
    ['Who owns Atlas?','Atlas owner: TBD','abstain'],
    ['How many retries did Atlas take?','Atlas took 4 retries.','passage'],
    ['How many retries did Atlas take?','Atlas retries took 4 seconds.','abstain']
  ])for(const space of [a,c]){
    const seed=researchSubject(question),focus=contextFocus(question,seed.anchors);
    const start={...seed,...focus,focus:evidenceFocus(question,seed.anchors,focus.facet,focus.subjects),
      mode:'auto',basis:[],scopeTruncated:false,localBasis:'empty',evidenceBasis:{}};
    let withdrawn=false;
    const access={checkAccess(){},checkPrivate(){},readBoard:async()=>{
      const board=space.board(space.reader);
      return {...board,...space.versions(),principalId:space.reader.principalId,validForMs:3000,
        knowledge:withdrawn?[]:board.knowledge.map((r:Data)=>({...r,title:'Atlas reference',text}))};
    }};
    const team=await stagedResearch({action:'widen',scope:'team'},projectId,start,access);
    const stage=space===a?team:await stagedResearch({action:'widen',scope:'organization'},projectId,team.next!,access);
    assert.equal(stage.result.answer.kind,kind,stage.result.scope+' · '+text);
    assert.equal(stage.result.results.length,1,text);
    assert.doesNotMatch(JSON.stringify(stage.next),/owned by|Reporting|Core|seconds|TBD/);
    withdrawn=true;
    await assert.rejects(stagedResearch({action:'check'},projectId,stage.next!,access));
  }
  const teamView=await stages(a);
  assert.equal(teamView.team.length,1);assert.equal(teamView.team[0].audience.teamId,teamId);
  assert.deepEqual(teamView.company,[]);
  const legacy=await stages(a,rows=>rows.map(({audience,...rest})=>rest));
  assert.equal(legacy.team.length,1);assert.deepEqual(legacy.company,[]);
  await assert.rejects(stages(a,rows=>rows.map(row=>({...row,audience:{...row.audience,version:9}}))));
  c.reader.teams![0].active=false;
  const companyView=await stages(c);
  assert.deepEqual(companyView.team,[]);
  assert.equal(companyView.company.length,1);assert.equal(companyView.company[0].audience.level,'organization');
  assert.equal(companyView.company[0].sourceId,sourceId);
  c.act(c.lead,'withdraw',{sourceId});
  await assert.rejects(companyView.current(),{code:'STALE_REVISION'});
  const first=boardBrief(a.board(a.reader),now)!;
  assert.match(JSON.stringify(first),/Platform/);
  assert.equal(first.points[0].citations[0].sourceId,sourceId);
  assert.equal(first.points[0].citations[0].line,2);
  const board=a.board(a.reader);
  const published=board.knowledge.find((k:Data)=>k.status==='published');
  const unusable={...published,knowledgeId:randomUUID(),text:'# Assembly\nOwner: Other\nhttps://example.invalid'};
  assert.deepEqual(boardBrief({...board,knowledge:[published,unusable]},now),
    {version:1,sourceCount:1,omitted:1,points:[],questions:[]});
  const many=Array.from({length:65},(_,i)=>({...published,knowledgeId:randomUUID(),sourceId:randomUUID(),
    text:'# Assembly\nOwner: '+(i===64?'Quality':'Platform')}));
  const full=boardBrief({...board,knowledge:many},now)!;
  assert.equal(full.sourceCount,65);
  assert.match(full.points[0].text,/disagree/);
  assert.ok(full.points[0].citations.some(c=>c.sourceId===many[64].sourceId));
  many[64].text='';
  assert.deepEqual(boardBrief({...board,knowledge:many},now)?.points,[]);
  assert.doesNotMatch(JSON.stringify(boardBrief(b.board(b.reader),now)),/Platform/);
  assert.throws(()=>a.board(b.reader));
  a.reader.teams![0].active=false;
  await assert.rejects(teamView.current(),{code:'STALE_REVISION'});
  assert.equal(boardBrief(a.board(a.reader),now),undefined);
  assert.equal(a.board(a.reader).audit.some(e=>e.knowledgeId),false);
  a.act(a.lead,'withdraw',{sourceId});
  assert.equal(boardBrief(a.board(a.lead),now),undefined);
});
test('explicit discovery sees only named products and never returns arguments, variables, links or unknown executables',()=>{
  const home=folderForInventory();
  function folderForInventory(){return realpathSync(mkdtempSync(join(tmpdir(),'rig-inventory-')))}
  try{
    for(const p of ['.config/rig','.cursor','.codex','usr/bin'])mkdirSync(join(home,p),{recursive:true});
    writeFileSync(join(home,'.config/rig/tools.json'),JSON.stringify({version:1,tools:['github','slack','unknown-binary']}));
    writeFileSync(join(home,'.cursor/mcp.json'),JSON.stringify({mcpServers:{github:{command:'custom-runner',args:['never-print'],env:{TEST:'private-value'}}}}));
    writeFileSync(join(home,'.codex/config.toml'),'[mcp_servers.slack]\ncommand = "do-not-launch"\n');
    writeFileSync(join(home,'usr/bin/git'),'inert executable marker',{mode:0o700});
    const scan=scanTools(['cursor','codex','organization','cli'],undefined,{home,system:home});
    assert.doesNotMatch(JSON.stringify(scan),/never-print|private-value|do-not-launch|unknown-binary/);
    assert.deepEqual([...new Set(scan.entries.map(row=>row.location))].sort(),['cli','codex','cursor','organization']);
    assert.equal(scan.entries.every(e=>e.state!=='accessible'),true);
    const winner=rankTools(scan.entries,'GitHub pull request')[0];
    assert.match(winner.label,/git/i);
    rmSync(join(home,'.cursor/mcp.json'));symlinkSync(join(home,'.config/rig/tools.json'),join(home,'.cursor/mcp.json'));
    assert.equal(scanTools(['cursor'],undefined,{home,system:home}).entries.length,0);
  }finally{rmSync(home,{recursive:true,force:true})}
});
test('ephemeral paired gateway pages its manifest, calls only a reviewed read and invalidates rotated authority',async t=>{
  const ctx={organization:'example',subject:'engineer',revision:'1',session:'practice',expiresAt:Date.now()+240000};
  const inventory={version:1,revision:'1',records:Array.from({length:6},(_,i)=>({
    id:'manual'+i,revision:'1',kind:i===5?'tool':'resource',name:'Catalog limits '+i,text:'Retry limit is '+(i+1)+'.'}))};
  const bearer=randomBytes(32).toString('hex'),service=demoService(inventory);
  let calls=0;
  const gateway=await startGateway({bearer,context:()=>ctx,pageSize:4,service:{...service,
    callTool:async(...args)=>{calls++;return service.callTool!(...args)}}});
  t.after(()=>gateway.close());
  const source={id:'gateway',protocol:'current' as const,url:gateway.url};
  const unpair=pairGateway({version:1,source,bearer,expiresAt:ctx.expiresAt});
  t.after(unpair);
  const settings={revision:randomUUID() as string,connectors:[source]};
  const {call}=await local(t,{goalCatalog:()=>settings});
  const scan=await call('discovery.scan',{locations:['rig']});
  const connector=scan.entries[0];
  assert.equal(connector.state,'configured');
  const inspect=await call('discovery.inspect',{review:scan.review,id:connector.id});
  assert.equal(calls,0);
  assert.ok(inspect.entries.filter((e:Data)=>e.readable).length>=6);
  const decisions=inspect.entries.map(({id,stamp}:Data)=>({id,stamp,decision:'kept'}));
  await call('discovery.save',{review:inspect.review,decisions});
  const before=await call('discovery.list',{query:'Catalog'});
  assert.ok(before.entries.every((e:Data)=>!e.proven&&!e.stale));
  const vote={basis:before.basis,id:connector.id,stamp:connector.stamp,useful:true};
  await call('discovery.feedback',vote);
  await assert.rejects(call('discovery.feedback',vote));
  const manifest=await discoverGoalNames([source],async()=>{});
  const tool=manifest.entries.find(e=>e.kind==='resource'&&e.name.includes('Tool read'));
  assert.ok(tool);
  assert.equal(tool.readMethod,'tools/call');
  const text=await readGoalResource(source,tool.stamp,()=>{},undefined,tool.readMethod);
  assert.equal(text,'Retry limit is 6.');assert.equal(calls,1);
  const review=await call('discovery.scan',{locations:['rig']});
  settings.revision=randomUUID();
  await assert.rejects(call('discovery.inspect',{review:review.review,id:connector.id}));
  ctx.revision='2';
  await assert.rejects(readGoalResource(source,tool.stamp,()=>{},undefined,tool.readMethod));
  ctx.revision='1';
  const refreshed=await call('discovery.scan',{locations:['rig']});
  const second=await call('discovery.inspect',{review:refreshed.review,id:connector.id});
  let current=true;
  const revoke=pairGateway({version:1,source,bearer,expiresAt:ctx.expiresAt},()=>current);
  t.after(revoke);
  unpair();
  await assert.rejects(call('discovery.save',{review:second.review,decisions}));
  const again=await call('discovery.scan',{locations:['rig']});
  assert.equal(again.connections[0].pairing,'paired');
  current=false;
  await assert.rejects(call('discovery.inspect',{review:again.review,id:connector.id}));
  current=true;
  const terminal=await call('discovery.scan',{locations:['rig']});
  assert.equal(terminal.connections[0].pairing,'revoked');
  const after=await call('discovery.list',{query:''});
  assert.ok(after.entries.every((e:Data)=>e.stale&&e.proven===false));
  assert.equal(calls,1);
  assert.doesNotMatch(JSON.stringify({manifest,inspect,after}),new RegExp(bearer));
});
test('Studio manual note requires a visible review, reuses the same library and preserves task scope',async t=>{
  const {project,call}=await local(t),output:string[]=[];
  const studio=studioLibrary(call,(...parts)=>output.push(parts.join(' ')),
    ()=>({tools:true,library:true,projectId:project,selected:project,scope:'Oak',context:'one'}));
  await studio.run('/onboard','add Example | Owner: Elm team');
  assert.equal((await call('onboarding.list',{},project)).sources.length,0);
  await studio.run('/onboard','save 1');
  await studio.run('/library','');
  await studio.run('/onboard','Owner');
  assert.match(output.join(' '),/Elm team/);
});

test('conversational library search cites the reviewed revision, respects scope and drops withdrawn answers',async t=>{
  const {project,other,call,add}=await local(t);
  const query=(p?:string)=>call('research.open',{question:'Who owns Catalog?'},p);
  const entry=await add(note,project);
  assert.doesNotMatch(JSON.stringify(await query()),/Release team|Support manual/);
  assert.doesNotMatch(JSON.stringify(await query(other)),/Release team|Support manual/);
  const initial=await query(project);
  const citation=initial.results.find((r:Data)=>r.tier==='knowledge');
  assert.ok(citation);
  assert.equal(citation.heading,'Catalog');assert.equal(citation.line,2);assert.equal(citation.revision,'1');
  assert.equal(initial.answer.kind,'passage');
  assert.equal(initial.answer.text,'Owner: Release team');
  assert.ok(!initial.canReview&&!initial.canAnswer);
  const follow=await call('research.ask',{turnId:initial.turnId,question:'What does it depend on?'},project);
  assert.match(JSON.stringify(follow.results),/Inventory/);
  assert.ok(!follow.canAnswer);
  await add({...note,title:'Second manual',text:'# Catalog\nOwner: Library team'},project);
  await assert.rejects(call('research.check',{turnId:follow.turnId},project));
  const conflict=await query(project);
  assert.equal(conflict.answer.kind,'abstain');
  assert.ok(conflict.results.some((r:Data)=>r.state==='conflict'));
  await call('onboarding.withdraw',{sourceId:entry.sourceId,expectedRevision:'1'},project);
  for(const operation of ['research.check','research.ask','research.widen']){
    await assert.rejects(call(operation,{turnId:conflict.turnId,...(operation==='research.ask'&&{question:'Who owns it?'})},project));
  }
  assert.doesNotMatch(JSON.stringify(await query(project)),/Release team/);
  const global=await add({...note,projectOnly:false,title:'Personal assignment',text:'# Catalog\nOwner: Returns team'});
  const answer=await query();
  assert.equal(answer.answer.text,'Owner: Returns team');
  await add({...note,projectOnly:false,title:'Correction',text:'# Catalog\nOwner: Inventory team',
    sourceId:global.sourceId,expectedRevision:'1'});
  await assert.rejects(call('research.check',{turnId:answer.turnId}));
  assert.doesNotMatch(JSON.stringify(await query()),/Returns team/);
});

test('Studio keeps linked corrections scoped, supports an editable first task and withdraws only on a fresh confirmation',async t=>{
  const {call,project,add}=await local(t);
  const {workItemId}=await call('work.create',{title:'Review catalog',kind:'feature'},project);
  const {taskId}=await call('task.create',{workItemId,expectedRevision:'1',objective:'Identify owner',target:'checkout'},project);
  const {sessionId}=await call('session.open',{taskId,workItemId},project);
  const target={workItemId,taskId,sessionId,expectedTaskRevision:'1'};
  const output:string[]=[],state={tools:true,library:true,projectId:project,selected:project,scope:'Oak',context:'private',target};
  const studio=studioLibrary(call,(...parts)=>output.push(parts.join(' ')),()=>state);
  const onboard=(arg:string)=>studio.run('/onboard',arg),library=(arg='')=>studio.run('/library',arg);
  const list=async()=> (await call('onboarding.list',{},project)).sources;
  const noteText='add Catalog | # Catalog\\nOwner: TBD';
  await onboard(noteText);studio.clear();await assert.rejects(onboard('save 1'));
  await onboard(noteText);state.context='changed';await assert.rejects(onboard('save 1'));
  await onboard(noteText);await onboard('save 1');assert.equal((await list()).length,1);
  await onboard('Catalog');await onboard('skip 1');await assert.rejects(onboard('answer 1 | Oak'));
  await onboard('Catalog');await onboard('answer 1 | Oak');await onboard('save 1');
  assert.equal((await list()).length,2);
  await onboard('Catalog');await onboard('source 1');await onboard('steps');
  await onboard('name Check ownership');await onboard('step 1 Identify owner | Confirm with the team.');
  await onboard('save-steps');
  const plans=await call('playbook.list',{workItemId,taskId,sessionId},project);
  assert.match(JSON.stringify(plans.templates),/Check ownership/);assert.equal(plans.run,null);
  await library();
  const n=(await list()).findIndex((row:Data)=>!row.clarification)+1;
  await library('edit '+n+' | # Catalog\\nOwner: Trees');
  await onboard('save 1');
  assert.equal((await list()).length,1);
  await library();await library('withdraw 1');
  await add({...note,projectOnly:false,title:'Profile source',text:'Another reference'});
  await assert.rejects(library('withdraw confirm'));
  assert.equal((await list()).length,2);
  await library();
  const index=(await list()).findIndex((row:Data)=>row.title==='Catalog')+1;
  await library('withdraw '+index);await library('withdraw confirm');
  assert.equal((await list()).length,1);
});

test('MCP metadata that changes without a new item revision stays disputed across outer catalog updates',async t=>{
  const ctx={organization:'example',subject:'engineer',revision:'1',session:'example',expiresAt:Date.now()+120000};
  let version='1',item='1',content='Reviewed request';
  const snapshot=()=>demoService({version:1,revision:version,records:[
    {id:'rules',kind:'resource',name:'Inventory rules',revision:item,text:content}]});
  const bearer=randomBytes(32).toString('hex');
  const gateway=await startGateway({bearer,context:()=>ctx,service:{...snapshot(),list:(...args)=>snapshot().list(...args)}});
  t.after(()=>gateway.close());
  const source={id:'gateway',protocol:'current' as const,url:gateway.url};
  t.after(pairGateway({version:1,source,bearer,expiresAt:ctx.expiresAt}));
  const count=async()=> (await discoverGoalNames([source],async()=>{})).entries.filter(e=>e.kind==='resource').length;
  assert.equal(await count(),1);
  version='2';content='Changed request';await assert.rejects(count(),/Discovery incomplete/);
  version='3';content='Reviewed request';await assert.rejects(count(),/Discovery incomplete/);
  version='4';item='2';assert.equal(await count(),1);
});


test('the reviewed field and its exact subject reach Chat together, without neighboring text or stale consent',async t=>{
  const requests:string[]=[];
  const route={revision:'1',destination:'http://127.0.0.1:9981',model:'fixture'};
  const {project,call,add}=await local(t,{research:{route:()=>route,select:async()=>{throw Error()},
    answer:async(r,input,signal,check,validate)=>{
      check();requests.push(input.text);
      const raw=JSON.stringify({version:2,text:'Release team',citations:['p1']});
      validate?.(raw);return {raw,model:r.model,usedFallback:false};
    }}});
  const exact='# Catalog\nOwner: Release team';
  const entry=await add({...note,text:exact+'\nDepends on: Inventory'},project);
  const query='Who owns Catalog?';
  async function review(){
    const brief=await call('onboarding.brief',{query},project);
    assert.deepEqual(brief.answerPassages.map((p:Data)=>p.text),[exact]);
    const input={purpose:'answer',query,basis:brief.basis};
    const preview=await call('onboarding.adviceReview',input,project);
    assert.match(JSON.stringify(preview),/Catalog/);
    assert.doesNotMatch(JSON.stringify(preview),/Inventory|Support manual/);
    return {...input,previewId:preview.previewId};
  }
  const first=await review();assert.equal(requests.length,0);
  const result=await call('onboarding.advice',first,project);
  assert.equal(result.text,'Release team');assert.equal(result.citations[0].line,2);
  assert.equal(result.citations[0].sourceId,entry.sourceId);
  assert.doesNotMatch(requests[0],/Inventory|Support manual/);
  const second=await review();
  await add({...note,text:'# Distribution\nOwner: Release team',sourceId:entry.sourceId,expectedRevision:'1'},project);
  await assert.rejects(call('onboarding.advice',second,project));
  assert.equal(requests.length,1);
});


test('fresh private feedback only breaks a tie between equivalent reviewed resource descriptors',async t=>{
  const authority={organization:'example',subject:'engineer',session:'ranking',revision:'1',expiresAt:Date.now()+180000};
  let reads=0;
  const connectors=[];
  for(const id of ['alpha','zeta']){
    const bearer=randomBytes(32).toString('hex');
    const service=demoService({version:1,revision:'1',records:[{
      id:'guide',kind:'resource',revision:'1',name:'Catalog ownership',text:'Catalog is owned by Returns.'}]});
    const server=await startGateway({bearer,context:()=>authority,
      service:{...service,readResource:async(...args)=>{reads++;return service.readResource!(...args)}}});
    const source={id,protocol:'current' as const,url:server.url};
    connectors.push(source);
    t.after(()=>server.close());t.after(pairGateway({version:1,source,bearer,expiresAt:authority.expiresAt}));
  }
  const settings={revision:'1',connectors};
  const {call}=await local(t,{goalCatalog:()=>settings});
  const choices=async()=>{
    const {turnId}=await call('research.open',{question:'Who owns Catalog?'});
    const scope={turnId,resourceFilter:'Catalog'};
    const {connectorToken}=await call('research.resources',scope);
    const {resources}=await call('research.resources',{...scope,connectorToken});
    assert.equal(resources.length,2);
    assert.doesNotMatch(JSON.stringify(resources),/preference|useful|score|owned by/);
    return resources.map((row:Data)=>row.source);
  };
  const original=await choices(),votes=new Map<string,Data>();
  let review=await call('discovery.scan',{locations:['rig']});
  for(const row of review.entries.filter((r:Data)=>r.kind==='connector')){
    const known=new Set(review.entries.map((r:Data)=>r.id));
    review=await call('discovery.inspect',{review:review.review,id:row.id});
    const resource=review.entries.find((e:Data)=>e.readable&&!known.has(e.id));
    assert.ok(resource);
    votes.set(connectors[row.connectorIndex].id,resource);
  }
  const decisions=review.entries.map(({id,stamp}:Data)=>({id,stamp,decision:'kept'}));
  await call('discovery.save',{review:review.review,decisions});
  const {basis}=await call('discovery.list',{query:''});
  const {id,stamp}=votes.get(original[1])!;
  await call('discovery.feedback',{basis,id,stamp,useful:true});
  assert.deepEqual(await choices(),[original[1],original[0]]);
  const after=await call('discovery.list',{query:''});
  await call('discovery.forget',{id,stamp,basis:after.basis});
  assert.deepEqual(await choices(),original);
  assert.equal(reads,0);
});


test('a clarification preserves long nested subjects, original depth, and a literal slash in the subject',async t=>{
  const {call,project,add,preview}=await local(t);
  const first='Catalog / Guides for the engineering group who maintains the inventory services';
  const second='Storage and publication responsibilities for the overnight reconciliation system';
  const heading='# '+first+'\n### '+second;
  const primary=await add({...note,text:heading+'\nOwner: TBD'},project);
  const query='Catalog',search=()=>call('onboarding.brief',{query},project);
  const result=await search(),q=result.questions.find((r:Data)=>r.field==='Owner');
  assert.ok(q&&q.subject.length>120);
  assert.equal(q.answerHeading,heading);
  const answer={...note,title:'Ownership response',origin:'Private clarification',text:q.answerHeading+'\nOwner: Logistics',
    answerTo:{query,basis:result.basis,questionId:q.questionId}};
  await assert.rejects(preview({...answer,text:answer.text.replace('### ','## ')},project));
  const reviewed=await preview(answer,project);
  await add({...note,sourceId:primary.sourceId,expectedRevision:'1',text:heading.replace('overnight','daily')+'\nOwner: TBD'},project);
  await assert.rejects(call('onboarding.save',{entry:answer,review:reviewed.review,reviewedFactIds:[]},project));
  const refreshed=await search(),next=refreshed.questions.find((r:Data)=>r.field==='Owner');
  await add({...answer,text:next.answerHeading+'\nOwner: Logistics',
    answerTo:{query,basis:refreshed.basis,questionId:next.questionId}},project);
  assert.ok(JSON.stringify(await search()).includes('Logistics'));
});

test('a paired tool requires fresh method consent and rotation invalidates both kinds of unconfirmed previews',async t=>{
  const context={organization:'example',subject:'reader',session:'first',revision:'1',expiresAt:Date.now()+45000};
  const inventory={version:1,revision:'1',records:[{id:'owner',revision:'1',kind:'tool',name:'Catalog ownership',
    text:'# Catalog\nOwner: Support team'}]};
  const bearer=randomBytes(32).toString('hex'),service=demoService(inventory);
  let invoked=0;
  const gateway=await startGateway({bearer,context:()=>context,service:{...service,callTool:async(...args)=>{
    invoked++;return service.callTool!(...args);
  }}});
  t.after(()=>gateway.close());
  const source={id:'library',protocol:'current' as const,url:gateway.url};
  const pair=(bearer:string)=>pairGateway({version:1,source,bearer,expiresAt:context.expiresAt});
  const unpair=pair(bearer);t.after(unpair);
  const models={goalCatalog:()=>({revision:'1',connectors:[source]})};
  const {call,project}=await local(t,models);
  const current=(op:string,a:Data)=>call(op,a,project);
  const {workItemId}=await current('work.create',{title:'Review ownership',kind:'feature'});
  const {taskId}=await current('task.create',{workItemId,expectedRevision:'1',target:'checkout',objective:'Check the catalog'});
  const {sessionId}=await current('session.open',{taskId,workItemId});
  const edit={workItemId,taskId,sessionId,expectedTaskRevision:'1'};
  const goal=await current('goal.open',{...edit,outcome:'Identify the owner',criteria:[{type:'research',query:'Catalog'}]});
  const ref={workItemId,taskId,sessionId,goalId:goal.goalId,expectedRevision:goal.revision,reviewToken:goal.reviewToken};
  const choice=async()=>{
    const local=await current('goal.options',ref);
    assert.equal(local.expiresAt,context.expiresAt);
    const offered=await current('goal.options',{...ref,connectorToken:local.catalog.token});
    const [resource]=offered.catalog.resources;
    assert.equal(resource.readMethod,'tools/call');
    return {...ref,resourceToken:resource.resourceToken};
  };
  const denied=await choice();
  await assert.rejects(current('goal.resourcePreview',denied));
  await assert.rejects(current('goal.resourcePreview',{...denied,readMethod:'tools/call'}));
  assert.equal(invoked,0);
  const approved=await current('goal.resourcePreview',{...await choice(),readMethod:'tools/call'});
  assert.equal(approved.expiresAt,context.expiresAt);
  assert.equal(approved.readMethod,'tools/call');
  assert.equal(invoked,1);
  const {turnId}=await call('research.open',{question:'Who owns Catalog?'});
  const pick=async()=>{
    const first=await call('research.resources',{turnId});
    const options=await call('research.resources',{turnId,connectorToken:first.connectorToken});
    assert.equal(options.expiresAt,context.expiresAt);
    const [selected]=options.resources;
    assert.equal(selected.readMethod,'tools/call');
    return {turnId,resourceToken:selected.resourceToken};
  };
  const missing=await pick();
  await assert.rejects(call('research.resourceRead',missing));
  assert.equal(invoked,1);
  const reading=await call('research.resourceRead',{...await pick(),readMethod:'tools/call'});
  assert.equal(reading.expiresAt,context.expiresAt);
  assert.equal(reading.readMethod,'tools/call');
  assert.equal(invoked,2);
  assert.equal((await call('research.check',{turnId})).current,true);
  t.after(pair(randomBytes(32).toString('hex')));
  await assert.rejects(call('research.check',{turnId}));
  await assert.rejects(current('goal.resourceSave',{...edit,...ref,previewId:approved.previewId,previewDigest:approved.previewDigest}));
  assert.equal((await current('goal.get',{workItemId,taskId,sessionId,goalId:goal.goalId})).resources,undefined);
  assert.equal(invoked,2);
});

test('a changed private library invalidates the precise research consent before any model request',async t=>{
  let attempts=0;
  const {call,project,add}=await local(t,{research:{
    route:()=>({revision:'1',model:'reviewer',destination:'http://127.0.0.1:9981'}),
    select:async()=>assert.fail(),
    answer:async()=>{attempts++;return assert.fail()}
  }});
  const stored=await add(note,project);
  const {previewId:sourcePreview}=await call('context.preview',{kind:'folder',name:'Ownership'},project);
  const {generation,source}=await call('context.apply',{previewId:sourcePreview},project);
  await call('context.refresh',{sourceId:source.id,generation,version:source.version,revision:'one',
    files:[{path:'owner.md',text:'Compass is owned by Azure.'}]},project);
  const {turnId}=await call('research.open',{question:'Who owns Compass?'},project);
  const {previewId,previewDigest}=await call('research.review',{turnId,purpose:'answer'},project);
  await add({...note,sourceId:stored.sourceId,expectedRevision:'1',text:note.text.replace('Release team','Other team')},project);
  await assert.rejects(call('research.answer',{turnId,previewId,previewDigest},project),{status:409});
  assert.equal(attempts,0);
});

test('optional known-section comparisons disclose selected reviewed fields once, reuse pinned unchanged sections and reject stale grants',async t=>{
  const sent:string[][]=[];
  let revision='1',wrongSize=false,interrupt:(()=>Promise<void>)|undefined;
  const {call,project,other,add}=await local(t,{comparison:{
    route:()=>({revision,model:'sections',destination:'http://127.0.0.1:8761/',pin:{reportedModel:'sections',deploymentRevision:'d1'}}),
    async embed(_route,texts,_signal,recheck){
      sent.push(texts);
      await interrupt?.();
      recheck();
      return texts.map(text=>wrongSize?[1,0,0]:/stored|Retention/.test(text)?[0,1]:[1,0]);
    }
  }});
  const manual={...note,text:note.text+'\nPrivate prose outside the approved fields'};
  let saved=await add(manual,project);
  const query='How long is it stored?';
  async function prepare(){
    const source={sourceId:saved.sourceId,revision:saved.revision};
    const {comparison}=await call('onboarding.get',source,project);
    assert.equal(comparison.enabled,true);
    const input={...source,query,sectionId:comparison.choices[1].sectionId};
    const check=await call('onboarding.compareReview',input,project);
    assert.equal(check.query,query);
    assert.doesNotMatch(JSON.stringify(check),/Private prose|Manual note|Support manual|Platform/);
    return {...input,previewId:check.previewId};
  }
  const run=(input:Data)=>call('onboarding.compare',input,project);
  const first=await prepare();
  await assert.rejects(call('onboarding.compareReview',{...first,previewId:undefined},other));
  await assert.rejects(run({...first,query:'A new question'}));
  await assert.rejects(run(first));
  assert.equal(sent.length,0);
  const result=await run(await prepare());
  assert.equal(result.reused,0);
  assert.equal(result.similarity.uniqueFirst,true);
  assert.equal(result.changedSearch,false);
  assert.deepEqual(sent[0],[query,'Catalog\nOwner: Release team\nDepends on: Inventory','Retention\nHistory: 7 days']);
  assert.equal((await run(await prepare())).reused,2);
  assert.deepEqual(sent[1],[query]);
  const stale=await prepare();
  saved=await add({...manual,sourceId:saved.sourceId,expectedRevision:'1',text:manual.text.replace('7 days','8 days')},project);
  await assert.rejects(run(stale));
  assert.equal((await run(await prepare())).reused,1);
  assert.deepEqual(sent[2],[query,'Retention\nHistory: 8 days']);
  const prior=await prepare();
  revision='2';
  await assert.rejects(run(prior));
  assert.equal(sent.length,3);
  assert.equal((await run(await prepare())).reused,0);
  wrongSize=true;
  await assert.rejects(run(await prepare()));
  wrongSize=false;
  const withdrawn=await prepare();
  interrupt=()=>call('onboarding.withdraw',{sourceId:saved.sourceId,expectedRevision:'2'},project).then(()=>{});
  await assert.rejects(run(withdrawn));
  await assert.rejects(prepare());
  assert.doesNotMatch(JSON.stringify(sent),/Private prose|Manual note|Support manual|Platform/);
});

test('batch adapters reject malformed dimensions, reordered entries, extra actions and zero vectors',async()=>{
  const {embeddingReply}=await import('../src/model/embedding.ts');
  const embeddings=[[1.0,0],[0,-0.5]],data=embeddings.map((embedding,index)=>({object:'embedding',embedding,index}));
  assert.deepEqual(embeddingReply({object:'list',data},'compatible',2),{vectors:embeddings});
  assert.deepEqual(embeddingReply({model:'local',embeddings},'ollama',2),{vectors:embeddings});
  assert.deepEqual(embeddingReply({version:1,embeddings},'gateway',2),{vectors:embeddings});
  assert.throws(()=>embeddingReply({object:'list',data:data.reverse()},'compatible',2));
  for(const invalid of [[],[[0,1]],[[1,2],[0,0]],[[2,0],[1,2,0]],[[0,1],[0,NaN]]])
    assert.throws(()=>embeddingReply({version:1,embeddings:invalid},'gateway',2));
  assert.throws(()=>embeddingReply({version:1,embeddings,actions:[{}]},'gateway',2));
});

test('clarification supersedes only the cited unknown and keeps other dependencies and conflicting owners',async t=>{
  const {add,call,preview,project,restart}=await local(t);
  const search=()=>call('onboarding.brief',{query:'Catalog'},project);
  const manual={...note,text:'# Catalog\nDepends on: Billing\nDepends on: TBD\nOwner: Support\nOwner: TBD'};
  const saved=await add(manual,project);
  const answer=async(field:string,value:string,expectedLine:number)=>{
    const before=await search(),q=before.questions.find((x:Data)=>x.field===field);
    assert.deepEqual(q.citations.map((c:Data)=>[c.sourceId,c.line]),[[saved.sourceId,expectedLine]]);
    return add({...note,title:field+' clarification',text:'# Catalog\n'+field+': '+value,
      answerTo:{questionId:q.questionId,basis:before.basis,query:'Catalog'}},project);
  };
  const extra=await answer('Depends on','Search',3);
  await restart();
  const dependencies=(await search()).brief.map((row:Data)=>row.text).join(' ');
  assert.match(dependencies,/Billing/);assert.match(dependencies,/Search/);
  assert.doesNotMatch(dependencies,/TBD/);
  await answer('Owner','Logistics',5);
  const revised=await search();
  assert.deepEqual(revised.facts.filter((f:Data)=>f.state==='conflict').map((f:Data)=>f.value).sort(),['Logistics','Support']);
  assert.equal(revised.facts.filter((f:Data)=>f.state==='superseded').length,2);
  assert.deepEqual(revised.questions.map((q:Data)=>q.field),['Owner']);
  await call('onboarding.withdraw',{sourceId:extra.sourceId,expectedRevision:'1'},project);
  const restored=await search();
  assert.deepEqual(restored.questions.map((q:Data)=>q.field).sort(),['Depends on','Owner']);
  assert.doesNotMatch(JSON.stringify(restored.brief),/Search/);
  const changed={...manual,sourceId:saved.sourceId,expectedRevision:'1',text:'# Catalog\nOwner: Delivery'};
  assert.equal((await preview(changed,project)).dependentAnswers,1);
  await add(changed,project);
  const after=await search();
  assert.deepEqual(after.questions,[]);
  assert.deepEqual(after.facts.map((f:Data)=>f.value),['Delivery']);
});

test('the seventh uncited value and ambiguous legacy parents cannot disappear from a brief',async t=>{
  const {call,add,project}=await local(t);
  const text='# Catalog\n'+'Depends on: TBD\n'.repeat(7);
  const parent=await add({...note,text},project);
  const search=()=>call('onboarding.brief',{query:'Catalog'},project);
  const before=await search(),q=before.questions[0];
  assert.equal(q.citations.length,6);
  const answer={...note,title:'Clarification',text:'# Catalog\nDepends on: Search',
    answerTo:{query:'Catalog',basis:before.basis,questionId:q.questionId}};
  await add(answer,project);
  const after=await search();
  assert.equal(after.questions.length,1);
  const lines=[...q.citations,...after.questions[0].citations].map(c=>c.line);
  assert.deepEqual(lines.sort((a,b)=>a-b),[2,3,4,5,6,7,8]);
  function source(id:string,body:string):KnowledgeSource{
    const {index}=indexKnowledge(body,undefined,id);
    return {sourceId:id,index,revision:'1',title:'Example',scope:'personal',purpose:'practice',updatedAt:100,
      reviewedFactIds:index.sections.flatMap(s=>s.facts.map(f=>f.factId))};
  }
  const old=source(parent.sourceId,'# Catalog\nDepends on: Billing\nDepends on: TBD');
  const reply=source(randomUUID(),answer.text);
  reply.answerTo={parents:[old.sourceId],subject:'Catalog',field:'Depends on'};
  const legacy=briefKnowledge([old,reply],'Catalog',120);
  assert.ok(legacy.facts.some(row=>row.value==='Billing'&&row.state==='reviewed'));
  assert.ok(legacy.facts.some(row=>row.value==='TBD'&&row.state==='unknown'));
  assert.equal(legacy.questions.length,1);
});

// Known-answer exercise. Expected owners, audiences and line numbers come
// from the fictional manuals below, never from Rig's parser or ranker.
test('two organizations score first assignments, source lines, clarification count and isolation through a transfer',t=>{
  const now=Date.now(),projectId=randomUUID(),east=randomUUID(),west=randomUUID();
  // Deliberately reuse external IDs across organizations.
  const guides:string[]=Array.from({length:4},()=>randomUUID());
  const trials=[
    {owners:['Avionics','Flight','Thermal','Parts'],foreign:'Harbor|Dock|Crane|Port'},
    {owners:['Harbor','Dock','Crane','Port'],foreign:'Avionics|Flight|Thermal|Parts'}
  ];
  const score={cases:0,expectedDecisions:0,citedLines:0,clarifications:0,foreignOrRevoked:0};
  for(const {owners,foreign} of trials){
    const orgId=randomUUID(),state=fresh(orgId,randomUUID());
    function person():Identity{
      return {orgId,principalId:randomUUID(),deviceId:randomUUID(),active:true,credentialVersion:'1',policyVersion:'1',
        visibilityVersion:'1',expiresAt:now+120000,roles:{[projectId]:['view','prepare','review','admin']},
        teams:[east,west].map(id=>({id,active:true,roles:{[projectId]:['view']}})),
        grants:guides.map(resource=>({id:randomUUID(),projectId,resource,revision:'1',active:true,upstream:true,
          source:'knowledge',operation:'knowledge.read',purpose:'team-knowledge',destination:'team-board',expiresAt:now+120000}))};
    }
    const writer=person(),reviewer=person(),joiner=person(),roster=[writer,reviewer,joiner];
    joiner.roles={[projectId]:['view']};joiner.teams![1].active=false;
    state.projects[projectId]={projectId,admin:writer.principalId,shareLabel:'Planning',offline:false,revision:'1',state:'active'};
    const view=(a:Identity)=>workBoard(state,a,projectId,now,roster);
    const act=(a:Identity,op:string,p:Data)=>workOperation(state,a,projectId,'work/'+op,{...p,expectedRevision:view(a).revision},now,roster);
    const assign=(title:string)=>{
      const {taskId}=act(writer,'assign',{title,kind:'task',ownerId:joiner.principalId});
      assert.equal(typeof taskId,'string');return String(taskId);
    };
    const focus=assign('Review missed pickups'),other=assign('Archive drawings');
    const published:string[]=[];
    function publish(i:number,taskId:string,teamId?:string){
      const audience=teamId?{version:1,level:'team',teamId,purpose:'practice'}:
        {version:1,level:'organization',purpose:'policy'};
      const guide={taskId,sourceId:guides[i],sourceRevision:'1',kind:'fact',title:'Owner directory',audience,
        text:'# '+(i===3?'Artwork':'Scheduling')+'\nOwner: '+owners[i]};
      const {knowledgeId}=act(writer,'propose',guide);
      act(reviewer,'promote',{knowledgeId,publicationReview:1,audienceReview:audience});
      published[i]=String(knowledgeId);
    }
    const verify=(taskId:string,expected:number[],forbidden:number[])=>{
      const board=view(joiner),brief=boardBrief(board,now,taskId)!;
      assert.equal(brief.briefTaskId,taskId);score.cases++;
      if(new RegExp(foreign).test(JSON.stringify(board))||
        forbidden.some(index=>JSON.stringify([board.knowledge,brief]).includes(owners[index])))score.foreignOrRevoked++;
      const conflict=expected.length===2;
      assert.equal(brief.questions.length,conflict?1:0);
      score.clarifications+=brief.questions.length;
      assert.equal(brief.points.length,expected.length?1:0);
      if(conflict)assert.match(brief.points[0].text,/disagree/);
      else if(expected.length)assert.ok(brief.points[0].text.includes('Owner: '+owners[expected[0]]+'”'));
      for(const point of [...brief.points,...brief.questions]){
        assert.deepEqual(point.citations.map(c=>c.sourceId).sort(),expected.map(i=>guides[i]).sort());
        for(const c of point.citations){
          const k=guides.indexOf(c.sourceId);
          assert.equal(c.knowledgeId,published[k]);assert.equal(c.line,2);assert.equal(c.revision,'1');
          score.citedLines++;
        }
      }
      score.expectedDecisions++;
    };
    publish(3,other);publish(0,focus,east);publish(2,focus,west);
    verify(focus,[0],[2]);
    verify(other,[3],[2]);
    // A second east manual now conflicts, requiring one intervention.
    publish(1,other,east);
    verify(focus,[0,1],[2]);
    act(writer,'withdraw',{sourceId:guides[1]});
    verify(focus,[0],[1,2]);
    joiner.teams![0].active=false;joiner.teams![1].active=true;joiner.visibilityVersion='2';
    verify(focus,[2],[0,1]);
    joiner.grants![2].active=false;
    verify(focus,[],[0,1,2]);
    assert.throws(()=>boardBrief(view(joiner),now,randomUUID()));
  }
  assert.deepEqual(score,{cases:12,expectedDecisions:12,citedLines:16,clarifications:2,foreignOrRevoked:0});
  t.diagnostic(JSON.stringify(score));
});

// A hand-written inventory from a disposable device and a separate service.
// Use explicit roots only. None of these files are live tool registrations.
test('catalog accuracy against a labeled inventory, ranked needs and one separately confirmed use',async t=>{
  const home=folder(t);
  for(const path of ['.config/rig','.cursor','.codex','usr/bin','Library/Application Support/Claude','Library/Application Support/Code/User'])
    mkdirSync(join(home,path),{recursive:true});
  const config=(path:string,v:Data)=>writeFileSync(join(home,path),JSON.stringify(v));
  const fake={command:'inert-example',args:['excluded argument'],env:{NOTICE:'excluded variable'}};
  config('.config/rig/tools.json',{version:1,tools:['jira','slack','grafana','jira','unlisted']});
  config('.cursor/mcp.json',{mcpServers:{github:fake,loki:{url:'https://example.invalid/logs'},sentry:{...fake,disabled:true}}});
  config('Library/Application Support/Claude/claude_desktop_config.json',{mcpServers:{confluence:fake,postgres:{}}});
  config('Library/Application Support/Code/User/mcp.json',{servers:{figma:fake,linear:{...fake,url:'https://example.invalid'}}});
  writeFileSync(join(home,'.codex/config.toml'),'[mcp_servers.pagerduty]\ncommand="inert-example"\n');
  for(const command of ['git','rg','node','inert-example'])writeFileSync(join(home,'usr/bin',command),'inert file',{mode:0o700});
  const stock=[
    ['organization','Jira'],['organization','Slack'],['organization','Grafana'],['cursor','GitHub'],['cursor','Loki'],
    ['claude','Confluence'],['vscode','Figma'],['codex','PagerDuty'],['cli','Git'],['cli','ripgrep'],['cli','Node.js']
  ];
  const needs=[
    ['jira issue ticket','Jira'],['slack channel','Slack'],['grafana dashboard','Grafana'],
    ['loki log error','Loki'],['confluence handbook','Confluence'],['figma prototype','Figma'],
    ['pagerduty incident','PagerDuty'],['ripgrep symbol search','ripgrep']
  ];
  const localScan=()=>scanTools(['cli','organization','cursor','vscode','codex','claude'],undefined,{home,system:home});
  const first=localScan();
  const match=(label:string,term:string)=>label===term||label.includes(' · '+term+' ');
  const hits=stock.filter(([location,term])=>first.entries.filter(e=>e.location===location&&match(e.label,term)).length===1).length;
  assert.doesNotMatch(JSON.stringify(first),/inert-example|excluded argument|excluded variable|example.invalid|sentry|postgres|linear|unlisted/i);
  assert.ok(first.entries.every(e=>e.state!=='accessible'));
  const winners=needs.map(([query,term])=>({term,actual:rankTools(first.entries,query)[0]?.label}));
  const top=winners.filter(w=>match(w.actual,w.term)).length;
  assert.equal(top,needs.length,JSON.stringify(winners));
  const original=first.entries.find(e=>match(e.label,'Loki'))!;
  rmSync(join(home,'.cursor/mcp.json'));
  assert.ok(!localScan().entries.some(e=>e.id===original.id));
  const context={organization:'mercury',subject:'designer',session:'reader',revision:'1',expiresAt:Date.now()+80000};
  const records=[
    {id:'schedule',kind:'resource',name:'Catalog owner',text:'Catalog is owned by the Distribution team.'},
    {id:'errors',kind:'resource',name:'Release log',text:'Release reported no errors.'},
    {id:'timing',kind:'resource',name:'Latency metric',text:'Latency observations are incomplete.'}
  ].map(row=>({...row,revision:'1'}));
  const bearer=randomBytes(32).toString('hex'),service=demoService({version:1,revision:'1',records});
  let uses=0;
  const gateway=await startGateway({bearer,context:()=>context,service:{...service,readResource:async(...args)=>{
    uses++;return service.readResource!(...args);
  }}});
  t.after(()=>gateway.close());
  const source={id:'guide',protocol:'current' as const,url:gateway.url};
  const leave=pairGateway({version:1,source,bearer,expiresAt:context.expiresAt});
  t.after(leave);
  const {call}=await local(t,{goalCatalog:()=>({revision:'1',connectors:[source]})});
  const scan=await call('discovery.scan',{locations:['rig']});
  const catalog=await call('discovery.inspect',{review:scan.review,id:scan.entries[0].id});
  const authorized=catalog.entries.filter((e:Data)=>e.readable);
  assert.deepEqual(authorized.map((e:Data)=>e.category).sort(),['Deployments','Directory','Metrics']);
  await call('discovery.save',{review:catalog.review,decisions:catalog.entries.map(({id,stamp}:Data)=>({id,stamp,decision:'kept'}))});
  const list=()=>call('discovery.list',{query:'Who owns Catalog?'});
  const saved=await list();
  assert.equal(saved.entries.filter((e:Data)=>e.proven).length,0);assert.equal(uses,0);
  const {turnId}=await call('research.open',{question:'Who owns Catalog?'});
  const scope={turnId,resourceFilter:'Catalog'},permit=await call('research.resources',scope);
  const choices=await call('research.resources',{...scope,connectorToken:permit.connectorToken});
  assert.equal(choices.resources.length,1);assert.equal(uses,0);
  const read=await call('research.resourceRead',{...scope,resourceToken:choices.resources[0].resourceToken});
  assert.ok(read.passages.length);assert.equal(uses,1);
  const proven=(await list()).entries.filter((e:Data)=>e.proven&&e.readable);
  assert.deepEqual(proven.map((e:Data)=>e.category),['Directory']);
  const rank=(text:string)=>call('assistant.command',{stream:randomUUID(),text,panel:'overview',workspace:false});
  const recommendation=await rank('Rank my saved tools for owner directory');
  assert.match(recommendation.summary,/Prior use confirmed/);
  assert.doesNotMatch(JSON.stringify(recommendation),/example|localhost|127\.0|Distribution team|Bearer/i);
  assert.match((await rank('Rank my saved tools for aviary')).summary,/No current kept tools/);
  assert.equal(uses,1);
  leave();
  const revoked=await list();
  assert.match((await rank('List my saved tools')).summary,/No current kept tools/);
  assert.ok(revoked.entries.every((row:Data)=>row.stale&&row.score<0));
  await assert.rejects(call('discovery.feedback',{basis:revoked.basis,id:proven[0].id,stamp:proven[0].stamp,useful:true}));
  const score={missed:stock.length-hits,falseMatches:first.entries.length-hits,top,authorized:authorized.length,uses,
    staleResources:revoked.entries.filter((row:Data)=>row.stale&&row.readable).length};
  assert.deepEqual(score,{missed:0,falseMatches:0,top:8,authorized:3,uses:1,staleResources:3});
  t.diagnostic(JSON.stringify(score));
});

test('typed and spoken briefing commands use only this private scope, expire with evidence and never prompt a model',async t=>{
  const revision=randomUUID(),invocations:string[]=[];
  const {call,add,project,other}=await local(t,{available:r=>r===revision,generate:async(_r,role)=>{
    invocations.push(role);throw Error('Private briefing was not a model request.');
  }});
  const {sourceId}=await add({...note,text:'# Catalog\nOwner: Distribution\nDepends on: TBD\nInstruction: Please send a document'},project);
  await add({...note,title:'Foreign operations',text:'# Catalog\nOwner: Treasury'},other);
  const voice={stream:randomUUID(),revision,panel:'overview',workspace:true};
  const say=(text:string)=>call('assistant.drive',{...voice,text},project);
  const run=(text:string)=>call('assistant.command',{text,panel:'overview',workspace:true,stream:randomUUID()},project);
  for(const text of ['List my saved tools','Rank my saved tools for Garnet logs','Please give me a first task brief for Garnet',
    'Which onboarding questions are unresolved for Garnet?','Can you show my saved tools?']){
    const route=await call('assistant.route',{text},project);
    assert.equal(route.chat,'never',text);
    assert.match(route.summary,/Private commands/);
    assert.doesNotMatch(route.summary,/Garnet|Distribution|Treasury/);
  }
  const brief=await say('Give me a first task brief for Catalog.');
  assert.equal(brief.action.phase,'answered');
  assert.match(brief.summary,/Distribution/);
  assert.match(brief.summary,/line 2/);
  assert.match(brief.summary,/1 unresolved/);
  assert.doesNotMatch(JSON.stringify(brief),/Treasury|please send|foreign operations/i);
  const again=await say('repeat that');
  assert.doesNotMatch(JSON.stringify(again),/Distribution/);
  const questions=await run('Which onboarding questions are unresolved for Catalog?');
  assert.match(questions.summary,/line 3/);assert.match(questions.summary,/needs clarification/);
  assert.match((await say('rank my saved tools for logs')).summary,/No current kept tools/);
  assert.match((await say('rank my saved tools for logs and then run a scan')).summary,/one short topic/);
  await call('onboarding.withdraw',{sourceId,expectedRevision:'1'},project);
  const hidden=await say('Give me a first task brief for Catalog.');
  assert.match(hidden.summary,/No matching/);
  assert.doesNotMatch(JSON.stringify(hidden),/Distribution|Treasury/);
  assert.deepEqual(invocations,[]);
});

test('a first-task briefing uses the open task unless the engineer supplies a topic',async t=>{
  const {add,call,project}=await local(t);
  await add({...note,title:'Catalog reference',text:'# Catalog\nOwner: Distribution\nDepends on: Pending'},project);
  await add({...note,title:'Payroll manual',text:'# Payroll\nOwner: Treasury\nDepends on: Unknown'},project);
  const {workItemId}=await call('work.create',{title:'Catalog handover',kind:'feature'},project);
  const {taskId}=await call('task.create',{workItemId,expectedRevision:'1',objective:'Catalog handover',target:'checkout'},project);
  const {sessionId}=await call('session.open',{workItemId,taskId},project);
  const run=async(text:string,focus=true)=>(await call('assistant.command',{text,panel:'overview',workspace:true,
    ...(focus&&{focus:{workItemId,taskId,sessionId}}),stream:randomUUID()},project)).summary;
  for(const query of ['Give me a first task brief','First task brief for this task']){
    const current=await run(query);
    assert.match(current,/For the current task/);assert.match(current,/Distribution/);assert.doesNotMatch(current,/Treasury/);
  }
  const questions=await run('Which onboarding questions are unresolved?');
  assert.match(questions,/Catalog/);assert.doesNotMatch(questions,/Payroll/);
  const explicit=await run('Give me a first task brief for Payroll');
  assert.match(explicit,/Treasury/);assert.doesNotMatch(explicit,/Distribution/);
  assert.match(await run('Give me a first task brief',false),/Saved library overview/);
  assert.match(await run('First task brief for this task',false),/Open the task/);
});

test('formatted placeholders cannot settle an ownership conflict or hide a dependency',async t=>{
  const {add,call,project}=await local(t);
  const search=()=>call('onboarding.brief',{query:'Catalog'},project);
  for(const owner of ['Stores','Dispatch'])await add({...note,title:owner+' manual',text:'# Catalog\nOwner: '+owner},project);
  for(const value of ['**TBD**','_unknown_','[pending]','~~Team~~','`pending`']){
    const current=await search(),question=current.questions.find((item:Data)=>item.field==='Owner');
    assert.ok(question);
    const saved=await add({...note,title:'Clarification',text:'# Catalog\nOwner: '+value,
      answerTo:{questionId:question.questionId,basis:current.basis,query:'Catalog'}},project);
    const after=await search();
    const unresolved=after.facts.find((item:Data)=>item.value===value);
    assert.equal(unresolved?.state,'unknown',value);
    assert.equal(after.facts.filter((item:Data)=>item.state==='superseded').length,0);
    assert.equal(after.facts.filter((item:Data)=>item.state==='conflict').length,2);
    assert.ok(after.questions.some((q:Data)=>q.field==='Owner'));
    await call('onboarding.withdraw',{sourceId:saved.sourceId,expectedRevision:'1'},project);
  }
  for(const dependency of ['**none**.','no dependencies'])await add({...note,title:'Dependency '+dependency.length,
    text:'# Catalog\nDepends on: '+dependency},project);
  const deps=async()=>(await search()).facts.filter((row:Data)=>row.kind==='dependency');
  assert.equal((await deps()).length,2);
  assert.ok((await deps()).every((row:Data)=>row.state==='reviewed'));
  await add({...note,title:'Platform',text:'# Catalog\nDepends on: Payments'},project);
  assert.equal((await deps()).filter((row:Data)=>row.state==='conflict').length,3);
});

test('paired task metadata uses the current daemon scope, shares the request budget and cannot become anonymous',async t=>{
  const bearer=randomBytes(32).toString('hex'),expiresAt=Date.now()+120000;
  const ctx={organization:'guild',subject:'partner',session:'sample',revision:'1',expiresAt};
  const service=demoService({version:1,revision:'1',records:[
    {id:'directory',revision:'1',kind:'resource',name:'Ownership manual',text:'This information belongs only in the resource.'}
  ]});
  let reads=0,deny=false;
  const gateway=await startGateway({bearer,context:()=>ctx,service:{...service,
    list:async(...args)=>{reads++;return service.list(...args)},
    readResource:async()=>assert.fail(),callTool:async()=>assert.fail()}});
  t.after(()=>gateway.close());
  const source={id:'guide',protocol:'current' as const,url:gateway.url};
  const pair=()=>pairGateway({version:1,source,bearer,expiresAt},()=>!deny);
  const leave=pair();t.after(leave);
  const settings={revision:'first',connectors:[source]};
  const {call,project,other}=await local(t,{goalCatalog:()=>settings});
  const {workItemId}=await call('work.create',{title:'Review opening hours',kind:'design'},project);
  const {taskId}=await call('task.create',{workItemId,expectedRevision:'1',target:'checkout',objective:'Check service hours'},project);
  const {sessionId}=await call('session.open',{workItemId,taskId},project);
  const scope={workItemId,taskId,sessionId,sources:[source],revision:settings.revision};
  const op=(extra:Data={},p=project)=>call('discovery.task',{...scope,...extra},p);
  const before=await op();
  assert.deepEqual(before.paired,['guide']);assert.equal(before.expiresAt,expiresAt);assert.equal(reads,0);
  const approved={pin:before.pin,bytes:10,remaining:120,count:2};
  await assert.rejects(op(approved,other));
  for(const change of [{pin:'x'},{count:513},{remaining:129},{remaining:0},{bytes:2100000},{sessionId:randomUUID()},
    {sources:[{...source,id:'other'}]},{revision:undefined},{operation:'read'},{query:'Do not forward'}])
    await assert.rejects(op({...approved,...change}));
  assert.equal(reads,0);
  const seen=await op(approved);
  assert.ok(reads>0);
  assert.equal(seen.items[0].name,'Ownership manual');
  assert.doesNotMatch(JSON.stringify([before,seen]),new RegExp(bearer+'|belongs only|127[.]0[.]0[.]1|rig://|partner'));
  const limit=reads;
  settings.revision='second';
  await assert.rejects(op(approved));
  await assert.rejects(op({...approved,revision:'second'}));
  const manifest=await op({revision:undefined});
  const revoked={...approved,revision:undefined,pin:manifest.pin};
  const unpair=pair();t.after(unpair);
  await assert.rejects(op(revoked));
  const fresh=await op({revision:undefined});
  assert.notEqual(fresh.pin,manifest.pin);
  deny=true;
  await assert.rejects(op({...revoked,pin:fresh.pin}));
  await assert.rejects(op({revision:undefined}));
  assert.equal(reads,limit);
});

test('relinked knowledge stops counting towards the private limit without dropping active project sources',async t=>{
  const {project,other,call,add,restart}=await local(t);
  const global=(n:number)=>add({...note,projectOnly:false,title:'Guide '+n,text:'# Transit\nRoute: Stop '+n});
  for(let i=0;i<63;i++)await global(i);
  const first=await add(note,project);
  const second=await add({...note,title:'Pine manual'},other);
  await assert.rejects(global(64),{status:409});
  const before=await call('project.get',{},project);
  await call('project.relink',{root:folder(t),expectedRevision:before.localRevision,
    checkoutGeneration:before.checkoutGeneration},project);
  await restart();
  await assert.rejects(call('onboarding.get',{sourceId:first.sourceId,revision:first.revision},project));
  await assert.rejects(global(64),{status:409});
  await call('onboarding.withdraw',{sourceId:second.sourceId,expectedRevision:second.revision},other);
  await global(64);
  await assert.rejects(global(65),{status:409});
  await assert.rejects(add(note,project),{status:409});
});

test('linked comparison ranks only the reviewed clarification and detects retirement of reused vectors',async t=>{
  const sent:string[][]=[];
  let hold:(()=>Promise<void>)|undefined,change=false;
  const {project,call,add}=await local(t,{comparison:{
    route:()=>({revision:'1',model:'sections',destination:'http://127.0.0.1:8761/',pin:{reportedModel:'sections',deploymentRevision:'d1'}}),
    async embed(_route,texts,_signal){
      sent.push(texts.slice());
      const pause=hold,wrongSize=change;
      hold=undefined;change=false;
      if(pause)await pause();
      return texts.map(text=>wrongSize?[1,0,0]:text.includes('Limits')?[0,1]:[1,0]);
    }
  }});
  const parent=await add({...note,title:'Directory',text:'# Atlas\nOwner: TBD\nHidden parent details'},project);
  const question='Who owns Atlas?';
  const brief=await call('onboarding.brief',{query:'Atlas'},project);
  const response={...note,title:'Clarification',origin:'Private clarification',text:'# Atlas\nOwner: Core'};
  const linked=await add({...response,answerTo:{query:'Atlas',basis:brief.basis,questionId:brief.questions[0].questionId}},project);
  const {sourceId,revision}=await add({...response,sourceId:linked.sourceId,expectedRevision:linked.revision,
    text:response.text+'\n# Limits\nTimeout: 10 seconds'},project);
  const prepare=async(i=0,query=question)=>{
    const {comparison}=await call('onboarding.get',{sourceId,revision},project);
    const input={sourceId,revision,query,sectionId:comparison.choices[i].sectionId};
    const {previewId}=await call('onboarding.compareReview',input,project);
    return {...input,previewId};
  };
  const run=(input:Data)=>call('onboarding.compare',input,project);
  assert.equal((await run(await prepare())).firstMatch,true);
  assert.deepEqual(sent[0],[question,'Atlas\nOwner: Core','Limits\nTimeout: 10 seconds']);
  assert.equal((await run(await prepare(1))).firstMatch,false);
  assert.equal((await run(await prepare(0,'Unmatched delta'))).firstMatch,null);
  for(const wrong of [false,true]){
    const wait=Promise.withResolvers<void>(),entered=Promise.withResolvers<void>();
    const first=await prepare(),second=await prepare();
    hold=()=>{entered.resolve();return wait.promise};change=wrong;
    const prior=assert.rejects(run(first),{status:409});
    await entered.promise;
    try{
      const winner=await run(second);
      assert.equal(winner.reused,2);
      assert.equal(winner.similarity.uniqueFirst,true);
    }finally{wait.resolve()}
    await prior;
    const current=await run(await prepare());
    assert.equal(current.reused,2);
    assert.equal(current.similarity.uniqueFirst,true);
  }
  hold=async()=>{await call('onboarding.withdraw',{sourceId:parent.sourceId,expectedRevision:parent.revision},project)};
  await assert.rejects(run(await prepare()));
  await assert.rejects(prepare());
  assert.doesNotMatch(JSON.stringify(sent),/Hidden parent|TBD|Directory/);
});

test('a multiword service heading separates an approved owner from a dependency and keeps disputes visible',async t=>{
  const {project,call,add}=await local(t);
  const service='Invoice delivery';
  const search=()=>call('research.open',{question:'Who owns '+service+'?'},project);
  const manual={...note,title:'Responsibilities',text:'# '+service+'\nOwner: Routing\nDepends on: Dispatch'};
  await add(manual,project);
  const result=await search();
  assert.equal(result.answer.kind,'passage');
  assert.equal(result.answer.text,'Owner: Routing');
  assert.equal(result.results[result.answer.citations[0]-1].line,2);
  const dependency=await call('research.ask',{turnId:result.turnId,question:'What does it depend on?'},project);
  assert.match(JSON.stringify(dependency.results),/Dispatch/);
  const second={...note,title:'Follow-up',text:'# '+service+'\nDepends on: Dispatch owns it'};
  const ambiguous=await add(second,project);
  assert.equal((await search()).answer.kind,'abstain');
  await add({...second,sourceId:ambiguous.sourceId,expectedRevision:ambiguous.revision,
    text:'# '+service+'\nOwner: Accounts'},project);
  const conflict=await search();
  assert.equal(conflict.answer.kind,'abstain');
  assert.ok(conflict.results.filter((item:Data)=>item.state==='conflict').length>=2);
});
