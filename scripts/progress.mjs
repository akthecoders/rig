// A source review is a human decision about a named outcome. Never infer a
// pass from Git activity, operation counts, a fixture or an acceptance table.
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {summary,read,heading} from './task-ledger.mjs';
import {register,revision,reviewedOn} from './development-register.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const labels={built:'Implemented',guarded:'Qualification open',partial:'Partial',missing:'Missing path',observation:'Separate decision'};
const product=['src','server','native','.dockerignore','ui','mac/Sources','mac/Package.swift','scripts','install','Install.command','rig','run-mac',
  'package.json','package-lock.json','Dockerfile','compose.yaml','Makefile','tsconfig.json','test/install.test.ts'];
const reporting=new Set(['scripts/progress.mjs','scripts/development-register.mjs','scripts/progress-view.mjs','scripts/tasks.mjs','scripts/task-ledger.mjs']);
function git(...args){
  return execFileSync('git',['--no-optional-locks','--no-replace-objects','--no-pager','-c','core.fsmonitor=false',...args],
    {cwd:root,env:{...process.env,GIT_NO_LAZY_FETCH:'1'},encoding:'utf8',maxBuffer:4*1024*1024,stdio:['ignore','pipe','pipe']}).trimEnd();
}
export function changes(base,scope){
  const current=git('rev-parse','--verify','HEAD');
  git('merge-base','--is-ancestor',base,current);
  const files=git('ls-tree','-r','--name-only','-z',base,'--',...product).split('\0').filter(Boolean);
  const diff=git('diff','--no-ext-diff','--no-textconv','--no-renames','--name-only','-z',base,...(scope==='commit'?[current]:[]),'--',...product);
  const staged=scope==='commit'?'':git('diff','--cached','--no-ext-diff','--no-textconv','--no-renames','--name-only','-z',base,'--',...product);
  const other=scope==='commit'?'':git('ls-files','--others','--exclude-standard','-z','--',...product);
  const pending=[...new Set([...diff.split('\0'),...staged.split('\0'),...other.split('\0')])].filter(f=>f&&!reporting.has(f));
  return {current,files,pending};
}

// The final check needs committed, local evidence. Keep Git diagnostics and
// the names of any private or untracked files out of the report.
export function releaseSource(data,run=git,source=snapshot('worktree')){
  const issues=[];
  if(!source.head)return ['Cannot verify the reviewed source locally'];
  if(!source.revision.startsWith(data.ref))issues.push('Ledger and source map reference different reviews');
  if(source.needsReview.length||source.outside!==0)issues.push('Changed product inputs need review');
  try{
    // Check the reviewed scope as data. Dropping a row or a prerequisite
    // after review cannot turn an outstanding requirement into a pass.
    const reviewed=read(run('cat-file','blob',source.revision+':Rig-tasks.html'));
    for(const task of reviewed.tasks.values()){
      if(task.kind==='idea')continue;
      const current=data.tasks.get(task.id);
      if(current?.kind!==task.kind||task.needs.some(id=>!current.needs.includes(id))){
        issues.push('The reviewed scope or prerequisites were reduced at '+task.id);
        break;
      }
    }
    const refs=new Set([data.ref]);
    for(const task of data.tasks.values())if(task.ref)refs.add(task.ref);
    const commits=new Map();
    for(const ref of refs){
      const commit=run('rev-parse','--verify',ref+'^{commit}');
      if(!commit.startsWith(ref))throw Error();
      run('merge-base','--is-ancestor',commit,source.head);
      commits.set(ref,commit);
    }
    const freeze=data.tasks.get('F33.1');
    if(freeze?.stage==='passed'){
      // Later evidence may live in separate commits. Check the inputs of
      // the frozen build itself, including the assets staged by verify-package.
      const candidate=commits.get(freeze.ref);
      const diff=run('diff','--no-ext-diff','--no-textconv','--no-renames','--name-only','-z',
        candidate,source.head,'--',...product,'mac','fixtures','test','dependency-inventory.json',
        'THIRD_PARTY_NOTICES.txt',':(exclude)scripts/development-register.mjs');
      if(diff)issues.push('Build or test inputs changed after the F33.1 freeze');
      for(const task of data.tasks.values()){
        if(task.stage==='passed'&&task!==freeze&&(task.kind==='release'||task.id==='F34.2'))
          run('merge-base','--is-ancestor',candidate,commits.get(task.ref));
      }
    }
    if(run('status','--porcelain=v1','--untracked-files=normal','--ignore-submodules=none'))
      issues.push('The working tree contains uncommitted changes');
    if(run('rev-parse','--verify','HEAD')!==source.head)issues.push('HEAD moved during the review');
  }catch{issues.push('Cannot verify the local review history or working tree')}
  return issues;
}
// Compare register declarations as data. Never run a historical script or
// expose repository messages, authors, private paths or an old description.
const registerPath='scripts/development-register.mjs';
const historicalRow=/^  row\('(F\d\d)',[a-z]+,'([^'\\\r\n]+)','([a-z]+)',\n    '([^'\\\r\n]+)',\n    '([^'\\\r\n]+)',\n    '([^'\\\r\n]+)'\),?$/gm;
function historic(source){
  const pin=source.match(/^export const revision='([a-f0-9]{40})';$/m)?.[1];
  const rows=[...source.matchAll(historicalRow)].map(([,id,name,state,available,remaining,paths])=>({
    id,name,state,available,remaining,paths:paths.split(' ')
  }));
  if(!pin||rows.length!==register.length||rows.some((row,i)=>row.id!==register[i].id||!Object.hasOwn(labels,row.state)))return;
  return {revision:pin,rows};
}

export function reviewHistory(s,run=git){
  const history=[];
  if(!s.head)return history;
  try{
    const log=run('log','--first-parent','--no-show-signature','--format=%H %cI','-n','14',s.head,'--',registerPath);
    let after,when;
    for(const commit of log.split('\n')){
      const match=commit.match(/^([a-f0-9]{40}) (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d)$/);
      if(!match)break;
      const before=historic(run('show',match[1]+':'+registerPath));
      // Require the current, committed register. Do not bridge a missing
      // or unparseable review or attach history to an edited register.
      if(!before)break;
      const compare=(current,prior)=>current.name!==prior.name||current.state!==prior.state||
        current.available!==prior.available||current.remaining!==prior.remaining||
        current.paths.join(' ')!==prior.paths.join(' ');
      if(!after){
        if(before.revision!==s.revision||before.rows.some((row,i)=>compare(row,s.rows[i])))break;
      }else{
        const items=[];
        for(const [i,row] of after.rows.entries()){
          const prior=before.rows[i];
          if(compare(row,prior))items.push({id:row.id,from:prior.state,to:row.state});
        }
        if(items.length)history.push({at:when,revision:after.revision,previous:before.revision,items});
      }
      after=before;
      when=match[2];
    }
  }catch{/* Shallow checkouts may lack the prior object. */}
  return history;
}
function historyReport(s){
  if(!s.history.length)return 'No comparable recent source reviews in this checkout.';
  const seen=new Set(),out=['Recent source reviews · scope edits can leave totals unchanged'];
  for(const group of s.history){
    out.push('','  '+group.at+' · '+group.previous.slice(0,8)+' → '+group.revision.slice(0,8));
    for(const item of group.items){
      const row=s.rows.find(r=>r.id===item.id);
      const change=item.from===item.to?'scope updated · '+labels[item.to]:labels[item.from]+' → '+labels[item.to];
      out.push('  '+row.id+'  '+row.name+' · '+change);
      if(!seen.has(row.id))out.push('       '+row.available);
      seen.add(row.id);
    }
  }
  return out.join('\n');
}
const covers=(path,file)=>path.endsWith('/')?file.startsWith(path):path===file;
export function snapshot(scope='worktree',read=changes){
  const counts={built:0,guarded:0,partial:0,missing:0,observation:0};
  if(!['commit','worktree'].includes(scope)||!(/^[a-f0-9]{40}$/).test(revision)||register.length!==34)throw Error('Invalid development register.');
  let tree;
  try{tree=read(revision,scope)}catch{tree=null}
  const paths=new Set();
  const rows=register.map((item,index)=>{
    if(item.id!=='F'+String(index+1).padStart(2,'0')||!Object.hasOwn(labels,item.state)||!item.paths.length||
      [item.name,item.area,item.available,item.remaining].some(s=>typeof s!=='string'||!s.trim())||item.revision!==revision)
      throw Error('Invalid development row '+(index+1));
    for(const path of item.paths){
      if(!/^[a-zA-Z0-9_.\/-]+$/.test(path)||path.startsWith('/')||path.includes('..')||
        tree&&!tree.files.some(f=>covers(path,f)))throw Error('Review the source mapping in '+item.id+' for '+path);
      paths.add(path);
    }
    counts[item.state]++;
    const touched=tree?item.paths.filter(path=>tree.pending.some(f=>covers(path,f))):[];
    return {...item,touched,review:!tree?'unknown':touched.length?'changed':'current'};
  });
  const outside=tree?.pending.filter(file=>![...paths].some(path=>covers(path,file))).length??null;
  const needsReview=rows.filter(r=>r.review!=='current').map(r=>r.id);
  const pending=counts.partial+counts.missing+counts.guarded;
  return {version:1,scope,revision,reviewedOn,head:tree?.current??null,counts,pending,engineering:counts.built+pending,
    needsReview,outside,rows};
}
function textReport(s,pendingOnly){
  const c=s.counts;
  const output=[
    heading(s.tasks),
    s.tasks.open+' other checks and decisions open · Use node scripts/tasks.mjs --needs for task dependencies.',
    'Original F01–F34 source map · reviewed '+s.reviewedOn+' at '+s.revision.slice(0,8)+' · '+s.scope+' '+(s.head?.slice(0,8)??'unknown'),
    'Each area can cover several tasks. Onboarding and discovery additions are listed in Rig-tasks.html.',
    !s.head?'Current source unavailable. Treat every review as historical.':
      (s.needsReview.length?'Recheck changed inputs · '+s.needsReview.join(' '):'No changes in the reviewed inputs.')+
      (s.outside?' '+s.outside+' additional code files need classification.':'')
  ];
  if(s.history?.length){
    const group=s.history[0];
    output.push('Last reviewed changes · '+group.items.map(({id,from,to})=>id+' '+(from===to?'scope updated':labels[from]+' → '+labels[to])).join(', ')+
      ' · --changes for history');
  }
  for(const state of ['missing','partial','guarded',...(pendingOnly?[]:['built','observation'])]){
    if(!c[state])continue;
    output.push('','── '+labels[state]+' · '+c[state]);
    for(const row of s.rows.filter(r=>r.state===state)){
      output.push(row.id+'  '+row.name+(row.review!=='current'?'  [recheck]':''),
        '     '+(state==='built'?row.available:row.remaining));
    }
  }
  return output.join('\n');
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2);
  const modes=args.filter(a=>['--html','--json','--pending','--changes'].includes(a));
  if(modes.length>1||args.some(a=>!['--commit','--check',...modes].includes(a))){
    console.error('Usage: node scripts/progress.mjs [--pending | --changes | --json | --html] [--commit] [--check]');
    process.exitCode=2;
  }else{
    const s=snapshot(args.includes('--commit')?'commit':'worktree');
    s.tasks=summary(s.scope==='commit'?read(git('show','HEAD:Rig-tasks.html')):undefined);
    if(!s.revision.startsWith(s.tasks.ref)){
      console.error('Source map and development tasks refer to different reviews. Use node scripts/tasks.mjs for the current ledger.');
      if(args.includes('--check'))process.exitCode=1;
    }
    s.history=reviewHistory(s);
    if(args.includes('--changes'))console.log(historyReport(s));
    else if(args.includes('--html'))console.log((await import('./progress-view.mjs')).renderProgress(s,labels));
    else if(args.includes('--json'))console.log(JSON.stringify(s,null,2));
    else console.log(textReport(s,args.includes('--pending')));
    if(args.includes('--check')&&(s.needsReview.length||s.outside!==0))process.exitCode=1;
  }
}
