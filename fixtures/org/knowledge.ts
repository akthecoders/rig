// Synthetic Harbor sources. The broker supplies both transport implementations,
// identifies duplicate observations, validates the route and rechecks authorization.
import {sourceFor,sources,type Row,type Seed} from '../lab/seeds.ts'
import {readSources} from '../../src/lab/broker.ts'
import {reviewStatus} from '../../src/lab/answers.ts'
import {leaver} from './people.ts'

export const project='Dispatch'
const asOf='2026-12-20T09:35:00Z'
export function harborFeed(rows:Row[],caller=leaver):Seed{
  const revoked=new Set<string>()
  let generation=1
  return {
    // "work" selects Rig's existing source schemas. No North records are imported.
    dataset:'work',project,org:'Harbor',caller,asOf,
    allowed:()=>sources.filter(s=>!revoked.has(s)&&rows.some(row=>sourceFor(row.kind)===s)),
    read:source=>revoked.has(source)?[]:structuredClone(rows.filter(row=>sourceFor(row.kind)===source)),
    revoke(scope){revoked.add(scope);generation++},
    get generation(){return generation}
  }
}

export function deliveryContract(revision:string,maxBytes:number):Row{
  return {id:'POD-API',kind:'contract',project,revision,value:{
    revision,service:'dispatch-proof',method:'POST',path:'/parcels/proof',maxBytes,
    acceptedTypes:['image/jpeg','image/png']
  }}
}

// Two independent preference changes by different authors. Only a complete
// matching CI inventory counts, even if an obsolete head has passed before.
export async function verification(change:string,author:string,field:string,mode:'clean'|'stale'|'incomplete'){
  const revision=change+'-2',old=change+'-1'
  const checks=['owner-scope','old-client']
  const rows:Row[]=[
    {id:change,kind:'review',revision,project,value:{revision,author,field,requiredChecks:checks}},
    {id:'inventory',kind:'ci-list',revision,project,value:{
      revision,asOf,complete:mode!=='incomplete',checks:mode==='stale'?checks.slice(0,1):checks
    }},
    ...checks.map(check=>{
      const rev=mode==='stale'&&check==='old-client'?old:revision
      return {id:check,kind:'ci',revision:rev,project,value:{check,revision:rev,result:'passed'}}
    })
  ]
  const state=harborFeed(rows,author)
  const {observations}=await readSources(state,'mixed',['ci','forge'])
  const report=reviewStatus(state,observations,observations.find(o=>o.kind==='review'))
  return {answer:report.answer,example:{change,independentCheck:report.answer==='passed',reverted:false}}
}
