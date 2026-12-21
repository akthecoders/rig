// Included by the disposable installer exercise only. All provider calls
// terminate at this process and all records live in its temporary profile.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';

export async function verifySources({env,origin,key,call,assignment,project,settingsApi,openBrowser}){
  const methods=[],notices=[];
  let revisions=0;
  const bridge=createServer(async(req,res)=>{
    assert.equal(req.headers.authorization,undefined);
    assert.equal(req.headers.cookie,undefined);
    if(req.method==='GET'&&req.url==='/rig/v1/revisions'){
      revisions++;
      const remote={commit:'c'.repeat(40),ref:'main',observedAt:Date.now()-500};
      return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({version:1,repository:'Daylist',remote}));
    }
    assert.equal(req.url,'/mcp');assert.equal(req.method,'POST');
    const received=[];
    for await(const chunk of req)received.push(chunk);
    const body=Buffer.concat(received).toString(),{method,id,params}=JSON.parse(body);
    assert.doesNotMatch(body,/Daylist|TODO-17|confidential|history|projectId|workItemId|no-matches|catalog retention/i);
    methods.push(method);
    if(method==='notifications/initialized')return res.writeHead(202).end();
    const uri='catalog://local/retention',roster='catalog://local/roster',mimeType='text/plain';
    assert.doesNotMatch(body,/Redwood|Sable|Who owns/i);
    const replies={
      initialize:{protocolVersion:'2025-11-25',serverInfo:{name:'lab',version:'1'},capabilities:{resources:{}}},
      'resources/list':{resources:[{name:'Retention terms',uri,mimeType},{name:'Redwood ownership',uri:roster,mimeType}]},
      'resources/templates/list':{resourceTemplates:[]},
      'resources/read':{contents:[params?.uri===roster?{uri:roster,mimeType,text:'No match here.\n\nRedwood is owned by Sable.'}:{uri,mimeType,text:'Retention terms: 35 days for pick lists.\n<span>untrusted</span>'}]}
    };
    if(method==='resources/read')assert.ok([uri,roster].includes(params.uri));
    assert.ok(Object.hasOwn(replies,method));
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({id,jsonrpc:'2.0',result:replies[method]}));
  });
  bridge.listen(0,'127.0.0.1');
  await once(bridge,'listening');
  const {port}=bridge.address();
  let page;
  try{
    const {scope,edit}=await assignment();
    const projectId=project();
    const {config,revision}=await settingsApi('settings');
    config.connectors=[{id:'catalog',url:'http://127.0.0.1:'+port+'/mcp',protocol:'legacy'}];
    await settingsApi('configure',{config,revision,tokens:{},active:[]});
    const {workItemId,taskId,sessionId}=scope;
    const goal=await call('goal.open',{...edit,outcome:'Confidential retention',criteria:[{type:'research',query:'retention terms'}]});
    const ref={...scope,goalId:goal.goalId};
    const bind=async(kind,name)=>{
      const {previewId}=await call('context.preview',{kind,name});
      return (await call('context.apply',{previewId})).source;
    };
    const repo=await bind('repo','Daylist');
    await bind('service','Build reports');
    const newer=await call('session.open',{workItemId,taskId});
    const result=await openBrowser();
    page=result.page;
    const ops=[];
    page.on('response',response=>{
      if(response.url()===origin+'/api/workspace'){
        const op=response.request().postDataJSON()?.op;
        if(op)ops.push(op);
        if(response.status()>=400)notices.push([op,response.status()]);
      }
    });
    const ad=(name,id)=>page.locator('[data-ad-action="'+name+'"]'+(id?'[data-id="'+id+'"]':'')).first();
    const act=async(name,id)=>{
      await ad(name,id).click();
      await page.locator('.ad-body[aria-busy="false"]').waitFor();
      assert.deepEqual(notices,[],name);
    };
    const openTab=async()=>{
      await page.locator('[data-act=tab][data-i=plan]').first().click();
      await page.locator('[data-act=adaptive-goals]').first().waitFor();
    };
    const privateCommand=async text=>{
      if(!await page.locator('#private-command').isVisible())await page.keyboard.press('Control+Shift+L');
      await page.locator('#private-command').fill(text);
      const response=page.waitForResponse(row=>row.url()===origin+'/api/workspace'&&row.request().postDataJSON().op==='assistant.command');
      await page.locator('[data-act=private-run]').click();
      return (await response).json();
    };
    await page.goto(origin+'/#key='+key);
    await page.locator('[data-act=workspace]').first().waitFor();
    await page.goto(origin+'/#workspace/'+[projectId,workItemId,taskId,newer.sessionId].join('/')+'?tab=plan');
    await page.locator('[data-act=adaptive-goals]').first().waitFor();
    await privateCommand('List projects');
    await page.locator('#private-command:visible').waitFor();
    const cleared=page.waitForResponse(row=>row.url()===origin+'/api/workspace'&&row.request().postDataJSON().op==='assistant.endDrive');
    await page.keyboard.press('Escape');
    assert.ok((await cleared).ok());
    await page.locator('#private-command').waitFor({state:'detached'});
    const before=ops.length;
    await privateCommand('List assignments');
    await page.getByText(/Incoming assignments\./).first().waitFor();
    const answer=await privateCommand('Open assignment one');
    assert.equal(answer.selectTask?.sessionId,sessionId);
    await page.waitForURL(url=>url.hash.includes(sessionId));
    assert.ok(!ops.slice(before).includes('session.open'));
    await openTab();
    const handoff=ops.length;
    assert.equal((await privateCommand('Open goals panel')).display.page,'goals');
    await ad('goal-open',goal.goalId).waitFor();
    assert.ok(ops.slice(handoff).includes('assistant.endDrive'));
    assert.ok(!ops.slice(handoff).includes('session.open'));
    await act('goal-open',goal.goalId);
    const filter=page.locator('[name=resourceFilter]');
    await filter.fill('no-matches');
    await act('goal-options');await act('goal-connectors');
    await page.getByText(/No matching text resources/).waitFor();
    assert.equal(await ad('goal-resource-read').count(),0);
    await filter.fill('  Catalog retention  ');
    await act('goal-options');await act('goal-connectors');
    await ad('goal-resource-read').waitFor();
    await filter.fill('catalog retention terms');
    await ad('goal-resource-read').waitFor({state:'detached'});
    await act('goal-options');
    await act('goal-connectors');
    await ad('goal-resource-read').waitFor();
    assert.equal(methods.filter(m=>m==='resources/read').length,0);
    await act('goal-resource-read');
    const text=page.locator('[data-goal-options] pre');
    assert.match(await text.textContent(),/<span>untrusted<\/span>/);
    assert.equal(await text.locator('span').count(),0);
    await act('goal-resource-save');
    await ad('goal-resource-remove').waitFor();
    await act('goal-preview');await act('goal-start');
    await ad('goal-resource-remove').waitFor();
    const current=await call('goal.get',ref);
    assert.equal(current.resources.length,1);
    assert.match(current.results[0].evidence.map(row=>row.excerpt).join(' '),/35 days/);
    await act('goal-resource-remove');await act('goal-resource-forget');
    await ad('goal-resource-remove').waitFor({state:'detached'});
    assert.equal((await call('goal.get',ref)).resources,undefined);
    await act('pane','context');
    await act('revision-open');
    const form=page.locator('[data-ad-form=revision-preview]'),field=name=>form.locator('[name="'+name+'"]');
    await field('repositorySourceId').selectOption(repo.id);
    await field('port').fill(String(port));await field('ref').fill('main');
    await field('watch').check();
    await form.locator('[type=submit]').click();
    await ad('revision-apply').waitFor();
    assert.equal((await call('context.revisionStatus')).running,false);
    await act('revision-apply');
    await ad('revision-stop').waitFor();
    assert.equal((await call('context.revisionStatus')).running,true);
    await act('revision-stop');
    await page.getByText('Revision watch stopped.').first().waitFor();
    assert.equal((await call('context.revisionStatus')).running,false);
    await act('pane','research');
    const askForm=page.locator('[data-ad-form=research-ask]');
    const chooseScope=askForm.locator('[name=projectScope]');
    const question=async expected=>{
      await askForm.locator('[name=question]').fill(expected?'retention':'Who owns Redwood?');
      const opened=page.waitForResponse(row=>row.url()===origin+'/api/workspace'&&row.request().postDataJSON().op==='research.open');
      await askForm.locator('[type=submit]').click();
      const query=await opened;
      assert.equal(query.request().postDataJSON().projectId,expected);
      assert.ok(query.ok());
      if(!expected){
        const sourcesForm=page.locator('[data-ad-form=research-sources]');
        await sourcesForm.locator('[name=resourceFilter]').fill('Redwood');
        const before=methods.length;
        await sourcesForm.locator('[type=submit]').click();
        await ad('research-discover').waitFor();
        assert.equal(methods.length,before);
        await act('research-discover');
        await act('research-resource-read');
        const text=page.locator('[data-research-resources] pre');
        await text.filter({hasText:'Redwood is owned by Sable.'}).waitFor();
        assert.equal((await text.innerText()).includes('No match here'),false);
        await act('research-resource-dismiss');
        assert.equal(await text.count(),0);
        console.log('Research · Chrome listed only after consent and read one source without sending the question.');
      }
      await act('research-stop');
    };
    assert.equal(await chooseScope.inputValue(),'project');
    await question(projectId);
    await chooseScope.selectOption('all');
    await question(undefined);
    const beforeText='a🙂\r\nquota=1\r\nquota=1\r\nlast';
    const {fileId}=await call('file.import',{...scope,name:'limits.py',kind:'source',text:beforeText});
    await act('pane','delivery');
    await act('change-start');
    const card=key=>page.locator('[data-ad-form="'+key+'"]');
    const submit=name=>card(name).locator('[type=submit]').click();
    await card('change-open').locator('[value="'+fileId+'"]').check();
    await submit('change-open');
    await act('change-focus');
    for(const bound of ['startLine0','endLine0'])await card('change-focus-open').locator('[name="'+bound+'"]').fill('3');
    await submit('change-focus-open');
    await ad('change-unfocus').waitFor();
    const target=card('change-preview').locator('[name=slot0]');
    assert.equal(await target.inputValue(),'quota=1\n');
    await target.fill('quota=3\nmax=3\n');
    await submit('change-preview');
    await act('change-edit');
    assert.equal(await target.inputValue(),'quota=3\nmax=3\n');
    await submit('change-preview');
    await act('change-save');
    const afterText=beforeText.replace('quota=1\r\nlast','quota=3\r\nmax=3\r\nlast');
    assert.equal((await call('file.open',{...scope,fileId})).text,afterText);
    console.log('Web · Escape ended private commands. Project and account searches stayed separate. A focused edit preserved identical neighboring lines and CRLF.');
    assert.deepEqual(result.errors,[]);
    assert.deepEqual(notices,[]);
    console.log('Web · Resumed original intake, reviewed untrusted text, kept and removed private evidence, started and stopped a revision watch.');
    await page.close();
    page=undefined;
    const sources=(await call('context.list')).sources;
    const order=kind=>sources.findIndex(r=>r.kind===kind)+1;
    const focus={version:1,ranges:[{fileId,startLine:3,endLine:4}]};
    const commands=['open Daylist tasks','/do list assignments','/do open assignment one','/do review my assignment',
      '/do open research panel','/do open goals panel','/goal 1','/goal options catalog retention','/goal connectors','/goal resource 1','/goal keep-resource confirm',
      '/goal forget-resource 1','/goal forget-resource confirm','/context-map',
      '/context-map revisions '+order('service')+' '+order('repo')+' '+port+' main watch 20 45',
      '/context-map revisions-apply confirm','/context-map revisions-status','/context-map revisions-stop confirm',
      '/research Who owns Redwood?','/research sources Redwood','/research discover confirm','/research resource 1 confirm',
      '/delivery change-open '+JSON.stringify({fileIds:[fileId],focus,instruction:'Review limits.'}),'/quit'];
    const client=spawn('./rig',['studio'],{env,cwd:new URL('../',import.meta.url),timeout:20000});
    let output='';
    client.stdout.on('data',chunk=>output+=chunk);
    client.stderr.resume();
    client.stdin.end(commands.join('\n')+'\n');
    const [exit]=await once(client,'close');
    assert.equal(exit,0);
    assert.deepEqual(output.split('\n').filter(line=>/^  !/.test(line)),[]);
    assert.match(output,/assignment plan/i);
    assert.match(output,/Private Research · \/research QUESTION/);
    assert.match(output,/Opening the goals panel/);
    assert.match(output,/35 days/);
    assert.match(output,/Selected lines 3 through 4/);
    assert.match(output,/Revision watch stopped/);
    assert.equal((await call('context.revisionStatus')).running,false);
    assert.equal((await call('goal.get',ref)).resources,undefined);
    assert.equal((await call('work.get',{workItemId,taskId})).sessions.length,2);
    assert.equal(revisions,2);
    assert.match(output,/Redwood is owned by Sable/);
    assert.equal(methods.filter(m=>m==='resources/read').length,4);
    console.log('Studio · Same original intake, one explicit resource read, local removal, and one watched revision preview.');
  }catch(error){
    if(page&&!page.isClosed())console.error('Workspace responses',notices,'·',await page.locator('.ad-banner').first().textContent({timeout:300}).catch(()=>''));
    throw error;
  }finally{bridge.closeAllConnections();bridge.close()}
}
