// Deliberately tiny ustar subset. Paths were reviewed as plain relative
// names. Never unpack a received archive, even in a temporary host folder.
import {ensure,supervisorJob,type NodeJob} from './supervisor-policy.ts';

const block=512;
const padding=(size:number)=>(block-size%block)%block;
function expected(job:NodeJob){
  supervisorJob(job);
  const entries=new Map<string,Buffer|null>();
  for(const {path,text} of job.files){
    for(let i=path.indexOf('/');i>=0;i=path.indexOf('/',i+1))entries.set(path.slice(0,i)+'/',null);
    entries.set(path,Buffer.from(text));
  }
  return entries;
}
function checksum(bytes:Buffer){
  return bytes.reduce((sum,b,i)=>sum+(i>=148&&i<156?32:b),0);
}
export function nodeArchive(job:NodeJob){
  const parts:Buffer[]=[];
  for(const [name,data] of expected(job)){
    const h=Buffer.alloc(block);
    const number=(i:number,len:number,n:number)=>h.write(n.toString(8).padStart(len-1,'0'),i);
    h.write(name);
    number(100,8,data?0o444:0o555);
    number(108,8,0);number(116,8,0);
    number(124,12,data?.length??0);number(136,12,0);
    h.write(data?'0':'5',156);h.write('ustar\0'+'00',257);
    number(148,7,checksum(h));h[155]=32;
    parts.push(h);
    if(data)parts.push(data,Buffer.alloc(padding(data.length)));
  }
  return Buffer.concat([...parts,Buffer.alloc(block*2)]);
}

export function verifyNodeArchive(job:NodeJob,archive:Buffer){
  ensure(archive.length<=1048576&&archive.length%block===0);
  const remaining=expected(job);
  let offset=0,root='';
  while(offset<archive.length){
    const h=archive.subarray(offset,offset+block);
    if(h.every(b=>b===0))break;
    const field=(i:number,len:number)=>{
      const part=h.subarray(i,i+len),end=part.indexOf(0);
      ensure(part.every(b=>b<128)&&(end<0||part.subarray(end).every(b=>b===0||b===32)));
      return part.subarray(0,end<0?len:end).toString('ascii');
    };
    const octal=(i:number,len:number)=>{
      const value=field(i,len).trim();
      ensure(/^[0-7]+$/.test(value));
      return Number.parseInt(value,8);
    };
    ensure(octal(148,8)===checksum(h)&&field(257,6)==='ustar'&&field(263,2)==='00'&&
      field(157,100)===''&&field(345,155)===''&&octal(108,8)===0&&octal(116,8)===0);
    const name=field(0,100),kind=field(156,1),size=octal(124,12),mode=octal(100,8);
    ensure(kind==='0'||kind==='5');
    offset+=block;
    if(name==='./'||name==='workspace/'&&mode===0o755){
      ensure(!root&&offset===block&&kind==='5'&&size===0&&mode===0o755);
      root=name;
      continue;
    }
    ensure(!root||name.startsWith(root));
    const path=(root||name.startsWith('./'))?name.slice(root.length||2):name;
    const data=remaining.get(path);
    ensure(data!==undefined&&kind===(data?'0':'5')&&mode===(data?0o444:0o555)&&size===(data?.length??0));
    remaining.delete(path);
    if(data)ensure(data.equals(archive.subarray(offset,offset+size)));
    offset+=size;
    ensure(archive.subarray(offset,offset+padding(size)).every(b=>b===0));
    offset+=padding(size);
  }
  ensure(!remaining.size&&offset+2*block<=archive.length&&archive.subarray(offset).every(b=>b===0));
}
