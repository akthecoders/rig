import {request} from 'node:http';
import {socketPath} from './config.ts';
import {connectorPauseText} from './connector-pacing.ts';
import {Fault} from './registry.ts';
import {verifyLocalSocket} from './client.ts';

const actions=['status','warm','transcribe','ask','speak','rewrite','settings','configure','discover','probe','assist','media','code'];
class RewriteFormatError extends Error {
  constructor(){super('The model did not return one usable line. No proposal was saved. Choose Suggest wording to enter your own text.')}
}
export function localVoice(action:string,body:Buffer,revision?:string,cancel?:AbortSignal):Promise<Buffer>{
  return new Promise((resolve,reject)=>{
    if(!actions.includes(action)||body.length>(action==='transcribe'?960044:action==='media'?12*1024*1024:262144))throw Error('Invalid local voice request.');
    cancel?.throwIfAborted();
    verifyLocalSocket();
    const timeout=AbortSignal.timeout(62000);
    const req=request({socketPath,agent:false,method:'POST',path:'/v2/voice/'+action,
      signal:cancel?AbortSignal.any([cancel,timeout]):timeout,headers:{...(revision?{'x-rig-revision':revision}:{}),'content-type':action==='transcribe'?'audio/wav':'application/json',
        'content-length':body.length}},res=>{
      const chunks:Buffer[]=[];
      let size=0;
      const audio=action==='speak';
      res.on('error',()=>reject(Error('Interrupted local voice response.')));
      res.on('data',part=>{
        if((size+=part.length)>(audio?8388608:1048576))res.destroy(Error('Response too large.'));
        else chunks.push(part);
      });
      res.on('end',()=>{
        if(action==='discover'&&res.statusCode===429&&res.headers['content-type']==='application/json'){
          let reason:unknown;
          try{reason=JSON.parse(Buffer.concat(chunks).toString()).error}catch{}
          return reject(new Fault(429,connectorPauseText(reason),'CONNECTOR_RATE_LIMIT'));
        }
        if(res.statusCode===422&&res.headers['content-type']==='application/json'){
          let code:unknown;
          try{code=JSON.parse(Buffer.concat(chunks).toString()).code}catch{}
          if(code==='MODEL_INPUT_BLOCKED')return reject(Error('Remove credentials from the model input and try again.'));
          if(action==='rewrite')return reject(new RewriteFormatError());
        }
        if(res.statusCode!==200||res.headers['content-type']!==(audio?'audio/wav':'application/json'))
          return reject(Error(res.statusCode===409?'Local voice is busy.':res.statusCode===403?'Local voice is off.':
            action==='transcribe'?'No usable audio. Check the microphone and retry.':action==='configure'?'Review the connection details or refresh stale settings.':'Request failed. Check the active model, connection and input.'));
        resolve(Buffer.concat(chunks));
      });
    });
    req.on('error',()=>reject(Error('Local voice unavailable.')));
    req.end(body);
  });
}

// Mac bridge keeps transcripts, PCM and model output off the command line.
export async function voicePipe(args:string[]){
  const [action,revision]=args;
  if(args.length<1||args.length>2||revision&&!/^[0-9a-f-]{36}$/.test(revision)||!['status','warm','transcribe','ask','speak','rewrite','assist','code'].includes(action)||process.stdin.isTTY||process.stdout.isTTY)
    throw Error('Use private input and output pipes for local voice.');
  const chunks:Buffer[]=[];
  let size=0;
  for await(const part of process.stdin){
    if((size+=part.length)>(action==='transcribe'?960044:65536))throw Error('Voice input too large.');
    chunks.push(part);
  }
  try{process.stdout.write(await localVoice(action,Buffer.concat(chunks),revision))}
  catch(error){
    if(!(error instanceof RewriteFormatError))throw error;
    // The Mac bridge discards stderr. EX_DATAERR distinguishes an invalid
    // replacement from stale authorization, cancellation and transport errors.
    process.exitCode=65;
    console.error(error.message);
  }
}
