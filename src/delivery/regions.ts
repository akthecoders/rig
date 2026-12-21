import {fail,id,isRecord,only,textField} from '../contracts.ts';

// A closed vocabulary keeps an arbitrary extension or logical path from
// becoming provider context. A language hint makes no claim of validation.
const extensions={
  ts:'ts',tsx:'tsx',mts:'mts',cts:'cts',js:'js',jsx:'jsx',mjs:'mjs',cjs:'cjs',
  py:'python',pyi:'python',go:'go',swift:'swift',rs:'rust',java:'java',kt:'kotlin',kts:'kotlin',
  cs:'csharp',c:'c',cpp:'cpp',cc:'cpp',cxx:'cpp',hpp:'cpp',rb:'ruby',php:'php',sql:'sql',
  json:'json',html:'html',htm:'html',css:'css',yaml:'yaml',yml:'yaml',txt:'text'
} as const;
export type CodeLanguage=typeof extensions[keyof typeof extensions];
const languages=new Set<string>(Object.values(extensions));
export function isCodeLanguage(value:unknown):value is CodeLanguage{
  return typeof value==='string'&&languages.has(value);
}
export function codeLanguage(name:string):CodeLanguage{
  const suffix=/\.([a-z]+)$/i.exec(name)?.[1].toLowerCase();
  return suffix&&Object.hasOwn(extensions,suffix)?extensions[suffix as keyof typeof extensions]:'text';
}

type Region={prefix:string;text:string;suffix:string;ending:string};
function lineEnding(text:string){
  if(/\r(?!\n)|[\u0085\u2028\u2029]/u.test(text)||text.includes('\r')&&/(?:^|[^\r])\n/.test(text))
    fail(400,'Use consistent LF or CRLF line endings for a focused change.');
  return text.includes('\r')?'\r\n':'\n';
}

// Ranges refer to the saved draft, never editor display rows. The final
// newline belongs to the preceding line. An empty target has one empty slot.
export function focusedRegions(input:unknown,files:{fileId:string;text:string}[]){
  if(!isRecord(input))fail(400,'Choose a focused line range for every selected file.');
  only(input,'version ranges');
  if(input.version!==1||!Array.isArray(input.ranges)||input.ranges.length!==files.length)
    fail(400,'Choose one line range for each file in selection order.');
  const regions:Region[]=[];
  const ranges=files.map(({fileId,text},i)=>{
    const range=input.ranges[i];
    only(range,'fileId startLine endLine');
    const {startLine,endLine}=range;
    if(id(range.fileId)!==fileId||!Number.isSafeInteger(startLine)||!Number.isSafeInteger(endLine)||
       startLine<1||startLine>endLine)fail(400,'Use ordered line numbers starting at one for the selected file.');
    const ending=lineEnding(text);
    const starts=[0];
    for(let n=0;n<text.length-1;n++)if(text[n]==='\n')starts.push(n+1);
    if(endLine>starts.length)fail(400,'The selected range extends beyond the saved file.');
    const start=starts[startLine-1],end=starts[endLine]??text.length;
    regions.push({prefix:text.slice(0,start),text:text.slice(start,end),suffix:text.slice(end),ending});
    return {fileId,startLine,endLine};
  });
  return {focus:{version:1 as const,ranges},regions};
}

// Only model responses contain fragments. Reassemble by offset-derived
// boundaries even when several sections contain identical lines.
export function assembleRegion(region:Region,fragment:unknown){
  const text=textField(fragment,24000,true);
  const ending=lineEnding(text);
  return region.prefix+(ending===region.ending?text:text.replaceAll(ending,region.ending))+region.suffix;
}

// Both private manual edits and the eventual save carry full file text.
// Verify both boundaries without normalizing any of the reviewed bytes.
export function regionFragment(region:Region,candidate:string){
  const {prefix,text,suffix,ending}=region;
  const end=candidate.length-suffix.length;
  if(end<prefix.length||!candidate.startsWith(prefix)||!candidate.endsWith(suffix))
    fail(400,'Keep edits inside the selected lines or reopen a whole-file change.');
  const fragment=candidate.slice(prefix.length,end);
  if(fragment===text)return fragment;
  if(!fragment.trim())fail(400,'Provide replacement lines. Use a whole-file change for deletion.');
  const actual=lineEnding(fragment);
  if(fragment.includes('\n')&&actual!==ending||text&&fragment.endsWith('\n')!==text.endsWith('\n'))
    fail(400,'Preserve the selected line endings and final newline.');
  return fragment;
}
