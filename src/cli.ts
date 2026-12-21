import {createInterface} from 'node:readline/promises';
import {resolve} from 'node:path';
import {decode} from './contracts.ts';
import {call,rpc,invoke} from './client.ts';
import {diagnosticInput} from './service-recovery.ts';
import type {Project,Registry} from './config.ts';
function clean(x:string){return x.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' ');}
function print(p:Project){
  console.log('\n'+clean(p.name)+'  '+clean(p.root)+(p.available?'':' (relink needed)'));
  for(const key of ['objective','verified','blocker','next'] as const)console.log(key+': '+(clean(p[key])||'—'));
}
async function picker(){
  const rl=createInterface({input:process.stdin,output:process.stdout});
  const tabs=new Set<string>();
  try { for(;;){
    const reg=await call<Registry>({op:'list',cwd:process.cwd()});
    console.log('\nRig projects · number open · a add · s sync · l link synced · q quit');
    reg.projects.forEach((p,i)=>console.log(`${i+1}. ${clean(p.name)}${tabs.has(p.id)?' [open]':''}${reg.suggestedId===p.id?' [current folder]':''}`));
    const x=(await rl.question('> ')).trim();if(x==='q')break;
    if(x==='a'){const folder=(await rl.question('Folder: ')).trim();if(folder)try{await call({op:'add',root:resolve(folder)});}catch(e){console.error(String(e));}continue;}
    if(x==='s'){try {console.log(await call({op:'sync'}));}catch(e){console.error(String(e));}continue;}
    if(x==='l'){
      try {
        const remote=await call<{projects:{id:string;name:string}[]}>({op:'synced'});
        const choices=remote.projects.filter(p=>!reg.projects.some(x=>x.id===p.id));
        if(!choices.length){console.log('No unlinked synced projects.');continue;}
        choices.forEach((p,i)=>console.log((i+1)+'. '+clean(p.name)));
        const chosen=choices[Number(await rl.question('Synced project number: '))-1];if(!chosen)continue;
        const folder=(await rl.question('Existing local folder: ')).trim();
        if(folder)await call({op:'link',id:chosen.id,root:resolve(folder)});
      }catch(e){console.error(String(e));}
      continue;
    }
    if(!/^\d+$/.test(x))continue;
    const selected=reg.projects[Number(x)-1];if(!selected)continue;
    try {
      const p=await call<Project>({op:'get',id:selected.id});tabs.add(p.id);print(p);
      const action=(await rl.question('Enter to switch · n edit next step · r relink: ')).trim();
      if(action==='n')await call({op:'resume',id:p.id,revision:p.revision,next:await rl.question('Next step: ')});
      if(action==='r'){const folder=(await rl.question('New folder: ')).trim();if(folder)await call({op:'relink',id:p.id,revision:p.revision,root:resolve(folder)});}
    }catch(e){console.error(String(e));}
  }}finally{rl.close();process.stdin.pause();process.stdin.unref();}
}
async function main(){
  const [op,...a]=process.argv.slice(2);if(op==='projects')return picker();
  if(op==='settings'&&a.length===1&&a[0]==='--pipe')return (await import('../scripts/web.ts')).settingsPipe();
  if(op==='voice')return (await import('./voice-client.ts')).voicePipe(a);
  if(op==='studio'||!op&&process.stdin.isTTY)return (await import('./studio.ts')).studio();
  if(op==='compare')return console.log(JSON.stringify(await (await import('./model/index.ts')).modelComparison()));
  if(op==='lab')return console.log(JSON.stringify(await (await import('./lab/index.ts')).labQuery(a[0]==='cases'?{operation:'cases'}:{dataset:a[0],case:a[1],route:a[2]}),null,2));
  let q:object;
  switch(op??'list'){
    case 'rpc': {
      let raw=a[0];
      if(!raw){
        const chunks=[];let n=0;
        for await(const chunk of process.stdin){n+=chunk.length;if(n>262144)throw Error('Request too large.');chunks.push(chunk)}
        raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
      }
      const query=decode(raw);
      if(query.operation){
        if(a.length)throw Error('Use stdin for workspace requests.');
        console.log(JSON.stringify(await rpc(query)));return;
      }
      q=query;break;
    }
    case 'sync-status':{
      const input=diagnosticInput(a.join(' '));
      const profile=await invoke('project.list');
      if(!profile.capabilities?.includes('serviceRecovery.v1'))throw Error('A connected team profile is required.');
      const view=await invoke('sync.status',{contextId:profile.contextId,...input});
      console.log([view.heading,...view.lines].map(clean).join('\n'));
      return;
    }
    case 'sync': case 'synced': q={op};break;
    case 'list': q={op:'list',cwd:process.cwd()};break;
    case 'add': if(!a[0])throw new Error('Usage: add <folder> [name]');q={op,root:resolve(a[0]),name:a[1]};break;
    case 'get': q={op,id:a[0]};break;
    case 'resume': q={op,id:a[0],revision:Number(a[1]),next:a[2]};break;
    case 'evidence-policy':
      if(a[3]!=='on'&&a[3]!=='off')throw new Error('Usage: evidence-policy <id> <revision> <action> <on|off>');
      q={op,id:a[0],revision:Number(a[1]),action:a[2],enabled:a[3]==='on'};break;
    case 'observe': q={op,id:a[0],action:a[1]};break;
    case 'knowledge': q={op,id:a[0]};break;
    case 'approve':
      if(!a[4]||(a[4]!=='approve'&&a[4]!=='reject'))throw new Error('Usage: approve <id> <revision> <claim-id> <exact-version> <approve|reject> [note]');
      q={op,id:a[0],revision:Number(a[1]),claim:a[2],version:a[3],decision:a[4]==='approve'?'approved':'rejected',note:a[5]};break;
    case 'isolation': {
      const status=await call<{writeAgents:string;gate:{state:string;reason:string;recordedAt?:string}}>({op});
      console.log('Worker isolation gate: '+status.gate.state+(status.gate.recordedAt?' (recorded '+status.gate.recordedAt+')':'')+
        '\n'+status.gate.reason+'\nWrite-capable agents: '+status.writeAgents+'.');
      return;
    }
    case 'share': q={op,id:a[0],revision:Number(a[1]),name:a[2]};break;
    case 'link': if(!a[1])throw new Error('Usage: link <synced-id> <folder>');q={op,id:a[0],root:resolve(a[1])};break;
    case 'relink': if(!a[2])throw new Error('Usage: relink <id> <revision> <folder>');q={op,id:a[0],revision:Number(a[1]),root:resolve(a[2])};break;
    case 'archive':q={op,id:a[0],revision:Number(a[1])};break;
    default:throw new Error('Commands: studio, projects, lab, compare, share, list, add, get, resume, relink, archive, sync, sync-status, synced, link, evidence-policy, observe, knowledge, approve, isolation. Run without arguments for the studio.');
  }
  console.log(JSON.stringify(await call(q)));
}
main().catch(e=>{console.error(clean(e instanceof Error?e.message:String(e)));process.exitCode=1;});
