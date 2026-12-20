import {stripTypeScriptTypes} from 'node:module';
import {Script} from 'node:vm';

type SyntaxResult={available:boolean;summary:string;issue?:string;syntaxError?:boolean};
const malformedJson={available:true,syntaxError:true,summary:'JSON syntax checked.',issue:'The candidate contains malformed JSON.'};

function checkJson(text:string):SyntaxResult{
  if(Buffer.byteLength(text)>48*1024)return {available:false,summary:'JSON exceeds the 48 KiB syntax check limit.'};
  // Walk strings as units. Decoding each member name catches escaped-equivalent
  // keys, which would otherwise be discarded by JSON.parse.
  const frames:(Set<string>|null)[]=[];
  let duplicate=false;
  try{
    for(let i=0;i<text.length;i++){
      const ch=text[i];
      if(ch==='{'||ch==='['){
        if(frames.length>=64)return {available:false,summary:'JSON exceeds the 64-level nesting limit.'};
        frames.push(ch==='{'?new Set():null);
      }else if(ch==='}'||ch===']')frames.pop();
      else if(ch==='"'){
        const start=i;
        for(i++;i<text.length&&text[i]!=='"';i++)if(text[i]==='\\')i++;
        if(i>=text.length)return malformedJson;
        const keys=frames.at(-1);
        if(!keys)continue;
        let next=i+1;
        while(next<text.length&&/\s/.test(text[next]))next++;
        if(text[next]!==':')continue;
        const key=JSON.parse(text.slice(start,i+1)) as string;
        if(keys.has(key))duplicate=true;
        keys.add(key);
      }
    }
    JSON.parse(text);
  }catch{return malformedJson}
  return {available:true,summary:'Checked JSON syntax and duplicate member names.',
    ...(duplicate&&{issue:'A JSON object contains a duplicate member name.'})};
}

function checkTypeScript(text:string):SyntaxResult{
  // Conservative work bound independent of lexical interpretation. Count
  // punctuation even inside comments and strings, before invoking the parser.
  if(Buffer.byteLength(text)>12*1024)return {available:false,summary:'TypeScript exceeds the 12 KiB syntax check limit.'};
  let units=0;
  for(const _ of text.matchAll(/[A-Za-z0-9_$]+|[^\s]/gu)){
    if(++units>256)return {available:false,summary:'TypeScript exceeds the syntax check complexity limit.'};
  }
  try{
    // Use the common strip-only grammar across supported Node versions.
    // A transform-only construct is unsupported, not a syntax failure.
    stripTypeScriptTypes(text);
    return {available:true,summary:'Checked TypeScript syntax with the Node parser.'};
  }catch(error){
    if(error instanceof Error&&'code' in error&&error.code==='ERR_INVALID_TYPESCRIPT_SYNTAX')
      return {available:true,syntaxError:true,summary:'Checked TypeScript syntax with the Node parser.',issue:'The Node parser rejected the candidate TypeScript syntax.'};
    return {available:false,summary:'The Node parser could not check this TypeScript input.'};
  }
}

function checkJavaScript(text:string):SyntaxResult{
  if(Buffer.byteLength(text)>12*1024)return {available:false,summary:'JavaScript exceeds the 12 KiB syntax check limit.'};
  let units=0;
  for(const _ of text.matchAll(/[A-Za-z0-9_$]+|[^\s]/gu)){
    if(++units>2048)return {available:false,summary:'JavaScript exceeds the syntax check complexity limit.'};
  }
  const summary='Checked classic JavaScript syntax with the Node parser.';
  try{
    // Constructing a Script compiles script grammar without evaluating it.
    new Script(text);
    return {available:true,summary};
  }catch(error){
    // A .js name does not say which grammar the host chose. A script parse
    // error near module or wrapper syntax cannot establish invalid JavaScript.
    if(!(error instanceof SyntaxError)||/\b(?:import|export|await|using)\b/.test(text)||
      /illegal return|new\.target/i.test(error.message))
      return {available:false,summary:'Could not establish classic JavaScript syntax for this input.'};
    return {available:true,syntaxError:true,summary,issue:'The Node parser rejected the candidate JavaScript syntax.'};
  }
}

const credential=/\b(?:(?:AKIA|ASIA)[A-Z0-9]{16}|gh[pousr]_[a-zA-Z0-9_]{30,255}|github_pat_[a-zA-Z0-9_]{30,255}|xox[baprs]-[a-zA-Z0-9-]{16,255}|glpat-[a-zA-Z0-9_-]{20,255})\b/g;

// Retained snapshots may predate the current checks. Inspect each proposed
// transmission independently before starting either role.
export function sensitiveModelInput(value:string){
  return !!value.match(credential)||
    /-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:password|passwd|client[_-]?secret|secret|access[_-]?token|api[_-]?key|refresh[_-]?token)["']?\s*[:=]\s*["']?[^\s"'`,}]{8}|\b(?:bearer|basic)\s+[a-z0-9._~+\/=-]{12,}/i.test(value);
}

function addedCredential(before:string,after:string){
  const previous=new Map<string,number>();
  for(const [token] of before.matchAll(credential))previous.set(token,(previous.get(token)??0)+1);
  for(const [token] of after.matchAll(credential)){
    const count=previous.get(token)??0;
    if(!count)return true;
    previous.set(token,count-1);
  }
  return false;
}

export function checkSource(name:string,before:string,candidate:string){
  const issues:string[]=[];
  if(/^(?:<{7,}|>{7,}|\|{7,})(?:[ \t]|$)|^={7,}[ \t]*$/m.test(candidate))issues.push('The candidate contains a merge conflict marker.');
  if(before.trim()&&!candidate.trim())issues.push('The edit replaces nonempty content with empty or whitespace-only text.');
  if(addedCredential(before,candidate))issues.push('The edit introduces a credential-shaped value.');
  let syntax:SyntaxResult={available:false,summary:'No syntax parser is available for this file format.'};
  if(/\.json$/i.test(name))syntax=checkJson(candidate);
  if(/\.(?:[cm]?ts)$/i.test(name))syntax=checkTypeScript(candidate);
  if(/\.js$/i.test(name))syntax=checkJavaScript(candidate);
  if(syntax.issue)issues.push(syntax.issue);
  const status=issues.length?'issues':syntax.available?'clear':'unavailable';
  const syntaxError=syntax.syntaxError===true;
  return {version:1,summary:syntax.summary,issues,status,syntaxError,executed:false};
}
