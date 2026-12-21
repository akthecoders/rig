import {request} from 'node:http';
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

const maxBytes = 64*1024;

// Single, bounded read. A fresh socket avoids pooled connections and global
// agent proxy settings. No cookies, forwarded headers, redirects or retries.
function read(target: DirectTarget, signal: AbortSignal) {
  return new Promise<Buffer>((resolve, reject) => {
    const outgoing = request({host:'127.0.0.1', port:target.port, method:'GET', path:path(target),
      agent:false, signal, maxHeaderSize:8192, headers:{Accept:'application/json'}}, response => {
      const refuse = () => { reject(new Error()); response.destroy(); };
      response.on('error', refuse);
      response.on('aborted', refuse);
      const headers = response.headersDistinct;
      const type = headers['content-type'], encoding = headers['content-encoding'];
      const length = headers['content-length'], transfer = headers['transfer-encoding'];
      if (response.statusCode !== 200 || headers.location || headers['content-range'] || headers.trailer ||
          type?.length !== 1 || !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(type[0]) ||
          (encoding && (encoding.length !== 1 || encoding[0].toLowerCase() !== 'identity')) ||
          (length ? transfer || length.length !== 1 || !/^[1-9]\d{0,4}$/.test(length[0]) || Number(length[0]) > maxBytes :
            transfer?.length !== 1 || transfer[0].toLowerCase() !== 'chunked')) return refuse();
      const chunks: Buffer[] = [];
      let bytes = 0;
      response.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > maxBytes) return refuse();
        chunks.push(chunk);
      });
      response.on('end', () => {
        if (signal.aborted || !response.complete || !bytes || response.rawTrailers.length ||
            (length && Number(length[0]) !== bytes)) return refuse();
        resolve(Buffer.concat(chunks, bytes));
      });
    });
    // Bound headers by bytes without silently discarding duplicate fields.
    outgoing.maxHeadersCount = 0;
    outgoing.on('information', () => { reject(new Error()); outgoing.destroy(); });
    outgoing.on('upgrade', (_response, socket) => { socket.destroy(); reject(new Error()); });
    outgoing.on('error', reject);
    outgoing.end();
  });
}

export async function readDirect(input: DirectTarget, abort?: AbortSignal) {
  const target = directTarget(input);
  const timeout = AbortSignal.timeout(4000);
  const signal = abort ? AbortSignal.any([abort, timeout]) : timeout;
  try {
    signal.throwIfAborted();
    const bytes = await read(target, signal);
    signal.throwIfAborted();
    const raw = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes);
    const {recordId, projectId, updatedAt, text} = projectRecord(target, decodeIntegerRecord(raw));
    const stamp = digest(['research.direct.v1', target, recordId, projectId, updatedAt, text]);
    signal.throwIfAborted();
    return {text, stamp, updatedAt, recordId};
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
