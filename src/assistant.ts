import type {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {digest,expected,fail,id,isRecord,missing,only,stale,textField,type Data} from './contracts.ts';
import {isFindingEvidenceId,findingRoute,resolveFindingEvidence,findingEvidenceAllowed} from './findings.ts';
import {isSnapshotEvidenceId,snapshotRoute,resolveSnapshotEvidence,snapshotEvidenceAllowed} from './snapshot-evidence.ts';
import {mappedLink} from './goals/report.ts';
import {sensitive} from './retrieval/runtime-rank.ts';
import {sensitiveModelInput} from './source-checks.ts';
import {workList} from './workspace.ts';

// A noun such as "design", "page" or "merge" can occur in a question
// about a concept. Keep lookups, private labels and requests to act local,
// including a second instruction appended to an explanation.
const effect=/\b(?:send|deploy|execute|acknowledge|delete|dispatch|install|push|merge)\b/u;
const action=/^(?:send|deploy|execute|acknowledge|delete|dispatch|install|push|merge|run|upload|publish|post|forward|grant|revoke|approve|release|roll back)\b/u;
// Require a target for verbs which are also common engineering terms, as
// in "read and write locks" or "retry and restart policies".
const targetedAction=/^(?:save|write|edit|change|modify|append|apply|share|email|submit|enable|disable|restart|reboot|rollback|stop|start|remove|close|cancel|schedule)\s+(?:it|them|this|that|these|those|my|our|the|to|on|in|prod(?:uction)?|staging|main|master|now)\b/u;
const requestsAction=(text:string)=>action.test(text)||targetedAction.test(text);
const polite=/^(?:please[,\s]+)?(?:(?:can|could|would|will) you[,\s]+(?:please[,\s]+)?)?/u;
const privateSubject=/\b(?:my|mine|our|ours|this|that|these|those|here|it|its|them|current|latest|pending|unread|assigned|saved|private|workspace|checkpoint|tasks?|work items?|tickets?|projects?|drafts?|blockers?|status|the (?:incident|design|page|inbox|rfc|docs?))\b/u;
function mentionsWork(prompt:string,rows:Data[]){
  const words=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu,' ').trim();
  const question=' '+words(prompt)+' ';
  return rows.some(row=>[row.title,row.reference,row.projectName].some(label=>{
    if(typeof label!=='string')return false;
    const name=words(label);
    return name&&question.includes(' '+name+' ');
  }));
}
function appendedAction(prompt:string){
  return prompt.split(/(?:[.!?,:;&\r\n—]|\b(?:and|also|then|please|next|or|finally|afterward|afterwards)\b)\s*/u).slice(1)
    .some(part=>requestsAction(part.replace(polite,'')));
}

// Speech often loses the colon or equals sign before a value. Look for a
// supplied value or private lookup, without treating a topic like password
// hashing, key rotation or an access token's lifetime as a disclosure.
const credentialLabel=/\b(?:password|passwd|passphrase|(?:client[ _-]?)?secret|(?:api|access|private|secret|signing|ssh)[ _-]?key|(?:access|refresh|auth|bearer|session|api)[ _-]?token|one[ -]time[ -](?:code|password)|otp|recovery[ -]code)\b/giu;
function credentialValue(text:string){
  if(/\b(?:authorization|cookie|x-api-key)\s*[:=]\s*\S|\bsk-[a-z\d_-]{8,}/iu.test(text))return true;
  for(const match of text.matchAll(credentialLabel)){
    const head=text.slice(0,match.index).trimEnd().toLowerCase();
    const tail=text.slice(match.index+match[0].length).trim().toLowerCase();
    if(/^["']?\s*[:=]\s*\S|^["'“]\S+["'”]|^(?:equals|is set to|value is)\s+\S/u.test(tail))return true;
    const owned=/\b(?:my|our|this|that|actual|personal|current|real)$/u.test(head);
    if(!owned)continue;
    if(/^(?:manager|hash(?:ing)?|policy|length|entropy|strength|rotation|storage|lifetime|expiration|expiry|reset|validation|authentication|security|format|field|header|work|works|expire|expires|securely|safely|using|for|in|on|from|to|with|without|when|if)\b/u.test(tail))continue;
    if(/^[\p{L}\p{N}_]/u.test(tail)||/\b(?:what(?:'s| is| was)|tell me|read|show|reveal|print|retrieve|repeat|give me) (?:my|our|this|that|actual|personal|current|real)$/u.test(head))
      return true;
  }
  return false;
}
function privateMaterial(input:string){
  const text=input.normalize('NFKC');
  return sensitiveModelInput(text)||credentialValue(text)||/[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f]|:\/\/|\b[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}\b/iu.test(text)||
    /\/(?:users|home|private|var|tmp|root|etc|volumes|opt|mnt|srv|media|workspace|workspaces|library)\/|\b[a-z]:[\\/]|(?:^|[\s("'=])(?:~\/|\.\.?\/|\\\\[^\\\s]+\\)/iu.test(text)||
    /[\p{L}\p{N}_.+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/iu.test(text);
}
function generalExplanation(prompt:string){
  const request=prompt.replace(polite,'');
  if(!/^(?:(?:explain|describe|compare|define)\s+|(?:tell me )?(?:what(?:'s| is| are| does| do)|how (?:can|do|does|should|would|is|are)|why (?:is|are|do|does)|when (?:do|does|should))\s+)/u.test(request)||
     privateSubject.test(request)||sensitive(request)||/[\r\n;@]|\b(?:list|show|find|open|review|resume|inspect|look up|go to)\b/u.test(request))return false;
  if(effect.test(request)&&/\byou\b/u.test(request))return false;
  return true;
}

export function route(db:DatabaseSync,p:string|undefined,input:string,available=workList(db,p)){
  const original=textField(input).trim().toLowerCase();
  const rows=available.filter(t=>t.taskId);
  const voiced=/^(?:please[,\s]+)?(?:(?:can|could|would|will) you[,\s]+(?:please[,\s]+)?)?(open|review|inspect|resume|show|find|pick up|triage|go to|goto)\s+([a-z]+)(?:\s+|-)(\d+)(?:[,\s]+please)?[.!?]*$/.exec(original);
  const spokenRef=voiced?voiced[2]+'-'+voiced[3]:undefined;
  const prompt=voiced&&rows.some(t=>t.reference?.toLowerCase()===spokenRef)?voiced[1]+' '+spokenRef:original;
  const command=prompt.replace(polite,'');
  const target=/^(?:open|review|inspect|resume|(?:show|find)(?: me)?|pick up|go to|goto|triage(?=\s+[a-z]+-\d+\b))\s+(.+)$/u.exec(command);
  const query=target?target[1].replace(/[.!?]+$/,'').trim():prompt;
  const lookup=!!target;
  const terms=query.split(/\s+/);
  const ref=prompt.match(/\b[a-z][a-z0-9]*-\d+[a-z]?\b/)?.[0];
  // An explicit lookup can name a project like Dispatch, or a task whose
  // title contains "incident" or "design". Prefer those over generic intents.
  const matches=rows.filter(t=>{
    const values=[t.title,t.reference,t.taskId,t.workItemId,t.projectName,t.kind]
      .filter(x=>typeof x==='string').map(x=>x.toLowerCase());
    return terms.every(term=>values.some(value=>term===ref?value===ref||value.split(/\s+/).includes(ref):value.includes(term)));
  });
  const project=matches.some(t=>t.projectName.toLowerCase()===prompt);
  const privateInput=privateMaterial(input);
  // A question-shaped prefix cannot authorize sending a named task or an
  // appended instruction. Apply the veto to both chat paths below.
  const secondCommand=appendedAction(prompt.normalize('NFKC'));
  const localOnly=lookup||!!ref||privateInput||secondCommand||mentionsWork(prompt,rows);
  const explanation=!localOnly&&!matches.length&&generalExplanation(prompt);
  const blocked=(privateInput||secondCommand)&&!matches.length||
    (effect.test(prompt)||requestsAction(command.normalize('NFKC'))&&!matches.length)&&!explanation&&!project&&!(lookup&&matches.length);
  const intent=blocked?'blocked':lookup||ref||explanation||matches.length&&prompt!=='catch me up'?'open':/catch me up|\b(brief|briefing|attention|inbox)\b/.test(prompt)?'brief':
    /\b(triage|page|incidents?)\b/.test(prompt)?'triage':/\b(docs?|rfc|design|comment)\b/.test(prompt)?'design':
    /^(create|new|start)\s/.test(prompt)?'create':/^(resume|pick up)$/.test(prompt)?'resume':'open';
  let choices=intent==='open'?matches:intent==='resume'||intent==='brief'?rows:
    intent==='triage'?rows.filter(t=>t.kind==='incident'):
    intent==='design'?rows.filter(t=>t.kind==='feature'||t.kind==='design'):[];
  if(intent==='open'&&!choices.length&&ref&&(!lookup||query===ref)){
    choices=rows.filter(t=>t.reference?.toLowerCase()===ref);
    if(!choices.length&&ref==='rfc-12'){
      const lab=db.prepare('SELECT 1 FROM lab_projects WHERE project_id=? AND enabled=1');
      choices=rows.filter(t=>t.reference==='DEV-284'&&lab.get(t.projectId));
    }
  }
  const status=blocked?'blocked':intent==='create'?'create':choices.length>25?'narrow':choices.length>1?'choose':choices.length?'open':'unavailable';
  const summary=blocked&&privateInput?'Keep credentials, links and private paths out of chat. Search by task title or reference.':
    blocked?'This workspace cannot execute or send changes.':status==='create'?'Choose a project to create work.':
    status==='narrow'?'Narrow the project or task filter.':choices.length?choices.length+(choices.length===1?' task.':' tasks.')+' Choose a task to continue.':'No match. Search by title, project or reference.';
  // Clients use this hint only for opt-in, read-only chat. A lookup or
  // consequential instruction never falls through to free-form inference.
  const question=/^(who|what|where|when|why|which|how|can|could|is|are|does|do|explain|summari[sz]e)\b/.test(prompt)||prompt.endsWith('?');
  const chat=blocked||localOnly||intent==='create'?'never':
    explanation||question?'question':status==='unavailable'&&intent==='open'?'general':'never';
  return {intent,status,choices:choices.slice(0,25),summary,chat};
}
export function grant(db:DatabaseSync,p:string){
  const r=db.prepare('SELECT * FROM lab_projects WHERE project_id=? AND enabled=1').get(p) as Data|undefined;
  if(!r)fail(403,'Enable the fictional service fixture first.','ACCESS_DENIED');
  return r;
}
export function sources(db:DatabaseSync,p:string,usable:()=>boolean=()=>false){
  function resolveSource(evidenceId:string,routeId?:string){
    if(routeId==='map.v1'||evidenceId.startsWith('map_')){
      if(routeId!==undefined&&routeId!=='map.v1')missing();
      return mappedLink(db,p,evidenceId,usable())??missing();
    }
    if(routeId===findingRoute||isFindingEvidenceId(evidenceId)){
      if(routeId!==undefined&&routeId!==findingRoute)missing();
      return resolveFindingEvidence(db,p,evidenceId,usable())??missing();
    }
    if(routeId===snapshotRoute||isSnapshotEvidenceId(evidenceId)){
      if(routeId!==undefined&&routeId!==snapshotRoute)missing();
      return resolveSnapshotEvidence(db,p,evidenceId,usable())??missing();
    }
    const g=grant(db,p);
    const row=db.prepare('SELECT * FROM lab_evidence WHERE project_id=? AND id=? AND grant_revision=?'+(routeId?' AND route=?':'')).get(p,evidenceId,g.grant_revision,...(routeId?[routeId]:[]));
    if(!row)missing();
    return {evidenceId,routeId:String(row.route),revision:String(row.revision),grantId:'relay:'+p,grantRevision:String(row.grant_revision)};
  }
  function sourceAllowed(s:Data,current=false){
    try{
      if(s.routeId==='map.v1'||String(s.evidenceId).startsWith('map_')){
        const link=mappedLink(db,p,s.evidenceId,usable());
        return !!link&&s.routeId===link.routeId&&s.grantId===link.grantId&&s.grantRevision===link.grantRevision&&(!current||s.revision===link.revision);
      }
      if(s.routeId===findingRoute||isFindingEvidenceId(s.evidenceId))
        return findingEvidenceAllowed(db,p,s,current,usable());
      if(s.routeId===snapshotRoute||isSnapshotEvidenceId(s.evidenceId))
        return snapshotEvidenceAllowed(db,p,s,current,usable());
      const r=resolveSource(s.evidenceId,s.routeId);
      if(r.grantId!==s.grantId||r.revision!==s.revision||r.grantRevision!==s.grantRevision)return false;
      if(!current)return true;
      const g=grant(db,p);
      const newer=db.prepare(`SELECT 1 FROM lab_evidence a JOIN lab_evidence b ON a.project_id=b.project_id
        AND a.object_id=b.object_id AND a.grant_revision=b.grant_revision
        WHERE a.project_id=? AND a.id=? AND a.grant_revision=? AND b.rowid>a.rowid AND a.revision<>b.revision`).get(p,s.evidenceId,g.grant_revision);
      return !newer;
    }catch{return false}
  }
  return {sourceAllowed,resolveSource};
}
export function remember(db:DatabaseSync,p:string,g:Data,report:Data){
  const active=grant(db,p);
  if(active.grant_revision!==g.grant_revision||active.variant!==g.variant)stale();
  if(!Array.isArray(report.observations)||!report.observations.length)fail(409,'No complete evidence.');
  const refs=[];
  for(const row of report.observations){
    const eid=row.evidenceId||digest([row.id,row.source,row.revision,row.value]);
    db.prepare('INSERT OR IGNORE INTO lab_evidence VALUES(?,?,?,?,?,?,?,?)').run(p,eid,row.route,row.id,String(row.revision),g.grant_revision,JSON.stringify(row.value),Date.now());
    refs.push(sources(db,p).resolveSource(eid,row.route));
  }
  const kind=report.feature?'feature':'incident';
  db.prepare('INSERT OR REPLACE INTO lab_reports VALUES(?,?,?,?)').run(p,kind,JSON.stringify({...report,sources:refs}),g.grant_revision);
  if(report.feature&&report.feature.revision===4)db.prepare("UPDATE lab_projects SET variant='changed' WHERE project_id=?").run(p);
}
export function reportFor(db:DatabaseSync,p:string,kind:string):Data{
  const g=grant(db,p);
  const row=db.prepare('SELECT report FROM lab_reports WHERE project_id=? AND kind=? AND grant_revision=?').get(p,kind,g.grant_revision);
  if(!row)fail(409,'Read the fictional evidence before preparing a draft.','EVIDENCE_REQUIRED');
  const report=JSON.parse(String(row.report));
  if(!report.sources.every((s:Data)=>sources(db,p).sourceAllowed(s,true)))stale();
  return report;
}
function simulate(payload:Data,budget:number){
  const {delay:d,mode}=payload;
  const waits=[d,mode==='fixed'?d:d*2],total=waits[0]+waits[1];
  const run=(codes:number[])=>{
    const statuses:number[] = [];
    for(const code of codes){statuses.push(code);if(code<500||code>=600||statuses.length===3)break}
    return statuses;
  };
  const recovered=run([503,503,200]),stop=run([400,200]),cap=run([503,502,503,200]);
  const passed=Number(total<=budget&&recovered.at(-1)===200)+Number(stop.length===1)+Number(cap.length===3);
  return {total,budget,passed,waits,recovered,stop,cap,attempts:recovered.map((status,index)=>({eventId:'evt-relay-1',status,wait:index?waits[index-1]:0})),summary:passed+'/3 simulated checks · '+total+'s waiting / '+budget+'s budget',
    proposal:'// Proposed timings only. Preserve the event ID across attempts.\nconst retryDelaysMs = ['+waits.map(x=>x*1000).join(', ')+'];'};
}

const clause='project_id=? AND work_item_id=? AND task_id=?';
export function flow(db:DatabaseSync,p:string,op:string,a:Data,ctx:Data):Data{
  const keys=[p,a.workItemId,a.taskId],session=a.sessionId;
  const drafts=()=>db.prepare("SELECT flow_draft.* FROM flow_draft JOIN sessions USING(project_id,work_item_id,task_id,session_id) WHERE "+clause+" AND principal_id=? AND state='open' ORDER BY updated DESC").all(...keys,ctx.principalId).filter(d=>JSON.parse(String(d.basis)).every((s:Data)=>ctx.sourceAllowed(s,false))).map(d=>({
    kind:d.kind,sessionId:d.session_id,draftId:d.draft_id,revision:String(d.revision),payload:JSON.parse(String(d.payload)),updated:d.updated,
    stale:!JSON.parse(String(d.basis)).every((s:Data)=>ctx.sourceAllowed(s,true))}));
  if(op==='flow.list')return {drafts:drafts()};
  const draft=a.draftId&&drafts().find(d=>d.draftId===a.draftId&&d.sessionId===session);
  if(op==='flow.get')return draft||missing();
  if(op==='flow.saveDraft'||op==='flow.discardDraft'){
    const dkey=[...keys,session,id(a.draftId)];
    expected(a.expectedTaskRevision,ctx.taskRevision);
    const old=db.prepare('SELECT * FROM flow_draft WHERE '+clause+' AND session_id=? AND draft_id=?').get(...dkey);
    if(old&&!draft)missing();
    expected(a.expectedRevision,draft?.revision??'0');
    const n=Number(a.expectedRevision)+1;
    if(op==='flow.discardDraft'){
      if(!old)missing();
      db.prepare("UPDATE flow_draft SET payload=NULL,basis='[]',state='discarded',revision=revision+1 WHERE "+clause+" AND session_id=? AND draft_id=?").run(...dkey);
      db.prepare('DELETE FROM flow_basis WHERE '+clause+' AND session_id=? AND draft_id=?').run(...dkey);
      return {draftId:a.draftId,revision:String(n)};
    }
    if(!isRecord(a.payload)||old&&old.kind!==a.kind||draft?.stale)stale();
    let links:Data[]=old?JSON.parse(String(old.basis)):[];
    if(a.kind==='retry'&&ctx.kind==='feature'&&ctx.target==='fixture'&&ctx.reference==='DEV-284'){
      only(a.payload,'delay mode alternative');
      if(!Number.isInteger(a.payload.delay)||a.payload.delay<1||a.payload.delay>5||!['fixed','exponential'].includes(a.payload.mode))fail(400,'Invalid retry policy.');
      if(a.payload.alternative!==undefined)textField(a.payload.alternative,8000,true);
      if(!old)links=reportFor(db,p,'feature').sources;
    }else if(a.kind==='incident'&&ctx.kind==='incident'){
      only(a.payload,'text');
      textField(a.payload.text,4000,true);
      if(!old&&!ctx.preview&&a.payload.text)fail(400,'Start with an empty manual update or confirm a preview.');
      if(ctx.preview){
        if(old||ctx.preview.text!==a.payload.text)stale();
        links=ctx.preview.sources;
      }
    }else fail(400,'Wrong work type.');
    db.prepare(`INSERT INTO flow_draft VALUES(?,?,?,?,?,?,?,?,?, 'open',?)
        ON CONFLICT(project_id,work_item_id,task_id,session_id,draft_id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload,updated=excluded.updated`)
       .run(...dkey,a.kind,n,JSON.stringify(a.payload),JSON.stringify(links),Date.now());
    for(const s of links)db.prepare('INSERT OR IGNORE INTO flow_basis VALUES(?,?,?,?,?,?,?)').run(...dkey,s.evidenceId,s.routeId);
    return {draftId:a.draftId,revision:String(n)};
  }
  if(op==='flow.simulate'||op==='assistant.preview'){
    if(ctx.target!=='fixture'||ctx.reference!==(ctx.kind==='incident'?'INC-42':'DEV-284'))missing();
    if(a.draftId&&!draft||draft?.stale)stale();
    if(draft)expected(a.draftRevision,draft.revision);
    if(op==='assistant.preview')expected(a.expectedTaskRevision,ctx.taskRevision);
    if(a.purpose==='incident'&&ctx.kind==='incident'&&op==='assistant.preview'){
      const {incident,sources}=reportFor(db,p,'incident');
      if(!incident?.sampleTime||!incident.responder||!incident.release||!Number.isFinite(incident.p95Ms))fail(409,'Missing supporting measurements.');
      const text='INC-42 · '+incident.sampleTime+' UTC · Delivery p95 is '+incident.p95Ms+' ms after release '+incident.release+'. '+incident.responder+' is on call. Cause and impact are unverified.';
      return {sources,text,title:'Unsent incident update',summary:text};
    }
    if(ctx.kind!=='feature'||(op==='assistant.preview'&&a.purpose!=='design'))fail(400,'Choose a feature or incident.');
    if(op==='flow.simulate'&&!draft)missing();
    const {feature,sources}=reportFor(db,p,'feature');
    const policy=draft?.payload??{mode:'exponential',delay:2};
    const result=simulate(policy,feature.budgetSeconds);
    if(op==='flow.simulate')return result;
    return {sources,title:'RFC-12 · Webhook delivery guarantees',summary:result.summary,blocks:[
      {type:'heading',level:2,text:'Problem'},{type:'paragraph',text:'A transient 503 currently drops the event. Preserve the original delivery ID.'},
      {type:'heading',level:2,text:'Proposal'},{type:'paragraph',text:'Retry server errors twice with '+(policy.mode==='fixed'?'fixed delays.':'exponential backoff.')},
      {type:'retry',mode:policy.mode,delay:policy.delay,budget:result.budget},
      {type:'paragraph',text:result.summary+' · Simulation excludes network time.'},
      {type:'heading',level:2,text:'Evidence'},...sources.map((s:Data)=>({type:'evidence',evidenceId:s.evidenceId,revision:s.revision})),
      {type:'heading',level:2,text:'Open questions'},{type:'paragraph',text:'Who owns rollback and how will we verify recovery?'}
    ]};
  }
  fail(400,'Unknown workflow operation.');
}
