import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {demoService,startGateway} from '../src/gateway/index.ts';

export async function fixtureGateway(){
  const bearer=randomBytes(32).toString('hex'),expiresAt=Date.now()+180000;
  const service=demoService({version:1,revision:'1',records:[
    {id:'retention',revision:'1',kind:'resource',name:'Retention policy',text:'Archive each month.'},
    {id:'ownership',revision:'1',kind:'tool',name:'List ownership',text:'The lists group owns the service.'}
  ]});
  const {url,close}=await startGateway({bearer,context:()=>({organization:'sample',subject:'member',session:'demo',revision:'1',expiresAt}),service});
  return {pairing:{version:1,source:{id:'daylist',protocol:'current',url},bearer,expiresAt},close};
}

// Exercise the installed web surface with an empty disposable profile. Only
// the saved Rig configuration is inspected. No real app, CLI or account scan.
export async function verifyOnboarding({assignment,call,project,origin,key,openBrowser,settingsApi,source}){
  const {page,errors}=await openBrowser();
  const k=id=>page.locator('[data-knowledge="'+id+'"]').first();
  const d=id=>page.locator('[data-discovery-act="'+id+'"]').first();
  const field=name=>page.locator('.knowledgeDialog [name="'+name+'"]').first();
  const submit=()=>page.locator('.knowledgeDialog form button[type=submit]').last().click();
  const fit=async(width=1280,height=800)=>{
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const overflow=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open],.kn-body')]
      .some(el=>el.scrollWidth>el.clientWidth+2));
    assert.equal(overflow,false,'Knowledge dialog should fit the viewport.');
  };
  await page.goto(origin+'/#key='+key);
  await page.locator('[data-act=onboard]').first().click();
  await field('title').waitFor();
  await fit(390,780);await fit();
  await k('later').click();
  assert.equal((await call('project.list')).projects.length,0);
  const {scope}=await assignment();
  await page.reload();
  await page.locator('[data-act=workspace]').first().waitFor();
  await page.goto(origin+'/#workspace/'+[project(),scope.workItemId,scope.taskId,scope.sessionId].join('/')+'?tab=plan');
  await page.locator('[data-act=adaptive-playbooks]').first().waitFor();
  await page.locator('[data-act=settings]').first().click();
  await page.locator('#sheet [data-act=onboard]').click();
  assert.equal(await field('projectOnly').isChecked(),true);
  await page.locator('.knowledgeDialog input[type=file]').setInputFiles({name:'daylist.md',mimeType:'text/markdown',
    buffer:Buffer.from('# Clear completed tasks\nOwner: TBD\nDepends on: Lists\n\n# Rules\nPinned tasks: Keep in all lists')});
  await page.waitForFunction(()=>document.querySelector('#kn-text')?.value.startsWith('# Clear')&&
    !document.querySelector('.kn-body').inert);
  await field('title').fill('Daylist engineering notes');
  await field('scope').selectOption('team');await field('group').fill('Lists');
  assert.equal(await field('group').inputValue(),'Lists');
  assert.equal(await field('title').inputValue(),'Daylist engineering notes');
  await submit();
  await field('fact').waitFor();
  assert.equal(await page.locator('.knowledgeDialog [name=fact]:checked').count(),0);
  await fit(412,760);await fit();
  await page.locator('.knowledgeDialog [name=fact]').nth(1).check();
  await page.locator('.knowledgeDialog [name=fact]').nth(2).check();
  await submit();await k('next').click();
  await field('topic').fill('Clear completed tasks');
  await page.locator('.knowledgeDialog form[data-form=find] button[type=submit]').click();
  await k('answer').waitFor();await fit(710,740);await fit();
  await k('skip').click();
  await k('answer').waitFor({state:'hidden'});
  if(await k('prioritize').count())assert.ok(await k('prioritize').isDisabled());
  await k('skip').click();
  await k('answer').waitFor();
  if(await k('prioritize').count())assert.ok(await k('prioritize').isEnabled());
  await k('answer').click();
  await field('value').fill('List reliability');
  await submit();await field('fact').check();await submit();
  await k('next').click();
  await page.locator('.knowledgeDialog').getByText(/List reliability/).first().waitFor();
  await k('citation').click();
  await page.locator('.knowledgeDialog .kn-ref section').first().waitFor();
  await k('playbook').click();await field('reviewed').check();await submit();
  await page.locator('.knowledgeDialog').getByText(/template saved|saved.*template/i).first().waitFor();
  const saved=await call('playbook.list',scope);
  assert.equal(saved.templates.length,1);assert.equal(saved.run,null);
  const observations=[];
  const gateway=createServer(async(req,res)=>{
    let raw='';
    for await(const chunk of req)raw+=chunk;
    const request=JSON.parse(raw);
    observations.push(request);
    const embeddings=request.input.texts.map(text=>text.includes('Lists')?[0,1]:[1,0]);
    res.writeHead(200,{'content-type':'application/json','Rig-Deployment-Revision':'v1'})
      .end(JSON.stringify({version:1,model:'review',embeddings}));
  });
  gateway.listen(0,'127.0.0.1');
  await once(gateway,'listening');
  const original=await settingsApi('settings');
  try{
    const config=structuredClone(original.config);
    config.providers.push({id:'study',kind:'gateway',label:'Comparison',url:'http://127.0.0.1:'+gateway.address().port+'/'});
    config.routes.embed={provider:'study',model:'review',pin:{reportedModel:'review',deploymentRevision:'v1'}};
    await settingsApi('configure',{revision:original.revision,config,active:['study'],tokens:{}});
    await k('library').click();
    await page.locator('.kn-card').filter({hasText:'Daylist engineering notes'}).locator('[data-knowledge=inspect]').click();
    await page.getByText('Compare search on this source',{exact:true}).click();
    const form=page.locator('form[data-form=compare]');
    await form.locator('[name=question]').fill('Where are pinned tasks shown?');
    await form.locator('[name=expected]').selectOption('1');
    await form.locator('button[type=submit]').click();
    await k('measure').waitFor();
    await fit(406,750);await fit();
    assert.equal(observations.length,0);
    await k('measure').click();
    await page.getByText('How the expected section ranked',{exact:true}).waitFor();
    await fit();
    assert.deepEqual(observations,[{version:1,task:'embed',model:'review',input:{
      texts:['Where are pinned tasks shown?','Clear completed tasks\nDepends on: Lists','Rules\nPinned tasks: Keep in all lists']}}]);
    await k('back').click();
    await k('withdraw').waitFor();
  }finally{
    gateway.closeAllConnections();
    await new Promise(done=>gateway.close(done));
    const {revision}=await settingsApi('settings');
    await settingsApi('configure',{revision,config:original.config,active:original.active,tokens:{}});
  }
  await k('library').click();await k('tools').click();
  await d('locations').click();
  await page.locator('[data-discovery-location=rig]').check();
  assert.deepEqual(await page.locator('[data-discovery-location]:checked').evaluateAll(rows=>rows.map(row=>row.dataset.discoveryLocation)),['rig']);
  await fit(375,768);await fit();await d('scan').click();
  await page.locator('.discoveryDialog').getByText('No tools found').waitFor();
  await d('close').click();
  await page.locator('[data-act=settings]').first().click();
  await page.locator('#sheet [data-act=adaptive-research]').click();
  const ask=page.locator('[data-ad-form="research-ask"]');
  const chooser=ask.locator('[name=projectScope]');
  await chooser.selectOption('project');
  const question=ask.locator('[name=question]');
  await question.fill('Who owns Clear completed tasks?');
  const observed=page.waitForResponse(r=>r.url()===origin+'/api/workspace'&&r.request().postDataJSON().op==='research.open');
  await ask.locator('[type=submit]').click();
  const answer=await (await observed).json();
  const cited=answer.results.find(hit=>hit.tier==='knowledge'&&hit.excerpt.includes('List reliability'));
  assert.ok(cited&&cited.revision==='1'&&cited.line>0);
  assert.equal(answer.answer.kind,'passage');
  assert.equal(answer.answer.text,'Owner: List reliability');
  assert.equal(answer.results[answer.answer.citations[0]-1],cited);
  assert.ok(!answer.canAnswer&&!answer.canReview);
  const card=page.locator('article.ad-card').filter({hasText:'List reliability'}).first();
  await card.waitFor();
  await fit(408,780);
  const optional=page.locator('[data-manual-source]');
  const advanced=optional.locator('[data-ad-form=research-direct-review]');
  assert.equal(await optional.count(),1);
  assert.ok(await card.evaluate(e=>!!(e.compareDocumentPosition(document.querySelector('[data-manual-source]'))&Node.DOCUMENT_POSITION_FOLLOWING)));
  assert.equal(await advanced.isVisible(),false);
  const more=optional.locator('summary');
  await more.click();
  await advanced.locator('[name=port]').fill('9090');
  await more.click();
  assert.equal(await advanced.isVisible(),false);
  await more.click();
  assert.equal(await advanced.locator('[name=port]').inputValue(),'9090');
  await more.click();
  await card.scrollIntoViewIfNeeded();
  await fit();
  await question.fill('Keep my unsent follow-up');
  const library=await call('onboarding.list',{});
  const manual=library.sources.find(s=>s.title==='Daylist engineering notes');
  await call('onboarding.withdraw',{sourceId:manual.sourceId,expectedRevision:manual.revision});
  await card.waitFor({state:'detached',timeout:8000});
  assert.equal(await question.inputValue(),'Keep my unsent follow-up');
  const {config,revision}=await settingsApi('settings');
  config.connectors=[source];await settingsApi('configure',{config,revision,tokens:{},active:[]});
  await page.goto(origin+'/settings.html#key='+key);
  await page.locator('#tool-catalog').click();await d('locations').click();
  await page.locator('[data-discovery-location=rig]').check();await d('scan').click();
  await page.locator('.discoveryDialog summary').first().click();await d('inspect').click();
  await page.waitForFunction(()=>document.querySelectorAll('[data-discovery-id]').length>=3);
  await d('keep').click();
  await d('close').click();
  await d('discard-choices').waitFor();
  await d('cancel-decision').click();
  await page.locator('[data-discovery-act=ignore]').nth(1).click();
  await fit(440,820);await fit();
  await d('summary').click();await d('save').click();
  await d('feedback').click();
  await page.locator('.discoveryDialog').getByText('Useful (1)',{exact:true}).waitFor();
  await d('forget').click();
  await d('confirm-forget').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.discoveryDialog').getByText('Useful (1)',{exact:true}).waitFor();
  await d('forget').click();
  await d('confirm-forget').click();
  await page.locator('.discoveryDialog').getByText('Entry forgotten.',{exact:true}).waitFor();
  await d('close').click();
  assert.deepEqual(errors,[]);
  console.log('Installed web · skippable setup, project manual, review, linked clarification, citation, inactive playbook, explicit comparison, conversational evidence withdrawal, private discovery and inline confirmation.');
}
