import {decodeIntegerRecord, isRecord, only, textField, type Data} from '../contracts.ts';
import {incidentInstant, millisecondsToNs} from '../incident-time.ts';
import {sensitive} from '../retrieval/runtime-rank.ts';
import {sensitiveModelInput} from '../source-checks.ts';
import type {DirectTarget} from './index.ts';

export type RecordState = 'open'|'closed'|'merged'|'opened'|'to_do'|'in_progress'|'done'|'current';
type ProjectedRecord = {
  recordId:string; projectId:string|null; updatedAt:string; text:string; recordState?:RecordState;
  pageCreatedAt?:string; pageVersion?:number;
};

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

// Keep lifecycle metadata separate from verbatim lines. An absent or
// unsupported field cannot supply a state, and closing an issue says
// nothing about its resolution or the success of a fix.
function lifecycle(record:Data, updatedAt:string, kind:'github_issue'|'github_pull'|'gitlab_issue'):RecordState|undefined {
  const {state,closed_at,created_at,merged,merged_at}=record;
  const opened=kind==='gitlab_issue'?'opened':'open';
  if (state!==opened && state!=='closed') return;
  const updated=instant(updatedAt).ns, created=created_at===undefined?0n:instant(created_at).ns;
  const closed=closed_at==null?undefined:instant(closed_at).ns;
  if (closed!==undefined && (state!=='closed'||closed<created||closed>updated) ||
      closed_at===null && state==='closed') invalid();
  if (kind==='github_pull') {
    if (merged!==undefined && typeof merged!=='boolean') invalid();
    const at=merged_at==null?undefined:instant(merged_at).ns;
    if (at!==undefined && (merged===false||at<created||at>(closed??updated)) ||
        merged===true && merged_at===null) invalid();
    if (merged===true || at!==undefined) {
      if (state!=='closed' || record.draft===true) invalid();
      return 'merged';
    }
  }
  return state;
}

function jiraState(status:unknown):RecordState|undefined {
  if (!isRecord(status)||!isRecord(status.statusCategory)) return;
  // Project the stable category only. Workflow names and descriptions
  // can contain private free text and do not define resolution.
  switch (status.statusCategory.key) {
    case 'new': return 'to_do';
    case 'indeterminate': return 'in_progress';
    case 'done': return 'done';
  }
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
  const updatedAt=revision(record.updated_at,record.created_at);
  return {recordId:numericId(record.id), projectId, updatedAt, text:page(record.title, record.body),
    recordState:lifecycle(record,updatedAt,pull?'github_pull':'github_issue')};
}

function gitlab(target: DirectTarget, record: Data) {
  const url = 'https://gitlab.com/api/v4/projects/'+target.project;
  const projectId = numericId(record.project_id);
  if (projectId !== target.project || record.iid !== target.number || record.issue_type !== 'issue' ||
      record.confidential !== false || record.moved_to_id != null || 'body' in record ||
      !isRecord(record._links) || record._links.self !== url+'/issues/'+target.number ||
      (record._links.project !== undefined && record._links.project !== url)) invalid();
  const updatedAt=revision(record.updated_at,record.created_at);
  return {recordId:numericId(record.id), projectId, updatedAt, text:page(record.title, record.description),
    recordState:lifecycle(record,updatedAt,'gitlab_issue')};
}

// Accept only plain Atlassian document paragraphs. Never flatten links,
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
    text:page(fields.summary, description(fields.description)), recordState:jiraState(fields.status)};
}

// A Rig relay envelope for synthetic Confluence-shaped pages, not a raw
// Cloud response. Public visibility and "current" are supplier declarations.
// The tenant link is compared as text and is never a transport destination.
function confluence(target: DirectTarget, envelope: Data) {
  only(envelope,'version tenant visibility page');
  const doc=envelope.page;
  if(envelope.version!==1||envelope.tenant!==target.tenant||envelope.visibility!=='public'||!isRecord(doc))invalid();
  only(doc,'id spaceId status title createdAt version body _links');
  const {version,body,_links}=doc;
  if(doc.id!==String(target.number)||doc.spaceId!==target.project||doc.status!=='current'||
     !isRecord(version)||!isRecord(body)||!isRecord(_links))invalid();
  only(_links,'base');
  only(version,'number createdAt');
  only(body,'atlas_doc_format');
  const pageVersion=version.number,adf=body.atlas_doc_format;
  if(_links.base!=='https://'+target.tenant+'.atlassian.net/wiki'||
     typeof pageVersion!=='number'||!Number.isSafeInteger(pageVersion)||pageVersion<1||!isRecord(adf))invalid();
  only(adf,'representation value');
  if(adf.representation!=='atlas_doc_format'||typeof adf.value!=='string')invalid();
  const pageCreatedAt=revision(doc.createdAt,undefined),updatedAt=revision(version.createdAt,pageCreatedAt);
  // The nested JSON gets the same duplicate-key, depth and numeric checks
  // as the outer record. Reject a missing or blank document in its entirety.
  const text=description(decodeIntegerRecord(adf.value));
  if(!text?.trim())invalid();
  return {recordId:String(target.number),projectId:target.project,pageCreatedAt,pageVersion,updatedAt,
    text:page(doc.title,text),recordState:'current' as const};
}

// Explicit field projections. No raw reply, account, comment, attachment,
// HTML alternative or unreviewed metadata leaves the provider adapter.
export function projectRecord(target: DirectTarget, record: Data): ProjectedRecord {
  if ((record.confidential !== undefined && record.confidential !== false) ||
      (record.private !== undefined && record.private !== false) || 'error' in record || 'errors' in record) invalid();
  switch (target.provider) {
    case 'github_pull':
    case 'github_issue': return github(target, record);
    case 'gitlab_issue': return gitlab(target, record);
    case 'jira_issue': return jira(target, record);
    case 'confluence_page': return confluence(target, record);
  }
}
