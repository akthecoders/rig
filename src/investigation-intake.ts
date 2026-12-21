import type {DatabaseSync} from 'node:sqlite';
import {decodeIntegerRecord,digest,id,only,stale,type Data} from './contracts.ts';
import {incidentInstant,millisecondsToNs} from './incident-time.ts';
import {baselineDisputes,projectSignal,signalSelection} from './incident-signals.ts';
import {snapshotEvidenceId} from './snapshot-evidence.ts';
import {investigateReports,type Observation,type Projection} from './investigation-timeline.ts';

type Receipt={
  eventKey:string;bodyHash:string;receivedAt:number;caseKey:string|null;
  fileId:string|null;transition:string|null;reportedAt:string|null;
};
type File={
  fileId:string;name:string;kind:string;revision:string;baseDigest:string;draftRevision:string;content:string|null;
};
const sha=/^[a-f0-9]{64}$/;
const intakeKinds=new Set(['pager','ticket','metrics','logs','release','ci','source','contract','test','directory','decision']);

function observation(r:Receipt,file:File):Observation{
  const {fileId,kind,content}=file;
  const {transition,reportedAt,receivedAt}=r;
  if(!transition||!reportedAt||!content||digest([fileId,1,content])!==file.baseDigest||
    file.name!=='Inbox/'+r.eventKey.slice(0,20)+'/1-'+kind+'.txt')stale();
  const {ns,text}=incidentInstant(reportedAt);
  if(text!==reportedAt)stale();
  if(kind==='pager'){
    if(!/^(?:incident\.(?:triggered|acknowledged|resolved)|alert\.(?:firing|resolved))$/.test(transition)||
      !content.includes(reportedAt)||!content.includes('reported '+transition.split('.')[1]))stale();
    return {fileId,receivedAt,reportedAt,time:ns,kind,reading:{transition}};
  }
  if(kind!=='metrics'&&kind!=='logs'&&kind!=='release'||transition!=='evidence.'+kind||
    r.bodyHash!==digest(['native-evidence-receipt.v1',r.caseKey,reportedAt,kind,[{kind,text:content}]]))stale();
  const reading=decodeIntegerRecord(content);
  if(reading.at!==reportedAt||reading.kind!==kind)stale();
  if(reading.version===2){
    if(typeof reading.selector!=='string'||!sha.test(reading.selector))stale();
  }else if(reading.version!==1||'selector' in reading)stale();
  if(kind==='release'){
    // The original deployment identifier never survives intake.
    only(reading,'version kind at deployment phase selector');
    if(typeof reading.deployment!=='string'||!/^[0-9a-f]{20}$/.test(reading.deployment)||
      !['started','completed','rolled_back'].includes(reading.phase))stale();
  }else{
    // Reapply the existing bounds and baseline rules to the stored signal.
    // Its native ID is absent and plays no part in the normalized projection.
    const {version,selector,...fields}=reading;
    if(projectSignal({...fields,id:fileId},incidentInstant,'','',selector).text!==content)stale();
  }
  return {fileId,receivedAt,reportedAt,time:ns,kind,reading};
}

function inventory(files:File[],receivedAt:number):Projection{
  const byKind=new Map<string,string[]>();
  for(const {kind,fileId} of files){
    const ids=byKind.get(kind)??[];
    ids.push(fileId);
    byKind.set(kind,ids);
  }
  const timeline=[...byKind].map(([kind,fileIds])=>({kind,receivedAt,fileIds,
    state:'received' as const,freshness:'unknown' as const,late:false,conflict:false,
    summary:kind+' · '+fileIds.length+' supplied. Event time unverified.'}));
  const pager=byKind.get('pager')!;
  const nextChecks=[{summary:'Verify the page time, affected service and current symptoms with the incident owner.',fileIds:pager}];
  const metrics=byKind.get('metrics');
  nextChecks.push({summary:metrics?'Check the metric units, window and baseline before comparing with the page.':
    'Request a timed service metric and a comparable earlier baseline.',fileIds:metrics??pager});
  const logs=byKind.get('logs');
  if(logs)nextChecks.push({summary:'Verify log timestamps and the affected service before comparing symptoms across sources.',fileIds:logs});
  const release=byKind.get('release');
  if(release)nextChecks.push({summary:'Check the deployment scope and timing against the symptoms. Timing alone cannot establish cause.',fileIds:release});
  return {status:'unknown',summary:'Private intake only. No provider event clock or live status is available.',
    changes:[{summary:'Received one incident with '+files.length+' original '+(files.length===1?'snapshot':'snapshots')+'. Private edits are excluded.',
      fileIds:files.map(f=>f.fileId)}],timeline,nextChecks};
}

// Rebuild from the exact intake transaction and subsequent occurrence-bound
// receipts. No poll, renewed lease, plan, model or persisted derived text.
export function incidentInvestigation(db:DatabaseSync,p:string,ctx:Data,asOf=Date.now()){
  return inspectIncident(db,p,ctx,asOf)?.view;
}

// Internal projections may need to group the verified readings by series.
// Only the view is part of work.get. Never expose the normalized readings
// or use an incomplete inventory to reconstruct earlier conclusions.
export function inspectIncident(db:DatabaseSync,p:string,ctx:Data,asOf:number){
  if(ctx.kind!=='incident'||ctx.projectId!==p||!Number.isSafeInteger(asOf)||asOf<0)return;
  const scope=[p,ctx.workItemId,ctx.taskId,ctx.sessionId,ctx.principalId];
  const receipts=db.prepare(`SELECT r.event_key AS eventKey,r.body_hash AS bodyHash,r.created AS receivedAt,
      o.case_key AS caseKey,o.file_id AS fileId,o.transition,o.reported_at AS reportedAt
    FROM incoming_receipts r
    JOIN sessions s USING(project_id,work_item_id,task_id,session_id)
    JOIN store_identity owner ON owner.principal_id=s.principal_id
    JOIN projects p ON p.id=r.project_id AND p.archived=0
    LEFT JOIN provider_incident_observations o USING(project_id,event_key)
    WHERE r.project_id=? AND r.work_item_id=? AND r.task_id=? AND r.session_id=? AND s.principal_id=?
    ORDER BY r.rowid LIMIT 129`).all(...scope) as Receipt[];
  if(!receipts.length)return;
  function result(value:Projection,identity:unknown,total:number,reports?:Observation[]){
    const basis=digest(['incident.investigation.v1',scope,identity,value]);
    return {view:{version:1 as const,basis,asOf,total,...value},reports};
  }
  try{
    // Count the original links independently. A lost source must not promote
    // an older transition, remove half a conflict or expose a partial history.
    const original=receipts[0];
    const native=original.caseKey!==null;
    if(receipts.length>128||!native&&receipts.length!==1||native&&!sha.test(original.caseKey!)||
      receipts.some(r=>r.caseKey!==original.caseKey||!sha.test(r.eventKey)||!sha.test(r.bodyHash)||
        !Number.isSafeInteger(r.receivedAt)||r.receivedAt<0))stale();
    const files=db.prepare(`SELECT i.file_id AS fileId,f.name,f.kind,CAST(f.revision AS TEXT) AS revision,
        f.base_digest AS baseDigest,CAST(COALESCE(d.revision,0) AS TEXT) AS draftRevision,
        CASE WHEN ? AND length(f.content)<=4096 THEN f.content END AS content
      FROM incoming_inputs i
      LEFT JOIN source_entries f ON f.project_id=i.project_id AND f.file_id=i.file_id AND f.principal_id=?
        AND f.generation=(SELECT generation FROM root_identity WHERE project_id=i.project_id)
      LEFT JOIN source_drafts d ON d.project_id=i.project_id AND d.file_id=i.file_id AND d.work_item_id=i.work_item_id
        AND d.task_id=i.task_id AND d.session_id=?
      WHERE i.project_id=? AND i.work_item_id=? AND i.task_id=? ORDER BY i.file_id LIMIT 129`)
      .all(Number(native),ctx.principalId,ctx.sessionId,p,ctx.workItemId,ctx.taskId) as File[];
    if(!files.length||files.length>(native?128:10)||native&&files.length!==receipts.length)stale();
    const byId=new Map(files.map(f=>[f.fileId,f]));
    const identity=files.map(file=>{
      if(!intakeKinds.has(file.kind)||file.revision!=='1'||!sha.test(file.baseDigest))stale();
      const link=ctx.resolveSource(snapshotEvidenceId(file,ctx.sessionId));
      if(!link||!ctx.sourceAllowed(link,true))stale();
      return [id(file.fileId),file.kind,file.baseDigest,link.grantRevision];
    });
    // The first diagnosis pins the full original inventory, including files
    // since removed from a generic intake. Never regroup by title or reference.
    const saved=db.prepare(`SELECT json_extract(body,'$.steps.diagnosis.files') AS files
      FROM engineering_journey_events WHERE project_id=? AND work_item_id=? AND task_id=? AND session_id=?
        AND principal_id=? AND revision=1 AND stage='diagnosis' AND action='diagnosis_prepared'`).get(...scope);
    const initial=saved?.files&&JSON.parse(String(saved.files));
    if(!Array.isArray(initial)||initial.length!==(native?1:files.length)||!initial.some(row=>row.kind==='pager')||
      new Set(initial.map(row=>row.fileId)).size!==initial.length||native&&initial[0].fileId!==original.fileId||
      !initial.every(row=>{
        const f=byId.get(row.fileId);
        return f&&f.kind===row.kind&&f.revision===row.revision&&f.baseDigest===row.baseDigest;
      }))stale();
    if(!native)return result(inventory(files,original.receivedAt),[receipts,identity],files.length);
    const reports=receipts.map(r=>{
      const file=r.fileId&&byId.get(r.fileId);
      if(!file)stale();
      return observation(r,file);
    });
    const selected=signalSelection(reports.map(r=>r.reading).reverse());
    for(const report of reports)if(report.kind!=='pager'&&!selected(report.reading))report.outsideSelection=true;
    const links=baselineDisputes(reports.filter(r=>!r.outsideSelection&&r.time<=millisecondsToNs(Math.min(r.receivedAt,asOf))));
    for(const report of reports)if(links.has(report.fileId))report.disputes=links.get(report.fileId);
    return result(investigateReports(reports,asOf),[receipts,identity],files.length,reports);
  }catch{
    return result({status:'unavailable',summary:'The original incident evidence could not be verified. Reopen the intake and check source access.',
      timeline:[],changes:[],nextChecks:[]},null,0);
  }
}
