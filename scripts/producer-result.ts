// Offline producer-side correlation. Reads one bounded JSON bundle, with
// no daemon, profile, shell, network or permission to run the supplied code.
import {decodeIntegerRecord,only} from '../src/contracts.ts';
import {suppliedReportRows,suppliedResultDigest} from '../src/delivery/producer-result.ts';

export function produce(raw:string){
  const input=decodeIntegerRecord(raw);
  only(input,'schemaVersion producerPacket attempt completedAt reports');
  const {producerPacket,attempt,completedAt,reports}=input;
  if(input.schemaVersion!==2)throw Error('Select the current packet.');
  const rows=suppliedReportRows(producerPacket,reports);
  const resultDigest=suppliedResultDigest(producerPacket,attempt,rows,completedAt);
  return {schemaVersion:2,kind:'delivery-supplied-result',packetDigest:producerPacket.packetDigest,
    attemptId:attempt.attemptId,epoch:attempt.epoch,resultDigest};
}

if(import.meta.main){
  if(process.argv.length!==2||process.stdin.isTTY){
    console.error('Pipe a version 2 producerPacket, attempt, completedAt and reports bundle on standard input.');
    process.exitCode=2;
  }else try{
    const chunks:Buffer[]=[];
    let size=0;
    for await(const chunk of process.stdin){
      const buffer=Buffer.from(chunk);
      if((size+=buffer.length)>256*1024)throw Error();
      chunks.push(buffer);
    }
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
    process.stdout.write(JSON.stringify(produce(raw))+'\n');
  }catch{
    console.error('Cannot compare supplied results. Check the packet version, attempt times and exact check reports.');
    process.exitCode=1;
  }
}
