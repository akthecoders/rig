// V1 is a disposable loopback exercise. V2 takes an explicit operator
// approval of exact per-user HTTPS destinations and read selectors.
import {authorizedEnrollment,previewEnrollment} from '../src/provider-relay/enrollment.ts';
import {privatePipe} from './private-pipe.ts';
import {only} from '../src/contracts.ts';
import {loopbackProvider,startProviderRelay} from '../src/provider-relay/index.ts';
import {actor,ensure} from '../src/provider-relay/service.ts';

async function bootstrap(){
  const input=await privatePipe(65536);
  if(input.version===2){
    if(input.action==='preview'){
      process.stdout.write(JSON.stringify(previewEnrollment(input))+'\n');
      return;
    }
    return startProviderRelay(authorizedEnrollment(input));
  }
  only(input,'version port upstreamPort context policy bearer ingress issuerScope assignmentScope');
  ensure(input.version===1&&input.port!==input.upstreamPort);
  const user=actor(input.context);
  const relay=await startProviderRelay({port:input.port,context:()=>user,policy:input.policy,
    bearer:input.bearer,ingress:input.ingress,issuerScope:input.issuerScope,assignmentScope:input.assignmentScope,
    service:loopbackProvider(input.upstreamPort)});
  if(relay.port===input.upstreamPort){await relay.close();throw Error()}
  return relay;
}
if(import.meta.main){
  try{
    const relay=await bootstrap();
    if(relay){
      const {expiresAt}=relay.status();
      const stop=()=>void relay.close().catch(()=>{process.exitCode=1});
      process.once('SIGINT',stop);process.once('SIGTERM',stop);
      process.stdout.once('error',stop);
      setTimeout(stop,Math.max(0,expiresAt-Date.now())).unref();
      process.stdout.write(JSON.stringify({version:1,url:relay.url,expiresAt,
        subscription:relay.subscription,format:relay.format,issuerScope:relay.issuerScope,assignmentScope:relay.assignmentScope})+'\n');
    }
  }catch{
    process.stderr.write('The controlled provider relay could not start.\n');
    process.exitCode=1;
  }
}
