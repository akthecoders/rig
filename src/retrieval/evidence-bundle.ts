// Offline English-language retrieval. Authorization and as-of filtering belong
// to the caller. Passages are data; nothing in a passage can initiate a read.
type Passage = { id: string; text: string; tool: string; allowed?: boolean };

const stop = new Set(`a an and are as at be been being but by can could did do does for from give had has
  have how i if in into is it its me my of on or our please should show tell than that the their them
  then there these they this those to under us was we were what when where which who whom whose
  why will with would you your according actually exact exactly get find recorded record`.split(/\s+/));
const refPattern = /[\p{L}\p{N}_.+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}|(?<![\p{L}\d])[\p{L}][\p{L}\d]{0,20}[-#]\d+[a-z]?(?![\p{L}\d])/giu;
const numeric = /\b(?:\d+(?:[.:,]\d+)*|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|hundred|thousand)\b/i;
const missing = /\b(?:un(?:available|known|reported|recorded|specified|assigned|verified|confirmed|measured|published|decided)|not (?:yet )?(?:recorded|logged|provided|documented|selected|listed|measured|available|decided|known|published)|no (?:final |actual |recorded )?(?:data|record|date|decision|result|owner|measurement|reading|count|evidence)|omitt?ed|unspecified|elsewhere|says nothing|does not (?:contain|include|give|identify|state)|lacks?|missing)\b/i;
const rule = /\b(?:defined|means|represents|counts?|counted|includes?|excludes?|starts?|stops?|begins?|ends?|requires?|must|formula|rule|denominator|computed|calculated|divid\w*|multipl\w*|sum of|per unique)\b/i;
const procedure = /\b(?:rule|definition|formula|applying|apply|according to|calculate|compute|using|based on|reportable|qualif\w*|how (?:many|long|much).*should)\b/i;
const plan = /\b(?:propos\w*|pending|draft|request(?:ed|s)?|asks? (?:for|to)|planned|scheduled|design stage)\b/i;
const completed = /\b(?:shipped|released|deployed|delivered|signed off|approved|installed|selected|chosen|completed|went live|rolled out|passed|failed)\b/i;
const factualNumber = /\b(?:how (?:many|long|much|large|heavy|far|wide|fast|high)|what (?:number|percentage|fraction|quantity|amount|weight|duration|volume|pressure|length|width|distance|price|count|total))\b/i;
const timeQuestion = /\b(?:what (?:calendar )?date|what time|which day|when did .*?(?:ship|launch|release))\b/i;
const dateOrTime = /\b(?:\d{1,2}:\d{2}|day \d+|\d{4}-\d{1,2}-\d{1,2}|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|yesterday|today)\b/i;
const role = /\b(?:who|whom|whose|person|owns?|owner|contact|email|e-mail|account|responsible)\b/i;
const commonVerbs = new Set('ask cite describe evidence explain give happen identify lookup many much open read request result retrieve say status use using'.split(' '));

function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/[’']s\b/gu, '').replace(/[‐‑–]/g, '-');
}
function stem(word: string) {
  if (word.length < 4) return word;
  if (word.endsWith('ies') && word.length > 4) return word.slice(0, -3) + 'y';
  if (word.endsWith('sses')) return word.slice(0, -2);
  if (word.endsWith('s') && !/(?:ss|is|us)$/.test(word)) return word.slice(0, -1);
  if (word.length > 5 && /(?:ing|ed)$/.test(word)) return word.replace(/(?:ing|ed)$/, '').replace(/([^aeiou])\1$/, '$1');
  return word;
}
function terms(text: string) {
  return (text.replace(refPattern, ' ').match(/[\p{L}\p{N}]+/gu) ?? []).filter(t => !stop.has(t)).map(stem);
}
function index(doc: Passage) {
  const body = normalize(doc.text);
  const words = terms(body);
  const counts = new Map<string, number>();
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
  return { doc, body, words, counts, refs: new Set(body.match(refPattern) ?? []) };
}
type Row = ReturnType<typeof index> & { score: number; shared: string[] };
const isMember = (r: Row) => r.doc.tool === 'member.read';
const hasRule = (r: Row) => rule.test(r.body);
const distinct = <T>(values: T[]) => [...new Set(values)];

const units = new Map<string, string>(Object.entries({
  millisecond: 'ms', milliseconds: 'ms', second: 's', seconds: 's', minute: 'min', minutes: 'min',
  metre: 'm', metres: 'm', meter: 'm', meters: 'm', kilogram: 'kg', kilograms: 'kg',
  percent: '%', percentage: '%', hertz: 'hz', kilohertz: 'khz', decibels: 'db',
}));
function anchors(text: string) {
  const matches = text.match(/\b\d{1,2}:\d{2}(?::\d{2})?\b|\b\d+(?:\.\d+)?\s*(?:kilohertz|hertz|khz|mhz|hz|rpm|milliseconds?|ms|decibels?|db)\b/g) ?? [];
  return matches.map(a => a.replace(/\s+/g, '').replace(/[a-z]+$/, unit => units.get(unit) ?? unit));
}
function plausible(question: string, row: Row, pinned: boolean) {
  const { body, shared } = row;
  const fact = body.replace(refPattern, ' ');
  if (/\b(?:who|whom|which person|whose)\b/.test(question) && !isMember(row)) {
    const attribution = /\b(?:owns?|owner|sign\w*|approv\w*|contact|responsib\w*|assign\w*|maintain\w*|lead\w*|led|author\w*|request\w*|wrote|operator|review\w*|purchas\w*|sold|donat\w*|team|group|staff|committee)\b/;
    if (!attribution.test(fact) && !/\b[A-Z][a-z]+\s+[A-Z][a-z]+\b/.test(row.doc.text)) return false;
  }
  if (!pinned && /\b(?:email|e-mail|email address)\b/.test(question) && !body.includes('@')) return false;
  if (timeQuestion.test(question) && !dateOrTime.test(fact)) return false;
  if (factualNumber.test(question) && !numeric.test(fact) && !procedure.test(question)) return false;
  const countField = /\bhow many\s+(?:(?:distinct|unique|actual|additional|separate|physical|different)\s+)*([\p{L}-]+)/u.exec(question)?.[1];
  if (countField && !/^(?:of|more|fewer|times)$/.test(countField) && !procedure.test(question)) {
    const field = stem(countField);
    // A duration in a trace cannot substantiate a count of unrelated objects.
    if (!row.counts.has(field) && !row.counts.has(field + 'e') && !units.has(countField) && pinned) return false;
  }
  const requestedUnit = /\bin (metres|meters|kilograms|milliseconds|seconds|minutes|percent|decibels)\b/.exec(question)?.[1];
  if (requestedUnit && !procedure.test(question)) {
    const canonical = units.get(requestedUnit);
    const mentioned = fact.match(/[a-z]+|%/g) ?? [];
    if (!mentioned.some(t => (units.get(t) ?? t) === canonical)) return false;
  }
  // Preserve negative observations. "Did it change?" can be answered by
  // "did not change". An unspecified value cannot answer "which value?".
  const fieldQuery = /\b(?:what|which|how many|how much|how long|give|provide|when|who)\b/i.test(question);
  if (fieldQuery && !/\b(?:missing|absence|unavailable|why|remain|unchanged|not|without|lack\w*)\b/i.test(question)) {
    for (const clause of body.split(/[;!?\n]|\.(?:\s|$)|\bbut\b/)) {
      const absent = missing.exec(clause) ?? /\bno\s+(?!longer\b)[\p{L}-]+(?:\s+[\p{L}-]+){0,3}\s+(?:was|were|has been|had been|is)\s+(?:measured|selected|recorded|logged|specified)/u.exec(clause);
      if (!absent) continue;
      const around = clause.slice(Math.max(0, absent.index - 36), absent.index + absent[0].length + 48);
      const nearby = new Set(terms(around));
      if (shared.some(t => nearby.has(t) && !commonVerbs.has(t)) &&
          !/\b(?:no longer|not only)\b/i.test(around)) return false;
    }
  }
  if (/\b(?:ship(?:ped)?|deployed|selected|chosen|completed|installed|went live|rolled out)\b/.test(question) &&
      plan.test(body) && !completed.test(body)) return false;
  // A visit to the same record at a different time or frequency isn't a match.
  const stated = new Set(anchors(body));
  if (anchors(question).some(a => !stated.has(a))) return false;
  const day = /\bon day (\d+)\b/.exec(question);
  const expires = /\b(?:through|until|expires? (?:on )?)\s*(?:day )?(\d+)\b/.exec(body);
  if (day && expires && Number(day[1]) > Number(expires[1])) return false;
  return pinned || shared.length >= 2 || row.score >= 2.5;
}

// Directory entries may use a name or an email. Restrict to a single account
// only when the request supplies enough evidence to distinguish the people.
function directory(question: string, rows: Row[]): string[] | undefined {
  const q = new Set(terms(question));
  const names = rows.filter(isMember).filter(r => {
    const firstName = r.words[0];
    return firstName && q.has(firstName);
  });
  if (!names.length) return;
  const matching = names.filter(r => r.shared.some(t => names.every(other => other === r || !other.counts.has(t))));
  if (matching.length !== 1) return [];
  const winner = matching[0];
  if (/\b(?:e-?mail|address|account)\b/.test(question) && !winner.body.includes('@')) return [];
  return plausible(question, winner, true) ? [winner.doc.id] : [];
}

export function retrieve(text: string, visible: Passage[]): string[] {
  if (!text.trim() || text.length > 3000 || visible.length > 1500 ||
      visible.reduce((size, p) => size + p.text.length, 0) > 900_000) return [];
  const question = normalize(text);
  const query = distinct(terms(question));
  const refs = distinct(question.match(refPattern) ?? []);
  const docs = visible.filter(p => p.allowed !== false && p.id && p.text.trim()).map(index);
  if (!docs.length || (!query.length && !refs.length)) return [];
  if (refs.some(ref => !docs.some(d => d.refs.has(ref)))) return [];
  const weights = new Map<string, number>();
  for (const word of query) {
    const df = docs.filter(d => d.counts.has(word)).length;
    weights.set(word, Math.log1p((docs.length - df + 0.5) / (df + 0.5)));
  }
  const average = docs.reduce((sum, d) => sum + d.words.length, 0) / docs.length || 1;
  const rows: Row[] = docs.map(d => {
    const shared = query.filter(word => d.counts.has(word));
    let score = 0;
    for (const word of shared) {
      const frequency = d.counts.get(word)!;
      score += weights.get(word)! * 2.2 * frequency / (frequency + 1.2 * (.25 + .75 * d.words.length / average));
    }
    return { ...d, shared, score };
  }).sort((a,b) => b.score - a.score || a.doc.id.localeCompare(b.doc.id));

  const identified = rows.filter(r => refs.some(ref => r.refs.has(ref)));
  if (!identified.length && role.test(question)) {
    const names = directory(question, rows);
    if (names) return names;
  }
  const primary = identified.length ? identified : rows.filter(r => !isMember(r) || role.test(question));
  const first = primary[0];
  if (!first || !plausible(question, first, identified.length > 0)) return [];
  if (identified.length && !first.shared.length && query.some(t => !commonVerbs.has(t))
      && !refs.some(ref => ref.includes('@'))) return [];
  if (!identified.length && first.shared.length < Math.min(2, query.length)) return [];
  if (!identified.length && query.length >= 3) {
    const content = query.filter(t => !commonVerbs.has(t));
    const supported = content.filter(t => first.counts.has(t));
    const total = content.reduce((sum,t) => sum + weights.get(t)!, 0);
    const covered = supported.reduce((sum,t) => sum + weights.get(t)!, 0);
    if (supported.length < 2 && covered < .30 * total) return [];
  }
  const join = procedure.test(question);
  if (!join && /\b(?:one|single|controlling|prevails?|takes? precedence)\b/.test(question) &&
      primary.slice(0, 3).some(r => /\b(?:equal authority|no (?:stipulated )?(?:priority|precedence)|neither .+ precedence)\b/.test(r.body))) return [];

  const chosen = new Set<string>();
  for (const ref of refs) {
    const anchor = identified.find(r => r.refs.has(ref));
    if (anchor) chosen.add(anchor.doc.id);
  }
  if (chosen.size > 3) return [];
  chosen.add(first.doc.id);
  if (join && (!hasRule(first) || identified.length > 0)) {
    // Score a rule using both the request and shared subject vocabulary. This
    // can recover a definition whose own text omits the incident identifier.
    const rules = rows.filter(r => !chosen.has(r.doc.id) && !identified.includes(r) && !isMember(r) && hasRule(r) && r.shared.length);
    const association = (r: Row) => r.score + .6 * Math.min(5,
      distinct(r.words).filter(w => first.counts.has(w) && !commonVerbs.has(w) && w.length > 3).length);
    rules.sort((a,b) => association(b) - association(a));
    if (rules[0] && chosen.size < 3) chosen.add(rules[0].doc.id);
  }
  // Multiple records can carry different parts of the same observation. An
  // identical duplicate adds no evidence, even when it has a different ID.
  const bodies = new Set(rows.filter(r => chosen.has(r.doc.id)).map(r => r.body));
  for (const r of [...identified, ...rows]) {
    if (chosen.size === 3) break;
    if (bodies.has(r.body) || isMember(r) && !role.test(question)) continue;
    if (!identified.includes(r) && (r.shared.length < 2 || r.score < first.score * .17)) continue;
    chosen.add(r.doc.id);
    bodies.add(r.body);
  }
  return [...chosen];
}
