// Device-to-browser disposable project. No provider, OS clock changes, audio,
// browser automation permissions or outside sites are needed.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';

export async function verifyPrivateGuidance({assignment,call,project,origin,key,openBrowser,env}){
  const {scope,edit,fileIds}=await assignment();
  const steps=['error','warning'].map(level=>({target:'attached.logs',expectedOutcome:'logs.matches.v1',parameter:'service',service:'routing',level}));
  const demonstration={...edit,name:'Review failures',steps};
  await assert.rejects(call('guide.template.save',demonstration),/Operation unavailable/);
  // Only the private desktop client may record. Give its RPC a fresh context in the same disposable profile.
  assert.equal(env.HARNESS_HOME,join(env.HOME,'rig'));
  const saved=spawnSync(process.execPath,['--input-type=module','-e',`
    import {invoke} from './src/client.ts';
    import {readFileSync} from 'node:fs';
    const {projectId,demonstration}=JSON.parse(readFileSync(0,'utf8'));
    const {contextId}=await invoke('project.list');
    const result=await invoke('guide.template.save',{...demonstration,contextId},projectId);
    process.stdout.write(JSON.stringify(result));
  `],{cwd:new URL('../',import.meta.url),env,encoding:'utf8',timeout:15000,input:JSON.stringify({projectId:project(),demonstration})});
  assert.equal(saved.status,0,saved.stderr);
  const {templateId,revision}=JSON.parse(saved.stdout);
  const {page,errors}=await openBrowser();
  await page.clock.install({time:new Date()});
  const {workItemId,taskId,sessionId}=scope;
  const path=origin+'/#workspace/'+[project(),workItemId,taskId,sessionId].join('/')+'?tab=plan';
  await page.goto(origin+'/#key='+key);
  await page.locator('[data-act=workspace]').first().waitFor();
  await page.goto(path);
  const panel=kind=>page.locator('[data-act=adaptive-'+kind+']').first().click();
  const act=name=>page.locator('[data-ad-action="'+name+'"]').first().click();
  const field=name=>page.locator('[name="'+name+'"]').first();
  const submit=name=>page.locator('[data-ad-form="'+name+'"] [type=submit]').first().click();
  const requested=op=>page.waitForResponse(r=>r.url()===origin+'/api/workspace'&&r.request().postDataJSON()?.op===op);
  const submitTo=async(name,op)=>{
    const result=requested(op);
    await submit(name);
    const response=await result;
    assert.equal(response.ok(),true,op);
    return response.json();
  };
  await panel('skills');
  await act('skill-demonstration');
  const tomorrow=new Date(Date.now()+86400000).toISOString().slice(0,10);
  await field('expires').fill(tomorrow);
  await submit('skill-procedure');
  assert.equal(await field('demovalue0').inputValue(),'routing');
  assert.equal(await field('demovalue1').count(),0);
  const taught=await submitTo('skill-save','skill.teach');
  assert.equal(taught.activeRevision,null);
  assert.deepEqual(taught.candidate.origin.demonstration,{templateId,revision,adapted:true});
  await act('skill-review-open');
  await field('freshvalue0').selectOption('media');
  await field('negativekind').fill('design');
  await field('driftcontrol1').fill('guide.v2');
  assert.equal((await submitTo('skill-review','skill.review')).activeRevision,taught.revision);
  await act('skill-use-open');
  await field('usefacts').fill('attached.fixture');
  await field('usevalue0').selectOption('identity');
  for(const index of [0,1]){
    await field('usecontrol'+index).fill('guide.v1');
    await field('useoutcome'+index).fill('logs.matches.v1');
  }
  const approved=await submitTo('skill-use','skill.use');
  assert.equal(approved.mode,'guidance_only');
  assert.deepEqual(approved.steps.map(row=>row.parameters.service1),['identity','identity']);
  const guidance=page.locator('[data-skill-result]');
  await guidance.waitFor();
  assert.equal((await guidance.innerText()).split('service1 = identity').length-1,2);
  // Advance this page's clock only, leaving the daemon and OS clock alone.
  await page.clock.fastForward(Math.max(1,approved.expiresAt-Date.now()+3000));
  await guidance.waitFor({state:'detached'});
  assert.equal(await page.locator('[data-ad-action=skill-use-open]').count(),0);
  assert.ok(await page.locator('[data-ad-action=skill-correct]').isVisible());
  await act('close');
  console.log('Chrome · One demonstrated choice applied to both steps. Expiry removed visible guidance and left correction available.');
  const fileId=fileIds[0];
  const {baseDigest}=await call('file.open',{...scope,fileId});
  await call('file.saveDraft',{...edit,fileId,baseDigest,expectedRevision:'0',text:'export const reviewed = true;'});
  await call('delivery.prepare',{...edit,repository:'daylist/client',base:'main',head:'label',fileIds:[fileId],
    plan:{summary:'Change labels',checks:['Check syntax'],risks:[]},critique:{findings:[],openQuestions:[]},
    pr:{title:'Show labels',body:'Confirm formatting.',rollback:'Restore the original.'}});
  await panel('delivery');
  await act('delivery-open');
  await act('delivery-manifest-open');
  const policy=page.locator('[data-ad-form=delivery-manifest]');
  for(const value of ['unit','toolchain','negative-case'])await policy.locator('[value="'+value+'"]').check();
  await field('maxSteps').fill('4');
  await submit('delivery-manifest');
  await page.getByText(/These checks need at least 5 steps/).waitFor();
  await field('maxSteps').fill('7');
  const manifest=await submitTo('delivery-manifest','delivery.manifest');
  assert.equal(manifest.policy.maxSteps,7);
  await act('prep-mode');
  assert.equal(JSON.parse(await field('policy').inputValue()).maxSteps,7);
  assert.deepEqual(errors,[]);
  console.log('Chrome · A five-step plan rejected four, accepted seven and kept the reviewed limit in its preparation panel.');
}
