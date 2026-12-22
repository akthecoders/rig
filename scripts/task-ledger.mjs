// One parser and one set of task totals for both command-line reports.
import {lstatSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {strict as assert} from 'node:assert';

const root=fileURLToPath(new URL('../',import.meta.url));
export const refPattern=/^[a-f0-9]{7,40}$/;
const words=value=>value.split(' ').filter(Boolean);
export const safe=text=>text.trim()===text&&text.length>0&&!/[|<\p{Cc}\p{Cf}]/u.test(text);
export const stages=['ready','active','guarded','built'];
export const done=t=>['built','passed'].includes(t.stage);
export function read(html){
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
    const allowed=kind==='dev'?stages:kind==='idea'?['proposal']:
      ['check','approval','human','pilot','release'].includes(kind)?['hold','passed']:[];
    assert(allowed.includes(stage)&&(kind!=='idea'||id.startsWith('K'))&&[6,7].includes(fields.length)&&
      safe(title)&&safe(criterion)&&(ref===undefined||refPattern.test(ref)),'Invalid data for '+id);
    const needs=words(links);
    assert(needs.join(' ')===links&&needs.length===new Set(needs).size,'Invalid prerequisites for '+id);
    tasks.set(id,{id,kind,stage,needs,title,criterion,ref,fields});
  }
  for(const id of families)assert([...tasks.keys()].some(key=>key.startsWith(id+'.')),'Empty feature '+id);
  for(const [id,path,scope,next,...rest] of rows('boundaries')){
    const t=tasks.get(id);
    assert(t?.kind==='dev'&&!t.boundary&&!rest.length&&safe(scope)&&safe(next)&&
      /^(?:[\w.-]+\/)+[\w.-]+$/.test(path)&&!path.includes('..')&&lstatSync(root+path).isFile(),
      'Invalid implementation boundary for '+id);
    t.boundary={path,scope,next};
  }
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
    if(t.stage==='guarded'){
      assert(t.ref&&t.boundary&&t.needs.length,'Missing implementation boundary for '+t.id);
      assert(t.needs.every(id=>{
        const d=tasks.get(id);
        return d.kind!=='dev'||d.stage==='built'||d.stage==='guarded';
      }),'Unimplemented prerequisite for '+t.id);
    }
    t.state=t.stage==='ready'&&t.pending.length?'blocked':t.stage;
    visited.add(t.id);visiting.delete(t.id);
  }
  for(const t of tasks.values())visit(t);
  const changes=rows('changes');
  for(const [date,ref,keys,title,body,...rest] of changes){
    assert(/^\d{4}-\d\d-\d\d$/.test(date)&&refPattern.test(ref)&&safe(title)&&safe(body)&&
      !rest.length&&keys&&words(keys).every(id=>tasks.has(id)),'Invalid activity at '+ref);
  }
  for(const task of tasks.values()){
    if(!done(task)&&task.stage!=='guarded')continue;
    assert(task.ref&&changes.some(([,ref,ids])=>task.ref===ref&&words(ids).includes(task.id)),
      'Missing matching source review for '+task.id);
  }
  return {tasks,ref:changes[0][1]};
}

export function summary(data=read(readFileSync(root+'Rig-tasks.html','utf8'))){
  const list=[...data.tasks.values()],dev=list.filter(t=>t.kind==='dev');
  const built=dev.filter(done).length,guarded=dev.filter(t=>t.stage==='guarded').length;
  const open=list.filter(t=>!['dev','idea'].includes(t.kind)&&!done(t)).length;
  return {ref:data.ref,total:dev.length,built,guarded,coding:dev.length-built-guarded,open};
}
export function heading({ref,total,built,guarded,coding}){
  return `${ref} · Development ${built}/${total} built · ${guarded} implemented with gates open · ${coding} awaiting implementation`;
}

// Review the whole approved scope, including outstanding decisions that are
// not ancestors of the last release row. Neither ledger can override the other.
export function releaseReview(data,packages,sourceIssues){
  const scoped=[...data.tasks.values()].filter(t=>t.kind!=='idea');
  const open=scoped.filter(t=>!done(t));
  const families=new Set(scoped.map(t=>t.id.split('.')[0]));
  for(const row of packages)assert(families.has(row.id),'Missing tasks for '+row.id);
  const requireGate=(id,kind,needs=[])=>{
    const t=data.tasks.get(id);
    assert(t?.kind===kind&&needs.every(key=>t.needs.includes(key)),'Missing release requirement for '+id);
    return t;
  };
  const freeze=requireGate('F33.1','release');
  const checks=['F33.2','F33.3','F33.4','F33.5'];
  for(const id of checks)requireGate(id,'release',[freeze.id]);
  requireGate('F34.1','release',checks);
  const decision=requireGate('F34.2','approval',['F34.1']);
  const details=[];
  for(const task of [freeze,decision]){
    const first=scoped.filter(t=>task.first.has(t.id)).map(t=>t.id);
    details.push(task.id+' · '+task.title+' · '+(done(task)?'recorded':
      first.length?'first unmet requirements '+first.join(' '):'awaiting evidence'));
  }
  const other=open.filter(t=>!t.pending.length&&!decision.first.has(t.id)&&t!==decision);
  if(other.length)details.push('Also open with no prerequisites remaining · '+other.map(t=>t.id).join(' '));
  const gates=open.filter(t=>t.kind==='release');
  if(gates.length)details.push('Release checks still open · '+gates.map(t=>t.id).join(' '));
  for(const issue of sourceIssues)details.push('Source review · '+issue);
  const blocked=packages.some(row=>row.state!=='Verified')||open.length!==0||sourceIssues.length!==0;
  return {remaining:open.length,blocked,details};
}
