import type {EvidenceLine} from './proposal.ts';

const callPattern=/\b([A-Za-z_$][\w$]*)\s*(?=\()/g;
const declaredFunction=/\b(?:function|def|fn|func)\s+([A-Za-z_$][\w$]*)\s*\(/;
const arrowFunction=/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]*)?=>/;
const method=/^(?:(?:export|public|private|protected|static|async|override|virtual|abstract)\s+)*([A-Za-z_$][\w$]*)\s*\([^()]*\)\s*(?::[^={]*)?\s*\{/;
const reserved=new Set(['if','while','for','switch','with','catch','return','await','function','class','import','export','print','test','it','describe','expect','assert']);

function declaration(text:string){
  const name=(text.match(declaredFunction)??text.match(arrowFunction)??text.match(method))?.[1];
  return name&&!reserved.has(name)?name:undefined;
}

const routes=/\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/[-\w.%~:{}@/]+)|(?:^|[^\w.:/])(?<path>\/[-\w.%~:{}@/]+)/gi;

function routePath(value:string){
  return value.replace(/\{[\w-]+\}|(?<=\/):[\w-]+/g,':parameter').replace(/\/$/,'');
}

export function explicitRoute(text:string){
  const found=[...text.matchAll(routes)].filter(match=>match[1]);
  return found.length===1?found[0][1].toUpperCase()+' '+routePath(found[0][2]):'';
}

const codeNames=(text:string)=>[...text.matchAll(/\b([A-Za-z][\w]*_[\w]+|[a-z][a-z0-9]+[A-Z][\w]*)\b/g)].map(m=>m[1]);
const qualifiedNames=(text:string)=>[...text.matchAll(/\b(?:rename|replace|deprecate|remove|add|introduce|use)\s+([A-Za-z_$][\w$]*)\s+(?:to|with|in|as|from|instead)\b/gi)].map(m=>m[1]);
const codeSpans=(text:string)=>[...text.matchAll(/`([A-Za-z_$][\w$]*)`/g)].map(m=>m[1]);
const signal=/\b(?:acceptance criteria|expected behavior|required|must|should|allow|support|reject|return|rename|replace|remove|add|use|raise|increase|lower|reduce|retry|preserve|change|deprecate|default|compatib\w*)\b/i;
const relevantContract=/\b(?:contract|accepts?|returns?|response|request|schema|requires?|formats?|must|limit|timeout|default|deprecated|status|property|version|flag|budget|invariant)\b/i;

export function bestStatement(lines:EvidenceLine[],pattern=signal){
  return lines.find(line=>pattern.test(line.text)&&!/^#+\s/.test(line.text))??lines.find(line=>!/^#+\s/.test(line.text))??lines[0];
}

export function contractStatement(lines:EvidenceLine[]){
  return bestStatement(lines,relevantContract);
}

function references(lines:EvidenceLine[],taskText:string){
  const texts=[...lines.slice(0,40).map(line=>line.text),taskText];
  const symbols=new Set<string>();
  const endpoints=new Map<string,{path:string;verb?:string}>();
  for(const text of texts){
    for(const match of text.matchAll(routes)){
      const verb=match[1]?.toUpperCase(),path=routePath(match[2]??match.groups!.path);
      // File path references and date-like paths lack an API method.
      if(!verb&&/\.(?:[cm]?[jt]sx?|go|py|rs|java|swift|proto|ya?ml|json|md|toml)$/i.test(path))continue;
      endpoints.set((verb??'')+' '+path,{path,verb});
    }
    for(const name of [...text.matchAll(callPattern)].map(m=>m[1]).concat(codeNames(text),codeSpans(text),qualifiedNames(text))){
      if(!reserved.has(name)&&symbols.size<30)symbols.add(name);
    }
  }
  return {symbols,endpoints:[...endpoints.values()].slice(0,12)};
}

function sourceRoutes(text:string){
  const result=[...text.matchAll(/\.(get|post|put|patch|delete|head|options)\s*\(\s*["'`]([^"'`]+)["'`]/gi)]
    .filter(m=>m[2].startsWith('/')).map(m=>({verb:m[1].toUpperCase(),path:routePath(m[2])}));
  for(const match of text.matchAll(routes))result.push({path:routePath(match[2]??match.groups!.path),verb:match[1]?.toUpperCase()??''});
  return result;
}

const withoutStrings=(text:string)=>text.replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g,'').split('//')[0];

export function implementationEvidence(intent:EvidenceLine[],taskText:string,source:EvidenceLine[],tests:EvidenceLine[]){
  const {symbols,endpoints}=references(intent,taskText);
  const declarations:{name:string;line:EvidenceLine}[]=[],callers:{callee:string;caller?:string;line:EvidenceLine}[]=[],
    routesFound:{method:string;path:string;verifiedVerb:boolean;line:EvidenceLine}[]=[],targets:EvidenceLine[]=[];
  let entry:EvidenceLine['entry']|undefined;
  const stack:{name:string;depth:number;indent:number;indentScope:boolean}[]=[];
  let depth=0,inComment=false;
  for(const line of source){
    if(line.entry!==entry){
      entry=line.entry;
      depth=0;
      inComment=false;
      stack.length=0;
    }
    const uncommented=inComment?line.text.slice(line.text.indexOf('*/')+2):line.text;
    if(inComment&&!line.text.includes('*/'))continue;
    const body=withoutStrings(uncommented).replace(/\/\*.*?\*\//g,'').split('/*')[0].trim();
    inComment=/\/\*(?!.*\*\/)/.test(withoutStrings(uncommented));
    if(/^#/.test(body)||!body)continue;
    while(stack.length&&stack.at(-1)!.indentScope&&line.indent<=stack.at(-1)!.indent)stack.pop();
    const name=declaration(body);
    const route=sourceRoutes(uncommented);
    for(const endpoint of endpoints){
      const explicit=route.find(r=>r.path===endpoint.path&&r.verb&&(!endpoint.verb||r.verb===endpoint.verb));
      if(!explicit&&(route.some(r=>r.path===endpoint.path&&r.verb)||!route.some(r=>r.path===endpoint.path)))continue;
      if(routesFound.length<6&&!routesFound.some(r=>r.line===line&&r.path===endpoint.path))
        routesFound.push({path:endpoint.path,method:endpoint.verb??explicit?.verb??'',verifiedVerb:!!explicit,line});
    }
    if(name&&symbols.has(name)&&declarations.length<6)declarations.push({name,line});
    const open=[...body.matchAll(/\{/g)].length,close=[...body.matchAll(/\}/g)].length;
    const indentScope=/^\s*(?:async\s+)?def\b/.test(body)&&body.endsWith(':');
    if(name&&(indentScope||open>close||declaredFunction.test(body)&&!body.endsWith(';')&&!open))
      stack.push({name,depth:depth+1,indent:line.indent,indentScope});
    const tokens=new Set(body.match(/\b[A-Za-z_$][\w$]*\b/g)??[]);
    if(targets.length<4&&[...symbols].some(symbol=>tokens.has(symbol))&&!name)targets.push(line);
    for(const match of body.matchAll(callPattern)){
      const callee=match[1];
      if(!symbols.has(callee)||callee===name||callee===stack.at(-1)?.name||callers.length>=8)continue;
      if(!callers.some(call=>call.callee===callee&&call.line===line))
        callers.push({callee,caller:name??stack.at(-1)?.name,line});
    }
    depth=Math.max(0,depth+open-close);
    // A declaration can place the opening brace on the following line.
    if(open||close)while(stack.length&&!stack.at(-1)!.indentScope&&depth<stack.at(-1)!.depth)stack.pop();
  }
  const matchingTests=tests.map(line=>{
    const tokens=line.text.match(/\b[A-Za-z_$][\w$]*\b/g)??[];
    const seen=sourceRoutes(line.text);
    const match=tokens.some(token=>symbols.has(token))||endpoints.some(endpoint=>
      seen.some(route=>route.path===endpoint.path&&(!route.verb||!endpoint.verb||route.verb===endpoint.verb)));
    return {line,score:Number(/\b(?:it|test|def test_|func Test|assert|expect)\b/i.test(line.text))+3*Number(match)};
  })
    .filter(row=>row.score).sort((a,b)=>b.score-a.score)
    .map(({line,score})=>({line,match:score>=3}));
  return {endpoints,routes:routesFound,declarations,callers,targets,tests:matchingTests};
}

const apiChange=/\b(?:schema|contract|route|endpoint|param(?:eter)?|header|status code|response|request body|field|signature|version|method|argument|compatibility|SDK|payload)\b/i;
const breakingChange=/\b(?:rename|remove|replace|deprecat\w*|required|breaking)\b/i;
const storageChange=/\b(?:migration|migrate|schema migration|backfill|persist\w*|stored records|database schema)\b/i;
const retryChange=/\b(?:retr(?:y|ies|ied)|idempoten\w*|duplicate|backoff)\b/i;
const accessChange=/\b(?:scope|authorization|permission|ownership|tenant|entitlement)\b/i;
const rolloutChange=/\b(?:rollout|roll back|rollback|feature flag|canary|exposure)\b/i;
const statusCode=/\b(?:HTTP(?:\/[\d.]+)?\s+|(?:status(?: code)?|returns?|responds? with)\s*[:=]?\s*)([1-5]\d{2})\b/gi;
export function contextualTests(requirement:string,contract:string,subject?:string){
  const forSubject=subject?' for '+subject:'';
  const suggested=new Set<string>();
  const change=[requirement,contract].join(' ');
  const requestedStatus=[...new Set([...requirement.matchAll(statusCode)].map(m=>m[1]))];
  const documentedStatus=[...new Set([...contract.matchAll(statusCode)].map(m=>m[1]))];
  if(requestedStatus.length||documentedStatus.length){
    const codes=requestedStatus.length?requestedStatus:documentedStatus;
    suggested.add('Assert the recorded HTTP '+codes.join(' and ')+' behavior'+forSubject+' and verify the response body and headers against the reviewed contract.');
  }else if(apiChange.test(change)||explicitRoute(change)){
    suggested.add('Exercise the requested input and output'+forSubject+' through a direct caller and check the current wire shape with an unchanged consumer.');
  }
  if(breakingChange.test(requirement)&&apiChange.test(change))
    suggested.add('Test current and updated clients independently. Define the existing field or method behavior, any overlap period and the removal condition.');
  if(storageChange.test(requirement))
    suggested.add('Exercise existing stored records, a fresh install and interrupted or repeated migration using disposable data. Verify that recovery preserves the original data.');
  if(retryChange.test(requirement))
    suggested.add('Cover transient failure and retry exhaustion. Verify the retry budget and ensure a repeated attempt produces at most the permitted effects.');
  if(accessChange.test(requirement))
    suggested.add('Compare allowed and denied requests for each affected role or scope and verify isolation across independent callers.');
  if(rolloutChange.test(requirement))
    suggested.add('Verify before and after the rollout gate with an unchanged cohort and exercise the rollback condition in a rehearsal.');
  return [...suggested].slice(0,4);
}
