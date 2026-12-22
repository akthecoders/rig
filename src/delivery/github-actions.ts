import {fail, isRecord, only, textField, type Data} from '../contracts.ts';
import {isGitObjectId} from './git-index.ts';
import type {readBranchPolicy} from './correlation.ts';

type Target = ReturnType<typeof readBranchPolicy>['target'];
type RunTarget = Pick<Target,'provider'|'accountId'|'repoId'|'repository'|'pullRequestId'|'base'|'head'|'baseCommit'|'headCommit'>;
const maxJobs = 96;

function positive(value: unknown, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max)
    fail(400, 'Provide an in-range positive integer in the GitHub Actions export.');
  return value;
}

function timestamp(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value))
    fail(400, 'Provide UTC timestamps in the GitHub Actions export.');
  const time = Date.parse(value);
  if (!(time > 0) || new Date(time).toISOString() !== value.replace(/(\d\d:\d\d:\d\d)Z$/, '$1.000Z'))
    fail(400, 'Provide valid GitHub Actions timestamps.');
  return time;
}

function checkRepository(repo: unknown, target: RunTarget, api: string, full: boolean) {
  if (!isRecord(repo) || String(positive(repo.id)) !== target.repoId ||
      ((full || repo.full_name !== undefined) && repo.full_name !== target.repository) ||
      ((full || repo.owner !== undefined) && (!isRecord(repo.owner) || String(positive(repo.owner.id)) !== target.accountId ||
        (repo.owner.login !== undefined && repo.owner.login !== target.repository.split('/')[0]))) ||
      (repo.url !== undefined && repo.url !== api) ||
      (repo.name !== undefined && repo.name !== target.repository.split('/')[1]))
    fail(400, 'The GitHub repository or owner differs from the review target.');
}

function checkPullRequest(run: Data, target: RunTarget, api: string) {
  if (target.provider !== 'github' || !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(target.repository) ||
      run.event !== 'pull_request' || !Array.isArray(run.pull_requests) || run.pull_requests.length !== 1)
    fail(400, 'Choose a GitHub Actions run for one same-repository pull request.');
  checkRepository(run.repository, target, api, true);
  checkRepository(run.head_repository, target, api, true);
  const pr = run.pull_requests[0];
  if (!isRecord(pr) || String(positive(pr.number)) !== target.pullRequestId ||
      (pr.url !== undefined && pr.url !== api+'/pulls/'+target.pullRequestId) ||
      !isRecord(pr.base) || !isRecord(pr.head) || pr.base.ref !== target.base || pr.head.ref !== target.head ||
      pr.base.sha !== target.baseCommit || pr.head.sha !== target.headCommit ||
      run.head_branch !== target.head || run.head_sha !== target.headCommit ||
      (run.head_commit !== undefined && (!isRecord(run.head_commit) || run.head_commit.id !== target.headCommit)))
    fail(400, 'The GitHub pull request, branch names and commits must match the review target.');
  checkRepository(pr.base.repo, target, api, false);
  checkRepository(pr.head.repo, target, api, false);
}

// Job IDs identify individual executions. A single attempt export cannot
// establish the prior executions of a rerun, even with a complete page count.
function jobsFromPages(pages: unknown, perPage: number) {
  if (!Array.isArray(pages) || !pages.length || pages.length > maxJobs)
    fail(400, 'Supply the GitHub Actions job pages in order.');
  const jobs: Data[] = [];
  let total = 0;
  for (const [index, page] of pages.entries()) {
    only(page, 'page response');
    if (page.page !== index+1 || !isRecord(page.response))
      fail(400, 'Include each GitHub Actions job page once, starting at page one.');
    const {total_count, jobs: rows} = page.response;
    if (index === 0) total = positive(total_count, maxJobs);
    if (total_count !== total || jobs.length >= total || !Array.isArray(rows) ||
        rows.length !== Math.min(perPage, total-jobs.length) || !rows.every(isRecord))
      fail(400, 'GitHub Actions job counts and page sizes must agree.');
    jobs.push(...rows);
  }
  if (jobs.length !== total) fail(400, 'Include all GitHub Actions job pages.');
  return {jobs, pages: pages.length};
}

// The branch association in pull_requests says nothing about which base
// each job actually tested. Keep these supplemental claims separate.
function suppliedBases(rows: unknown, jobs: Set<number>) {
  const bases = new Map<number, string>();
  if (rows === undefined) return bases;
  if (!Array.isArray(rows) || rows.length > jobs.size)
    fail(400, 'Provide at most one supplied tested base for each GitHub Actions job.');
  for (const row of rows) {
    only(row, 'jobId baseCommit');
    const jobId = positive(row.jobId);
    if (!jobs.has(jobId) || bases.has(jobId) || !isGitObjectId(row.baseCommit))
      fail(400, 'Bind each supplied tested base to one distinct exported job ID.');
    bases.set(jobId, row.baseCommit);
  }
  return bases;
}

function outcome(row: Data) {
  const status = textField(row.status, 24);
  const conclusion = row.conclusion === null ? null : textField(row.conclusion, 24);
  if (!['queued','in_progress','completed','requested','waiting','pending'].includes(status) ||
      (status === 'completed') !== (conclusion !== null) ||
      (conclusion !== null && !['success','failure','cancelled','skipped','neutral','timed_out','action_required',
        'stale','startup_failure'].includes(conclusion)))
    fail(400, 'Provide consistent GitHub Actions status and conclusion fields.');
  return {status, conclusion};
}

export function readGitHubRun(run: unknown, target: Target, observedAt: number) {
  return readGitHubRunFields(run,target,observedAt);
}

// Native readback supplies repository and commit identities only. Snapshot
// imports above continue to require the complete reviewed policy target.
export function readGitHubRunFields(run: unknown, target: RunTarget, observedAt: number) {
  if (!isRecord(run)) fail(400, 'Supply the GitHub Actions workflow run.');
  const api = 'https://api.github.com/repos/'+target.repository;
  checkPullRequest(run, target, api);
  const runId = String(positive(run.id)), workflowId = String(positive(run.workflow_id));
  const attempt = positive(run.run_attempt, 32), url = api+'/actions/runs/'+runId;
  const web = 'https://github.com/'+target.repository+'/actions/runs/'+runId;
  if (run.url !== url ||
      (run.html_url !== undefined && run.html_url !== web && run.html_url !== web+'/attempts/'+attempt) ||
      (run.workflow_url !== undefined && run.workflow_url !== api+'/actions/workflows/'+workflowId) ||
      (run.jobs_url !== undefined && run.jobs_url !== url+'/jobs' &&
      run.jobs_url !== url+'/attempts/'+attempt+'/jobs'))
    fail(400, 'The GitHub Actions run URL must identify this repository and run.');
  const created = timestamp(run.created_at);
  const start = timestamp(run.run_started_at), updated = timestamp(run.updated_at);
  if (created > start || start > updated || updated > observedAt)
    fail(400, 'GitHub Actions run timestamps are inconsistent with the snapshot.');
  return {api, url, runId, workflowId, attempt, created, start, updated, ...outcome(run)};
}

// Read only relevant fields from the REST objects, never forwarding
// arbitrary vendor metadata, URLs, steps or commit messages.
export function readGitHubAttempt(row: Data, target: Target, observedAt: number, checkRuns = new Set<string>(), previousEnd = 0) {
  const run = readGitHubRun(row.run, target, observedAt);
  const {api, url, runId, workflowId, attempt, created, start, updated, status, conclusion} = run;
  const {jobs, pages} = jobsFromPages(row.jobPages, positive(row.perPage, 100));
  const ids = new Set(jobs.map(job => positive(job.id)));
  if (ids.size !== jobs.length) fail(400, 'The GitHub Actions export repeats a job ID.');
  const bases = suppliedBases(row.testedBases, ids);
  const names = new Set<string>();
  const inventory: {jobId:string; name:string; attempt:number}[] = [];
  const attempts: {jobId:string; name:string; attempt:number; runId:string; headCommit:string;
    baseCommit?:string; result:string; receipt:string; observedAt:number}[] = [];
  for (const job of jobs) {
    if (job.run_id !== Number(runId) || job.run_attempt !== attempt || job.run_url !== url ||
        job.head_sha !== target.headCommit || (job.head_branch !== undefined && job.head_branch !== target.head) ||
        (job.url !== undefined && job.url !== api+'/actions/jobs/'+job.id))
      fail(400, 'Each GitHub Actions job must identify this run, attempt and head commit.');
    if (job.check_run_url !== undefined && job.check_run_url !== null) {
      const prefix = api+'/check-runs/', check = textField(job.check_run_url, 256);
      if (!check.startsWith(prefix) || !/^[1-9]\d*$/.test(check.slice(prefix.length)) || checkRuns.has(check))
        fail(400, 'Each supplied GitHub check URL must identify a distinct check in this repository.');
      checkRuns.add(check);
    }
    const name = textField(job.name, 120), key = name.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ');
    if (name !== name.trim() || /[\p{Cc}\p{Cf}]/u.test(name) || names.has(key))
      fail(400, 'Choose GitHub Actions jobs with distinct, unambiguous names.');
    names.add(key);
    const jobId = String(job.id), entry = {jobId, name, attempt};
    inventory.push(entry);
    const state = outcome(job);
    const queued = job.created_at === undefined ? created : timestamp(job.created_at);
    const started = job.started_at === null ? null : timestamp(job.started_at);
    const ended = job.completed_at === null ? null : timestamp(job.completed_at);
    if (queued < created || queued > updated || (job.created_at !== undefined && queued < previousEnd) ||
        (started !== null && (started < Math.max(queued, start) || started > updated)) ||
        (ended !== null && (ended < (started ?? Math.max(queued, start)) || ended > updated || state.status !== 'completed')))
      fail(400, 'GitHub Actions job timestamps are inconsistent with the run.');
    if (state.conclusion !== 'success' && state.conclusion !== 'failure' && state.conclusion !== 'timed_out') continue;
    if (started === null || ended === null) fail(400, 'Supply each finished job’s start and completion time.');
    const baseCommit = bases.get(job.id);
    attempts.push({...entry, runId, headCommit: target.headCommit, ...(baseCommit && {baseCommit}),
      result: state.conclusion === 'success' ? 'passed' : 'failed', receipt: jobId, observedAt: ended});
  }
  const failed = attempts.some(job => job.result === 'failed');
  const problem = attempts.length !== jobs.length ? 'Skipped, unfinished or inconclusive GitHub Actions jobs leave coverage incomplete.' :
    conclusion !== 'success' && conclusion !== 'failure' || (conclusion === 'failure') !== failed ?
      'The GitHub Actions run and jobs lack a consistent final result.' : undefined;
  const githubActions = {source:'github_actions', schemaVersion:1 as const, origin:'supplied_snapshot', runId, workflowId,
    attempt, status, conclusion, pages, totalCount:jobs.length, suppliedTestedBases:bases.size};
  return {run, inventory, attempts, githubActions, problem};
}

export function readGitHubActions(row: Data, target: Target) {
  only(row, 'schemaVersion source target observedAt run perPage jobPages testedBases');
  if (row.schemaVersion !== 1 || row.source !== 'github_actions')
    fail(400, 'Choose a version 1 GitHub Actions export or version 2 history.');
  const observedAt = positive(row.observedAt);
  const parsed = readGitHubAttempt(row, target, observedAt);
  const {inventory, attempts, githubActions} = parsed;
  const problem = githubActions.attempt !== 1 ? 'One GitHub Actions attempt cannot establish rerun history.' : parsed.problem;
  return {target, observedAt, complete:!problem, inventory, attempts, build:undefined, githubActions, problem};
}
