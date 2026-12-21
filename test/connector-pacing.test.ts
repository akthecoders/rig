import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {assertConnectorReady,connectorPauseText,ConnectorRateLimit,pauseConnector,preserveConnectorPause} from '../src/connector-pacing.ts';
import {createDiscovery,discoverGoalNames} from '../src/lab/manifest.ts';

test('connector waits are monotonic, source specific and never use arbitrary header values as messages',()=>{
  let port=11300;
  for(const headers of [[],undefined,['invalid header'],['1','2'],['-1'],['Mon, 12 Mar 2032 12:00:00 GMT']]){
    const err=pauseConnector('mcp',++port,headers);
    assert.equal(err.status,429);
    assert.match(err.message,/60 seconds/);
    assert.throws(()=>assertConnectorReady('mcp',port),ConnectorRateLimit);
    assert.doesNotThrow(()=>assertConnectorReady('direct',port));
    assert.doesNotThrow(()=>assertConnectorReady('mcp',port+1));
  }
  const date=new Date(Date.now()+90000).toUTCString();
  assert.match(pauseConnector('direct',++port,[date]).message,/8[89] seconds|90 seconds/);
  pauseConnector('direct',port,['0']);
  assert.throws(()=>assertConnectorReady('direct',port),ConnectorRateLimit);
  const denied=pauseConnector('mcp',++port,['9'.repeat(90)]);
  assert.match(denied.message,/at least 1 hour/);
  for(const seconds of ['0','1','2','19','190','3196','3599','3600']){
    const err=pauseConnector('mcp',++port,[seconds]);
    assert.equal(connectorPauseText(err.message),err.message);
    assert.doesNotMatch(connectorPauseText(err.message+'\nprivate'),/private|seconds|hour/);
  }
  const cancel=new AbortController();cancel.abort();
  assert.throws(()=>preserveConnectorPause(denied,cancel.signal),{name:'AbortError'});
  pauseConnector('mcp',++port,['0']);
  assert.doesNotThrow(()=>assertConnectorReady('mcp',port));
});

test('an MCP 429 leaves no active selection and a paused endpoint prevents partial catalog requests',async t=>{
  const hits=[0,0];
  const endpoints=await Promise.all([0,1].map(async i=>{
    const server=createServer((req,res)=>{
      hits[i]++;req.resume();
      res.writeHead(429,{'Retry-After':'120','content-type':'application/json'});
      res.end('{"error":"not displayable server text"}');
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close()});
    const address=server.address();assert.ok(address&&typeof address==='object');
    return {url:'http://127.0.0.1:'+address.port+'/mcp',id:'catalog-'+i,protocol:'current'};
  }));
  const discovery=createDiscovery(),unavailable={code:'CONNECTOR_RATE_LIMIT',status:429};
  await assert.rejects(discovery.configured([endpoints[1]]),unavailable);
  await assert.rejects(discovery.refresh(),/manifest/);
  assert.throws(()=>discovery.watch(()=>assert.fail('No notifications')),/Discover/);
  await assert.rejects(discoverGoalNames(endpoints,async()=>{}),unavailable);
  await assert.rejects(createDiscovery().configured([{...endpoints[1],id:'alias',protocol:'legacy'}]),unavailable);
  assert.deepEqual(hits,[0,1]);
});
