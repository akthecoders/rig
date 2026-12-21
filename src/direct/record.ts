import {isRecord, only, textField, type Data} from '../contracts.ts';
import {incidentInstant, millisecondsToNs} from '../incident-time.ts';
import {sensitive} from '../retrieval/runtime-rank.ts';
import {sensitiveModelInput} from '../source-checks.ts';
import type {DirectTarget} from './index.ts';

function invalid(): never {
  throw new Error('Unusable direct record.');
}

function numericId(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) invalid();
  return String(value);
}

function stringId(value: unknown) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,15}$/.test(value) || !Number.isSafeInteger(Number(value))) invalid();
  return value;
}

function instant(value: unknown) {
  if (typeof value !== 'string') invalid();
  // Jira also uses offsets without a colon.
  const time = value.replace(/([+-]\d\d)(\d\d)$/, '$1:$2');
  if (time.endsWith('-00:00') || /[+-](?:1[5-9]|2\d):\d\d$|[+-]14:(?!00)\d\d$/.test(time)) invalid();
  return incidentInstant(time);
}

function revision(updated: unknown, created: unknown) {
  const time = instant(updated);
  if (time.ns <= 0n || time.ns > millisecondsToNs(Date.now()) ||
      (created !== undefined && instant(created).ns > time.ns)) invalid();
  return time.text;
}

// Keep the complete field or decline the read. Redaction or truncation can
// turn a correction, refusal or qualification into an apparent assertion.
function page(subject: unknown, body: unknown) {
  const title = textField(subject, 300);
  if (title !== title.trim() || /[\r\n\t]/.test(title)) invalid();
  const description = body === null ? '' : textField(body, 8192, true);
  const text = description ? title+'\n\n'+description : title;
  if (Buffer.byteLength(text) > 8192 || text.split(/\r\n|\r|\n/).length > 512) invalid();
  const normalized = text.normalize('NFKC');
  if (sensitive(text) || sensitiveModelInput(text) || sensitiveModelInput(normalized) ||
      /[\x7f-\x9f\u2028\u2029]|<\s*[!/?a-z]|&(?:lt|gt|#(?:0*60|x0*3c));|\]\s*\(|\b(?:javascript|data):\S/i.test(normalized) ||
      /\b[\w.+-]+@[\w.-]+\.\w+|\b[a-z]:[\\/]|(?:^|\s)~[\\/]/i.test(normalized) ||
      /\bconfidential\b|\b(?:private|personal)\s+(?:notes?|messages?|data)\b|\bignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?\b/i.test(normalized))
    invalid();
  return text;
}

function githubProject(repo: unknown, project: string, url: string) {
  const [owner, name] = project.split('/');
  if (!isRecord(repo) || repo.full_name !== project || (repo.url !== undefined && repo.url !== url) ||
      (repo.name !== undefined && repo.name !== name) || (repo.private !== undefined && repo.private !== false) ||
      (repo.visibility !== undefined && repo.visibility !== 'public') ||
      (repo.owner !== undefined && (!isRecord(repo.owner) || repo.owner.login !== owner))) invalid();
  return numericId(repo.id);
}

function github(target: DirectTarget, record: Data) {
  const repository = 'https://api.github.com/repos/'+target.project;
  const issue = repository+'/issues/'+target.number, pull = target.provider === 'github_pull';
  if (record.number !== target.number || 'pull_request' in record || 'description' in record ||
      (record.html_url !== undefined && record.html_url !== 'https://github.com/'+target.project+
        (pull ? '/pull/' : '/issues/')+target.number)) invalid();
  let projectId: string|null = null;
  if (pull) {
    if (record.url !== repository+'/pulls/'+target.number ||
        (record.issue_url !== undefined && record.issue_url !== issue) ||
        (record.repository_url !== undefined && record.repository_url !== repository) ||
        !isRecord(record.base) || !isRecord(record.base.repo)) invalid();
    projectId = githubProject(record.base.repo, target.project, repository);
  } else if (record.url !== issue || record.repository_url !== repository ||
      'base' in record || 'head' in record || 'issue_url' in record) invalid();
  if (record.repository !== undefined) {
    const id = githubProject(record.repository, target.project, repository);
    if (projectId && projectId !== id) invalid();
    projectId = id;
  }
  return {recordId:numericId(record.id), projectId, updatedAt:revision(record.updated_at, record.created_at),
    text:page(record.title, record.body)};
}

function gitlab(target: DirectTarget, record: Data) {
  const url = 'https://gitlab.com/api/v4/projects/'+target.project;
  const projectId = numericId(record.project_id);
  if (projectId !== target.project || record.iid !== target.number || record.issue_type !== 'issue' ||
      record.confidential !== false || record.moved_to_id != null || 'body' in record ||
      !isRecord(record._links) || record._links.self !== url+'/issues/'+target.number ||
      (record._links.project !== undefined && record._links.project !== url)) invalid();
  return {recordId:numericId(record.id), projectId, updatedAt:revision(record.updated_at, record.created_at),
    text:page(record.title, record.description)};
}

// Accept only plain Jira Cloud document paragraphs. Never flatten links,
// mentions, strikethrough, media or unknown marks into apparently plain text.
function description(value: unknown) {
  if (value === null) return null;
  if (!isRecord(value) || value.type !== 'doc' || value.version !== 1 ||
      !Array.isArray(value.content) || value.content.length > 256) invalid();
  only(value, 'type version content');
  const parts: string[] = [];
  let nodes = 0;
  for (const paragraph of value.content) {
    if (!isRecord(paragraph) || paragraph.type !== 'paragraph' ||
        (paragraph.content !== undefined && !Array.isArray(paragraph.content))) invalid();
    only(paragraph, 'type attrs content');
    if (paragraph.attrs !== undefined) {
      only(paragraph.attrs, 'localId');
      if (typeof paragraph.attrs.localId !== 'string' || !/^[\w-]{1,64}$/.test(paragraph.attrs.localId)) invalid();
    }
    let text = '';
    for (const span of paragraph.content ?? []) {
      if (++nodes > 512 || !isRecord(span)) invalid();
      if (span.type === 'hardBreak') {
        only(span, 'type');
        text += '\n';
      } else {
        only(span, 'type text');
        if (span.type !== 'text' || typeof span.text !== 'string' || !span.text || /[\r\n]/.test(span.text)) invalid();
        text += span.text;
      }
    }
    parts.push(text);
  }
  return parts.join('\n\n');
}

function jira(target: DirectTarget, record: Data) {
  const recordId = stringId(record.id), key = target.project+'-'+target.number;
  const api = 'https://'+target.tenant+'.atlassian.net/rest/api/3/';
  const {fields} = record;
  if (record.key !== key || record.self !== api+'issue/'+recordId || !isRecord(fields) ||
      !isRecord(fields.project) || fields.project.key !== target.project || fields.security != null ||
      'description' in record || 'summary' in record || 'body' in record || 'title' in record) invalid();
  const projectId = stringId(fields.project.id);
  if (fields.project.self !== undefined && fields.project.self !== api+'project/'+projectId) invalid();
  return {recordId, projectId, updatedAt:revision(fields.updated, fields.created),
    text:page(fields.summary, description(fields.description))};
}

// Explicit field projections. No raw reply, account, comment, attachment,
// HTML alternative or unreviewed metadata leaves the provider adapter.
export function projectRecord(target: DirectTarget, record: Data) {
  if ((record.confidential !== undefined && record.confidential !== false) ||
      (record.private !== undefined && record.private !== false) || 'error' in record || 'errors' in record) invalid();
  switch (target.provider) {
    case 'github_pull':
    case 'github_issue': return github(target, record);
    case 'gitlab_issue': return gitlab(target, record);
    case 'jira_issue': return jira(target, record);
  }
}
