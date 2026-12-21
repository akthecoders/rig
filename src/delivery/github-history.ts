import {fail, isRecord, only, textField, type Data} from '../contracts.ts';
import {readGitHubAttempt, readGitHubRun} from './github-actions.ts';
import {isGitObjectId} from './git-index.ts';

type Target = Parameters<typeof readGitHubRun>[1];

function positive(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    fail(400, 'Use positive integer GitHub Actions history identifiers and observation times.');
  return value;
}

// Build identity is supplied by the producer. Neither a workflow run ID nor
// the existence of an artifact list proves which bytes a particular job built.
function readBuild(value: unknown) {
  if (value === undefined) return;
  if (!isRecord(value)) fail(400, 'Supply one build observation for the GitHub Actions history.');
  only(value, 'id repository repoId workflowId runId attempt jobId commit artifact observedAt');
  const {commit, artifact} = value;
  const id = textField(value.id, 120), repository = textField(value.repository, 120), repoId = textField(value.repoId, 16);
  const attempt = positive(value.attempt);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:@/-]*$/.test(id) || !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(repository) ||
      !/^[1-9]\d*$/.test(repoId) || !Number.isSafeInteger(Number(repoId)) || attempt > 32 || !isGitObjectId(commit) ||
      typeof artifact !== 'string' || !/^sha256:(?!0{64}$)[a-f0-9]{64}$/.test(artifact))
    fail(400, 'Bind the supplied build to one job, an exact commit and a SHA-256 artifact digest.');
  return {id, repository, repoId, workflowId:String(positive(value.workflowId)), runId:String(positive(value.runId)),
    attempt, receipt:String(positive(value.jobId)), commit, artifact, observedAt:positive(value.observedAt)};
}

// The current run readback is required in addition to the individual
// attempts. A prefix ending at an old success must not hide a newer result.
export function readGitHubHistory(row: Data, target: Target) {
  only(row, 'schemaVersion source target observedAt currentRun attempts build');
  if (row.schemaVersion !== 2 || row.source !== 'github_actions' || !Array.isArray(row.attempts) ||
      !row.attempts.length || row.attempts.length > 32 || !row.attempts.every(isRecord))
    fail(400, 'Supply one to 32 complete GitHub Actions attempts in order.');
  const observedAt = positive(row.observedAt);
  const current = readGitHubRun(row.currentRun, target, observedAt);
  const ids = new Set<string>(), checkRuns = new Set<string>(), names = new Set<string>();
  const paths = new Set<string>(), numbers = new Set<number>(), requests = new Set<number>();
  function identity(run: Data) {
    if (run.path !== undefined) paths.add(textField(run.path, 512));
    if (run.run_number !== undefined) numbers.add(positive(run.run_number));
    if (run.pull_requests[0].id !== undefined) requests.add(positive(run.pull_requests[0].id));
    if (paths.size > 1 || numbers.size > 1 || requests.size > 1)
      fail(400, 'The GitHub workflow, run number or pull request changed between attempts.');
  }
  identity(row.currentRun);
  let previousEnd = 0, problem: string|undefined;
  const attempts: Data[] = row.attempts;
  const parsed = attempts.map((item, index) => {
    only(item, 'run perPage jobPages testedBases');
    const result = readGitHubAttempt(item, target, observedAt, checkRuns, previousEnd);
    const {run, inventory} = result;
    identity(item.run);
    if (run.runId !== current.runId || run.workflowId !== current.workflowId || run.created !== current.created ||
        run.attempt !== index+1 || run.start < previousEnd || run.updated <= previousEnd)
      fail(400, 'Supply consecutive, ordered attempts of the same GitHub workflow run.');
    previousEnd = run.updated;
    for (const {jobId, name} of inventory) {
      if (ids.has(jobId) || ids.size >= 96)
        fail(400, 'Supply up to 96 distinct job executions across the GitHub Actions history.');
      ids.add(jobId);
      if (!index) names.add(name);
    }
    if (inventory.length !== names.size || inventory.some(job => !names.has(job.name)))
      problem ??= 'The job inventory changed. A partial or renamed rerun cannot establish full coverage.';
    problem ??= result.problem;
    return result;
  });
  const latest = parsed.at(-1)!.run;
  if (current.attempt !== latest.attempt || current.start !== latest.start || current.updated !== latest.updated ||
      current.status !== latest.status || current.conclusion !== latest.conclusion)
    problem = 'The supplied current GitHub run differs from the last exported attempt. Refresh the entire history.';
  const history = parsed.map(({githubActions, run}) => {
    const {attempt, status, conclusion, pages, totalCount, suppliedTestedBases} = githubActions;
    return {attempt, status, conclusion, pages, totalCount, suppliedTestedBases, startedAt:run.start, updatedAt:run.updated};
  });
  const {runId, workflowId, attempt, status, conclusion} = current;
  const githubActions = {source:'github_actions', schemaVersion:2 as const, origin:'supplied_snapshot',
    runId, workflowId, attempt, status, conclusion, history, totalCount:ids.size,
    pages:history.reduce((sum, item) => sum+item.pages, 0),
    suppliedTestedBases:history.reduce((sum, item) => sum+item.suppliedTestedBases, 0)};
  return {target, observedAt, complete:!problem, inventory:parsed.flatMap(item => item.inventory),
    attempts:parsed.flatMap(item => item.attempts), build:readBuild(row.build), githubActions, problem};
}

export function githubBuildLink(pipeline: ReturnType<typeof readGitHubHistory>, ciStatus: string, now: number) {
  const {build, githubActions, target, attempts} = pipeline;
  if (!build) return;
  const {id, receipt:jobId, attempt, observedAt} = build;
  const observation = {origin:'supplied_snapshot', id, attempt, jobId, observedAt};
  const pinned = attempts.find(job => job.jobId === jobId);
  if (!pipeline.complete || !['reported_pass','needs_review'].includes(ciStatus) ||
      githubActions.conclusion !== 'success' || build.workflowId !== githubActions.workflowId ||
      build.runId !== githubActions.runId || attempt !== githubActions.attempt ||
      build.repository !== target.repository || build.repoId !== target.repoId || build.commit !== target.headCommit ||
      !pinned || pinned.attempt !== attempt || pinned.result !== 'passed' || pinned.observedAt < now-86400_000 ||
      observedAt < pinned.observedAt || observedAt > pipeline.observedAt ||
      attempts.some(job => job.name === pinned.name && job.baseCommit !== target.baseCommit))
    return {...observation, status:'unknown' as const, reason:'The supplied build lacks a current, successful job link for this exact revision.'};
  return {...observation, status:'reported_match' as const, completedAt:pinned.observedAt};
}
