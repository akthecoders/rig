// Entirely fictional directory for Harbor's Dispatch parcel tracking app.
// Human-readable IDs below are stable report keys, never login tokens or grants.
export const teams = [
  {id:'gateway', name:'Gateway', focus:'Receive carrier webhooks and preserve event identity'},
  {id:'routing', name:'Routing', focus:'Choose one delivery route for each parcel update'},
  {id:'data', name:'Data', focus:'Keep scans, delivery history and reconciliation counts consistent'},
  {id:'reliability', name:'Reliability', focus:'Detect customer impact and coordinate incident response'}
]

export const joiner = 'maya'
export const leaver = 'luca'
export const successor = 'nora'

function engineer(team:string,id:string,name:string,role:string){
  const handle = name.toLowerCase().replace(' ','.')
  return {id,name,handle,email:handle+'@harbor.example',team,role}
}
export const people = [
  engineer('gateway','cleo','Cleo Park','API engineer'),
  engineer('gateway','amir','Amir Hasan','Gateway lead'),
  engineer('gateway','ivy','Ivy Zhang','Integration engineer'),
  engineer('routing','nora','Nora Bell','Routing lead'),
  engineer('routing',leaver,'Luca Silva','Routing engineer'),
  engineer('routing',joiner,'Maya Rao','Routing engineer'),
  engineer('data','sam','Sam Ortega','Data analyst'),
  engineer('data','jo','Jo Tan','Data lead'),
  engineer('data','eli','Eli Cohen','Data engineer'),
  engineer('reliability','kai','Kai Morgan','Primary on-call'),
  engineer('reliability','ren','Ren Ito','Secondary on-call'),
  engineer('reliability','ada','Ada Cole','Reliability lead')
]

function task(id:string,owner:string,title:string,priority:string){
  const person = people.find(p=>p.id===owner)
  if(!person)throw Error('Missing synthetic owner')
  return {id,title,team:person.team,owner,priority}
}
export const tasks = [
  task('DEV-284','cleo','Preserve the event ID across webhook retries','P1'),
  task('DEV-285','amir','Review the carrier timeout and retry budget','P2'),
  task('DEV-286','ivy','Replay a lost acknowledgement against the carrier stub','P2'),
  task('RTE-81','nora','Review the parcel routing handover','P2'),
  task('RTE-82',leaver,'Record the deduplication key and replay window','P1'),
  task('RTE-83',joiner,'Verify that repeat scans do not notify the customer twice','P1'),
  task('DAT-65','sam','Reconcile carrier scans against delivery notifications','P1'),
  task('DAT-66','jo','Review the retention window for replay evidence','P2'),
  task('DAT-67','eli','Flag conflicting payloads under the same event ID','P2'),
  task('INC-42','kai','Triage duplicate parcel notifications after a webhook retry','P2'),
  task('OPS-105','ren','Check delivery lag and retry volume during the incident','P2'),
  task('OPS-106','ada','Review recovery criteria before closing the incident','P2')
]
