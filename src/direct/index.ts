import {relayBytes} from './relay.ts';
import {decodeIntegerRecord, digest, fail, isRecord, only} from '../contracts.ts';
import {sensitive} from '../retrieval/runtime-rank.ts';
import {sensitiveModelInput} from '../source-checks.ts';
import {comparePullObservation, type PullBasis} from '../delivery/pull-observation.ts';
import {projectRecord} from './record.ts';

export type DirectTarget = {port:number; project:string; number:number} & (
  {provider:'github_issue'|'github_pull'|'gitlab_issue'; tenant?:never} |
  {provider:'jira_issue'; tenant:string}
);

function invalid(): never {
  fail(400, 'Choose an exact issue or pull request and a local relay port.');
}

function slug(value: string) {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value) && !value.startsWith('xn--');
}

// Neither a user-entered URL nor a result returned by the relay can name
// the host, method, path template or additional request parameters.
export function directTarget(input: unknown): DirectTarget {
  if (!isRecord(input)) invalid();
  const {provider, port, project, number, tenant} = input;
  only(input, provider === 'jira_issue' ? 'provider port project number tenant' : 'provider port project number');
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535 ||
      !Number.isSafeInteger(number) || number < 1 || typeof project !== 'string' || project.length > 140 || /\s/.test(project) ||
      project.split('/').some(part => sensitive(part) || sensitiveModelInput(part))) invalid();
  if (provider === 'jira_issue') {
    if (typeof tenant !== 'string' || !slug(tenant) || /\s/.test(tenant) || sensitive(tenant) || sensitiveModelInput(tenant) ||
        !/^[A-Z][A-Z0-9]{1,31}$/.test(project)) invalid();
    return {provider, port, project, number, tenant};
  }
  if (provider === 'gitlab_issue') {
    if (!/^[1-9]\d{0,15}$/.test(project) || !Number.isSafeInteger(Number(project))) invalid();
  } else if (provider === 'github_issue' || provider === 'github_pull') {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_][a-z0-9_.-]{0,99}$/i.test(project) ||
        project.includes('..') || project.endsWith('.')) invalid();
  } else invalid();
  return {provider, port, project, number};
}

function path({provider, project, number}: DirectTarget) {
  switch (provider) {
    case 'github_issue': return '/repos/'+project+'/issues/'+number;
    case 'github_pull': return '/repos/'+project+'/pulls/'+number;
    case 'gitlab_issue': return '/api/v4/projects/'+project+'/issues/'+number;
    case 'jira_issue': return '/rest/api/3/issue/'+project+'-'+number;
  }
}

export function directEndpoint(input: DirectTarget) {
  const target = directTarget(input);
  return 'http://127.0.0.1:'+target.port+path(target);
}

const read=(target:DirectTarget,signal:AbortSignal)=>relayBytes(target.port,path(target),signal);

export async function readDirect(input: DirectTarget, abort?: AbortSignal) {
  const target = directTarget(input);
  const timeout = AbortSignal.timeout(4000);
  const signal = abort ? AbortSignal.any([abort, timeout]) : timeout;
  try {
    signal.throwIfAborted();
    const bytes = await read(target, signal);
    signal.throwIfAborted();
    const raw = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes);
    const {recordId, projectId, updatedAt, text, recordState} = projectRecord(target, decodeIntegerRecord(raw));
    // A repository slug or project key can be reused. Preserve the opaque
    // identity separately so a later timestamp cannot mask replacement.
    const projectPin = digest(['research.direct.project.v1', target, projectId]);
    const stamp = digest(['research.direct.v1', target, recordId, projectId, updatedAt, text,
      ...(recordState===undefined?[]:[recordState])]);
    signal.throwIfAborted();
    return {text, stamp, updatedAt, recordId, projectPin, recordState};
  } catch {
    fail(503, 'The local relay did not supply a complete, safe record matching the reviewed target.');
  }
}

// A relay envelope containing the two branch reads and protection metadata
// is deliberately distinct from the narrative returned by readDirect.
export async function readPullObservation(input:DirectTarget,basis:PullBasis,abort:AbortSignal){
  const target=directTarget(input);
  if(target.provider!=='github_pull'||target.project!==basis.target.repository||
    String(target.number)!==basis.target.pullRequestId)invalid();
  const signal=AbortSignal.any([abort,AbortSignal.timeout(4000)]);
  try{
    signal.throwIfAborted();
    const bytes=await read(target,signal);
    signal.throwIfAborted();
    const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    return comparePullObservation(basis,decodeIntegerRecord(raw));
  }catch{
    fail(503,'The local relay did not supply a complete pull request comparison for the reviewed repository.');
  }
}
