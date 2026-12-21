import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {participantRecord,timing} from '../scripts/walkthrough.ts';
import {gaps,seal,sourceBinding,verify} from '../scripts/walkthrough-evidence.ts';

test('evidence review flags omissions, duplicate observations and inconsistent timing',()=>{
  const prompts={'V05-reply':'Reply','V10-history':'Inspect','V10-access':'Revoke'};
  const skipped={id:'V05-reply',expected:'Reply',state:'skipped',reason:'not-observed'};
  const partial=gaps({checks:[skipped,skipped,{id:'V10-access',expected:'Revoke',state:'unverified'}],
    timing:timing('correct',400,200)},prompts);
  for(const gap of ['V05-reply/duplicate','V10-history/missing','V10-access/unverified','V10-history/no-pty',
    'V05-voiceover/not-enabled','V10-restoration/no-os-attempt','OPERATE-1/no-valid-interval',
    'interview-not-finished'])assert.ok(partial.includes(gap));
});

test('evidence review rejects synthetic input and unfinished captures cannot receive acceptance',t=>{
  const dir=mkdtempSync(join(tmpdir(),'rig-report-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'results.json');
  writeFileSync(file,JSON.stringify(seal({mode:'synthetic-rehearsal',human:false})),{mode:0o600});
  const result=verify(file,{},'');
  assert.equal(result.status,'invalid');
  assert.equal(result.acceptanceGranted,false);
  const link=join(dir,'link');
  symlinkSync(file,link);
  assert.equal(verify(link,{},'').status,'invalid');
  chmodSync(file,0o644);
  assert.equal(verify(file,{},'').status,'invalid');
});

test('empty Mac capture binds real source and binary with no participant claims',t=>{
  const bundle=fileURLToPath(new URL('../mac/.build/Rig.app/Contents/MacOS/HarnessMac',import.meta.url));
  const binary=existsSync(bundle)?bundle:fileURLToPath(new URL('../mac/.build/debug/HarnessMac',import.meta.url));
  if(process.platform!=='darwin'||!existsSync(binary))return t.skip('Requires a local Mac build.');
  const dir=mkdtempSync(join(tmpdir(),'rig-blank-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'results.json');
  const blank=participantRecord();
  assert.ok(blank.checks.every(row=>row.state==='unverified'));
  const prompts=Object.fromEntries(blank.checks.map(row=>[row.id,row.expected]));
  const record=seal({...blank,finished:new Date().toISOString(),stableBuild:true});
  writeFileSync(file,JSON.stringify(record),{mode:0o600});
  const pending=verify(file,prompts,binary);
  assert.equal(pending.status,'incomplete');
  assert.equal(pending.acceptanceGranted,false);
  assert.equal(pending.gaps.filter(g=>g.endsWith('/unverified')).length,blank.checks.length);
  assert.ok(!pending.gaps.includes('different-source')&&!pending.gaps.includes('different-mac-build'));
  assert.ok(verify(file,prompts,process.execPath).gaps.includes('different-mac-build'));
  chmodSync(file,0o644);
  assert.equal(verify(file,prompts,binary).status,'invalid');
  chmodSync(file,0o600);
  writeFileSync(file,JSON.stringify({...record,interviewFinished:true}));
  assert.equal(verify(file,prompts,binary).status,'invalid');
});

test('walkthrough keeps a straddled 30-second goal uncertain and wrong actions separate',()=>{
  assert.equal(timing('correct',29800,30000).goal,'met');
  assert.equal(timing('correct',29997,30197).goal,'uncertain');
  assert.equal(timing('correct',30001,30201).goal,'missed');
  assert.equal(timing('waiting',119805,120005).result,'timeout');
  for(const action of ['wrong-task','changed','waiting'] as const)
    assert.equal(timing(action,0,200).goal,'unverified');
});

test('UI practice cannot enter the participant interview or combine with recording',t=>{
  const home=mkdtempSync(join(tmpdir(),'rig-practice-test-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('../scripts/walkthrough.ts',import.meta.url));
  for(const args of [['--practice'],['--practice','--record'],['--record','--practice']]){
    const result=spawnSync(process.execPath,[script,...args],{
      cwd:home,env:{HOME:home,HARNESS_HOME:home},stdio:'pipe',encoding:'utf8',timeout:5000
    });
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
    assert.match(result.stderr,args.length===1?/make ui-practice/:/Usage/);
  }
  assert.deepEqual(readdirSync(home),[]);
});

test('walkthrough rehearsal verifies Studio and daemon transitions without entering a human observation',t=>{
  const home=mkdtempSync(join(tmpdir(),'rig-guide-test-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('../scripts/walkthrough.ts',import.meta.url));
  const run=(...args:string[])=>spawnSync(process.execPath,[script,...args],{
    cwd:home,env:{HOME:home,HARNESS_HOME:home},stdio:'pipe',encoding:'utf8',timeout:45000
  });
  const interactive=run('--record');
  assert.equal(interactive.status,1);
  assert.equal(interactive.stdout,'');
  const missing=run('--verify');
  assert.equal(missing.status,2);
  const pending=JSON.parse(missing.stdout);
  assert.equal(pending.acceptanceGranted,false);
  assert.equal(pending.gaps.length,15);
  const result=run('--rehearse');
  assert.equal(result.status,0,result.stderr.match(/Check line \d+(?:\. Terminal lines [\d, ]+)?/)?.[0]??'Synthetic verification failed.');
  assert.ok(!/1387|private-queue|queue\.delay|[a-f0-9]{8}-[a-f0-9]{4}-|\/tmp\/|\/Users\//.test(result.stdout+result.stderr));
  const report=JSON.parse(result.stdout);
  assert.equal(report.mode,'synthetic-rehearsal');
  assert.equal(report.human,false);
  assert.ok(!('timing' in report)&&!('checks' in report));
  assert.deepEqual(report.unverified,['OPERATE-1','V05','V10','QA-1']);
  for(const check of ['wrong-task','changed-checkpoint','posted-reply','draft-selection','studio-parity',
    'revocation-and-regrant','source-draft-fenced','unrelated-draft'])assert.ok(report.verified.includes(check));
  assert.ok(['unavailable','verified'].includes(report.terminal));
  for(const check of ['tmux-scrollback','plain-and-fullscreen-pty'])
    assert.equal(report.verified.includes(check),report.terminal==='verified');
  assert.deepEqual(readdirSync(home),[]);
  const file=join(home,'synthetic.json');
  writeFileSync(file,result.stdout,{mode:0o600});
  const rejected=run('--verify',file);
  assert.equal(rejected.status,1);
  assert.equal(JSON.parse(rejected.stdout).status,'invalid');
  assert.ok(!rejected.stdout.includes(home));
});

test('managed-access review binds its private bundle and requires independent observations, never granting acceptance',t=>{
  if(process.platform!=='darwin')return t.skip('Requires Mac build metadata.');
  const dir=mkdtempSync(join(tmpdir(),'rig-access-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const contents=join(dir,'candidate','Rig.app','Contents'),binary=join(contents,'MacOS','HarnessMac');
  mkdirSync(join(contents,'MacOS'),{recursive:true,mode:0o700});
  writeFileSync(binary,'test bytes only');
  writeFileSync(join(contents,'Info.plist'),'test resource');
  const file=join(dir,'results.json'),blank=participantRecord(binary,true,sourceBinding());
  assert.equal(blank.checks.length,7);
  assert.ok(blank.checks.every(row=>row.id.startsWith('V10-')));
  const prompts={'OPERATE-1':'excluded',...Object.fromEntries(blank.checks.map(row=>[row.id,row.expected]))};
  const report={...blank,finished:new Date().toISOString(),stableBuild:true,interviewFinished:true,
    settings:{reviewer:'independent',accessibility:'authorized-inspector',sleep:'pending',restorationBasis:'os-record',
      window:'confirmed',relaunchWindow:'confirmed',plainHistory:'observed',richHistory:'observed'},
    checks:blank.checks.map(row=>({...row,state:'observed',recordedAt:blank.started,...(row.id==='V10-access'?{daemon:true}:{})})),
    terminal:'verified',restoration:'suppressed'};
  function review(change:Record<string,unknown>={}){
    writeFileSync(file,JSON.stringify(seal({...report,...change})),{mode:0o600});
    return verify(file,prompts,'');
  }
  assert.equal(review().status,'review-required');
  assert.equal(review().acceptanceGranted,false);
  const issues=review({settings:{...report.settings,reviewer:'author',accessibility:'unavailable'}}).gaps;
  assert.ok(issues.includes('F08/independent-reviewer-required')&&issues.includes('V10-accessibility/no-method'));
  assert.equal(review({timing:{}}).status,'invalid');
  assert.ok(review({build:{...report.build,prebuildSourceSha256:'0'.repeat(64)}}).gaps.includes('F08/no-prebuild-source-binding'));
  assert.ok(review({settings:{...report.settings,window:'unconfirmed'}}).gaps.includes('F08/study-window-unconfirmed'));
  assert.ok(review({settings:{...report.settings,richHistory:'skipped'}}).gaps.includes('V10-history/independent-pane-inspection'));
  assert.ok(review({terminal:'unavailable'}).gaps.includes('V10-history/no-pty'));
  writeFileSync(join(contents,'Info.plist'),'changed bytes');
  assert.ok(review().gaps.includes('different-mac-resources'));
  rmSync(binary);
  symlinkSync(process.execPath,binary);
  assert.ok(review().gaps.includes('current-build-unavailable'));
  rmSync(join(dir,'candidate'),{recursive:true});
  symlinkSync(dir,join(dir,'candidate'));
  assert.ok(review().gaps.includes('current-build-unavailable'));
});
