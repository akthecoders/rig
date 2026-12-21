import {decode,decodeIntegerRecord,digest,expected,fail,id,isRecord,only,stale,textField,type Data} from '../contracts.ts';
import {snapshotEvidenceId} from '../snapshot-evidence.ts';
import {sensitiveModelInput} from '../source-checks.ts';
import {sourceWorkspace} from '../source-files.ts';
import {assembleRegion,codeLanguage,focusedRegions,regionFragment} from './regions.ts';
import type {draftDesigns} from './design-links.ts';
import type {draftRequirements} from './requirement-links.ts';
import type {Source} from '../documents/model.ts';

type Workspace=ReturnType<typeof sourceWorkspace>;
type Selection=ReturnType<typeof focusedRegions>;
type Links={
  designs:ReturnType<typeof draftDesigns>;design?:Data;
  requirements:ReturnType<typeof draftRequirements>;requirement?:{file:Data;citation:{fileId:string;source:Source}};
};
const tooLarge=()=>fail(413,'Choose fewer or shorter files for one coordinated change.');

// Select target slots on the device. A provider sees no logical file names,
// repository coordinates, leases, local identifiers or unselected siblings.
function requestFor(inputs:Data[],requirement:Data|undefined,instruction?:string,design?:Data,selection?:Selection){
  if(!requirement&&!instruction&&!design)return;
  const requestText=design?[requirement?.text,design.text].filter(Boolean).join('\n\n'):requirement?.text;
  const targets=inputs.map(({kind,text,name},index)=>selection?
    {slot:index+1,kind,language:codeLanguage(name),text:selection.regions[index].text}:{slot:index+1,kind,text});
  const context=JSON.stringify({requirement:requestText,targets});
  if(context.length>6000||[instruction??'',requestText??'',...inputs.map(f=>f.text),
    ...(selection?targets.map(f=>f.text):[]),context].some(sensitiveModelInput))return;
  const text=instruction??'Implement the supplied requirement, preserving unrelated code and the existing file structure.';
  return {text,context,format:selection?'regions-v1':'coordinated-v1'};
}

function modelEdits(raw:unknown,files:Data[],selection?:Selection){
  const response=textField(raw,24000).trim();
  const parse=selection?decodeIntegerRecord:decode;
  const payload=parse(/^`{3}(?:json)?[ \t]*\r?\n([\s\S]*)\r?\n`{3}$/i.exec(response)?.[1]??response);
  only(payload,'edits');
  if(!Array.isArray(payload.edits)||payload.edits.length!==files.length)fail(400,'Provide one replacement for each selected file.');
  return payload.edits.map((edit:unknown)=>{
    if(!isRecord(edit))fail(400,'Invalid replacement.');
    only(edit,'slot text');
    if(!Number.isSafeInteger(edit.slot)||edit.slot<1||edit.slot>files.length)fail(400,'The response selected an unavailable file.');
    const slot=edit.slot-1;
    return {fileId:files[slot].fileId,text:selection?assembleRegion(selection.regions[slot],edit.text):edit.text};
  });
}

function repeatedProposal(before:string,proposed:string){
  const lines=proposed.trim().split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  if(lines.length>=3&&lines[0].length>24&&lines.every(line=>line===lines[0])&&before.trim()!==proposed.trim())
    fail(400,'The proposed file repeats the same statement throughout. Edit manually or review a different request.');
}

export function coordinatedChange(op:string,a:Data,scope:string[],ctx:Data,workspace:Workspace,links:Links):Data{
  expected(a.expectedTaskRevision,ctx.taskRevision);
  if(!Array.isArray(a.fileIds)||a.fileIds.length<1||a.fileIds.length>6||new Set(a.fileIds).size!==a.fileIds.length)
    fail(400,'Select one to six distinct implementation files.');
  const instruction=a.instruction===undefined?undefined:textField(a.instruction,400);
  const {design,designs,requirements}=links;
  const drafts=new Set<string>();
  const files=a.fileIds.map(key=>{
    const row=workspace.open(id(key));
    if(!['source','test','contract'].includes(row.kind)||row.conflict)fail(409,'Choose current snapshots without base conflicts.');
    const {fileId,kind,name,revision,draftRevision,baseDigest,text}=row;
    if(row.changed)drafts.add(fileId);
    return {fileId,kind,name,revision,draftRevision,baseDigest,text};
  });
  // Only the requirement selected for this request may enter the model
  // context. A prior draft link is inherited privately at delivery time.
  const requirement=links.requirement?.file,citation=links.requirement?.citation;
  if(Buffer.byteLength(JSON.stringify([files,requirement]))>180000)tooLarge();
  const selection=a.focus===undefined?undefined:focusedRegions(a.focus,files);
  if(selection&&a.repairKey!==undefined)fail(400,'A focused change cannot use a whole-file correction.');
  const focus=selection?.focus;
  const basis=digest([focus?'delivery.change.focus.v1':'delivery.change.v1',scope,String(ctx.taskRevision),files,
    requirement??null,instruction??null,...(design?[design.pin]:[]),...(citation?[citation]:[]),...(focus?[focus]:[])]);
  const modelRequest=op==='delivery.changeOpen'||a.proposal!==undefined?
    requestFor(files,requirement,instruction,design,selection):undefined;
  if(op==='delivery.changeOpen')return {version:1,basis,files,requirement,modelRequest,...(focus&&{focus}),...(design&&{design})};
  if(a.basis!==basis)stale();
  const save=op==='delivery.changeSave';
  if(a.proposal!==undefined&&(save||a.edits!==undefined||!modelRequest))fail(400,'Review the selected files and exact changes first.');
  const edits=a.proposal===undefined?a.edits:modelEdits(a.proposal,files,selection);
  if(!Array.isArray(edits)||edits.length!==files.length)fail(400,'Provide one replacement for each selected file.');
  const replacements=new Map<string,string>();
  for(const edit of edits){
    if(!isRecord(edit))fail(400,'Invalid edit.');
    only(edit,'fileId text');
    const key=id(edit.fileId);
    if(replacements.has(key))fail(400,'Repeated file in the change.');
    replacements.set(key,textField(edit.text,64000,true));
  }
  if(selection){
    // The reconstructed full files must fit a subsequent private save.
    // Leave room for scope, design selection and the request envelope.
    if(Buffer.byteLength(JSON.stringify(edits))>240000)tooLarge();
    for(const [index,file] of files.entries()){
      const proposed=replacements.get(file.fileId);
      if(proposed===undefined)fail(400,'The selected files and replacements differ.');
      const region=selection.regions[index];
      const fragment=regionFragment(region,proposed);
      if(a.proposal!==undefined){
        if(sensitiveModelInput(fragment))fail(400,'Remove sensitive text from the proposed lines.');
        repeatedProposal(region.text,fragment);
      }
    }
  }
  if(a.proposal!==undefined){
    const seen=new Map<string,string>();
    for(const file of files){
      const proposed=replacements.get(file.fileId);
      if(proposed===undefined)fail(400,'Missing replacement.');
      const key=proposed.trim();
      repeatedProposal(file.text,proposed);
      if(seen.has(key)&&seen.get(key)!==file.text.trim())
        fail(400,'The model returned identical contents for distinct files. Review the files separately or edit manually.');
      seen.set(key,file.text.trim());
    }
  }
  const changes=files.map(file=>{
    if(!replacements.has(file.fileId))fail(400,'The selected files and replacements differ.');
    const input={fileId:file.fileId,baseDigest:file.baseDigest,expectedRevision:file.draftRevision,
      expectedTaskRevision:a.expectedTaskRevision,text:replacements.get(file.fileId)!};
    const {diff,checks}=workspace.handle('file.previewEdit',input);
    if(a.proposal!==undefined&&sensitiveModelInput(input.text))fail(400,'Remove sensitive text from the proposed change.');
    const refresh=(design||citation)&&!diff&&drafts.has(file.fileId);
    const designRefresh=refresh&&design&&!designs.matches(file.fileId,design.pin);
    const requirementRefresh=refresh&&citation&&!requirements.matches(file.fileId,citation);
    return {input,preview:{fileId:file.fileId,name:file.name,kind:file.kind,text:input.text,diff,checks,
      ...(designRefresh&&{designRefresh:true}),...(requirementRefresh&&{requirementRefresh:true})}};
  });
  const previews=changes.map(row=>row.preview);
  if(Buffer.byteLength(JSON.stringify(previews))>480000)tooLarge();
  const changed=changes.filter(row=>row.preview.diff||row.preview.designRefresh||row.preview.requirementRefresh);
  if(!changed.length)fail(400,'The submitted files are unchanged.');
  const previewDigest=digest(['delivery.change.review.v1',basis,previews]);
  if(!save)return {version:1,basis,previewDigest,files:previews,...(focus&&{focus})};
  if(a.previewDigest!==previewDigest)stale();
  if(changed.some(row=>row.preview.checks.issues.length))fail(409,'Resolve static issues before saving the coordinated change.');
  // The RPC transaction covers every compare-and-save and its single request
  // receipt. No filesystem, checkout or test runner is reachable here.
  const saved=changed.map(({input})=>workspace.handle('file.saveDraft',input));
  if(design)designs.attach(saved,design,new Map(files.map(file=>[file.fileId,snapshotEvidenceId(file,ctx.sessionId)])));
  if(citation)requirements.attach(saved,citation);
  return {version:1,status:'saved',files:saved};
}
