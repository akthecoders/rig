import {relayBytes} from './relay.ts';
import {preserveConnectorPause} from '../connector-pacing.ts';
import {decodeIntegerRecord, digest, fail, isRecord, only} from '../contracts.ts';
import {sensitive} from '../retrieval/runtime-rank.ts';
import {sensitiveModelInput} from '../source-checks.ts';
import {comparePullObservation, type PullBasis} from '../delivery/pull-observation.ts';
import {projectRecord} from './record.ts';

export type DirectTarget = {port:number; project:string; number:number} & (
  {provider:'github_issue'|'github_pull'|'gitlab_issue'; tenant?:never} |
  {provider:'jira_issue'|'confluence_page'; tenant:string}
);

function invalid(): never {
  fail(400, 'Choose an exact issue, pull request or page and a local relay port.');
}

function slug(value: string) {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value) && !value.startsWith('xn--');
}

// Neither a user-entered URL nor a result returned by the relay can name
// the host, method, path template or additional request parameters.
export function directTarget(input: unknown): DirectTarget {
  if (!isRecord(input)) invalid();
  const {provider, port, project, number, tenant} = input;
  const hasTenant = provider === 'jira_issue' || provider === 'confluence_page';
  only(input, hasTenant ? 'provider port project number tenant' : 'provider port project number');
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535 ||
      !Number.isSafeInteger(number) || number < 1 || typeof project !== 'string' || project.length > 140 || /\s/.test(project) ||
      project.split('/').some(part => sensitive(part) || sensitiveModelInput(part))) invalid();
  const numericProject = /^[1-9]\d{0,15}$/.test(project) && Number.isSafeInteger(Number(project));
  if (hasTenant) {
    if (typeof tenant !== 'string' || !slug(tenant) || /\s/.test(tenant) || sensitive(tenant) || sensitiveModelInput(tenant) ||
        (provider === 'jira_issue' ? !/^[A-Z][A-Z0-9]{1,31}$/.test(project) : !numericProject)) invalid();
    return {provider, port, project, number, tenant};
  }
  if (provider === 'gitlab_issue') {
    if (!numericProject) invalid();
  } else if (provider === 'github_issue' || provider === 'github_pull') {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_][a-z0-9_.-]{0,99}$/i.test(project) ||
        project.includes('..') || project.endsWith('.')) invalid();
  } else invalid();
  return {provider, port, project, number};
}

function path({provider, project, number, tenant}: DirectTarget) {
  switch (provider) {
    case 'github_issue': return '/repos/'+project+'/issues/'+number;
    case 'github_pull': return '/repos/'+project+'/pulls/'+number;
    case 'gitlab_issue': return '/api/v4/projects/'+project+'/issues/'+number;
    case 'jira_issue': return '/rest/api/3/issue/'+project+'-'+number;
    case 'confluence_page': return '/rig/v1/confluence/'+tenant+'/spaces/'+project+'/pages/'+number;
  }
}

export function directEndpoint(input: DirectTarget) {
  const target = directTarget(input);
  return 'http://127.0.0.1:'+target.port+path(target);
}

// Match the catalog's GitHub route identity only for comparing observations.
// Consent, transport and response validation always use the exact spelling.
export function recordIdentity(target: DirectTarget):DirectTarget {
  return target.provider==='github_issue'||target.provider==='github_pull'
    ? {...target,project:target.project.toLowerCase()}:target;
}

export function directReviewFields(target:DirectTarget) {
  const fields=['title','description','record_state'];
  if(target.provider==='confluence_page')fields.push('page_version');
  return fields;
}

const read=(target:DirectTarget,signal:AbortSignal,scope?:string)=>relayBytes(target.port,path(target),signal,scope);

export async function readDirect(input: DirectTarget, abort?: AbortSignal, scope?:string) {
  const target = directTarget(input);
  const timeout = AbortSignal.timeout(4000);
  const signal = abort ? AbortSignal.any([abort, timeout]) : timeout;
  try {
    signal.throwIfAborted();
    const bytes = await read(target, signal, scope);
    signal.throwIfAborted();
    const raw = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes);
    const record = projectRecord(target, decodeIntegerRecord(raw));
    const {recordId, projectId, updatedAt, text, recordState, pageVersion, pageCreatedAt} = record;
    // A repository slug or project key can be reused. Preserve the opaque
    // identity separately so a later timestamp cannot mask replacement.
    const identity=recordIdentity(target);
    const projectPin = digest(['research.direct.project.v1', identity, projectId,
      ...(pageCreatedAt===undefined?[]:[pageCreatedAt])]);
    const stamp = digest(['research.direct.v1', identity, recordId, projectId, updatedAt, text,
      ...(recordState===undefined?[]:[recordState]), ...(pageVersion===undefined?[]:[pageVersion,projectPin])]);
    signal.throwIfAborted();
    return {text, stamp, updatedAt, recordId, projectPin, recordState, ...(pageVersion!==undefined&&{pageVersion})};
  } catch (error) {
    preserveConnectorPause(error,signal);
    fail(503, 'The local relay did not supply a complete, safe record matching the reviewed target.');
  }
}

// A relay envelope containing the two branch reads and protection metadata
// is deliberately distinct from the narrative returned by readDirect.
export async function readPullObservation(input:DirectTarget,basis:PullBasis,abort:AbortSignal,scope?:string){
  const target=directTarget(input);
  if(target.provider!=='github_pull'||target.project!==basis.target.repository||
    String(target.number)!==basis.target.pullRequestId)invalid();
  const signal=AbortSignal.any([abort,AbortSignal.timeout(4000)]);
  try{
    signal.throwIfAborted();
    const bytes=await relayBytes(target.port,path(target),signal,scope,'pull');
    signal.throwIfAborted();
    const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    return comparePullObservation(basis,decodeIntegerRecord(raw));
  }catch(error){
    preserveConnectorPause(error,signal);
    fail(503,'The local relay did not supply a complete pull request comparison for the reviewed repository.');
  }
}
