// Fictional, read-only intake. No external account, credentials, persistence or acknowledgements.
import {createServer} from 'node:http';

export const sampleEvents=[
  {id:'assignment-216',type:'task.assigned',title:'Raise the receipt upload limit',reference:'RCPT-216',inputs:[
    {kind:'ticket',text:'Accept receipt uploads up to 8 MiB. Reject 8 MiB plus one byte and preserve existing callers.'},
    {kind:'contract',text:'POST /receipts currently accepts files up to 4 MiB. Oversized uploads return 413.'},
    {kind:'source',text:'export const maxReceiptBytes = 4 * 1024 * 1024;'},
    {kind:'test',text:'Boundary checks cover 4 MiB and the next byte. There is no 8 MiB example.'}
  ]},
  {id:'page-217',type:'incident.triggered',title:'Receipt upload latency increased',reference:'PAGE-217',inputs:[
    {kind:'pager',text:'14:06 UTC • Receipt API latency alert. Impact and cause remain unconfirmed.'},
    {kind:'metrics',text:'14:00 UTC p95 250 ms. 14:05 UTC p95 1800 ms. Elevated in one zone.'},
    {kind:'release',text:'14:02 UTC • Receipt API version 4.2 deployed in the east zone.'},
    {kind:'logs',text:'14:04 UTC • Upstream storage timeout in east. Compare to the unaffected zone.'}
  ]}
];

if(import.meta.main){
  const server=createServer((req,res)=>{
    if(req.method!=='GET'||req.url!=='/rig/v1/events'||req.headers.host!==address||req.headers.origin){
      res.writeHead(404).end();return;
    }
    res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify({version:1,events:sampleEvents}));
  });
  let address='';
  server.listen(0,'127.0.0.1',()=>{
    const addr=server.address();
    if(!addr||typeof addr==='string')throw Error('Cannot start sample feed.');
    address='127.0.0.1:'+addr.port;
    console.log('Fictional assignment and incident. Use a disposable private project. No token required.');
    console.log('http://'+address+'/rig/v1/events');
    console.log('Stop with Ctrl-C. A new port identifies a new feed.');
  });
}
