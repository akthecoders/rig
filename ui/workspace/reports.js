// Read-only evidence viewer. Append report values as text nodes, never markup.
function el(tag, cls, ...children) {
  const node = document.createElement(tag)
  if (cls) node.className = 'rp-' + cls
  node.append(...children.filter(child => child != null && child !== false))
  return node
}
const box = (cls, ...items) => el('div', cls, ...items)
const title = text => el('h2', null, text)
const note = text => el('p', 'note', text)
const badge = (text, tone = 'neutral') => el('span', 'badge rp-' + tone, text)
const count = value => Number.isFinite(value) ? value.toLocaleString('en-US') : '—'
const ms = value => Number.isFinite(value) ? +value.toFixed(2) + ' ms' : '—'
const date = value => value ? new Date(value).toLocaleString(undefined, {dateStyle:'medium', timeStyle:'short'}) : 'Date unavailable'
const list = items => el('ul', 'list', ...items.map(item => el('li', null, item)))
const panel = (...items) => el('section', 'panel', ...items)
const fold = (heading, ...items) => el('details', 'fold', el('summary', null, heading), ...items)
const metric = (label, value, context, tone = 'ink') => box('metric', el('span', null, label), el('strong', tone, value), el('small', null, context))
const missing = () => panel(note('No saved evidence for this section.'))
const table = (heading, labels, rows) => {
  const wrap = box('table', el('table', null, el('caption', 'sr', heading),
    el('thead', null, el('tr', null, ...labels.map(label => el('th', null, label)))),
    el('tbody', null, ...rows.map(row => el('tr', null, ...row.map((item, i) => el(i ? 'td' : 'th', null, item)))))))
  wrap.tabIndex = 0
  return wrap
}
function button(text, action) {
  const node = el('button', null, text)
  node.type = 'button'
  node.addEventListener('click', action)
  return node
}
function dropdown(label, options, onChange) {
  const node = el('select', null)
  node.setAttribute('aria-label', label)
  for (const [id, name] of options) node.add(new Option(name, id))
  node.addEventListener('change', onChange)
  return node
}
function search(label, onChange) {
  const node = el('input', null)
  node.type = 'search'
  node.placeholder = label
  node.setAttribute('aria-label', label)
  node.addEventListener('input', onChange)
  return node
}
function sectionSwitcher(views) {
  const controls = box('tabs'), body = box('body')
  function show(i) {
    Array.from(controls.children).forEach((node, k) => node.setAttribute('aria-pressed', String(i === k)))
    body.replaceChildren(views[i][1]())
  }
  views.forEach(([name], i) => controls.append(button(name, () => show(i))))
  show(0)
  return [controls, body]
}

function roster({directory, lifecycle}) {
  if (!directory?.teams || !lifecycle?.assignments) return missing()
  const {teams, people, tasks} = directory
  const board = box('board'), status = el('span', 'note')
  status.setAttribute('aria-live', 'polite')
  const teamFilter = dropdown('Filter by team', [['', 'All teams'], ...teams.map(t => [t.id, t.name])], draw)
  const query = search('Find an engineer or task', draw)
  function draw() {
    const term = query.value.trim().toLowerCase()
    board.replaceChildren()
    let found = 0
    for (const team of teams) {
      if (teamFilter.value && teamFilter.value !== team.id) continue
      const rows = []
      for (const job of lifecycle.assignments.filter(j => j.team === team.id)) {
        const person = people.find(p => p.id === job.owner)
        const task = tasks.find(t => t.id === job.id)
        if (!person || !task) continue
        const text = [team.name, person.name, person.role, person.email, task.id, task.priority, task.title, job.phase]
        if (!text.join(' ').toLowerCase().includes(term)) continue
        const initials = person.name.split(' ').map(word => word[0]).join('')
        const summary = el('summary', null, el('span', 'avatar', initials),
          box('person', el('strong', null, person.name), el('span', null, task.title)),
          el('span', 'ticket', job.id))
        const item = el('details', 'job', summary, box('meta',
          el('span', null, person.role), el('span', null, person.email), badge(task.priority),
          badge(job.phase, job.phase === 'complete' ? 'good' : job.phase === 'stale' ? 'warn' : 'neutral')))
        item.open = Boolean(teamFilter.value)
        rows.push(item)
      }
      if (!rows.length) continue
      found += rows.length
      const focus = button(team.name, () => {
        teamFilter.value = teamFilter.value ? '' : team.id
        draw()
        teamFilter.focus()
      })
      focus.title = teamFilter.value ? 'Show all teams' : 'View ' + team.name + ' assignments'
      const card = panel(box('between', title(focus), badge(rows.length + ' of ' + people.filter(p => p.team === team.id).length)), note(team.focus), ...rows)
      card.dataset.team = team.id
      board.append(card)
    }
    board.classList.toggle('rp-single', board.childElementCount === 1)
    status.textContent = found + ' of ' + lifecycle.assignments.length + ' assignments'
    if (!found) board.append(panel(title('No matching assignments'), button('Clear filters', () => {
      teamFilter.value = query.value = ''
      draw()
      query.focus()
    })))
  }
  draw()
  const retention = lifecycle.retention
  const personName = id => people.find(p => p.id === id)?.name ?? id
  return box('stack', box('tools', teamFilter, query, status), board,
    retention && panel(title('Routing handover'), note(personName(retention.author) + ' · ' + retention.originalTask + ' → ' +
      personName(retention.successor) + ' · ' + retention.successorTask),
      box('meta', ...retention.phases.map(phase => badge(phase)), retention.retained && badge('Original retained', 'good'))),
    fold('Test setup and limits', note(lifecycle.engine), list(lifecycle.limitations || [])))
}

function activity(groups, timeline) {
  const key = timeline ? 'timeline' : 'checks'
  const items = groups.flatMap(([group, source]) => (source?.[key] || []).map(item => ({...item, group})))
  if (!items.length) return missing()
  if (timeline) items.sort((a, b) => a.time.localeCompare(b.time))
  const filter = dropdown('Filter by scenario', [['', 'All scenarios'], ...groups.map(([name]) => [name, name])], draw)
  const query = search(timeline ? 'Find an event' : 'Find a check', draw)
  const content = el('ol', 'events')
  function draw() {
    const rows = items.filter(item => (!filter.value || filter.value === item.group) &&
      [item.id, item.time, item.title, item.detail].join(' ').toLowerCase().includes(query.value.trim().toLowerCase()))
    content.replaceChildren(...rows.map(row => el('li', null,
      timeline ? el('time', null, row.time) : row.passed === true ? badge('Passed', 'good') : badge('Review', 'warn'),
      box('entry', box('meta', el('strong', null, row.title), badge(row.group)), note(row.detail),
        !timeline ? el('small', null, row.id) : null))))
    if (!rows.length) content.append(el('li', null, 'No matches.'))
  }
  draw()
  return box('stack', box('tools', filter, query, note(timeline ? 'Simulated clock' : 'Stored assertions')), panel(content))
}

function articles(source) {
  if (!source?.articles?.length) return missing()
  return box('stack', ...source.articles.map(article => panel(
    box('between', title(article.title), badge(article.state, article.state === 'Access withdrawn' ? 'warn' : 'neutral')),
    note([article.id, article.scope, article.source].join(' · ')), el('p', null, article.body))),
    fold('Knowledge test scope', note(source.scope)))
}

function incidentView(source) {
  if (!source?.metrics) return missing()
  return box('stack',
    panel(box('between', title(source.id + ' · ' + source.severity), badge(source.status, 'purple')),
      note('Responder · ' + source.responder), el('p', null, source.summary),
      table('Receiver replay', ['Metric', 'Before', 'During', 'After · ' + source.release],
        source.metrics.map(row => [row.label, row.before, row.during, row.after])),
      fold('Affected scan IDs', note(source.duplicateIds.join(' · ')))),
    panel(title('Unsent incident update'), el('p', null, source.update)),
    panel(title('Response timeline'), ...source.timeline.map(row => box('step', el('time', null, row.time),
      box('entry', el('strong', null, row.title), note(row.detail))))))
}

function harbor(data) {
  const {lifecycle, knowledge, incident, directory} = data
  const groups = [['Lifecycle', lifecycle], ['Knowledge', knowledge], ['Incident', incident]]
  const checks = groups.flatMap(([, source]) => source?.checks || [])
  const retained = lifecycle?.retention
  const metrics = box('metrics',
    metric('Teams', count(directory?.teams?.length), count(directory?.people?.length) + ' engineers'),
    metric('Checks passed', checks.length ? checks.filter(c => c.passed === true).length + ' / ' + checks.length : '—',
      'Across recorded scenarios', checks.length && checks.every(c => c.passed === true) ? 'success' : 'ink'),
    metric('Devices revoked', count(retained?.removedDevices), retained?.retained ? 'Original work retained' : 'See lifecycle evidence'),
    metric(incident?.id ?? 'Incident', incident?.status ?? '—', incident ? incident.severity + ' · ' + incident.responder : 'No incident record', 'accent'))
  return [metrics, ...sectionSwitcher([
    ['Teams', () => roster(data)], ['Timeline', () => activity(groups, true)],
    ['Knowledge', () => articles(knowledge)], ['Incident', () => incidentView(incident)],
    ['Check log', () => activity(groups, false)]
  ])]
}


const modelLabels = new Map([
  ['exact', 'Exact match'], ['lexical', 'Lexical'], ['miniHybrid', 'Mini hybrid'],
  ['bgeHybrid', 'BGE hybrid'], ['reranked', 'Reranked']
])
const modelName = key => modelLabels.get(key) ?? key
const pct = ratio => (ratio * 100).toFixed(1) + '%'
function modelView(source) {
  if (!source?.methods || !source?.review) return missing()
  const {methods, criteria, review, paired} = source
  const cohorts = Object.keys(methods.lexical?.byTeam || {})
  const region = box('stack')
  const picker = dropdown('Benchmark team', [['', 'All benchmark teams'], ...cohorts.map(name => [name, name])], draw)
  function draw() {
    const bars = [], rows = []
    for (const [key, result] of Object.entries(methods)) {
      const current = picker.value ? result.byTeam[picker.value] : result
      if (!current) continue
      const track = box('track')
      const fill = box('fill')
      const rate = current.allAt3 / current.answerable
      fill.style.width = Math.max(0, Math.min(rate * 100, 100)) + '%'
      const marker = box('marker')
      marker.style.left = criteria.minAllAt3 * 100 + '%'
      track.append(fill, marker)
      bars.push(box('bar', el('strong', null, modelName(key)), track,
        el('strong', null, pct(rate)), el('span', 'note', current.allAt3 + ' / ' + current.answerable)))
      const abstain = current.n - current.answerable
      rows.push([modelName(key), current.allAt10 + ' / ' + current.answerable,
        current.correctAbstentions + ' / ' + abstain, ...(picker.value ? [] : [ms(result.latencyMs.p95)])])
    }
    region.replaceChildren(box('bars', ...bars),
      table('Retrieval outcomes', ['Method', 'All evidence in top 10', 'Correct abstentions', ...(picker.value ? [] : ['p95 latency'])], rows))
  }
  draw()
  return box('stack', panel(box('between', title('All required evidence in the top three'), picker),
    note('Only answerable queries count toward coverage. The line marks the ' + pct(criteria.minAllAt3) + ' overall target.'),
    region, note('Synthetic holdout · ' + date(source.observedAt) + ' · ' + source.platform + ' / ' + source.arch)),
    panel(title('Candidate review'), note('Overall gain against lexical search, in percentage points. Changing the team filter leaves this review unchanged.'),
      ...review.map(item => {
        const pair = paired.find(p => p.candidate === item.method && p.baseline === 'lexical')
        const label = !pair ? '' : (pair.deltaPp >= 0 ? '+' : '') + pair.deltaPp.toFixed(1) + ' pp'
        return box('review', box('between', el('strong', null, modelName(item.method) + ' · ' + label),
          item.blockers.length ? badge('Blocked', 'warn') : badge('Meets criteria', 'good')),
          item.blockers.length ? note(item.blockers.join(' · ')) : null)
      }),
      fold('Promotion criteria', list([
        'At least ' + criteria.minGainPp + ' points of gain, with the lower 95% confidence bound above ' + criteria.minLowerBoundPp + ' points.',
        'At least ' + pct(criteria.minAllAt3) + ' complete coverage in three results. No team regression or incorrect identities.',
        'No additional false answers. Calibration checks must pass.',
        'p95 at most ' + ms(criteria.maxP95Ms) + '. Startup budget ' + ms(criteria.maxColdBudgetMs) + '.'
      ]))))
}
function scaleView(source) {
  if (!source?.results?.length) return missing()
  const eligible = source.results[0].tiers.map(t => t.eligiblePercent)
  const output = box('stack')
  const picker = dropdown('Eligible share of the index', eligible.slice().reverse().map(n => [String(n), n + '% eligible']), draw)
  function draw() {
    const rows = source.results.map(r => {
      const t = r.tiers.find(t => String(t.eligiblePercent) === picker.value)
      if (!t) return null
      return [count(r.size), count(t.permitted), ms(t.warmMs.p95), ms(t.burstCompletionMs.p95),
        ms(t.refreshMs.p95), count(t.hiddenScored)]
    }).filter(Boolean)
    output.replaceChildren(table('Exact search by index size', ['Vectors', 'Permitted', 'Warm p95', 'Burst p95', 'Refresh p95', 'Hidden scored'], rows))
  }
  draw()
  return box('stack', panel(box('between', title('Exact vector search'), picker),
    note(source.workload), output, box('meta', badge(source.dimensions + ' dimensions'),
      badge((source.peakRssKiB / 1024).toFixed(1) + ' MiB peak RSS'), badge(ms(source.wallMs) + ' elapsed')),
    note('Synthetic load · ' + date(source.observedAt))),
    panel(title('What this measured'), el('p', null, source.concurrency), note(source.timing), note(source.limits)))
}

function isolationView(source) {
  if (!source?.positive || !source?.negativeControls) return missing()
  const {positive, negativeControls, taskTrial, guest, problems} = source
  const total = negativeControls.filter(c => c.rejected && c.detectorProven).length
  const passed = positive.filter(check => check.ok).length
  const verdict = source.verdict
  return box('stack',
    panel(box('between', title('Local worker isolation'), badge(verdict, verdict === 'passed' ? 'good' : 'warn')),
      note([date(source.recordedAt), guest?.operatingSystem, guest?.architecture].filter(Boolean).join(' · ')),
      problems?.length ? list(problems) : null,
      taskTrial ? box('meta', badge(count(taskTrial.containers?.length) + ' attempts'),
        badge(count(taskTrial.handoffs?.length) + ' handoffs'),
        badge(taskTrial.duplicateRejected ? 'Duplicate rejected' : 'Check duplicate handling'),
        badge(taskTrial.staleRejected ? 'Stale handoff rejected' : 'Check stale handoff')) : null,
      list(source.scope || [])),
    fold('Negative controls · ' + total + ' / ' + negativeControls.length + ' detected and rejected',
      ...negativeControls.map(c => box('review', box('between', el('strong', null, c.description),
        c.rejected && c.detectorProven ? badge('Rejected', 'good') : badge('Review', 'warn')), note(c.failedChecks.join(' · '))))),
    fold('Worker checks · ' + passed + ' / ' + positive.length + ' passed',
      ...positive.map(c => box('review', box('between', el('strong', null, c.name),
        c.ok ? badge('Passed', 'good') : badge('Review', 'warn')), note(c.detail)))))
}

function checks({comparison, scale, gate}) {
  const reviews = comparison?.review ?? []
  const verdict = gate?.verdict
  return [box('metrics',
    metric('Holdout queries', count(comparison?.panel?.queries), count(comparison?.panel?.answerable) + ' answerable'),
    metric('Eligible candidates', reviews.length ? reviews.filter(r => !r.blockers.length).length + ' / ' + reviews.length : '—', 'Model promotion criteria'),
    metric('Verified searches', count(scale?.totalVerifiedSearches), 'Synthetic vectors', 'accent'),
    metric('Worker isolation', verdict ?? '—', 'Recorded guest only', verdict === 'passed' ? 'success' : 'ink')),
    ...sectionSwitcher([
      ['Model comparison', () => modelView(comparison)], ['Search scale', () => scaleView(scale)],
      ['Worker isolation', () => isolationView(gate)]
    ])]
}

export function renderReport(root, page, data) {
  const isHarbor = page === 'harbor'
  const view = el('section', null)
  view.className = 'report'
  const heading = box('between', el('h1', null, isHarbor ? 'Harbor rehearsal' : 'System checks'),
    badge('Synthetic · Read only', 'purple'))
  const description = isHarbor ? 'Dispatch parcel tracking · Assignments, handover and on-call response at a fictional company.'
    : 'Saved local runs for retrieval, vector search and isolated workers. These results do not authorize execution.'
  const body = isHarbor ? harbor(data) : checks(data)
  view.append(box('frame', box('intro', heading, note(description)), ...body))
  root.replaceChildren(view)
}

