import assert from 'node:assert/strict';
import type {Seed,Source,Row} from '../lab/seeds.ts';
import {readSources} from '../../src/lab/broker.ts';
import type {Data} from '../../src/contracts.ts';
import type {Check} from './organization.ts';

// The transport under test cannot manufacture its own expected read log.
// These snapshots are taken before the broker opens its loopback listeners.
export async function verifySources(authority:{org:string;project:string},event:Data,build:Data,title:string,pass:Check){
  const {project,org}=authority;
  const revision=build.oid, asOf=new Date(build.observedAt).toISOString().replace('.000Z','Z');
  const make=(kind:string,id:string,value:Data):Row=>({project,kind,id,revision,value});
  const table:Partial<Record<Source,Row[]>>={
    tracker:[make('workitem','WM-31',{title})],
    forge:[make('commit','head',{oid:revision})],
    ci:[make('build','ci-run',{run:build.run,checks:build.checks})],
    release:[make('deployment','canary',{artifact:build.artifactId})],
    pager:[make('incident','WM-92',{eventId:event.eventId,reading:event.reading})],
    monitoring:[make('metric','latency',{value:build.waitMs,unit:'ms'}),
      make('log','retry-output',{samples:build.samples,artifact:build.artifactId,waitMs:build.waitMs})]
  };
  const expected=Object.values(table).flat().sort((a,b)=>a.id.localeCompare(b.id));
  const sources=Object.keys(table) as Source[];
  assert.equal(event.reading.value,build.waitMs);
  const ledger:Source[]=[];
  let generation=1;
  const state:Seed={project,org,asOf,dataset:'relay',caller:'synthetic-on-call',
    get generation(){return generation},
    allowed:()=>generation===1?sources.slice():[],revoke:()=>{generation++},
    read:source=>{
      assert.equal(generation,1);
      ledger.push(source);
      return structuredClone(table[source]!);
    }};
  for(const variant of ['current','direct','mixed'] as const){
    const start=ledger.length;
    const result=await readSources(state,variant,[...sources,'directory'],variant==='mixed'?{duplicateRoute:'pager'}:{});
    const wanted=variant==='mixed'?[...sources,'pager']:sources.slice();
    assert.deepEqual(ledger.slice(start).sort(),wanted.sort());
    assert.equal(result.calls,wanted.length);
    assert.deepEqual(result.observations.map(({id,project,kind,revision,value})=>({id,project,kind,revision,value})),expected);
    assert.equal(result.inventory.status,'complete');
    assert.equal(result.inventory.capabilities.length,sources.length);
  }
  const count=ledger.length;
  await assert.rejects(readSources(state,'current',sources,{beforeRead:()=>state.revoke('pager')}));
  assert.equal(ledger.length,count);
  pass('One event across six sources','The task, commit, build, deployment, page and monitoring readings matched the service log for MCP, direct and mixed reads. Nineteen authorized reads returned seven distinct records per route. A duplicate page collapsed and revocation before dispatch added no reads.');
}
