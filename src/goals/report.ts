import {identity} from '../checkout.ts';
import type {DatabaseSync} from 'node:sqlite';
import {expected,fail,stale,type Data} from '../contracts.ts';
import {sourceWorkspace} from '../source-files.ts';
import {snapshotEvidenceId} from '../snapshot-evidence.ts';
import {projectContext} from '../context/index.ts';

export function mappedLink(db:DatabaseSync,p:string,evidenceId:string,usable:boolean){
  if(!usable||!/^map_[a-f0-9]{64}$/.test(evidenceId))return;
  const row=db.prepare('SELECT principal_id FROM store_identity').get();
  const checkout=db.prepare('SELECT p.root,r.identity,r.generation FROM projects p JOIN root_identity r ON p.id=r.project_id WHERE p.id=? AND p.archived=0').get(p);
  if(!row||!checkout)return;
  try{if(identity(String(checkout.root))!==checkout.identity)return}catch{return}
  const generation=checkout.generation;
  const source=projectContext(db,p,String(row.principal_id)).read(evidenceId);
  if(!source)return;
  return {evidenceId,routeId:'map.v1',grantId:'map:'+p+':'+source.sourceId,grantRevision:String(generation),revision:source.revision};
}

// Regenerated inside the document transaction. Never persist a provider
// instruction, credential, navigation target or effect in a review receipt.
export function goalReport(db:DatabaseSync,p:string,ctx:Data,a:Data,goal:Data){
  expected(a.expectedRevision,goal.revision);
  if(goal.status==='cancelled')fail(409,'The goal was stopped.');
  const files=sourceWorkspace(db,p,ctx);
  const links=new Map<string,Data>();
  const blocks:Data[]=[];
  function paragraph(text:string){blocks.push({type:'paragraph',text})}
  function heading(text:string){blocks.push({type:'heading',level:2,text})}
  paragraph(goal.outcome);
  paragraph('Investigation revision '+goal.revision+' · '+goal.status+' · '+goal.reason);
  for(const [i,row] of goal.results.entries()){
    heading('Check '+(i+1)+' · '+row.status);
    paragraph(goal.criteria[i].query);
    paragraph(row.reason);
    for(const hit of row.evidence){
      const link=hit.sourceId.startsWith('map_')?mappedLink(db,p,hit.sourceId,true):
        ctx.resolveSource(snapshotEvidenceId(files.open(hit.sourceId),ctx.sessionId));
      if(!link||!ctx.sourceAllowed(link,true))stale();
      links.set(link.evidenceId,link);
      paragraph(hit.name+(hit.line?' · line '+hit.line:'')+' · '+hit.coverage+' · revision '+hit.revision);
      if(hit.excerpt)blocks.push({type:'code',text:hit.excerpt});
    }
  }
  heading('Next steps');
  if(!goal.nodes.length)paragraph(goal.status==='verified'?'Review the findings and agree on the next change.':goal.reason);
  for(const node of goal.nodes)paragraph('Check '+node.name+' · '+node.reason);
  return {title:('Investigation · '+goal.outcome.replace(/\s+/gu,' ')).slice(0,140).toWellFormed(),blocks,
    sources:[...links.values()],basis:goal.reviewToken};
}
