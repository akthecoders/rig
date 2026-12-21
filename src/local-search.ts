import type {DatabaseSync} from 'node:sqlite';
import {digest,fail,isRecord,stale,textField,type Data} from './contracts.ts';
import {sensitive,type ResearchAnchor} from './retrieval/runtime-rank.ts';
import {supportsContext,supportsTopic,topicalTerms} from './research-evidence.ts';
import {focusedPassage,type Focus,type Reader} from './research-answer.ts';
export {sensitive};

// No secondary index, external service, model prompt or result cache. The
// caller holds a read-consistent transaction and verifies project authority.
const maxHits=8, maxHeads=256, maxBytes=1024*1024;
const normalized=(s:string)=>s.normalize('NFKC').toLowerCase();
const wordPattern=/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu;
const words=(s:string):string[]=>s.match(wordPattern)??[];
const compact=(s:string)=>s.replace(/\s+/gu,' ').trim();
const clip=(s:string,n:number)=>Array.from(s).length<=n?s:Array.from(s).slice(0,n-1).join('')+'…';

function searchTerms(value:unknown){
  const query=normalized(compact(textField(value,120)));
  const prompt=/^(?:(?:can|could|would) you )?(?:find|show me|look up|search for|tell me about|what do we know about|what did we (?:decide|learn|try|find) (?:about|for)|where (?:is|are) (?:the )?)\s+/u;
  const subject=query.replace(prompt,'').replace(/\s+please[?.!]?$/u,'');
  const tokens=words(subject);
  if(!tokens.length)fail(400,'Use one to eight search terms.');
  const glue=new Set(['a','an','the','about','and','for','in','of','on','to','with']);
  const meaningful=tokens.length>1&&(subject!==query||/[?]$/u.test(query))
    ?tokens.filter(word=>!glue.has(word)):tokens;
  if(meaningful.length>8)fail(400,'Use one to eight search terms.');
  return [...new Set(meaningful)];
}

type Hit={kind:'checkpoint'|'document';workItemId:string;taskId:string;title:string;revision:string;
  documentId?:string;canQuote?:boolean;competingPassages?:boolean;excerpt:string;match:'phrase'|'terms'|'prefix'};
type Token={word:string;start:number;end:number};
function tokenize(text:string):Token[]{
  return Array.from(text.matchAll(wordPattern),m=>({word:normalized(m[0]),start:m.index,end:m.index+m[0].length}));
}
type Window={first:number;length:number};
function coveringWindow(tokens:Token[],terms:string[],prefix:boolean):Window|undefined{
  const matches=tokens.map(({word})=>terms.flatMap((term,i)=>word===term||
    (prefix&&Array.from(term).length>=3&&word.startsWith(term))?[i]:[]));
  const counts=terms.map(()=>0);
  let found=0,first=0,best:Window|undefined;
  for(const [last,added] of matches.entries()){
    for(const term of added)if(counts[term]++===0)found++;
    while(found===terms.length){
      const length=last-first+1;
      if(!best||length<best.length)best={first,length};
      for(const term of matches[first++])if(--counts[term]===0)found--;
    }
  }
  return best;
}

function excerpt(content:string,tokens:Token[],window:Window){
  const first=tokens[window.first].start,last=tokens[window.first+window.length-1].end;
  const before=Array.from(content.slice(0,first)),matched=Array.from(content.slice(first,last));
  const left=before.slice(-Math.min(44,Math.max(0,192-matched.length))).join('');
  return (left.length<first?'…':'')+left+clip(content.slice(first),199-Array.from(left).length);
}

function passage(text:string,terms:string[],allowPrefix=true){
  const content=compact(text),tokens=tokenize(content);
  if(!tokens.length)return;
  const phrase=tokens.findIndex(({word},i)=>word===terms[0]&&terms.every((term,j)=>tokens[i+j]?.word===term));
  const exact=phrase>=0?{first:phrase,length:terms.length}:coveringWindow(tokens,terms,false);
  const window=exact??(allowPrefix?coveringWindow(tokens,terms,true):undefined);
  // Names repeated far apart in a long note are weak evidence for one query.
  if(!window||window.length>Math.max(26,terms.length*7))return;
  const match:Hit['match']=phrase>=0?'phrase':exact?'terms':'prefix';
  const proximity=6-Math.min(6,window.length-terms.length);
  return {match,excerpt:excerpt(content,tokens,window),score:(phrase>=0?60:exact?42:24)+proximity};
}

// No draft tables or older revisions are materialized. Even after a later
// edit drops its links, an evidence-derived document stays outside search.
const checkpointSql=`
  SELECT c.work_item_id,c.task_id,i.title,i.reference,CAST(c.revision AS TEXT) AS revision,c.body AS content
  FROM tasks t JOIN work_items i USING(project_id,work_item_id)
  JOIN checkpoints c USING(project_id,work_item_id,task_id)
  JOIN sessions s USING(project_id,work_item_id,task_id,session_id)
  WHERE c.project_id=? AND s.principal_id=? AND c.revision=t.head
  ORDER BY c.rowid DESC LIMIT ?`;
const documentSql=`
  SELECT d.work_item_id,d.task_id,d.document_id,r.title,i.reference,CAST(r.revision AS TEXT) AS revision,r.blocks AS content
  FROM documents d JOIN document_revisions r USING(project_id,work_item_id,task_id,document_id)
  JOIN work_items i USING(project_id,work_item_id)
  WHERE d.project_id=? AND d.owner=? AND r.actor=d.owner AND d.audience='private' AND d.state='active'
    AND r.revision=d.head AND NOT EXISTS (
      SELECT 1 FROM document_sources s WHERE s.project_id=d.project_id AND s.work_item_id=d.work_item_id
        AND s.task_id=d.task_id AND s.document_id=d.document_id)
    AND NOT EXISTS (
      SELECT 1 FROM document_goals g WHERE g.project_id=d.project_id AND g.work_item_id=d.work_item_id
        AND g.task_id=d.task_id AND g.document_id=d.document_id)
  ORDER BY r.rowid DESC LIMIT ?`;

function fields(content:string,document:boolean):string[]{
  const parsed=JSON.parse(content);
  if(!document){
    if(!isRecord(parsed))return [];
    return [parsed.objective,parsed.blocker,parsed.nextStep,parsed.failedApproaches,parsed.unresolved]
      .filter((value):value is string=>typeof value==='string');
  }
  if(!Array.isArray(parsed)||parsed.some(block=>!isRecord(block)||block.type==='evidence'))return [];
  return parsed.flatMap(block=>['heading','paragraph','list'].includes(block.type)&&typeof block.text==='string'
    ?[block.text]:[]);
}

type VisibleHead={kind:Hit['kind'];row:Data};
// Keep the replay reader scoped to this call and just its selected rows.
// Positions are in SQL order, before scoring, so ties replay identically.
function headSearch(projectId:string,rows:VisibleHead[],truncated:boolean){
  return (terms:string[],anchors:ResearchAnchor[]=[],focus:string[]=[],policy?:Focus,reader?:Reader,matches?:number[])=>
    searchRows(projectId,rows,truncated,terms,anchors,focus,policy,reader,matches);
}
export function savedProjection(db:DatabaseSync,projectId:string,actor:string){
  const rows:VisibleHead[]=[];
  let truncated=false;
  for(const kind of ['checkpoint','document'] as const){
    let count=0,bytes=0;
    for(const row of db.prepare(kind==='document'?documentSql:checkpointSql).iterate(projectId,actor,maxHeads+1) as Iterable<Data>){
      bytes+=Buffer.byteLength(row.content);
      if(++count>maxHeads||bytes>maxBytes){truncated=true;break}
      rows.push({kind,row});
    }
  }
  // The digest covers the ordered, bounded rows that can affect ranking,
  // including text, labels, visibility-filtered membership and truncation.
  // Only digests, counts and bounded match positions survive the request.
  return {stamp:()=>digest([projectId,actor,truncated,rows]),count:rows.length,
    search:headSearch(projectId,rows,truncated),
    reviewed(count:number,positions:number[]){
      if(truncated||count!==rows.length||positions.length>maxHits||
        positions.some((p,i)=>!Number.isInteger(p)||p<0||p>=count||i>0&&p<=positions[i-1]))stale();
      return headSearch(projectId,positions.map(p=>rows[p]),false);
    }};
}

export function localSearch(db:DatabaseSync,projectId:string,actor:string,query:unknown,anchors:ResearchAnchor[]=[],focus:string[]=[]){
  const terms=searchTerms(query);
  return savedProjection(db,projectId,actor).search(terms,anchors,focus);
}

function searchRows(projectId:string,rows:VisibleHead[],truncated:boolean,terms:string[],anchors:ResearchAnchor[],focus:string[],policy?:Focus,reader?:Reader,matches?:number[]){
  const topics=new Set(focus.length?focus:anchors.length?topicalTerms(new Set(terms),anchors):[]);
  const hits:{position:number;score:number;hit:Hit}[]=[];
  for(const [position,{kind,row}] of rows.entries()){
    const reference=typeof row.reference==='string'?row.reference:'';
    const body=fields(row.content,kind==='document');
    const text=[row.title,reference,...body];
    if(text.some(sensitive))continue;
    if(policy&&(policy.facet||policy.subjects||reader)){
      const evidence=focusedPassage(row.title+' '+reference,body.join('\n'),new Set(terms),anchors,focus,policy,reader);
      // A newline inserted between separate checkpoint fields or document
      // blocks is not part of a verbatim source passage.
      if(!evidence||/[\r\n]/.test(evidence.excerpt)&&!body.some(part=>part.includes(evidence.excerpt)))continue;
      hits.push({position,score:40+evidence.terms,hit:{kind,workItemId:row.work_item_id,taskId:row.task_id,
        ...(kind==='document'?{documentId:row.document_id}:{}),title:clip(compact(row.title),120),revision:row.revision,
        excerpt:evidence.excerpt,match:'terms',...('canQuote' in evidence&&{canQuote:evidence.canQuote,competingPassages:evidence.competingPassages})}});
      continue;
    }
    const labels=[row.title,reference];
    let best:ReturnType<typeof passage>;
    for(const [index,field] of text.entries()){
      if(index<2&&topics.size)continue;
      const candidate=passage(field,terms,index!==1);
      if(!candidate||!supportsTopic(candidate.excerpt,topics)||!supportsContext(anchors,candidate.excerpt,labels))continue;
      if(index<2)candidate.score+=7;
      if(!best||candidate.score>best.score)best=candidate;
    }
    // Let an exact task reference or title qualify a matching body passage.
    // Require evidence in the body as well so context alone cannot inflate a result.
    if(!best&&terms.length>1){
      const context=tokenize(row.title+' '+reference).map(token=>token.word);
      const missingTerms=terms.filter(term=>!context.includes(term));
      const remainder=missingTerms.length?missingTerms:[...topics];
      if(remainder.length>0&&remainder.length<terms.length){
        for(const field of body){
          const candidate=passage(field,remainder,false);
          if(candidate&&supportsTopic(candidate.excerpt,topics)&&supportsContext(anchors,candidate.excerpt,labels)&&(!best||candidate.score>best.score))best=candidate;
        }
        if(best)best={...best,match:'terms',score:34};
      }
    }
    if(!best)continue;
    hits.push({position,score:best.score,hit:{kind,workItemId:row.work_item_id,taskId:row.task_id,
      ...(kind==='document'?{documentId:row.document_id}:{}),title:clip(compact(row.title),120),
      revision:row.revision,excerpt:best.excerpt,match:best.match}});
  }
  if(matches&&!truncated&&hits.length<=maxHits)for(const hit of hits)matches.push(hit.position);
  hits.sort((a,b)=>b.score-a.score);
  return {projectId,results:hits.slice(0,maxHits).map(h=>h.hit),truncated:truncated||hits.length>maxHits};
}
