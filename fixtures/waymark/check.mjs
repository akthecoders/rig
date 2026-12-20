// Fixed test executable in the disposable QA image. The only change under test is JSON.
import {readFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {networkInterfaces} from 'node:os';
import assert from 'node:assert/strict';
import {retry,describe} from './src/documents/model.ts';
assert.equal(process.getuid(),1000);
assert(!existsSync('/var/run/docker.sock'));
assert(Object.values(networkInterfaces()).flat().every(x=>x.internal));
const text=readFileSync('retry.json','utf8');
const policy=JSON.parse(text);
assert.deepEqual(Object.keys(policy).sort(),['budget','delay','mode']);
assert([2,3,4].includes(policy.delay));
const r=retry(policy);
const checks={
  contract:policy.mode==='exponential'&&r.first===3&&r.second===6,
  budget:r.budget===10&&r.passed&&r.wait<=10,
  boundary:retry({...policy,budget:r.wait}).passed&&!retry({...policy,budget:r.wait-1}).passed,
  legacy:retry({...policy,mode:'fixed',delay:2}).wait===4,
  rendering:describe({...policy,type:'retry'}).includes(r.wait+'s / 10s budget')
};
// Measure virtual retry time. No wall-clock network timing or production traffic.
const samples=Array.from({length:40},()=>retry(policy).wait*1000);
console.log(JSON.stringify({checks,policyHash:createHash('sha256').update(text).digest('hex'),
  waitMs:Math.max(...samples),samples:samples.length,version:process.versions.node}));
