import {createHash} from 'node:crypto'

// Deterministic fixture model for Settings. The exported checklist contains no authoring
// team examples, defaults or source text. Guidance never grants or performs an action.
export type Setting={
  kind:'preference'|'unrelated'
  scope:'team'|'user'
  writable:boolean
  inherited:boolean
  source:string
  revision:string
}
type Example={change:string; independentCheck:boolean; reverted:boolean}
type Release={
  owner:string
  revision:string
  digest:string
  scope:string
  until:number
  prior?:string
}
const checklist=['verify-source','check-visibility','handle-omission','test-old-client','review-rollback']
const writes=['verify-validation','test-authorized-roundtrip']
const inherited='handle-missing-policy',readOnly='bind-read-only'
const label=(value:unknown)=>typeof value==='string'&&value.length>0&&value.length<=120&&
  value===value.trim()&&!/[\p{Cc}\p{Bidi_Control}]/u.test(value)
export function playbookCandidate(examples:Example[],scope:string,revision:string) {
  if(!label(scope)||!label(revision)||examples.some(r=>!label(r.change)||r.reverted!==false||
    r.independentCheck!==true))throw new Error('UNVERIFIED')
  const cases=new Set(examples.map(r=>r.change.normalize('NFC')))
  if(cases.size<2)throw new Error('UNVERIFIED')
  const digest=createHash('sha256').update(JSON.stringify([1,scope,revision,checklist,writes,inherited,readOnly,[...cases].sort()])).digest('hex')
  return Object.freeze({scope,revision,digest,independentCases:cases.size})
}

export function settingsAdvice(candidate:ReturnType<typeof playbookCandidate>,decision:Release|undefined,
    setting:Setting, permitted:(source:string,version:string)=>boolean) {
  if(setting.kind!=='preference'||!['user','team'].includes(setting.scope)||
      typeof setting.writable!=='boolean'||typeof setting.inherited!=='boolean'||
      !label(setting.source)||!label(setting.revision)||!decision||!label(decision.owner)||
      !Number.isSafeInteger(decision.until)||candidate.independentCases<2||
      decision.scope!==candidate.scope||decision.digest!==candidate.digest||decision.revision!==candidate.revision||
      decision.prior!==undefined&&(!label(decision.prior)||decision.prior===candidate.revision)||
      !(Date.now()<decision.until)||permitted(candidate.scope,candidate.revision)!==true||
      permitted(setting.source,setting.revision)!==true)return undefined
  if(setting.inherited&&setting.writable)return undefined
  const steps=[...checklist]
  if(setting.writable)steps.push(...writes)
  if(setting.inherited)steps.push(inherited)
  if(!setting.writable)steps.push(readOnly)
  if(permitted(setting.source,setting.revision)!==true||permitted(candidate.scope,candidate.revision)!==true||
    !(Date.now()<decision.until))return undefined
  return {source:setting.source,scope:setting.scope,revision:candidate.revision,rollback:decision.prior??null,steps}
}
