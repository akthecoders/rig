// One disposable private daemon and real installed clients. Only the named
// loopback fixtures below can receive the short-lived generated credentials.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {startProviderRelay} from '../src/provider-relay/index.ts';

export async function verifyConnections({home,call,openBrowser,settingsApi,project,reconnect}){
  const base='1'.repeat(40),topic='2'.repeat(40);
  const root=mkdtempSync(join(home,'list-'));
  mkdirSync(join(root,'.git','refs','heads'),{recursive:true});
  writeFileSync(join(root,'.git','HEAD'),'ref: refs/heads/main\n');
  writeFileSync(join(root,'.git','refs','heads','main'),base+'\n');
  writeFileSync(join(root,'list.ts'),'export const maximum = 10;\n');
  const {profileId,projectId}=await project(root);
  const add=async(name,kind)=>{
    const {previewId}=await call('context.preview',{name,kind});
    return (await call('context.apply',{previewId})).source.id;
  };
  const id=await add('List engine','repo');
  let inventory=await call('context.list');
  const original=inventory.sources.find(s=>s.id===id);
  const scan=await call('context.scanPreview',{generation:inventory.generation,sourceId:id,version:original.version});
  assert.deepEqual(scan.files,['list.ts']);
  await call('context.scanApply',{previewId:scan.previewId,files:scan.files});
  const slot=await add('Daylist API','service');
  inventory=await call('context.list');
  const checkoutInstance=inventory.sources.find(s=>s.id===id).checkout.instance;
  const repository='daylist/engine',url='https://api.github.com/repos/'+repository;
  const context={organization:'Sample',subject:'Mika',session:'test',revision:'1',expiresAt:Date.now()+120000};
  let refs=0,upstream=0;
  const host=createServer((req,res)=>{
    if(req.method!=='GET'||req.headers.authorization||!req.url.startsWith('/repos/'+repository)){res.writeHead(403).end();return}
    refs++;
    const name=req.url.endsWith('/main')?'main':'updates',sha=name==='main'?base:topic;
    const record=req.url==='/repos/'+repository?{id:101,owner:{id:88,login:'daylist'},name:'engine',full_name:repository,url,private:false}:
      {ref:'refs/heads/'+name,url:url+'/git/refs/heads/'+name,object:{type:'commit',sha,url:url+'/git/commits/'+sha}};
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(record));
  });
  host.listen(0,'127.0.0.1');await once(host,'listening');
  let relay;
  try{
    const bearer=randomBytes(32).toString('hex');
    relay=await startProviderRelay({context:()=>context,bearer,policy:{version:1,records:[
      {key:'task',provider:'github_issue',project:repository,number:7},
      {key:'spec',provider:'confluence_page',project:'42',tenant:'sample',number:8}],
      feed:{kind:'assignment',instance:'daylist',task:'task',requirement:'spec',assignee:'17'}},
      service:async({provider})=>{
        upstream++;
        return Buffer.from(JSON.stringify(provider==='github_issue'?
          {id:701,number:7,url:url+'/issues/7',repository_url:url,state:'open',assignees:[{id:17}],
            title:'Keep overdue items visible',body:'Show incomplete tasks before completed tasks.',
            created_at:'2026-01-01T04:00:00Z',updated_at:'2026-01-02T12:00:00Z'}:
          {visibility:'public',id:'8',spaceId:'42',title:'Sorting rules',status:'current',createdAt:'2026-01-01T12:00:00Z',
            version:{number:3,createdAt:'2026-01-03T12:00:00Z'},_links:{base:'https://sample.atlassian.net/wiki'},
            body:{atlas_doc_format:{representation:'atlas_doc_format',value:JSON.stringify({type:'doc',version:1,
              content:[{type:'paragraph',content:[{type:'text',text:'Use due date as the second key.'}]}]})}}}));
      }});
    const {origin,key}=await reconnect({version:1,profileId,providers:[{projectId,port:relay.port,bearer,
      expiresAt:context.expiresAt,subscription:relay.subscription}],
      forge:{version:1,context,origin:{port:host.address().port},sources:[
        {projectId,sourceId:id,checkoutGeneration:'1',checkoutInstance,accountId:'88',repoId:'101',repository,
          base:'main',head:'updates',baseCommit:base,headCommit:'3'.repeat(40),headServiceId:slot}]}});
    const {page,errors}=await openBrowser();
    const fit=async(width)=>{
      await page.setViewportSize({width,height:820});
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      assert.ok(!await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open],.ad-body')]
        .some(s=>s.scrollWidth>s.clientWidth+2)));
    };
    await page.goto(origin+'/settings.html#key='+key);
    const review=page.getByRole('button',{name:'Review assigned work for Daylist'});
    await review.click();await page.locator('#intake-review[open]').waitFor();
    assert.match(await page.locator('#intake-review').innerText(),/urn:rig:assignment:daylist/);
    assert.ok(!(await page.content()).includes(bearer));
    await fit(412);await fit(1180);
    await page.locator('#intake-cancel').click();await page.locator('#intake-review').waitFor({state:'hidden'});
    await page.locator('#intake-refresh:enabled').waitFor();
    assert.equal(upstream,0);
    await review.click();await page.locator('#intake-confirm').click();
    await page.locator('#intake-stop').waitFor();
    let assignment;
    for(let i=0;i<60&&!assignment;i++){
      assignment=(await call('inbox.list')).items.find(item=>item.reference?.startsWith('TASK-'));
      if(!assignment)await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.ok(assignment);assert.equal(upstream,3);
    await page.locator('#intake-stop').click();await review.waitFor();
    const summary=await settingsApi('intake',{action:'status'});
    assert.equal(summary.feed.running,false);
    assert.equal(summary.feed.processed,1);
    const {workItemId,taskId}=assignment;
    const {sessionId}=await call('session.open',{workItemId,taskId});
    await page.goto(origin+'/#key='+key);
    await page.locator('[data-act=workspace]').first().waitFor();
    await page.goto(origin+'/#workspace/'+[projectId,workItemId,taskId,sessionId].join('/')+'?tab=plan');
    await page.locator('[data-act=adaptive-context]:visible').first().click();
    const act=key=>page.locator('[data-ad-action="'+key+'"]:visible').first();
    const visible=page.locator('[data-pairing-ids]');
    const sourceName=page.locator('[data-ad-form="source-preview"] [name=name]');
    await act('source-add').click();await sourceName.fill('Review only');
    await act('pairing-show').click();await visible.waitFor({timeout:5000});
    const reference=await visible.innerText();
    for(const expected of [profileId,projectId,workItemId,taskId,sessionId,id,slot,checkoutInstance])
      assert.ok(reference.includes(expected),'Missing selected pairing identifier');
    for(const hidden of [bearer,root,'contextId','list.ts'])assert.ok(!reference.includes(hidden));
    await fit(412);await fit(1180);
    await act('pairing-hide').click();await visible.waitFor({state:'detached'});
    assert.equal(await sourceName.inputValue(),'Review only');
    await act('pairing-show').click();await visible.waitFor();
    await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    await visible.waitFor({state:'detached'});assert.equal(refs,0);assert.equal(upstream,3);
    if(!await act('pairing-show').count())await page.locator('[data-act=adaptive-context]:visible').first().click();
    if(await sourceName.count())await sourceName.fill('');
    console.log('Private pairing · Only selected IDs. Form survived hide, blur removed IDs, no provider read.');
    const panel=page.locator('[data-forge-review]');
    const consent=async()=>{
      assert.match(await panel.locator('[data-forge-count]').innerText(),/Up to 6 GETs/);
      const paths=await panel.locator('[data-forge-get]').allTextContents();
      assert.equal(paths.length,3);
      assert.equal(new Set(paths).size,3);
      assert.ok(paths.every(s=>s.includes('GET http://127.0.0.1:')));
      assert.ok((await panel.textContent()).includes(slot));
      assert.ok(!(await panel.textContent()).includes(bearer));
    };
    await act('forge-review').click();await act('forge-read').waitFor();
    await consent();
    await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    await panel.waitFor({state:'hidden'});
    await page.locator('[data-act=adaptive-context]:visible').first().click();
    await act('forge-review').waitFor();
    assert.equal(await panel.count(),0);
    await act('forge-review').click();await act('forge-read').waitFor();
    assert.equal(refs,0);
    await fit(420);await fit(1180);
    await act('forge-read').click();await act('forge-apply').waitFor();
    assert.equal(refs,6);
    await consent();
    const change=await panel.locator('[data-forge-change]').innerText();
    assert.ok(change.includes(slot)&&change.includes(topic)&&change.includes('Unrecorded'));
    await fit(420);await fit(1180);
    await act('forge-apply').click();
    await page.getByText(/Updated 1 service reference/).waitFor();
    assert.equal(refs,12);
    const saved=await call('context.list');
    assert.equal(saved.sources.find(s=>s.id===slot).remote.commit,topic);
    assert.deepEqual(errors,[]);
    console.log('Installed connections · Cancelled review made zero calls. One paired assignment imported and one selected reference updated.');
  }finally{await relay?.close();host.closeAllConnections();host.close()}
}
