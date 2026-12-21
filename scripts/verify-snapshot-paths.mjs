import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';

// Source strings stay inside the disposable profile. The portable patch is
// inspected as text only, without receiving any checkout or execution access.
export async function verifyPaths({assignment,call,project,origin,key,openBrowser,env}){
  const {scope,edit}=await assignment();
  const files=[];
  for(const [name,kind] of [['workspace/api/src/filter.js','source'],['workspace/api/test/filter.js','test']]){
    const {fileId}=await call('file.import',{...scope,name,kind,text:'const keepPinned=false;\n'});
    const {baseDigest}=await call('file.open',{...scope,fileId});
    await call('file.saveDraft',{...edit,fileId,baseDigest,expectedRevision:'0',text:'const keepPinned=true;\n'});
    files.push(fileId);
  }
  const fields={repository:'daylist/api',base:'main',head:'keep-pinned',summary:'Preserve pinned tasks',
    checks:'Check pinned and completed tasks',title:'Keep pinned tasks',body:'Do not clear pinned tasks.',rollback:'Restore the previous filter.'};
  const prepared=async()=>(await call('delivery.list',scope)).items;
  const {page,errors}=await openBrowser();
  await page.goto(origin+'/#key='+key);
  await page.locator('[data-act=workspace]').first().waitFor();
  const route=origin+'/#workspace/'+[project(),scope.workItemId,scope.taskId,scope.sessionId].join('/')+'?tab=plan';
  await page.goto(route);
  const act=name=>page.locator('[data-ad-action="'+name+'"]').first().click();
  const form=page.locator('[data-ad-form=delivery-save]');
  const field=name=>form.locator('[name="'+name+'"]');
  const picker=field('snapshotRoot');
  async function choose(){
    await page.locator('[data-act=adaptive-delivery]').first().click();
    await act('delivery-new');
    const box=id=>form.locator('[name=fileIds][value="'+id+'"]');
    await box(files[0]).check();
    await picker.selectOption('workspace/api/src');
    await box(files[1]).check();
    assert.equal(await picker.evaluate(el=>el.checkValidity()),false);
    assert.match(await form.locator('[data-delivery-paths]').innerText(),/Choose paths again/);
    await picker.selectOption('workspace/api');
    for(const path of ['src/filter.js','test/filter.js'])
      assert.ok((await form.locator('[data-delivery-paths]').innerText()).includes('workspace/api/'+path+' → '+path));
    for(const [name,value] of Object.entries(fields))await field(name).fill(value);
  }
  async function submit(){
    const response=page.waitForResponse(r=>r.url()===origin+'/api/workspace'&&r.request().postDataJSON()?.op==='delivery.prepare');
    await form.locator('[type=submit]').click();
    return response;
  }
  await choose();
  const {baseDigest}=await call('file.open',{...scope,fileId:files[1]});
  await call('file.saveDraft',{...edit,fileId:files[1],baseDigest,expectedRevision:'1',text:'const expectPinned=true;\n'});
  const stale=await submit();
  assert.equal(stale.status(),400);
  assert.match(await stale.text(),/A selected draft changed/);
  await form.locator('select[name=snapshotRoot]:enabled').waitFor();
  assert.equal(await field('body').inputValue(),fields.body);
  assert.equal(await picker.inputValue(),'workspace/api');
  assert.deepEqual(await prepared(),[]);
  await page.goto('about:blank');
  await page.goto(origin+'/#key='+key);
  await page.locator('[data-act=workspace]').first().waitFor();
  await page.goto(route);
  await choose();
  const listing=(await call('file.list',scope)).deliveryDraftPins;
  const response=await submit();
  assert.ok(response.ok());
  const request=response.request().postDataJSON().input;
  assert.equal(request.snapshotRoot,'workspace/api');
  assert.deepEqual(request.draftPins,request.fileIds.map(id=>listing.files.find(pin=>pin.fileId===id)));
  const mapping=page.locator('[data-delivery-mapping]').first();
  await mapping.waitFor();
  assert.match(await mapping.innerText(),/workspace\/api\/test\/filter\.js → test\/filter\.js/);
  await act('delivery-review-open');
  const endpoint=origin+'/api/workspace';
  let reviews=0,reads=0;
  const interrupt=async route=>{
    const op=route.request().postDataJSON()?.op;
    if(op==='delivery.review')reviews++;
    if(op==='delivery.get'&&reviews&&++reads===1){
      const response=await route.fetch();
      const fresh=await response.json();
      assert.ok(fresh.proof.proofId);
      fresh.proof.proofId=crypto.randomUUID();
      return route.fulfill({response,json:fresh});
    }
    return route.continue();
  };
  await page.route(endpoint,interrupt);
  await act('delivery-review');
  const receipt=page.locator('[data-review-receipt]');
  await receipt.getByText(/Private review recorded/).waitFor();
  assert.equal(reviews,1);assert.equal(reads,1);
  assert.equal(await page.locator('[data-operator-reference],[data-ad-action=delivery-patch-forward]').count(),0);
  await act('delivery-refresh');
  await page.locator('[data-ad-action=delivery-patch-forward]').waitFor();
  assert.equal(reviews,1);assert.equal(reads,2);
  await page.unroute(endpoint,interrupt);
  await act('delivery-patch-forward');
  const panel=page.locator('[data-patch-panel]');
  await panel.getByText(/SHA-256/).waitFor();
  assert.doesNotMatch(await panel.locator('pre').first().innerText(),/workspace\/api\//);
  assert.match(await panel.locator('pre').first().innerText(),/diff --git a\/src\/filter\.js b\/src\/filter\.js/);
  assert.equal(await page.locator('[data-ad-action^=delivery-git-],[data-ad-action=delivery-compare-files]').count(),0);
  assert.equal((await prepared()).length,1);
  assert.deepEqual(errors,[]);

  const studio=spawn('./rig',['studio'],{env,cwd:new URL('../',import.meta.url),timeout:15000});
  let out='';
  studio.stdout.on('data',chunk=>{out+=chunk});studio.stderr.resume();
  const plan='/adaptive delivery.prepare '+JSON.stringify({snapshotRoot:'workspace/api',fileIds:files,repository:fields.repository,
    base:fields.base,head:fields.head,plan:{summary:fields.summary,checks:[fields.checks],risks:[]},
    critique:{findings:[],openQuestions:[]},pr:{title:fields.title,body:fields.body,rollback:fields.rollback}});
  const confirm='/adaptive delivery.prepare confirm';
  const stopped=once(studio,'exit');
  studio.stdin.end(['/work','/work 1','/proposal-files',plan,'/focus on',confirm,'/focus off','/proposal-files',plan,confirm,confirm,'/quit',''].join('\n'));
  const [status]=await stopped;
  assert.equal(status,0);
  assert.equal(out.match(/Review repository paths for/g)?.length,2);
  assert.equal(out.match(/review a fresh path mapping/g)?.length,2);
  assert.ok(out.includes('"workspace/api/src/filter.js" → "src/filter.js"'));
  const all=await prepared();
  assert.equal(all.length,2);
  for(const {deliveryId} of all){
    const {bundle}=await call('delivery.get',{...scope,deliveryId});
    assert.equal(bundle.snapshotRoot,'workspace/api');
    assert.deepEqual(bundle.files.map(f=>f.name),['src/filter.js','test/filter.js']);
  }
  console.log('Web and Studio preserved explicit repository paths, blocked a replaced draft and retired interrupted or reused confirmations. No checkout or execution.');
}
