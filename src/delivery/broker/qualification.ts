// Disposable guest exercise only. The operator build refuses both this
// binary identity and the fixed guest root. No runtime policy switch.
import {lstatSync,realpathSync} from 'node:fs';
import {digest} from '../../contracts.ts';
import {approved,requireBroker} from './plan.ts';
import type {Provision} from './journal.ts';

const fixtures=new WeakSet<Provision>();
export function isQualification(config:Provision){return fixtures.has(config)}
export function qualificationProvision(options:Pick<Provision,'journalId'|'approvalKey'|'current'|'exclusive'>&{witnessed?:true}):Provision{
  const {journalId,approvalKey,current,exclusive}=options;
  const config:Provision=Object.freeze({
    version:1 as const,boundary:'exclusive-qualification-linux' as const,root:'/rig-qualification/checkout',
    journalPath:'/rig-qualification/private/receipts.sqlite',journalId,approvalKey,
    ...(options.witnessed===true&&{receiptStore:Object.freeze({directory:'/rig-qualification/witness',
      binding:digest(['rig.qualification-position.v1',journalId])})}),
    exclusive(){
      if(process.platform!=='linux'||!process.geteuid?.()||exclusive()!==true)return false;
      const root=lstatSync('/');
      for(const path of ['/rig-qualification','/rig-qualification/checkout','/rig-qualification/private']){
        const info=lstatSync(path);
        if(!info.isDirectory()||realpathSync(path)!==path||info.dev!==root.dev||
           info.uid!==process.geteuid()||(info.mode&0o7777)!==0o700)return false;
      }
      return true;
    },
    current(){
      const value=approved(structuredClone(current()));
      requireBroker(value.admission===undefined&&value.target.repository==='rig-qualification/fixture');
      return value;
    }
  });
  fixtures.add(config);
  return config;
}
