import type {Data} from './contracts.ts';
type Call=(op:string,input?:Data)=>Promise<Data>;
// Stage writes are explicit. A prior read token binds a decision to the
// exact displayed revision. No automatic acceptance from a model response.
export function studioJourney(call:Call,say:(...parts:unknown[])=>void){
  let viewed:Data|undefined;
  function show(result:Data){
    viewed=result;
    if(!result.kind){say('Start with /journey start TICKET_FILE_ID. Use /proposal-files to see snapshot IDs.');return}
    say('Journey ·',result.kind,'· revision',result.revision);
    for(const entry of result.stages){
      say(entry.stage,'·',entry.status);
      if(entry.status==='waiting'&&!entry.analysis)continue;
      if(entry.nextAction)say(entry.nextAction);
      for(const q of entry.questions??[])say('?',q);
      if(entry.testingEvidence)say('Test evidence ·',entry.testingEvidence.status,'·',entry.testingEvidence.reason);
      if(entry.text)say(entry.text);
      if(entry.analysis?.text)say(entry.analysis.text);
      for(const diff of entry.diffs??[])for(const line of diff.diff.split('\n'))say(line);
      for(const blocker of entry.blockers??[])say('!',blocker);
      if(entry.reviewToken)say('Review /journey accept',entry.stage,'[note] or /journey revise',entry.stage,'NOTE');
    }
    say('Submit /journey submit STAGE {"text":"…","fileIds":[]}. Testing and critique need verdict. Evidence, diagnosis and critique use the latest reviewed proposal.');
  }
  return async(arg:string,task:Data,proposal:Data|undefined)=>{
    if(!arg||arg==='show')return show(await call('journey.get'));
    if(!viewed)throw Error('Use /journey to inspect the latest state first.');
    const expectedRevision=viewed.revision;
    const match=/^(start|submit|accept|revise) (\S+)(?:\s+([\s\S]+))?$/.exec(arg);
    if(!match)throw Error('Use /journey, start, submit, accept or revise.');
    const [,action,stage,rest]=match;
    const token=viewed.stages.find((s:Data)=>s.stage===stage)?.reviewToken;
    viewed=undefined;
    if(action==='start'){
      if(expectedRevision!=='0'&&rest!=='restart')throw Error('Restarting clears later approvals. Review /journey, then use /journey start FILE_ID restart.');
      return show(await call('journey.start',{expectedRevision,expectedTaskRevision:task.taskRevision,
        ticketFileId:stage,kind:task.kind==='incident'?'incident':'feature'}));
    }
    if(action==='submit'){
      const {text,fileIds,verdict}=JSON.parse(rest||'{}');
      return show(await call('journey.submit',{stage,expectedRevision,text,fileIds,verdict,
        investigationId:['diagnosis','evidence','critique'].includes(stage)?proposal?.cardId:undefined}));
    }
    if(!token)throw Error('Review a pending proposal first.');
    return show(await call('journey.review',{stage,expectedRevision,decision:action,reviewToken:token,note:rest}));
  };
}
