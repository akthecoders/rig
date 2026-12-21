import {digest,type Data} from './contracts.ts';
import {sensitive} from './local-search.ts';
import type {VoiceResult} from './voice-work.ts';

const numbers=['one','two','three','four','five','six','seven','eight','nine','ten',
  'eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen','twenty'];
const size=numbers.length;
export function ordinal(input:string){
  const value=input.replace(/^(?:number |the )/,'');
  return /^[1-9]\d?$/.test(value)?Number(value)-1:numbers.indexOf(value);
}
type Kind='project'|'task'|'assignment';
type Order={basis:string;start:number;spoken:number;filter?:string;positions?:number[];cross?:boolean};
const itemKind=(word:string)=>/^(?:incidents?|alerts?|pages)$/.test(word)?'incident':
  /^features?$/.test(word)?'feature':/^designs?$/.test(word)?'design':undefined;
const kindOf=(word:string):Kind=>word.startsWith('project')?'project':word.startsWith('assignment')?'assignment':'task';
const safe=(v:unknown)=>typeof v==='string'&&!sensitive(v)?v.replace(/\s+/gu,' ').trim():'';
export const projectLabel=(project:Data)=>safe(project.name)||'Private project';
export const taskTitle=(task:Data,fallback='Private task')=>(safe(task.title)||fallback)+
  (task.taskNumber?' · Task '+task.taskNumber:'');
export const taskLabel=(task:Data)=>taskTitle(task)+' in '+(safe(task.projectName)||'private project');
const listedTask=(task:Data,fallback:string)=>[safe(task.reference),taskTitle(task,fallback),safe(task.projectName)].filter(Boolean).join(' · ');
export const assignmentLabel=(task:Data)=>listedTask(task,'Private assignment');
const label=(kind:Kind,item:Data)=>kind==='project'?projectLabel(item):kind==='assignment'?assignmentLabel(item)+' · '+item.kind:listedTask(item,'Private task');

// Keep only offsets and a digest of the ordered, authorized rows. Both
// command modes reconstruct the list before speaking or opening a number.
export function workLists(state:Data,projects:Data[],rows:Data[],projectId:string){
  const scope=(kind:Kind,cross?:boolean)=>{
    if(kind==='project')return projects;
    const tasks=cross||!projectId?rows:rows.filter(row=>row.projectId===projectId);
    return kind==='assignment'?tasks.filter(row=>row.incomingAssignment===true).reverse():tasks;
  };
  function basis(kind:Kind,source:Data[],cross?:boolean){
    const access=kind==='project'?undefined:cross||!projectId?projects:projects.find(project=>project.id===projectId);
    return digest([kind,projectId,access,source]);
  }
  function current(kind:Kind){
    const order:Order|undefined=state[kind+'Order'];
    if(!order)return;
    const source=scope(kind,order.cross);
    if(order.basis!==basis(kind,source,order.cross)){
      delete state[kind+'Order'];
      return;
    }
    const selected=order.positions?order.positions.map(i=>source[i]):source;
    return {order,selected};
  }
  function item(kind:Kind,index:number){
    const list=current(kind);
    if(!list||index<0||index>=size)return;
    return list.selected[list.order.start+index];
  }
  function present(kind:Kind,order:Order,selected:Data[]):VoiceResult{
    const {start,spoken,filter}=order;
    const page=selected.slice(start,start+size);
    const labels=page.map((row,i)=>(i+1)+'. '+label(kind,row));
    const count=kind==='assignment'?3:4;
    const heard=[];
    let length=0;
    for(const text of labels.slice(spoken,spoken+count)){
      if(heard.length&&length+text.length>1050)break;
      heard.push(text);
      length+=text.length;
    }
    order.spoken+=heard.length;
    state[kind+'Order']=order;
    const noun=kind+'s';
    const more=[...(start+size<selected.length?['next '+noun]:[]),...(start?['previous '+noun]:[])];
    const range=more.length?'Showing '+(start+1)+'–'+(start+page.length)+' of '+selected.length+'. ':'';
    const heading=kind==='assignment'?'Incoming assignments':kind==='project'?'Projects':filter==='incident'?'Incident tasks':'Tasks';
    const open=' Say open '+kind+' followed by '+(kind==='project'?'the name or ':'')+
      (page.some(row=>row.taskNumber)?'the list number at the start of the entry.':more.length?'its number on this page.':'its number.');
    return {summary:heading+'. '+range+heard.join('. ')+'.'+open+
      (order.spoken<page.length?' Say read more '+noun+' to continue.':'')+
      (more.length?' Say '+more.join(' or ')+' to change pages.':''),
      detail:(range?range+'\n':'')+labels.join('\n')};
  }
  function begin(kind:Kind,items?:Data[],filter?:string):VoiceResult{
    if(kind==='assignment')delete state.taskOrder;
    if(kind==='task')delete state.assignmentOrder;
    delete state[kind+'Order'];
    const cross=kind==='task'&&!!items?.some(item=>item.projectId!==projectId);
    const source=scope(kind,cross);
    // A named ambiguity or switch-project request can select a subset.
    // Use indices in the original ordering, never labels as identifiers.
    const include=items&&new Set(items);
    const positions=include||filter?source.flatMap((row,i)=>
      (!include||include.has(row))&&(!filter||filter===row.kind)?[i]:[]):undefined;
    const selected=positions?positions.map(i=>source[i]):source;
    if(!selected.length)return {summary:kind==='project'?'No other accessible private project. You can create a private project.':
      kind==='assignment'?'No incoming assignments in this private scope.':'No matching tasks in this scope.'};
    return present(kind,{basis:basis(kind,source,cross),start:0,spoken:0,positions,filter,cross},selected);
  }
  const unavailable=(kind:Kind)=>({summary:'The '+kind+' list is unavailable or changed. Say list '+kind+'s again.'});
  function read(command:string):VoiceResult|undefined{
    const single=/^(?:read|describe)(?: me)? (?:the )?(project|task|assignment|incident|feature|design) ((?:number )?\w+)$/u.exec(command);
    if(single&&ordinal(single[2])>=0){
      const kind=kindOf(single[1]),index=ordinal(single[2]),row=item(kind,index),filter=itemKind(single[1]);
      if(!row||filter&&row.kind!==filter)return unavailable(kind);
      return {summary:(index+1)+'. '+label(kind,row)+'.'};
    }
    const move=/^(?:(?:list|show|read)(?: me)? )?(?:the )?(next|previous|older|newer|more)(?: page of)? (projects|tasks|work|incidents|alerts|pages|features|designs|(?:incoming )?assignments)$/u.exec(command);
    if(!move)return;
    const [,direction,word]=move,kind=kindOf(word.replace(/^incoming /,''));
    if(kind!=='assignment'&&['older','newer'].includes(direction))
      return {summary:'Say next '+word+' or previous '+word+' to change pages.'};
    const list=current(kind);
    if(!list)return unavailable(kind);
    const {order,selected}=list;
    if(itemKind(word)&&order.filter!==itemKind(word))return {summary:'Say list '+word+' first.'};
    if(direction==='more'&&order.spoken<Math.min(size,selected.length-order.start))
      return present(kind,order,selected);
    const start=order.start+(['previous','newer'].includes(direction)?-size:size);
    if(start<0||start>=selected.length)return {summary:'There are no more '+kind+'s in that direction. The current page is unchanged.'};
    return present(kind,{...order,start,spoken:0},selected);
  }
  return {begin,item,read,unavailable};
}
