import {createInterface} from 'node:readline';
const serverVersion='0.1.0';
const versions=new Set(['2025-11-25','2025-06-18']);
const supported='2025-11-25';
let phase='new';
const tool={
  name:'read_upload_contract',
  description:'Read the fictional Media Service upload contract.',
  inputSchema:{type:'object',properties:{service:{type:'string',enum:['fixture-media']}},required:['service'],additionalProperties:false},
  annotations:{readOnlyHint:true}
};
const rl=createInterface({input:process.stdin,crlfDelay:Infinity});
function reply(value:object){process.stdout.write(JSON.stringify(value)+'\n');}
for await(const line of rl){
  let q;
  try{q=JSON.parse(line);}catch{reply({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}});continue;}
  if(!q||typeof q!=='object'||q.jsonrpc!=='2.0'||typeof q.method!=='string')continue;
  if(q.method==='notifications/initialized'&&phase==='initializing'){phase='ready';continue;}
  if(!Object.hasOwn(q,'id')||(typeof q.id!=='number'&&typeof q.id!=='string'&&q.id!==null))continue;
  const ok=(result:object)=>reply({jsonrpc:'2.0',id:q.id,result});
  const fail=(code:number,message:string)=>reply({jsonrpc:'2.0',id:q.id,error:{code,message}});
  if(q.method==='initialize'&&phase==='new'){
    phase='initializing';
    ok({protocolVersion:versions.has(q.params?.protocolVersion)?q.params.protocolVersion:supported,
      capabilities:{tools:{}},serverInfo:{name:'fictional-media-fixture',version:serverVersion}});
  }else if(phase!=='ready'){fail(-32000,'Not initialized');}
  else if(q.method==='ping'){ok({});}
  else if(q.method==='tools/list'){ok({tools:[tool]});}
  else if(q.method==='tools/call'){
    const args=q.params?.arguments;
    if(q.params?.name!==tool.name||!args||typeof args!=='object'||Object.keys(args).length!==1||args.service!=='fixture-media'){
      fail(-32602,'Unknown or unsupported fixture operation');
    }else{
      ok({content:[{type:'text',text:JSON.stringify({
        synthetic:true,service:'fixture-media',revision:'fixture-v1',method:'POST',path:'/media/uploads',
        maxBytes:1048576,acceptedTypes:['image/png','image/jpeg'],reference:'fixture://media/upload-contract/v1'
      })}]});
    }
  }else{fail(-32601,'Method not found');}
}
