// Same pipe and origin boundary as the desktop settings window. Launch it
// only in the disposable installer home supplied by verify-todo.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {basename} from 'node:path';

export async function verifySettingsWindow({env,openBrowser}){
  assert.match(basename(env.HOME),/^rig-todo-/);
  const child=spawn(process.execPath,['src/cli.ts','settings','--pipe'],{cwd:new URL('../',import.meta.url),
    env,stdio:'pipe',timeout:45000});
  const closed=once(child,'close');
  try{
    const stream=createInterface({input:child.stdout});
    const line=await stream[Symbol.asyncIterator]().next();
    assert.ok(!line.done,'No private window was created');
    const {link}=JSON.parse(line.value);
    const {origin,pathname,hostname,hash}=new URL(link);
    assert.equal(hostname,'127.0.0.1');assert.equal(pathname,'/settings.html');
    const key=hash.slice(5);
    assert.ok(key&&hash.startsWith('#key='));
    const call=body=>fetch(origin+'/api/workspace',{method:'POST',
      headers:{'x-rig-session':key,origin,'content-type':'application/json'},body:JSON.stringify(body)});
    const account=await (await call({op:'project.list'})).json();
    assert.deepEqual(Object.keys(account).sort(),['capabilities','contextId']);
    assert.deepEqual(account.capabilities,['toolCatalog.v1']);
    for(const op of ['inbox.list','onboarding.list','assistant.command','discovery.unreviewed'])
      assert.equal((await call({op,input:{contextId:account.contextId}})).status,404);
    for(const path of ['/','/app.js','/report','/onboarding.js','/private-panels.js'])
      assert.equal((await fetch(origin+path)).status,404);
    const {page,errors}=await openBrowser(origin);
    const refused=[];
    page.on('response',r=>{
      if(r.status()>=400&&['stylesheet','script','document'].includes(r.request().resourceType()))
        refused.push(new URL(r.url()).pathname);
    });
    await page.goto(link);
    assert.deepEqual(refused,[]);assert.deepEqual(errors,[]);
    const d=action=>page.locator('[data-discovery-act="'+action+'"]').first();
    await page.locator('#tool-catalog').click();
    await d('locations').click();
    await page.locator('[data-discovery-location=rig]').check();
    const scan=page.waitForResponse(r=>r.request().method()==='POST'&&r.url()===origin+'/api/workspace'&&
      r.request().postDataJSON().op==='discovery.scan');
    await d('scan').click();assert.equal((await scan).status(),200);
    await page.getByText('No tools found',{exact:true}).waitFor();
    assert.equal(await d('save').count(),0);
    for(const [width,height] of [[440,790],[1032,790]]){
      await page.setViewportSize({width,height});
      await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth&&
        [...document.querySelectorAll('dialog[open]')].every(e=>e.scrollWidth<=e.clientWidth+1));
    }
    await d('close').click();
    assert.deepEqual(refused,[]);assert.deepEqual(errors,[]);
    await page.close();
    console.log('Embedded settings pipe · isolated startup, catalog review, two widths and restricted workspace access.');
  }finally{
    child.stdin.end();
    const [code]=await closed;
    assert.equal(code,0);
  }
}
