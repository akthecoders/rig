// Explicit local rehearsal, no downloads. Requires installed Playwright and
// Chromium or Chrome. Never print browser errors, child output or location.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {accessSync,constants,existsSync,mkdtempSync,writeFileSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {protectedText} from './walkthrough-terminal.ts';

const repo=new URL('../',import.meta.url);
const desktop={width:1360,height:920},phone={width:390,height:844};
const checks=[];
const voice=process.argv[2]==='--voice';
let phase='prerequisites';
function ensure(value){if(!value)throw Error('Browser verification failed')}
function executable(name){
  for(const dir of process.env.PATH.split(':')){
    if(!dir.startsWith('/'))continue;
    const path=join(dir,name);
    try{accessSync(path,constants.X_OK);return realpathSync(path)}catch{}
  }
}
function tools(){
  // Do not enter either bootstrap path of ./install during a regression run.
  const [major,minor]=process.versions.node.split('.').map(Number);
  ensure(major>24||major===24&&minor>=12);
  ensure(executable('npm'));
  const manifest=path=>JSON.parse(readFileSync(new URL(path+'package.json',repo),'utf8'));
  for(const [name,version] of Object.entries(manifest('').dependencies))
    ensure(manifest('node_modules/'+name+'/').version===version);
  phase='locating installed Playwright';
  // Suppress debug protocol logging, persistent traces and remote connection options.
  for(const key of Object.keys(process.env)){
    if(key==='DEBUG'||key.startsWith('PW_')||key==='PWDEBUG'||key.startsWith('PLAYWRIGHT_')&&key!=='PLAYWRIGHT_BROWSERS_PATH')
      delete process.env[key];
  }
  const local=createRequire(import.meta.url);
  let entry;
  try{entry=local.resolve('playwright')}
  catch{
    const cli=executable('playwright');
    ensure(cli);
    entry=createRequire(cli).resolve('playwright');
  }
  return local(entry).chromium;
}

async function ready(child,closed){
  child.stderr.resume();
  return new Promise((resolve,reject)=>{
    let pending='';
    child.stdout.on('data',part=>{
      pending+=part;
      const match=/^(http:\/\/127\.0\.0\.1:[1-9]\d{0,4})\/#key=([a-f0-9]{64})$/m.exec(pending);
      if(match){pending='';resolve({origin:match[1],key:match[2]})}
      else if(pending.length>8192)reject(Error('Unexpected installer output.'));
    });
    closed.then(()=>reject(Error('Installer stopped.')),reject);
  });
}

async function run(browser,{origin,key}){
  let blocked=0,errors=0;
  // Only the exact intercepted write in the recovery check may fail.
  const syntheticRejections=new WeakSet();
  async function freshPage(){
    const context=await browser.newContext({viewport:desktop,serviceWorkers:'block',permissions:[]});
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin){blocked++;return route.abort()}
      return route.continue();
    });
    await context.routeWebSocket('**/*',socket=>{blocked++;return socket.close()});
    const page=await context.newPage();
    page.setDefaultTimeout(6500);
    page.on('pageerror',()=>errors++);
    page.on('response',res=>{if(res.status()>=400&&!syntheticRejections.has(res.request()))errors++});
    return page;
  }
  const page=await freshPage();
  const capture=process.env.RIG_CAPTURE_STUDY==='1'?mkdtempSync(join(realpathSync('/tmp'),'rig-study-')):undefined;
  if(capture)console.log('Synthetic previews',capture);
  async function snapshot(name){
    if(!capture)return;
    await page.locator('#alert').waitFor({state:'hidden',timeout:8500});
    await page.evaluate(async()=>{
      window.scrollTo(0,0);
      await document.fonts.ready;
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
    });
    ensure(!page.url().includes(key)&&!protectedText.test(await page.locator('body').innerText()));
    await page.screenshot({path:join(capture,name+'.png'),animations:'disabled'});
  }
  if(voice){
    await page.context().grantPermissions(['microphone'],{origin});
    await page.addInitScript(()=>{
      window.meters={started:0,ended:0,played:0,finished:0};
      const get=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia=async constraints=>{
        const stream=await get(constraints);
        window.meters.started++;
        for(const track of stream.getTracks()){
          const stop=track.stop.bind(track);
          track.stop=()=>{stop();window.meters.ended++};
        }
        return stream;
      };
      const play=HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play=function(...args){
        this.addEventListener('playing',()=>window.meters.played++);
        this.addEventListener('ended',()=>window.meters.finished++);
        return play.apply(this,args);
      };
    });
  }
  // This affects only the disposable browser page, never system preferences.
  await page.emulateMedia({reducedMotion:'reduce'});
  const action=name=>page.locator('[data-act="'+name+'"]:visible').first();
  const docs=page.locator('[data-act=tab][data-i=docs]');
  const modal=page.getByRole('dialog');
  const field=name=>modal.locator('[name="'+name+'"]');
  const submit=label=>modal.getByRole('button',{name:label,exact:true}).click();
  const value=(name,text)=>page.locator('[name="'+name+'"]').fill(text);
  const visible=locator=>locator.waitFor({state:'visible'});
  function passed(){ensure(!blocked&&!errors);checks.push(phase)}
  async function layout(target,viewport,...selectors){
    await target.setViewportSize(viewport);
    for(const selector of selectors)await visible(target.locator(selector).first());
    ensure(await target.evaluate(async selectors=>{
      await document.fonts.ready;
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return document.documentElement.scrollWidth<=innerWidth+1&&selectors.every(selector=>{
        const rect=document.querySelector(selector).getBoundingClientRect();
        return rect.width>0&&rect.height>0&&rect.left>=-1&&rect.right<=innerWidth+1;
      });
    },selectors));
  }
  // Observe the real browser requests. Never issue substitute writes or replay a failed action.
  async function submitted(operation,trigger){
    const [response]=await Promise.all([page.waitForResponse(res=>{
      const req=res.request();
      return res.url()===origin+'/api/workspace'&&req.method()==='POST'&&req.postDataJSON()?.op===operation;
    }),trigger()]);
    ensure(response.ok());
    const data=await response.json();
    ensure(!protectedText.test(JSON.stringify(data)));
    return data;
  }
  async function dialogSave(op,button){
    const data=await submitted(op,()=>submit(button));
    await modal.waitFor({state:'hidden'});
    return data;
  }
  const name='Dispatch sandbox',title='Protect parcel notifications';
  const objective='Deliver one notification per carrier scan.',next='Replay the lost acknowledgement.';
  const passage='🚚 Preserve the event key.',question='Does this include the tenant?';
  const docName='Retry contract <draft> & review';

  phase='private session';
  const [status]=await Promise.all([page.waitForResponse(r=>r.url()===origin+'/api/status'),
    page.goto(origin+'/#key='+key)]);
  const profile=await status.json();
  ensure(status.ok()&&profile.central===false&&profile.voice===voice&&profile.mcp===true);
  ensure(!page.url().includes(key));
  passed();

  if(process.argv[2]==='--screens'){
    phase='rendered incident chart and active tab command coverage';
    await visible(action('workspace'));
    await action('settings').click();
    await modal.locator('[data-act=relay]').click();
    await dialogSave('lab.seed','Open fictional lab');
    await visible(page.locator('.uchart'));
    const send=async text=>{
      if(!await page.locator('#private-command').isVisible())await page.keyboard.press('Control+Shift+L');
      await page.locator('#private-command').fill(text);
      return submitted('assistant.command',()=>action('private-run').click());
    };
    const info=await send('describe this screen');
    ensure(info.summary.includes('Signals, Investigate, Update')&&info.summary.includes('2400 milliseconds'));
    await visible(modal.getByText(/Fictional p95 latency/).first());
    const reported=await send('read chart');
    ensure(reported.summary.includes('320 milliseconds'));
    await visible(modal.getByText(/Fictional p95 latency/).first());
    ensure((await send('next tab')).tab==='investigate');
    await visible(page.getByText('Record findings',{exact:true}));
    ensure((await send('read chart')).summary.includes('Open a visible'));
    await visible(modal.getByText(/Open a visible incident chart/));
    ensure((await send('previous tab')).tab==='signals');
    await visible(page.locator('.uchart'));
    passed();
    phase='changed layout, nested dialog and loss of private screen access';
    await page.setViewportSize(phone);
    await visible(page.locator('.uchart'));
    const narrow=await send('describe this screen');
    ensure(narrow.summary.includes('2400 milliseconds'));
    await visible(modal.getByText(/Fictional p95 latency/).first());
    await page.keyboard.press('Escape');
    await modal.waitFor({state:'hidden'});
    await page.setViewportSize(desktop);
    await action('settings').click();
    await visible(modal.locator('[data-act=private-command]'));
    await page.keyboard.press('Control+Shift+L');
    ensure(!await page.locator('#private-command').isVisible());
    await modal.locator('[data-act=private-command]').click();
    await visible(page.locator('#private-command'));
    const endpoint=origin+'/api/workspace';
    await page.route(endpoint,async route=>{
      if(route.request().postDataJSON()?.op!=='assistant.command')return route.fallback();
      syntheticRejections.add(route.request());
      return route.fulfill({status:403,json:{code:'ACCESS_LOST',error:'Access changed.'}});
    });
    await page.locator('#private-command').fill('read chart');
    await action('private-run').click();
    await visible(page.getByRole('heading',{name:'Access changed',exact:true}));
    await page.keyboard.press('Control+Shift+L');
    ensure(!await page.locator('#private-command').isVisible());
    ensure(!await page.locator('.uchart').count()&&!await modal.isVisible());
    ensure(!/2400 milliseconds|INC-42/.test(await page.locator('body').innerText()));
    passed();
    return;
  }

  phase='assistant desktop and mobile';
  await visible(action('workspace'));
  function validStage(){
    const stage=document.querySelector('.aStage').getBoundingClientRect();
    const title=document.querySelector('.aHello').getBoundingClientRect();
    const orb=document.querySelector('.aOrbButton').getBoundingClientRect();
    const nodes=[...document.querySelectorAll('.aMedal')].map(n=>n.getBoundingClientRect());
    return stage.height>0&&orb.bottom<=title.top&&nodes.every(a=>a.bottom<title.top&&
      nodes.every(b=>a===b||a.right<=b.left||b.right<=a.left||a.bottom<=b.top||b.bottom<=a.top));
  }
  await layout(page,desktop,'canvas#aOrb','#query');
  ensure(await page.evaluate(validStage));
  await snapshot('live-start');
  await layout(page,phone,'canvas#aOrb','#query');
  ensure(await page.evaluate(validStage));
  await page.locator('#query').fill('What needs attention?');
  await page.locator('#query').fill('');
  await page.setViewportSize(desktop);
  passed();

  phase='reduced motion and keyboard controls';
  const motion=action('motion');
  ensure(await motion.getAttribute('aria-label')==='Start motion');
  await motion.press('Enter');
  await visible(page.getByRole('button',{name:'Pause motion'}));
  await motion.press('Space');
  await visible(page.getByRole('button',{name:'Start motion'}));
  passed();

  phase='project and feature';
  await action('workspace').click();
  await action('project').click();
  await field('name').fill(name);
  const project=await dialogSave('project.add','Create project');
  ensure(project.name===name&&project.id);
  await action('task').click();
  await field('title').fill(title);
  await field('kind').selectOption('feature');
  const task=await dialogSave('task.create','Create task');
  ensure(task.taskId&&task.workItemId);
  await layout(page,desktop,'[name=objective]','[name=nextStep]');
  passed();

  if(process.argv[2]==='--adaptive'){
    const ad=(name,id)=>page.locator('[data-ad-action="'+name+'"]'+(id?'[data-id="'+id+'"]':'')).first();
    const section=id=>page.locator('[data-ad-form="'+id+'"]');
    const save=(id,operation)=>submitted(operation,()=>section(id).locator('button[type=submit]').click());
    const click=(name,op,id)=>submitted(op,()=>ad(name,id).click());
    const pane=id=>ad('pane',id).click();
    phase='adaptive snapshot import';
    await page.locator('[data-act=tab][data-i=files]').click();
    await page.locator('[data-file-act=import]:visible').first().click();
    const form=page.locator('.fileForm');
    await form.locator('[name=name]').fill('api/parcel.ts');
    await form.locator('[name=kind]').selectOption('source');
    await form.locator('[name=text]').fill('export const parcelBudget=23');
    await submitted('file.import',()=>form.locator('[type=submit]').click());
    await visible(page.locator('[data-file-editor]'));
    await page.locator('[data-act=tab][data-i=plan]').click();
    await submitted('goal.list',()=>action('adaptive-goals').click());
    passed();
    phase='adaptive goal and bounded read';
    await click('goal-new','file.list');
    await field('outcome').fill('Review parcel budget');
    await field('query0').fill('parcelBudget');
    await field('type0').selectOption('contains');
    await save('goal-save','goal.open');
    await click('goal-preview','goal.preview');
    const observed=await click('goal-start','goal.start');
    ensure(observed.status==='verified'&&observed.budget.spentCalls===1);
    await modal.locator('summary').filter({hasText:'cited observation'}).click();
    await visible(modal.getByText('export const parcelBudget=23',{exact:false}).first());
    await snapshot('goal');
    await click('goal-report','goal.report');
    const report=await click('goal-report-save','document.create');
    ensure(report.documentId);
    await visible(ad('goal-report-open'));
    passed();
    phase='adaptive project scope and lazy graph';
    await pane('context');
    await ad('source-add').click();
    await field('kind').selectOption('folder');
    await field('name').fill('Parcel delivery');
    await save('source-preview','context.preview');
    await click('source-apply','context.apply');
    await ad('import-open').click();
    await field('files').check();
    await save('import-apply','context.import');
    await visible(modal.getByText('Snapshot',{exact:true}));
    await click('graph','graph.neighbors');
    await click('graph-node','graph.detail');
    await visible(ad('impact-open'));
    await snapshot('map');
    await layout(page,phone,'.adaptiveDialog','.ad-graph-shell');
    await snapshot('map-phone');
    await page.setViewportSize(desktop);
    passed();
    phase='adaptive staged research and isolated services';
    await pane('research');
    await section('research-ask').locator('[name=question]').fill('parcelBudget');
    const research=await save('research-ask','research.open');
    ensure(research.results.some(hit=>hit.title==='api/parcel.ts')&&research.externalReads===0);
    await visible(ad('research-stop'));
    const follow=section('research-ask').locator('[name=question]');
    await follow.fill('Unsent follow-up');
    const renewal=await submitted('research.check',()=>Promise.resolve());
    ensure(renewal.current===true && Object.keys(renewal).length===1);
    ensure(await follow.inputValue()==='Unsent follow-up');
    // Hold the next result-free renewal past expiry. The locally rendered
    // evidence must clear even with a suspended connection.
    let resume,held=false;
    const stalled=new Promise(resolve=>{resume=resolve});
    const workspace=origin+'/api/workspace';
    const hold=async route=>{
      if(route.request().postDataJSON()?.op!=='research.check')return route.fallback();
      const response=await route.fetch();
      held=true;
      await stalled;
      return route.fulfill({response});
    };
    await page.route(workspace,hold);
    try{
      await modal.locator('.ad-research-result').waitFor({state:'detached',timeout:6500});
      ensure(!(await modal.ariaSnapshot()).includes('api/parcel.ts'));
      ensure(await follow.inputValue()==='Unsent follow-up');
    }finally{
      const late=held?submitted('research.check',()=>resume()):Promise.resolve(resume());
      await late;
      await page.unroute(workspace,hold);
    }
    ensure(held&&await modal.locator('.ad-research-result').count()===0);
    await modal.locator('summary').filter({hasText:'Fictional service comparison'}).click();
    await section('research-compare').locator('[name=question]').fill('INC-42 latency');
    await snapshot('comparison-review');
    const comparison=await save('research-compare','research.compare').catch(async error=>{
      await snapshot('comparison-failed');
      throw error;
    });
    ensure(comparison.results[0].tier==='fictional');
    await visible(ad('research-compare-stop'));
    passed();
    phase='adaptive private skill transfer and drift';
    const fillFields=async values=>{
      for(const [name,value] of Object.entries(values))await field(name).fill(value);
    };
    await pane('skills');
    await ad('skill-new').click();
    await ad('skill-add-parameter').click();
    await fillFields({title:'Read region',intent:'Check the parcel region',kinds:'feature',requires:'selected',
      'parameter-name0':'region','step-instruction0':'Read the authorized region','step-control0':'query',
      'step-version0':'r1','step-outcome0':'rows','step-parameters0':'region'});
    await section('skill-procedure').locator('button[type=submit]').click();
    await field('demovalue0').fill('east');
    const taught=await save('skill-save','skill.teach');
    ensure(taught.activeRevision===null);
    await ad('skill-review-open').click();
    await fillFields({freshvalue0:'west',negativekind:'incident',driftcontrol0:'r2'});
    const approved=await save('skill-review','skill.review');
    ensure(approved.activeRevision===taught.revision);
    await ad('skill-use-open').click();
    await fillFields({usefacts:'selected',usevalue0:'west',usecontrol0:'r2'});
    ensure((await save('skill-use','skill.use')).status==='paused');
    await ad('close').click();
    await modal.waitFor({state:'hidden'});
    passed();
    phase='adaptive delivery from a changed draft';
    await page.locator('[data-act=tab][data-i=files]').filter({hasText:'Open Files'}).click();
    const editor=page.locator('[data-file-editor]');
    await editor.fill('export const parcelBudget=24');
    await submitted('file.saveDraft',()=>page.locator('[data-file-act=save]:visible').first().click());
    await page.locator('[data-act=tab][data-i=plan]').click();
    await submitted('goal.list',()=>action('adaptive-goals').click());
    await pane('delivery');
    await click('delivery-new','file.list');
    await field('fileIds').check();
    await fillFields({repository:'waves/core',base:'main',head:'parcel/change',summary:'Allow 24 parcels',
      risks:'Slower reads',checks:'unit',title:'Raise parcel budget',body:'Allow one more parcel',rollback:'Restore 23'});
    const delivery=await save('delivery-save','delivery.prepare');
    ensure(delivery.bundle.headDigest!==delivery.bundle.baseDigest);
    await ad('delivery-manifest-open').click();
    await section('delivery-manifest').locator('[value="unit"]').check();
    await section('delivery-manifest').locator('[value="negative-case"]').check();
    ensure((await save('delivery-manifest','delivery.manifest')).executionAllowed===false);
    for(const [i,value] of ['passed','failed','passed'].entries())await field('result'+i).selectOption(value);
    const comparisonResult=await save('delivery-simulate','delivery.simulate');
    ensure(comparisonResult.repair.recommendation==='inspect_candidate');
    await visible(modal.getByText(/Repair recommendation/i));
    await snapshot('delivery');
    await ad('close').click();
    await modal.waitFor({state:'hidden'});
    passed();
    phase='adaptive branch evidence and superseded comparisons';
    const observedAt=Date.now(),{baseDigest,headDigest}=delivery.bundle;
    const originRef={provider:'quartz',accountId:'lab',repoId:'core',repository:'waves/core'};
    const target={...originRef,pullRequestId:'PR-4',base:'main',head:'parcel/change',baseDigest,headDigest,
      baseCommit:'a'.repeat(40),headCommit:'b'.repeat(40),protectionRevision:'2'};
    const observation={...originRef,observedAt,source:'branch_ref'};
    const branchTips={base:{...observation,ref:target.base,commit:target.baseCommit},
      head:{...observation,ref:target.head,commit:target.headCommit}};
    const policy={schemaVersion:2,target,observedAt,requiredChecks:['unit']};
    const job={jobId:'test',name:'unit',attempt:1};
    const pipeline={schemaVersion:2,target,observedAt,complete:true,inventory:[job],attempts:[
      {...job,observedAt,receipt:'pass-1',runId:'test-1',baseCommit:target.baseCommit,headCommit:target.headCommit,result:'passed'}]};
    await page.locator('[data-act=tab][data-i=files]').filter({hasText:'Open Files'}).click();
    for(const [kind,name,snapshot] of [['decision','policy.json',policy],['decision','observations.json',{...policy,schemaVersion:3,branchTips}],
        ['ci','inventory.json',pipeline]]){
      await page.locator('[data-file-act=import]:visible').first().click();
      const text=JSON.stringify(snapshot);
      await form.locator('[name=name]').fill(name);
      await form.locator('[name=kind]').selectOption(kind);
      await form.locator('[name=text]').fill(text);
      await submitted('file.import',()=>form.locator('[type=submit]').click());
      await page.waitForFunction(text=>document.querySelector('[data-file-editor]')?.value===text,text);
    }
    await page.locator('[data-act=tab][data-i=plan]').click();
    await submitted('goal.list',()=>action('adaptive-goals').click());
    await pane('delivery');
    await click('delivery-open','delivery.get');
    await click('prep-mode','file.list','evidence');
    const oldPolicy=field('branchPolicyFileId'),inventory=field('pipelineFileId');
    const resultCards=page.locator('[data-evidence-result]');
    await oldPolicy.selectOption({label:'policy.json'});
    await inventory.selectOption({label:'inventory.json'});
    ensure((await save('prep-correlate','delivery.correlate')).schemaVersion===2);
    await visible(resultCards.getByText(/no independent branch ref observations/));
    await oldPolicy.selectOption({label:'observations.json'});
    ensure(await resultCards.count()===0);
    ensure((await save('prep-correlate','delivery.correlate')).ci.status==='reported_pass');
    await visible(resultCards.getByText(/Supplied branch ref observations/));
    await inventory.selectOption('');
    ensure(await resultCards.count()===0);
    await ad('close').click();
    await modal.waitFor({state:'hidden'});
    passed();
    return;
  }

  phase='checkpoint';
  await value('objective',objective);
  await value('nextStep',next);
  const checkpoint=await submitted('work.save',()=>action('save').click());
  ensure(checkpoint.revision==='1');
  await page.waitForFunction(expected=>document.querySelector('[name=nextStep]')?.defaultValue===expected,next);
  await layout(page,phone,'[name=objective]','[name=nextStep]');
  await page.setViewportSize(desktop);
  passed();

  phase='document revision';
  await docs.click();
  await action('create-doc').click();
  await field('title').fill(docName);
  const doc=await dialogSave('document.create','Create');
  ensure(doc.documentId);
  await page.locator('#paragraph').fill(passage);
  // Reject the first commit before dispatch. No actual write is replayed.
  phase='draft survives a refused document revision';
  let drafts=0,rejections=0;
  const rejectCommit=async route=>{
    const req=route.request();
    const op=req.postDataJSON()?.op;
    if(op==='document.saveDraft')drafts++;
    if(op!=='document.save'||rejections)return route.fallback();
    syntheticRejections.add(req);
    rejections++;
    return route.fulfill({status:409,json:{error:'Review the staged draft and retry.'}});
  };
  await page.route(origin+'/api/workspace',rejectCommit);
  await action('save-doc').click();
  await visible(page.getByText('Review the staged draft and retry.',{exact:true}));
  ensure(await page.locator('#paragraph').inputValue()==='');
  const saved=await submitted('document.save',()=>action('save-doc').click());
  await page.unroute(origin+'/api/workspace',rejectCommit);
  ensure(drafts===1&&rejections===1);
  ensure(saved.documentId===doc.documentId&&Number(saved.revision)===Number(doc.revision)+1);
  await page.waitForFunction(text=>Array.from(document.querySelectorAll('[data-block]')).some(el=>el.value===text),passage);
  ensure(await page.locator('[data-block]').evaluateAll((nodes,text)=>nodes.filter(n=>n.value===text).length,passage)===1);
  await layout(page,phone,'#paragraph');
  await page.setViewportSize(desktop);
  passed();

  phase='keyboard selection and cancellation';
  const index=await page.locator('[data-block]').evaluateAll((nodes,text)=>nodes.find(el=>el.value===text)?.dataset.block,passage);
  ensure(/^\d+$/.test(index));
  const paragraph=page.locator('[data-block="'+index+'"]');
  await paragraph.press('Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.press('Control+Alt+m');
  await visible(modal.getByText(passage,{exact:true}));
  await page.keyboard.press('Escape');
  await modal.waitFor({state:'hidden'});
  ensure(await paragraph.evaluate(el=>document.activeElement===el));
  passed();

  phase='anchored comment';
  await paragraph.selectText();
  await page.locator('button[data-act=comment][data-i="'+index+'"]').click();
  await field('message').fill(question);
  const thread=await dialogSave('thread.create','Save');
  ensure(thread.documentId===doc.documentId&&thread.anchor.quote===passage&&thread.status==='open');
  ensure(thread.anchor.from===0&&thread.anchor.to===Array.from(passage).length);
  await visible(page.getByText(question,{exact:true}).first());
  passed();


  phase='discussion lifecycle';
  const answer='Yes, the carrier and tenant are both required.';
  await action('reply').press('Enter');
  await visible(field('message'));
  ensure(await field('message').evaluate(el=>document.activeElement===el));
  await page.keyboard.insertText(answer);
  await page.keyboard.press('Tab');
  await submitted('thread.reply',()=>page.keyboard.press('Enter'));
  await modal.waitFor({state:'hidden'});
  await visible(page.getByText(answer,{exact:true}).first());
  await submitted('thread.resolve',()=>action('resolve').click());
  await submitted('thread.reopen',()=>action('reopen').click());
  await visible(action('reply'));
  passed();

  phase='saved work after reload';
  const savedRoute=new URL(page.url()).hash;
  ensure(savedRoute.includes(task.taskId)&&savedRoute.includes(doc.documentId));
  await page.reload();
  await visible(page.getByText(answer,{exact:true}).first());
  ensure(new URL(page.url()).hash===savedRoute&&await paragraph.inputValue()===passage);
  phase='recover an unusable workspace bookmark without losing saved work';
  await page.evaluate(()=>history.replaceState(null,'','#workspace/%ZZ'));
  await page.reload();
  await visible(page.getByText(/This workspace link could not be opened/));
  ensure(new URL(page.url()).hash==='#assistant');
  await visible(action('workspace'));
  await page.evaluate(hash=>history.replaceState(null,'',hash),savedRoute);
  await page.reload();
  await visible(page.getByText(answer,{exact:true}).first());
  ensure(await paragraph.inputValue()===passage);
  await action('back-doc').click();
  await page.locator('[data-act=tab][data-i=checkpoint]').click();
  await visible(page.locator('[name=nextStep]'));
  ensure(await page.locator('[name=nextStep]').inputValue()===next);
  await docs.click();
  await action('doc').click();
  await visible(page.getByText(answer,{exact:true}).first());
  ensure(await paragraph.inputValue()===passage);
  passed();

  phase='proposal, before and after review, explicit decision';
  const replacement='🚚 Preserve the tenant and the event key.';
  await action('propose').press('Enter');
  await field('replacement').fill(replacement);
  await dialogSave('suggestion.prepare','Submit proposal');
  await visible(action('inspect'));
  ensure(await paragraph.inputValue()===passage);
  await action('inspect').press('Enter');
  for(const text of [passage,replacement])await visible(modal.getByText(text,{exact:true}));
  ensure(await field('decision').inputValue()==='');
  const command=async words=>{
    await page.locator('#private-command').fill(words);
    await action('private-run').click();
  };
  async function reviewSuggestion(){
    await action('private-compare').click();
    for(const text of [passage,replacement])await visible(modal.getByText(text,{exact:true}));
    const proposal=await submitted('assistant.command',()=>command('review accepting this suggestion'));
    ensure(/^Confirm [a-z]+ [a-z]+$/.test(proposal.review));
    await visible(modal.getByText(/Confirm [a-z]+ [a-z]+/));
    return proposal.review;
  }
  phase='focus loss between spoken-style private challenge and permit suppresses dispatch';
  const phrase=await reviewSuggestion();
  let dispatched=0;
  const watch=req=>{if(req.url()===origin+'/api/workspace'&&req.postDataJSON()?.op==='assistant.commandConfirm')dispatched++};
  page.on('request',watch);
  // Deliver the real permit only after this window loses foreground authority.
  const intercept=async route=>{
    if(route.request().postDataJSON()?.op!=='assistant.command')return route.fallback();
    const response=await route.fetch();
    const reply=await response.json();
    if(reply.permit)await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    return route.fulfill({response});
  };
  await page.route(origin+'/api/workspace',intercept);
  const permitted=await submitted('assistant.command',()=>command(phrase));
  ensure(permitted.permit);
  await visible(page.locator('#alert').filter({hasText:'Window changed'}));
  await page.unroute(origin+'/api/workspace',intercept);
  ensure(dispatched===0&&await paragraph.inputValue()===passage);
  await action('inspect').click();
  const freshPhrase=await reviewSuggestion();
  const committed=await submitted('assistant.commandConfirm',()=>command(freshPhrase));
  ensure(dispatched===1&&committed.action.phase==='committed'&&committed.action.receiptId);
  page.off('request',watch);
  await visible(page.locator('[data-passage]').filter({hasText:'tenant and the event key'}));
  passed();

  phase='pointer comparison remains independent of private commands';
  await action('body-mode').click();
  await visible(paragraph);
  ensure(await paragraph.inputValue()===replacement);
  await paragraph.selectText();
  await page.locator('button[data-act=comment][data-i="'+index+'"]').click();
  await field('message').fill('Check the order of these fields.');
  await dialogSave('thread.create','Save');
  await action('propose').click();
  const wording='🚚 Preserve the tenant and the event key for every retry.';
  await field('replacement').fill(wording);
  await dialogSave('suggestion.prepare','Submit proposal');
  await action('inspect').click();
  await visible(modal.getByText(wording,{exact:true}));
  await field('decision').selectOption('accept');
  await dialogSave('suggestion.decide','Confirm decision');
  ensure(await paragraph.inputValue()===wording);
  passed();

  phase='search saved private work';
  await action('assistant').click();
  await action('settings').click();
  await modal.locator('[data-act=knowledge]').click();
  await field('query').fill('event key');
  const found=await submitted('knowledge.local',()=>submit('Search'));
  ensure(found.results[0].documentId===doc.documentId&&found.results[0].excerpt.includes('tenant'));
  await action('open-hit').click();
  await visible(page.locator('[data-passage]').filter({hasText:'tenant and the event key'}));
  passed();

  phase='private snapshots, reviewed reads and exact file recovery';
  await action('back-doc').click();
  await page.locator('[data-act=tab][data-i=files]').click();
  const fileAction=id=>page.locator('[data-file-act="'+id+'"]:visible').first();
  const source=page.locator('[data-file-editor]');
  await fileAction('import').click();
  const unsent=page.locator('form.fileForm');
  await unsent.locator('[name=name]').fill('review/pending.txt');
  await unsent.locator('[name=text]').fill('Unsubmitted private text');
  for(const [name,accept] of [['checkpoint',false],['save',false],['checkpoint',true]]){
    const choice=page.waitForEvent('dialog').then(async dialog=>{
      const expected=dialog.type()==='confirm'&&dialog.message().includes('snapshot form');
      if(accept&&expected)await dialog.accept();else await dialog.dismiss();
      ensure(expected);
    });
    await Promise.all([choice,action(name).click()]);
    if(!accept){
      ensure(await unsent.locator('[name=name]').inputValue()==='review/pending.txt');
      ensure(await unsent.locator('[name=text]').inputValue()==='Unsubmitted private text');
    }
  }
  await visible(page.locator('[name=nextStep]'));
  await page.locator('[data-act=tab][data-i=files]').click();
  for(const [kind,name,text] of [
    ['ticket','work/parcel.txt','Accept notifyParcel() payloads up to 9 MB'],
    ['contract','api/notify.txt','Maximum payload 3 MiB'],
    ['test','checks/limit.ts','test("boundary",()=>{})']
  ]){
    await fileAction('import').click();
    const form=page.locator('.fileForm');
    await form.locator('[name=name]').fill(name);
    await form.locator('[name=kind]').selectOption(kind);
    await form.locator('[name=text]').fill(text);
    await submitted('file.import',()=>form.locator('[type=submit]').click());
    await page.waitForFunction(text=>document.querySelector('[data-file-editor]')?.value===text,text);
  }
  const draftText='test("boundary",()=>{ /* check 3145729 bytes */ })';
  await source.fill(draftText);
  await submitted('file.saveDraft',()=>fileAction('save').click());
  await fileAction('diff').click();
  await visible(page.getByText(/3145729 bytes/).first());
  const fileLink=new URL(page.url()).hash;
  ensure(fileLink.includes('file='));
  await page.reload();
  await visible(source);
  ensure(await source.inputValue()===draftText&&new URL(page.url()).hash===fileLink);
  await page.locator('[data-act=tab][data-i=plan]').click();
  await action('engineering').click();
  const snapshotPlan=await submitted('assistant.prepare',()=>submit('Preview plan'));
  ensure(snapshotPlan.steps.length===3);
  let reading=await submitted('investigation.start',()=>action('engineering-start').click());
  while(reading.status==='running')reading=await submitted('investigation.get',()=>action('engineering-progress').click());
  ensure(reading.status==='complete');
  const proposal=await submitted('assistant.card',()=>action('engineering-card').click());
  ensure(proposal.text.includes('9000000 bytes')&&proposal.text.includes('3145728 bytes'));
  const created=await submitted('document.create',()=>action('engineering-save').click());
  ensure(created.documentId!==doc.documentId);
  await page.waitForFunction(()=>[...document.querySelectorAll('[data-block]')].some(x=>x.value.includes('9000000 bytes')));
  passed();

  phase='assistant task search';
  await action('assistant').click();
  const query=page.locator('#query');
  await query.fill('open '+title);
  const routed=await submitted('assistant.route',()=>query.press('Enter'));
  ensure(routed.choices.some(choice=>choice.taskId===task.taskId&&choice.projectId===project.id));
  passed();

  phase='unsent question on task switch';
  const draft='Check the replay budget';
  await query.fill(draft);
  await page.getByRole('button',{name:'Catch me up',exact:true}).click();
  await visible(action('choose'));
  ensure(await query.inputValue()===draft);
  let warned=false;
  page.once('dialog',async box=>{warned=box.type()==='confirm';await box.dismiss()});
  await action('choose').click();
  ensure(warned&&await query.inputValue()===draft);
  await query.fill('');
  passed();

  phase='opt-in lab and incident';
  await action('settings').click();
  await action('relay').click();
  const lab=await dialogSave('lab.seed','Open fictional lab');
  ensure(lab.projectId&&lab.projectId!==project.id);
  await layout(page,phone,'.uchart','.ugraph');
  await snapshot('live-incident-mobile');
  await page.setViewportSize(desktop);
  await snapshot('live-incident');
  const tab=id=>page.locator('[data-act=tab][data-i='+id+']');
  const area=id=>page.locator('[data-act=area][data-i='+id+']');
  await tab('update').click();
  await action('prepare').click();
  await dialogSave('flow.saveDraft','Prepare unsent draft');
  const update=page.locator('#update');
  await page.waitForFunction(()=>document.querySelector('#update')?.value.includes('INC-42'));
  const text=await update.inputValue();
  ensure(text.includes('2400 ms')&&!protectedText.test(text)&&!protectedText.test(await page.locator('body').innerText()));
  passed();

  phase='retry simulation, review and resuming incident';
  await area('feature').click();
  await action('more').click();
  await action('more').click();
  const check=await submitted('flow.simulate',()=>action('simulate').click());
  ensure(check.total===12&&check.budget===10&&check.summary.includes('2/3'));
  await action('rfc').click();
  await dialogSave('document.create','Create design');
  const slider=page.locator('[data-figure] input');
  await visible(slider);
  ensure(await slider.inputValue()==='4');
  if(capture){
    await page.locator('p[data-passage]').first().locator('..').locator('button[data-act=comment]').click();
    await field('message').fill('The second delay takes us over budget. Can we use a two-second base and leave room for the final request?');
    await dialogSave('thread.create','Save');
    await visible(page.locator('mark').first());
    await snapshot('live-review');
    await page.setViewportSize(phone);
    await snapshot('live-review-mobile');
    await page.setViewportSize(desktop);
  }
  await slider.fill('2');
  ensure(await page.locator('[data-figure] output').innerText()==='6s / 10s');
  await action('body-mode').click();
  ensure(await slider.inputValue()==='4');
  await action('back-doc').click();
  await area('incident').click();
  await tab('update').click();
  ensure(await update.inputValue()===text);
  passed();

  phase='dark workspace and MCP metadata discovery';
  ensure(await page.locator('#studio').evaluate(el=>getComputedStyle(el).colorScheme==='dark'));
  await action('settings').click();
  await modal.locator('[data-act=mcp]').click();
  await visible(page.locator('#sourceList strong').first());
  await field('query').fill('Argus p95 latency');
  await submit('Rank capabilities');
  await visible(page.locator('#sourceList strong').first());
  ensure(await page.locator('#sourceList strong').first().innerText()==='read_monitoring');
  await modal.getByRole('button',{name:'Useful',exact:true}).first().click();
  await visible(modal.locator('[aria-pressed=true]'));
  await submit('Refresh sources');
  await visible(modal.locator('[aria-pressed=true]'));
  await page.keyboard.press('Escape');
  passed();

  phase='confirmed parallel read plan';
  await action('settings').click();
  const plan=await submitted('assistant.plan',()=>modal.locator('[data-act=plan-reads]').click());
  ensure(plan.steps.length===6);
  let investigation=await submitted('investigation.start',()=>action('start-reads').click());
  for(let i=0;i<24&&investigation.status==='running';i++)
    investigation=await submitted('investigation.get',()=>action('read-progress').click());
  ensure(investigation.status==='complete'&&investigation.calls===6);
  await visible(modal.locator('details').first());
  await page.keyboard.press('Escape');
  passed();

  if(voice){
    phase='hands-free voice with file input';
    await tab('checkpoint').click();
    await value('nextStep','Kai Liu is the on-call engineer for the delivery incident INC-42.');
    await submitted('work.save',()=>action('save').click());
    await page.getByRole('button',{name:'Discuss with AI',exact:true}).click();
    await visible(page.locator('#attach'));
    ensure(await page.locator('#attach').isChecked());
    if(capture){
      ensure(await page.evaluate(validStage));
      await snapshot('live-assistant');
      await page.setViewportSize(phone);
      await snapshot('live-assistant-mobile');
      ensure(await page.evaluate(validStage));
      await page.setViewportSize(desktop);
    }
    page.once('dialog',dialog=>dialog.accept());
    await action('conversation').click();
    await page.waitForFunction(()=>window.meters.started>=2,null,{timeout:80000});
    const metrics=await page.evaluate(()=>window.meters);
    ensure(metrics.finished===1&&metrics.played===1&&metrics.ended===1);
    ensure((await page.locator('.bubble.assistant').innerText()).includes('Kai Liu'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>window.meters.ended===window.meters.started);
    ensure(await page.locator('#query').isEnabled());
    passed();

    phase='dictation controls and cancellation on blur';
    await action('record').click();
    await page.waitForFunction(()=>window.meters.started===3);
    ensure(await page.locator('#attach').isDisabled()&&await page.locator('#talk').isDisabled());
    await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    await page.waitForFunction(()=>window.meters.ended===3);
    ensure(await page.locator('#attach').isEnabled()&&await page.locator('#talk').isEnabled());
    ensure(await page.locator('#query').inputValue()==='');
    passed();
  }

  phase='public reports without private work';
  const guest=await freshPage();
  await guest.goto(origin+'/#harbor');
  await visible(guest.locator('.report'));
  ensure(await guest.locator('.report').evaluate(el=>getComputedStyle(el).colorScheme==='dark'));
  const filter=guest.getByLabel('Filter by team');
  await filter.selectOption('routing');
  ensure(await guest.locator('.rp-job[open]').count()===3);
  await guest.getByLabel('Find an engineer or task').fill('luca');
  ensure(await guest.locator('.rp-job[open]').count()===1);
  await layout(guest,phone,'.report');
  await guest.goto(origin+'/#checks');
  await guest.getByRole('button',{name:'Worker isolation',exact:true}).click();
  await visible(guest.getByText('Local worker isolation',{exact:true}));
  await layout(guest,phone,'.report');
  await guest.goto(origin+'/#workspace');
  await visible(guest.getByRole('heading',{name:'Open your private workspace'}));
  const documentText=await guest.locator('body').innerText();
  ensure(![name,title,question].some(text=>documentText.includes(text)));
  await guest.context().close();
  passed();
}

async function verify(){
  process.umask(0o077);
  const chromium=tools();
  const localBrowser=chromium.executablePath();
  const home=mkdtempSync(join(realpathSync('/tmp'),'rig-browser-'));
  process.env.TMPDIR=home;
  const env={HOME:home,HARNESS_HOME:join(home,'profile'),TMPDIR:home,LANG:'C',
    PATH:dirname(process.execPath)+':'+process.env.PATH,npm_config_offline:'true'};
  let browser,child,closed;
  const version={};
  const stop=()=>{child?.kill('SIGTERM');void browser?.close()};
  for(const sig of ['SIGINT','SIGTERM','SIGHUP'])process.once(sig,stop);
  try{
    const audio=[];
    if(voice){
      phase='local speech prerequisites';
      const {voiceReady,speak}=await import('./voice.ts');
      ensure(voiceReady());
      const wav=await speak('Who is the on call engineer for the delivery incident?');
      const padded=Buffer.concat([wav,Buffer.alloc(64000)]);
      padded.writeUInt32LE(padded.length-8,4);padded.writeUInt32LE(padded.length-44,40);
      const file=join(home,'question.wav');
      writeFileSync(file,padded,{flag:'wx',mode:0o600});
      audio.push('--use-fake-device-for-media-stream','--use-file-for-fake-audio-capture='+file,'--mute-audio');
    }
    phase='opening disposable Chrome or Chromium';
    browser=await chromium.launch({headless:true,env,
      ...(existsSync(localBrowser)?{executablePath:localBrowser}:{channel:'chrome'}),
      args:[...audio,'--disable-background-networking','--disable-component-update',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
    version.chromium=browser.version();
    phase='starting local installer';
    child=spawn('./install',['--local',voice?'--voice':'--no-voice','--no-open','--mcp-manifest',fileURLToPath(new URL('fixtures/lab/mcp.json',repo))],{
      cwd:repo,env:voice?{...env,HOME:process.env.HOME}:env,stdio:['ignore','pipe','pipe'],timeout:voice?145000:90000
    });
    closed=once(child,'close');
    await run(browser,await ready(child,closed));
    phase='cleanup';
  }finally{
    child?.kill('SIGTERM');
    try{
      await browser?.close();
      if(closed)ensure((await closed)[0]===0);
    }finally{
      for(const sig of ['SIGINT','SIGTERM','SIGHUP'])process.off(sig,stop);
      rmSync(home,{recursive:true,force:true});
    }
  }
  console.log(JSON.stringify({schema:1,synthetic:true,...version,viewports:[desktop,phone],checks,passed:true},null,2));
}

if(process.argv.length!==3||!['--voice','--run','--adaptive','--screens'].includes(process.argv[2])){
  console.error('Usage: node scripts/verify-browser.mjs --run | --voice | --adaptive | --screens');
  process.exitCode=2;
}else{
  try{await verify()}
  catch(error){
    const line=error?.stack?.match(/verify-browser\.mjs:(\d+):/g)?.slice(0,3);
    console.error(JSON.stringify({synthetic:true,checks,failed:phase,line,passed:false},null,2));
    process.exitCode=1;
  }
}
