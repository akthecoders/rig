// The HTML ledger is canonical. Edit small rows without regenerating the page.
import {execFileSync} from 'node:child_process';
import {readFileSync, writeFileSync, renameSync, rmSync, lstatSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {strict as assert} from 'node:assert';
import {read,summary,heading,refPattern,safe,stages,done} from './task-ledger.mjs';
import {changes as productChanges} from './progress.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const page=root+'Rig-tasks.html';
const git=(...args)=>execFileSync('git',['--no-optional-locks',...args],{cwd:root,encoding:'utf8'}).trim();
const help=`node scripts/tasks.mjs                         Summary and next engineering tasks
node scripts/tasks.mjs --dev | --open | --all   Development remaining, open work or all tasks
node scripts/tasks.mjs --scope                   Open technical work, decisions and human observations
node scripts/tasks.mjs --needs                   First unmet requirements for open development
node scripts/tasks.mjs --guarded                 Implementations awaiting scoped qualification
node scripts/tasks.mjs --coding                  Open source work outside the guarded group
node scripts/tasks.mjs F18 | F18.4              One feature or detailed task
node scripts/tasks.mjs update HEAD 'ID=stage,ID=stage' 'Short heading' 'What changed and what remains'
Use a reviewed commit on local main. Development stages are ready, active, guarded and built.
Guarded requires a source reference and an explicit scope and remaining qualification.
These tasks stay open and never satisfy dependencies until their prerequisites are met.
Open prerequisites block ready tasks automatically. A build status records source only.
Record independent decisions and evidence separately, then edit their rows by hand.
Link each built, guarded or passed row to an activity with the same ID and revision.
No inference from commit messages, test counts or installed tools.`;
function update(html,data,args){
  const [revision,entries,title,body]=args;
  assert(args.length===4&&(revision==='HEAD'||refPattern.test(revision))&&safe(title)&&safe(body)&&
    title.length<=110&&body.length<=500,help);
  assert.equal(git('branch','--show-current'),'main','Use local main');
  const sha=git('rev-parse','--verify',revision+'^{commit}');
  git('merge-base','--is-ancestor',sha,'HEAD');
  git('merge-base','--is-ancestor',data.ref,sha);
  const ref=git('rev-parse','--short',sha);
  const date=new Date(Number(git('show','-s','--format=%ct',sha))*1000).toISOString().slice(0,10);
  const ids=new Set();
  let next=html;
  for(const entry of entries.split(',')){
    const [id,stage,...rest]=entry.split('=');
    const task=data.tasks.get(id);
    assert(!rest.length&&task?.kind==='dev'&&!ids.has(id)&&stages.includes(stage),'Invalid update '+entry);
    assert(task.stage!==stage||task.ref!==ref,'Already recorded '+id);
    ids.add(id);
    const fields=task.fields.slice();
    fields[2]=stage;fields[6]=ref;
    next=next.replace('\n'+task.fields.join('|')+'\n',()=>'\n'+fields.join('|')+'\n');
  }
  const marker='<script type="text/plain" id="changes">\n';
  next=next.replace(marker,()=>marker+[date,ref,[...ids].join(' '),title,body].join('|')+'\n');
  const fresh=read(next);
  for(const id of ids)assert.equal(fresh.tasks.get(id).ref,ref);
  const tmp=page+'.'+process.pid+'.tmp';
  writeFileSync(tmp,next,{flag:'wx',mode:0o644});
  try{
    assert(lstatSync(page).isFile()&&readFileSync(page,'utf8')===html,'Tracker changed during update');
    renameSync(tmp,page);
  }finally{rmSync(tmp,{force:true})}
  return fresh;
}
function main([command,...args]){
  if(command==='--help'){console.log(help);return}
  const html=readFileSync(page,'utf8');
  let data=read(html);
  if(command==='update'){data=update(html,data,args);command=undefined}
  else assert(!args.length,help);
  const list=[...data.tasks.values()],dev=list.filter(t=>t.kind==='dev');
  const count=state=>dev.filter(t=>t.state===state).length;
  const remaining=dev.filter(t=>!done(t)),guarded=remaining.filter(t=>t.stage==='guarded');
  const coding=remaining.filter(t=>t.stage!=='guarded');
  const stats=summary(data);
  console.log(heading(stats));
  console.log(`${remaining.length} open development rows · ${count('active')} active · ${count('ready')} ready · ${count('blocked')} blocked · ${guarded.length} guarded`);
  console.log(`${stats.open} other open checks and decisions · ${list.filter(t=>t.kind==='idea').length} proposals excluded · Source status only`);
  // The revision records a review, not a live estimate. Warn when the
  // worktree has advanced, without exposing local paths or changing counts.
  try{
    const {pending}=productChanges(data.ref,'worktree');
    if(pending.length)console.log(`Source review needed · ${pending.length} ${pending.length===1?'product file differs':'product files differ'} from ${data.ref}. Counts reflect the recorded review.`);
  }catch{console.log('Source freshness unknown. Counts reflect the recorded review.')}
  if(command==='--scope'){
    const open=list.filter(t=>!done(t)&&t.kind!=='idea');
    const groups=[
      ['Technical work',['dev','check','pilot','release']],
      ['Decisions and observations',['approval','human']]
    ];
    const labels={dev:'Development',check:'Verification',pilot:'Operating trials',release:'Release checks',
      approval:'Decisions',human:'Human observations'};
    const partition=groups.map(([,kinds])=>open.filter(t=>kinds.includes(t.kind)));
    assert.equal(partition.flat().length,open.length);
    assert.equal(new Set(partition.flat()).size,open.length);
    console.log(open.length+' open in scope · Local exercises do not close independent checks.');
    for(const [i,[name,kinds]] of groups.entries()){
      const set=partition[i];
      console.log(name+' · '+set.length);
      for(const kind of kinds){
        const rows=set.filter(t=>t.kind===kind);
        console.log(' ',labels[kind],rows.length,'·',rows.map(t=>t.id).join(' ')||'none');
      }
      const first=set.filter(t=>!t.pending.length);
      console.log('  No open ledger prerequisites ·',first.map(t=>t.id).join(' ')||'none');
    }
    console.log('Check the named task for required evidence, access and independent review.');
    return;
  }
  if(command==='--needs'){
    const entries=list.map(t=>[t,remaining.filter(d=>d.first.has(t.id))])
      .filter(([,items])=>items.length).sort((a,b)=>b[1].length-a[1].length);
    if(!entries.length){console.log('No unmet upstream requirements. Check guarded rows for direct qualification.');return}
    console.log('First unmet requirements · An open task may depend on more than one. Use --guarded for the exact scope.');
    for(const [t,items] of entries)console.log(t.id,t.kind,t.title,'→',items.length,items.map(d=>d.id).join(' '));
    return;
  }
  const show=!command?remaining.filter(t=>!t.pending.length):
    command==='--dev'?remaining:command==='--guarded'?guarded:command==='--coding'?coding:command==='--open'?list.filter(t=>!done(t)&&t.kind!=='idea'):
    command==='--all'?list:list.filter(t=>t.id===command||t.id.startsWith(command+'.'));
  if(command&&!command.startsWith('--'))assert(show.length,'Unknown task or feature');
  if(command?.startsWith('--'))assert(['--dev','--open','--all','--guarded','--coding'].includes(command),help);
  for(const t of show){
    console.log(t.id,t.state,t.title,t.pending.length?'← '+t.pending.join(' '):'');
    if(t.stage==='guarded'&&(t.id===command||command==='--guarded')){
      console.log('  Source',t.boundary.path,'·',t.ref);
      console.log(' ',t.boundary.scope);
      console.log('  Still required ·',t.boundary.next);
    }
    if(t.id===command){
      console.log(' ',t.criterion,'\n  Requires',t.needs.join(' ')||'none','· Reference',t.ref||'feature source');
      if(t.first.size)console.log('  First unmet requirements',[...t.first].join(' '));
    }
  }
}
try{main(process.argv.slice(2))}catch(error){console.error(error.message);process.exitCode=1}
