import {createHash,randomUUID} from 'node:crypto';
import {Fault} from '../registry.ts';

export type Fields = Record<string,any>;
export type Block = Fields & {id:string,type:string};
export type Source = {evidenceId:string,routeId:string,revision:string,grantId:string,grantRevision:string};

export function fail(status:number,code:string,message:string):never {
  throw Object.assign(new Fault(status,message),{code});
}
export function check(ok:unknown):asserts ok {
  if (!ok) fail(400,'INVALID_INPUT','Invalid document input.');
}
export function stale():never {
  fail(409,'STALE_REVISION','Refresh the discussion and inspect a current suggestion.');
}
export function hidden():never {
  fail(404,'NOT_AVAILABLE','Document unavailable.');
}

export function fields(value:unknown,keys:string):asserts value is Fields {
  const allowed=keys.split(' ');
  check(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(k=>allowed.includes(k)));
}
export function text(s:any,max=160,empty=false):string {
  check(typeof s==='string'&&s.length<=max*2&&s.isWellFormed()&&!s.includes('\0')&&
    (empty||s.trim().length>0)&&Array.from(s).length<=max);
  return s;
}
export function rev(x:unknown):bigint {
  check(typeof x==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(x)&&BigInt(x)<=9223372036854775807n);
  return BigInt(x);
}
function int(x:unknown,low:number,high:number):number {
  check(typeof x==='number'&&Number.isSafeInteger(x)&&x>=low&&x<=high);
  return x;
}

// Only I-JSON records made from validated fields enter a content digest.
function canonical(v:any):string {
  if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';
  if(v&&typeof v==='object')return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
  return JSON.stringify(v);
}
export function digest(value:any):string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

export function source(value:any):Source {
  const keys=['evidenceId','routeId','revision','grantId','grantRevision'];
  for(const k of keys) text(value?.[k],256);
  return value;
}
export function validateCandidate(title:string,blocks:Block[],sources:Source[]) {
  text(title);
  check(sources.length<=64);
  if(Buffer.byteLength(canonical({documentVersion:1,title,blocks,sources}))>131072)
    fail(413,'TOO_LARGE','Document exceeds 128 KiB.');
  const refs=new Set(sources.map(s=>JSON.stringify([s.evidenceId,s.revision])));
  for(const b of blocks) if(b.type==='evidence')check(refs.has(JSON.stringify([b.evidenceId,b.revision])));
}

export function blocks(input:any,prior:Block[]):Block[] {
  check(Array.isArray(input)&&input.length<=256);
  const allowed=new Set(prior.map(b=>b.id)),seen=new Set<string>();
  return input.map((raw:any)=>{
    check(raw&&typeof raw==='object');
    const id=raw.id===undefined?randomUUID():text(raw.id);
    check(!seen.has(id)&&(raw.id===undefined||allowed.has(id)));
    seen.add(id);
    const type=raw.type;
    switch(type){
      case 'heading':
      case 'list':
      case 'code':
      case 'paragraph': {
        fields(raw,type==='heading'?'id type text level':'id type text');
        return {id,type,text:text(raw.text,8192,true),...(type==='heading'?{level:int(raw.level,1,3)}:{})};
      }
      case 'table':
        fields(raw,'id type rows');
        check(Array.isArray(raw.rows)&&raw.rows.length>0&&raw.rows.length<=32);
        return {id,type,rows:raw.rows.map((row:any)=>{
          check(Array.isArray(row)&&row.length===raw.rows[0].length&&row.length>=1&&row.length<=8);
          return row.map(cell=>text(cell,256,true));
        })};
      case 'evidence':
        fields(raw,'id type evidenceId revision');
        return {id,type,evidenceId:text(raw.evidenceId,256),revision:text(raw.revision,256)};
      case 'retry':
        fields(raw,'id type version delay mode budget');
        check((raw.version===undefined||raw.version===1)&&['exponential','fixed'].includes(raw.mode));
        return {id,type,version:1,delay:int(raw.delay,1,5),mode:raw.mode,budget:int(raw.budget,1,86400)};
      case 'timeline':
      case 'flow':
        fields(raw,'id type version entries');
        check((raw.version===undefined||raw.version===1)&&Array.isArray(raw.entries)&&raw.entries.length>=1&&raw.entries.length<=32);
        return {id,type,version:1,entries:raw.entries.map((e:any)=>{
          fields(e,'label detail');
          return {label:text(e.label),detail:text(e.detail,512)};
        })};
      default: return fail(400,'INVALID_INPUT','Unsupported document component.');
    }
  });
}

export function retry(b:Block) {
  const first=b.delay, second=b.mode==='fixed'?first:2*first;
  return {first,second,wait:first+second,budget:b.budget,passed:first+second<=b.budget};
}
export function describe(b:Block):string {
  if(b.type==='retry'){
    const r=retry(b);
    return `Wait ${r.first}s then ${r.second}s. ${r.wait}s / ${r.budget}s budget · ${r.passed?'Pass':'Fail'} (network time excluded)`;
  }
  if(b.type==='table')return b.rows.map((r:string[])=>r.join(' | ')).join('\n');
  if(b.type==='flow'||b.type==='timeline')return b.entries.map((e:Fields)=>e.label+' · '+e.detail).join('\n');
  if(b.type==='evidence')return b.evidenceId+' · revision '+b.revision;
  return b.text;
}

const graphemes=new Intl.Segmenter('en',{granularity:'grapheme'});
function boundary(s:string):boolean {
  return s.length>0;
}
function validRange(chars:string[],a:number,b:number):boolean {
  if(a<0||b<a||b>chars.length)return false;
  const str=chars.join(''),segments=graphemes.segment(str);
  return [a,b].every(x=>{
    if(!x||x===chars.length)return true;
    const offset=chars.slice(0,x).join('').length;
    return segments.containing(offset)?.index===offset;
  });
}
function span(blockId:string,chars:string[],from:number,to:number) {
  return {blockId,from,to,quote:chars.slice(from,to).join(''),prefix:chars.slice(Math.max(0,from-32),from).join(''),suffix:chars.slice(to,to+32).join('')};
}
export function selection(payload:any,body:Block[],cursor=false):Fields {
  fields(payload,cursor?'blockId from to':'blockId from to quote');
  if(!cursor&&Object.keys(payload).length===0)return {}; // whole document
  const b=body.find(b=>b.id===payload.blockId);
  check(b);
  if(!cursor&&Object.keys(payload).length===1)return {blockId:b.id};
  check(typeof b.text==='string');
  const chars:string[]=Array.from(b.text);
  const from=int(payload.from,0,chars.length),to=int(payload.to,from,chars.length);
  check(validRange(chars,from,to));
  if(cursor)return {blockId:b.id,from,to};
  const anchor=span(b.id,chars,from,to);
  check(boundary(anchor.quote)&&anchor.quote===payload.quote);
  return anchor;
}

export type Edit = {from:number,to:number,inserted:number,ambiguous?:boolean};
export function changeMap(old:Block[],next:Block[]):Record<string,Edit|null> {
  const map:Record<string,Edit|null>={};
  for(const b of old){
    const target=next.find(n=>n.id===b.id);
    if(!target||target.type!==b.type){map[b.id]=null;continue;}
    if(target.text===b.text)continue;
    const a=Array.from(b.text),z=Array.from(target.text);
    let left=0,right=0;
    while(left<Math.min(a.length,z.length)&&a[left]===z[left])left++;
    while(right<Math.min(a.length,z.length)&&a[a.length-1-right]===z[z.length-1-right])right++;
    // Multiple possible splices in repeated text cannot prove the selected occurrence.
    const overlap=Math.max(0,left+right-Math.min(a.length,z.length));
    right-=overlap;
    map[b.id]={from:left,to:a.length-right,inserted:z.length-right-left,...(overlap?{ambiguous:true}:{})};
  }
  return map;
}

export function reanchor(a:Fields,next:Block[],map:Record<string,Edit|null>,replacement:boolean):Fields|null {
  if(!a.blockId)return a;
  const edit=map[a.blockId],b=next.find(b=>b.id===a.blockId);
  if(edit===null||!b)return null;
  if(!edit||!a.quote)return a;
  if(edit.ambiguous)return null;
  let {from,to}=a;
  if(replacement)to=from+edit.inserted;
  else if(edit.to<=from){
    const delta=edit.inserted-(edit.to-edit.from);
    from+=delta;to+=delta;
  }else if(edit.from<to)return null;
  const chars:string[]=Array.from(b.text);
  if(!validRange(chars,from,to)||from===to)return null;
  const moved=span(a.blockId,chars,from,to);
  return replacement||moved.quote===a.quote?moved:null;
}
