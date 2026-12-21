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
  const docs='/rig/v1/confluence/example/spaces/42/pages/317';
  const owner='Sable owns Redwood on weekdays.';
  let limited=false,playing=false,waiting=()=>{},cancelled=()=>{};
  const bridge=createServer((req,res)=>{
    assert.equal(req.method,'GET');
    assert.ok([docs,'/repos/grove/daylist/issues/7'].includes(req.url));
    assert.equal(req.headers.cookie,undefined);
    assert.equal(req.headers.authorization,undefined);
    assert.doesNotMatch(JSON.stringify(req.headers),/Redwood|Sable/);
    hits.push(req.url);
    if(limited)return res.writeHead(429,{'Retry-After':'120'}).end('untrusted retry details');
    if(req.url===docs){
      const value=JSON.stringify({type:'doc',version:1,content:[{type:'paragraph',content:[{type:'text',text:owner}]}]});
      return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({
        version:1,tenant:'example',visibility:'public',page:{id:'317',spaceId:'42',status:'current',title:'Redwood',
          createdAt:'2026-01-01T12:00:00Z',version:{number:3,createdAt:'2026-01-03T12:00:00Z'},
          body:{atlas_doc_format:{representation:'atlas_doc_format',value}},_links:{base:'https://example.atlassian.net/wiki'}}
      }));
    }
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
    await page.locator('#add-direct').click();
    const documentField=key=>page.locator('[data-direct="1"][data-field="'+key+'"]');
    await documentField('provider').selectOption('confluence_page');
    for(const [field,value] of Object.entries({id:'runbooks',port:String(port),project:'42',tenant:'example'}))
      await documentField(field).fill(value);
    const counts=page.locator('#source-counts');
    const connector=(n,name)=>page.locator('[data-connector="'+n+'"][data-field="'+name+'"]');
    await page.locator('#add-connector').click();
    await page.locator('#add-connector').click();
    await page.locator('[data-remove-connector="0"]').click();
    await connector(0,'id').fill('handbook');
    assert.match(await page.locator('#connector-fields .row-head h3').innerText(),/handbook/);
    assert.match(await page.locator('[data-remove-connector="0"]').getAttribute('aria-label'),/handbook/);
    assert.match(await counts.innerText(),/3 added/);
    await page.locator('#save').click();
    const changes=page.locator('#consent-summary .source-changes li');
    await changes.first().waitFor();
    assert.equal(await changes.count(),3);
    assert.match((await changes.allTextContents()).join(' '),/Added.*handbook/);
    await page.locator('#consent button[value=cancel]').click();
    assert.match(await counts.innerText(),/3 added/);
    await page.locator('[data-remove-connector="0"]').last().click();
    await page.locator('#save').click();
    assert.match(await page.locator('#consent-summary').innerText(),/runbooks.*example/);
    assert.match(await page.locator('#consent-summary').innerText(),/tickets.*grove\/daylist/);
    const saved=page.waitForResponse(r=>r.url()===origin+'/api/configure');
    await page.locator('#consent button[value=save]').click();
    assert.equal((await saved).status(),200);
    await page.locator('[data-close-state=clean]').waitFor();
    assert.equal(hits.length,0);
    assert.equal(await counts.textContent(),'');
    await page.locator('[data-remove-direct="0"]').click();
    await page.locator('[data-direct="0"][data-field=id]').fill('manuals');
    assert.match(await page.locator('[data-remove-direct="0"]').getAttribute('aria-label'),/manuals/);
    assert.match(await counts.innerText(),/1 changed, 1 removed/);
    await page.locator('#save').click();await changes.first().waitFor();
    const compared=(await changes.allTextContents()).join(' ');
    assert.match(compared,/Changed.*From.*runbooks.*To.*manuals/);
    assert.match(compared,/Removed.*tickets/);
    await page.locator('#consent button[value=cancel]').click();
    assert.match(await counts.innerText(),/1 changed, 1 removed/);
    page.once('dialog',dialog=>dialog.accept());
    await page.goto(origin+'/#key='+key);
    await page.locator('[data-act=workspace]').first().waitFor();
    await page.locator('[data-act=adaptive-research]').first().click();
    const action=verb=>page.locator('[data-ad-action="research-direct-'+verb+'"]');
    const ask=page.locator('[data-ad-form="research-ask"]');
    await ask.locator('[name=question]').fill('Who owns Redwood?');
    await ask.locator('[type=submit]').click();
    const form=page.locator('[data-ad-form=research-direct-review]');
    const preview=page.locator('[data-research-direct]');
    const source=form.locator('[name=recordSource]');
    const fields=name=>form.locator('[name='+name+']');
    let reviews=0;
    page.on('request',request=>{
      if(request.url()===origin+'/api/workspace'&&request.postDataJSON().op==='research.directReview')reviews++;
    });
    await source.selectOption('tickets');await fields('number').fill('7');
    await fields('provider').selectOption('jira_issue');
    for(const name of ['recordSource','port','number','project','tenant'])assert.equal(await fields(name).inputValue(),'',name);
    for(const [name,value] of Object.entries({port:String(port),number:'7',project:'abc',tenant:'example'}))
      await fields(name).fill(value);
    await form.locator('[type=submit]').click();
    await form.locator('[name=project][aria-invalid=true]:focus').waitFor();
    assert.match(await page.locator('.ad-banner').innerText(),/Jira project key/);
    assert.equal(reviews,0);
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
    assert.equal(await source.inputValue(),'tickets');
    assert.deepEqual(hits,[]);
    await action('read').click();
    const excerpt=preview.locator('pre').filter({hasText:body});
    await excerpt.waitFor();
    assert.equal(await source.inputValue(),'tickets');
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
    await form.locator('[name=recordSource]').selectOption('runbooks');
    assert.equal(await form.locator('[name=provider]').inputValue(),'confluence_page');
    assert.equal(await form.locator('[name=tenant]').inputValue(),'example');
    assert.equal(await form.locator('[name=project]').inputValue(),'42');
    await form.locator('[name=number]').fill('317');
    await form.locator('[type=submit]').click();
    await action('read').waitFor();
    assert.ok((await preview.innerText()).includes(docs));
    assert.equal(hits.length,2);
    await action('read').click();
    await preview.locator('pre').filter({hasText:owner}).waitFor();
    assert.match(await preview.innerText(),/page version 3/);
    await action('dismiss').click();
    await preview.waitFor({state:'detached'});
    assert.equal(hits.at(-1),docs);
    assert.deepEqual(errors,[]);
    const child=spawn('./rig',['studio'],{env,timeout:16000,cwd:new URL('../',import.meta.url)});
    const request='/research direct use tickets 7';
    let text='';
    child.stdout.on('data',part=>text+=part);child.stderr.resume();
    child.stdin.end(['/research Who owns Redwood?',request,'/research dismiss','/research direct confirm',request,
      '/research direct confirm','/research direct confirm','/research direct use runbooks 317','/research direct confirm','/quit',''].join('\n'));
    const [status]=await once(child,'close');
    assert.equal(status,0);
    assert.equal(hits.length,5);
    assert.equal(hits.at(-1),docs);
    assert.ok(text.includes(body)&&text.includes(owner));
    assert.match(text,/reported version 3/);
    assert.match(text,/Reported state · closed/);
    assert.match(text,/Confirmation must be the next command/);
    assert.doesNotMatch(text,/Not requested|No answer/);
    limited=true;
    await check(true);
    const paused=page.waitForResponse(r=>r.url()===origin+'/api/workspace'&&r.request().postDataJSON().op==='research.directRead');
    await action('read').click();
    const response=await paused;
    assert.equal(response.status(),429);
    assert.equal((await response.json()).code,'CONNECTOR_RATE_LIMIT');
    await page.getByText(/Wait at least 1[12][0-9] seconds/).first().waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(),/untrusted retry details/);
    assert.equal(await action('read').count(),0);
    assert.equal(hits.length,6);
    assert.deepEqual(errors,[]);
    console.log('Browser and Studio · issue and page reads, bound selections, duplicate denied, cancellation and 429 guidance. No query or credentials sent.');
  }finally{bridge.closeAllConnections();bridge.close()}
}
