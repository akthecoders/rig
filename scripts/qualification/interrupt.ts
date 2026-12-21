// Fixed child of the non-root Linux checkout qualification. Exit without
// returning from the authorized broker's callback at a durable stage.
import {createPrivateKey,createPublicKey,sign} from 'node:crypto';
import assert from 'node:assert/strict';
import fs,{existsSync,readFileSync,readdirSync,writeSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {canonical} from '../../src/contracts.ts';
import {openCheckoutBroker,type ApprovedCheckout} from '../../src/delivery/checkout-broker.ts';
import {qualificationProvision} from '../../src/delivery/broker/qualification.ts';

const root='/rig-qualification/checkout',journalPath='/rig-qualification/private/receipts.sqlite';
assert.equal(process.platform,'linux');
assert.equal(process.cwd(),'/rig-qualification/test');
assert.ok(process.geteuid?.()&&existsSync('/.dockerenv')&&!existsSync('/var/run/docker.sock'));
const fixture=JSON.parse(readFileSync(0,'utf8'));
const approved:ApprovedCheckout=fixture.approved,first=approved.exact.files[0];
assert.equal(first.name,'done.mjs');
const key=createPrivateKey({key:Buffer.from(fixture.fixtureKey,'base64'),format:'der',type:'pkcs8'});
// Observe a private, fixed fixture across process loss. No production
// launch accepts an interruption trigger or changes Node's FS bindings.
if(fixture.cut){
  assert.ok(Number.isSafeInteger(fixture.at));
  const rename=fs.renameSync;
  fs.renameSync=(from,to)=>{
    if(to==='/rig-qualification/witness/checkout-'+fixture.journalId+'.head'){
      const {sequence,proposed}=JSON.parse(readFileSync(from,'utf8'));
      if(fixture.cut==='after'&&!proposed&&sequence===fixture.at)process.exit(84);
      rename(from,to);
      if(fixture.cut==='before'&&proposed&&sequence===fixture.at)process.exit(83);
      return;
    }
    rename(from,to);
  };
  syncBuiltinESMExports();
}
const config=qualificationProvision({witnessed:true,journalId:fixture.journalId,approvalKey:createPublicKey(key),current:()=>approved,
  exclusive:()=>{
    if(fixture.cut)return true;
    if(!readdirSync(root).some(s=>s.startsWith('.rig-broker-')))return true;
    const db=new DatabaseSync(journalPath,{readOnly:true});
    const row=db.prepare('SELECT body,stamp FROM receipts ORDER BY seq DESC LIMIT 1').get();
    db.close();
    if(row&&typeof row.body==='string'&&typeof row.stamp==='string'){
      const event=JSON.parse(row.body);
      if(event.tag==='stage'&&existsSync(root+'/'+event.stage.leaf)&&
        readFileSync(root+'/done.mjs','utf8')===(fixture.swapped?first.after:first.before)){
        writeSync(1,row.stamp);
        process.exit(82);
      }
    }
    return true;
  }});
const broker=openCheckoutBroker(config);
const {packet}=broker.preview('apply');
broker.commit(packet,sign(null,Buffer.from(canonical(packet)),key));
broker.close();
throw Error('Missed the requested interruption point.');
