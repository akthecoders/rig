import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';

// Isolated, deterministic model. Inspect its inputs, including the boundary
// between questions with and without a checkpoint.
export async function verifyFocusedQuestions({scope,projectId,origin,key,call,openBrowser,localCodeRoute}){
  const messages=[];
  const provider=createServer(async(req,res)=>{
    if(req.url!=='/v1/chat/completions'||req.method!=='POST')return res.writeHead(404).end();
    const parts=[];
    for await(const part of req)parts.push(part);
    messages.push(JSON.parse(Buffer.concat(parts).toString()).messages);
    const content='Fixture answer '+messages.length;
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  try{
    await localCodeRoute({kind:'compatible',url:'http://127.0.0.1:'+provider.address().port+'/v1',model:'writer',reviewer:'reader'});
    const {workItemId,taskId,sessionId}=scope;
    const {checkpointRevision:baseRevision}=await call('work.get',scope);
    const save=await call('work.saveDraft',{...scope,baseRevision,expectedRevision:'0',patch:{nextStep:'Private checkpoint for sandpipers'}});
    await call('work.save',{...scope,expectedRevision:baseRevision,draftId:save.draftId,draftRevision:save.revision});
    const {page,errors}=await openBrowser();
    let checks=0;
    page.on('request',request=>{
      if(request.url()===origin+'/api/workspace'&&request.postDataJSON().op==='assistant.focus')checks++;
    });
    await page.goto(origin+'/#key='+key);
    await page.locator('[data-act=workspace]').first().waitFor();
    await page.goto(origin+'/#workspace/'+[projectId,workItemId,taskId,sessionId].join('/')+'?tab=checkpoint');
    await page.locator('[data-act=ask-side]').first().click();
    await page.locator('#attach').check();
    const ask=async(text,id)=>{
      await page.locator('#query').fill(text);
      await page.locator('[data-act=send]').first().click();
      await page.locator('.bubble.assistant').filter({hasText:'Fixture answer '+id}).waitFor();
    };
    await ask('How do I design a retry loop?',1);
    await ask('What about a time budget?',2);
    assert.equal(checks,4);
    assert.match(JSON.stringify(messages[0]),/Private checkpoint for sandpipers/);
    assert.match(JSON.stringify(messages[1]),/Fixture answer 1/);
    await page.locator('#attach').uncheck();
    await ask('What is a bloom filter?',3);
    assert.equal(checks,4);
    assert.equal(messages.length,3);
    assert.doesNotMatch(JSON.stringify(messages[2]),/sandpipers|Fixture answer|retry loop|time budget|Clear completed/);
    assert.doesNotMatch(JSON.stringify(messages),/sessionId|workItemId|turnId|fileId/);
    assert.deepEqual(errors,[]);
    console.log('Chrome · verified the selected task twice per attached question, retained same-scope context and excluded it after detach.');
  }finally{
    provider.closeAllConnections();
    await new Promise(resolve=>provider.close(resolve));
  }
}
