import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawn,spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {once} from 'node:events';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {Data} from '../src/contracts.ts';
import {frame,matches,type View} from '../src/studio-terminal.ts';

const rig=fileURLToPath(new URL('../rig',import.meta.url));
test('Studio screen · slash disambiguation, safe text, narrow scrolling and no input history',()=>{
  const actions=[{cmd:'/docs',label:'Documents'},{cmd:'/doc',label:'Designs'},{cmd:'/doc 1',label:'Open'}];
  assert.deepEqual(matches(actions,'/doc').map(a=>a.cmd),['/doc','/docs','/doc 1']);
  assert.deepEqual(matches(actions,'private text'),[]);
  const screen:View={project:'Parcel',identity:'Feature · DEV-7',kind:'feature',title:'Deliver once',revision:'r2',
    status:'Local daemon',shortcuts:'/note  Draft   /save  Checkpoint',actions,
    lines:[{text:'\x1b]52;c;example\x07\u202e'},{text:'review '.repeat(180)+'END'}]};
  const editor={input:'',cursor:0,scroll:0,selected:0,busy:false};
  const wide=frame(screen,editor,100,28);
  assert.doesNotMatch(wide.output,/\x1b\]|\x07|\u202e/);
  assert.match(wide.output,/▄▄▄▄/);
  assert.ok(wide.output.startsWith('\x1b[0;48;5;233m'));
  assert.ok(!wide.output.includes('\x1b[0m'));
  const narrow=frame(screen,{...editor,scroll:999},40,13);
  const text=narrow.output.replace(/\x1b\[[0-9;]*[a-zA-Z]/g,'');
  assert.equal(text.split('\r\n').length,13);
  assert.ok(text.split('\r\n').every(row=>row.length<=40));
  assert.match(text,/Parcel.*DEV-7/);
  assert.match(text,/END/);
  assert.match(text,/PgUp/);
  assert.match(frame(screen,{...editor,input:'/doc',cursor:4},90,24).output,/Designs/);
  assert.doesNotMatch(frame(screen,editor,90,24).output,/Designs/);
});

test('Rig entry points · terminal, stdin Mac transport, abrupt restart and receipt reconciliation',{timeout:45_000},async()=>{
  const dir=mkdtempSync('/tmp/rig-studio-'),home=join(dir,'home'),outside=join(dir,'launch');
  mkdirSync(outside);writeFileSync(join(outside,'canary'),'unrelated');
  const env={PATH:process.env.PATH,HOME:dir,HARNESS_HOME:home,NO_COLOR:'1'};
  let child:ReturnType<typeof spawn>|undefined;
  async function start(){
    child=spawn(rig,['daemon'],{env,cwd:outside,stdio:['ignore','pipe','pipe']});
    await new Promise<void>((yes,no)=>{
      let stderr='';child!.stderr!.on('data',b=>stderr+=b);
      child!.once('exit',()=>no(Error(stderr)));child!.stdout!.once('data',()=>yes());
    });
  }
  async function stop(hard=false){
    if(child?.exitCode===null&&child.signalCode===null){
      const done=once(child,'exit');child.kill(hard?'SIGKILL':'SIGTERM');await done;
    }
  }
  function issue(mode:string,input:string){
    const r=spawnSync(rig,[mode],{cwd:outside,env,input,encoding:'utf8',timeout:15_000});
    assert.equal(r.status,0,r.stderr||String(r.error));return r.stdout;
  }
  function run(...lines:string[]){
    const out=issue('studio',lines.join('\n')+'\n/quit\n');
    assert.doesNotMatch(out,/^  !/m,out);return out;
  }
  function bridge(operation:string,input:object={},projectId?:string){
    const r=JSON.parse(issue('rpc',JSON.stringify({operation,projectId,input})));
    assert.equal(r.ok,true,JSON.stringify(r));return r.result;
  }
  try{
    await start();
    const first=run('/lab','/ask open DEV-284','/voice','/ask','/open 1','/read','/try exponential 2','/try exponential 4','/try fixed 4','/try exponential 2',
      '/design','/confirm','/comment 4 How long will the retries take?','/suggest','/note Check release notes.','/brief','/open 2','/read','/update','/confirm',
      '/build','/work 1','/delay 4','/strategy fixed','/check','/page','/work 1','/attention','/unseen','/home');
    assert.doesNotMatch(first,/\x1b/);
    assert.match(first,/Choose feature work[\s\S]*Check release notes\.[\s\S]*Discussion 1 open attached[\s\S]*2\/3 simulated checks[\s\S]*3\/3 simulated checks/);
    assert.match(first,/Choose incident work[\s\S]*Unsent update/);
    assert.ok(first.includes('./rig start --voice')&&first.includes('microphone access in the browser'));
    assert.doesNotMatch(first,/Triage my page|Text sample/i);
    for(const text of ['6s waiting','12s waiting','8s waiting','proposal','7.5× baseline','unsent','Draft saved locally','Needs attention','Unseen changes'])assert.ok(first.toLowerCase().includes(text.toLowerCase()),first);
    const commands=run('/capabilities goal','/do open project Relay','/do resume DEV 284','/do what is on screen',
      '/do set next step to avoid this change','/do dismiss review','/do show projects','/clear');
    assert.match(commands,/goal.open.*review/);
    assert.match(commands,/DEV-284/);
    assert.match(commands,/No.*approved/);
    assert.doesNotMatch(commands,/unavailable here|Invalid identifier/);
    const old=bridge('project.list');
    await stop(true);await start();
    const {contextId,projects,pending}=bridge('project.list');
    assert.notEqual(contextId,old.contextId);assert.deepEqual(pending,[]);
    const p=projects[0].id,items=bridge('work.list',{contextId},p).items;
    const scope=(i:number)=>({workItemId:items[i].workItemId,taskId:items[i].taskId,contextId});
    const recovered=bridge('work.get',scope(0),p);
    assert.equal(recovered.drafts[0].body.nextStep,'Check release notes.');
    const inc=bridge('work.get',scope(1),p);
    const updates=bridge('flow.list',{...scope(1),sessionId:inc.sessions[0].sessionId},p);
    assert.match(updates.drafts[0].payload.text,/2400/);
    const review=run('/open 1','/docs','/doc 1','/do list threads','/do read thread one','/reply Please clarify the total.','/suggest','/accept','/history');
    assert.match(review,/v2/);assert.match(review,/Discussion 1 open attached/);
    const sessionId=bridge('session.open',scope(0),p).sessionId;
    const binding={...scope(0),sessionId};
    const [doc]=bridge('document.list',binding,p).documents;
    assert.equal(doc.revision,'2');
    const [thread]=bridge('thread.list',{...binding,documentId:doc.documentId},p).threads;
    assert.equal(thread.threadRevision,'3');assert.equal(thread.status,'open');
    const manual=run('/open 1','/blank Rollback','/append Check the release first','/publish-local','/comment 1 Clarify','/suggest Check the release status','/reject');
    assert.match(manual,/Rollback/);
    const hiddenComparison=issue('studio',['/open 1','/blank Follow-up','/append Time the next release','/publish-local',
      '/comment 1 Which clock?','/suggest Include an exact timestamp','/inspect','/history','/accept','/inspect','/reject','/quit',''].join('\n'));
    assert.match(hiddenComparison,/Inspect a current suggestion first/);
    assert.equal(hiddenComparison.match(/Review before \/accept or \/reject/g)?.length,3);
    assert.equal(hiddenComparison.match(/^  !/gm)?.length,1);
    const {id}=bridge('project.add',{contextId,root:outside,name:'Dispatch'});
    const item=bridge('work.create',{contextId,kind:'feature',title:'Design carrier alerts',reference:'DEV-284'},id);
    bridge('task.create',{contextId,workItemId:item.workItemId,expectedRevision:'1',target:'checkout',objective:'Only one notification'},id);
    const local=run('open Dispatch carrier','/open 1','/help','/docs','/read','/design');
    assert.match(local,/Only one notification/);
    assert.match(local,/needs the matching fictional Relay task/);
    assert.match(local,/\/updates\s+Unread incidents/);
    assert.doesNotMatch(local,/\/(?:try exponential|design|update|plan|who|catalog|read)\b/);
    const change=run('open Dispatch carrier','/open 1','/preferences learn on',
      '/file-import ticket ["spec/brief","Accept up to 6 MB"]',
      '/file-import contract ["spec/current","Maximum upload 2 MiB"]',
      '/file-import test ["checks/limit.ts","old"]','/file-edit 0:3 "new"','/do show diff','/do describe this screen',
      '/files','/do describe this screen','/file-text',
      '/prepare design','/start','/progress','/proposal compact','/preferences keep expanded','/save-proposal','/preferences forget all');
    assert.match(change,/6000000 bytes.*exceeds.*2097152 bytes/);
    assert.match(change,/\+new/);
    const shown=change.split('Rig screen · structure and checked references');
    assert.equal(shown.length,3);
    assert.match(shown[1],/checks\/limit\.ts, diff, \d+ UTF-16 units selected/);
    assert.doesNotMatch(shown[2],/UTF-16 units selected|source (?:editor|diff)/i);
    const goals=run('open Dispatch carrier','/open 1','/goal new Check maximum upload','/goal preview',
      '/goal run confirm','/goal report','/goal save-report confirm','/goals','/research upload','/research stop');
    assert.match(goals,/Investigation · Check maximum upload/);
    assert.match(goals,/Maximum upload 2 MiB/);
    assert.match(goals,/Research session ended/);
    const created=bridge('work.create',{contextId,kind:'feature',title:'Galvanic rollout'},id);
    const {workItemId}=created;
    const createdTask=bridge('task.create',{contextId,workItemId,expectedRevision:'1',target:'checkout',objective:'Isolate drafts'},id);
    const base={contextId,workItemId,taskId:createdTask.taskId};
    const current={...base,sessionId:bridge('session.open',base,id).sessionId};
    const {documentId}=bridge('document.create',{...current,title:'Launch',expectedRevision:'0'},id);
    const drafts=()=>bridge('work.get',base,id).drafts;
    const edits=()=>bridge('document.get',{...current,documentId},id).drafts;
    for(const text of ['alpha','beta']){
      bridge('work.saveDraft',{...current,expectedRevision:'0',baseRevision:'0',patch:{nextStep:text}},id);
      bridge('document.saveDraft',{...current,documentId,title:'Launch',expectedRevision:'0',baseRevision:'1',
        blocks:[{type:'paragraph',text}]},id);
    }
    const firstDrafts=drafts(),firstEdits=edits();
    const denied=issue('studio','open Dispatch Galvanic\n/work 1\n/note never\n/docs\n/doc 1\n/append never\n/quit\n');
    assert.match(denied,/Choose the draft to edit with \/checkpoint-drafts N/);
    assert.match(denied,/Choose the draft to edit with \/document-drafts N/);
    assert.deepEqual(drafts(),firstDrafts);assert.deepEqual(edits(),firstEdits);
    const selected=run('open Dispatch Galvanic','/work 1','/checkpoint-drafts','/checkpoint-drafts 2','/note chosen',
      '/docs','/doc 1','/document-drafts','/document-drafts 2','/append chosen','/task','/docs','/doc 1','/append resumed');
    for(const row of firstDrafts.concat(firstEdits))assert.ok(selected.includes(row.draftId));
    assert.equal(drafts().find((d:Data)=>d.draftId===firstDrafts[1].draftId).body.nextStep,'chosen');
    assert.equal(drafts().find((d:Data)=>d.draftId===firstDrafts[0].draftId).revision,'1');
    assert.equal(edits().find((d:Data)=>d.draftId===firstEdits[0].draftId).revision,'1');
    assert.equal(edits().find((d:Data)=>d.draftId===firstEdits[1].draftId).revision,'3');
    assert.equal(readFileSync(join(outside,'canary'),'utf8'),'unrelated');
  }finally{await stop();rmSync(dir,{recursive:true,force:true})}
});

test('private pairing IDs require an explicit interactive command and clear from the rich terminal',async t=>{
  const binary=['/opt/homebrew/bin/tmux','/usr/local/bin/tmux','/usr/bin/tmux'].find(path=>existsSync(path));
  if(!binary)return t.skip('Requires a private tmux server.');
  const home=mkdtempSync('/tmp/rig-pair-'),root=join(home,'project');
  mkdirSync(root);
  const env={HOME:home,PATH:process.env.PATH,LANG:'en_US.UTF-8',LC_ALL:'en_US.UTF-8',
    SHELL:'/bin/sh',TMUX_TMPDIR:home,HARNESS_HOME:join(home,'rig')};
  const daemon=spawn(rig,['daemon'],{env,cwd:home});
  try{
    await Promise.race([once(daemon.stdout,'data'),once(daemon,'exit').then(()=>{throw Error('Daemon failed to start')})]);
    const project=spawnSync(rig,['add',root,'Reading list'],{env,cwd:home,encoding:'utf8',timeout:10000});
    assert.equal(project.status,0);
    const projectId=JSON.parse(project.stdout).id;
    assert.ok(typeof projectId==='string');
    const pipe=spawnSync(rig,['studio'],{env,cwd:home,encoding:'utf8',timeout:15000,
      input:'/project 1\n/pairing\n/quit\n'});
    assert.equal(pipe.status,0);
    assert.match(pipe.stdout,/private interactive terminal/);
    assert.ok(!pipe.stdout.includes(projectId));
    for(const mode of ['plain','rich']){
      const socket=join(home,mode+'.sock');
      const tmux=(...args:string[])=>{
        const run=spawnSync(binary,['-S',socket,'-f','/dev/null',...args],{env,cwd:home,encoding:'utf8',timeout:4000});
        assert.equal(run.status,0,'Temporary terminal unavailable');
        return run.stdout;
      };
      async function wait(step:string,ok:(s:string)=>boolean){
        for(let n=0;n<100;n++){
          const output=tmux('capture-pane','-p','-t',mode);
          if(!output.includes('Working…')&&ok(output))return output;
          await new Promise(resolve=>setTimeout(resolve,40));
        }
        throw Error(mode+' terminal did not reach '+step);
      }
      const send=(value:string)=>{tmux('send-keys','-t',mode,'-l',value);tmux('send-keys','-t',mode,'Enter')};
      try{
        tmux('new-session','-d','-x','116','-y','46','-s',mode,'-c',home,
          '/usr/bin/env',...(mode==='plain'?['RIG_PLAIN=1']:[]),rig,'studio');
        await wait('ready',text=>text.includes(mode==='rich'?'Ctrl+D quit':'›'));
        if(mode==='plain')send('/new 1 feature Retain the order');
        await wait('assigned',text=>text.includes('Retain the order')&&text.includes(mode==='rich'?'opens or resumes':'/work N to resume'));
        send('/open 1');
        await wait('selected',text=>text.includes(mode==='rich'?'· session':'Checkpoint'));
        send('/pairing');
        const result=await wait('IDs',text=>text.includes('profileId ')&&text.includes('sessionId '));
        assert.ok(result.includes(projectId)&&result.includes('checkoutGeneration 1'));
        assert.ok(!result.includes('contextId')&&!result.includes(root));
        if(mode==='rich'){
          tmux('send-keys','-t',mode,'Escape');
          await wait('clear',text=>!text.includes('profileId ')&&!text.includes(projectId));
        }else assert.ok(result.includes('scrollback'));
      }finally{if(existsSync(socket))tmux('kill-session','-t',mode)}
    }
  }finally{
    if(daemon.exitCode===null&&daemon.signalCode===null){
      const done=once(daemon,'exit');daemon.kill('SIGTERM');await done;
    }
    rmSync(home,{recursive:true,force:true});
  }
});
