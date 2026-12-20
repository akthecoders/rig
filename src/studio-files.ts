import type {Data} from './contracts.ts';
import type {Action} from './studio-terminal.ts';

const help=[
  'Files        /files [NAME]   /file N   /file-text   /file-diff   /file-compare',
  'Snapshot     /file-import KIND ["name","text"]   /file-replace "text"   /file-remove confirm',
  'Folder       /folder   /folder-allow confirm   /folder-list   /folder-open N   /folder-up   /folder-close',
  'Folder save  /folder-import KIND   /folder-replace confirm (after opening and reviewing a file)',
  'Draft        /file-save "text"   /file-edit START:END "text"   /file-rebase "text"   /file-discard',
  'Text         Use JSON strings for exact text, such as "line\\r\\n". Ranges are zero-based Unicode character offsets.',
  'Kinds        source, test, contract, ticket, ci, release, metrics, logs, pager, directory, decision'
];
const commands=new Set(['/files','/file','/file-text','/file-diff','/file-compare','/file-import','/file-replace',
  '/file-save','/file-edit','/file-rebase','/file-discard','/file-remove',
  '/folder','/folder-allow','/folder-list','/folder-open','/folder-up','/folder-close','/folder-import','/folder-replace']);
const kinds=new Set(['source','test','contract','ticket','ci','release','metrics','logs','pager','directory','decision']);

export function isFileCommand(command:string){return commands.has(command)}
export const fileHelp=help;

function json(input:string):unknown{
  try{return JSON.parse(input)}
  catch{throw Error('Use JSON quoting for file input. Use /help for the file commands.')}
}
function exactText(input:string){
  const result=json(input);
  if(typeof result!=='string'||!result.isWellFormed())throw Error('Use a well-formed JSON string for file text.');
  return result;
}

export function studioFiles(
  scoped:(operation:string,input?:Data)=>Promise<Data>,
  currentTaskRevision:()=>Promise<string>,
  say:(...parts:unknown[])=>void
){
  let files:Data[]=[],file:Data|undefined;
  let compared:{fileId:string;baseDigest:string;draftRevision:string;taskRevision:string}|undefined;
  let folderPrompt:Data|undefined, folderGrant:Data|undefined, folderListing:Data|undefined;
  let folderReview:{preview:Data;base?:Data}|undefined;
  let folderTimer:ReturnType<typeof setTimeout>|undefined;
  const details=(row:Data)=>[row.name,'·',row.kind,'· snapshot v'+row.revision,
    row.hasDraft?'· draft v'+row.draftRevision:'',row.conflict?'· needs comparison':''];
  const printText=(label:string,text:string)=>say(label,JSON.stringify(text));
  let lastView:'editor'|'diff'|undefined;
  function hideObservation(){lastView=undefined}
  function observation(){
    if(!file||file.conflict||!lastView)return;
    const focus=lastView==='diff'?'sourceDiff':'sourceEditor';
    return {version:1,surface:'task',focus,controls:['files',focus],file:{id:file.fileId,
      revision:file.revision,draftRevision:file.draftRevision,view:lastView,start:0,length:0}};
  }
  async function open(fileId:string,expected?:Data){
    hideObservation();
    const next=await scoped('file.open',{fileId});
    if(expected&&(next.revision!==expected.revision||next.draftRevision!==expected.draftRevision))
      throw Error('The snapshot changed. Reopen the current file.');
    file=next;
    compared=undefined;
    if(expected?.kind==='fileDiff')return command('/file-diff','',expected);
    lastView='editor';
    say(...details(next));
    printText('Text',next.text);
  }
  function clearFolder(){
    const prior=folderGrant;
    folderPrompt=folderGrant=folderListing=folderReview=undefined;
    clearTimeout(folderTimer);
    folderTimer=undefined;
    return prior;
  }
  async function revokeFolder(){
    const prior=clearFolder();
    if(prior)await scoped('folder.revoke',{grantId:prior.grantId});
  }
  async function listFolder(grantId:string,directoryId:string){
    folderReview=undefined;
    folderListing=await scoped('folder.list',{grantId,directoryId});
    const entries=folderListing.entries as Data[];
    entries.forEach((entry,i)=>say(i+1,entry.kind,entry.name));
    if(!entries.length)say('No available files or folders.');
    if(folderListing.truncated)say('The folder listing reached its limit.');
    if(entries.length)say('Use /folder-open N to enter a folder or review a file.');
    if(folderListing.parentDirectoryId)say('Use /folder-up to return to the parent folder.');
  }
  async function folderCommand(cmd:string,arg:string){
    if(cmd==='/folder'){
      await revokeFolder();
      folderPrompt=await scoped('folder.prompt');
      say('Project folder',JSON.stringify(folderPrompt.root));
      say('Use /folder-allow confirm to allow reads for five minutes in this task.');
      return;
    }
    if(cmd==='/folder-close'){
      await revokeFolder();
      say('Folder access ended.');
      return;
    }
    if(cmd==='/folder-allow'){
      if(!folderPrompt||arg!=='confirm')throw Error('Use /folder to review the path, then /folder-allow confirm.');
      const {consentId}=folderPrompt;
      folderPrompt=undefined;
      folderGrant=await scoped('folder.grant',{consentId});
      folderTimer=setTimeout(clearFolder,Math.max(0,Date.parse(folderGrant.expiresAt)-Date.now())).unref();
      return listFolder(folderGrant.grantId,folderGrant.rootDirectoryId);
    }
    if(!folderGrant||Date.now()>=Date.parse(folderGrant.expiresAt)){
      clearFolder();
      throw Error('Use /folder to review and allow access.');
    }
    const {grantId}=folderGrant;
    if(cmd==='/folder-list')return listFolder(grantId,folderListing?.directoryId??folderGrant.rootDirectoryId);
    if(cmd==='/folder-up'){
      const parent=folderListing?.parentDirectoryId;
      if(!parent)throw Error('This is the project folder.');
      return listFolder(grantId,parent);
    }
    if(cmd==='/folder-open'){
      const entry=folderListing?.entries[Number(arg)-1];
      if(!/^[1-9]\d*$/.test(arg)||!entry)throw Error('Choose an entry number from /folder-list.');
      folderReview=undefined;
      if(entry.kind==='directory')return listFolder(grantId,entry.entryId);
      const preview=await scoped('folder.preview',{grantId,entryId:entry.entryId});
      const current=await scoped('file.list');
      const match=(current.files as Data[]).find(row=>row.name===preview.name);
      const base=match?await scoped('file.open',{fileId:match.fileId}):undefined;
      if(folderGrant?.grantId!==grantId)throw Error('Folder access expired.');
      folderReview={preview,base};
      say('Review',preview.name);
      if(base)printText('Current imported base v'+base.revision,base.base);
      printText('Checkout text',preview.text);
      if(base){
        if(base.hasDraft)say('Replacing this base will require review of the saved draft.');
        say('Use /folder-replace confirm to update the imported base.');
      }else say('Use /folder-import KIND to save this reviewed snapshot.');
      return;
    }
    const reviewed=folderReview;
    if(!reviewed)throw Error('Use /folder-open N to review a file first.');
    const {base,preview}=reviewed;
    if(base?(cmd!=='/folder-replace'||arg!=='confirm'):(cmd!=='/folder-import'||!kinds.has(arg)))
      throw Error(base?'Use /folder-replace confirm after reviewing both versions.':'Use /folder-import KIND with a supported kind.');
    const replacement=base?{fileId:base.fileId,baseDigest:base.baseDigest,expectedRevision:base.revision}:{};
    folderReview=undefined;
    const result=await scoped('folder.import',{grantId,previewId:preview.previewId,version:preview.version,kind:base?.kind??arg,...replacement});
    await revokeFolder().catch(()=>{});
    return open(result.fileId);
  }
  async function command(cmd:string,arg:string,expected?:Data):Promise<void>{
    const comparisonVisible=lastView==='diff';
    hideObservation();
    if(cmd.startsWith('/folder'))return folderCommand(cmd,arg);
    if(cmd==='/files'){
      const result=await scoped('file.list');
      const query=arg.toLowerCase();
      files=(result.files as Data[]).filter(row=>row.name.toLowerCase().includes(query));
      files.forEach((row,i)=>say(i+1,...details(row)));
      say(files.length?'Use /file N to open.':query?'No snapshot matches this name.':'No snapshots. Use /file-import KIND ["name","text"].');
      return;
    }
    if(cmd==='/file-import'){
      const split=arg.search(/\s/),kind=arg.slice(0,split);
      if(split<0||!kinds.has(kind))throw Error('Use /file-import KIND ["name","text"] with a supported kind.');
      const pair=json(arg.slice(split).trim());
      if(!Array.isArray(pair)||pair.length!==2||!pair.every(value=>typeof value==='string'&&value.isWellFormed()))
        throw Error('Use two JSON strings in an array for the name and text.');
      const [name,text]=pair;
      const result=await scoped('file.import',{name,kind,text});
      return open(result.fileId);
    }
    if(cmd==='/file'){
      const row=files[Number(arg)-1];
      if(!/^[1-9]\d*$/.test(arg)||!row)throw Error('Choose a snapshot number from /files.');
      return open(row.fileId);
    }
    if(!file)throw Error('Open a snapshot with /files then /file N.');
    const {fileId,baseDigest,revision,draftRevision}=file;
    if(cmd==='/file-text')return open(fileId);
    if(cmd==='/file-diff'||cmd==='/file-compare'){
      compared=undefined;
      file=await scoped('file.open',{fileId});
      if(expected&&(file.revision!==expected.revision||file.draftRevision!==expected.draftRevision))
        throw Error('The snapshot changed. Reopen the current file.');
      const result=await scoped('file.diff',{fileId});
      const latest=await scoped('file.open',{fileId});
      if(latest.baseDigest!==file.baseDigest||latest.revision!==file.revision||latest.draftRevision!==file.draftRevision)
        throw Error('The snapshot or draft changed. Review the current file again.');
      say(...details(file));
      if(result.conflict||file.conflict){
        printText('Original snapshot',file.originalBase);
        printText('Current snapshot',file.base);
        printText('Saved draft',file.text);
      }
      lastView='diff';
      for(const line of result.diff.split('\n'))say(line.replace(/\r/g,'\\r'));
      if(cmd==='/file-compare'&&file.conflict){
        compared={fileId,baseDigest:file.baseDigest,draftRevision:file.draftRevision,taskRevision:await currentTaskRevision()};
        say('Resolve against the current snapshot with /file-rebase "text".');
      }
      return;
    }
    if(cmd==='/file-discard'){
      await scoped('file.discardDraft',{fileId,baseDigest,expectedRevision:draftRevision});
      return open(fileId);
    }
    if(cmd==='/file-remove'){
      if(arg!=='confirm')throw Error('Use /file-remove confirm to remove the selected snapshot, '+file.name+'.');
      await scoped('file.remove',{fileId,baseDigest,expectedRevision:revision});
      file=compared=undefined;
      return command('/files','');
    }
    if(cmd==='/file-replace'){
      await scoped('file.replace',{fileId,baseDigest,expectedRevision:revision,text:exactText(arg)});
      return open(fileId);
    }
    let text:string;
    if(cmd==='/file-edit'){
      const match=/^(\d+):(\d+)\s+(.+)$/.exec(arg);
      if(!match)throw Error('Use /file-edit START:END "text".');
      const from=Number(match[1]),to=Number(match[2]),chars=Array.from(file.text as string);
      if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from>to||to>chars.length)
        throw Error('The range is outside the opened text.');
      text=chars.slice(0,from).join('')+exactText(match[3])+chars.slice(to).join('');
    }else text=exactText(arg);
    const rebase=cmd==='/file-rebase';
    if(rebase&&(!comparisonVisible||!compared||compared.fileId!==fileId||compared.baseDigest!==baseDigest||compared.draftRevision!==draftRevision))
      throw Error('Use /file-compare before resolving a conflict.');
    if(file.conflict&&!rebase)throw Error('Use /file-compare to review the changed snapshot.');
    const expectedTaskRevision=rebase?compared!.taskRevision:await currentTaskRevision();
    compared=undefined;
    await scoped('file.saveDraft',{fileId,baseDigest,expectedRevision:draftRevision,expectedTaskRevision,text,...(rebase?{rebase:true}:{})});
    return open(fileId);
  }
  function actions():Action[]{
    const actions:Action[]=[
      {cmd:'/files',label:'List source snapshots'},
      {cmd:'/file-import',label:'Import kind and JSON array of name and text',edit:'source ["name",""]'}
    ];
    files.forEach((row,i)=>actions.push({cmd:'/file '+(i+1),label:row.name+' · '+row.kind}));
    if(file){
      actions.push({cmd:'/file-text',label:'Read exact text'},
        {cmd:'/file-diff',label:'Show unified diff'},
        {cmd:'/file-replace',label:'Replace snapshot from a JSON string'});
      if(file.conflict){
        actions.push({cmd:'/file-compare',label:'Compare the original snapshot, current snapshot and draft'});
        if(lastView==='diff'&&compared)actions.push({cmd:'/file-rebase',label:'Save the resolved text as a JSON string'});
      }else actions.push({cmd:'/file-edit',label:'Edit a range with START:END and a JSON string'},
        {cmd:'/file-save',label:'Save draft from a JSON string'});
      if(file.hasDraft)actions.push({cmd:'/file-discard',label:'Discard this session’s file draft'});
      else actions.push({cmd:'/file-remove',label:'Remove the selected snapshot with confirm'});
    }
    return actions;
  }
  return {command,actions,revokeFolder,open,observation,hideObservation};
}
