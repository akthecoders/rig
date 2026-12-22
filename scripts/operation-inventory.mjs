// Offline surface drift audit. This census is separate from a client behavior test.
import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {strict as assert} from 'node:assert';
import {capabilities,inventory} from '../src/action-registry.ts';
import {changes} from '../src/operations.ts';
import {clientBinding,componentBinding} from '../src/client-bindings.ts';
import {reviewedClientSources} from '../src/client-site-review.ts';
import {swiftJourneyPath,swiftJourneyRules} from './journey-rules.mjs';

process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const check=process.argv[2]==='--check';
assert(process.argv.length===(check?3:2),'Use --check or no arguments.');
const file='docs/evidence/operation-inventory.json';
const read=path=>readFileSync(path,'utf8');
assert.equal(read(swiftJourneyPath),swiftJourneyRules(),'Rebuild the native journey rules with npm run bundle.');
const unique=items=>[...new Set(items)].sort();
function sources(dir,extension){
  return readdirSync(dir,{withFileTypes:true}).flatMap(entry=>{
    const path=dir+'/'+entry.name;
    return entry.isDirectory()?sources(path,extension):entry.isFile()&&extension.test(entry.name)?[path]:[];
  }).sort();
}
const select=(code,rule)=>unique(Array.from(code.matchAll(rule),m=>m[1]).filter(Boolean));
const operatorFiles=['scripts/worker-review.ts','scripts/delivery-operator.ts','scripts/build-checkout-operator.ts',
  ...sources('src/operator',/\.ts$/),'server/failover-operator.ts','server/failover-authority.ts','server/failover-session.ts'];
const contexts={
  'Rig for Mac':sources('mac/Sources/HarnessMac',/\.swift$/),
  Web:sources('ui/workspace',/\.(js|html)$/),
  'Document editor':['ui/documents/review.js','ui/documents/index.html',
    'mac/Sources/HarnessMac/Resources/Review/index.html','mac/Sources/HarnessMac/Resources/Review/review.js'],
  Studio:sources('src',/^studio.*\.ts$/),
  CLI:['src/cli.ts','src/daemon.ts'],
  Managed:sources('server',/\.ts$/).filter(p=>!p.includes('check-')&&!operatorFiles.includes(p)),
  Operator:operatorFiles,
  Provider:['src/voice-service.ts','src/voice-client.ts','scripts/web.ts','scripts/mcp-gateway.ts','scripts/provider-relay.ts','scripts/private-pipe.ts']
};
const surfaces=[];
const routes=new Map();
const all=inventory();
const knownOperations=new Set(all.map(row=>row.operation));
const digest=source=>createHash('sha256').update(source).digest('hex');
const present=new Set(Object.values(contexts).flat());
const unpinned=[...present].filter(path=>!Object.hasOwn(reviewedClientSources,path));
const removed=Object.keys(reviewedClientSources).filter(path=>!present.has(path));
assert.deepEqual({unpinned,removed},{unpinned:[],removed:[]},'Review added or removed client source files.');
const changed=[...present].filter(path=>digest(readFileSync(path))!==reviewedClientSources[path]);
assert.deepEqual(changed,[],'Client implementation changed. Review named bindings and dynamic dispatch before updating src/client-site-review.ts.');
function namedControls(client,path,source){
  const names=[];
  if(path.endsWith('.html')){
    names.push(...select(source,/<(?:button|input|textarea|select|form)\b[^>]*?\bid=["']([^"']+)["']/gi));
  }
  if(client==='Web')names.push(...select(source,/\b(?:action|cmd|act)\s*===\s*['"]([a-z][\w.-]*)['"]/g),
    ...select(source,/\b(?:command|cmd)\(['"]([a-z][\w.-]*)['"]/g));
  if(client==='Web')names.push(...select(source,/data-(?:form|knowledge|discovery-act)=["']([a-z][\w.-]*)["']/g));
  if(path==='ui/workspace/discovery.js'){
    const toggles=source.match(/const toggles=\[([^\]]+)\]\.map/)?.[1];
    assert(toggles&&source.includes("data-discovery-act=\"'+act+'"));
    const verbs=select(toggles,/'([a-z]+)'/g);
    assert.deepEqual(verbs,['clear','ignore','keep']);
    assert(source.includes('if(['+toggles+'].includes(action))'));
    names.push(...verbs);
  }
  if(path==='ui/workspace/settings.intake.js'){
    const pairs=select(source,/\.dataset\.intakeAction=['"]([\w-]+)['"]/g);
    assert.deepEqual(pairs,['intake-pair']);
    names.push(...pairs);
  }
  if(path==='scripts/worker-review.ts')names.push('manifest','verify');
  if(path==='scripts/build-checkout-operator.ts')names.push('build');
  if(path==='src/operator/effects.ts'){
    for(const match of source.matchAll(/\[('[a-z]+'(?:,'[a-z]+')+)\]\.includes\(operation\)/g)){
      names.push(...select(match[1],/'([a-z]+)'/g));
    }
  }
  if(path==='src/operator/session.ts'){
    const choices=source.match(/action:z.enum\(\[([^\]]+)\]/)?.[1];
    assert(choices);
    names.push(...select(choices,/'([a-z]+)'/g));
  }
  if(path==='scripts/mcp-gateway.ts')names.push('gateway-pair','gateway-demo');
  if(path==='scripts/provider-relay.ts')names.push('relay-start','relay-loopback');
  if(client==='Web')names.push(...select(source,/data-ad-(?:action|form)=["']([a-z][\w.-]*)["']/g));
  if(client==='Rig for Mac'){
    // Include each literal branch of a ternary identifier, including
    // multiline nested choices. Keep interpolated identifiers named too.
    for(const site of source.matchAll(/\.accessibilityIdentifier\(([^()]*\?[^()]*)\)/g))
      names.push(...select(site[1],/"(rig\.[\w.-]+)"/g));
  }
  if(path==='scripts/web.ts')names.push(...select(source,/['"](\/api\/[a-z-]+)['"]/g));
  if(client==='Managed')names.push(...select(source,/['"]((?:intake|actions|runs|reviews|work)\/[a-z]+)['"]/g));
  return names;
}
for(const [client,files] of Object.entries(contexts)){
  const code=files.map(read).join('\n');
  const calls=capabilities.filter(c=>code.includes("'"+c.operation+"'")||code.includes('"'+c.operation+'"')).map(row=>row.operation);
  for(const op of calls)routes.set(op,[...(routes.get(op)||[]),client]);
  const bound=files.flatMap(path=>{
    const text=read(path);
    const extracted=client==='Rig for Mac'?select(text,/\.accessibilityIdentifier\("([^"]+)"/g):
      client==='Web'?select(text,/(?:data-(?:act|action|file-act|cmd|board|adaptive)=|\b(?:btn|button|item|icon)\(|\bcase )['"]([a-z][\w.-]*)['"]/g):
      client==='Studio'?select(text,/(?:^|[ '"`])([/][a-z][a-z-]*)\b/gm):
      client==='CLI'?select(text,/(?:case |q.op===|op===)'([a-z][\w.-]+)'/g):
      client==='Document editor'?[]:
      select(text,/(?:case |action===|route===|operation===|url===|kind===|path===)'([/\w.-]+)'/g);
    if(path==='ui/workspace/playbooks.js'){
      // Numbered decisions use a shared button renderer. Enumerate its
      // reviewed table, so a new decision requires its own classification.
      const definition=text.match(/const decisions=\{([^}]+)\}/)?.[1];
      assert(definition&&text.includes("t.btn('playbook-'+mode,decisions[mode]"));
      const verbs=definition.split(',').map(pair=>pair.match(/^([a-z]+):'/)?.[1]);
      assert.deepEqual(verbs,['record','skip','reopen']);
      const prefix=extracted.indexOf('playbook-');
      assert(prefix!==-1);
      extracted.splice(prefix,1,...verbs.map(verb=>'playbook-'+verb));
    }
    const controls=unique([...extracted,...namedControls(client,path,text)]);
    const classified=controls.map(name=>clientBinding(client,path,name));
    for(const binding of classified)for(const op of binding.operations)
      assert(knownOperations.has(op),'Unknown RPC '+op+' in '+path+' for '+binding.name);
    // Include anonymous and dynamically generated control sites in the drift key.
    // Store no literal UI text, submitted work, credentials or execution data.
    const lines=text.split('\n');
    const relevant=s=>client==='Rig for Mac'?
      /\b(?:Button|Picker|Toggle|TextField|TextEditor|Slider|Menu|Link|SecureField|Stepper|CommandMenu|CommandGroup|KeyboardShortcut)\b|\.on(?:Tap|Submit|Change|KeyPress|Receive)|\.keyboardShortcut/.test(s):
      /data-(?:action|act|file-act|board|adaptive|ad-action|ad-form|knowledge|discovery-act|form)|addEventListener\(|\bon(?:click|submit|input|keydown)|<(?:button|input|textarea|select)\b|(?:action|cmd|command|operation|route|op)\s*===|\bcase ['"]/.test(s);
    const handlerSites=lines.flatMap((line,i)=>relevant(line)?[i+1]:[]);
    const handlers=handlerSites.map(i=>lines[i-1]);
    if(!controls.length&&!handlers.length)return [];
    const key=createHash('sha256').update(handlers.map(x=>x.trim()).join('\n')).digest('hex');
    return [{path,controls,classified,handlerSites,component:handlerSites.length?componentBinding(path):undefined,handlerLines:handlers.length,handlerDigest:key,reviewedSourceDigest:reviewedClientSources[path]}];
  });
  surfaces.push({client,literalOperations:calls,bindings:bound});
}
const output={
  version:2,
  scope:'Named client bindings and RPC classifications with separately reviewed source digests for indirect and dynamic handlers. Runtime behavior requires client verification.',
  operations:all.map(row=>({...row,referencedBy:routes.get(row.operation)??[]})),
  otherRoutes:{transientMeasurements:['lab.transientMetric'],transientManagedViews:['research.stage','team.directory','team.list','team.resolutionDetail','team.resolutions'],
    privateIntents:['voice.newTask','voice.newProject','voice.routeChange'],
    deviceEvents:unique([...changes,'voice.newTask','voice.newProject','incident.diagnosed','task.received','goal.received']),
    serviceInvestigation:{source:'fixture-intake',authority:'distinct investigation.read service grant',boundary:'controlled records only',
      effect:'one leased observation per event',postcondition:'current authorized board with both citations',
      recovery:'reclaim expired observations under the current grant. No external writes'},
    intake:['incident.triggered','task.assigned','CloudEvents v1 enrolled source and type']},
  surfaces
};
const serialized=JSON.stringify(output,null,2)+'\n';
if(check)assert(read(file)===serialized,'A control or action changed. Review the new bindings and refresh the operation inventory.');
else writeFileSync(file,serialized);
console.log(all.length+' operations · '+surfaces.reduce((n,s)=>n+s.bindings.reduce((p,b)=>p+b.handlerLines,0),0)+' handler lines · '+surfaces.length+' surfaces');
