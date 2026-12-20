// Local incident rehearsal. The carrier trace, on-call roles and times are
// fictional. Real Rig v2 operations exercise one disposable private profile.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {copyFileSync,mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {exerciseDelivery,type Check,type Step} from '../fixtures/org/incident.ts';
import {tasks} from '../fixtures/org/people.ts';
import type {Data} from '../src/contracts.ts';
import {newRegistry} from '../src/registry.ts';
import {newWorkspace} from '../src/rpc.ts';

function profile(dir:string){
  const registry=newRegistry(join(dir,'rig.sqlite'));
  try{
    const dispatch=newWorkspace(registry,dir);
    return {dispatch,close(){dispatch.close();registry.close()}};
  }catch(error){registry.close();throw error}
}

export async function incident(){
  const dir=realpathSync(mkdtempSync('/tmp/rig-incident-'));
  const checks:Check[]=[],timeline:Step[]=[];
  const pass=(id:string,title:string,detail:string)=>checks.push({id,title,detail,passed:true});
  let workspace:ReturnType<typeof profile>|undefined;
  try{
    const result=await exerciseDelivery(dir,checks,timeline);
    const root=join(dir,'dispatch');
    mkdirSync(root);
    copyFileSync(new URL('../fixtures/org/delivery.ts',import.meta.url),join(root,'delivery.ts'));
    workspace=profile(dir);
    async function context(){
      const owner=await workspace!.dispatch({version:2,operation:'project.list',requestId:randomUUID(),input:{}});
      return (operation:string,projectId?:string,input:Data={})=>workspace!.dispatch({
        version:2,operation,requestId:randomUUID(),projectId,input:{contextId:owner.contextId,...input}
      });
    }
    const call=await context();
    const {id}=await call('project.add',undefined,{root,name:'Dispatch'});
    const {projectId:relayId,items}=await call('lab.seed',undefined,{route:'mixed'});
    async function open(projectId:string,{workItemId,taskId}:Data){
      const {sessionId}=await call('session.open',projectId,{workItemId,taskId});
      return {workItemId,taskId,sessionId};
    }
    async function create(reference:string,kind:'feature'|'incident'){
      const task=tasks.find(row=>row.id===reference);
      assert.ok(task);
      const item=await call('work.create',id,{title:task.title,kind,reference});
      const taskIds=await call('task.create',id,{workItemId:item.workItemId,
        expectedRevision:item.revision,objective:task.title,target:'checkout'});
      return open(id,taskIds);
    }

    const engineering=await create('DEV-284','feature');
    const next='Verify the stable event ID on a redelivery after receiver restart.';
    const interrupted=await call('work.saveDraft',id,{...engineering,expectedRevision:'0',
      baseRevision:'0',patch:{nextStep:next}});
    const scope=await create(result.id,'incident');
    const choice=await call('assistant.route',undefined,{text:'Triage INC-42'});
    assert.equal(choice.status,'choose');
    assert.deepEqual(new Set(choice.choices.map((t:Data)=>t.projectId)),new Set([id,relayId]));
    const selection={turnId:choice.turnId,workItemId:scope.workItemId,taskId:scope.taskId};
    await assert.rejects(call('assistant.select',relayId,selection),{code:'NOT_AVAILABLE'});
    assert.equal((await call('assistant.select',id,selection)).projectId,id);
    pass('incident-selection','Disambiguate identical pages','Rig asked which INC-42 to open. Reusing Dispatch task IDs against Relay was denied.');

    const other=await open(relayId,items.find((row:Data)=>row.reference==='INC-42'));
    const {incident:alert}=await call('lab.read',relayId,{...other,case:'incident'});
    assert.equal(alert.responder,'Kai Liu');
    assert.deepEqual([alert.cause,alert.impact,alert.acknowledgement],['unknown','unknown','unknown']);
    assert.equal(alert.p95Ms/alert.baselineMs,7.5);
    const relay={responder:alert.responder,p95Ms:alert.p95Ms,baselineMs:alert.baselineMs};
    pass('incident-separation','Keep the latency alert separate','Relay measured 2,400 ms against 320 ms for Kai Liu. Its cause and impact stayed unknown. It supplied no evidence for Dispatch.');

    async function commit(baseRevision:string,patch:Data){
      const draft=await call('work.saveDraft',id,{...scope,baseRevision,expectedRevision:'0',patch});
      return call('work.save',id,{...scope,draftId:draft.draftId,draftRevision:draft.revision,expectedRevision:baseRevision});
    }
    await commit('0',{nextStep:'Compare retry keys against the carrier trace.',blocker:'Unverified customer impact.'});
    const old=await call('work.get',id,scope);
    assert.ok(old.unreviewed);
    const message={...scope,draftId:randomUUID(),kind:'incident',expectedTaskRevision:'1'};
    const empty=await call('flow.saveDraft',id,{...message,expectedRevision:'0',payload:{text:''}});
    await call('flow.saveDraft',id,{...message,expectedRevision:empty.revision,payload:{text:result.update}});
    await assert.rejects(call('flow.saveDraft',id,{...message,expectedRevision:empty.revision,
      payload:{text:'All clear'}}),{code:'STALE_REVISION'});
    assert.equal((await call('assistant.route',id,{text:'Send INC-42 update'})).status,'blocked');
    await commit('1',{nextStep:result.handover,failedApproaches:'Traffic growth ruled out by an unchanged carrier trace.',
      blocker:'',unresolved:'Historical duplicates still need review.'});
    await assert.rejects(call('work.review',id,{...scope,reviewToken:old.reviewToken}),{code:'STALE_REVISION'});
    pass('incident-unsent','Protect the incident draft','A stale all-clear edit was rejected. Rig blocked the send request and kept the latest handover unseen.');

    workspace.close();
    workspace=undefined;
    workspace=profile(dir);
    await assert.rejects(call('work.get',id,scope),{code:'INVALID_CONTEXT'});
    const resumed=await context();
    const primary=await resumed('session.resume',id,scope);
    assert.equal(primary.flows.drafts.length,1);
    assert.equal(primary.flows.drafts[0].payload.text,result.update);
    assert.equal(primary.checkpoint.checkpoint.nextStep,result.handover);
    assert.ok(primary.checkpoint.unreviewed);
    const unrelated=await resumed('session.resume',relayId,other);
    assert.equal(unrelated.flows.drafts.length,0);
    const feature=await resumed('session.resume',id,engineering);
    assert.equal(feature.checkpoint.drafts[0].draftId,interrupted.draftId);
    assert.equal(feature.checkpoint.drafts[0].body.nextStep,next);
    pass('incident-continuity','Recover work after interruption','Reopening the private Rig store recovered DEV-284, the unsent update and the open follow-up. The separate Relay session had no draft.');
    return {...result,relay,checks,timeline};
  }finally{
    workspace?.close();
    rmSync(dir,{recursive:true,force:true});
  }
}

if(import.meta.main)console.log(JSON.stringify(await incident(),null,2));
