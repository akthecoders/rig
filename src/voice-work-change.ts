import {fail,stale,type Data} from './contracts.ts';
import {sensitive} from './local-search.ts';
import type {VoiceWork,VoiceResult} from './voice-work.ts';

type Selection={fileIds:string[];instruction:string;expectedTaskRevision:string};
type Draft={connected?:'primary'|'fallback';selection:Selection;basis:string;previewDigest:string;files:Data[];check:Data;repair?:{key:string;expiresAt:number}};
export const expiredCorrection='The correction expired. No files were saved. Say list files and request a fresh coordinated draft.';

function findings(draft:Draft){
  const {check,files}=draft;
  const diagnostics:string[]=check.findings.map((f:Data)=>
    f.status+' TS'+f.code+' in '+f.name+' line '+f.line+', column '+f.column+'. '+f.message);
  const problems=files.filter(f=>f.checks.status!=='clear').map(f=>
    f.name+'. '+(f.checks.issues.join(' ')||f.checks.summary));
  const clean=check.status==='clear'&&!!check.checkDigest&&!problems.length;
  const next=clean?'Say save coordinated draft to review the private changes.':
    draft.repair?(Date.now()>=draft.repair.expiresAt?expiredCorrection:'Say fix type errors to review one correction.'):'Review the selection manually in Files.';
  const summary=[check.summary,diagnostics[0],problems[0],'No project tests ran.',next].filter(Boolean).join(' ');
  const detail=[check.compiler,check.summary,...diagnostics,...(check.truncated?['Additional findings omitted.']:[]),...problems,
    'No project code or tests ran.',...files.map(f=>f.diff||f.name+' unchanged.')].join('\n');
  return {summary,detail,clean};
}

function inspect(draft:Draft):VoiceResult{
  const {summary,detail}=findings(draft);
  const changed=draft.files.filter(f=>f.diff).map(f=>f.name);
  const source=draft.connected==='fallback'?'Connected Code fallback. ':draft.connected?'Connected Code. ':'';
  return {summary:source+'Proposed changes to '+changed.join(' and ')+'. '+summary,detail,tab:'files',
    ...(draft.connected&&{workCodeAnswer:true as const})};
}

export async function coordinatedDraft(w:VoiceWork,action:'propose'|'inspect'|'repair'|'save'|'discard',selection?:Selection):Promise<VoiceResult>{
  const prior=w.state.coordinated as Draft|undefined;
  if(!selection&&!prior)return {summary:'No coordinated draft. List files, then draft code for files one and two saying what to change.'};
  if(action==='discard'){
    delete w.state.coordinated;
    return {summary:'Discarded the proposed coordinated change. Saved drafts are unchanged.'};
  }
  const repair=action==='repair';
  const grant=repair?prior?.repair:undefined;
  if(repair&&!grant)return {summary:'No eligible correction remains. Review the TypeScript checks in Files.'};
  const input=selection??prior!.selection;
  const fields={...input,...(grant&&{repairKey:grant.key})};
  function currentGrant(){
    if(grant&&Date.now()>=grant.expiresAt){
      delete prior!.repair;
      fail(400,expiredCorrection);
    }
  }
  async function read(op:string,args:Data){
    currentGrant();
    try{return await w.call(op,args)}
    catch(error){
      // The daemon's monotonic deadline can arrive before the displayed
      // wall-clock expiry. Never retry a request with a consumed key.
      if(!grant||!(error instanceof Error)||!('code' in error)||error.code!=='STALE_REVISION')throw error;
      if((await w.call('delivery.changeOpen',input)).basis!==prior!.basis)throw error;
      delete prior!.repair;
      fail(400,'This correction is no longer available. List files and request a fresh coordinated draft.');
    }
  }
  const opened=await read('delivery.changeOpen',fields);
  if(!selection&&opened.basis!==prior!.basis)stale();
  if(action==='inspect')return inspect(prior!);
  if(action==='save'){
    const draft=prior!;
    const {clean,detail,summary:status}=findings(draft);
    if(!clean)return {summary:'Saving by voice requires clear type and syntax checks. '+status,detail,
      ...(draft.connected&&{workCodeAnswer:true as const})};
    const files=draft.files.filter(f=>f.diff);
    if([...opened.files,...files].some(f=>/\r(?!\n)/.test(f.text)))
      return {summary:'Review bare carriage returns in Files before saving.',detail};
    const edits=draft.files.map(({fileId,text})=>({fileId,text}));
    const save={...input,basis:draft.basis,previewDigest:draft.previewDigest,edits};
    const summary='TypeScript and syntax checks clear for this selection. No project tests ran.';
    return w.review('Save private coordinated draft.',detail,
      {op:'delivery.changeSave',summary,files,save,checkDigest:draft.check.checkDigest},async()=>{
        const saved=await w.call('delivery.changeSave',save);
        delete w.state.coordinated;
        // A single-file undo can no longer describe the last voice save.
        delete w.state.artifacts.undo;
        return {summary:'Saved private '+(files.length===1?'draft':'drafts')+' for '+files.map(f=>f.name).join(' and ')+'. No checkout changed.',
          refresh:true,tab:'files',display:{kind:'file',fileId:files[0].fileId,revision:opened.files.find((f:Data)=>f.fileId===files[0].fileId).revision,
            draftRevision:saved.files[0].revision}};
      });
  }

  const code=w.reviewedCode?.();
  if(!code)return {summary:'Enable connected Code for this voice session, choose built-in Code in Settings, or review a request manually in Files.'};
  const request=opened.modelRequest;
  if(!request)return {summary:'Use smaller selections without sensitive values, or edit the files manually.'};
  // In a repair the reviewed input is the failed proposal, not the base.
  // Require the exact selected source slots before presenting either request.
  const files:Data[]=repair?prior!.files:opened.files;
  const targets=files.map(({text,kind},i)=>({slot:i+1,kind,text}));
  if(request.format!=='coordinated-v1'||request.context!==JSON.stringify({targets})||
    files.length<1||files.length>6||files.length!==input.fileIds.length||files.some((f,i)=>f.fileId!==input.fileIds[i]||f.kind!=='source'))stale();
  const {plan}=code;
  const label=(repair?'Request one correction':'Request a coordinated draft')+
    (plan?' from connected Code.':' from on-device Code, '+code.model+'.');
  const contents=[request.text,...files.map((f,i)=>'Source '+(i+1)+' · '+f.name+'\n'+f.text)].join('\n\n');
  if(sensitive(contents))return {summary:'Review sensitive text manually in Files. No model was called.'};
  const destination=plan?['Send the instruction and the contents of '+files.length+' selected '+(files.length===1?'file.':'files.')+' File labels stay here.',
    'Primary · '+plan.model+' · '+plan.destination,plan.fallback?
      'If unavailable, send the same request to '+plan.fallback.model+' · '+plan.fallback.destination:'No fallback.']:[];
  const detail=[label,...destination,'No files will be saved.',contents].join('\n\n');
  currentGrant();
  return w.review(label,detail,{op:'voice.coordinated',plan,request,files,fields,basis:opened.basis,repairExpiresAt:grant?.expiresAt},async()=>{
    // Consume a single repair attempt even if the response cannot be parsed.
    currentGrant();
    if(repair)delete prior!.repair;
    const {text:proposal,usedFallback}=await code.generate(request);
    const result=await read('delivery.changePreview',{...fields,basis:opened.basis,proposal});
    if(!result.typeCheck||result.basis!==opened.basis)stale();
    const {repair:correction,...check}=result.typeCheck;
    const draft:Draft={selection:input,basis:result.basis,previewDigest:result.previewDigest,
      ...(plan&&{connected:usedFallback?'fallback':'primary'}),
      files:result.files,check,...(!repair&&correction?.key&&Number.isSafeInteger(correction.expiresAt)&&
        {repair:{key:correction.key,expiresAt:correction.expiresAt}})};
    if(sensitive(findings(draft).detail))return {summary:'The result may contain sensitive text. I discarded the new proposal. No files were saved.'};
    w.state.coordinated=draft;
    return inspect(draft);
  });
}
