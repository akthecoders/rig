import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {decode,digest,id,missing,only,stale,type Data} from '../contracts.ts';
import {transaction} from '../workspace.ts';
import {mapAuthority,projectContext,withdrawTrackedProject} from './index.ts';
import {numberField} from './model.ts';
import {revisionComparisons} from './revisions.ts';
import {withTrackedRead,type TrackingGrant} from './tracked-read.ts';
export {repoTrackingSchema} from './tracking-schema.ts';

type Row={project_id:string;principal:string;source_id:string;grant_id:string;grant_json:string;signature:string|null;
  status:'watching'|'waiting';checked_at:number|null;due_at:number};
const interval=8000;
const coordinates='project_id=? AND principal=? AND source_id=?';

export function createRepoTracking(db:DatabaseSync,actor:string,eligible:(project:string)=>{checkoutGeneration:string}){
  let cursor='';
  const recent=new Map<string,{dbDue:number;due:number;checked:number;signature:string|null}>();
  function checked(row:Row,signature:string|null,now:number,dbDue=row.due_at){
    recent.delete(row.grant_id);
    if(recent.size>=2048)recent.delete(recent.keys().next().value!);
    recent.set(row.grant_id,{dbDue,due:now+interval,checked:now,signature});
  }
  function selection(p:string,principal:string,source:string,grantId:string,grant:TrackingGrant){
    return digest(['tracked-selection.v1',p,actor,principal,source,grantId,grant]);
  }
  function record(p:string,source:string,grant?:TrackingGrant){
    const principal=mapAuthority(db,p,actor);
    if(!grant){
      db.prepare('DELETE FROM adaptive_map_tracking WHERE '+coordinates).run(p,principal,source);
      return;
    }
    if(eligible(p).checkoutGeneration!==grant.checkoutGeneration)stale();
    const grantId=randomUUID(),selectionDigest=selection(p,principal,source,grantId,grant);
    db.prepare(`INSERT INTO adaptive_map_tracking(project_id,principal,source_id,owner,grant_id,grant_json,
      signature,checked_at,status,due_at) VALUES(?,?,?,?,?,?,NULL,?,'watching',?)
      ON CONFLICT(project_id,principal,source_id) DO UPDATE SET owner=excluded.owner,grant_id=excluded.grant_id,
        grant_json=excluded.grant_json,signature=NULL,checked_at=excluded.checked_at,status='watching',due_at=excluded.due_at`)
      .run(p,principal,source,actor,grantId,JSON.stringify({...grant,selectionDigest}),Date.now(),Date.now());
  }
  function describe(p:string,result:Data):Data{
    const rows=db.prepare(`SELECT source_id,grant_id,status,checked_at,due_at,
      CASE WHEN json_valid(grant_json) THEN json_array_length(grant_json,'$.paths') ELSE 0 END AS count
      FROM adaptive_map_tracking WHERE project_id=? AND principal=? AND owner=?`).all(p,mapAuthority(db,p,actor),actor);
    const policies=new Map(rows.map(row=>{
      const latest=recent.get(String(row.grant_id));
      return [row.source_id,{id:row.grant_id,status:row.status,fileCount:row.count,
        checkedAt:latest&&latest.dbDue===row.due_at?latest.checked:row.checked_at}];
    }));
    if(!rows.length)return result;
    const sources=result.sources.map((source:Data)=>{
      const tracking=policies.get(source.id);
      if(!tracking)return source;
      // A waiting check is a failed read. Only a successful observation can
      // renew the timestamp used to compare an unchanged checkout.
      const checkedAt=tracking.status==='watching'&&source.checkout&&typeof tracking.checkedAt==='number'?
        tracking.checkedAt:source.checkedAt;
      return {...source,checkedAt,tracking};
    });
    return {...result,sources,revisionComparisons:revisionComparisons(sources)};
  }
  function stop(p:string,a:Data){
    only(a,'sourceId generation version trackingId');
    eligible(p);
    const list=projectContext(db,p,actor).handle('context.list',{generation:numberField(a.generation,0,Number.MAX_SAFE_INTEGER)});
    const source=list.sources.find((s:Data)=>s.id===id(a.sourceId));
    if(!source)missing();
    if(numberField(a.version,1,Number.MAX_SAFE_INTEGER)!==source.version)stale();
    const removed=db.prepare('DELETE FROM adaptive_map_tracking WHERE '+coordinates+' AND grant_id=?')
      .run(p,mapAuthority(db,p,actor),source.id,id(a.trackingId));
    if(removed.changes!==1)stale();
    return {stopped:true,generation:list.generation};
  }
  function clear(p:string){
    const revoke=()=>{
      withdrawTrackedProject(db,p,actor);
      db.prepare('DELETE FROM adaptive_map_tracking WHERE project_id=? AND owner=?').run(p,actor);
    };
    if(db.isTransaction)revoke();else transaction(db,revoke);
  }
  function stillGranted(row:Row){
    return !!db.prepare('SELECT 1 FROM adaptive_map_tracking WHERE '+coordinates+
      ' AND owner=? AND grant_id=? AND due_at=? AND grant_json=? AND status=? AND signature IS ?')
      .get(row.project_id,row.principal,row.source_id,actor,row.grant_id,row.due_at,row.grant_json,row.status,row.signature);
  }
  function reviewed(row:Row){
    const {project_id:p,principal,source_id:source,grant_id:grantId}=row;
    const stored=decode(row.grant_json);
    only(stored,'version root rootIdentity checkoutGeneration instance paths gaps selectionDigest');
    const {selectionDigest,...fields}=stored;
    const grant=fields as TrackingGrant;
    if(grant.version!==1||!Array.isArray(grant.paths)||!grant.paths.length||grant.paths.length>150||
      grant.paths.some(path=>typeof path!=='string')||!Array.isArray(grant.gaps)||grant.gaps.some(gap=>typeof gap!=='string')||
      !db.prepare('SELECT 1 FROM adaptive_map_roots WHERE '+coordinates+' AND identity=?').get(p,principal,source,grant.rootIdentity))stale();
    const expected=selection(p,principal,source,grantId,grant);
    if(selectionDigest!==undefined){
      if(selectionDigest!==expected)stale();
      return grant;
    }
    // Older grants have no commitment. Recover one only from an intact,
    // independently retained selection, before reading any checkout path.
    const paths=db.prepare('SELECT path FROM adaptive_map_files WHERE '+coordinates).all(p,principal,source).map(f=>String(f.path)).sort();
    if(row.status!=='watching'||digest(paths)!==digest(grant.paths))stale();
    const updated=JSON.stringify({...grant,selectionDigest:expected});
    if(db.prepare('UPDATE adaptive_map_tracking SET grant_json=? WHERE grant_id=? AND owner=? AND grant_json=?')
      .run(updated,grantId,actor,row.grant_json).changes!==1)stale();
    row.grant_json=updated;
    return grant;
  }
  function tick(){
    if(db.isTransaction)return;
    // One bounded selection per turn. Bookkeeping for healthy observations
    // stays in memory so a poll cannot invalidate an unrelated spoken review.
    // A wall-clock rollback must not leave an obsolete snapshot waiting
    // indefinitely for a deadline that was at most one interval away.
    const now=Date.now();
    const page=(after:string)=>db.prepare(`SELECT grant_id,due_at FROM adaptive_map_tracking WHERE owner=? AND grant_id>?
      AND (due_at<=? OR due_at>?) ORDER BY grant_id LIMIT 32`).all(actor,after,now,now+interval);
    let candidates=page(cursor);
    if(!candidates.length&&cursor){cursor='';candidates=page('')}
    const selection=candidates.find(candidate=>{
      cursor=String(candidate.grant_id);
      const last=recent.get(cursor);
      return !last||last.dbDue!==candidate.due_at||last.checked>now||last.due<=now;
    });
    if(!selection)return;
    const row=db.prepare('SELECT * FROM adaptive_map_tracking WHERE owner=? AND grant_id=?').get(actor,selection.grant_id) as Row|undefined;
    if(!row)return;
    const p=row.project_id;
    let grant:TrackingGrant;
    const access=()=>{
      try{return eligible(p).checkoutGeneration===grant.checkoutGeneration&&mapAuthority(db,p,actor)===row.principal}
      catch{return false}
    };
    let authorized=false;
    let expectedVersion:number|undefined;
    try{
      grant=reviewed(row);
      authorized=access();
      if(!authorized)stale();
      const map=projectContext(db,p,actor);
      const listing=map.handle('context.list',{});
      const source=listing.sources.find((s:Data)=>s.id===row.source_id);
      if(!source||source.expiresAt!==null&&source.expiresAt<=Date.now()){authorized=false;stale()}
      expectedVersion=source.version;
      if(source.kind!=='repo'||(source.checkout?.instance??source.checkoutFence)!==grant.instance)stale();
      const input={sourceId:source.id,version:source.version,generation:listing.generation};
      const last=recent.get(row.grant_id);
      const signature=row.status==='waiting'?null:last&&last.dbDue===row.due_at?last.signature:row.signature;
      const observation=withTrackedRead(p,actor,grant,signature,sample=>transaction(db,()=>{
        if(!stillGranted(row))stale();
        if(!access()){authorized=false;stale()}
        if(source.expiresAt!==null&&source.expiresAt<=Date.now()){authorized=false;stale()}
        // refreshLocal rechecks both versions before touching the source.
        // Another source may legitimately have moved the graph during our read.
        // Only this source's own version and admission must still match.
        const now=map.handle('context.list',{});
        if(now.sources.find((s:Data)=>s.id===source.id)?.version!==expectedVersion)stale();
        input.generation=now.generation;
        const result=sample.files?map.refreshLocal({...input,revision:sample.revision,files:sample.files,gaps:grant.gaps},sample.checkout,false):undefined;
        sample.recheck();
        const time=Date.now(),changed=row.status!=='watching'||result&&result.source.version!==source.version;
        if(changed)db.prepare("UPDATE adaptive_map_tracking SET signature=?,checked_at=?,status='watching',due_at=? WHERE grant_id=?")
          .run(sample.signature,time,time+interval,row.grant_id);
        return {signature:sample.signature,time,dbDue:changed?time+interval:row.due_at};
      }));
      checked(row,observation.signature,observation.time,observation.dbDue);
    }catch{
      transaction(db,()=>{
        if(!stillGranted(row))return;
        // Never invalidate a newer selection or a different authority epoch.
        authorized=authorized&&access();
        if(authorized&&expectedVersion!==undefined){
          const map=projectContext(db,p,actor);
          if(map.handle('context.list',{}).sources.find((s:Data)=>s.id===row.source_id)?.version!==expectedVersion)return;
        }
        if(!authorized||row.status!=='waiting')withdrawTrackedProject(db,p,actor,row.grant_id);
        if(!authorized)db.prepare('DELETE FROM adaptive_map_tracking WHERE grant_id=?').run(row.grant_id);
        else{
          const time=Date.now(),dbDue=row.status==='waiting'?row.due_at:time+interval;
          if(row.status!=='waiting')db.prepare("UPDATE adaptive_map_tracking SET signature=NULL,checked_at=?,status='waiting',due_at=? WHERE grant_id=?")
            .run(time,dbDue,row.grant_id);
          checked(row,null,time,dbDue);
        }
      });
    }
  }
  const timer=setInterval(()=>{
    try{tick()}catch{/* A busy or closing store can be retried on the next turn. */}
  },1000).unref();
  return {record,describe,stop,clear,tick,close(){clearInterval(timer)}};
}
