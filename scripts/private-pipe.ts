import {fstatSync} from 'node:fs';
import {decodeIntegerRecord} from '../src/contracts.ts';

// An operator provides one record on a private descriptor. Disallow TTYs,
// argv configuration, regular files, ambiguous encodings and extra records.
export async function privatePipe(max:number){
  const source=fstatSync(0);
  if(process.argv.length!==2||process.stdin.isTTY||!source.isFIFO()&&!source.isSocket())throw Error();
  const chunks:Buffer[]=[];
  let size=0,body:Buffer|undefined;
  try{
    for await(const chunk of process.stdin){
      if(!Buffer.isBuffer(chunk))throw Error();
      chunks.push(chunk);
      if((size+=chunk.length)>max)throw Error();
    }
    body=Buffer.concat(chunks,size);
    return decodeIntegerRecord(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(body));
  }finally{
    body?.fill(0);
    for(const chunk of chunks)chunk.fill(0);
  }
}
