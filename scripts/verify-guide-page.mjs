// Local synthetic website, no WebKit window or real external endpoint.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';

const visits=[],walk=[];
const journeyOnly=process.argv[2]==='--journey-only';
assert.ok(process.argv.length===(journeyOnly?3:2));
const site=createServer((req,res)=>{
  assert.equal(req.method,'GET');
  for(const name of ['cookie','authorization','referer','origin'])assert.equal(req.headers[name],undefined);
  assert.equal(req.headers['accept-encoding'],'identity');
  if(req.url.startsWith('/walk/')){
    walk.push(req.url);
    const match=/^\/walk\/(index|result)\/(red|blue|amber|purple|grey)$/.exec(req.url);
    if(!match)return res.writeHead(404).end();
    const [,kind,color]=match;
    const destination=color==='amber'?'/walk/moved':'/walk/result/'+color;
    const title=color==='purple'?'Updated':'Current';
    const content=kind==='index'?'<h1>Overview</h1><a href="'+destination+'">Review '+color+'</a>':
      '<h1>'+title+' '+color+'</h1>';
    const html='<html><body>'+content+'</body></html>';
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.setHeader('Content-Length',Buffer.byteLength(html));
    if(color==='grey')res.setHeader('X-Session-Expired','true');
    return res.end(html);
  }
  visits.push(req.url);
  const body='<html><head><title>Observations</title></head><body><h1>Monitor</h1>'+
    '<a href="https://example.invalid/log">'+(visits.length===1?'Open metrics':'Open logs')+'</a>'+
    '<input value="private-field"><script>void(0)</script></body></html>';
  res.setHeader('Content-Type','text/html; charset=utf-8');
  if(req.url==='/one')return res.writeHead(200,{'Set-Cookie':'fixture=ignored; Path=/'}).end(body);
  if(req.url==='/login')return res.writeHead(401,{'WWW-Authenticate':'Basic realm="local"'}).end();
  if(req.url==='/redirect')return res.writeHead(302,{location:'/denied'}).end();
  if(req.url==='/unsupported')return res.writeHead(200,{'Content-Type':'text/plain'}).end(body);
  if(req.url==='/partial')return res.writeHead(206).end(body);
  if(req.url==='/large'){res.writeHead(200);res.write(body);return res.end(' '.repeat(262144))}
  if(req.url==='/slow')return setTimeout(()=>res.end(body),325);
  res.writeHead(400).end();
});
site.listen(0,'127.0.0.1');
await once(site,'listening');
try{
  const filter=journeyOnly?'GuideJourneyReadTests':'Guide(Page|Journey)ReadTests';
  const job=spawn('swift',['test','--package-path','mac','--filter',filter],{
    env:{...process.env,RIG_GUIDE_PAGE_FIXTURE:String(site.address().port)},stdio:'inherit',timeout:240000});
  const [status]=await once(job,'exit');
  assert.equal(status,0,'Local test site observed '+JSON.stringify({visits,walk}));
  assert.deepEqual(walk,['/walk/index/red','/walk/result/red','/walk/index/blue','/walk/result/blue',
    '/walk/index/amber','/walk/index/purple','/walk/result/purple','/walk/index/grey']);
  console.log('Mac · taught and repeated a real loopback read. The server observed eight requests, no moved link or denied follow-up.');
  if(!journeyOnly){
    assert.deepEqual(visits,['/one','/one','/redirect','/login','/partial','/unsupported','/large','/slow']);
    console.log('Mac · two separately reviewed HTML reads, changed targets, blocked redirects and authentication, no cookies, cancelled final read.');
  }else assert.deepEqual(visits,[]);
}finally{
  site.closeAllConnections();site.close();
}
