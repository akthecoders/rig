// A tiny carrier-facing contract for Dispatch. The incident service tests
// transport retries separately. This component owns the original route choice.
export type Scan = {
  carrier:string
  eventId:string
  parcel:string
  region:'west'|'east'
  status:'in_transit'|'delivered'
}

export function dispatcher(){
  type Receipt = {parcel:string,region:Scan['region'],status:Scan['status'],route:string}
  const accepted = new Map<string,Receipt>()
  return (scan:Scan,available:ReadonlySet<string>)=>{
    if(!scan.carrier.trim()||!scan.eventId.trim()||!scan.parcel.trim())throw Error('Missing scan identity')
    const key = JSON.stringify([scan.carrier,scan.eventId])
    const previous = accepted.get(key)
    if(previous){
      if(previous.parcel!==scan.parcel||previous.region!==scan.region||previous.status!==scan.status)
        throw Error('Conflicting scan')
      return {route:previous.route,enqueue:false}
    }
    const route = [scan.region,'overflow'].find(r=>available.has(r))
    if(!route)throw Error('No available delivery route')
    accepted.set(key,{parcel:scan.parcel,region:scan.region,status:scan.status,route})
    return {route,enqueue:true}
  }
}
