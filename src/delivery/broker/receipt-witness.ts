// One independent, replace-by-rename record per checkout journal. A pending
// record fences the one SQLite append in flight. Only verified database
// readback decides which side persisted. Neither side authorizes an effect.
import {randomUUID} from 'node:crypto';
import {closeSync,constants,fstatSync,fsyncSync,lstatSync,openSync,readSync,renameSync,writeSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {canonical,decodeIntegerRecord,digest,id,only} from '../../contracts.ts';
import {privateItem,type JournalIdentity} from './journal.ts';
import {requireBroker} from './plan.ts';

export type ReceiptStore=Readonly<{directory:string;binding:string}>;
type Head={sequence:number;stamp:string};
type Position=Head&{purpose:'rig.checkout-position.v1';subject:string;epoch:number;transition:string;
  proposed?:string};
const hash=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);

// Include the physical witness location in the genesis. Neither substituting
// a different store nor omitting it may downgrade a witnessed journal.
export function witnessScope(config:JournalIdentity){
  const {receiptStore,root,journalPath,boundary,journalId}=config;
  requireBroker(receiptStore&&hash(receiptStore.binding)&&id(journalId));
  const {directory,binding}=receiptStore;
  for(const other of [root,dirname(journalPath)]){
    requireBroker(directory!=='/'&&directory!==other&&!directory.startsWith(other+'/')&&!other.startsWith(directory+'/'));
  }
  return digest(['rig.checkout-store.v1',boundary,journalId,binding,directory,privateItem(directory,true)]);
}

export function receiptPosition(config:JournalIdentity,genesis:string){
  const scope=witnessScope(config),subject=digest(['rig.checkout-head.v1',scope,genesis]);
  const directory=config.receiptStore!.directory;
  const path=join(directory,'checkout-'+config.journalId+'.head');
  function read(){
    requireBroker(witnessScope(config)===scope);
    const identity=privateItem(path,false);
    const fd=openSync(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
    try{
      function stat(){
        const s=fstatSync(fd,{bigint:true});
        requireBroker([s.dev,s.ino,s.birthtimeNs].join(':')===identity&&s.size>0n&&s.size<=1024n);
        return [identity,s.size,s.ctimeNs,s.mtimeNs].join(':');
      }
      const before=stat(),buf=Buffer.alloc(1025);
      const count=readSync(fd,buf);
      requireBroker(count===fstatSync(fd).size&&stat()===before&&privateItem(path,false)===identity&&witnessScope(config)===scope);
      const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buf.subarray(0,count));
      const record=decodeIntegerRecord(text);
      only(record,'purpose subject epoch transition sequence stamp proposed seal');
      const {seal,...data}=record;
      const {sequence,stamp,epoch,proposed}=data;
      requireBroker(canonical(record)===text&&data.purpose==='rig.checkout-position.v1'&&data.subject===subject&&
        id(data.transition)&&Number.isSafeInteger(epoch)&&epoch>=0&&Number.isSafeInteger(sequence)&&sequence>=0&&
        sequence<=2048&&epoch>=2*sequence&&hash(stamp)&&(sequence===0)===(stamp===genesis)&&
        epoch%2===Number(proposed!==undefined)&&
        (proposed===undefined||sequence<2048&&hash(proposed)&&proposed!==stamp)&&
        digest([data,identity])===seal);
      return {...data as Position,witnessDigest:digest([before,seal])};
    }finally{closeSync(fd)}
  }
  function publish(head:Head,prior?:ReturnType<typeof read>,proposed?:string){
    const epoch=prior?prior.epoch+1:0;
    const data:Position={purpose:'rig.checkout-position.v1',subject,epoch,transition:randomUUID(),
      sequence:head.sequence,stamp:head.stamp,...(proposed&&{proposed})};
    const temp=path+'.'+data.transition;
    requireBroker(witnessScope(config)===scope&&Number.isSafeInteger(epoch));
    const fd=openSync(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
    try{
      const stat=fstatSync(fd,{bigint:true}),identity=[stat.dev,stat.ino,stat.birthtimeNs].join(':');
      const bytes=Buffer.from(canonical({...data,seal:digest([data,identity])}));
      requireBroker(privateItem(temp,false)===identity);
      requireBroker(writeSync(fd,bytes)===bytes.length);
      fsyncSync(fd);
    }finally{closeSync(fd)}
    requireBroker(privateItem(temp,false)&&witnessScope(config)===scope&&
      (prior?read().witnessDigest===prior.witnessDigest:!lstatSync(path,{throwIfNoEntry:false})));
    renameSync(temp,path);
    const dir=openSync(directory,constants.O_DIRECTORY|constants.O_RDONLY|constants.O_NOFOLLOW);
    try{fsyncSync(dir)}finally{closeSync(dir)}
    const {witnessDigest,...result}=read();
    requireBroker(digest(result)===digest(data));
    return witnessDigest;
  }
  function match(head:Head,pin?:string){
    const position=read();
    requireBroker((pin===undefined||position.witnessDigest===pin)&&
      (position.sequence===head.sequence&&position.stamp===head.stamp||
        position.sequence+1===head.sequence&&position.proposed===head.stamp));
    return position;
  }
  return {
    read,match,
    create(){publish({sequence:0,stamp:genesis})},
    reserve(head:Head,next:Head,pin:string){
      requireBroker(next.sequence===head.sequence+1&&next.sequence<=2048);
      const prior=match(head,pin);
      // A previous pending observation may itself have been interrupted
      // after commit. Count the already read-back step before reserving.
      const settled=prior.proposed?publish(head,prior):pin;
      return publish(head,match(head,settled),next.stamp);
    },
    settle(head:Head,pin:string){
      const prior=match(head,pin);
      return prior.proposed?publish(head,prior):pin;
    }
  };
}
