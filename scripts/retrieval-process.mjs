// Local comparison process. Only text and already eligible opaque passage
// references arrive here. No daemon, profile, provider or action dispatcher.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const fixed=process.argv[2]??'lexical';
assert(['bundle','lexical'].includes(fixed)&&process.argv.length<=3);
assert(process.permission&&!process.permission.has('child')&&!process.permission.has('fs.write'));
assert(!process.permission.has('fs.read',fileURLToPath(new URL('../fixtures/evaluation/',import.meta.url))));
let search;
if(fixed==='bundle'){
  const {retrieve}=await import('../src/retrieval/evidence-bundle.ts');
  search=retrieve;
}else{
  const {exact,lexical,scope}=await import('./model-search.ts');
  search=(text,visible)=>{
    const ids=exact(text,visible);
    return (ids.length?ids:lexical(text,scope(text,visible))).slice(0,3);
  };
}
const requests=JSON.parse(readFileSync(0,'utf8'));
const outcomes=requests.map(({text,visible})=>{
  const begin=performance.now();
  const ids=search(text,visible);
  const ms=performance.now()-begin;
  assert(Array.isArray(ids)&&ids.length<=3&&new Set(ids).size===ids.length&&ids.every(id=>visible.some(d=>d.id===id)));
  return {ids,ms};
});
console.log(JSON.stringify({route:fixed,outcomes}));
