import {voiceService} from './voice-service.ts';
import {connect} from 'node:net';
import {exclusive,inspectStore,continuity,storeStartupCode} from './storage.ts';
import {decode,errorResult,only,type Data} from './contracts.ts';
import {teamSettings,type TeamSettings} from './teams/endpoint.ts';
import {newWorkspace} from './rpc.ts';
import { createServer } from 'node:http';
import { chmodSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { stateDir, socketPath } from './config.ts';
import { Fault,newRegistry } from './registry.ts';
import {fixtureConfig,syncWorker} from './sync.ts';
import {observe} from './evidence.ts';
import {workerPermission} from './isolation.ts';

const localAI=process.argv.includes('--voice',2);
const audioOnly=process.argv.includes('--audio-only',2);
async function bootstrap():Promise<TeamSettings|undefined>{
  const args=process.argv.slice(2);
  if(localAI&&audioOnly)throw Error('Select one local voice mode.');
  if(localAI)args.splice(args.indexOf('--voice'),1);
  if(audioOnly)args.splice(args.indexOf('--audio-only'),1);
  const {HARNESS_TEAM_URL:origin,HARNESS_TEAM_TOKEN:token}=process.env;
  if(!args.length){
    if(!origin&&!token)return;
    if(!origin||!token)throw Error('Choose one explicit synthetic sync profile.');
    return teamSettings({origin,token});
  }
  if(args.length!==1||args[0]!=='--central-stdin')throw Error('Unknown daemon option.');
  if(process.stdin.isTTY||origin||token||process.env.HARNESS_SYNC_URL||process.env.HARNESS_SYNC_TOKEN)
    throw Error('Use a private central input pipe without fixture sync settings.');
  const bytes:Buffer[]=[];
  try{
    let length=0;
    for await(const chunk of process.stdin){
      length+=chunk.length;
      if(length>4096)throw Error();
      bytes.push(chunk);
    }
    const settings=decode(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(bytes)));
    only(settings,'origin token expectedProfile');
    return teamSettings({origin:settings.origin,token:settings.token,expectedProfile:settings.expectedProfile,central:true});
  }catch{throw Error('Invalid central setup input.')}
}

process.umask(0o077);
const team=await bootstrap();
const config=fixtureConfig();
if(config&&team)throw Error('Choose one explicit synthetic sync profile.');
// Only fixed recovery codes cross the installer boundary. Do not relay
// stack traces, filesystem paths or database contents from this process.
const reportStartup=(error:unknown)=>{
  const code=storeStartupCode(error);
  if(code)process.stderr.write('RIG_STARTUP '+code+'\n');
};
process.on('uncaughtExceptionMonitor',reportStartup);
mkdirSync(stateDir,{mode:0o700,recursive:true});
const s=lstatSync(stateDir);
if(!s.isDirectory()||s.uid!==process.getuid?.()||(s.mode&0o077)!==0) {
  throw new Error('Harness state must be a private directory owned by the current user.');
}
if(exclusive()){
  await new Promise<void>((resolve,reject)=>{
    const socket=connect(socketPath,()=>{socket.destroy();reject(Error('A daemon is already listening.'))});
    socket.on('error',e=>{if((e as NodeJS.ErrnoException).code==='ECONNREFUSED'){unlinkSync(socketPath);resolve()}else reject(e)});
  });
}
await inspectStore(join(stateDir,'registry.sqlite'),{binding:config?.binding,team:!!team});
const voice=voiceService(localAI,audioOnly);
const db=newRegistry(join(stateDir,'registry.sqlite'),config?.binding);
// Startup recovery can revoke expired grants before the first RPC. The
// initial continuity check seals these receipts before accepting any client.
let sealIncoming:(()=>void)|undefined;
const dispatch=newWorkspace(db,stateDir,team,()=>sealIncoming?.(),voice.workModels);
const history=continuity(db.db,stateDir);
sealIncoming=()=>history.advance();
process.off('uncaughtExceptionMonitor',reportStartup);
const sync=config?syncWorker(config,db):null;
const server=createServer(async(req,res)=>{
  if(req.url?.startsWith('/v2/voice/'))return voice.handle(req,res);
  const view=req.url==='/v2/view',confirm=req.url==='/v2/resolution',v2=view||confirm||req.url==='/v2/rpc';
  let requestId:string|undefined;
  async function workspace(q:Data){
    if(q.operation!=='assistant.drive'&&q.operation!=='research.select'&&q.operation!=='research.answer'&&q.operation!=='goal.options'&&q.operation!=='delivery.changePreview')return dispatch(q);
    const controller=new AbortController();
    const disconnect=()=>{if(!res.writableEnded)controller.abort()};
    res.once('close',disconnect);
    if(res.destroyed)disconnect();
    try{return await dispatch(q,undefined,controller.signal)}
    finally{res.off('close',disconnect)}
  }
  const send=(status:number,body:unknown)=>{
    const raw=JSON.stringify(body);
    if(v2&&Buffer.byteLength(raw)>1048576)throw new Fault(413,'Response too large.','RESULT_TOO_LARGE');
    res.statusCode=status;res.setHeader('Content-Type','application/json');res.end(raw);
  };
  try {
    if(req.method!=='POST'||!v2&&req.url!=='/v1/registry'||req.headers['content-type']!=='application/json')throw new Fault(404,'Unknown endpoint.');
    const chunks:Buffer[]=[];let n=0;
    for await(const chunk of req){n+=chunk.length;if(n>(v2?262144:16384))throw new Fault(413,'Request too large.');chunks.push(chunk)}
    let raw:string;
    try{raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))}catch{throw new Fault(400,'Invalid UTF-8.')}
    const q=decode(raw);
    if(v2){
      if(typeof q.requestId==='string'&&q.requestId.length===36)requestId=q.requestId;
      if(view||confirm){
        const result=confirm?await dispatch.confirmResolution(q):await dispatch.transient(q);
        res.setHeader('Cache-Control','no-store');
        return send(200,{version:2,requestId,ok:true,result});
      }
      const result=await workspace(q);
      if('managedView' in result)throw new Fault(403,'Private display required.');
      history.advance();
      return send(200,{version:2,requestId,ok:true,result});
    }
    if(q.op==='synced')return send(200,{projects:db.synced(),cursor:db.position()});
    if(q.op==='sync'){
      if(!sync)throw new Fault(409,'Fixture sync is not configured.');
      try {return send(200,await sync());} catch(e){throw new Fault(502,e instanceof Error?e.message:'Sync failed.');}
    }
    if(q.op==='list')return send(200,db.list(q.cwd));
    if(q.op==='add')return send(200,db.add(q.root,q.name));
    // Read-only status. There is deliberately no operation that launches a worker.
    if(q.op==='isolation')return send(200,workerPermission());
    if(typeof q.id!=='string')throw new Fault(400,'Project ID required.');
    if(['relink','archive','share','link'].includes(q.op)&&dispatch.bound(q.id))throw new Fault(409,'Team binding active.');
    switch(q.op){
      case 'evidence-policy': return send(200,db.evidencePolicy(q.id,q.revision,q.action,q.enabled));
      case 'knowledge':return send(200,db.knowledge(q.id));
      case 'observe': {
        const target=db.evidenceTarget(q.id,q.action);
        let item;
        try{item=await observe(target.p.root,target.action,target.gitHandle);}catch{throw new Fault(422,'Approved evidence could not be read from this checkout.');}
        return send(200,db.recordEvidence(q.id,target.p.revision,target.action,item));
      }
      case 'approve': return send(200,db.approve(q.id,q.revision,q.claim,q.version,q.decision,q.note));
      case 'share': return send(200,db.share(q.id,q.revision,q.name));
      case 'link': return send(200,db.link(q.id,q.root));
      case 'get': return send(200,db.get(q.id));
      case 'resume': return send(200,db.resume(q.id,q.revision,q));
      case 'relink': return send(200,db.relink(q.id,q.revision,q.root));
      case 'archive': return send(200,db.archive(q.id,q.revision));
      default: throw new Fault(400,'Unknown operation.');
    }
  } catch(e) { if(v2){const {status,body}=errorResult(e,requestId);if(!res.destroyed)send(status,body);return}
    if(!res.destroyed)send(e instanceof Fault?e.status:500,{error:e instanceof Fault?e.message:'Registry request failed.'});}
});
server.requestTimeout=5000;
server.headersTimeout=5000;
server.on('error',e=>{console.error(e.message);dispatch.close();history.close();db.close();process.exitCode=1;});
server.listen(socketPath,()=>{chmodSync(socketPath,0o600);console.log('Harness registry ready.');});
let stopped=false;
function stop(){if(stopped||!server.listening)return;stopped=true;
  void voice.close();
  server.close(()=>{dispatch.close();history.close();db.close();try{if(lstatSync(socketPath).isSocket())unlinkSync(socketPath);}catch{}});
}
process.on('SIGTERM',stop);process.on('SIGINT',stop);
