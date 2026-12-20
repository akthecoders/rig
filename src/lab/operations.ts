import type {Seed, Source} from '../../fixtures/lab/seeds.ts'
import type {Observation} from './broker.ts'

const time=(row:Observation)=>Date.parse(row.value.at)
const token=(value:unknown):value is string=>typeof value==='string'&&value.trim().length>0
const unique=(rows:Observation[])=>rows.length===1?rows[0]:undefined
// Two equally recent deployments cannot be disambiguated by transport order.
function latest(rows:Observation[]){
  const at=Math.max(...rows.map(time))
  return unique(rows.filter(row=>time(row)===at))
}

// Input is one authorized broker snapshot. The fictional scenario fixes the
// target independently of result ordering, including simultaneous releases.
export function operations(state:Seed,rows:Observation[],service:string,environment:string){
  const now=Date.parse(state.asOf)
  const snapshot=rows.filter(r=>r.project===state.project&&r.observedAt===state.asOf&&
    token(r.id)&&token(r.revision)&&token(r.evidenceId)&&(r.value.at===undefined||time(r)<=now))
  const local=(source:Source,kind:string)=>snapshot.filter(r=>r.source===source&&r.kind===kind&&
    r.value.service===service&&r.value.environment===environment)
  const incidents=local('pager','incident')
  const alert=latest(incidents.filter(r=>r.value.status!=='resolved'))
  const boundary=alert?time(alert):now
  const deploy=latest(local('release','deployment').filter(r=>r.value.status==='succeeded'&&
    token(r.value.artifact)&&time(r)<=boundary))
  // Media's build predates environment assignment. Its exact artifact is
  // required and any declared scope must agree with the deployment.
  const build=deploy&&unique(snapshot.filter(r=>r.source==='ci'&&r.kind==='build'&&
    r.value.result==='passed'&&r.value.artifact===deploy.value.artifact&&
    (r.value.at===undefined||time(r)<=time(deploy))&&
    (r.value.service===service&&r.value.environment===environment||
      state.dataset==='media'&&r.value.service===undefined&&r.value.environment===undefined)))
  const rollback=deploy&&latest(local('release','rollback').filter(r=>r.value.reverses===deploy.id&&
    r.value.artifact===deploy.value.artifact&&r.value.status==='reversed'&&time(r)>time(deploy)))
  const logs=local('monitoring','log')
  const log=alert&&latest(logs.filter(r=>time(r)>=boundary&&token(r.value.signal)&&
    Number.isFinite(r.value.durationMs)&&r.value.durationMs>=0&&
    (r.value.incidentId===undefined||r.value.incidentId===alert.id)))

  // A flag snapshot belongs to its deployment. Only a separate observation
  // of customer traffic proves historical exposure, even on production.
  const flag=deploy?.value.flag
  const end=rollback?time(rollback):Infinity
  const hasFlag=deploy&&token(flag?.key)&&typeof flag.enabled==='boolean'&&
    Date.parse(flag.at)>=time(deploy)&&Date.parse(flag.at)<=now&&Date.parse(flag.at)<end
  const exposure=deploy&&environment==='production'&&hasFlag&&flag.enabled===true?
    latest(logs.filter(r=>r.value.signal==='customer_exposure'&&r.value.deploymentId===deploy.id&&
      r.value.artifact===deploy.value.artifact&&r.value.flagKey===flag.key&&
      Number.isSafeInteger(r.value.customers)&&r.value.customers>0&&
      time(r)>=Date.parse(flag.at)&&time(r)<end)):undefined

  const evidence:string[]=[]
  if(exposure)evidence.push(exposure.id)
  // A similar signal only suggests a lead. Historical findings need their
  // own named verification record from that incident's bounded time range.
  const history=log?incidents.filter(r=>r.value.status==='resolved'&&r.value.symptom===log.value.signal&&
    time(r)<Date.parse(r.value.resolvedAt)&&Date.parse(r.value.resolvedAt)<boundary).map(previous=>{
      evidence.push(previous.id)
      const finding=(id:unknown,signal:string)=>{
        const proof=unique(logs.filter(r=>r.id===id&&r.value.incidentId===previous.id&&
          r.value.signal===signal&&token(r.value.finding)&&time(r)>=time(previous)&&
          time(r)<=Date.parse(previous.value.resolvedAt)))
        if(!proof)return 'unknown'
        evidence.push(proof.id)
        return {evidence:proof.id,finding:proof.value.finding}
      }
      return {incident:previous.id,relation:'similar_signal_only',signal:log.value.signal,
        failedHypothesis:finding(previous.value.failedHypothesisId,'hypothesis_failed'),
        verifiedResolution:finding(previous.value.verificationId,'resolution_verified')}
    }):[]
  const trace={service,environment,build:build?.id??'unknown',deployment:deploy?.id??'unknown',
    rollback:rollback?.id??'unknown',flag:hasFlag?{key:flag.key,enabled:flag.enabled,at:flag.at}:'unknown',
    customerExposure:exposure?{evidence:exposure.id,at:exposure.value.at,customers:exposure.value.customers}:'unknown',
    priorIncidents:history.length?history:'unknown',cause:'unknown'} as const
  return {alert,deploy,build,rollback,log,local,trace,evidence}
}
