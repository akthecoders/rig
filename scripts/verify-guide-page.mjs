// Local synthetic website, no WebKit window or real external endpoint.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';

const visits=[];
const site=createServer((req,res)=>{
  visits.push(req.url);
  assert.equal(req.method,'GET');
  for(const name of ['cookie','authorization','referer','origin'])assert.equal(req.headers[name],undefined);
  assert.equal(req.headers['accept-encoding'],'identity');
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
  const job=spawn('swift',['test','--package-path','mac','--filter','GuidePageReadTests'],{
    env:{...process.env,RIG_GUIDE_PAGE_FIXTURE:String(site.address().port)},stdio:'inherit',timeout:240000});
  const [status]=await once(job,'exit');
  assert.equal(status,0,'Local test site observed '+JSON.stringify(visits));
  assert.deepEqual(visits,['/one','/one','/redirect','/login','/partial','/unsupported','/large','/slow']);
  console.log('Mac · two separately reviewed HTML reads, changed targets, blocked redirects and authentication, no cookies, cancelled final read.');
}finally{
  site.closeAllConnections();site.close();
}
