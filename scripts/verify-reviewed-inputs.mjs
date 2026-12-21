// A deterministic provider double and a fresh, private installation. Only
// the chosen synthetic source, review text and stage note can be sent.
import {createServer} from 'node:http';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';

export async function verifyInputs({assignment,origin,key,project,openBrowser,call,env,localCodeRoute}){
  const {scope,documentId,fileIds}=await assignment();
  const doc={...scope,documentId},paper=await call('document.get',doc);
  const name='scope-value.ts',original='export const limit = 4;\n';
  const {fileId}=await call('file.import',{...scope,name,text:original,kind:'source'});
  const passage=paper.blocks.find(b=>b.type==='paragraph'&&b.text.trim()&&b.text.length<=500);
  assert.ok(passage);
  const comment='Use a shorter sentence.';
  const {threadId}=await call('thread.create',{...doc,expectedRevision:paper.revision,expectedThreadRevision:'0',
    anchor:{blockId:passage.id,from:0,to:Array.from(passage.text).length,quote:passage.text},message:comment});
  const sent=[];
  const provider=createServer(async(req,res)=>{
    const parts=[];for await(const p of req)parts.push(p);
    const payload=JSON.parse(Buffer.concat(parts).toString());
    assert.equal(req.url,'/v1/chat/completions');
    sent.push(payload);
    const content=payload.model==='writer'?'\u0060\u0060\u0060ts\nexport const limit = 5;\n\u0060\u0060\u0060':
      JSON.stringify(payload).includes(comment)?'Keep the selected list unchanged.':'Check an unchanged list in a second window.';
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  try{
    await localCodeRoute({kind:'compatible',model:'writer',reviewer:'reader',url:'http://127.0.0.1:'+provider.address().port+'/v1'});
    const {page,errors}=await openBrowser();
    const observed=[];
    page.on('request',req=>{
      if(req.url()===origin+'/api/workspace'){
        const {op,input}=req.postDataJSON();
        if(op==='assistant.reviewSource')observed.push(input.selection.kind);
      }
    });
    page.on('dialog',async dialog=>dialog.type()==='confirm'?dialog.accept():dialog.dismiss());
    await page.setViewportSize({width:1280,height:850});
    await page.goto(origin+'/#key='+key);
    await page.locator('[data-act=workspace]').first().waitFor();
    const {workItemId,taskId,sessionId}=scope;
    const link=origin+'/#workspace/'+[project(),workItemId,taskId,sessionId].join('/')+'?tab=';
    const file=name=>page.locator('[data-file-act="'+name+'"]').first().click();
    await page.goto(link+'files');
    await page.locator('[data-file-id="'+fileId+'"]').first().click();
    await file('model-start');
    await page.locator('[data-model-instruction]').fill('Increase the limit by one.');
    await page.locator('[data-file-paired]').check();
    await file('model-review');
    assert.equal(sent.length,0);
    await file('model-send');
    await page.locator('[data-file-review]').waitFor();
    assert.match(await page.locator('[data-file-model]').innerText(),/limit = 5/);
    assert.equal(sent.length,2);
    await file('model-critique');await file('model-check');
    await page.locator('[data-file-model]').getByText(/Chat review ·/).waitFor();
    assert.equal(sent.length,3);
    // An unavailable destination cannot silently reuse the previous
    // recipient or leave a stale proposal on screen.
    const statusUrl=origin+'/api/provider-status';
    let refused=0;
    const refuse=route=>{refused++;return route.fulfill({status:503,json:{error:'Review service unavailable.'}})};
    await page.route(statusUrl,refuse);
    await file('model-revise');
    await page.locator('[data-file-act="model-start"]').first().waitFor();
    assert.equal(await page.locator('[data-file-review]').count(),0);
    assert.equal(refused,1);
    const initialStatus=page.waitForResponse(response=>response.url()===statusUrl&&response.status()===503);
    await file('model-start');await initialStatus;
    await page.locator('[data-file-act="model-start"]:enabled').first().waitFor();
    assert.equal(await page.locator('[data-model-instruction]').count(),0);
    assert.equal(refused,2);
    await page.unroute(statusUrl,refuse);
    assert.equal(sent.length,3);
    await file('model-start');
    await page.locator('[data-model-instruction]').waitFor();
    await file('model-cancel');
    assert.equal((await call('file.open',{...scope,fileId})).text,original);

    await page.goto(link+'docs');
    await page.locator('[data-act=doc]').filter({hasText:paper.title}).first().click();
    await page.locator('[data-act=rewrite]').first().click();
    const replacement=page.locator('textarea[name=replacement]');
    await replacement.waitFor();
    assert.equal(await replacement.inputValue(),'Keep the selected list unchanged.');
    await page.keyboard.press('Escape');
    assert.equal(sent.length,4);
    assert.equal((await call('thread.get',{...doc,threadId})).pendingSuggestionId,undefined);

    const prior=await call('journey.get',scope);
    const {files}=await call('file.list',scope);
    if(!prior.stages.length&&!files.some(f=>f.kind==='ticket'))
      await call('file.import',{...scope,name:'requirements.md',kind:'ticket',text:'Only clear the current list.'});
    await page.goto(link+'plan');
    await page.locator('[data-act=journey]').first().click();
    if(!prior.stages.length)await page.locator('[data-action=start]').first().click();
    const sample=page.locator('[data-action=sample]').first(),accept=page.locator('[data-action=accept]').first();
    await sample.or(accept).first().waitFor();
    if(!await sample.isVisible())await accept.click();
    await page.locator('[data-action=sample]').first().click();
    await page.locator('[data-input=sample]').fill('Confirm scope preservation.');
    await page.locator('[data-action=run-sample]').click();
    await page.getByText('Check an unchanged list in a second window.',{exact:true}).first().waitFor();
    assert.deepEqual(observed,['file','file','thread','journey']);
    assert.equal(sent.length,5);
    assert.deepEqual(errors,[]);
    assert.equal((await call('document.get',doc)).revision,paper.revision);

    const terminal=spawn('./rig',['studio'],{env,cwd:new URL('../',import.meta.url),timeout:15000});
    let rendered='';
    terminal.stdout.on('data',chunk=>rendered+=chunk);
    terminal.stderr.resume();
    terminal.stdin.end(['open Daylist tasks','/work 1','/docs','/doc 1','/thread 1','/draft-ai','/draft-ai confirm','/quit',''].join('\n'));
    const [status]=await once(terminal,'close');
    assert.equal(status,0);
    assert.match(rendered,/Keep the selected list unchanged/);
    assert.equal(sent.length,6);
    const another=await call('session.open',{workItemId,taskId});
    const otherDoc={...doc,sessionId:another.sessionId};
    assert.equal((await call('document.get',otherDoc)).sourcesCurrent,false);
    await page.goto(origin+'/#workspace/'+[project(),workItemId,taskId,another.sessionId].join('/')+'?tab=docs');
    await page.locator('[data-act=doc]').filter({hasText:paper.title}).first().click();
    await page.getByText(/original session and check/).first().waitFor();
    assert.equal(await page.locator('[data-act=rewrite]').count(),0);
    assert.equal(sent.length,6);
    assert.equal((await call('thread.get',{...doc,threadId})).threadRevision,'1');
    for(const payload of sent){
      const raw=JSON.stringify(payload);
      for(const value of [name,documentId,threadId,fileId,...fileIds,workItemId,taskId,sessionId,'reviewId','sourceReview','draftRevision'])
        assert.ok(!raw.includes(value));
    }
    console.log('Reviewed inputs · Chrome paired code, critique, document and stage plus Studio discussion. Six scoped sends, no private handles, implicit edits or saved suggestions.');
  }finally{
    provider.closeAllConnections();provider.close();
  }
}
