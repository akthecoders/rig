import assert from 'node:assert/strict';
import {test} from 'node:test';
import {once} from 'node:events';
import {createServer,request} from 'node:http';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import type {Data} from '../src/contracts.ts';

// Exercise actual daemon handoffs. Only the two fixed loopback responses are
// simulated. The caller never supplies a provider token from the environment.
test('a checkpoint and a source fragment stay bound across delayed model handoffs',{timeout:30000},async t=>{
  const ledger:Data[]=[];
  let wording:string|undefined;
  let entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const provider=createServer(async(req,res)=>{
    const bytes:Buffer[]=[];
    for await(const part of req)bytes.push(part);
    const body=JSON.parse(Buffer.concat(bytes).toString('utf8'));
    ledger.push(body);
    if(wording!==undefined){
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({text:wording}));return;
    }
    if(body.model==='first'){
      entered.resolve();
      await release.promise;
      res.writeHead(503).end();return;
    }
    const text=body.model!=='writer'?'Reviewed.':body.input.text.includes('limit = 3')
      ?'\u0060\u0060\u0060python\nlimit = 4\n\u0060\u0060\u0060'
      :JSON.stringify({edits:[{slot:1,text:'quota=2\n'}]});
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({text}));
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  const addr=provider.address();assert.ok(addr&&typeof addr!=='string');
  const dir=mkdtempSync(join(tmpdir(),'rig-bound-')),socketPath=join(dir,'local.sock');
  const child=spawn(process.execPath,[fileURLToPath(new URL('../src/daemon.ts',import.meta.url))],
    {cwd:dir,stdio:'ignore',env:{HARNESS_HOME:dir,PATH:process.env.PATH,HOME:dir}});
  t.after(async()=>{
    release.resolve();provider.closeAllConnections();provider.close();
    if(child.exitCode===null&&child.signalCode===null){
      const done=once(child,'exit');
      const timer=setTimeout(()=>child.kill('SIGKILL'),3000);
      child.kill('SIGTERM');
      try{await done}finally{clearTimeout(timer)}
    }
    rmSync(dir,{recursive:true,force:true});
  });
  for(let i=0;i<200&&!existsSync(socketPath)&&child.exitCode===null;i++)await delay(20);
  assert.ok(existsSync(socketPath));
  function post(route:string,input:Data={},revision?:string){
    const body=JSON.stringify(input);
    return new Promise<Data>((resolve,reject)=>{
      const req=request({socketPath,method:'POST',path:'/v2/'+route,signal:AbortSignal.timeout(7000),agent:false,
        headers:{'content-type':'application/json','content-length':Buffer.byteLength(body),...(revision&&{'x-rig-revision':revision})}},res=>{
        let raw='';
        res.setEncoding('utf8').on('data',chunk=>raw+=chunk);
        res.on('error',reject);
        res.on('end',()=>{
          if(res.statusCode!==200)return reject(Error('Rejected '+res.statusCode+' '+(input.operation??route)));
          try{resolve(JSON.parse(raw))}catch{reject(Error('Invalid response'))}
        });
      });
      req.on('error',reject);req.end(body);
    });
  }
  const rpc=async(operation:string,input:Data={},projectId?:string)=>{
    const value=await post('rpc',{operation,version:2,requestId:randomUUID(),input,projectId});
    if(!value.ok)throw Error('Rejected '+operation);
    return value.result;
  };
  const {contextId}=await rpc('project.list');
  const {id}=await rpc('project.add',{contextId,name:'Delivery',root:mkdtempSync(join(dir,'delivery-'))});
  const call=(op:string,fields:Data)=>rpc(op,{contextId,...fields},id);
  const {workItemId}=await call('work.create',{title:'Investigate batch sizing',kind:'feature'});
  const {taskId}=await call('task.create',{workItemId,expectedRevision:'1',target:'checkout',objective:'Explain queue pressure'});
  const {sessionId}=await call('session.open',{workItemId,taskId});
  const focus={workItemId,taskId,sessionId};
  const {config,revision}=await post('voice/settings');
  const gateway={id:'lab',url:'http://127.0.0.1:'+addr.port+'/lab',label:'Test provider',kind:'gateway'};
  await post('voice/configure',{revision,config:{...config,providers:[gateway],routes:{...config.routes,
    chat:{provider:'lab',model:'first'},code:{provider:'lab',model:'writer'}},fallbacks:{chat:{provider:'lab',model:'second'}}},
    active:['lab'],tokens:{lab:'synthetic'}});
  const {revision:routeRevision}=await post('voice/status');
  const text='How do I design a retry loop?';
  const question=async(checkpointRevision:string)=>{
    const result=await call('assistant.route',{focus:{...focus,projectId:id},surface:'web',text});
    assert.equal(result.chat,'question');
    assert.equal(result.status,'unavailable');
    return {text,history:[],context:'',checkpoint:{contextId,turnId:result.turnId,checkpointRevision}};
  };
  const ask=(body:Data)=>post('voice/ask',body,routeRevision);
  const first=await question('0');
  const inspect=(q:Data,selection=focus)=>call('assistant.focus',{...selection,turnId:q.checkpoint.turnId});
  const proof=await inspect(first);
  assert.deepEqual(Object.keys(proof).sort(),['checkpointRevision','project','sessionId','taskId','taskRevision','version','workItemId']);
  assert.equal(proof.sessionId,sessionId);
  assert.equal(proof.project.id,id);
  assert.equal(proof.checkpointRevision,'0');
  assert.doesNotMatch(JSON.stringify(proof),/pressure|batch sizing|Delivery/);
  const sibling=await call('session.open',{workItemId,taskId});
  await assert.rejects(inspect(first,{...focus,sessionId:sibling.sessionId}));
  assert.deepEqual(await inspect(first),proof);
  const draft=await call('work.saveDraft',{...focus,expectedRevision:'0',baseRevision:'0',patch:{nextStep:'Collect five samples'}});
  assert.deepEqual(await inspect(first),proof);
  const pending=assert.rejects(ask(first),/Rejected/);
  await Promise.race([entered.promise,delay(2500,undefined,{ref:false})]);
  assert.equal(ledger.length,1);
  assert.match(ledger[0].input.system,/Explain queue pressure/);
  assert.doesNotMatch(JSON.stringify(ledger),/Collect five samples|sessionId|checkpointRevision|turnId/);
  await call('work.save',{...focus,expectedRevision:'0',draftId:draft.draftId,draftRevision:draft.revision});
  await assert.rejects(inspect(first));
  release.resolve();
  await pending;
  assert.equal(ledger.length,1);
  await assert.rejects(ask(first),/Rejected/);
  const stable=await question('1');
  await assert.rejects(ask({...stable,context:'other context'}),/Rejected/);
  await assert.rejects(ask({...stable,text:'other question'}),/Rejected/);
  assert.equal(ledger.length,1);
  const answer=await ask(stable);
  assert.equal(answer.usedFallback,true);
  assert.equal(answer.model,'second');
  assert.equal((await inspect(stable)).checkpointRevision,'1');
  assert.deepEqual(ledger.map(row=>row.model),['first','first','second']);
  assert.match(ledger[2].input.system,/Collect five samples/);
  await assert.rejects(ask(stable),/Rejected/);
  assert.equal(ledger.length,3);
  const before='privateLabel='+'a'.repeat(7000)+'\r\nquota=1\r\nquota=1\r\nlast=private';
  const {fileId}=await call('file.import',{...focus,name:'unit/limits.py',kind:'source',text:before});
  const key={...focus,expectedTaskRevision:'1',fileIds:[fileId],instruction:'Set the limit to two.'};
  const choose=(line:number)=>({version:1,ranges:[{fileId,startLine:line,endLine:line}]});
  assert.equal((await call('delivery.changeOpen',key)).modelRequest,undefined);
  const selected={...key,focus:choose(3)};
  const {basis,modelRequest,sendKey}=await call('delivery.changeOpen',{...selected,routeRevision});
  assert.equal(modelRequest.format,'regions-v1');
  assert.deepEqual(JSON.parse(modelRequest.context).targets,[{slot:1,kind:'source',language:'python',text:'quota=1\r\n'}]);
  const send={...selected,basis,routeRevision,sendKey};
  await assert.rejects(call('delivery.changeSuggest',{...send,focus:choose(2)}));
  assert.equal(ledger.length,3);
  const preview=await call('delivery.changeSuggest',send);
  assert.equal(ledger.length,4);
  assert.equal(ledger.at(-1)!.model,'writer');
  assert.doesNotMatch(JSON.stringify(ledger.at(-1)),/privateLabel|last=private|limits\.py|startLine|fileId/);
  assert.match(ledger.at(-1)!.input.text,/python/);
  assert.deepEqual(preview.focus,choose(3));
  assert.equal(preview.files[0].text,before.replace('quota=1\r\nlast','quota=2\r\nlast'));
  assert.equal((await call('file.open',{...focus,fileId})).text,before);
  await assert.rejects(call('delivery.changeSuggest',send));
  const save={...selected,basis,previewDigest:preview.previewDigest,edits:[{fileId,text:preview.files[0].text}]};
  await assert.rejects(call('delivery.changeSave',{...save,edits:[{fileId,text:preview.files[0].text+'!'}]}));
  assert.equal((await call('delivery.changeSave',save)).status,'saved');
  assert.equal((await call('file.open',{...focus,fileId})).text,preview.files[0].text);
  assert.equal(ledger.length,4);

  const reviewSource=(route:string,selection:Data,request:Data)=>call('assistant.reviewSource',
    {...focus,route,routeRevision,selection,request});
  const importFile=async(name:string,kind:string,text:string)=>{
    const {fileId}=await call('file.import',{...focus,name,kind,text});
    return call('file.open',{...focus,fileId});
  };
  const pin=({fileId,revision,draftRevision,baseDigest}:Data)=>({fileId,revision,draftRevision,baseDigest});
  const target=await importFile('core/quota.py','source','limit = 3\n');
  const ref=await importFile('spec/quota_test.py','test','assert limit < 5\n');
  const files={kind:'file',expectedTaskRevision:'1',target:pin(target),references:[pin(ref)]};
  const fields={text:'Raise the limit.',revision:routeRevision,context:target.text,references:[{kind:ref.kind,text:ref.text}]};
  await assert.rejects(reviewSource('code',files,{...fields,context:before.slice(-15)}));
  await assert.rejects(reviewSource('code',files,{...fields,references:[]}));
  const grant=await reviewSource('code',files,fields);
  const sendCode=(sourceReview:Data,body:Data=fields)=>post('voice/code',{...body,sourceReview},routeRevision);
  await assert.rejects(sendCode(grant,{...fields,text:'Different'}));
  assert.equal(ledger.length,4);
  const fresh=await reviewSource('code',files,fields);
  assert.equal((await sendCode(fresh)).text,'limit = 4\n');
  await assert.rejects(sendCode(fresh));
  assert.equal(ledger.length,5);
  assert.doesNotMatch(JSON.stringify(ledger.at(-1)),/quota\.py|quota_test|fileId|draftRevision|reviewId|contextId/);
  const pair={...fields,pairVersion:1};
  const checked=await sendCode(await reviewSource('code',files,pair),pair);
  assert.equal(checked.review.usedFallback,true);
  assert.equal(checked.review.model,'second');
  assert.equal(checked.text,'limit = 4\n');
  assert.equal((await call('file.open',{...focus,fileId:target.fileId})).text,target.text);

  // A pair of normal-sized files can overflow the compact comparison.
  // Only the larger connected contract can carry it, using its own exact grant.
  const candidate='limit = 4\n'+'# Keep the comparison private.\n'.repeat(204);
  const extended={text:'Review both files.',revision:routeRevision,context:target.text,critique:{version:2,candidate}};
  const priorCount=ledger.length;
  await assert.rejects(reviewSource('code',files,{...extended,critique:{version:1,candidate}}));
  await assert.rejects(reviewSource('code',files,{...extended,critique:{version:3,candidate}}));
  await assert.rejects(reviewSource('code',files,{...extended,critique:{version:2,candidate:'x'.repeat(12001)}}));
  await assert.rejects(reviewSource('code',files,{...extended,critique:{version:2,candidate:'\t'.repeat(12000)}}));
  await assert.rejects(post('voice/code',extended,routeRevision));
  assert.equal(ledger.length,priorCount);
  const compact={...extended,critique:{version:1,candidate:'🌱'.repeat(3500)}};
  assert.equal((await sendCode(await reviewSource('code',files,compact),compact)).kind,'candidate_review');
  await assert.rejects(reviewSource('code',files,{...extended,critique:{version:2,candidate:'🌱'.repeat(6001)}}));
  const biggerGrant=await reviewSource('code',files,extended);
  const accepted=await sendCode(biggerGrant,extended);
  assert.equal(accepted.kind,'candidate_review');
  assert.equal(JSON.parse(ledger.at(-1)!.input.text).candidate,candidate);
  await assert.rejects(sendCode(biggerGrant,extended));
  assert.equal((await call('file.open',{...focus,fileId:target.fileId})).text,target.text);

  const arm=()=>{
    entered=Promise.withResolvers<void>();release=Promise.withResolvers<void>();
  };
  const wait=()=>Promise.race([entered.promise,delay(4000,undefined,{ref:false}).then(()=>{throw Error('No provider request')})]);
  arm();
  const crit={text:'Review the limit.',revision:routeRevision,context:target.text,critique:{version:1,candidate:checked.text}};
  const oldPin=await reviewSource('code',files,fields);
  const staleReview=assert.rejects(sendCode(await reviewSource('code',files,crit),crit));
  await wait();
  const beforeEdit=ledger.length;
  await call('file.saveDraft',{...focus,expectedTaskRevision:'1',fileId:ref.fileId,baseDigest:ref.baseDigest,
    expectedRevision:ref.draftRevision,text:'assert limit < 4\n'});
  release.resolve();
  await staleReview;
  await assert.rejects(sendCode(oldPin));
  assert.equal(ledger.length,beforeEdit);

  const title='Capacity planning',passage='Use a bounded retry budget.';
  const {documentId}=await call('document.create',{...focus,title,expectedRevision:'0'});
  const doc={...focus,documentId};
  const saved=await call('document.saveDraft',{...doc,title,baseRevision:'1',expectedRevision:'0',
    blocks:[{type:'paragraph',text:passage},{type:'code',text:passage}]});
  await call('document.save',{...doc,expectedRevision:'1',draftId:saved.draftId,draftRevision:saved.revision});
  const {blocks}=await call('document.get',doc);
  const review='Please simplify the sentence.';
  const {threadId}=await call('thread.create',{...doc,expectedRevision:'2',expectedThreadRevision:'0',message:review,
    anchor:{blockId:blocks[0].id,from:0,to:passage.length,quote:passage}});
  const selection={kind:'thread',documentId,threadId,expectedRevision:'2',expectedThreadRevision:'1'};
  const requestText={passage,review};
  const rewrite=(input:Data)=>post('voice/rewrite',input,routeRevision);
  await assert.rejects(rewrite(requestText));
  await assert.rejects(reviewSource('rewrite',selection,{...requestText,review:'different'}));
  arm();
  const updating=assert.rejects(rewrite({...requestText,sourceReview:await reviewSource('rewrite',selection,requestText)}));
  await wait();
  const message='Also preserve the meaning.';
  await call('thread.reply',{...doc,threadId,expectedRevision:'2',expectedThreadRevision:'1',message});
  release.resolve();await updating;
  assert.equal(ledger.length,beforeEdit+1);
  const latest={...selection,expectedThreadRevision:'2'};
  await assert.rejects(reviewSource('rewrite',latest,requestText));
  const updated={passage,review:review+'\n'+message};
  const sourceReview=await reviewSource('rewrite',latest,updated);
  const rewritten=await rewrite({...updated,sourceReview});
  assert.equal(rewritten.usedFallback,true);
  assert.equal(rewritten.model,'second');
  assert.equal(rewritten.text,'Reviewed.');
  await assert.rejects(rewrite({...updated,sourceReview}));
  assert.doesNotMatch(JSON.stringify(ledger.at(-1)),/documentId|reviewId|contextId|threadId|Capacity planning/);
  const start=ledger.length;
  wording='Limit retry attempts.\r\nStop when the deadline expires.';
  const wrapped=await rewrite({...updated,sourceReview:await reviewSource('rewrite',latest,updated)});
  assert.equal(wrapped.text,'Limit retry attempts. Stop when the deadline expires.');
  assert.match(ledger.at(-1)!.input.system,/one line of at most 1500/);
  assert.doesNotMatch(JSON.stringify(ledger.at(-1)),/blockId|threadId|paragraph/);
  const codeThread=await call('thread.create',{...doc,expectedRevision:'2',expectedThreadRevision:'0',message:review,
    anchor:{blockId:blocks[1].id,from:0,to:passage.length,quote:passage}});
  const codeSelection={...selection,threadId:codeThread.threadId};
  const codeReview=await reviewSource('rewrite',codeSelection,requestText);
  await assert.rejects(rewrite({...requestText,sourceReview:codeReview}),/Rejected 422/);
  await assert.rejects(rewrite({...requestText,sourceReview:codeReview}),/Rejected 400/);
  // A response that cannot be represented inline gets a bounded error,
  // never the text, a fallback send, a retry or a new suggestion.
  wording='One possibility.\n\nA competing design.';
  const viaPipe=spawn(process.execPath,[fileURLToPath(new URL('../src/cli.ts',import.meta.url)),'voice','rewrite',routeRevision],
    {cwd:dir,env:{HARNESS_HOME:dir,PATH:process.env.PATH,HOME:dir}});
  const exit=once(viaPipe,'close');
  let out='',err='';
  viaPipe.stdout.on('data',part=>out+=part);
  viaPipe.stderr.on('data',part=>err+=part);
  viaPipe.stdin.end(JSON.stringify({...updated,sourceReview:await reviewSource('rewrite',latest,updated)}));
  assert.equal((await exit)[0],65);
  assert.equal(out,'');assert.match(err,/one usable line/);assert.doesNotMatch(err,/competing|possibility/);
  assert.equal(ledger.length,start+3);
  assert.ok(ledger.slice(start).every(row=>row.model==='first'));
  assert.equal((await call('thread.get',{...doc,threadId})).pendingSuggestionId,undefined);
  assert.equal((await call('document.get',doc)).revision,'2');
});
