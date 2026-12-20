// Synthetic principals, loopback-only service and random credentials. No persistent trust.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID as uuid} from 'node:crypto';
import {stack} from '../../scripts/org-lifecycle.ts';
import {teamClient} from '../../src/teams/client.ts';
import type {Identity} from '../../server/team-access.ts';
import type {Data} from '../../src/contracts.ts';

export type Check=(label:string,detail:string)=>void;
export const title='WM-31 · Increase the initial retry delay to three seconds';
export const pageTitle='WM-92 · Retry latency exceeds the canary objective';
const staff=['Iris','Tao','Mina','Dan','Lee','Sora','Asha','Noor'];
const teams=['Runtime','Reliability','Operations'];
const duties=[title,'Review retry contract','Check console impact','Measure queue delay','Verify the canary','Compare control traffic','Review the runbook','Coordinate on-call'];

export function organization(pass:Check,inspect:boolean){
  const service=stack('waymark'),orgId=uuid(),projectId=uuid(),sourceId=uuid(),selector=uuid(),knowledgeId=uuid();
  const expiresAt=Date.now()+(inspect?65:15)*60_000;
  const groups=teams.map(()=>uuid());
  function identity(i:number):Identity {
    const permission=i===6?'subscription.enroll':i===8?'event.deliver':i===7?'brief.read':i===10?'investigation.read':undefined;
    return {orgId:i===9?uuid():orgId,principalId:uuid(),deviceId:uuid(),active:true,expiresAt,
      policyVersion:'1',credentialVersion:'1',visibilityVersion:'1',canCreateProject:i===6,
      ...(i===8||i===10?{serviceKind:'fixture-intake'}:{}),
      teams:i===8||i===10?[]:[{id:groups[Math.min(2,Math.floor(i/3))],active:true,
        roles:{[projectId]:i===6?['view','review','admin','prepare']:i%3===0?['view','review','prepare']:['view','prepare']}}],
      grants:[
        ...(permission?[{id:uuid(),projectId,revision:'1',active:true,upstream:true,expiresAt,
          source:'fixture-event',resource:sourceId,operation:permission,purpose:'synthetic-triage',destination:'team-board'}]:[]),
        ...([0,3,6,7].includes(i)?[{id:uuid(),projectId,revision:'1',active:true,upstream:true,expiresAt,
          source:'knowledge',resource:knowledgeId,operation:'knowledge.read',purpose:'team-knowledge',destination:'team-board'}]:[])
      ]};
  }
  const devices=Array.from({length:11},(_,i)=>({identity:identity(i),token:randomBytes(32).toString('hex')}));
  const admin=6,oncall=7,bot=8;
  const clients:ReturnType<typeof teamClient>[]=[];
  const who=(i:number)=>devices[i].identity.principalId;
  const path='projects/'+projectId+'/';
  const call=async(i:number,op:string,input:Data={}):Promise<Data>=>clients[i].call(path+op,input);
  const board=(i:number)=>call(i,'work/list');
  const change=async(i:number,op:string,input:Data)=>call(i,'work/'+op,{...input,expectedRevision:(await board(i)).revision});
  const patternId='procedure.v1.inspect-source.verify-citation';
  const pattern=(i:number,decision:string,level:string,teamId?:string)=>
    change(i,'pattern',{patternId,level,decision,...(teamId?{teamId}:{})});
  const allApproved=(b:Data)=>b.catalogPatterns.some((r:Data)=>r.patternId===patternId&&r.level==='organization'&&r.status==='approved');
  let leaseId:string,assignment:string,rotation:string,origin:string;
  const tasks:string[]=[];
  async function setup(){
    origin=service.start(devices.filter((_,i)=>i!==5));
    for(const d of devices)clients.push(teamClient({origin,token:d.token}));
    await clients[admin].open();
    const reg=await clients[admin].call('sync/push',{events:[{eventVersion:1,eventId:uuid(),projectId,
      type:'project.registered',expectedRevision:'0',sourceTime:new Date().toISOString(),payload:{offline:false,shareLabel:'Waymark'}}]});
    assert.equal((reg.receipts as Data[])[0].status,'accepted');
    await assert.rejects(clients[5].open(),/UNAUTHENTICATED/);
    assert.equal(service.start(devices),origin);
    for(const c of clients)await c.open();
    assert.equal((await board(admin)).memberIds.length,8);
    await assert.rejects(board(9),/NOT_AVAILABLE|ACCESS_DENIED/);
    await assert.rejects(board(bot),/NOT_AVAILABLE|ACCESS_DENIED/);
    for(const [i,task] of duties.entries()){
      const result=await change(admin,'assign',{kind:i===7?'oncall':'task',title:task,ownerId:who(i),teamId:groups[Math.floor(i/3)]});
      tasks.push(result.taskId);
    }
    assignment=tasks[0];rotation=tasks[7];
    const assigned=await board(0);
    for(const [i,id] of tasks.entries())assert.ok(assigned.tasks.some((t:Data)=>t.taskId===id&&t.ownerId===who(i)));
    pass('Organization enrolled','Eight engineers across three teams received one assignment each. A new hire was denied before enrollment. A foreign tenant and a monitor could not open the board.');
    await pattern(admin,'approve','catalog');
    for(const i of [0,3]){
      for(const member of [i,i+1,i+2])await pattern(member,'share','personal',groups[i/3]);
      await pattern(i,'promote','team',groups[i/3]);
      if(i===0)await assert.rejects(pattern(admin,'promote','organization'));
    }
    await pattern(admin,'promote','organization');
    assert.ok(allApproved(await board(admin)));
    pass('Shared guidance reviewed','One team could not widen the audience. Two team approvals and six distinct supporters qualified the neutral procedure for project-wide review.');
    leaseId=(await call(admin,'intake/enroll',{sourceId,selector,previousLeaseId:null,deviceId:devices[bot].identity.deviceId,
      expiresAt:Date.now()+540_000})).leaseId;
    assert.equal((await call(bot,'intake/status',{sourceId})).leaseId,leaseId);
    return assigned.tasks.find((t:Data)=>t.taskId===assignment).title as string;
  }
  async function alarm(artifactId:string,waitMs:number,limit:number,observedAt:number){
    const reading={artifactId,releaseArtifactId:artifactId,metric:'duration_ms',value:waitMs,limit,observedAt};
    const event={eventId:uuid(),sequence:1,reading,sourceId,selector,leaseId};
    const deliver=(input:Data)=>call(bot,'intake/deliver',input);
    assert.equal((await deliver(event)).status,'received');
    assert.equal((await deliver(event)).status,'duplicate');
    await assert.rejects(deliver({...event,reading:{...reading,value:1}}),/DELIVERY_CONFLICT/);
    await deliver({...event,eventId:uuid(),sequence:3,reading:{...reading,releaseArtifactId:uuid()}});
    const messages=(await board(oncall)).intakeBriefs;
    assert.equal(messages.length,2);
    assert.ok(messages.some((b:Data)=>b.eventId===event.eventId&&b.status==='reported_above_limit'&&!b.effects.length));
    assert.ok(messages.some((b:Data)=>b.gap&&b.status==='unrelated_artifact'));
    assert.ok(!Object.hasOwn(await board(1),'intakeBriefs'));
    pass('Page delivered once','A duplicate was ignored and a conflicting replay rejected. A skipped sequence and an unrelated release were flagged. Only the authorized on-call reader received the signal.');
    return event;
  }
  async function handoff(event:Data,seconds:number){
    const proposal=await change(0,'propose',{taskId:assignment,kind:'runbook',title:'Compare retry cohorts',
      text:'The test policy took '+seconds+' seconds. Compare the control before widening the rollout.',
      sourceId:knowledgeId,sourceRevision:'1'});
    await assert.rejects(change(0,'promote',{knowledgeId:proposal.knowledgeId}));
    await change(3,'promote',{knowledgeId:proposal.knowledgeId});
    assert.equal((await board(oncall)).knowledge.length,1);
    assert.equal((await board(2)).knowledge.length,0);
    await change(admin,'handoff',{taskId:rotation,ownerId:who(3),teamId:groups[1]});
    await change(admin,'handoff',{taskId:tasks[5],ownerId:who(4),teamId:groups[1]});
    const prior=await board(admin);
    // Handoff of a task never grants source access. Reassign the reading grant explicitly.
    assert.ok(!Object.hasOwn(await board(3),'intakeBriefs'));
    const from=devices[oncall].identity,to=devices[3].identity;
    const grant=from.grants!.find(g=>g.operation==='brief.read')!;
    from.grants=from.grants!.filter(g=>g!==grant);
    to.grants!.push({...grant,id:uuid()});
    from.visibilityVersion=to.visibilityVersion='2';
    const observedAt=Date.now();
    const inputs=['duration_ms','queue_depth'].map((kind,index)=>{
      const artifactId=uuid();
      return {orgId,projectId,sourceId,eventId:uuid(),evidenceRevision:'1',
        release:{id:uuid(),artifactId,observedAt},
        metric:{id:uuid(),kind,artifactId,observedAt,value:index?8:9000,limit:index?10:8000}};
    });
    assert.equal(service.start(devices.filter((_,i)=>i!==5),inputs),origin);
    await assert.rejects(clients[5].open(),/UNAUTHENTICATED/);
    for(const i of [admin,bot,oncall,3])await clients[i].open();
    const after=await board(admin);
    assert.ok(!Object.hasOwn(await board(oncall),'intakeBriefs'));
    assert.equal((await board(3)).intakeBriefs.length,2);
    assert.equal(after.memberIds.length,7);
    assert.equal(after.tasks.length,8);
    assert.ok(after.tasks.some((t:Data)=>t.taskId===rotation&&t.ownerId===who(3)));
    assert.ok(after.tasks.some((t:Data)=>t.taskId===tasks[5]&&t.ownerId===who(4)));
    assert.equal(after.knowledge[0].knowledgeId,proposal.knowledgeId);
    assert.ok(after.audit.length>=prior.audit.length);
    assert.ok(!allApproved(after));
    assert.equal((await call(bot,'intake/deliver',event)).status,'duplicate');
    const state=service.audit(orgId);
    const record=state.boards![projectId];
    assert.equal(Object.keys(record.tasks).length,8);
    assert.equal(record.intake?.events.length,2);
    await call(admin,'intake/withdraw',{sourceId,leaseId});
    await assert.rejects(call(bot,'intake/deliver',event),/NOT_AVAILABLE/);
    assert.ok(!Object.hasOwn(await board(3),'intakeBriefs'));
    const renewed=await call(admin,'intake/enroll',{sourceId,selector,previousLeaseId:null,
      deviceId:devices[bot].identity.deviceId,investigatorDeviceId:devices[10].identity.deviceId,expiresAt:Date.now()+300000});
    const send=(body:Data)=>call(bot,'intake/deliver',body);
    for(const [index,input] of inputs.entries()){
      const notice={eventId:input.eventId,sourceId,selector,leaseId:renewed.leaseId,sequence:index+4,evidenceRevision:'1'};
      assert.equal((await send(notice)).investigation,'queued');
      assert.equal((await send(notice)).status,'duplicate');
    }
    // Read PostgreSQL directly, before any on-call client requests the board.
    let checked=false;
    for(let round=0;round<36;round++){
      const jobs=service.audit(orgId).boards![projectId].intake!.events.filter(e=>e.investigation);
      if(jobs.length===2&&jobs.every(e=>e.investigation!.status==='complete')){
        assert.ok(jobs.every(e=>e.investigation!.attempts===1));
        checked=true;break;
      }
      await new Promise(r=>setTimeout(r,200));
    }
    assert.ok(checked);
    const briefs=(await board(3)).intakeBriefs;
    assert.equal(briefs.length,2);
    for(const input of inputs){
      const brief=briefs.find((b:Data)=>b.eventId===input.eventId);
      assert.equal(brief.basis,'synthetic_investigation');
      assert.equal(brief.value,input.metric.value);
      assert.equal(brief.status,input.metric.value>input.metric.limit?'reported_above_limit':'reported_within_limit');
      assert.deepEqual(brief.citations.map((c:Data)=>c.id),[input.release.id,input.metric.id]);
    }
    assert.ok(!Object.hasOwn(await board(oncall),'intakeBriefs'));
    await call(admin,'intake/withdraw',{sourceId,leaseId:renewed.leaseId});
    assert.ok(!Object.hasOwn(await board(3),'intakeBriefs'));
    pass('Unattended investigation','A separate reader compared two frozen release and metric pairs in the service. PostgreSQL showed one completed attempt per event before board access. Both duplicates collapsed, the previous reader was denied and withdrawal hid every brief.');
    pass('Handoff survived restart','After the control service restarted, seven members retained all eight assignments and the reviewed runbook. The departed engineer lost access and the procedure lost quorum. Event replay stayed idempotent. Withdrawing the lease hid the brief.');
  }
  // The two browser profiles stay disjoint. Supply a synthetic reviewer token only via stdin.
  return {setup,alarm,handoff,authority:{project:projectId,org:orgId},viewer:()=>({origin,token:devices[3].token}),close:()=>service.close()};
}
