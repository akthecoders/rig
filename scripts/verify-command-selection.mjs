import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';

// Use the same command review contract as Work by voice. No model, audio,
// microphone, system accessibility events or external destinations.
export async function verifyCommands({assignment,call,project,origin,key,openBrowser,env}){
  const {scope,edit}=await assignment();
  const definition={version:1,name:'Venue survey',steps:[{id:'capacity',label:'Compare seats',after:[],
    required:true,evidence:'note',prompt:'Which room fits the group?'}]};
  await call('playbook.save',{...edit,definition});
  const {page,errors}=await openBrowser();
  const endpoint=origin+'/api/workspace';
  let confirms=0,submits=0,mismatch=false,interrupt='',interrupted=false,opened=0;
  const discovery=[];
  await page.route(endpoint,async route=>{
    const {op,input}=route.request().postDataJSON();
    if(op==='session.open')opened++;
    if(op.startsWith('discovery.'))discovery.push([op,input.query]);
    if(op==='work.get'&&interrupt&&input.taskId===interrupt&&!interrupted){
      interrupted=true;
      await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    }
    if(op==='assistant.commandConfirm')confirms++;
    if(op==='assistant.command'){
      submits++;
      if(mismatch){
        const response=await route.fetch(),data=await response.json();
        if(data.permit)data.action.proposalId=randomUUID();
        return route.fulfill({response,json:data});
      }
    }
    return route.continue();
  });
  await page.goto(origin+'/#key='+key);
  await page.locator('[data-act=workspace]').first().waitFor();
  // Opening from a command starts with no checked locations. Ranking
  // uses only saved entries, including when opened from the chooser.
  await page.keyboard.press('Control+Shift+L');
  await page.locator('#private-command').fill('open tool discovery panel');
  await page.locator('[data-act=private-run]').click();
  const catalog=page.locator('dialog.discoveryDialog[open]');
  await catalog.locator('[data-discovery-location=rig]').waitFor();
  assert.equal(await catalog.locator('[data-discovery-location]:checked').count(),0);
  assert.deepEqual(discovery,[]);
  await catalog.locator('[data-discovery-act=saved]').first().click();
  await catalog.locator('input[name=query]').fill('Review runbook');
  await catalog.getByRole('button',{name:'Rank locally'}).click();
  await catalog.locator('input[name=query]').waitFor();
  assert.deepEqual(discovery,[['discovery.list',''],['discovery.list','Review runbook']]);
  await catalog.locator('[data-discovery-act=close]').click();
  // Home has no selected work. The command proposes the destination
  // only. A fresh user gesture is required to open the settings window.
  const originalWindows=page.context().pages().length;
  await page.keyboard.press('Control+Shift+L');
  await page.locator('#private-command').fill('open MCP settings');
  await page.locator('[data-act=private-run]').click();
  const openSettings=page.locator('#sheet [data-open-settings]');
  await openSettings.waitFor();
  assert.equal(page.context().pages().length,originalWindows);
  const windowOpened=page.waitForEvent('popup');
  await openSettings.click();
  const settings=await windowOpened;
  await settings.waitForFunction(()=>document.querySelectorAll('#route-fields .route').length===8&&document.querySelector('#route-embed')&&
    document.activeElement?.closest('section')?.id==='connectors');
  assert.equal(new URL(settings.url()).hash,'#connectors');
  await settings.close();await page.bringToFront();
  await page.goto(origin+'/#workspace/'+[project(),scope.workItemId,scope.taskId,scope.sessionId].join('/')+'?tab=plan');
  await page.locator('[data-act=adaptive-playbooks]').first().waitFor();
  await page.clock.install();
  const field=page.locator('#private-command'),next=page.locator('[data-act=private-run]');
  const sheet=page.locator('#sheet'),prompt=sheet.locator('[data-command-review]');
  const command=async line=>{
    if(!await field.isVisible()){
      await page.locator('#view:not([inert])').waitFor();
      await page.keyboard.press('Control+Shift+L');
    }
    await field.fill(line);
    const pending=page.waitForResponse(r=>r.url()===endpoint&&r.request().postDataJSON().op==='assistant.command');
    await next.click();
    const data=await (await pending).json();
    await page.waitForFunction(()=>document.querySelector('#private-command')?.value==='');
    return data;
  };
  const start=async()=>{
    assert.match((await command('list playbooks')).summary,/Venue survey/);
    let reply=await command('start playbook one');
    for(let part=0;part<12&&reply.review==='Next part';part++)reply=await command('next part');
    assert.match(reply.review,/^Confirm /);
    await prompt.getByText(/Confirm /).last().waitFor();
    return reply;
  };
  const review=await start();
  const count=submits,before=await prompt.innerText();
  await next.click();
  assert.equal(submits,count);assert.equal(await prompt.innerText(),before);
  await page.clock.fastForward(review.action.remainingMs+1);
  assert.match(await prompt.innerText(),/expired/);
  assert.doesNotMatch(await prompt.innerText(),/Confirm |Which room/);
  await command(review.review);
  assert.equal(confirms,0);
  await page.locator('[data-act=private-end]').click();
  await field.waitFor({state:'hidden'});
  const second=await start();
  mismatch=true;assert.ok((await command(second.review)).permit);mismatch=false;
  await sheet.getByText(/expired or changed/).waitFor();
  assert.equal(confirms,0);
  const third=await start();
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
  await field.waitFor({state:'hidden'});
  const lost=await command(third.review);
  assert.ok(!lost.permit);assert.equal(confirms,0);
  assert.equal((await call('playbook.list',scope)).run,null);
  await page.locator('[data-act=private-end]').click();
  await field.waitFor({state:'hidden'});

  const notes=await call('document.create',{...scope,title:'Command notes',expectedRevision:'0'});
  const doc={...scope,documentId:notes.documentId},quote='Review once a month.';
  const revisionDraft=await call('document.saveDraft',{...doc,title:'Command notes',baseRevision:'1',expectedRevision:'0',
    blocks:[{type:'paragraph',text:quote}]});
  const {revision}=await call('document.save',{...doc,expectedRevision:'1',draftId:revisionDraft.draftId,draftRevision:revisionDraft.revision});
  const {blocks}=await call('document.get',doc);
  const {threadId}=await call('thread.create',{...doc,expectedRevision:revision,expectedThreadRevision:'0',
    anchor:{blockId:blocks[0].id,from:0,to:quote.length,quote},message:'Should we review this more often?'});
  const {suggestionId}=await call('suggestion.prepare',{...doc,threadId,expectedRevision:revision,
    expectedThreadRevision:'1',replacement:'Review weekly.'});
  const present=async line=>{
    await page.locator('#view:not([inert])').waitFor();
    await page.keyboard.press('Control+Shift+L');
    await field.fill(line);
    const pending=page.waitForResponse(r=>r.url()===endpoint&&r.request().postDataJSON().op==='assistant.command');
    await next.click();
    const result=await (await pending).json();
    await page.locator('#view:not([inert])').waitFor();
    return result;
  };
  assert.equal((await present('Open document named Command notes')).display.documentId,notes.documentId);
  const draft=await command('Append paragraph saying Keep the playbook current');
  assert.equal(draft.unsavedProposal,true);
  await sheet.locator('[data-command-proposal]').waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await field.isVisible());
  const currentRoute=new URL(page.url()).hash;
  await page.evaluate(()=>location.hash='#assistant');
  await page.waitForFunction(hash=>location.hash===hash,currentRoute);
  assert.equal((await command('Open project Daylist')).unsavedProposal,true);
  await command('list threads');
  const suggestion=await command('read suggestion for thread one');
  assert.equal(suggestion.display.suggestionId,suggestionId);
  await sheet.locator('[data-command-proposal]').waitFor();
  assert.match(await sheet.innerText(),/Review once a month[\s\S]*Review weekly/);
  assert.equal(await sheet.locator('[data-act=private-compare]').count(),0);
  assert.equal((await call('thread.get',{...doc,threadId})).pendingSuggestionId,suggestionId);
  assert.match((await command('Resume my document draft')).detail,/Keep the playbook current/);
  assert.equal((await command('Discard proposed document draft')).unsavedProposal,undefined);
  await page.locator('[data-act=private-end]').click();
  await field.waitFor({state:'hidden'});
  assert.equal((await call('document.get',{...scope,documentId:notes.documentId})).drafts.length,0);

  // Exercise the real line-oriented client. An intervening command must
  // terminate a prior numbered selection and a pending review, even on return.
  const terminal=spawn('./rig',['studio'],{env,cwd:new URL('../',import.meta.url),timeout:15000});
  let output='',handled=0,ended=false;
  terminal.stderr.resume();
  const done=once(terminal,'close');
  terminal.stdout.on('data',chunk=>{
    output+=chunk;
    if(ended)return;
    const prompts=Array.from(output.matchAll(/Review only\. Use \/do (.+?) or \/do dismiss review/g));
    for(const match of prompts.slice(handled)){
      handled++;
      const instruction=match[1];
      if(instruction==='Next part'){terminal.stdin.write('/do next part\n');continue}
      if(!instruction.startsWith('Confirm '))continue;
      if(prompts.slice(0,handled-1).some(m=>m[1].startsWith('Confirm '))){
        ended=true;
        terminal.stdin.end('/do '+instruction+'\n/playbooks\n/quit\n');
      }else{
        terminal.stdin.write('/focus on\n/focus off\n/do '+instruction+'\n/do list playbooks\n/do start playbook one\n');
      }
    }
  });
  terminal.stdin.write('/work\n/work 1\n/do list playbooks\n/focus on\n/focus off\n/do start playbook one\n/do list playbooks\n/do start playbook one\n');
  const [status]=await done;
  assert.equal(status,0,'Studio did not finish the two reviews');
  assert.match(output,/number is unavailable/);
  assert.equal(output.match(/Private playbook started/g)?.length,1);
  assert.equal(output.match(/Review only\. Use \/do Confirm/g)?.length,2);
  assert.equal((await call('playbook.list',scope)).run?.definition.name,definition.name);
  assert.equal(confirms,0);
  assert.deepEqual(errors,[]);
  // A reference to a playbook in dictated text is not a selection.
  // Leaving the command review retires the challenge, not its staged draft.
  const proof=spawn('./rig',['studio'],{env,cwd:new URL('../',import.meta.url),timeout:15000});
  let receipt='';
  proof.stderr.resume();
  proof.stdout.on('data',chunk=>receipt+=chunk);
  const closed=once(proof,'close');
  proof.stdin.end(['/work','/work 1','/do open document named Command notes',
    '/do append paragraph saying Keep the playbook current','/focus on','/do read proposed document draft',
    '/do save document draft','/focus off','/home','/do resume my document draft',
    '/do discard proposed document draft','/stop','/quit',''].join('\n'));
  assert.equal((await closed)[0],0);
  assert.match(receipt,/Finish your unsaved private proposal first/);
  assert.match(receipt,/Discarded the proposed document draft/);
  assert.ok((receipt.match(/Keep the playbook current/g)??[]).length>=3);
  const unvisited=await call('work.create',{kind:'feature',title:'Show archived lists',reference:'LIST-77'});
  const target=await call('task.create',{workItemId:unvisited.workItemId,expectedRevision:'1',target:'checkout',objective:'List archived tasks'});
  const taskRef={workItemId:unvisited.workItemId,taskId:target.taskId};
  assert.equal((await call('work.get',taskRef)).sessions.length,0);
  // Blur after directory refresh but before the last work.get may not
  // create a session or navigate to a different project's fallback.
  interrupt=target.taskId;
  const priorHash=new URL(page.url()).hash;
  const arrived=page.waitForResponse(r=>r.url()===endpoint&&r.request().postDataJSON().op==='work.get'&&
    r.request().postDataJSON().input.taskId===interrupt);
  await page.keyboard.press('Control+Shift+L');
  await field.fill('Open LIST-77');await next.click();
  await arrived;
  await page.locator('#view:not([inert])').waitFor();
  assert.ok(interrupted);
  assert.equal(new URL(page.url()).hash,priorHash);
  assert.equal(opened,0);
  assert.equal((await call('work.get',taskRef)).sessions.length,0);
  assert.deepEqual(errors,[]);
  console.log('Web and Studio kept unsaved document proposals through a denied switch. Blur blocked new session creation.');
  console.log('Private commands · blank entry preserved review, expiry, changed permit and blur blocked. Studio focus round trip invalidated both selections. One fresh confirmation.');
}
