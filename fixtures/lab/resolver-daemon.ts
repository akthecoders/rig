// Isolated Mac test and manual demo. Only a fresh private directory and
// the in-memory synthetic resolver are allowed. No upstream config is read.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {lstatSync,readdirSync,realpathSync} from 'node:fs';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {decode} from '../../src/contracts.ts';
import {FixtureLedger} from '../../server/ledger.ts';
import {Denied,type Identity} from '../../server/team-access.ts';
import {fresh,type Store} from '../../server/team-state.ts';
import {reconcileRestored} from '../../server/team-runs.ts';
import {teamFixture} from '../../server/teams.ts';

const home=process.env.HARNESS_HOME;
assert.ok(home&&/^\/private\/tmp\/rig-(?:timing|resolver)-[\w.-]+$/.test(home)&&realpathSync(home)===home);
const dir=lstatSync(home);
assert.ok(dir.isDirectory()&&!(dir.mode&0o077)&&dir.uid===process.getuid?.()&&!readdirSync(home).length);
assert.ok(!['HARNESS_TEAM_TOKEN','HARNESS_TEAM_URL','HARNESS_SYNC_URL','HARNESS_SYNC_TOKEN'].some(k=>process.env[k]));
const ledger=new FixtureLedger(':memory:');
const orgId=randomUUID(),projectId=randomUUID(),token=randomUUID(),actionId=randomUUID();
const state=fresh(orgId,ledger.epoch(orgId));
const actor:Identity={orgId,deviceId:randomUUID(),principalId:randomUUID(),active:true,expiresAt:Date.now()+900000,
  credentialVersion:'1',visibilityVersion:'1',policyVersion:'1',roles:{[projectId]:['resolve']}};
const store:Store={async mutate(_,__,apply){return apply(state)}};
const fixture=teamFixture({store,ledger,actors:[actor]});
state.projects[projectId]={projectId,admin:randomUUID(),state:'archived',offline:false,shareLabel:'Archived demo',revision:'2'};
ledger.append({orgId,projectId,actionId,taskId:randomUUID(),attemptId:randomUUID(),brokerInstanceId:randomUUID(),
  incarnation:state.incarnation,generation:'1',targetKey:'synthetic-counter',expectedTargetVersion:'0',
  deadline:Date.now()+30000,requestDigest:'fixture',manifestDigest:'fixture'});
reconcileRestored(state,ledger,0,Date.now());
await fixture.expire(orgId);
const paths=new Set(['/v2/sync/open','/v2/sync/resolutions',...['status','resolve'].map(op=>'/v2/projects/'+projectId+'/actions/'+op)]);
const server=createServer(async(req,res)=>{
  res.setHeader('cache-control','no-store');
  res.setHeader('content-type','application/json');
  let requestId:string|undefined;
  try{
    if(req.method!=='POST'||!req.url||!paths.has(req.url)||req.headers.authorization!=='Bearer '+token)throw new Denied('NOT_AVAILABLE',404);
    const chunks:Buffer[]=[];
    let n=0;
    for await(const chunk of req){
      if((n+=chunk.length)>4096)throw new Denied('TOO_LARGE',413);
      chunks.push(chunk);
    }
    const body=decode(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
    requestId=body.requestId;
    const result=await fixture.execute(actor,req.url.slice(4),body);
    res.end(JSON.stringify({version:2,requestId,ok:true,result}));
  }catch(error){
    res.statusCode=error instanceof Denied?error.status:400;
    res.end(JSON.stringify({version:2,requestId,ok:false,error:{code:'NOT_AVAILABLE'}}));
  }
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const address=server.address();
assert.ok(address&&typeof address==='object');
process.env.HARNESS_TEAM_URL='http://127.0.0.1:'+address.port;
process.env.HARNESS_TEAM_TOKEN=token;
server.unref();
await import('../../src/daemon.ts');
