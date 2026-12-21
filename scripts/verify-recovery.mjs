import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {recoveryReport,serviceRecovery,serviceUnavailable} from '../src/service-recovery.ts';

// Exercise the shipped web dialog with a controlled central capability and
// response timing. Authentication and the real transport have separate tests.
export async function verifyRecovery({origin,key,openBrowser}){
  let ms=0;
  const actor={orgId:randomUUID(),principalId:randomUUID(),deviceId:randomUUID(),
    incarnation:randomUUID(),policyVersion:'1',visibilityVersion:'1'};
  const observer=serviceRecovery({clock:()=>10000+ms,monotonic:()=>ms});
  await observer.observe(async()=>actor);
  ms=10;await assert.rejects(observer.observe(async()=>{throw serviceUnavailable()}));
  ms=20;await observer.observe(async()=>actor);
  ms=35;await observer.observe(async()=>actor);
  const {page,errors}=await openBrowser();
  const requests=[];
  let gate;
  await page.route(origin+'/api/status',async route=>{
    const response=await route.fetch();
    return route.fulfill({response,json:{...await response.json(),central:true}});
  });
  await page.route(origin+'/api/workspace',async route=>{
    const {op,input}=route.request().postDataJSON();
    if(op==='project.list'){
      const response=await route.fetch(),data=await response.json();
      return route.fulfill({response,json:{...data,capabilities:[...data.capabilities,'serviceRecovery.v1']}});
    }
    if(op!=='sync.status'||input.report!=='recovery')return route.continue();
    const current=gate;
    requests.push(input.limitMs);
    current.arrived.resolve();
    await current.release.promise;
    try{
      await route.fulfill(current.failure?{status:503,json:{error:'Private transport detail'}}:
        {json:recoveryReport(observer.assessment(),input.limitMs)});
    }finally{current.done.resolve()}
  });
  await page.goto(origin+'/#key='+key);
  const menu=page.locator('[data-act=settings]:visible').first();
  await menu.waitFor();
  await page.clock.install();
  const sheet=page.locator('#sheet'),report=sheet.locator('[data-team-report]');
  const check=async(failure=false)=>{
    gate={arrived:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers(),failure};
    await menu.click();
    await sheet.locator('[data-act=sync-status]').click();
    await report.locator('[name=limit]').fill('20');
    await sheet.locator('button[type=submit]').click();
    await Promise.race([gate.arrived.promise,page.waitForTimeout(2000).then(()=>{throw Error('No report request')})]);
  };
  const release=async()=>{gate.release.resolve();await gate.done.promise};
  const blur=()=>page.evaluate(()=>window.dispatchEvent(new Event('blur')));
  const empty=async()=>{
    await page.waitForFunction(()=>!document.querySelector('#sheet[open],#sheet[inert],[data-team-report]'));
    assert.doesNotMatch(await sheet.textContent(),/successful opens|Private transport detail/);
  };
  const visible=async()=>{
    await report.locator('h3').waitFor();
    assert.match(await report.innerText(),/Two successful opens[\s\S]*Second successful open after 25 ms[\s\S]*exceeds this limit/);
  };

  await check();await release();await visible();
  await blur();await empty();
  await check();await blur();await empty();await release();await empty();
  await check();await page.clock.fastForward(30050);await empty();await release();await empty();
  await check();await page.clock.fastForward(26000);await release();await visible();
  await page.clock.fastForward(5000);await empty();
  await check(true);await release();
  await sheet.getByText('Connection report unavailable.',{exact:false}).waitFor();
  assert.doesNotMatch(await sheet.textContent(),/Private transport detail/);
  await page.clock.fastForward(30050);await empty();
  assert.deepEqual(requests,[20,20,20,20,20]);
  assert.deepEqual(errors,[]);
  console.log('Team report · 5 deliberate requests. Cleared on blur, timeout and late success or failure. No retries.');
}
