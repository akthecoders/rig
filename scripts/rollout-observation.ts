// Offline input helper. No profile, network or service authority. An integrity
// stamp only binds the supplied snapshot to the text the engineer reviewed.
import {decodeIntegerRecord} from '../src/contracts.ts';
import {readRolloutObservation,rolloutSourceDigest} from '../src/delivery/rollout-evidence.ts';

export function stampRollout(raw:string){
  const record=decodeIntegerRecord(raw);
  // Do not silently replace an existing stamp on a modified receipt.
  if(!Object.hasOwn(record,'sourceDigest'))record.sourceDigest=rolloutSourceDigest(record);
  const output=JSON.stringify(record);
  readRolloutObservation(output);
  return output;
}

if(import.meta.main){
  if(process.argv.length!==2||process.stdin.isTTY){
    console.error('Pipe one version 2 rollout_observation JSON record on stdin. Include the observer and receipt ID, time, exact release lineage and v1 cohorts.');
    process.exitCode=2;
  }else try{
    const bytes:Buffer[]=[];
    let size=0;
    for await(const chunk of process.stdin){
      const buffer=Buffer.from(chunk);
      if((size+=buffer.length)>96_000)throw Error();
      bytes.push(buffer);
    }
    const raw=new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(bytes));
    process.stdout.write(stampRollout(raw)+'\n');
  }catch{
    console.error('Cannot stamp this record. Check the version, release identity, cohort format and any existing stamp.');
    process.exitCode=1;
  }
}
