// Synthetic review destination. A transaction can commit just before the TCP response is lost.
// Status lookup is separate from submission. This adapter never sends data to a Git host.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {repository,type Build} from './build.ts';
import {canonical,type Data} from '../../src/contracts.ts';

export async function reconcileReview(dir:string,baseline:Build,candidate:Build,bundle:Data,current:()=>boolean){
  assert.equal(bundle.baseDigest,baseline.snapshot);
  assert.equal(bundle.headDigest,candidate.snapshot);
  assert.equal(bundle.repository,repository);
  const key=randomUUID(),token=randomBytes(32).toString('hex'),file=join(dir,'review.sqlite');
  const intended={version:1,repository,baseOid:baseline.oid,headOid:candidate.oid,headDigest:candidate.snapshot,
    bundleDigest:bundle.bundleDigest,run:candidate.run,artifact:candidate.artifact,policy:'required-five.v1'};
  const exact=canonical(intended);
  let attempts=0,commits=0;
  const db=new DatabaseSync(file);
  db.exec('CREATE TABLE reviews (id INTEGER PRIMARY KEY, request TEXT UNIQUE, body TEXT NOT NULL UNIQUE) STRICT');
  const server=createServer(async(req,res)=>{
    try{
      if(req.headers.authorization!=='Bearer '+token||req.url!=='/v1/review/'+key)return res.writeHead(404).end();
      if(req.method==='GET'){
        const row=db.prepare('SELECT id,body FROM reviews WHERE request=?').get(key);
        if(!row)return res.writeHead(404).end();
        return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({id:row.id,record:JSON.parse(String(row.body))}));
      }
      if(req.method!=='POST'||Number(req.headers['content-length'])!==exact.length)return res.writeHead(400).end();
      let body='';
      for await(const part of req){body+=part;if(body.length>2048)return res.writeHead(413).end()}
      if(body!==exact||!current())return res.writeHead(409).end();
      attempts++;
      db.prepare('INSERT INTO reviews(request,body) VALUES(?,?)').run(key,body);
      commits++;
      res.destroy();
    }catch{res.destroy()}
  });
  try{
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const url='http://127.0.0.1:'+address.port+'/v1/review/'+key;
    const send=(body?:string)=>fetch(url,{method:body?'POST':'GET',body,headers:{Authorization:'Bearer '+token},
      redirect:'error',signal:AbortSignal.timeout(4000)});
    const wrong=await send(canonical({...intended,headOid:baseline.oid}));
    assert.equal(wrong.status,409);
    await assert.rejects(send(exact),{name:'TypeError'});
    // An unconfirmed write must never cause another POST.
    const result=await send();
    assert.equal(result.status,200);
    const saved=await result.json() as Data;
    assert.equal(saved.id,1);
    assert.deepEqual(saved.record,intended);
    assert.equal(attempts,1);
    assert.equal(commits,1);
    const audit=new DatabaseSync(file,{readOnly:true});
    try{
      const row=audit.prepare('SELECT body FROM reviews').all();
      assert.equal(row.length,1);
      assert.equal(row[0].body,exact);
    }finally{audit.close()}
    return saved.record as typeof intended;
  }finally{
    server.closeAllConnections();
    if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
    db.close();
  }
}
