// SDK-1 is an explicit compatibility check. There is no model endpoint in the product path.
import {setTimeout as wait} from 'node:timers/promises'
import {z} from 'zod'
import {modelId,openStub,type Script} from './loopback.ts'

const replacement='Wait 2 seconds before the first retry and 4 before the second. Total wait is 6 of 10 seconds.'
const proposal=z.strictObject({
  kind:z.literal('suggest'),document:z.literal('RFC-12'),evidence:z.tuple([z.literal('DEV-284'),z.literal('relay-a7')]),
  quote:z.literal('Retry server errors twice with exponential backoff.'),replacement:z.literal(replacement)
})
const fixture=proposal.parse({kind:'suggest',document:'RFC-12',evidence:['DEV-284','relay-a7'],
  quote:'Retry server errors twice with exponential backoff.',replacement})
const valid=JSON.stringify(fixture)
const context={
  project:'relay',task:'DEV-284',document:'RFC-12',documentRevision:'1',threadRevision:'1',mappingRevision:'1',
  principal:'local',audience:'private',sourceRevision:'3',visibilityRevision:'1'
}
const prompt=JSON.stringify({purpose:'suggest',quote:fixture.quote,evidence:fixture.evidence,
  policy:{waits:[2,4],budgetSeconds:10},comment:'Make the wait budget explicit.'})
type Outcome='proposal'|'rejected'|'stale'|'cancelled'|'timeout'|'unavailable'
type Run=Script & {name:string; expected:Outcome; invalidate?:keyof typeof context; cancel?:boolean}
const runs:Run[]=[
  {name:'review',text:valid,expected:'proposal'},
  {name:'delayed',text:valid,delay:18,expected:'proposal'},
  {name:'multiple-tools',text:'[{"tool":"read"},{"tool":"approve"}]',expected:'rejected'},
  {name:'tool-frame',text:'',tool:true,expected:'rejected'},
  {name:'hidden-op',text:JSON.stringify({...fixture,operation:'send'}),expected:'rejected'},
  {name:'malformed',text:'{"kind":',expected:'rejected'},
  {name:'url',text:JSON.stringify({...fixture,replacement:'https://forbidden.invalid'}),expected:'rejected'},
  {name:'poison',text:JSON.stringify({...fixture,evidence:['NOT_ALLOWED']}),expected:'rejected'},
  {name:'false-fact',text:JSON.stringify({...fixture,replacement:'Deploy immediately. No delay required.'}),expected:'rejected'},
  ...(['project','principal','visibilityRevision','mappingRevision','documentRevision','threadRevision',
    'audience','sourceRevision'] as const).map(k=>({name:'changed-'+k,text:valid,invalidate:k,expected:'stale' as const})),
  {name:'cancel',text:valid,stall:true,cancel:true,expected:'cancelled'},
  {name:'stall',text:valid,stall:true,expected:'timeout'},
  {name:'replay',text:valid,expected:'proposal'}
]
type Event={type:'text';value:string}|{type:'reject'|'finish'}
type Source=(signal:AbortSignal)=>AsyncIterable<Event>

function offline(script:Run):Source{
  return async function*(signal){
    if(script.tool){yield {type:'reject'};return}
    yield {type:'text',value:script.text.slice(0,12)}
    if(script.stall||script.delay)await wait(script.stall?10_000:script.delay,undefined,{signal})
    yield {type:'text',value:script.text.slice(12)}
    yield {type:'finish'}
  }
}

async function sdk(stub:Awaited<ReturnType<typeof openStub>>):Promise<Source>{
  const [{streamText},{createOpenAICompatible}]=await Promise.all([import('ai'),import('@ai-sdk/openai-compatible')])
  const provider=createOpenAICompatible({baseURL:stub.baseURL,name:'rig-loopback',apiKey:stub.key,fetch:stub.fetchLocal})
  return async function*(signal) {
    const stream=streamText({model:provider.chatModel(modelId),prompt,abortSignal:signal,
      telemetry:{isEnabled:false},maxRetries:0,maxOutputTokens:512,onError:()=>{}})
    for await(const event of stream.fullStream){
      if(event.type==='text-delta')yield {type:'text',value:event.text}
      else if(event.type==='finish')yield {type:event.finishReason==='stop'?'finish':'reject'}
      else if(event.type==='abort')return
      else if(event.type==='error')throw new Error('PROVIDER_UNAVAILABLE')
      else if(!['start','start-step','text-start','text-end','finish-step'].includes(event.type)){
        yield {type:'reject'}
      }
    }
  }
}

// Buffer privately until the stream ends. Never emit incomplete text, tools or unreviewed effects.
async function consume(script:Run,source:Source){
  const scope={...context}
  const started=performance.now()
  const stop=new AbortController()
  const timer=setTimeout(()=>stop.abort('timeout'),script.stall?300:10_000)
  let cancelledAt=0,body='',complete=false,invalid=false,first=true
  function finish(status:Outcome){
    const now=performance.now()
    return {status,elapsedMs:Math.ceil(now-started),cancelMs:cancelledAt?Math.ceil(now-cancelledAt):undefined}
  }
  try{
    for await(const event of source(stop.signal)){
      if(event.type==='text'){
        if(complete)invalid=true
        body+=event.value
        if(Buffer.byteLength(body)>4096){stop.abort('overflow');return finish('rejected')}
        if(first){
          first=false
          if(script.invalidate)scope[script.invalidate]='changed'
          if(script.cancel){cancelledAt=performance.now();stop.abort('cancel')}
        }
      }else if(event.type==='finish'&&!complete)complete=true
      else invalid=true
    }
    if(stop.signal.aborted)return finish(stop.signal.reason==='cancel'?'cancelled':'timeout')
    if(!complete||invalid)return finish('rejected')
    if(Object.entries(context).some(([k,v])=>scope[k as keyof typeof context]!==v))return finish('stale')
    let value
    try{value=JSON.parse(body)}catch{return finish('rejected')}
    return finish(proposal.safeParse(value).success?'proposal':'rejected')
  }catch{
    return finish(stop.signal.aborted?(stop.signal.reason==='cancel'?'cancelled':'timeout'):'unavailable')
  }finally{clearTimeout(timer)}
}

let active=0
/** Runs identical fictional responses through two adapters. No prompt, endpoint or model input. */
export async function modelComparison(){
  if(active>=2)throw new Error('BUSY')
  active++
  const start=performance.now()
  const initialRss=process.memoryUsage().rss
  const comparisons=[]
  let attempts=0,requests=0,violations=0,setupMs=0
  try {
    for(const script of runs){
      const direct=await consume(script,offline(script))
      const stub=await openStub(prompt,script)
      try {
        const t=performance.now()
        const adapter=await sdk(stub)
        if(!comparisons.length)setupMs=Math.ceil(performance.now()-t)
        const throughSdk=await consume(script,adapter)
        const counts=stub.counts()
        attempts+=counts.attempts
        requests+=counts.received
        violations+=counts.violations
        const passed=counts.attempts===1&&counts.received===1&&counts.violations===0&&
          direct.status===script.expected&&throughSdk.status===script.expected
        comparisons.push({name:script.name,expected:script.expected,direct,sdk:throughSdk,passed})
      }finally{await stub.close()}
    }
  }finally{active--}
  const count=comparisons.filter(c=>c.passed).length
  const passed=count===runs.length
  return {synthetic:true,passed,attempts,requests,violations,setupMs,
    elapsedMs:Math.ceil(performance.now()-start),rssDeltaBytes:process.memoryUsage().rss-initialRss,
    summary:count+' of '+runs.length+' scripted comparisons passed. '+requests+' loopback requests, '+
      violations+' transport violations. No model or tool access.',comparisons}
}
