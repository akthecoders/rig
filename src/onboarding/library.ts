import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {digest,expected,fail,id,missing,only,stale,textField,type Data} from '../contracts.ts';
import {briefKnowledge,conflictsFor,indexKnowledge,type KnowledgeQuestion,type KnowledgeSource} from './knowledge.ts';
import {answerPassages} from './retrieval.ts';
import {clarificationHeading,intactIndex,usableText} from './sections.ts';

// A team or organization label records intended audience. It never creates a
// shared grant. No onboarding payload is added to the device outbox or events.
export const librarySchema=`
CREATE TABLE private_knowledge_sources(
 principal TEXT NOT NULL, project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
 authority TEXT NOT NULL, source_id TEXT NOT NULL PRIMARY KEY, revision INTEGER NOT NULL,
 body TEXT NOT NULL, stamp TEXT NOT NULL
) STRICT;
CREATE INDEX private_knowledge_lookup ON private_knowledge_sources(principal,project_id,authority);
CREATE TABLE private_knowledge_parents(
 child TEXT NOT NULL REFERENCES private_knowledge_sources(source_id) ON DELETE CASCADE,
 parent TEXT NOT NULL REFERENCES private_knowledge_sources(source_id) ON DELETE CASCADE,
 version INTEGER NOT NULL, PRIMARY KEY(child,parent)
) STRICT;
CREATE INDEX private_knowledge_children ON private_knowledge_parents(parent);
`;
export type LibraryScope={
 principal:string;projectId?:string;authority:string;contextId:string;
 projectAuthority:(projectId:string,generation:string)=>string;
 issue:(type:string,context:string,data:Data,ttl:number)=>string;
 resolve:(key:string,type:string,context:string)=>Data;
 saveTemplate?:(definition:unknown)=>Data;
};
type Source=KnowledgeSource & {origin:string;group?:string;projectOnly:boolean;text:string};
type SourceLink={sourceId:string;revision:string};
const key=(value:unknown)=>{
 const field=textField(value,120).trim();
 if(field.length>120||!usableText(field))fail(400,'Use short, plain labels without links, paths or credentials.');
 return field;
};
const location=(s:Pick<Source,'scope'|'group'|'purpose'>)=>digest([s.scope,s.group??null,s.purpose]);
function summary(s:Source,now:number){
 const {index,text,answerTo,...metadata}=s;
 return {...metadata,sections:index.sections.length,facts:index.sections.reduce((n,r)=>n+r.facts.length,0),
   expired:s.expiresAt!==undefined&&s.expiresAt<=now,...(answerTo&&{clarification:true})};
}
function stampFor(s:Source,principal:string,authority:string,projectId:string|null){
 return digest(['knowledge.source.v1',principal,authority,projectId,s]);
}
// A parent correction or withdrawal retracts every descendant, even a
// clarification restricted to another project. Never reveal other project IDs.
function retract(db:DatabaseSync,principal:string,source:string){
 db.prepare(`WITH RECURSIVE descendants(id) AS (
    SELECT child FROM private_knowledge_parents WHERE parent=?
    UNION SELECT p.child FROM private_knowledge_parents p JOIN descendants d ON d.id=p.parent
  ) DELETE FROM private_knowledge_sources WHERE principal=? AND source_id IN (SELECT id FROM descendants)`)
   .run(source,principal);
}
type ViewScope=Pick<LibraryScope,'principal'|'projectId'|'authority'>;
function readHeads(db:DatabaseSync,ctx:ViewScope,now:number){
 const {principal,projectId,authority}=ctx;
 const rows=db.prepare(`SELECT * FROM private_knowledge_sources WHERE principal=? AND
  ((project_id IS NULL AND authority=?) OR (project_id=? AND authority=?)) ORDER BY source_id`)
   .all(principal,principal,projectId??null,authority);
 const all=new Map<string,Source>(),links=new Map<string,SourceLink[]>();
 for(const row of rows){
   const s:Source=JSON.parse(String(row.body));
   if(s.sourceId!==row.source_id||s.revision!==String(row.revision)||s.projectOnly!==(row.project_id!==null)||
     stampFor(s,principal,String(row.authority),row.project_id as string|null)!==row.stamp||!intactIndex(s.index,s.sourceId))stale();
   all.set(s.sourceId,s);
   if(s.answerTo)links.set(s.sourceId,db.prepare('SELECT parent AS sourceId, CAST(version AS TEXT) AS revision FROM private_knowledge_parents WHERE child=?')
      .all(s.sourceId) as SourceLink[]);
 }
 const current=new Map<string,Source>();
 for(let pass=0;pass<all.size;pass++){
   const size=current.size;
   for(const [sid,s] of all){
     if(s.updatedAt>now||s.expiresAt!==undefined&&s.expiresAt<=now)continue;
     const parents=links.get(sid);
     if(s.answerTo&&(!parents?.length||parents.length!==s.answerTo.parents.length||
       parents.some(p=>current.get(p.sourceId)?.revision!==p.revision||!s.answerTo!.parents.includes(p.sourceId)||
         location(current.get(p.sourceId)!)!==location(s))))continue;
     current.set(sid,s);
   }
   if(size===current.size)break;
 }
 const snapshot=digest(['knowledge.scope.v1',principal,projectId??null,authority,rows.map(r=>[r.stamp,current.has(String(r.source_id))])]);
 // An answer can outlive its parent on paper. Bound the whole projection
 // by the first expiry in this authorized view, including nonmatching parents.
 const expiries=[...current.values()].flatMap(s=>s.expiresAt===undefined?[]:[s.expiresAt]);
 const validUntil=expiries.length?Math.min(...expiries):0;
 return {all,current,snapshot,validUntil,links,rows};
}
// Internal retrieval sees only authorized, unexpired heads. Never expose this
// projection directly as a client operation or persist it in a research turn.
export function knowledgeHeads(db:DatabaseSync,ctx:ViewScope){
 const {current,snapshot,validUntil}=readHeads(db,ctx,Date.now());
 return {sources:[...current.values()].map(({text,origin,...metadata})=>metadata),snapshot,validUntil};
}
export function library(db:DatabaseSync,ctx:LibraryScope,op:string,a:Data,now=Date.now()):Data{
 const {principal,projectId,authority,contextId}=ctx;
 const {all,current,snapshot,validUntil,links,rows}=readHeads(db,ctx,now);
 const get=(sid:unknown,revision:unknown,live=false)=>{
   const found=(live?current:all).get(id(sid));
   if(!found)missing();
   expected(revision,found.revision);
   return found;
 };
 const briefing=(query:unknown)=>{
   const q=textField(query,400,true).trim();
   const result=briefKnowledge([...current.values()],q,now);
   const excerpts=op==='onboarding.brief'?answerPassages(current,result,q,now):undefined;
   const questions=result.questions.map<KnowledgeQuestion&{answerHeading?:string}>(question=>{
     const ref=question.citations[0];
     if(question.subject.length<=120||ref?.heading!==question.subject)return question;
     const source=get(ref.sourceId,ref.revision,true);
     const section=source.index.sections.find(s=>s.sectionId===ref.sectionId&&s.heading===ref.heading&&
       s.line<=ref.line&&s.endLine>=ref.line);
     if(!section)stale();
     const answerHeading=clarificationHeading(source.text,section);
     if(!answerHeading)stale();
     return {...question,answerHeading};
   });
   return {...result,questions,...(excerpts&&{answerPassages:excerpts}),snapshot,validUntil,basis:digest(['knowledge.brief.v1',snapshot,q,result.basis])};
 };
 if(op==='onboarding.list')return {basis:snapshot,validUntil,sources:[...all.values()].sort((a,b)=>b.updatedAt-a.updatedAt).map(s=>
   ({...summary(s,now),expired:!current.has(s.sourceId)}))};
 if(op==='onboarding.get'){
   const s=get(a.sourceId,a.revision);
   if(s.answerTo&&!current.has(s.sourceId))missing();
   return {source:summary(s,now),text:s.text,index:s.index,snapshot,validUntil};
 }
 if(op==='onboarding.brief')return briefing(a.query);
 if(op==='onboarding.playbook'){
   if(!projectId||!ctx.saveTemplate)missing();
   const result=briefing(a.query);
   if(a.basis!==result.basis||!result.hits.length)stale();
   const {templateId,revision}=ctx.saveTemplate(a.definition);
   return {templateId,revision};
 }
 if(op==='onboarding.withdraw'){
   const s=get(a.sourceId,a.expectedRevision);
   retract(db,principal,s.sourceId);
   if(db.prepare('DELETE FROM private_knowledge_sources WHERE principal=? AND source_id=? AND revision=?')
       .run(principal,s.sourceId,Number(s.revision)).changes!==1)stale();
   return {sourceId:s.sourceId,withdrawn:true};
 }
 if(op!=='onboarding.preview'&&op!=='onboarding.save')missing();
 const entry=a.entry;
 only(entry,'sourceId expectedRevision title origin scope group purpose owner projectOnly expiresAt text answerTo');
 const grant=op==='onboarding.save'?ctx.resolve(a.review,'knowledge-preview',contextId):undefined;
 if(grant&&(grant.snapshot!==snapshot||grant.entry!==digest(entry)))stale();
 const previous=entry.sourceId===undefined?undefined:get(entry.sourceId,entry.expectedRevision);
 if(!previous&&(entry.expectedRevision!==undefined||all.size>=64))fail(409,'Choose an existing source or withdraw an older one first.');
 if(typeof entry.projectOnly!=='boolean'||entry.projectOnly&&!projectId||
    !['personal','team','organization'].includes(entry.scope)||!['policy','practice','preference'].includes(entry.purpose)||
    entry.scope==='personal'&&entry.group!==undefined)fail(400,'Choose an audience, purpose and available destination.');
 const {projectOnly,scope,purpose,expiresAt}=entry;
 const group=scope==='personal'?undefined:key(entry.group);
 if(previous&&(projectOnly!==previous.projectOnly||previous.scope!==scope||previous.group!==group||
    previous.answerTo&&purpose!==previous.purpose))fail(400,'Review a new source for a different audience or destination.');
 if(expiresAt!==undefined&&(!Number.isSafeInteger(expiresAt)||expiresAt<=now||expiresAt>8640000000000000))
   fail(400,'Choose a future expiry time.');
 const sourceId=previous?.sourceId??(grant?id(grant.sourceId):randomUUID());
 const revision=String(Number(previous?.revision??0)+1);
 const {text,index,...counts}=indexKnowledge(entry.text,previous?.index,sourceId);
 const facts=index.sections.flatMap(section=>section.facts);
 const ids=new Set(facts.map(f=>f.factId));
 const s:Source={sourceId,revision,scope,purpose,projectOnly,text,index,updatedAt:now,
   title:key(entry.title),origin:key(entry.origin),...(group&&{group}),
   ...(entry.owner!==undefined&&{owner:key(entry.owner)}),...(expiresAt!==undefined&&{expiresAt}),
   reviewedFactIds:[]};
 if(previous&&previous.purpose===s.purpose&&previous.origin===s.origin&&previous.owner===s.owner&&previous.title===s.title)
   s.reviewedFactIds=previous.reviewedFactIds.filter(id=>ids.has(id));
 if(/[\\/]/u.test(s.origin))fail(400,'Use a file name or source label without a directory.');
 if(previous?.answerTo){
    if(!current.has(sourceId))missing();
    s.answerTo=previous.answerTo;
 }
 if(entry.answerTo!==undefined){
   if(previous)stale();
   const answer=entry.answerTo;
   only(answer,'query questionId basis');
   const brief=briefing(answer.query),q=brief.questions.find(q=>q.questionId===answer.questionId);
   if(!q||answer.basis!==brief.basis||!q.citations.length)stale();
   if(q.answerHeading){
     const section=index.sections.find(row=>row.facts.some(f=>f.subject===q.subject&&f.field===q.field));
     if(!section||clarificationHeading(text,section)!==q.answerHeading)stale();
   }
   const citedFacts=q.citations.map(c=>{
     const p=current.get(c.sourceId);
     if(!p||location(p)!==location(s)||p.projectOnly&&!projectOnly)fail(409,'Clarify each audience in its original scope first.');
     const fact=p.index.sections.find(row=>row.sectionId===c.sectionId)?.facts.find(f=>f.line===c.line);
     if(p.revision!==c.revision||!fact)stale();
     return {sourceId:p.sourceId,factId:fact.factId};
   });
   const parents=[...new Set(citedFacts.map(c=>c.sourceId))].sort();
   s.answerTo={subject:q.subject,field:q.field,parents,citedFacts};
 }
 if(s.answerTo&&(!facts.some(f=>f.subject===s.answerTo!.subject&&f.field===s.answerTo!.field)))
   fail(400,'Include a labeled answer for this subject and field.');
 if(!grant){
   const review=ctx.issue('knowledge-preview',contextId,{sourceId,snapshot,entry:digest(entry)},600_000);
   const removed=new Set([sourceId]);
   for(let i=0;i<all.size;i++){
     const size=removed.size;
     for(const [id,parents] of links)if(parents.some(p=>removed.has(p.sourceId)))removed.add(id);
     if(size===removed.size)break;
   }
   const conflicts=conflictsFor([...current.values()].filter(v=>!removed.has(v.sourceId)).concat(s),sourceId,now);
   return {source:summary(s,now),index,...counts,conflicts,review,snapshot,
      validUntil:expiresAt===undefined?validUntil:Math.min(validUntil||expiresAt,expiresAt),dependentAnswers:removed.size-1};
 }
 if(!Array.isArray(a.reviewedFactIds)||a.reviewedFactIds.length>96||new Set(a.reviewedFactIds).size!==a.reviewedFactIds.length||
    a.reviewedFactIds.some((fid:unknown)=>typeof fid!=='string'||!ids.has(fid)))fail(400,'Select only the exact statements shown in this preview.');
 s.reviewedFactIds=[...a.reviewedFactIds].sort();
 const target=projectOnly?projectId!:null,owner=projectOnly?authority:principal;
 const params=[JSON.stringify(s),stampFor(s,principal,owner,target)] as const;
 if(previous){
   retract(db,principal,sourceId);
   if(db.prepare('UPDATE private_knowledge_sources SET body=?,stamp=?,revision=revision+1 WHERE principal=? AND source_id=? AND revision=?')
     .run(...params,principal,sourceId,Number(previous.revision)).changes!==1)stale();
 }else{
   // Protect every current project view, including unavailable folders. A
   // relink permanently retires the old generation. Never open its contents
   // or count them against the new generation's limit.
   if(!target){
     const full=db.prepare(`SELECT k.project_id,k.authority,coalesce(r.generation,0) AS generation
       FROM private_knowledge_sources k LEFT JOIN root_identity r ON r.project_id=k.project_id
       WHERE k.principal=? AND k.project_id IS NOT NULL
       GROUP BY k.project_id,k.authority,r.generation HAVING count(*)+?>=64`);
     for(const row of full.iterate(principal,rows.filter(r=>r.project_id===null).length)){
       if(row.authority===ctx.projectAuthority(String(row.project_id),String(row.generation)))
         fail(409,'Withdraw an older project source before adding to this library.');
     }
   }
   db.prepare('INSERT INTO private_knowledge_sources VALUES(?,?,?,?,1,?,?)').run(principal,target,owner,sourceId,...params);
   for(const parent of s.answerTo?.parents??[])db.prepare('INSERT INTO private_knowledge_parents VALUES(?,?,?)')
     .run(sourceId,parent,Number(current.get(parent)!.revision));
 }
 return {sourceId,revision};
}
