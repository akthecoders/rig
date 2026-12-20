import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test,type TestContext} from 'node:test';
import {newRegistry} from '../src/registry.ts';
import {createWork,work,upgrade,workList} from '../src/workspace.ts';
import {documents} from '../src/documents.ts';
import {sources} from '../src/assistant.ts';
import {briefing} from '../src/briefing.ts';
import type {Data} from '../src/contracts.ts';

const privateText='SENTINEL-private';
function fixture(t:TestContext){
  const registry=newRegistry(':memory:'),db=registry.db;
  t.after(()=>registry.close());
  const owner=upgrade(db),actor=owner.principalId!;
  function project(name:string){
    const p=randomUUID();
    db.prepare('INSERT INTO projects(id,name,root) VALUES(?,?,?)').run(p,name,'/fictional/'+p);
    db.prepare("INSERT INTO lab_projects VALUES(?,'direct',1,1,'feature')").run(p);
    return p;
  }
  function task(p:string,label:string,kind='feature'){
    const {workItemId}=createWork(db,p,label,kind,label);
    const {taskId}=work(db,'task.create',p,{workItemId,expectedRevision:'1',objective:label,target:'fixture'},actor);
    const open=(principal=actor)=>work(db,'session.open',p,{workItemId,taskId},principal).sessionId;
    const sessionId=open();
    const ctx={...owner,projectId:p,workItemId,taskId,sessionId,...sources(db,p)};
    const call=(op:string,fields:Data={})=>work(db,op,p,{workItemId,taskId,sessionId,...fields},actor);
    const doc=(op:string,fields:Data,extra:Data={})=>documents(db,op,fields,{...ctx,...extra});
    function paper(evidenceId?:string){
      const preview={title:privateText,blocks:[{type:'paragraph',text:privateText}],
        sources:evidenceId?[ctx.resolveSource(evidenceId)]:[]};
      const {documentId}=doc('document.create',{previewId:'preview',previewDigest:'digest',expectedRevision:'0'},{preview});
      const blockId=doc('document.get',{documentId}).blocks[0].id;
      function review(){
        const anchor={quote:privateText,blockId,from:0,to:privateText.length};
        const {threadId}=doc('thread.create',{documentId,expectedRevision:'1',expectedThreadRevision:'0',
          message:privateText,anchor});
        return {documentId,threadId,expectedRevision:'1',expectedThreadRevision:'1'};
      }
      function edit(evidenceIds:string[]=[]){
        return doc('document.saveDraft',{documentId,title:privateText,blocks:[],evidenceIds,
          baseRevision:'1',expectedRevision:'0'});
      }
      return {documentId,edit,review};
    }
    return {taskId,open,doc,paper,call};
  }
  const brief=(p?:string)=>briefing(db,p,workList(db,p));
  const reasons=(p?:string)=>brief(p).items.map(i=>i.reason);
  return {db,project,task,brief,reasons};
}

test('Conflict, stale or pending review and visible drafts outrank an incident. Reading changes nothing',t=>{
  const {db,project,task,brief,reasons}=fixture(t);
  const p=project('Relay');
  task(p,'INC-42','incident');
  const feature=task(p,'DEV-284');
  const paper=feature.paper();
  paper.edit();
  assert.deepEqual(reasons(),['Document draft','Incident']);
  const thread=paper.review();
  assert.deepEqual(reasons(),['Open discussion','Incident']);
  feature.doc('suggestion.prepare',{...thread,replacement:'replacement'});
  assert.deepEqual(reasons(),['Suggestion awaiting review','Incident']);
  feature.doc('thread.reply',{...thread,message:privateText});
  assert.deepEqual(reasons(),['Stale review','Incident']);
  const saveDraft={baseRevision:'0',expectedRevision:'0',patch:{nextStep:privateText}};
  const loser=feature.call('work.saveDraft',saveDraft);
  const sessionId=feature.open();
  const winner=feature.call('work.saveDraft',{...saveDraft,sessionId});
  feature.call('work.save',{sessionId,draftId:winner.draftId,draftRevision:'1',expectedRevision:'0'});
  assert.deepEqual(reasons(),['Checkpoint conflict','Incident']);
  assert.equal(brief().items[0]!.draftCount,1);
  feature.call('work.discardDraft',{draftId:loser.draftId,draftRevision:'1'});
  feature.doc('thread.resolve',{...thread,expectedThreadRevision:'2'});
  db.exec('PRAGMA query_only=1');
  const rows=workList(db);
  assert.deepEqual(reasons(),['Document draft','Incident']);
  assert.deepEqual(briefing(db,undefined,[...rows,...rows].reverse()),brief());
  assert.doesNotMatch(JSON.stringify(brief()),/SENTINEL/);
});

test('Grant loss hides review, draft-only and workflow dependencies without hiding local work',t=>{
  const {db,project,task,brief,reasons}=fixture(t);
  const p=project('Relay'),first=task(p,'DEV-1'),second=task(p,'DEV-2'),third=task(p,'DEV-3');
  task(p,'DEV-4').paper().edit();
  const before=brief();
  db.prepare("INSERT INTO lab_evidence VALUES(?,'ref','direct','DEV-1','1',1,'{}',1)").run(p);
  const protectedPaper=first.paper('ref');
  const thread=protectedPaper.review();
  first.doc('suggestion.prepare',{...thread,replacement:'replacement'});
  second.paper().edit(['ref']);
  const s=sources(db,p).resolveSource('ref');
  db.prepare("INSERT INTO flow_draft VALUES(?,?,?,?,?,'retry',1,?,?,'open',1)").run(
    p,workList(db,p).find(i=>i.taskId===third.taskId)!.workItemId,third.taskId,third.open(),
    randomUUID(),JSON.stringify({text:privateText}),JSON.stringify([s]));
  assert.deepEqual(reasons(),['Suggestion awaiting review','Document draft','Document draft','Unfinished workflow']);
  db.prepare("INSERT INTO lab_evidence VALUES(?,'newer','direct','DEV-1','2',1,'{}',2)").run(p);
  assert.equal(reasons()[0],'Stale review');
  assert.doesNotMatch(JSON.stringify(brief()),/SENTINEL|"ref"|newer|replacement/);
  db.prepare('UPDATE lab_projects SET enabled=0,grant_revision=2 WHERE project_id=?').run(p);
  assert.deepEqual(brief(),before);
  db.prepare('UPDATE lab_projects SET enabled=1,grant_revision=3 WHERE project_id=?').run(p);
  assert.deepEqual(brief(),before);
});

test('Cross-project results honor filters and private ownership before the five task limit',t=>{
  const {db,project,task,brief}=fixture(t);
  const p=project('First'),q=project('Second');
  const local=task(p,'DEV-1');
  task(q,'INC-42','incident');
  const original=brief(p);
  const other=randomUUID();
  const {documentId}=local.paper();
  local.doc('document.saveDraft',{documentId,title:privateText,blocks:[],baseRevision:'1',expectedRevision:'0'},
    {sessionId:local.open(other)});
  assert.deepEqual(briefing(db,p,workList(db)),original);
  for(let i=0;i<6;i++)task(q,'TASK-'+i);
  const rows=workList(db);
  assert.equal(brief().items.length,5);
  assert.equal(brief().items[0]!.projectId,q);
  assert.match(brief().summary,/5 of 8/);
  assert.deepEqual(briefing(db,undefined,rows.toReversed()),brief());
  db.prepare('UPDATE projects SET archived=1 WHERE id=?').run(q);
  assert.deepEqual(briefing(db,undefined,rows),original);
});

