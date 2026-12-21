import {digest,fail} from '../contracts.ts';
import {summarize,type Summary} from './json-test-reports.ts';

function invalid():never{
  fail(400,'Supply complete JUnit XML with named test cases and matching suite counts. Do not include declarations other than XML 1.0, comments, retries or custom result fields.');
}

// Read a fixed XML subset locally. There is no DTD, namespace resolution,
// processing instruction, resource loader or recursive entity expansion.
const invalidChars=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u;
function decode(value:string){
  return value.replace(/&(?:amp;|lt;|gt;|apos;|quot;|#[0-9]{1,7};|#x[\da-fA-F]{1,6};)?/g,ref=>{
    switch(ref){
      case '&amp;':return '&';
      case '&lt;':return '<';
      case '&gt;':return '>';
      case '&apos;':return "'";
      case '&quot;':return '"';
      case '&':return invalid();
    }
    const code=Number.parseInt(ref.slice(ref[2]==='x'?3:2,-1),ref[2]==='x'?16:10);
    if(code>0x10ffff||code>=0xd800&&code<=0xdfff)invalid();
    const character=String.fromCodePoint(code);
    if(invalidChars.test(character))invalid();
    return character;
  });
}

type Element={tag:string;attrs:Map<string,string>;children:Element[]};
const definition=new Map<string,{children:string[];attributes:string[];text?:boolean}>();
function define(tag:string,children:string,attributes:string,text=false){
  definition.set(tag,{children:children.split(' '),attributes:attributes.split(' '),text});
}
const totals='name tests failures errors skipped disabled time timestamp assertions';
define('testsuites','testsuite',totals);
define('testsuite','testcase properties system-out system-err',
  totals+' id package hostname version xmlns:xsi xsi:noNamespaceSchemaLocation');
define('testcase','skipped failure error properties system-out system-err','name classname file line time assertions');
define('properties','property','');
define('property','','name value',true);
for(const tag of ['failure','error','skipped'])define(tag,'','type message',true);
for(const tag of ['system-out','system-err'])define(tag,'','',true);

function readSuites(text:string){
  if(typeof text!=='string'||text.length>65536||!text.isWellFormed()||invalidChars.test(text)||/\r(?!\n)/.test(text))invalid();
  text=text.replace(/^\ufeff/,'').replaceAll('\r\n','\n');
  let at=0,elements=0;
  const space=/[ \n\t]*/y,word=/[A-Za-z_][A-Za-z0-9_.:-]*/y;
  const declaration=/<\?xml[ \n\t]+version[ \n\t]*=[ \n\t]*(?:"1\.0"|'1\.0')(?:[ \n\t]+encoding[ \n\t]*=[ \n\t]*(?:"[uU][tT][fF]-8"|'[uU][tT][fF]-8'))?(?:[ \n\t]+standalone[ \n\t]*=[ \n\t]*(?:"(?:yes|no)"|'(?:yes|no)'))?[ \n\t]*\?>/y;
  function read(pattern:RegExp){
    pattern.lastIndex=at;
    const token=pattern.exec(text);
    if(!token)invalid();
    at=pattern.lastIndex;
    return token[0];
  }
  function eat(token:string){
    if(!text.startsWith(token,at))return false;
    at+=token.length;
    return true;
  }
  // Only edges in the acyclic grammar above can recurse, to at most depth five.
  function element(allowed:string[]):Element{
    if(++elements>4096||!eat('<'))invalid();
    const tag=read(word),rule=definition.get(tag);
    if(!rule||!allowed.includes(tag))invalid();
    const attrs=new Map<string,string>(),children:Element[]=[];
    for(;;){
      const spaced=read(space);
      if(eat('/>'))return {tag,attrs,children};
      if(eat('>'))break;
      if(!spaced)invalid();
      const name=read(word);
      if(!rule.attributes.includes(name)||attrs.has(name))invalid();
      read(space);
      if(!eat('='))invalid();
      read(space);
      const quote=text[at++];
      if(quote!=='"'&&quote!=="'")invalid();
      const end=text.indexOf(quote,at);
      if(end<0)invalid();
      const value=text.slice(at,end);
      if(value.includes('<'))invalid();
      attrs.set(name,decode(value.replace(/[\n\t]/g,' ')));
      at=end+1;
    }
    for(;;){
      const end=text.indexOf('<',at);
      if(end<0)invalid();
      const body=text.slice(at,end);
      if(body.includes(']]>')||!rule.text&&/[^ \n\t]/.test(body))invalid();
      if(rule.text)decode(body); // Validate references, then discard all logs and messages.
      at=end;
      if(eat('</')){
        if(read(word)!==tag)invalid();
        read(space);
        if(!eat('>'))invalid();
        return {tag,attrs,children};
      }
      if(rule.text&&eat('<![CDATA[')){
        const close=text.indexOf(']]>',at);
        if(close<0)invalid();
        at=close+3;
      }else children.push(element(rule.children));
    }
  }
  if(text.startsWith('<?xml'))read(declaration);
  read(space);
  const root=element(['testsuite','testsuites']);
  read(space);
  if(at!==text.length)invalid();
  return root;
}

type Counts={tests:number;failures:number;errors:number;skipped:number;disabled:number};
const empty=():Counts=>({tests:0,failures:0,errors:0,skipped:0,disabled:0});
function checkCounts({tag,attrs}:Element,counts:Counts){
  for(const [name,count] of Object.entries(counts)){
    const value=attrs.get(name);
    if(value===undefined&&(tag==='testsuites'||name==='skipped'||name==='disabled'))continue;
    if(value!==String(count))invalid();
  }
}
function metadata({attrs,children}:Element){
  const time=attrs.get('time');
  if(time!==undefined&&(!/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(time)||!Number.isFinite(Number(time))))invalid();
  // Accept the inert schema label emitted by Maven Surefire. Never open it.
  if(attrs.has('xmlns:xsi')||attrs.has('xsi:noNamespaceSchemaLocation')){
    if(attrs.get('xmlns:xsi')!=='http://www.w3.org/2001/XMLSchema-instance'||
      !/^https?:\/\/maven\.apache\.org\/surefire\/maven-surefire-plugin\/xsd\/surefire-test-report(?:-\d+\.\d+)?\.xsd$/.test(
        attrs.get('xsi:noNamespaceSchemaLocation')??''))invalid();
  }
  for(const tag of ['properties','system-out','system-err']){
    const entries=children.filter(child=>child.tag===tag);
    if(entries.length>1||entries.some(entry=>entry.children.some(property=>!property.attrs.get('name')?.trim())))invalid();
  }
}

export function parseJUnitSummary(text:string,cases?:string[]):Summary{
  const root=readSuites(text),aggregate=empty();
  const suites=root.tag==='testsuite'?[root]:root.children;
  if(!suites.length||suites.length>256)invalid();
  const names=new Map<string,Set<string>>();
  for(const suite of suites){
    metadata(suite);
    const name=suite.attrs.get('name')?.trim();
    if(!name)invalid();
    const suiteId=digest(name);
    const seen=names.get(name)??new Set<string>();
    names.set(name,seen);
    const counts=empty();
    for(const test of suite.children){
      if(test.tag!=='testcase')continue;
      metadata(test);
      const testName=test.attrs.get('name')?.trim();
      if(!testName)invalid();
      const key=JSON.stringify([test.attrs.get('classname')?.trim()??'',testName]);
      if(seen.has(key))invalid();
      seen.add(key);
      cases?.push(digest([suiteId,key]));
      const results=test.children.filter(child=>['failure','error','skipped'].includes(child.tag));
      if(results.length>1)invalid();
      counts.tests++;
      if(results[0]?.tag==='failure')counts.failures++;
      if(results[0]?.tag==='error')counts.errors++;
      if(results[0]?.tag==='skipped')counts.skipped++;
    }
    if(!counts.tests&&suites.length>1)invalid();
    checkCounts(suite,counts);
    aggregate.tests+=counts.tests;
    aggregate.failures+=counts.failures;
    aggregate.errors+=counts.errors;
    aggregate.skipped+=counts.skipped;
  }
  if(root.tag==='testsuites'){
    metadata(root);
    checkCounts(root,aggregate);
  }
  const {tests,failures,errors,skipped}=aggregate;
  return summarize(tests-failures-errors-skipped,failures+errors,skipped);
}
