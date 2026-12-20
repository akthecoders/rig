import type {EvidenceLine,ProposalWriter} from './proposal.ts';

const revisionPattern=/\b(?:commit(?:[ _-]?(?:sha|id))?|sha|head|git[ _-]?revision|source[ _-]?revision)(?:\s*["'])?(?:\s*[:=#]\s*|\s+)["']?([a-f\d]{7,64})\b/gi;
const revisions=(line:EvidenceLine)=>[...line.text.matchAll(revisionPattern)].map(match=>({id:match[1].toLowerCase(),line}));
const exactRevision=(one:string,two:string)=>one===two||one.length!==two.length&&(one.startsWith(two)||two.startsWith(one));
const ciStatus=/\b(?:pass(?:ed|ing)?|fail(?:ed|ure|ing)?|success(?:ful)?|pending|queued|cancelled|canceled|skipped|timed out|conclusion|verdict)\b/i;
export function ciEvidence(ci:EvidenceLine[],source:EvidenceLine[],writer:ProposalWriter){
  const {gap,report,write,cite}=writer;
  if(!ci.length){
    gap('No CI snapshot was selected. Test execution is unverified.');
    return;
  }
  write('CI and revision');
  const statuses=ci.filter(line=>ciStatus.test(line.text));
  for(const line of (statuses.length?statuses:[ci[0]]).slice(0,2))report('Recorded CI evidence',line);
  if(!statuses.length)gap('The selected CI record has no explicit check outcome.');
  const checked=ci.flatMap(revisions),compared=source.flatMap(revisions);
  const select=(values:ReturnType<typeof revisions>)=>{
    const ids=[...new Set(values.map(value=>value.id))].sort((a,b)=>b.length-a.length);
    return ids.length>0&&ids.every(id=>exactRevision(id,ids[0]))?values.find(value=>value.id===ids[0]):undefined;
  };
  const check=select(checked),comparison=select(compared);
  if(!check||!comparison){
    const message=checked.length&&compared.length
      ?'Multiple CI or source revisions were recorded. Match each check to the exact revision it evaluated.'
      :'The selected CI evidence does not bind a checked revision to the selected source.';
    gap(message);
    return;
  }
  const refs=' ('+cite(check.line)+' and '+cite(comparison.line)+')';
  if(!exactRevision(check.id,comparison.id)){
    write('Recorded CI revision '+check.id+' differs from source revision '+comparison.id+refs+'.');
    gap('The recorded CI revision differs from the selected comparison revision. Recheck the proposed revision.');
  }else if(source.some(line=>line.entry.changed)){
    write('CI and selected source name the same revision prefix '+check.id+refs+'.');
    gap('Selected source drafts contain edits. The recorded CI revision does not verify those edits.');
  }else if(check.id===comparison.id&&(check.id.length===40||check.id.length===64)){
    write('CI and selected source record the same revision '+check.id+refs+'.');
  }else{
    write('CI and selected source record compatible revision abbreviations '+check.id+' and '+comparison.id+refs+'.');
    gap('Confirm the full revision before attributing the CI result to this snapshot.');
  }
}

const ownerField=/\b(on[ -]?call|incident commander|responder|service owner|code owner|owner|maintainer|assignee|assigned to)\b(?:["']?\s*[:=]\s*|\s+(?:is|was)\s+|\s+(?=@?[\w.-]+@[\w.-]+\.[a-z]{2,}\b|@[\w.-]+\b))["']?([^,;|"}\]]+)/i;
const directoryIdentity=/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const onCall=/^(?:on[ -]?call|incident commander|responder)$/i;
export function ownershipEvidence(lines:EvidenceLine[],directory:EvidenceLine[],incident:boolean,{report,gap}:ProposalWriter){
  const owners=lines.flatMap(line=>{
    const m=line.text.match(ownerField);
    if(!m||incident!==onCall.test(m[1]))return [];
    const value=m[2].trim().replace(/[.]+$/,'');
    if(!value||/^(?:unknown|unassigned|unconfirmed|pending|tbd|none|n\/a|unset|not\b|to\s+be\b)/i.test(value))return [];
    return [{line,role:m[1].toLowerCase().replace(/^on[ -]?call$/,'on-call'),value}];
  });
  for(const owner of owners.slice(0,2))report('Ownership record',owner.line);
  if(!owners.length){
    gap(incident?'Current on-call ownership is unverified.':'The responsible owner or reviewer is unverified.');
    return;
  }
  const roles=new Map(owners.map(owner=>[owner.role,owner.value.toLowerCase()]));
  if(owners.some(owner=>roles.get(owner.role)!==owner.value.toLowerCase()))
    gap('Ownership records differ. Confirm the active assignment and its effective time.');
  const alias=owners[0].value.replace(/^@/,'');
  if(!/^[\w.-]+$/.test(alias))return;
  const possible=new Map<string,EvidenceLine>();
  for(const row of directory){
    if(row===owners[0].line)continue;
    const email=[...row.text.matchAll(directoryIdentity)].map(m=>m[0]);
    const names:string[]=row.text.replace(directoryIdentity,'').toLowerCase().match(/[\w.-]+/g)??[];
    if(email.length===1&&names.includes(alias.toLowerCase()))possible.set(email[0].toLowerCase(),row);
  }
  if(possible.size===1)report('Directory record for '+alias,possible.values().next().value!);
  if(possible.size>1)gap('The named owner has multiple matching directory records. Confirm the responsible identity.');
}

const rolloutSignals=[
  {label:'Merge record',pattern:/\b(?:merged|merge status|merge commit|merge pending|merge blocked|merge failed)\b/i},
  {label:'Deployment record',pattern:/\b(?:deployed|deployment (?:status|pending|failed|complete|succeeded)|rollback|rolled back)\b/i},
  {label:'Flag record',pattern:/\b(?:feature[ -]flag|flag|canary)\b.{0,80}\b(?:enabled|disabled|on|off|true|false|active|inactive|unset|pending)\b/i},
  {label:'Exposure record',pattern:/\b(?:customer exposure\s*[:=]|traffic (?:share|allocation|shift)\s*[:=]|exposed to|\d+(?:\.\d+)?%\s+(?:of\s+)?(?:traffic|customers|users|accounts))\b/i},
];
export function rolloutEvidence(lines:EvidenceLine[],rolloutRequired:boolean,{write,gap,report}:ProposalWriter){
  if(lines.length){
    write('Rollout evidence');
    for(const {label,pattern} of rolloutSignals){
      const matches=lines.filter(line=>pattern.test(line.text));
      if(matches.length){
        report(label,matches[0]);
        if(matches.some(line=>line.text!==matches[0].text))gap('Multiple '+label.toLowerCase()+'s were selected. Match the applicable record by revision, time and environment.');
      }
      else if(label!=='Merge record')gap(label==='Deployment record'
        ?'No explicit deployment or rollback status was found.'
        :label==='Flag record'?'Feature-flag state and scope are unverified.':'Customer exposure and its cohort are unverified.');
    }
    if(!lines.some(line=>rolloutSignals.some(({pattern})=>pattern.test(line.text))))report('Release reference',lines[0]);
    write('Match deployment, flag and exposure records to the same revision, environment, cohort and time window.');
  }else if(rolloutRequired){
    gap('No release evidence was selected. Deployment and exposure are unverified.');
  }
}

const timestamps=/\b(?:\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?|\d\d:\d\d(?::\d\d)?)\b/i;
function epoch(line:EvidenceLine){
  const stamp=line.text.match(timestamps)?.[0];
  if(!stamp||!/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d.*(?:Z|[+-]\d\d:\d\d)$/i.test(stamp))return;
  const value=Date.parse(stamp.replace(' ','T'));
  return Number.isFinite(value)?value:undefined;
}

const notable=/\b(?:pag(?:ed|er)|alert|release|deploy\w*|rollback|error\w*|latency|p(?:50|90|95|99)|baseline|impact|recover\w*|timeouts?|healthy|degrad\w*|failed|saturation|queue)\b/i;
const metricPattern=/\b(p(?:50|90|95|99)(?:\s+(?:latency|duration|time))?|(?:error|failure|timeout|success) rate|latency|queue depth|backlog|throughput|(?:request|error|timeout) count|cpu(?: usage)?|memory(?: usage)?)\b/gi;
const readingPattern=/\b(\d[\d,]*(?:\.\d+)?)\s*(ms|milliseconds?|s|sec(?:onds?)?|min(?:utes?)?|%|rps|requests?\s*\/\s*s|errors?|requests?|items?|jobs?|messages?|bytes?)?(?![\w.:])/gi;
type Reading={line:EvidenceLine;metric:string;raw:string;amount:number;unit:string;phase:'baseline'|'control'|'observed';scope:string};
const scopes=(text:string)=>[...text.matchAll(/\b(service|endpoint|route|region|cluster|path|environment)\s*[:=]\s*([\w/.-]+)/gi)]
  .map(match=>match[1].toLowerCase()+'='+match[2].toLowerCase()).sort().join('|');
function readings(line:EvidenceLine){
  const text=line.text.replace(timestamps,'');
  const metrics=[...text.matchAll(metricPattern)];
  return metrics.flatMap((match,i)=>{
    const metric=match[0].toLowerCase().replace(/^((?:p50|p90|p95|p99))(?: .*)?$/,'$1 latency');
    const window=text.slice(match.index+match[0].length,metrics[i+1]?.index);
    const values=[...window.matchAll(readingPattern)].slice(0,2);
    if(!values.length)return [];
    const before=text.slice(metrics[i-1]?.index??0,match.index);
    const scope=scopes(text);
    const transition=values.length===2&&( /\bfrom\s*$/i.test(window.slice(0,values[0].index))||
      /\b(?:baseline|before)\b/i.test(window.slice(0,values[0].index)))&&
      /\b(?:to|after|now|during)\b|->|→/i.test(window.slice(values[0].index+values[0][0].length,values[1].index));
    return (transition?values:values.slice(0,1)).flatMap((value,index)=>{
      if(/[-.\d]/.test(window[value.index-1]??''))return [];
      const unit=(value[2]??(transition?values[1][2]:undefined)??'').toLowerCase();
      // A percentile or proportion without units could be an identifier.
      if(!unit&&/latency|rate|usage|throughput|\bcpu\b|\bmemory\b/.test(metric))return [];
      const amount=Number(value[1].replaceAll(',',''));
      if(!Number.isFinite(amount)||amount>Number.MAX_SAFE_INTEGER)return [];
      const normalized=unit.startsWith('min')?'ms':/^s(?:ec(?:onds?)?)?$/.test(unit)||unit.startsWith('millisecond')?'ms':
        /^(?:rps|requests?\s*\/\s*s)$/.test(unit)?'requests/s':unit.replace(/s$/,'');
      const factor=unit.startsWith('min')?60000:/^s(?:ec(?:onds?)?)?$/.test(unit)?1000:1;
      const phase=transition?(index===0?'baseline':'observed'):
        /\b(?:control|unaffected)\b/i.test(before+' '+window)?'control':
          /\b(?:baseline|before|normal|previous)\b/i.test(before+' '+window)?'baseline':'observed';
      return [{line,metric,raw:value[1]+(unit?' '+unit:''),amount:amount*factor,unit:unit==='ms'?'ms':normalized,phase,scope}] satisfies Reading[];
    });
  });
}

export function incidentEvidence(pager:EvidenceLine[],metrics:EvidenceLine[],logs:EvidenceLine[],release:EvidenceLine[],
  {write,report,gap,cite}:ProposalWriter){
  write('Observed signals and timeline');
  const signals=[...pager,...metrics,...logs,...release].filter(line=>notable.test(line.text)||timestamps.test(line.text));
  const timed=signals.map(line=>({line,time:epoch(line)})).filter(event=>event.time!==undefined);
  timed.sort((a,b)=>a.time!-b.time!);
  const ordered=[...timed.map(event=>event.line),...signals.filter(line=>epoch(line)===undefined)];
  // Reserve one place per available source kind before filling in nearby events.
  const distinct=ordered.filter((line,i)=>ordered.findIndex(other=>other.entry.kind===line.entry.kind)===i);
  const chosen=new Set([...distinct,...ordered.filter(line=>!distinct.includes(line))].slice(0,6));
  for(const line of ordered.filter(line=>chosen.has(line)))report(epoch(line)===undefined?'Recorded (time order unverified)':'Recorded',line);
  if(!ordered.length)gap('No incident signal or timestamp could be identified in the selected snapshots.');
  if(!logs.length)gap('No log snapshot was selected. The cause and affected path are unverified.');
  else if(!logs.some(line=>notable.test(line.text)))gap('The selected logs contain no identifiable incident signal.');
  if(!metrics.length)gap('No metrics snapshot was selected. Baseline and impact are unverified.');
  const data=metrics.flatMap(readings);
  const groups=new Map<string,Reading[]>();
  for(const reading of data){
    const key=JSON.stringify([reading.metric,reading.unit,reading.scope]);
    const group=groups.get(key);
    if(group)group.push(reading);
    else groups.set(key,[reading]);
  }
  const stable=[...groups.values()].flatMap(group=>{
    const observed=group.filter(reading=>reading.phase==='observed');
    if(observed.length!==1)return [];
    const baseline=group.filter(reading=>reading.phase==='baseline');
    const controls=group.filter(reading=>reading.phase==='control');
    return [...(baseline.length===1?baseline:[]),...(controls.length===1?controls:[])].map(other=>({other,observed:observed[0]}));
  });
  if(stable.length){
    write('Signal comparisons');
    for(const {other,observed} of stable.slice(0,3)){
      const direction=observed.amount>other.amount?'higher than':observed.amount<other.amount?'lower than':'equal to';
      const refs=' ('+cite(observed.line)+(other.line===observed.line?'':' and '+cite(other.line))+')';
      write('Recorded '+observed.metric+' '+observed.raw+' is '+direction+' the '+other.phase+' '+other.raw+refs+
        '. Confirm matching time windows and measurement scope.');
    }
  }else if(metrics.length){
    gap('The selected metrics do not establish a comparable baseline or control for the observed signal.');
  }
  const firstSignal=timed.find(({line})=>line.entry.kind==='pager'&&/\b(?:alert|page[ds]?|triggered|fired)\b/i.test(line.text))??
    timed.find(({line})=>line.entry.kind==='logs'&&/\b(?:error|failed|timeout|exception)\b/i.test(line.text));
  const deploys=timed.filter(({line})=>line.entry.kind==='release'&&/\b(?:deployed|deployment (?:complete|succeeded))\b/i.test(line.text)&&
    !/\b(?:not|pending|failed|planned|scheduled)\b/i.test(line.text));
  const deploy=deploys.length===1?deploys[0]:undefined;
  write('Hypotheses to test');
  if(deploy&&firstSignal&&(!scopes(deploy.line.text)||!scopes(firstSignal.line.text)||scopes(deploy.line.text)===scopes(firstSignal.line.text))){
    const delta=(firstSignal.time!-deploy.time!)/60000;
    write('The timestamped '+firstSignal.line.entry.kind+' signal is '+(delta===0?'at the same time as':Math.abs(Number(delta.toPrecision(4)))+
      ' minutes '+(delta>0?'after':'before'))+' the recorded deployment ('+cite(firstSignal.line)+' and '+cite(deploy.line)+
      '). Compare the changed and unchanged cohorts over the same window to test the relationship.');
  }else if(release.length){
    write('Reconcile deployment, flag and alert timestamps with explicit zones. Use the unchanged cohort to test whether the change could explain the signal.');
  }
  if(logs.length)write('Match the observed signal to log events by request or trace identifier and time window. Check whether the same failure appears in an unaffected cohort.');
  else write('Collect logs for the affected path during the alert window and a comparison window.');
  write('Unsent incident update');
  const update=data.find(reading=>reading.phase==='observed')?.line??pager.find(line=>notable.test(line.text))??ordered[0];
  if(update)report('The selected evidence records',update);
  else write('We are collecting a timestamped signal and assessing impact.');
  write('Impact, cause and recovery still need independent confirmation. Next update after the source and ownership checks.');
}
