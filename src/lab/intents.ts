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

const lookupVerbs=new Set('check compare describe fetch find get inspect list look lookup read retrieve search show summarize view'.split(' '))
const changeVerbs=new Set(('acknowledge add apply approve archive assign cancel change close create delete deploy disable dismiss edit enable execute '+
  'grant invite merge modify move patch post publish remove rename reset restart revoke rollback rotate run save send set '+
  'start stop submit trigger unassign undo update upload write').split(' '))
const nextAction=new Set(['and','or','then'])

function singular(word:string){
  if(!/^[a-z]{4,}$/.test(word))return word
  if(/[^aeiou]ies$/.test(word))return word.slice(0,-3)+'y'
  if(/(?:ches|shes|sses|xes|zes)$/.test(word))return word.slice(0,-2)
  if(word.endsWith('s')&&!/(?:ss|us|is)$/.test(word))return word.slice(0,-1)
  return word
}

// Names are lexical hints only. Descriptions, annotations and schemas never
// participate in matching or in deciding whether an effect is permitted.
export const discoveryLabel=(name:string)=>name.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim()

// Scope is independent of the sixteen topic terms. Keep only keyed hashes
// when a discovery session will reuse a search on a later catalog refresh.
export function discoveryScope(text:string,key:(word:string)=>string=word=>word){
  const scope=new Map<string,Set<string>>()
  const add=(family:string,value:string)=>{
    const group=key(family)
    const values=scope.get(group)??new Set<string>()
    values.add(key(value))
    scope.set(group,values)
  }
  const split=text.normalize('NFKC').replace(/(\p{Ll})(\p{Lu})/gu,'$1 $2').toLowerCase()
  for(const [word] of normalize(split).matchAll(/\b(?:prod|production|staging|sandbox|development)\b/g))
    add('environment',word==='prod'?'production':word)
  for(const [,family,id] of split.matchAll(/(?:^|[^\p{L}\p{N}])([a-z][a-z0-9]{1,15})[-_\u2010-\u2015](\d+[a-z]?)(?![\p{L}\p{N}])/gu))
    add('reference:'+family,id)
  return scope
}
type Scope=ReturnType<typeof discoveryScope>
export function compareDiscoveryScope(requested:Scope,advertised:Scope){
  let matches=0
  for(const [family,values] of advertised){
    const wanted=requested.get(family)
    if(!wanted)continue
    for(const value of values){
      if(!wanted.has(value))return {conflict:true,matches:0}
      matches++
    }
  }
  return {conflict:false,matches}
}

export function discoveryTerms(text:string,question=false){
  const split=text.normalize('NFKC').replace(/(\p{Lu})(\p{Lu}\p{Ll}{2})/gu,'$1 $2')
  const normalized=normalize(split).replace(/\bpull requests?\b/g,'pr').replace(/\bservice level objectives?\b/g,'slo')
    .replace(/\bprod\b/g,'production')
  const words=normalized.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu)??[]
  const first=words.findIndex(word=>lookupVerbs.has(word)||changeVerbs.has(word))
  const compound=first>=0&&lookupVerbs.has(words[first])?
    words.findIndex((word,index)=>index>first&&nextAction.has(words[index-1])&&changeVerbs.has(word)):-1
  const action=compound>=0?compound:first
  const isQuestion=question&&/^(?:how|what|when|where|which|who|why|never|avoid|don['’]t|do not)\b/u.test(normalized)
  const verb=isQuestion?undefined:words[action]
  const intent=isQuestion?'lookup':verb?(changeVerbs.has(verb)?'change':'lookup'):'unknown'
  const terms=[...new Set(words.filter((word,index)=>!stop.has(word)&&(isQuestion||index!==first&&index!==action)).map(singular))]
  return {terms:terms.slice(0,16),verb,intent} as const
}
