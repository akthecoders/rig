import {seed,type Seed,type Route} from '../../fixtures/lab/seeds.ts';
import {readSources} from './broker.ts';

// A separate, online-only metric for the synthetic incident. Never add it to
// the ordinary Relay seed, catalog, reports, evidence index or model inputs.
export async function transientMetric(route:Route,checkAccess:()=>void){
  const fixture=seed('relay','incident');
  const sample={project:fixture.project,kind:'metric',id:'private-queue',revision:'1',
    value:{service:'delivery-api',at:fixture.asOf,name:'queue.delay',unit:'ms',ms:1387}};
  const live:Seed={
    ...fixture,
    get generation(){return fixture.generation},
    read(source){return source==='monitoring'?[sample]:[]},
    allowed(){return fixture.allowed().filter(source=>source==='monitoring')}
  };
  checkAccess();
  const {observations}=await readSources(live,route,['monitoring'],{
    onPage:checkAccess,beforeRead:checkAccess,onRead:checkAccess
  });
  checkAccess();
  const [row]=observations;
  if(observations.length!==1||!row||row.id!==sample.id||row.project!==sample.project||
    row.revision!==sample.revision||row.value.name!==sample.value.name||row.value.service!==sample.value.service||
    row.value.at!==sample.value.at||row.value.unit!=='ms'||!Number.isSafeInteger(row.value.ms)||row.value.ms<0)
    throw Error('Unavailable measurement.');
  return row.value.ms as number;
}
