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
  let confirms=0,submits=0,mismatch=false;
  await page.route(endpoint,async route=>{
    const {op}=route.request().postDataJSON();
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
  console.log('Private commands · blank entry preserved review, expiry, changed permit and blur blocked. Studio focus round trip invalidated both selections. One fresh confirmation.');
}
