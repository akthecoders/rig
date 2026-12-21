import {digest,fail} from '../contracts.ts';
import {compareDiscoveryScope,discoveryScope,discoveryTerms} from '../lab/intents.ts';

export const discoveryLocations=['rig','claude','cursor','vscode','codex','cli','organization'] as const;
export type DiscoveryLocation=typeof discoveryLocations[number];
export type ToolCandidate={
  id:string;stamp:string;location:DiscoveryLocation;
  kind:'connector'|'direct'|'application'|'cli'|'tool'|'prompt'|'resource'|'template'|'skill';
  label:string;category:string;description:string;state:'installed'|'configured'|'accessible';
  risk:'unknown'|'read'|'change';overlap:number;
  connectorIndex?:number;connectorName?:string;readable?:true;
};
export type ToolUsage={id:string;stamp:string;useful:number;lessUseful:number;cost?:'low'|'high'};
export type RankedTool=ToolCandidate & {score:number;reason:string;matched:boolean};

// Only this vocabulary can produce display text. An executable basename or
// an app's registration key is a hint, never a verified vendor identity.
export const commands=['git','gh','glab','docker','kubectl','terraform','aws','gcloud','az','node','python3','rg'] as const;
const products=new Map<string,[string,string]>([
  ['git',['Git','Source control']],['gh',['GitHub CLI','Source control']],['glab',['GitLab CLI','Source control']],
  ['github',['GitHub','Source control']],['gitlab',['GitLab','Source control']],
  ['docker',['Docker','Containers']],['kubectl',['Kubernetes CLI','Containers']],['terraform',['Terraform','Infrastructure']],
  ['aws',['AWS CLI','Infrastructure']],['gcloud',['Google Cloud CLI','Infrastructure']],['az',['Azure CLI','Infrastructure']],
  ['node',['Node.js','Development']],['python3',['Python','Development']],['rg',['ripgrep','Code search']],
  ['jira',['Jira','Issues']],['linear',['Linear','Issues']],['slack',['Slack','Messages']],
  ['confluence',['Confluence','Documents']],['notion',['Notion','Documents']],['figma',['Figma','Design']],
  ['grafana',['Grafana','Monitoring']],['prometheus',['Prometheus','Metrics']],['loki',['Loki','Logs']],
  ['pagerduty',['PagerDuty','Incidents']],['sentry',['Sentry','Monitoring']],['datadog',['Datadog','Monitoring']],
  ['postgres',['PostgreSQL','Databases']]
]);
export function product(alias:string){
  return products.get(alias.toLowerCase());
}
export function toolIdentity(location:DiscoveryLocation,kind:ToolCandidate['kind'],identity:unknown,basis:unknown){
  const id=digest(['rig.tool.v1',location,kind,identity]);
  return {id,stamp:digest(['rig.tool.metadata.v1',id,basis])};
}
export function candidate(identity:unknown,basis:unknown,fields:Omit<ToolCandidate,'id'|'stamp'|'overlap'>):ToolCandidate{
  return {...fields,...toolIdentity(fields.location,fields.kind,identity,basis),overlap:0};
}

const topics:[string,string][]=[
  ['Pull requests','pr review reviewer'],['Issues','issue ticket story backlog bug workitem'],
  ['Source control','git repository repo branch commit diff merge'],['Code search','code symbol file'],
  ['Builds and tests','ci test check suite pipeline workflow build artifact'],['Deployments','deploy deployment release rollout'],
  ['Documents','document doc page wiki article runbook knowledge handbook'],['Incidents','incident alert outage pager oncall'],
  ['Metrics','metric latency slo'],['Logs','log error trace exception'],['Monitoring','monitor dashboard monitoring'],
  ['Messages','message chat channel thread'],['Directory','team people person member user owner directory'],
  ['Databases','database sql table schema'],['Design','design prototype'],['Containers','container kubernetes pod cluster']
];
const kinds={tool:'Tool',resource:'Resource',template:'Template',prompt:'Prompt',skill:'Skill'} as const;
type Capability=keyof typeof kinds;
type Listed={kind:string;name:string;identity?:string;stamp:string;mimeType?:string};
export function capability(row:Listed,connector:ToolCandidate,sequence:number){
  if(!Object.hasOwn(kinds,row.kind))return;
  const kind=row.kind as Capability;
  const {terms,verb,intent}=discoveryTerms(row.name);
  const match=topics.find(([,words])=>words.split(' ').some(word=>terms.includes(word)));
  const category=match?.[0]??connector.category;
  const hint=match?.[1].split(' ').find(word=>terms.includes(word));
  const readable=kind==='resource'&&!!row.mimeType&&!!row.identity;
  const risk=readable?'read':kind==='tool'&&intent==='change'?'change':'unknown';
  // A lookup-sounding tool may still write. Only the separate, consented
  // resource reader can use the readable hint, and must recheck its stamp.
  const description=readable?'A text resource may be available for a separately reviewed read.':
    risk==='change'?'The name suggests a change. Listing does not authorize running it.':
    'Advertised metadata only. Access to content and effects is unverified.';
  const action=kind==='tool'&&verb?verb[0].toUpperCase()+verb.slice(1)+' · ':'';
  const scope=discoveryScope(row.name).get('environment');
  const environment=scope?.size===1?[...scope][0]+' · ':'';
  const subject=hint?hint==='pr'?'Pull request':hint[0].toUpperCase()+hint.slice(1):category;
  const label=environment+action+(subject==='General'?'':subject+' · ')+kinds[kind]+' '+sequence;
  // URI-backed items without an exposed identity can have identical
  // sanitized labels. Never inherit approval by display order or label.
  const identity=row.identity??(kind==='tool'||kind==='prompt'?row.name:row.stamp);
  return candidate([connector.id,identity],[connector.stamp,row.stamp,readable],{
    location:'rig',kind,label,category,description,state:'accessible',risk,
    connectorName:connector.connectorName,...(readable&&{readable:true})
  });
}

// An overlap is an additional entry with the same likely use, not a
// claim that independent sources are interchangeable or jointly trusted.
export function withOverlap(entries:ToolCandidate[]){
  const counts=new Map<string,number>();
  for(const row of entries)counts.set(row.category,(counts.get(row.category)??0)+1);
  return entries.map(row=>({...row,overlap:row.category==='General'?0:counts.get(row.category)!-1}));
}

export function usageWeight(current?:ToolUsage){
  const feedback=current?Math.max(-3,Math.min(3,current.useful-current.lessUseful)):0;
  const cost=current?.cost==='high'?-1:current?.cost==='low'?1:0;
  return {feedback,cost};
}

// The caller supplies only currently authorized choices and feedback for
// this scope. Neither the local question nor feedback goes to an endpoint.
export function rankTools(entries:readonly ToolCandidate[],query:string,usage:readonly ToolUsage[]=[]):RankedTool[]{
  if(typeof query!=='string'||query.length>500||entries.length>2304||usage.length>2304)
    fail(400,'Choose a smaller tool catalog or a shorter task description.');
  const votes=new Map<string,ToolUsage|null>();
  for(const row of usage){
    if(![row.useful,row.lessUseful].every(n=>Number.isSafeInteger(n)&&n>=0))continue;
    votes.set(row.stamp,votes.has(row.stamp)?null:row);
  }
  const unique=new Map<string,ToolCandidate|null>();
  for(const row of entries){
    const prior=unique.get(row.id);
    if(prior===undefined)unique.set(row.id,row);
    else if(prior?.stamp!==row.stamp)unique.set(row.id,null);
  }
  const requested=discoveryTerms(query,true),scope=discoveryScope(query);
  const wanted=new Set(requested.terms);
  for(const [category,words] of topics)
    if(words.split(' ').some(word=>wanted.has(word)))wanted.add(category);
  const available=[...unique.values()].filter((row):row is ToolCandidate=>!!row&&
    !compareDiscoveryScope(scope,discoveryScope(row.label)).conflict);
  const ranked=withOverlap(available).map(row=>{
    const advertised=discoveryTerms([row.connectorName,row.label,row.category].join(' '));
    const relevance=advertised.terms.filter(word=>wanted.has(word)&&!/^\d+$/.test(word)).length+
      Number(wanted.has(row.category))+Number(!!requested.verb&&requested.verb===advertised.verb);
    const vote=votes.get(row.stamp),current=vote?.id===row.id?vote:undefined;
    const {feedback,cost}=usageWeight(current);
    const penalty=row.risk==='change'&&requested.intent!=='change';
    const score=10*Math.min(6,relevance)+(row.state==='accessible'?6:row.state==='configured'?2:0)+
      feedback+cost-(penalty?70:0);
    const reason=[relevance?'Task terms match':'No direct term match',row.state,
      feedback>0?'rated useful':feedback<0?'rated less useful':'',
      cost>0?'lower cost':cost<0?'higher cost':'',row.overlap?'similar uses':'',penalty?'possible change':'']
      .filter(Boolean).join(' · ');
    // A saved row may also contain a private route pin and parent key.
    // Keep them out of the ranked projection and its response budget.
    const {id,stamp,location,kind,label,category,description,state,risk,overlap,connectorIndex,connectorName,readable}=row;
    return {id,stamp,location,kind,label,category,description,state,risk,overlap,score,reason,matched:relevance>0,
      ...(connectorIndex!==undefined&&{connectorIndex}),...(connectorName&&{connectorName}),...(readable&&{readable})};
  }).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
  const output:RankedTool[]=[];
  let remaining=192*1024-2;
  for(const row of ranked){
    remaining-=Buffer.byteLength(JSON.stringify(row))+1;
    if(remaining<0||output.length===256)break;
    output.push(row);
  }
  return output;
}
