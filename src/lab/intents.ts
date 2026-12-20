// Vocabulary for ranking only. It cannot add an operation, bypass an ACL,
// authorize an identity link or make an observation current.
const intents: [RegExp,string[]][]=[
  [/\b(on ?call|rotations?|shifts?|responders?|duty|cover(?:s|ing)?|paging|pager|escalat\w*|who.*(?:call|wake|page))\b/,['shift']],
  [/\b(owners?|owns|maintain\w*|responsible|ownership|service catalog|routing|which team)\b/,['service']],
  [/\b(people|teammates?|handles?|usernames?|e ?mail|directory|colleagues?|engineers?|who is|address|contacts?|reach|names?|member\w*)\b|@/,['person']],
  [/\b(accounts?|usernames?|handles?|identity|alias(?:es)?|linked)\b|:\s*@/,['link']],
  [/\b(issues?|tickets?|requirements?|stories|backlog|features?|requested|asks? for|acceptance criteria|allowed|user stor\w*|budgets?|retr(?:y|ies)|attempts?|mb|gb|kb|(?:dev|eng) \d+)\b/,['workitem']],
  [/\b(reviews?|pull requests?|prs?|reviewers?|approv\w*|requested from|blocked|changesets?)\b/,['review']],
  [/\b(merg\w*|main branch|landed|merged into|integrated|branch)\b/,['merge']],
  [/\b(commits?|implement\w*|source code|diff|git|code change|files?|repository|behavior|line of code|where in)\b/,['commit']],
  [/\b(callers?|consumers?|calling|uses?|calls?|depends|dependencies|affected|break\w*|impact|references?|invok\w*|functions?|methods?|symbols?|clients?|downstream)\b/,['caller']],
  [/\b(apis?|contracts?|limits?|endpoints?|payloads?|accept\w*|bytes?|schemas?|sizes?|compatib\w*|supports?|allowed types?|maximum|minimum|mime|formats?|quota|constraints?)\b/,['contract']],
  [/\b(ci|tests?|checks?|suites?|unit|integration|pipeline|flaky|green|failures?|test runs?|coverage)\b/,['ci','ci-list']],
  [/\b(builds?|built|artifacts?|images?|containers?|compiled|binary|packag\w*|digests?)\b/,['build']],
  [/\b(deploy\w*|shipped|releases?|released|roll ?outs?|rolled out|went live|pushed|running version|shipp\w*|scal\w*|replicas?|instances?|live version)\b/,['deployment']],
  [/\b(roll(?:ed)? ?backs?|back(?:ed)? out|revert\w*|undo|undone|reversed?|restore\w*)\b/,['rollback']],
  [/\b(incidents?|alerts?|outages?|pages?|paged|pagerduty|severity|urgent|ack\w*|triage|inc \d+|sev\d+|p[0-4])\b/,['incident']],
  [/\b(metrics?|latenc\w*|percentiles?|p\d{2,}|slow\w*|response times?|baselines?|spikes?|timings?|duration|performance|degrad\w*|increas\w*|windows?)\b/,['metric']],
  [/\b(logs?|errors?|time ?outs?|timed out|traces?|exceptions?|upstream|stacktrace|signals?|symptoms?|warnings?)\b/,['log']]
]

export function normalize(text:string){
  return text.normalize('NFKC').replace(/(\p{Ll})(\p{Lu})/gu,'$1 $2').toLowerCase().replace(/[\s_\u2010-\u2015-]+/g,' ').trim()
}
export function relatedKinds(query:string){
  const terms=normalize(query)
  return [...new Set(intents.flatMap(([pattern,kinds])=>pattern.test(terms)?kinds:[]))]
}

// Strip question scaffolding before the bound so a long sentence cannot
// displace a symbol or ticket at the end. Keep numeric tokens and Unicode.
const stop=new Set(('a about after an and are as at be before by can could did do does for from has have how i in into is it '+
  'me my of on or our should that the their there this to us was were what when where which who why will with would you').split(' '))
export function lexicalTerms(text:string){
  const words=normalize(text).match(/[\p{Letter}\p{Number}]+/gu)??[]
  return [...new Set(words.filter(x=>!stop.has(x)))].slice(0,16)
}
