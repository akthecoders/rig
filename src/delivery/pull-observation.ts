import {digest, fail, isRecord, only, textField, type Data} from '../contracts.ts';
import type {Source} from '../documents/model.ts';
import type {readBranchPolicy} from './correlation.ts';
import {isGitObjectId} from './git-index.ts';

type Target = ReturnType<typeof readBranchPolicy>['target'];

// Internal only. The relay receives the reviewed repository and PR number,
// never this comparison basis, any digest or the local review text.
export type PullBasis = {
  citations:Record<'policy'|'pipeline',{fileId:string;source:Source}>;
  pin:string; target:Target; ciStatus:'reported_pass'|'reported_fail'|'needs_review';
  requiredChecks:string[]; evidenceAt:number; titleDigest:string; bodyDigest:string; recordId?:string; workflowCreatedAt?:number;
};

function invalid(): never {
  fail(400, 'The relay did not supply an unambiguous GitHub pull request observation for the selected repository.');
}

function record(value: unknown, keys: string) {
  if (!isRecord(value)) invalid();
  only(value, keys);
  return value;
}

function positive(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) invalid();
  return value;
}
function textDigest(value: unknown) {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) invalid();
  return value;
}

function time(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) invalid();
  const at = Date.parse(value);
  if (!(at > 0) || new Date(at).toISOString() !== (value.length === 20 ? value.slice(0,19)+'.000Z' : value)) invalid();
  return at;
}

function branch(value: unknown) {
  const ref = textField(value, 120);
  if (!ref.split('/').every(part => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part) &&
      !part.endsWith('.') && !part.endsWith('.lock') && !part.includes('..'))) invalid();
  return ref;
}

function commit(value: unknown, target: Target) {
  if (!isGitObjectId(value) || value.length !== target.headCommit.length) invalid();
  return value;
}

function pullSide(value: unknown, target: Target) {
  const row = record(value, 'repo ref sha label');
  const repo = record(row.repo, 'id full_name owner name url');
  const owner = record(repo.owner, 'id login');
  const [login, name] = target.repository.split('/');
  const ref = branch(row.ref);
  if (String(positive(repo.id)) !== target.repoId || String(positive(owner.id)) !== target.accountId ||
      repo.full_name !== target.repository || (repo.name !== undefined && repo.name !== name) ||
      (owner.login !== undefined && owner.login !== login) ||
      (repo.url !== undefined && repo.url !== 'https://api.github.com/repos/'+target.repository) ||
      (row.label !== undefined && row.label !== login+':'+ref)) invalid();
  return {ref, sha:commit(row.sha, target)};
}

function checkProject(row: Data, target: Target) {
  if (row.provider !== 'github' || row.repository !== target.repository ||
      row.repoId !== target.repoId || row.accountId !== target.accountId) invalid();
}

function tip(value: unknown, target: Target, expected: string, observed: string) {
  const row = record(value, 'source provider accountId repoId repository ref commit observedAt');
  checkProject(row, target);
  if (row.source !== 'branch_ref' || (row.ref !== expected && row.ref !== observed)) invalid();
  return {ref:row.ref, commit:commit(row.commit, target), observedAt:positive(row.observedAt)};
}

function protection(value: unknown, basis: PullBasis, ref: string) {
  const row = record(value, 'provider accountId repoId repository ref protectionRevision requiredChecks observedAt');
  checkProject(row, basis.target);
  const revision = textField(row.protectionRevision, 120);
  const checks: unknown = row.requiredChecks;
  if (row.ref !== ref || !/^[A-Za-z0-9][A-Za-z0-9_.:/@-]*$/.test(revision) ||
      !Array.isArray(checks) || checks.length > 32) invalid();
  const names = checks.map(item => {
    const name = textField(item, 120);
    if (name !== name.trim() || /[\p{Cc}\p{Cf}]/u.test(name)) invalid();
    return name;
  });
  if (new Set(names.map(name => name.normalize('NFKC').toLowerCase().replace(/\s+/gu,' '))).size !== names.length)
    invalid();
  const matches = ref === basis.target.base && revision === basis.target.protectionRevision &&
    names.length === basis.requiredChecks.length && basis.requiredChecks.every(name => names.includes(name));
  return {matches, observedAt:positive(row.observedAt)};
}

// A mutable PR snapshot is not a receipt for creating that PR. Compare only
// the selected fields. In particular the PR base SHA can lag the branch ref.
export function comparePullObservation(basis: PullBasis, input: unknown, now = Date.now()) {
  const row = record(input, 'version observedAt pull branchTips protection');
  const {target, ciStatus} = basis;
  if ((row.version !== 1 && row.version !== 2) || target.provider !== 'github') invalid();
  const observedAt = positive(row.observedAt);
  // A delivery-only relay compares the exact text by commitment. It must
  // never include narrative fields alongside or instead of the digests.
  const hashed = row.version === 2;
  const pull = record(row.pull, 'id number url html_url issue_url state draft merged closed_at merged_at created_at updated_at base head '+
    (hashed ? 'titleDigest bodyDigest' : 'title body'));
  const recordId = String(positive(pull.id)), api = 'https://api.github.com/repos/'+target.repository;
  if (String(positive(pull.number)) !== target.pullRequestId || (basis.recordId && recordId !== basis.recordId) ||
      pull.url !== api+'/pulls/'+target.pullRequestId ||
      (pull.html_url !== undefined && pull.html_url !== 'https://github.com/'+target.repository+'/pull/'+target.pullRequestId) ||
      (pull.issue_url !== undefined && pull.issue_url !== api+'/issues/'+target.pullRequestId)) invalid();
  const base = pullSide(pull.base, target), head = pullSide(pull.head, target);
  const tips = record(row.branchTips, 'base head');
  const baseTip = tip(tips.base, target, target.base, base.ref);
  const headTip = tip(tips.head, target, target.head, head.ref);
  const rule = protection(row.protection, basis, baseTip.ref);
  const updatedAt = time(pull.updated_at), createdAt = pull.created_at === undefined ? 0 : time(pull.created_at);
  const closedAt = pull.closed_at === null ? undefined : time(pull.closed_at);
  const mergedAt = pull.merged_at === null ? undefined : time(pull.merged_at);
  if ((pull.state !== 'open' && pull.state !== 'closed') || typeof pull.draft !== 'boolean' ||
      (pull.state === 'closed') !== !!closedAt || pull.merged !== !!mergedAt || createdAt > updatedAt ||
      (closedAt && (closedAt < createdAt || closedAt > updatedAt)) ||
      (mergedAt && (!closedAt || pull.draft || mergedAt < createdAt || mergedAt > closedAt))) invalid();
  const titleDigest = hashed ? textDigest(pull.titleDigest) : digest(textField(pull.title, 256));
  const bodyDigest = hashed ? textDigest(pull.bodyDigest) : digest(pull.body === null ? null : textField(pull.body, 32_768, true));
  const common = {version:1, origin:'supplied_relay', ciStatus, rollback:'not_observed',
    submissionAllowed:false, retryAllowed:false, applicationAllowed:false, executionAllowed:false, effects:[]};
  const earliest = Math.max(basis.evidenceAt, now-60_000, updatedAt);
  if (!Number.isSafeInteger(now) || now < 1 || observedAt > now ||
      [baseTip.observedAt, headTip.observedAt, rule.observedAt].some(at => at < earliest || at > observedAt))
    return {...common, status:'unknown', reason:'Refresh the pull request, both branch refs and protection together after collecting CI evidence.'};
  if (basis.workflowCreatedAt !== undefined && createdAt > basis.workflowCreatedAt)
    return {...common, status:'unknown', reason:'The reviewed pull request workflow predates this pull request. Verify the request and CI history together.'};
  const refsMatch = base.ref === target.base && head.ref === target.head;
  const baseMoved = base.sha !== target.baseCommit || baseTip.commit !== target.baseCommit;
  const headMoved = head.sha !== target.headCommit || headTip.commit !== target.headCommit;
  const titleMatches = titleDigest === basis.titleDigest, bodyMatches = bodyDigest === basis.bodyDigest;
  const result = (status: string, reason: string) => ({...common, status, reason, observedAt, updatedAt, recordId,
    refsMatch, baseMoved, headMoved, titleMatches, bodyMatches, protectionMatches:rule.matches});
  if (mergedAt) return result('merged', 'The relay reports this pull request was merged.');
  if (closedAt) return result('closed', 'The relay reports this pull request was closed without merging.');
  if (!refsMatch) return result('retargeted', 'The pull request names different branches than the private review.');
  if (baseMoved || headMoved) return result('moved', 'The reported pull request or branch tips differ from the tested commits.');
  if (!rule.matches) return result('protection_changed', 'The protection revision or required check names changed.');
  if (pull.draft) return result('draft', 'The relay reports a draft pull request.');
  if (!titleMatches || !bodyMatches) return result('edited', 'The pull request title or body differs from the private review.');
  if (ciStatus !== 'reported_pass') return result('needs_review', 'The pull request fields match. Supplied CI evidence still needs review.');
  return result('reported_match', hashed ?
    'The relay reports matching text digests, branch tips and required check settings. Other branch rules remain unverified.' :
    'The relay reports matching pull request fields, branch tips, protection revision and check names.');
}
