import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {documents,installDocuments} from '../src/documents.ts';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const quote='Retry server errors twice with exponential backoff.';
const source={evidenceId:'tracker',routeId:'direct',revision:'3',grantId:'local',grantRevision:'1'};
const proposal={title:'RFC-12',blocks:[{type:'paragraph',text:quote},{type:'retry',delay:2,mode:'exponential',budget:10}],sources:[source]};

function fixture(path=':memory:') {
  const db=new DatabaseSync(path);
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS tasks(project_id,work_item_id,task_id,PRIMARY KEY(project_id,work_item_id,task_id));
    CREATE TABLE IF NOT EXISTS sessions(project_id,work_item_id,task_id,session_id,principal_id TEXT NOT NULL DEFAULT 'user',PRIMARY KEY(project_id,work_item_id,task_id,session_id));
    INSERT OR IGNORE INTO tasks VALUES('p','w','t');
    INSERT OR IGNORE INTO sessions(project_id,work_item_id,task_id,session_id) VALUES('p','w','t','mac'),('p','w','t','terminal')`);
  installDocuments(db);
  installDocuments(db);
  const ctx:Record<string,any>={projectId:'p',workItemId:'w',taskId:'t',sessionId:'mac',principalId:'user',deviceId:'device',
    contextId:'ctx',sourceAllowed:()=>true,resolveSource:()=>source};
  function call(op:string,input:Record<string,any>={},custom:Record<string,any>={}) {
    db.exec('BEGIN IMMEDIATE');
    try{
      const result=documents(db,op,input,{...ctx,...custom});
      db.exec('COMMIT');
      return result;
    }catch(err){db.exec('ROLLBACK');throw err;}
  }
  function open(){
    const {documentId}=call('document.create',{previewId:'p',previewDigest:'digest',expectedRevision:'0'},{preview:proposal});
    const {blocks}=call('document.get',{documentId});
    const anchor={blockId:blocks[0].id,from:0,to:quote.length,quote};
    const {threadId}=call('thread.create',{documentId,expectedRevision:'1',expectedThreadRevision:'0',anchor,message:'How long?'});
    return {documentId,threadId};
  }
  function inspect(ids:Record<string,any>,user:Record<string,any>={}){
    const r=call('suggestion.get',ids,user);
    return {...ids,expectedRevision:r.revision,expectedThreadRevision:r.threadRevision,expectedSuggestionRevision:r.suggestionRevision,
      proposalDigest:r.proposalDigest,inspectionToken:r.inspectionToken,decision:'accept'};
  }
  return {db,call,ctx,open,inspect};
}

test('Relay restart, cross-session reply, inspection scope and a single winning change',()=>{
  const dir=mkdtempSync(join(tmpdir(),'rig-document-'));
  try{
    const path=join(dir,'private.sqlite');
    const first=fixture(path),ids=first.open(),documentId=ids.documentId;
    const start={...ids,expectedRevision:'1',expectedThreadRevision:'1'};
    const a={...ids,suggestionId:first.call('suggestion.prepare',start).suggestionId};
    const old=first.inspect(a);
    first.db.close();
    const {db,call,inspect}=fixture(path),term={sessionId:'terminal'};
    assert.throws(()=>call('suggestion.decide',old),{code:'STALE_REVISION'});
    const current=inspect(a);
    assert.throws(()=>call('suggestion.decide',current,term),{code:'STALE_REVISION'});
    assert.equal(call('thread.reply',{...start,message:'Include both waits.'},term).threadRevision,'2');
    assert.throws(()=>call('suggestion.decide',current),{code:'STALE_REVISION'});
    assert.equal(call('document.get',{documentId}).revision,'1');
    const b={...ids,suggestionId:call('suggestion.prepare',{...start,expectedThreadRevision:'2'}).suggestionId};
    const macAction=inspect(b),terminalAction=inspect(b,term);
    assert.throws(()=>call('suggestion.decide',{...macAction,proposalDigest:'edited'}),{code:'STALE_REVISION'});
    assert.throws(()=>call('suggestion.decide',macAction,{principalId:'stranger'}),{code:'NOT_AVAILABLE'});
    assert.throws(()=>call('suggestion.decide',macAction,{sourceAllowed:(_:unknown,current:boolean)=>!current}),{code:'STALE_EVIDENCE'});
    const changed=call('suggestion.decide',macAction);
    assert.equal(changed.revision,'2');
    assert.throws(()=>call('suggestion.decide',terminalAction,term),{code:'STALE_REVISION'});
    assert.equal(call('document.get',{documentId},term).digest,changed.digest);
    const t=call('thread.get',ids);
    assert.equal(t.threadRevision,'3');
    assert.equal(t.status,'open');
    assert.equal(t.originalAnchor.quote,quote);
    assert.match(t.anchor.quote,/6 seconds/);
    assert.equal(t.messages.length,2);
    assert.equal(call('document.history',{documentId}).history.length,2);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    db.close();
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('draft failure recovery, stale body conflict and independent document basis',()=>{
  const {db,call,open,inspect}=fixture();
  const ids=open(),doc={documentId:ids.documentId};
  const seed=call('document.get',doc);
  const base={...doc,title:'Test',blocks:seed.blocks,baseRevision:'1',expectedRevision:'0'};
  const selection={blockId:seed.blocks[0].id,from:0,to:3};
  const a=call('document.saveDraft',{...base,selection}),b=call('document.saveDraft',base);
  const suggestion=call('suggestion.prepare',{...ids,expectedRevision:'1',expectedThreadRevision:'1',replacement:'Try again.'});
  const decision=inspect({...ids,suggestionId:suggestion.suggestionId});
  assert.throws(()=>call('suggestion.decide',decision),{code:'DRAFT_PENDING'});
  assert.deepEqual(call('document.getDraft',{...doc,draftId:a.draftId}).selection,selection);
  assert.throws(()=>call('document.getDraft',{...doc,draftId:a.draftId},{sessionId:'terminal'}),{code:'NOT_AVAILABLE'});
  const save={...doc,draftId:a.draftId,draftRevision:'1',expectedRevision:'1'};
  call('document.save',save);
  assert.throws(()=>call('document.save',{...save,draftId:b.draftId}),{code:'STALE_REVISION'});
  assert.equal(call('document.get',doc).drafts.length,1);
  call('document.discardDraft',{...doc,draftId:b.draftId,expectedRevision:'1'});
  assert.equal(call('document.get',doc).drafts.length,0);
  assert.equal(call('suggestion.get',{...ids,suggestionId:suggestion.suggestionId}).state,'stale');
  db.close();
});

test('draft-only evidence survives reference removal and is fenced on revocation',()=>{
  const {db,call}=fixture();
  const {documentId}=call('document.create',{title:'Blank',expectedRevision:'0'});
  const base={documentId,title:'Test',baseRevision:'1',blocks:[]};
  const add={...base,expectedRevision:'0',evidenceIds:['tracker']};
  const denied={sourceAllowed:()=>false};
  assert.throws(()=>call('document.saveDraft',add,denied),{code:'NOT_AVAILABLE'});
  const {draftId}=call('document.saveDraft',add);
  call('document.saveDraft',{...base,draftId,expectedRevision:'1'});
  assert.throws(()=>call('document.getDraft',{documentId,draftId},denied),{code:'NOT_AVAILABLE'});
  assert.deepEqual(call('document.get',{documentId},denied).drafts,[]);
  assert.throws(()=>call('document.save',{documentId,expectedRevision:'1',draftId,draftRevision:'2'},denied),{code:'NOT_AVAILABLE'});
  assert.equal(call('document.get',{documentId}).revision,'1');
  db.close();
});

test('Unicode anchors, boundary insertions, movement, overlapping deletion, reattachment and resolution',()=>{
  const {db,call}=fixture();
  const para={type:'paragraph',text:'a😀e\u0301x'};
  const {documentId}=call('document.create',{previewId:'1',previewDigest:'1',expectedRevision:'0'},
    {preview:{...proposal,blocks:[para,para]}});
  const [first,b]=call('document.get',{documentId}).blocks;
  const anchor={blockId:b.id,from:1,to:4,quote:'😀e\u0301'};
  const input={documentId,expectedRevision:'1',expectedThreadRevision:'0',message:'Question',anchor};
  assert.throws(()=>call('thread.create',{...input,anchor:{...anchor,to:3,quote:'😀e'}}),{code:'INVALID_INPUT'});
  const {threadId}=call('thread.create',input),ids={documentId,threadId};
  function edit(n:string,s:string) {
    const {draftId}=call('document.saveDraft',{documentId,title:'New',baseRevision:n,expectedRevision:'0',blocks:[{...b,text:s},first]});
    call('document.save',{documentId,draftId,draftRevision:'1',expectedRevision:n});
    return call('thread.get',ids);
  }
  assert.equal(edit('1','a!😀e\u0301x').anchor.from,2);
  assert.equal(edit('2','a!😀e\u0301!x').anchor.to,5);
  assert.equal(edit('3','a!😀!x').attachment,'detached');
  assert.throws(()=>call('thread.reattach',{...ids,expectedRevision:'4',expectedThreadRevision:'4',anchor}),{code:'INVALID_INPUT'});
  call('thread.reattach',{...ids,expectedRevision:'4',expectedThreadRevision:'4',anchor:{...anchor,blockId:first.id},confirmed:true});
  call('thread.resolve',{...ids,expectedRevision:'4',expectedThreadRevision:'5'});
  call('thread.reopen',{...ids,expectedRevision:'4',expectedThreadRevision:'6'});
  assert.equal(call('thread.get',ids).status,'open');
  assert.equal(db.prepare('SELECT count(*) AS n FROM document_anchor_history').get()?.n,5);
  db.close();
});

test('invalid blocks, unknown fields and oversized data cannot replace an acknowledged draft',()=>{
  const {db,call}=fixture();
  const {documentId}=call('document.create',{title:'Test',expectedRevision:'0'});
  const base={documentId,title:'Draft',expectedRevision:'0',baseRevision:'1'};
  const {draftId}=call('document.saveDraft',{...base,blocks:[{type:'paragraph',text:'<b>Hello</b>'}]});
  for(const blocks of [[{type:'HTML'}],[{type:'paragraph',text:'test',style:'x'}],[{type:'paragraph',text:'\ud800'}],
    [{type:'retry',delay:3,budget:-1,mode:'fixed'}],Array(20).fill({type:'paragraph',text:'a'.repeat(8192)})]){
    assert.throws(()=>call('document.saveDraft',{...base,draftId,expectedRevision:'1',blocks}));
  }
  assert.equal(call('document.getDraft',{documentId,draftId}).blocks[0].text,'<b>Hello</b>');
  db.close();
});

test('a new paragraph receives a stable scalar selection on first save and stays private to its owner',()=>{
  const {db,call,open}=fixture();
  try{
    const {documentId}=open(),prior=call('document.get',{documentId});
    const index=prior.blocks.length,selection={blockIndex:index,from:1,to:2};
    const input={documentId,expectedRevision:'0',baseRevision:'1',title:prior.title,
      blocks:[...prior.blocks,{type:'paragraph',text:'A🚀'}],selection};
    for(const invalid of [{...selection,blockIndex:0},{...selection,blockIndex:index+1},{...selection,blockId:prior.blocks[0].id},{...selection,to:3}]){
      assert.throws(()=>call('document.saveDraft',{...input,selection:invalid}));
    }
    const saved=call('document.saveDraft',input);
    const restored=call('document.getDraft',{documentId,draftId:saved.draftId});
    assert.deepEqual(restored.selection,{blockId:saved.blocks[index].id,from:1,to:2});
    assert.equal(call('document.get',{documentId},{sessionId:'terminal'}).drafts.length,1);
    assert.throws(()=>call('document.get',{documentId},{principalId:'other'}),{code:'NOT_AVAILABLE'});
    db.exec("UPDATE sessions SET principal_id='other' WHERE session_id='mac'");
    assert.deepEqual(call('document.get',{documentId},{sessionId:'terminal'}).drafts,[]);
  }finally{db.close()}
});
