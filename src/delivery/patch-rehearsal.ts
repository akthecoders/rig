import {createHash} from 'node:crypto';
import {fail} from '../contracts.ts';
import type {PatchFile} from './patch.ts';

type Snapshot=Pick<PatchFile,'name'|'before'|'after'>;
type Rehearsal={
  version:1;scope:'selected_private_snapshots';files:number;patchSha256:string;roundTrip:true;
};
const sha256=(text:string)=>createHash('sha256').update(text,'utf8').digest('hex');
function report(text:string,files:number):Rehearsal{
  return {version:1,scope:'selected_private_snapshots',files,patchSha256:sha256(text),roundTrip:true};
}
function unsupported():never{
  fail(409,'The patch could not be verified in both directions against the private snapshots. Review the changed files before exporting.','PATCH_CONTENT');
}

// Only the one-hunk text format emitted by Rig. No pathname resolution,
// whitespace correction, offsets or search for a different matching region.
function pathMatches(token:string,expected:string){
  if(!token.startsWith('"'))return /^[\x21-\x7e]+$/.test(token)&&token===expected;
  if(!/^"(?:[\x20-\x21\x23-\x5b\x5d-\x7e]|\\[23][0-7]{2})+"$/.test(token))return false;
  const raw=token.slice(1,-1).replace(/\\([23][0-7]{2})/g,(_,octal)=>String.fromCharCode(parseInt(octal,8)));
  return Buffer.from(raw,'latin1').equals(Buffer.from(expected,'utf8'));
}

function sections(text:string,names:readonly string[]){
  if(!names.length||names.length>10||new Set(names).size!==names.length||
     !text.isWellFormed()||Buffer.byteLength(text)>512_000||!text.endsWith('\n')||/\0|\r(?!\n)/.test(text))unsupported();
  // Hunk lines always have a prefix. A header in source text cannot split a section.
  const parts=text.split(/(?<=\n)(?=diff --git )/);
  if(parts.length!==names.length)unsupported();
  return parts.map((part,index)=>{
    const lines=part.slice(0,-1).split('\n'),from=lines[1]?.slice(4),to=lines[2]?.slice(4);
    if(!lines[1]?.startsWith('--- ')||!lines[2]?.startsWith('+++ ')||lines[0]!=='diff --git '+from+' '+to||
       !pathMatches(from,'a/'+names[index])||!pathMatches(to,'b/'+names[index]))unsupported();
    return {part,lines};
  });
}

function hunk(lines:string[]){
  const match=/^@@ -([1-9][0-9]{0,5}),([1-9][0-9]{0,5}) \+([1-9][0-9]{0,5}),([1-9][0-9]{0,5}) @@$/.exec(lines[3]);
  if(!match||match[1]!==match[3])unsupported();
  const left:string[]=[],right:string[]=[];
  let removed=false,added=false,tail=false;
  for(let i=4;i<lines.length;i++){
    const op=lines[i][0];
    if(op===' ')tail=removed||added;
    else if(op==='-'&&!added&&!tail)removed=true;
    else if(op==='+'&&!tail)added=true;
    else unsupported();
    const unterminated=lines[i+1]==='\\ No newline at end of file';
    const row=lines[i].slice(1)+(unterminated?'':'\n');
    if(!row||row.endsWith('\r'))unsupported();
    if(unterminated)i++;
    if(op!=='+')left.push(row);
    if(op!=='-')right.push(row);
  }
  if(!(removed||added)||left.length!==Number(match[2])||right.length!==Number(match[4]))unsupported();
  return {index:Number(match[1])-1,left,right};
}

function replace(source:string,index:number,remove:string[],insert:string[]){
  const lines=source.split(/(?<=\n)/);
  if(remove.some((row,i)=>row!==lines[index+i]))unsupported();
  return lines.slice(0,index).join('')+insert.join('')+lines.slice(index+remove.length).join('');
}

// Interpret the serialized bytes independently of the diff renderer. Both
// passes check the complete result, including regions outside the hunk.
export function rehearsePatch(text:string,snapshots:readonly Snapshot[],direction:'forward'|'reverse'){
  const parts=sections(text,snapshots.map(file=>file.name));
  const files=parts.map(({lines},i)=>{
    const {name,before,after}=snapshots[i];
    const [source,target]=direction==='forward'?[before,after]:[after,before];
    const {index,left,right}=hunk(lines);
    const result=replace(source,index,left,right);
    if(!source||!target||source===target||result!==target||replace(result,index,right,left)!==source)unsupported();
    return {name,fromSha256:sha256(source),toSha256:sha256(result)};
  });
  return {files,rehearsal:report(text,files.length)};
}

// The caller freshly generated and rehearsed the entire patch. Recovery may
// omit whole files only. Keep the exact sections in order and bind a new
// report to the bytes that will actually be exported.
export function rehearsedSubset(patch:{text:string;sha256:string;files:{name:string}[];rehearsal:Rehearsal},indices:number[]){
  const {text,files,rehearsal}=patch;
  if(rehearsal?.version!==1||rehearsal.scope!=='selected_private_snapshots'||rehearsal.roundTrip!==true||
     rehearsal.files!==files.length||patch.sha256!==rehearsal.patchSha256||sha256(text)!==patch.sha256||
     !indices.length||indices.length>=files.length)unsupported();
  const parts=sections(text,files.map(file=>file.name));
  const subset=indices.map((index,i)=>{
    if(!Number.isInteger(index)||!parts[index]||i>0&&index<=indices[i-1])unsupported();
    return parts[index].part;
  }).join('');
  return {text:subset,rehearsal:report(subset,indices.length)};
}
