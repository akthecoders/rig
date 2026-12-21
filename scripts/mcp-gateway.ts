// Accept one short-lived bootstrap by private pipe. Demo inventory and
// explicitly paired MCP access are mutually exclusive.
import {privatePipe} from './private-pipe.ts';
import {only} from '../src/contracts.ts';
import {bridgePins,bridgeService,demoService,startGateway} from '../src/gateway/index.ts';
import {contextSchema,parse} from '../src/gateway/service.ts';

async function bootstrap(){
  const value=await privatePipe(1024*1024);
  const actor=parse(contextSchema,value.context);
  if(value.version===2&&value.action==='pins'){
    only(value,'version action context bridge');
    const {binding,records}=bridgePins(actor,value.bridge);
    process.stdout.write(JSON.stringify({version:2,binding,records:records.map(({descriptor,digest})=>({descriptor,digest}))})+'\n');
    return;
  }
  if(value.version===2){
    only(value,'version port bearer context bridge pageSize requestsPerMinute');
    if(value.bearer===value.bridge?.bearer||value.port===value.bridge?.port)throw Error();
    const service=bridgeService(actor,value.bridge);
    try{
      const gateway=await startGateway({context:()=>service.active()?actor:undefined,service,bearer:value.bearer,
        port:value.port,pageSize:value.pageSize,requestsPerMinute:value.requestsPerMinute});
      if(Number(new URL(gateway.url).port)===value.bridge.port){await gateway.close();throw Error()}
      return {...gateway,close:async()=>{service.close();await gateway.close()}};
    }catch{service.close();throw Error()}
  }
  only(value,'version port bearer context inventory pageSize requestsPerMinute');
  if(value.version!==1)throw Error();
  return startGateway({context:()=>actor,service:demoService(value.inventory),bearer:value.bearer,
    port:value.port,pageSize:value.pageSize,requestsPerMinute:value.requestsPerMinute});
}
if(import.meta.main){
  try{
    const gateway=await bootstrap();
    if(gateway){
      const {expiresAt}=gateway.status();
      const stop=()=>void gateway.close().catch(()=>{process.exitCode=1});
      process.once('SIGINT',stop);
      process.once('SIGTERM',stop);
      process.stdout.once('error',stop);
      setTimeout(stop,Math.max(0,expiresAt-Date.now())).unref();
      process.stdout.write(JSON.stringify({version:1,url:gateway.url,expiresAt})+'\n');
    }
  }catch{
    process.stderr.write('Could not start the controlled MCP gateway. Check the private bootstrap and local port.\n');
    process.exitCode=1;
  }
}
