// Structural and freshness checks only. A local checksum can detect accidental
// edits. It cannot identify the participant or authenticate their observations.
import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,openSync,readFileSync,readdirSync,readSync} from 'node:fs';
import {dirname,join,relative,resolve} from 'node:path';
import {canonical,decode,isRecord,type Data} from '../src/contracts.ts';

const hash=(input:Buffer|string)=>createHash('sha256').update(input).digest('hex');
const root=resolve(import.meta.dirname,'..');
const sha=(value:unknown)=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const instant=(value:unknown)=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&
  new Date(value).toISOString()===value;
const allowed=(row:Data,fields:string)=>Object.keys(row).every(key=>fields.split(' ').includes(key));
export const settings={
  'keyboard-navigation':['on','off','unknown'],
  voiceover:['on','off','unknown'],
  'reduce-motion':['on','off','unknown'],
  input:['japanese','pinyin','zhuyin','korean','indic','other','none']
};
export const errors=['0','1','2','3','4+','unknown'];
export const reasons=['focus','speech','layout','input','data-loss','stale-value','other'];
export const scope='Individual observation only. No pixel timing, representative-user claim or automatic QA acceptance.';

export function sourceBinding(){
  const files=['package-lock.json','rig','run-mac','mac/VoiceUsage.plist','mac/Package.swift','scripts/walkthrough.ts',
    'scripts/walkthrough-terminal.ts','scripts/walkthrough-evidence.ts'];
  for(const tree of ['src','fixtures/lab','mac/Sources']){
    for(const entry of readdirSync(join(root,tree),{recursive:true,withFileTypes:true})){
      if(entry.isFile()&&!entry.name.startsWith('.'))files.push(relative(root,join(entry.parentPath,entry.name)));
    }
  }
  return hash(JSON.stringify(files.sort().map(name=>[name,hash(readFileSync(join(root,name)))])));
}
export function binding(mac:string){
  return {sourceSha256:sourceBinding(),macBinarySha256:hash(readFileSync(mac))};
}

// Read only bounded regular files below two private, user-owned directories.
// Validate each directory before enumeration, including candidate above Rig.app.
export function candidateBinding(mac:string){
  const app=resolve(dirname(mac),'../..'),candidate=dirname(app),reportDir=dirname(candidate);
  if(resolve(mac)!==join(reportDir,'candidate','Rig.app','Contents','MacOS','HarnessMac'))throw Error();
  const uid=process.getuid?.();
  function directory(path:string,privateDir=false){
    const info=lstatSync(path);
    if(!info.isDirectory()||info.uid!==uid||info.mode&(privateDir?0o077:0o022))throw Error();
  }
  directory(reportDir,true);
  directory(candidate,true);
  let total=0,entries=0,binary:string|undefined;
  const files:string[][]=[];
  const block=Buffer.alloc(65536);
  function visit(dir:string,depth:number){
    if(depth>12)throw Error();
    directory(dir);
    for(const entry of readdirSync(dir,{withFileTypes:true})){
      if(++entries>1024)throw Error();
      const path=join(dir,entry.name);
      if(entry.isDirectory()){visit(path,depth+1);continue}
      if(!entry.isFile())throw Error();
      const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      try{
        const info=fstatSync(fd);
        if(!info.isFile()||info.uid!==uid||info.nlink!==1||info.mode&0o022||info.size>128*1024*1024||
          (total+=info.size)>256*1024*1024)throw Error();
        const h=createHash('sha256');
        for(let left=info.size;left>0;){
          const n=readSync(fd,block,0,Math.min(left,block.length),null);
          if(!n)throw Error();
          h.update(block.subarray(0,n));left-=n;
        }
        if(readSync(fd,block,0,1,null)!==0)throw Error();
        const sum=h.digest('hex');
        files.push([relative(app,path),sum]);
        if(path===resolve(mac))binary=sum;
      }finally{closeSync(fd)}
    }
  }
  visit(app,0);
  if(!binary)throw Error();
  return {macBinarySha256:binary,macBundleSha256:hash(JSON.stringify(files.sort(([a],[b])=>a<b?-1:a>b?1:0)))};
}
export function accessBundle(mac:string){return candidateBinding(mac).macBundleSha256}
export const accessSettings={
  reviewer:['independent','participant','author','unknown'],
  accessibility:['voiceover','authorized-inspector','unavailable'],
  sleep:['visible','pending','not-observed'],
  restorationBasis:['os-prompt','os-record','ordinary','unknown'],
  window:['confirmed','unconfirmed'],relaunchWindow:['confirmed','unconfirmed'],
  plainHistory:['observed','failed','skipped'],richHistory:['observed','failed','skipped']
};

export function seal(report:Data){
  const payload=JSON.parse(JSON.stringify(report));
  return {...payload,checksum:hash(canonical(payload))};
}
function readPrivate(file:string){
  // Do not follow links or read a named pipe. Never echo submitted data in diagnostics.
  const parent=lstatSync(dirname(file));
  if(!parent.isDirectory()||parent.uid!==process.getuid?.()||parent.mode&0o077)throw Error();
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const info=fstatSync(fd);
    if(!info.isFile()||info.nlink!==1||info.size<2||info.size>65536||
      info.uid!==process.getuid?.()||info.mode&0o077)throw Error();
    const bytes=Buffer.alloc(info.size);
    let offset=0;
    while(offset<bytes.length){
      const n=readSync(fd,bytes,offset,bytes.length-offset,null);
      if(n===0)throw Error();
      offset+=n;
    }
    if(readSync(fd,Buffer.alloc(1),0,1,null)!==0)throw Error();
    return decode(new TextDecoder('utf8',{fatal:true}).decode(bytes));
  }finally{closeSync(fd)}
}

type PromptList=Record<string,string>;
const requiresProof=new Set(['OPERATE-1','V05-reply','V05-composition','V05-reopen','V10-access']);
const skipped=['not-started','not-enabled-or-unknown','no-input-method','no-verified-draft',
  'not-observed','app-still-running','not-relaunched','not-exercised','ordinary-launch'];
const failures=[...reasons,'changed','timeout','wrong-task','verification-interrupted','state-mismatch','client-exited'];

export function gaps(report:Data,prompts:PromptList,accessOnly=false){
  const out:string[]=[];
  const checks=Array.isArray(report.checks)?report.checks:[];
  if(!report.interviewFinished)out.push('interview-not-finished');
  if(checks.length!==Object.keys(prompts).length)out.push('check-count');
  for(const [id,prompt] of Object.entries(prompts)){
    const found=checks.filter(row=>isRecord(row)&&row.id===id);
    if(found.length!==1){out.push(id+(found.length?'/duplicate':'/missing'));continue}
    const [row]=found;
    if(!allowed(row,'id expected state reason daemon recordedAt')||row.expected!==prompt||
       (row.daemon!==undefined&&(!requiresProof.has(id)||typeof row.daemon!=='boolean'))||
       (row.state==='observed'&&row.reason!==undefined)||
       (row.state==='failed'&&!failures.includes(row.reason))||
       (row.state==='skipped'&&!skipped.includes(row.reason))){
      out.push(id+'/invalid');continue;
    }
    if(row.state!=='unverified'&&(!instant(row.recordedAt)||row.recordedAt<report.started||row.recordedAt>report.finished))
      out.push(id+'/time');
    if(row.state!=='observed'){
      const state=['failed','skipped','unverified'].includes(row.state)?row.state:'invalid';
      out.push(id+'/'+state);
    }else if(requiresProof.has(id)&&row.daemon!==true)out.push(id+'/missing-daemon-proof');
  }
  const input=report.settings;
  if(accessOnly){
    if(!isRecord(input)||!allowed(input,Object.keys(accessSettings).join(' ')))out.push('settings-incomplete');
    if(input?.reviewer!=='independent')out.push('F08/independent-reviewer-required');
    if(!['authorized-inspector','voiceover'].includes(input?.accessibility))out.push('V10-accessibility/no-method');
    if(!['visible','pending'].includes(input?.sleep))out.push('V10-sleep/no-observation');
    if(!['os-prompt','os-record'].includes(input?.restorationBasis)||!['suppressed','restored'].includes(report.restoration))
      out.push('V10-restoration/no-os-attempt');
    if(report.version!==4||report.build?.prebuildSourceSha256!==report.build?.sourceSha256||
       !sha(report.build?.prebuildSourceSha256))out.push('F08/no-prebuild-source-binding');
    if(input?.window!=='confirmed'||input?.relaunchWindow!=='confirmed')out.push('F08/study-window-unconfirmed');
    if(input?.plainHistory!=='observed'||input?.richHistory!=='observed')out.push('V10-history/independent-pane-inspection');
    if(report.terminal!=='verified')out.push('V10-history/no-pty');
    return out;
  }
  if(!isRecord(input)||!allowed(input,Object.keys(settings).join(' ')))out.push('settings-incomplete');
  for(const [key,options] of Object.entries(settings)){
    if(!options.includes(input?.[key])||input[key]==='unknown')out.push('settings/'+key);
  }
  if(input?.voiceover!=='on')out.push('V05-voiceover/not-enabled');
  if(input?.['reduce-motion']!=='on')out.push('V05-motion/not-enabled');
  if(!input?.input||input.input==='none')out.push('V05-composition/no-installed-method');
  if(!['suppressed','restored'].includes(report.restoration))out.push('V10-restoration/no-os-attempt');
  if(report.terminal!=='verified')out.push('V10-history/no-pty');
  if(!errors.includes(report.reportedErrors)||report.reportedErrors==='unknown')out.push('OPERATE-1/errors-unreported');
  const t=report.timing;
  if(!isRecord(t)||!allowed(t,'result goal goalMs pollMs lowerMs upperMs')||t.result!=='correct'||
    !Number.isSafeInteger(t.lowerMs)||!Number.isSafeInteger(t.upperMs)||t.lowerMs<0||t.lowerMs>t.upperMs||
    t.upperMs<190||t.upperMs>120000||t.upperMs>Date.parse(report.finished)-Date.parse(report.started)+1||
    t.goalMs!==30000||t.pollMs!==200)out.push('OPERATE-1/no-valid-interval');
  else if(t.upperMs>t.goalMs||t.goal!=='met')
    out.push('OPERATE-1/'+(t.lowerMs>t.goalMs?'missed':t.upperMs>t.goalMs?'uncertain':'inconsistent'));
  return out;
}

export function verify(file:string|undefined,prompts:PromptList,mac:string){
  const base={manualReviewRequired:true,acceptanceGranted:false};
  if(!file)return {...base,status:'missing',gaps:Object.keys(prompts)};
  try{
    const {checksum,...data}=readPrivate(file);
    const access=[3,4].includes(data.version)&&data.mode==='access-review';
    if(access){
      prompts=Object.fromEntries(Object.entries(prompts).filter(([id])=>id.startsWith('V10-')));
      if(Object.keys(prompts).length!==7||data.timing!==undefined||data.reportedErrors!==undefined)throw Error();
      mac=join(dirname(file),'candidate','Rig.app','Contents','MacOS','HarnessMac');
    }
    if(!access&&(data.version!==2||data.mode!=='guided-human')||data.fixture!=='Relay'||data.scope!==scope||
       !allowed(data,'version mode fixture started finished build settings timing reportedErrors checks scope interviewFinished terminal restoration stableBuild')||
       !sha(checksum)||checksum!==hash(canonical(data))||!instant(data.started)||!instant(data.finished)||
       data.started>data.finished||Date.parse(data.finished)>Date.now()||
       typeof data.interviewFinished!=='boolean'||typeof data.stableBuild!=='boolean'||
       !['verified','unavailable','not-run'].includes(data.terminal)||
       !['suppressed','restored','not-tested'].includes(data.restoration))throw Error();
    const build=data.build;
    if(!isRecord(build)||!allowed(build,'commit dirty macBinarySha256 sourceSha256 node hardware os arch kernel macOS'+(access?' macBundleSha256 prebuildSourceSha256':''))||
       access&&!sha(build.macBundleSha256)||
       build.os!=='darwin'||!sha(build.macBinarySha256)||!sha(build.sourceSha256))throw Error();
    const pending=gaps(data,prompts,access);
    if(!/^[a-f0-9]{40}$/.test(build.commit)||typeof build.dirty!=='boolean'||
       ![build.node,build.hardware,build.arch,build.kernel,build.macOS].every(v=>typeof v==='string'&&v&&v!=='unknown'))
      pending.push('incomplete-build-details');
    if(!data.stableBuild)pending.push('build-changed-during-session');
    try{
      const scoped=access?candidateBinding(mac):undefined;
      const current=scoped?{...scoped,sourceSha256:sourceBinding()}:binding(mac);
      if(scoped&&scoped.macBundleSha256!==build.macBundleSha256)pending.push('different-mac-resources');
      if(current.macBinarySha256!==build.macBinarySha256)pending.push('different-mac-build');
      if(current.sourceSha256!==build.sourceSha256)pending.push('different-source');
    }catch{pending.push('current-build-unavailable')}
    return {...base,...(access?{scope:'F08-only'}:{}),status:pending.length?'incomplete':'review-required',gaps:pending};
  }catch{
    return {...base,status:'invalid',gaps:['private-version-2-3-or-4-capture-required']};
  }
}
