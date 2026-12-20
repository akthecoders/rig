import {z} from 'zod'
import {listen,mcpService} from '../../fixtures/lab/services.ts'
import {sources} from '../../fixtures/lab/seeds.ts'
import {mcpClient} from './broker.ts'

const operations=['rig.resume.get','rig.knowledge.search','rig.capabilities.list'] as const
type Operation=typeof operations[number]
type View={
  projectId:string
  onlineOnly?:boolean
  capabilities:string[]
  checkpointRevision:string
  references:{id:string;revision:string;onlineOnly?:boolean}[]
}
type Grant={
  clientId:string
  projectId:string
  expiresAt:number
  operations:Operation[]
  // Recheck the exact account, policy, binding, mapping and generation before each delivery.
  current:()=>boolean
}
const alias=z.string().regex(/^[a-zA-Z0-9_.-]{1,96}$/)
const knownReads=new Set(sources.map(s=>s+'.read'))
const selection=z.strictObject({projectId:alias,query:alias.optional()})

/** Host-only API. A fresh, explicit grant exposes a bounded, read-only projection to one
 * registered client over an ephemeral authenticated local channel. No credential in the URL. */
export async function openReadBridge(grant:Grant|undefined,getView:()=>View) {
  if(!grant||!Array.isArray(grant.operations)||typeof grant.current!=='function'||
    grant.operations.some(op=>!operations.includes(op)))throw new Error('ACCESS_DENIED')
  const {clientId,projectId,expiresAt,current}=grant
  const enabled=operations.filter(op=>grant.operations.includes(op))
  let revoked=false
  const start=performance.now()
  const remaining=expiresAt-Date.now()
  const authorized=()=>{
    if(revoked||Date.now()>=expiresAt||performance.now()-start>=remaining)return false
    try{return current()===true}catch{return false}
  }
  if(!enabled.length||!alias.safeParse(clientId).success||!alias.safeParse(projectId).success||
      !Number.isSafeInteger(expiresAt)||!authorized())throw new Error('ACCESS_DENIED')
  const serve=mcpService({
    names:()=>authorized()?[...enabled]:[],
    schema:{type:'object',properties:{projectId:{type:'string'},query:{type:'string'}},
      required:['projectId'],additionalProperties:false},
    read:(operation,input)=>{
      const begin=performance.now()
      const deny=():never=>{throw new Error('ACCESS_DENIED')}
      const parsed=selection.safeParse(input)
      if(!authorized()||!parsed.success||parsed.data.projectId!==projectId)return deny()
      const q=parsed.data.query?.toLowerCase()
      if((operation==='rig.knowledge.search')!==!!q)return deny()
      const view=getView()
      if(view.projectId!==projectId||view.onlineOnly!==false)return deny()
      let data
      if(operation==='rig.resume.get'){
        data={checkpointRevision:alias.parse(view.checkpointRevision)}
      }else if(operation==='rig.knowledge.search'){
        data={matches:view.references.filter(r=>r.onlineOnly===false&&r.id.toLowerCase().includes(q!))
          .slice(0,25).map(r=>({id:alias.parse(r.id),revision:alias.parse(r.revision)}))}
      }else if(operation==='rig.capabilities.list'){
        data={capabilities:[...new Set(view.capabilities.filter(c=>knownReads.has(c)))].slice(0,25)}
      }else return deny()
      if(!authorized()||performance.now()-begin>5000||Buffer.byteLength(JSON.stringify(data))>65536)return deny()
      return {projectId,...data}
    }
  })
  const wire=await listen(async request=>{
    const denied=()=>new Response(null,{status:403})
    if(!authorized())return denied()
    const start=performance.now()
    const r=await serve(request)
    return authorized()&&performance.now()-start<=5000?r:denied()
  })
  return {
    async connect(id:string,version:'current'|'legacy'='current'){
      if(!authorized()||id!==clientId||!['current','legacy'].includes(version))throw new Error('ACCESS_DENIED')
      const client=await mcpClient(wire,version)
      if(!authorized()){await client.close();throw new Error('ACCESS_DENIED')}
      return client
    },
    revoke(){revoked=true},
    async close(){revoked=true;await wire.close()}
  }
}
