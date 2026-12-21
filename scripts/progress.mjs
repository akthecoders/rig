// A source review is a human decision about a named outcome. Never infer a
// pass from Git activity, operation counts, a fixture or an acceptance table.
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {register,revision,reviewedOn} from './development-register.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const labels={built:'Implemented',partial:'Partial',missing:'Missing path',observation:'Separate decision'};
const product=['src','server','ui','mac/Sources','mac/Package.swift','scripts','install','Install.command','rig','run-mac',
  'package.json','package-lock.json','Dockerfile','compose.yaml','Makefile','tsconfig.json','test/install.test.ts'];
const reporting=new Set(['scripts/progress.mjs','scripts/development-register.mjs','scripts/progress-view.mjs']);
function git(...args){
  return execFileSync('git',['--no-optional-locks','--no-pager','-c','core.fsmonitor=false',...args],
    {cwd:root,encoding:'utf8',maxBuffer:4*1024*1024,stdio:['ignore','pipe','pipe']}).trimEnd();
}
function changes(base,scope){
  const current=git('rev-parse','--verify','HEAD');
  git('merge-base','--is-ancestor',base,current);
  const files=git('ls-tree','-r','--name-only','-z',base,'--',...product).split('\0').filter(Boolean);
  const diff=git('diff','--no-ext-diff','--no-textconv','--no-renames','--name-only','-z',base,...(scope==='commit'?[current]:[]),'--',...product);
  const other=scope==='commit'?'':git('ls-files','--others','--exclude-standard','-z','--',...product);
  const pending=[...new Set([...diff.split('\0'),...other.split('\0')])].filter(f=>f&&!reporting.has(f));
  return {current,files,pending};
}
const covers=(path,file)=>path.endsWith('/')?file.startsWith(path):path===file;
export function snapshot(scope='worktree',read=changes){
  const counts={built:0,partial:0,missing:0,observation:0};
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
  const pending=counts.partial+counts.missing;
  return {version:1,scope,revision,reviewedOn,head:tree?.current??null,counts,pending,engineering:counts.built+pending,
    needsReview,outside,rows};
}
function textReport(s,pendingOnly){
  const c=s.counts;
  const output=[
    'Rig development · reviewed '+s.reviewedOn+' at '+s.revision.slice(0,8)+' · '+s.scope+' '+(s.head?.slice(0,8)??'unknown'),
    c.built+'/'+s.engineering+' implemented in scope · '+c.partial+' partial · '+c.missing+' missing a product path · '+s.pending+' need engineering',
    c.observation+' separate decisions · Source review only. Rows have different sizes.',
    !s.head?'Current source unavailable. Treat every review as historical.':
      (s.needsReview.length?'Recheck changed inputs · '+s.needsReview.join(' '):'No changes in the reviewed inputs.')+
      (s.outside?' '+s.outside+' additional code files need classification.':'')
  ];
  for(const state of ['missing','partial',...(pendingOnly?[]:['built','observation'])]){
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
  const modes=args.filter(a=>['--html','--json','--pending'].includes(a));
  if(modes.length>1||args.some(a=>!['--commit','--check',...modes].includes(a))){
    console.error('Usage: node scripts/progress.mjs [--pending | --json | --html] [--commit] [--check]');
    process.exitCode=2;
  }else{
    const s=snapshot(args.includes('--commit')?'commit':'worktree');
    if(args.includes('--html'))console.log((await import('./progress-view.mjs')).renderProgress(s,labels));
    else if(args.includes('--json'))console.log(JSON.stringify(s,null,2));
    else console.log(textReport(s,args.includes('--pending')));
    if(args.includes('--check')&&(s.needsReview.length||s.outside!==0))process.exitCode=1;
  }
}
