import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {invoke} from '../../src/client.ts';
import type {Data} from '../../src/contracts.ts';
import {projectNames,repository,head,base,checks,type Build} from './build.ts';
import type {Check} from './organization.ts';

export function workspace(pass:Check){
  let contextId:string,projectId:string;
  const profile=(op:string,input:Data={})=>invoke(op,{contextId,...input});
  const call=(op:string,input:Data={})=>invoke(op,{contextId,...input},projectId);
  async function connect(root?:string){
    const list=await invoke('project.list');
    assert.ok(list.capabilities.includes('folder.v1'),'Build the native folder reader before this exercise.');
    contextId=list.contextId;
    if(root){
      assert.equal(list.projects.length,0);
      projectId=(await profile('project.add',{root,name:'Waymark'})).id;
    }else assert.equal(list.projects[0].id,projectId);
    assert.equal((await invoke('project.list')).pending.length,0);
  }
  // Only this fixture knows the synthetic board → private feed projection.
  const token=randomBytes(24).toString('hex');
  let pending:Data[]=[],requests=0;
  const feed=createServer((req,res)=>{
    if(req.url!=='/rig/v1/events'||req.method!=='GET'||req.headers.authorization!=='Bearer '+token)
      return res.writeHead(403).end();
    requests++;
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({version:1,events:pending}));
  });
  async function listen(){
    feed.listen(0,'127.0.0.1');await once(feed,'listening');
  }
  async function receive(events:Data[],expected:number){
    pending=events;
    const address=feed.address();assert.ok(address&&typeof address!=='string');
    const before=requests;
    await call('feed.start',{config:{url:'http://127.0.0.1:'+address.port+'/rig/v1/events',token,interval:5}});
    try{
      for(let i=0;i<120;i++){
        const s=await profile('feed.status');
        if(requests>before&&s.processed===expected&&s.running&&!s.lastError)return;
        await wait(25);
      }
      throw Error('Feed receipts did not converge.');
    }finally{await profile('feed.stop')}
  }
  async function task(reference:string){
    const matches=(await call('inbox.list')).items.filter((item:Data)=>item.reference===reference);
    assert.equal(matches.length,1);
    const {workItemId,taskId}=matches[0];
    const {incoming}=await call('work.get',{workItemId,taskId});
    const scope={workItemId,taskId,sessionId:incoming.sessionId};
    const [first]=(await call('goal.list',scope)).goals;
    const goal=await call('goal.get',{...scope,goalId:first.goalId});
    assert.ok(goal.budget.spentCalls>0);
    return scope;
  }
  const ids:string[]=[];
  async function scan(i:number,root:string,oid:string){
    const name=projectNames[i];
    if(!ids[i]){
      const preview=await call('context.preview',{kind:'repo',name});
      ids[i]=(await call('context.apply',{previewId:preview.previewId})).source.id;
    }
    const list=await call('context.list');
    const source=list.sources.find((r:Data)=>r.id===ids[i]);
    const request=await call('context.scanPreview',{sourceId:source.id,version:source.version,generation:list.generation,root});
    const files=request.files.filter((f:string)=>['package.json','README.md','retry.json','src/documents/model.ts'].includes(f));
    assert.equal(files.length,i===3?4:2);
    const saved=await call('context.scanApply',{previewId:request.previewId,files});
    assert.ok(saved.source.revision.startsWith(oid+':'));
    return saved;
  }
  async function map(roots:string[],oid:(i:number)=>string){
    for(const [i,root] of roots.entries())await scan(i,root,oid(i));
    const cached=await scan(3,roots[3],oid(3));
    assert.equal(cached.stats.parsed,0);
    const result=await call('graph.neighbors',{kind:'service'});
    const row=(i:number)=>result.nodes.find((n:Data)=>n.name===projectNames[i]);
    assert.ok(row(3)&&!row(3).evidence);
    const nodeId=row(3).id;
    assert.ok((await call('graph.detail',{nodeId})).node);
    for(const direction of ['incoming','outgoing']){
      const graph=await call('impact.preview',{direction,nodeId:direction==='incoming'?nodeId:row(0).id,depth:3,change:'Raise retry delay'});
      for(const hops of [1,2,3])assert.ok(graph.paths.some((p:Data)=>p.hops===hops&&
        p.service.name===projectNames[direction==='incoming'?3-hops:hops]&&p.classification==='potential impact'));
    }
    const question='cobalt envelope';
    const empty=await profile('research.open',{mode:'private',question});
    assert.equal(empty.status,'unknown');
    const found=await profile('research.widen',{turnId:empty.turnId});
    assert.equal(found.externalReads,0);
    assert.ok(found.results.some((r:Data)=>r.tier==='context'&&r.line===1&&r.excerpt.includes(question)&&r.revision.length>0));
    pass('Impact traced in both directions','Three service hops connected four repositories. Unchanged inputs required zero reparsing. A widened private lookup found the cited README line without external reads.');
    return {nodeId,generation:cached.generation};
  }
  async function design(scope:Data,before:string){
    const edit={...scope,expectedTaskRevision:'1'};
    const file=async(name:string,kind:string,text:string)=>(await call('file.import',{...scope,name,kind,text})).fileId;
    const fileId=await file('retry.json','source',before);
    const {baseDigest}=await call('file.open',{...scope,fileId});
    const criteria=[{type:'contains',query:'"delay": 2',sourceIds:[fileId]}];
    const opened=await call('goal.open',{...edit,outcome:'Identify the current retry delay before changing WM-31',criteria});
    const key={...scope,goalId:opened.goalId};
    const preview=await call('goal.preview',{...key,expectedRevision:opened.revision});
    const read=await call('goal.start',{...key,previewId:preview.previewId,expectedRevision:preview.revision});
    assert.equal(read.status,'verified');
    const report=await call('goal.report',{...key,expectedRevision:read.revision});
    const doc=await call('document.create',{...scope,expectedRevision:'0',previewId:report.previewId,previewDigest:report.previewDigest});
    const checkDoc=async(current:boolean)=>assert.equal((await call('document.get',{...scope,documentId:doc.documentId})).sourcesCurrent,current);
    await checkDoc(true);
    pass('Assignment investigated','A real polling round created WM-31 and an initial analysis. A separate reviewed goal verified the two-second baseline and saved a cited document.');
    const prepare=async(b:Build,revision:string)=>{
      await call('file.saveDraft',{...edit,fileId,baseDigest,expectedRevision:revision,text:b.text});
      const bundle=await call('delivery.prepare',{...edit,fileIds:[fileId],repository,base,head,
        plan:{summary:'Raise initial delay to three seconds',risks:['Longer recovery'],checks:[...checks]},
        critique:{findings:[],openQuestions:['Check the canary budget separately']},
        pr:{title:'WM-31 adjust the retry policy',body:'Increase the initial delay while retaining exponential backoff.',rollback:'Restore two seconds.'}});
      assert.equal(bundle.bundle.headDigest,b.snapshot);
      return bundle;
    };
    const evidence=async(label:string,kind:string,value:Data)=>file(label+'.json',kind,JSON.stringify(value));
    const ci=async(label:string,b:Build,baseline:Build)=>evidence(label,'ci',{schemaVersion:1,repository,base,head,
      baseDigest:baseline.snapshot,headDigest:b.snapshot,checks:checks.map(name=>({name,observedAt:b.observedAt,
        result:b.checks[name]?'passed':'failed',receipt:b.run+'-'+name}))});
    const policyFileId=await evidence('protection','decision',{schemaVersion:1,repository,base,requiredChecks:checks});
    const update=(d:Data,attachments:Data)=>call('delivery.update',{...edit,deliveryId:d.deliveryId,
      expectedRevision:d.revision,policyFileId,...attachments});
    const get=(d:Data)=>call('delivery.get',{...scope,deliveryId:d.deliveryId});
    return {fileId,prepare,ci,update,get,evidence,checkDoc};
  }
  return {connect,listen,receive,task,scan,map,design,call,close:()=>feed.close()};
}
