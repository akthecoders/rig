import {createHash} from 'node:crypto';
import {Fault} from './registry.ts';
export type Data=Record<string,any>;
export const isRecord=(x:unknown):x is Data=>!!x&&typeof x==='object'&&!Array.isArray(x);
export function fail(status:number,message:string,code?:string):never{throw new Fault(status,message,code)}
export function stale():never{return fail(409,'Work changed. Refresh and compare before continuing.','STALE_REVISION')}
export function missing():never{return fail(404,'Item unavailable.','NOT_AVAILABLE')}
export function textField(value:unknown,max=2000,empty=false):string{
  if(typeof value!=='string'||!value.isWellFormed()||value.includes('\0')||[...value].length>max||(!empty&&!value.trim()))fail(400,'Invalid text.');
  return value;
}
export function id(value:unknown):string {
  if(typeof value!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value))fail(400,'Invalid identifier.');
  return value;
}
export function revisionText(value:unknown):string{
  if(typeof value!=='string'||!/^(0|[1-9][0-9]{0,18})$/.test(value)||BigInt(value)>9223372036854775807n)fail(400,'Invalid revision.');
  return value;
}
export function expected(value:unknown,n:number|string|bigint){
  if(revisionText(value)!==String(n))stale()
}
export function only(o:Data,keys:string){
  const allowed=new Set(keys.split(' '));
  if(!isRecord(o)||Object.keys(o).some(k=>!allowed.has(k)))fail(400,'Unexpected field.');
}
export function canonical(x:unknown):string {
  if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';
  if(isRecord(x))return '{'+Object.keys(x).sort().filter(k=>x[k]!==undefined).map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';
  return JSON.stringify(x);
}
export const digest=(x:unknown)=>createHash('sha256').update(canonical(x)).digest('hex');

// Parse once for syntax, then walk the tokens to reject duplicate or unsafe
// keys even when two spellings differ only in JSON escape sequences.
export function decode(raw:string):Data {return parseRecord(raw,false)}
// Inference servers can include fractional timing and sampling metadata.
export function decodeProvider(raw:string):Data {return parseRecord(raw,true)}
// Trial costs must be literal integers. JSON.parse can round fractional
// spellings to a safe integer before the schema checks them.
export function decodeIntegerRecord(raw:string):Data {return parseRecord(raw,false,true)}

// Only selected measurements need a precision check. Keep the decoded
// objects unchanged, and bind fractional precision to the original field.
// Node 24 gives primitive revivers the spelling before Number rounding.
export type ObservationPrecision=(row:object,keys:readonly string[],places?:number)=>void;
export function decodeObservation(raw:string){
  const fractions=new WeakMap<object,Map<string,number>>();
  const input=parseRecord(raw,true,false,function(key,value,token){
    if(typeof value!=='number')return value;
    if(!token?.source)fail(400,'Observation precision unavailable.');
    const [coefficient,exponent='0']=token.source.split(/[eE]/);
    const [whole,fraction='']=coefficient.replace(/^-/,'').split('.');
    const digits=whole+fraction;
    let end=digits.length;
    while(end&&digits[end-1]==='0')end--;
    const places=end?end-whole.length-Number(exponent):0;
    if(places>0){
      const fields=fractions.get(this)??new Map<string,number>();
      fields.set(key,places);
      fractions.set(this,fields);
    }
    return value;
  });
  const exact:ObservationPrecision=(row,keys,places=0)=>{
    const fields=fractions.get(row);
    if(fields&&keys.some(key=>(fields.get(key)??0)>places))fail(400,'Invalid observation precision.');
  };
  return {input,exact};
}
type NumberSource=(this:object,key:string,value:unknown,token?:{source?:string})=>unknown;
function parseRecord(raw:string,provider:boolean,integerTokens=false,revive?:NumberSource):Data {
  let x;
  try{x=JSON.parse(raw,revive)}catch{fail(400,'Invalid JSON.')}
  if(!isRecord(x))fail(400,'Expected an object.');
  const stack:Set<string>[]=[];
  for(const [token] of raw.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"\s*:?|[[\]{}]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)){
    if(token==='['||token==='{'){
      if(stack.length>=48)fail(400,'Request too deeply nested.');
      stack.push(new Set());
    }else if(token==='}'||token===']')stack.pop();
    else if(token.startsWith('"')){
      const key=token.endsWith(':'),v=JSON.parse(key?token.slice(0,-1):token) as string;
      if(!v.isWellFormed()||v.includes('\0'))fail(400,'Invalid Unicode.');
      if(key){
        const keys=stack.at(-1)!;
        if(keys.has(v)||['__proto__','prototype','constructor'].includes(v))fail(400,'Duplicate or unsupported key.');
        keys.add(v);
      }
    }else if(integerTokens&&/[eE.]/.test(token)||!(provider?Number.isFinite:Number.isSafeInteger)(Number(token)))fail(400,'Expected a safe integer.');
  }
  return x;
}
export function errorResult(e:unknown,requestId?:string){
  const known=e instanceof Fault, status=known?e.status:500;
  const codes:Record<number,string>={400:'INVALID_REQUEST',401:'INVALID_CONTEXT',403:'ACCESS_DENIED',404:'NOT_AVAILABLE',409:'STALE_REVISION',413:'LIMIT_EXCEEDED',503:'UNAVAILABLE'};
  return {status,body:{version:2,requestId,ok:false,error:{code:known&&e.code||codes[status]||'INTERNAL',message:known?e.message:'Local request failed.',retryable:false}}};
}
