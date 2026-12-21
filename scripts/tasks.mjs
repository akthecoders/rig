// The HTML ledger is canonical. Edit small rows without regenerating the page.
import {execFileSync} from 'node:child_process';
import {readFileSync, writeFileSync, renameSync, rmSync, lstatSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {strict as assert} from 'node:assert';
import {changes as productChanges} from './progress.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const page=root+'Rig-tasks.html';
const git=(...args)=>execFileSync('git',['--no-optional-locks',...args],{cwd:root,encoding:'utf8'}).trim();
const help=`node scripts/tasks.mjs                         Summary and next engineering tasks
node scripts/tasks.mjs --dev | --open | --all   Development remaining, open work or all tasks
node scripts/tasks.mjs --needs                   First unmet requirements for blocked development
node scripts/tasks.mjs F18 | F18.4              One feature or detailed task
node scripts/tasks.mjs update HEAD 'ID=stage,ID=stage' 'Short heading' 'What changed and what remains'
Use a reviewed commit on local main. Stages for development are ready, active and built.
Open prerequisites block ready tasks automatically. A build status records source only.
Record independent decisions and evidence separately, then edit their rows by hand.
No inference from commit messages, test counts or installed tools.`;
const refPattern=/^[a-f0-9]{7,40}$/;
const words=value=>value.split(' ').filter(Boolean);
const safe=text=>text.trim()===text&&text.length>0&&!/[|<\p{Cc}\p{Cf}]/u.test(text);
const done=t=>['built','passed'].includes(t.stage);
function read(html){
  function rows(name){
    const marker=`<script type="text/plain" id="${name}">\n`;
    const parts=html.split(marker);
    assert.equal(parts.length,2,'Expected exactly one '+name);
    const end=parts[1].indexOf('\n</script>');
    assert(end>0,'Missing end of '+name);
    return parts[1].slice(0,end).split('\n').map(line=>line.split('|'));
  }
  const families=new Set();
  for(const [id,name,area,path,...rest] of rows('families')){
    assert(/^(F|K)\d\d$/.test(id)&&!families.has(id)&&safe(name)&&safe(area)&&
      /^(?:[\w.-]+\/)*[\w.-]+\/?$/.test(path)&&!path.includes('..')&&!rest.length,'Invalid feature '+id);
    families.add(id);
  }
  const tasks=new Map();
  for(const fields of rows('ledger')){
    const [id,kind,stage,links,title,criterion,ref]=fields;
    const group=id.split('.')[0];
    assert(/^[FK]\d\d\.[1-9]\d*$/.test(id)&&families.has(group)&&!tasks.has(id),'Invalid or repeated task '+id);
    const allowed=kind==='dev'?['ready','active','built']:kind==='idea'?['proposal']:
      ['check','approval','human','pilot','release'].includes(kind)?['hold','passed']:[];
    assert(allowed.includes(stage)&&(kind==='idea')===id.startsWith('K')&&[6,7].includes(fields.length)&&
      safe(title)&&safe(criterion)&&(ref===undefined||refPattern.test(ref)),'Invalid data for '+id);
    const needs=words(links);
    assert(needs.join(' ')===links&&needs.length===new Set(needs).size,'Invalid prerequisites for '+id);
    tasks.set(id,{id,kind,stage,needs,title,criterion,ref,fields});
  }
  for(const id of families)assert([...tasks.keys()].some(key=>key.startsWith(id+'.')),'Empty feature '+id);
  const visiting=new Set(),visited=new Set();
  function visit(t){
    if(visited.has(t.id))return;
    assert(!visiting.has(t.id),'Circular dependency at '+t.id);
    visiting.add(t.id);
    t.pending=[];t.first=new Set();
    for(const id of t.needs){
      const dep=tasks.get(id);
      assert(dep&&(t.kind==='idea'||dep.kind!=='idea'),'Invalid prerequisite '+t.id+' → '+id);
      visit(dep);
      if(!done(dep)){
        t.pending.push(id);
        for(const first of dep.first.size?dep.first:[id])t.first.add(first);
      }
    }
    assert(!(done(t)||t.stage==='active')||!t.pending.length,'Open prerequisites for '+t.id+' '+t.pending.join(' '));
    t.state=t.stage==='ready'&&t.pending.length?'blocked':t.stage;
    visited.add(t.id);visiting.delete(t.id);
  }
  for(const t of tasks.values())visit(t);
  const changes=rows('changes');
  for(const [date,ref,keys,title,body,...rest] of changes){
    assert(/^\d{4}-\d\d-\d\d$/.test(date)&&refPattern.test(ref)&&safe(title)&&safe(body)&&
      !rest.length&&keys&&words(keys).every(id=>tasks.has(id)),'Invalid activity at '+ref);
  }
  return {tasks,ref:changes[0][1]};
}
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
    assert(!rest.length&&task?.kind==='dev'&&!ids.has(id)&&['ready','active','built'].includes(stage),'Invalid update '+entry);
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
  const remaining=dev.filter(t=>!done(t));
  console.log(`${data.ref} · Development ${count('built')}/${dev.length} implemented · ${remaining.length} open (${count('active')} active, ${count('ready')} ready, ${count('blocked')} blocked)`);
  console.log(`${list.filter(t=>!['dev','idea'].includes(t.kind)&&!done(t)).length} other open checks and decisions · ${list.filter(t=>t.kind==='idea').length} proposals excluded · Source status only`);
  // The revision records a review, not a live estimate. Warn when the
  // worktree has advanced, without exposing local paths or changing counts.
  try{
    const {pending}=productChanges(data.ref,'worktree');
    if(pending.length)console.log(`Source review needed · ${pending.length} product files differ from ${data.ref}. Counts reflect the recorded review.`);
  }catch{console.log('Source freshness unknown. Counts reflect the recorded review.')}
  if(command==='--needs'){
    const entries=list.map(t=>[t,remaining.filter(d=>d.state==='blocked'&&d.first.has(t.id))])
      .filter(([,items])=>items.length).sort((a,b)=>b[1].length-a[1].length);
    if(!entries.length){console.log('No development tasks are blocked.');return}
    console.log('First unmet requirements · A blocked task may depend on more than one.');
    for(const [t,items] of entries)console.log(t.id,t.kind,t.title,'→',items.length,items.map(d=>d.id).join(' '));
    return;
  }
  const show=!command?remaining.filter(t=>!t.pending.length):
    command==='--dev'?remaining:command==='--open'?list.filter(t=>!done(t)&&t.kind!=='idea'):
    command==='--all'?list:list.filter(t=>t.id===command||t.id.startsWith(command+'.'));
  if(command&&!command.startsWith('--'))assert(show.length,'Unknown task or feature');
  if(command?.startsWith('--'))assert(['--dev','--open','--all'].includes(command),help);
  for(const t of show){
    console.log(t.id,t.state,t.title,t.pending.length?'← '+t.pending.join(' '):'');
    if(t.id===command){
      console.log(' ',t.criterion,'\n  Requires',t.needs.join(' ')||'none','· Reference',t.ref||'feature source');
      if(t.first.size)console.log('  First unmet requirements',[...t.first].join(' '));
    }
  }
}
try{main(process.argv.slice(2))}catch(error){console.error(error.message);process.exitCode=1}
