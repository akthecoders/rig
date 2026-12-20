import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Enrollment, object, type Data, type Identity} from './team-access.ts';

type Call = (path:string,input?:Data,actor?:Identity)=>Promise<Data>;

function rows(value:unknown):Data[] {
  assert.ok(Array.isArray(value) && value.every(object));
  return value;
}

// These identities and their trusted roster belong only to the disposable organization.
export async function onboardForRecovery(projectId:string, actors:Identity[], candidate:Identity,
  successor:Identity, now:number, call:Call) {
  const path='projects/'+projectId+'/work/';
  const board=(actor?:Identity)=>call(path+'list',{},actor);
  const change=async(op:string,input:Data,actor?:Identity)=>call(path+op,
    {...input,expectedRevision:(await board(actor)).revision},actor);
  const teamId=randomUUID(), sourceId=randomUUID();
  candidate.teams=[{id:teamId,active:true,roles:{[projectId]:['view','admin']}}];
  successor.teams=[{id:teamId,active:true,roles:{[projectId]:['view','prepare']}}];
  successor.grants=[{id:randomUUID(),revision:'1',projectId,active:true,upstream:true,
    source:'knowledge',resource:sourceId,operation:'knowledge.read',purpose:'team-knowledge',
    destination:'team-board',expiresAt:now+290_000}];
  const issuer=new Enrollment(), origin='http://127.0.0.1:18443', key=randomUUID();
  await assert.rejects(board(candidate),/UNAUTHENTICATED/);
  const challenge=issuer.begin(candidate,origin,key,now);
  const member=issuer.consume(challenge,origin,key,now);
  actors.push(member);
  const enrolled=await board(issuer.verify(member,now));
  assert.ok(Array.isArray(enrolled.memberIds) && enrolled.memberIds.includes(member.principalId));
  assert.ok(Array.isArray(enrolled.teamIds) && enrolled.teamIds.includes(teamId));
  const individual=await change('assign',{kind:'oncall',title:'Coordinate the outage review',ownerId:member.principalId},member);
  const shared=await change('assign',{kind:'task',title:'Review the service readings',teamId},member);
  assert.equal(individual.status,'assigned');
  assert.equal(shared.status,'assigned');
  const former=structuredClone(member), successorPage=await call('sync/snapshot',{},successor);
  assert.equal(typeof successorPage.cursor,'string');
  const evidence=await change('propose',{taskId:shared.taskId,kind:'fact',sourceId,sourceRevision:'1',
    title:'Observation window',text:'The synthetic observation window is complete.'},successor);
  assert.ok(rows((await board(successor)).knowledge).some(row=>row.knowledgeId===evidence.knowledgeId));

  async function handoff(at:number) {
    // This is the same trusted roster observed by the service witness on commit.
    issuer.revoke(member.deviceId);
    member.active=false;
    assert.throws(()=>issuer.verify(former,at),/UNAUTHENTICATED/);
    await assert.rejects(board(former),/UNAUTHENTICATED/);
    await assert.rejects(change('handoff',{taskId:individual.taskId,ownerId:successor.principalId,teamId},successor),/ACCESS_DENIED/);
    successor.teams![0].roles[projectId].push('admin');
    successor.policyVersion='2';
    const result=await change('handoff',{taskId:individual.taskId,ownerId:successor.principalId,teamId},successor);
    assert.equal(result.status,'rotated');
  }
  async function checkRestored(restoredCall:Call, current:Identity) {
    assert.equal(current.principalId,successor.principalId);
    const visible=await restoredCall(path+'list',{},current);
    assert.ok(Array.isArray(visible.memberIds) && !visible.memberIds.includes(former.principalId));
    assert.ok(Array.isArray(visible.roles) && visible.roles.includes('admin'));
    assert.deepEqual(visible.sources,[]);
    assert.deepEqual(visible.knowledge,[]);
    const tasks=rows(visible.tasks);
    assert.equal(tasks.length,2);
    assert.ok(tasks.some(row=>row.taskId===shared.taskId && row.teamId===teamId && row.ownerId===undefined));
    assert.ok(tasks.some(row=>row.taskId===individual.taskId && row.teamId===teamId && row.ownerId===current.principalId));
    const history=rows(visible.audit).filter(row=>row.taskId===individual.taskId);
    assert.deepEqual(history.map(row=>[row.action,row.actorId,row.ownerId]),[
      ['assign',former.principalId,former.principalId],['rotate',current.principalId,current.principalId]]);
    await assert.rejects(restoredCall(path+'list',{},former),/UNAUTHENTICATED/);
    await assert.rejects(restoredCall('sync/pull',{cursor:successorPage.cursor},current),/RESYNC_REQUIRED/);
    await assert.rejects(restoredCall(path+'propose',{expectedRevision:visible.revision,taskId:shared.taskId,
      kind:'fact',sourceId,sourceRevision:'1',title:'Old grant',text:'An expired source must stay unavailable.'},current),/ACCESS_DENIED/);
  }
  return {handoff,checkRestored};
}
