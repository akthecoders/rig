import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {spawn} from 'node:child_process';

// Controlled local relay only. Exercise the installed clients without MCP or
// a configured model, and ensure a reviewed relay receives only its fixed path.
export async function verifyDirectRecords({env,origin,key,openBrowser}){
  const hits=[];
  const repository='https://api.github.com/repos/grove/daylist';
  const body='Redwood is owned by Sable.';
  let playing=false,waiting=()=>{},cancelled=()=>{};
  const bridge=createServer((req,res)=>{
    assert.equal(req.method,'GET');
    assert.equal(req.url,'/repos/grove/daylist/issues/7');
    assert.equal(req.headers.cookie,undefined);
    assert.equal(req.headers.authorization,undefined);
    assert.doesNotMatch(JSON.stringify(req.headers),/Redwood|Sable/);
    hits.push(req.url);
    if(playing){waiting();res.on('close',cancelled);return}
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({id:41,number:7,
      url:repository+'/issues/7',repository_url:repository,title:'Maintainers',state:'closed',updated_at:'2026-01-01T10:20:00Z',
      author:'Not requested',body,comments:[{body:'No answer from this comment.'}]}));
  });
  bridge.listen(0,'127.0.0.1');
  await once(bridge,'listening');
  const {port}=bridge.address();
  const deadline=ms=>AbortSignal.timeout(ms);
  try{
    const {page,errors}=await openBrowser();
    await page.goto(origin+'/settings.html#key='+key);
    await page.locator('#add-direct').click();
    for(const [key,value] of Object.entries({id:'tickets',port:String(port),project:'grove/daylist'}))
      await page.locator('[data-direct="0"][data-field="'+key+'"]').fill(value);
    await page.locator('#save').click();
    assert.match(await page.locator('#consent-summary').innerText(),/tickets.*grove\/daylist/);
    const saved=page.waitForResponse(r=>r.url()===origin+'/api/configure');
    await page.locator('#consent button[value=save]').click();
    assert.equal((await saved).status(),200);
    await page.locator('[data-close-state=clean]').waitFor();
    assert.equal(hits.length,0);
    await page.goto(origin+'/#key='+key);
    await page.locator('[data-act=workspace]').first().waitFor();
    await page.locator('[data-act=adaptive-research]').first().click();
    const action=verb=>page.locator('[data-ad-action="research-direct-'+verb+'"]');
    const ask=page.locator('[data-ad-form="research-ask"]');
    await ask.locator('[name=question]').fill('Who owns Redwood?');
    await ask.locator('[type=submit]').click();
    const form=page.locator('[data-ad-form=research-direct-review]');
    const preview=page.locator('[data-research-direct]');
    const check=async(savedSource=false)=>{
      if(savedSource){
        await form.locator('[name=recordSource]').selectOption('tickets');
        assert.equal(await form.locator('[name=port]').inputValue(),String(port));
        assert.equal(await form.locator('[name=project]').inputValue(),'grove/daylist');
        assert.equal(await form.locator('[name=number]').inputValue(),'');
        await form.locator('[name=number]').fill('7');
      }else{
        await form.locator('[name=provider]').selectOption('github_issue');
        for(const [field,value] of Object.entries({port:String(port),project:'grove/daylist',number:'7'}))
          await form.locator('[name='+field+']').fill(value);
      }
      const pending=page.waitForResponse(r=>r.url()===origin+'/api/workspace'&&r.request().postDataJSON().op==='research.directReview');
      await form.locator('[type=submit]').click();
      const review=await pending;
      assert.ok(review.ok());
      const approval=await review.json();
      await action('read').waitFor();
      assert.ok((await preview.innerText()).includes(approval.endpoint));
      assert.ok(!(await form.innerHTML()).includes(approval.directToken));
    };
    await check();
    await form.locator('[name=number]').fill('8');
    await preview.waitFor({state:'detached'});
    await check(true);
    assert.deepEqual(hits,[]);
    await action('read').click();
    const excerpt=preview.locator('pre').filter({hasText:body});
    await excerpt.waitFor();
    assert.match(await preview.innerText(),/Reported state · closed/);
    assert.equal(hits.length,1);
    assert.doesNotMatch(await preview.innerText(),/Not requested|No answer/);
    await action('dismiss').click();
    await preview.waitFor({state:'detached'});
    await check();
    const incoming=new Promise(r=>waiting=r),done=new Promise(r=>cancelled=r);
    playing=true;
    const timeout=()=>once(deadline(3000),'abort').then(()=>assert.fail('The cancelled relay was left open.'));
    await action('read').click();
    await Promise.race([incoming,timeout()]);
    await action('cancel').click();
    await Promise.race([done,timeout()]);
    playing=false;
    await preview.waitFor({state:'detached'});
    assert.equal(hits.length,2);
    assert.deepEqual(errors,[]);
    const child=spawn('./rig',['studio'],{env,timeout:16000,cwd:new URL('../',import.meta.url)});
    const request='/research direct use tickets 7';
    let text='';
    child.stdout.on('data',part=>text+=part);child.stderr.resume();
    child.stdin.end(['/research Who owns Redwood?',request,'/research dismiss','/research direct confirm',request,
      '/research direct confirm','/research direct confirm','/quit',''].join('\n'));
    const [status]=await once(child,'close');
    assert.equal(status,0);
    assert.equal(hits.length,3);
    assert.ok(text.includes(body));
    assert.match(text,/Reported state · closed/);
    assert.match(text,/Confirmation must be the next command/);
    assert.doesNotMatch(text,/Not requested|No answer/);
    console.log('Browser and Studio · saved sources, manual selection, exact direct read, changed target and duplicate denied, stalled request cancelled, no query or credentials sent.');
  }finally{bridge.closeAllConnections();bridge.close()}
}
