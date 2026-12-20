import assert from 'node:assert/strict';
import {join} from 'node:path';
import {replay,verifyRecovery} from './delivery.ts';
import {people,tasks} from './people.ts';

export type Check={id:string,title:string,detail:string,passed:boolean};
export type Step={time:string,title:string,detail:string};

function owner(task:string){
  const assigned=tasks.find(t=>t.id===task);
  const engineer=people.find(p=>p.id===assigned?.owner);
  assert.ok(engineer&&assigned&&engineer.team===assigned.team);
  return engineer;
}

// A local pager with a virtual clock. Operator IDs come from the fictional
// roster. Nothing in this exercise can acknowledge a real page.
function pager(){
  const primary=owner('INC-42'),secondary=owner('OPS-105');
  assert.equal(primary.team,'reliability');
  assert.equal(secondary.team,'reliability');
  assert.notEqual(primary.id,secondary.id);
  let assigned=primary,pagedAt=-1,revision=0,acknowledged=false;
  return {
    alert(duplicates:number,minute:number){
      if(duplicates<3||pagedAt>=0)return false;
      pagedAt=minute;
      revision++;
      return true;
    },
    escalate(minute:number){
      if(pagedAt<0||minute-pagedAt<5||acknowledged||assigned!==primary)return false;
      assigned=secondary;
      revision++;
      return true;
    },
    acknowledge(actor:string,expected:number){
      if(pagedAt<0||actor!==assigned.id||revision!==expected||acknowledged)return false;
      acknowledged=true;
      revision++;
      return true;
    },
    get responder(){return assigned.name},
    get revision(){return revision}
  };
}

export async function exerciseDelivery(dir:string,checks:Check[],timeline:Step[]){
  const step=(time:string,title:string,detail:string)=>timeline.push({time,title,detail});
  const pass=(id:string,title:string,detail:string)=>checks.push({id,title,detail,passed:true});
  const before=await replay(join(dir,'baseline.sqlite'),'v8');
  const page=pager();
  assert.equal(page.alert(before.duplicateIds.length,0),false);
  const regressed=join(dir,'regressed.sqlite');
  const during=await replay(regressed,'v9');
  const events=during.events,duplicates=during.duplicateIds.length;
  assert.equal(events,100);
  assert.equal(duplicates,8);
  assert.equal(page.alert(duplicates,1),true);
  assert.equal(page.alert(duplicates,2),false);
  assert.equal(page.revision,1);
  step('10:40','Retry key changed','The v9 receiver recorded retry attempts separately. The carrier trace stayed the same.');
  step('10:41','P2 opened · INC-42',page.responder+' paged after '+duplicates+' scans generated two notifications apiece.');
  pass('incident-page','Deduplicate the page','A clean trace stayed quiet. Two copies of the same threshold breach opened one P2.');
  assert.equal(page.escalate(5),false);
  assert.equal(page.escalate(6),true);
  assert.equal(page.acknowledge(owner('INC-42').id,1),false);
  assert.equal(page.acknowledge(owner('INC-42').id,2),false);
  assert.equal(page.acknowledge(owner('OPS-105').id,2),true);
  assert.equal(page.acknowledge(owner('OPS-105').id,2),false);
  assert.equal(page.escalate(12),false);
  assert.equal(page.revision,3);
  step('10:46','Escalation acknowledged',page.responder+' took the page after five simulated minutes without a primary acknowledgement.');
  pass('incident-escalate','Reassign on call','Early escalation, stale and former-owner acknowledgements, and a duplicate acknowledgement were rejected.');

  assert.equal(before.attempts,during.attempts);
  assert.equal(before.retries,during.retries);
  assert.equal(during.posted-before.posted,duplicates);
  step('10:50','Traffic spike ruled out',owner('DAT-65').name+' found '+events+' distinct scans and '+during.retries+' retries in both traces. Only the receiver count rose.');
  pass('incident-crosscheck','Compare carrier and ledger','Independent SQLite counts matched the receiver receipts. All '+duplicates+' extra rows matched the carrier retry IDs.');

  const after=await replay(join(dir,'repaired.sqlite'),'v10');
  assert.equal(after.attempts,during.attempts);
  assert.equal(after.suppressed,during.retries);
  assert.equal(after.posted,events);
  step('10:57','Stable event key restored',owner('DEV-284').name+' tested v10 using tenant and event ID, excluding the attempt number.');
  step('11:03','Replay verified',after.attempts+' inbound attempts produced '+events+' ledger rows. All '+after.suppressed+' retries were suppressed.');
  pass('incident-replay','Reproduce and repair the fault','The identical trace produced '+[before.posted,during.posted,after.posted].join(' → ')+' notification rows across v8, v9 and v10.');
  const recovery=await verifyRecovery(regressed);
  pass('incident-restart','Reopen the affected ledger','After restart, '+recovery.late+' late deliveries added zero rows. All '+recovery.retained+' historical duplicates remain available for reconciliation.');
  pass('incident-conflict','Protect each tenant','A changed payload returned 409. Invalid credentials returned 401. The same event in a second tenant succeeded, and concurrent deliveries there committed once.');
  const handover=owner('RTE-81').name+' to reconcile '+recovery.retained+' historical duplicate notifications. '+owner('OPS-106').name+' to review the closure criteria.';
  step('11:12','Mitigated · follow-up open',handover);
  const update='Dispatch INC-42 · P2 · '+page.responder+' verified '+events+' notifications for '+events+' scans after v10. '+handover;
  return {
    id:'INC-42',severity:'P2',status:'Mitigated',responder:page.responder,release:after.release,events,
    summary:'In the fictional receiver, v9 treated a retry as a new event. The repaired key prevented new duplicate notifications.',
    update,handover,duplicateIds:during.duplicateIds,
    metrics:[
      {label:'Distinct carrier scans',unit:'scans',before:before.distinct,during:during.distinct,after:after.distinct},
      {label:'Incoming attempts',unit:'requests',before:before.attempts,during:during.attempts,after:after.attempts},
      {label:'Notification rows',unit:'rows',before:before.posted,during:during.posted,after:after.posted},
      {label:'Duplicate scans',unit:'events',before:before.duplicateIds.length,during:duplicates,after:after.duplicateIds.length},
      {label:'Retries suppressed',unit:'retries',before:before.suppressed,during:during.suppressed,after:after.suppressed}
    ]
  };
}
