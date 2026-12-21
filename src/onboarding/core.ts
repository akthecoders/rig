import {sensitive} from '../retrieval/runtime-rank.ts';
import {sensitiveModelInput} from '../source-checks.ts';

export type KnowledgeFact={
  factId:string;kind:'owner'|'dependency'|'fact';subject:string;field:string;value:string;line:number;quote:string;
};
export type KnowledgeSection={
  sectionId:string;heading:string;line:number;endLine:number;digest:string;text:string;facts:KnowledgeFact[];
};
export type KnowledgeIndex={version:1;sourceId?:string;digest:string;sections:KnowledgeSection[]};
export type KnowledgeChanges={index:KnowledgeIndex;text:string;added:number;changed:number;unchanged:number;removed:number;excluded:number};

export function usableText(value:string){
  const text=value.normalize('NFKC');
  return value.isWellFormed()&&!sensitive(text)&&!sensitiveModelInput(text)&&
    !/[\p{Cc}\p{Cf}\u2028\u2029]|<\s*[/!?a-z][^>]*>|(?:javascript|vbscript|data)\s*:\s*(?:text\/html|\S*\()|\]\s*\(|\b[a-z]:[\\/]|(?:^|\s)(?:~\/|\.\.?\/|\\\\|\/(?:root|etc|opt|volumes|mnt|srv|workspace)\/)/iu.test(text);
}
export function validSourceId(id:string){
  return typeof id==='string'&&id.length>0&&id.length<=128&&id.isWellFormed()&&!/[\p{Cc}\p{Cf}\s]/u.test(id);
}

// Keep complete, literal statements. A missing subject falls back to the
// reviewed source title when grouping labeled statements.
function statement(quote:string,heading:string){
  const raw=quote.trim().replace(/^(?:[-*+]|\d+[.)])\s+/,'');
  const text=raw.replace(/^\*\*([^*]+)\*\*/, '$1');
  const labeled=/^([^:=]{1,100})\s*[:=]\s*(.*)$/u.exec(text);
  const relation=/^(.{1,80}?)\s+(is owned by|depends on)\s+(.+)$/iu.exec(text);
  if(!labeled&&!relation)return;
  let subject=heading,field=labeled?.[1].trim()??relation![2],value=(labeled?.[2]??relation![3]).trim();
  if(!labeled)subject=relation![1].trim();
  // Accept explicit subjects on either side of the relation, as well as
  // "Owner: ..." beneath a named heading. Never split values on commas.
  const prefix=/^(owners?|dependencies|dependency)\s+of\s+(.+)$/iu.exec(field);
  const suffix=/^(.+?)\s+(owners?|dependencies|dependency|depends on)$/iu.exec(field);
  if(prefix){field=prefix[1];subject=prefix[2].trim()}
  else if(suffix){subject=suffix[1].trim();field=suffix[2]}
  if(!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._()/&-]{0,79}$/u.test(field)||value.length>320)return;
  const kind:KnowledgeFact['kind']=/^(?:owners?|owned by|is owned by|owning team|responsible team)$/i.test(field)?'owner':
    /^(?:dependencies|dependency|depends on)$/i.test(field)?'dependency':'fact';
  return {kind,subject,field,value,quote};
}

function headingAt(lines:string[],i:number){
  const trim=lines[i].trim();
  if(!trim)return;
  const heading=/^(#{1,6})\s+(.+)$/u.exec(trim);
  if(heading)return {depth:heading[1].length,title:heading[2],underlined:false};
  if(!trim.includes(':')&&/^ {0,3}(?:={3,}|-{3,}) *$/.test(lines[i+1]??''))
    return {depth:lines[i+1].trim().startsWith('=')?1:2,title:trim,underlined:true};
}

// Read only the retained source lines. A literal " / " can be part of a
// heading itself, so splitting the display label loses the author's scope.
export function clarificationHeading(text:string,section:KnowledgeSection){
  const lines=text.split('\n'),titles:string[]=[];
  for(let i=0;i<section.line-1;i++){
    const h=headingAt(lines,i);
    if(!h)continue;
    titles.length=h.depth-1;
    titles.push(h.title);
    if(h.underlined)i++;
  }
  if(titles.filter(Boolean).join(' / ')!==section.heading)return;
  const stack=titles.map((title,i)=>'#'.repeat(i+1)+' '+title).filter(Boolean);
  if(stack.length&&titles.every(t=>t.length<=120)&&stack.every(usableText))return stack.join('\n');
}

// Both hosts use canonical JSON and SHA-256 for these plain index records.
// Keep application errors and the local registry out of the server image.
export function knowledgeParser(digest:(input:unknown)=>string,fail:(status:number,message:string)=>never){
  const limit=()=>fail(413,'Use at most 48 KiB, 128 sections and 96 labeled statements per source. Split larger manuals by topic.');

  function parse(section:Omit<KnowledgeSection,'facts'>){
    const facts:KnowledgeFact[]=[];
    for(const [offset,quote] of section.text.split('\n').entries()){
      if(quote.length>400)continue;
      const item=statement(quote,section.heading);
      if(!item)continue;
      const factId=digest(['knowledge.fact.v1',section.sectionId,section.digest,offset,item]);
      facts.push({factId,...item,line:section.line+offset});
    }
    return facts;
  }

  const stamp=(sourceId:string,sections:KnowledgeSection[])=>digest(['knowledge.index.v1',sourceId,sections]);
  // Index bytes are private daemon state, never client-supplied facts. Check
  // the stored commitment before using old offsets or reusing proposed facts.
  function intactIndex(index:KnowledgeIndex,sourceId:string){
    return index?.version===1&&(!index.sourceId||index.sourceId===sourceId)&&Array.isArray(index.sections)&&
      index.sections.length>0&&index.sections.length<=128&&Buffer.byteLength(JSON.stringify(index))<=192*1024&&
      index.digest===stamp(index.sourceId??'',index.sections);
  }

  function indexKnowledge(text:string,previous?:KnowledgeIndex,sourceId=''):KnowledgeChanges{
    if(typeof text!=='string'||!text.isWellFormed()||sourceId!==''&&!validSourceId(sourceId))
      fail(400,'Choose plain text and a valid source reference.');
    if(Buffer.byteLength(text)>48*1024)limit();
    const lines=text.split(/\r\n|\r|\n/),kept=lines.map(()=>'');
    if(sensitiveModelInput(text.normalize('NFKC')))fail(400,'Remove credential-shaped text before indexing.');
    const old=new Map<string,KnowledgeSection>(previous&&(previous.sourceId??'')===sourceId&&intactIndex(previous,sourceId)?
      previous.sections.map(row=>[row.sectionId,row]):[]);
    const headings:string[]=[],ordinals=new Map<string,number>(),sections:KnowledgeSection[]=[];
    let body:string[]=[],line=0,excluded=0,added=0,changed=0,unchanged=0,count=0;
    function flush(){
      if(!body.length)return;
      if(sections.length>=128)limit();
      const heading=headings.filter(Boolean).join(' / '),ordinal=ordinals.get(heading)??0;
      ordinals.set(heading,ordinal+1);
      const sectionId=digest(['knowledge.section.v1',sourceId,heading,ordinal]);
      const text=body.join('\n'),endLine=line+body.length-1;
      const row={sectionId,heading,line,endLine,text,digest:digest(['knowledge.body.v1',heading,text])};
      const prior=old.get(sectionId);
      let facts:KnowledgeFact[];
      if(prior&&prior.digest===row.digest&&prior.text===text&&prior.heading===heading){
        unchanged++;
        facts=prior.facts.map(item=>({...item,line:line+(item.line-prior.line)}));
      }else{
        if(prior)changed++;else added++;
        facts=parse(row);
      }
      count+=facts.length;
      if(count>96)limit();
      sections.push({...row,facts});
      old.delete(sectionId);
      body=[];
    }
    let fence='',comment=false,hiddenDepth=0;
    for(let i=0;i<lines.length;i++){
      const raw=lines[i],trim=raw.trim();
      if(!trim){flush();continue}
      const marker=/^(`{3,}|~{3,})/.exec(trim)?.[1];
      if(!comment&&(fence||marker)){
        if(!fence)fence=marker!;
        else if(marker===trim&&marker.startsWith(fence))fence='';
        flush();excluded++;continue;
      }
      if(comment||trim.includes('<!--')){
        comment=trim.lastIndexOf('-->')<trim.lastIndexOf('<!--')||!trim.includes('-->');
        flush();excluded++;continue;
      }
      if(/^ {4}|^\t/.test(raw)){flush();excluded++;continue}
      const heading=headingAt(lines,i);
      if(heading){
        flush();
        const {depth,title,underlined}=heading;
        if(hiddenDepth&&depth<=hiddenDepth)hiddenDepth=0;
        if(!hiddenDepth){
          headings.length=depth-1;
          if(title.length>120||!usableText(raw))hiddenDepth=depth;
          else headings.push(title);
        }
        if(hiddenDepth)excluded+=underlined?2:1;
        else {
          kept[i]=raw;
          if(underlined)kept[i+1]=lines[i+1];
        }
        if(underlined)i++;
        continue;
      }
      if(hiddenDepth||raw.length>2048||/^(?:-{3,}|={3,}|\*{3,})$/.test(trim)||!usableText(raw)){
        flush();excluded++;continue;
      }
      if(!body.length)line=i+1;
      body.push(raw);kept[i]=raw;
    }
    flush();
    if(!sections.length)fail(400,'No usable plain text. Add a paragraph without credentials, links or code.');
    const index:KnowledgeIndex={version:1,...(sourceId&&{sourceId}),digest:stamp(sourceId,sections),sections};
    if(Buffer.byteLength(JSON.stringify(index))>192*1024)limit();
    return {index,text:kept.join('\n'),added,changed,unchanged,removed:old.size,excluded};
  }

  // The reviewer sees the entire proposed document. Never treat an extracted
  // subset as the reviewed version. A new proposal has no assigned UUID at
  // local preflight, so reserve the same length for the index size limit.
  function audienceIndex(title:unknown,text:unknown,sourceId='0'.repeat(36)){
    if(typeof title!=='string'||!title.trim()||title.length>120||!usableText(title)||
       typeof text!=='string'||text.length>3000)return;
    try{
      const {index,excluded}=indexKnowledge(text,undefined,sourceId);
      if(!excluded)return index;
    }catch{/* Reject unsupported text without returning any of it. */}
  }
  return {indexKnowledge,intactIndex,audienceIndex};
}
