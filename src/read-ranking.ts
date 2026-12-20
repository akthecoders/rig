import type {DatabaseSync} from 'node:sqlite';
import {digest,type Data} from './contracts.ts';
import {rankCatalog} from './lab/catalog.ts';
import {lexicalTerms,relatedKinds} from './lab/intents.ts';
import {sourceFor} from '../fixtures/lab/seeds.ts';

export const readPurposes=['feature','design','review','incident'] as const;
const purposeOrder:Record<string,string[]>={
  feature:['ticket','contract','source','test','ci','decision','directory'],
  design:['ticket','contract','source','decision','test','directory','ci'],
  review:['source','test','ci','contract','ticket','decision','directory'],
  incident:['pager','metrics','release','logs','directory','ci','decision','source','ticket','contract','test']
};
const mappings:Record<string,string>={
  source:'caller',test:'commit',contract:'contract',ticket:'workitem',ci:'ci',release:'deployment',
  metrics:'metric',logs:'log',pager:'incident',directory:'person',decision:'review'
};
const rankingVersion='snapshot-ranking.v1';
const catalogTTL=300_000;
const noise=new Set(['add','change','check','draft','feature','file','fix','new','review','task','test','update']);
const text=(value:unknown)=>typeof value==='string'?value:'';

function catalog(db:DatabaseSync,projectId:string,task:Data,transport:string,query:string){
  const empty=new Map<string,ReturnType<typeof rankCatalog>[number]>();
  if(task.grant_revision==null)return {votes:empty,stamp:null};
  const grant=db.prepare('SELECT enabled,route,grant_revision FROM lab_projects WHERE project_id=?').get(projectId);
  if(!grant)return {votes:empty,stamp:null};
  const revision=Number(grant.grant_revision);
  const active=grant.enabled===1&&String(grant.grant_revision)===String(task.grant_revision)&&Number.isSafeInteger(revision)&&revision>0;
  const row=active?db.prepare('SELECT discovered,snapshot FROM lab_catalog WHERE project_id=? AND grant_revision=?').get(projectId,revision):undefined;
  const now=Date.now();
  const discovered=Number(row?.discovered);
  const expiresAt=row?discovered+catalogTTL:null;
  const fresh=!!row&&Number.isSafeInteger(discovered)&&discovered<=now&&expiresAt!==null&&now<expiresAt;
  const route=transport==='local'?String(grant.route):transport;
  const voteRows=fresh?rankCatalog(db,projectId,revision,query).filter(item=>item.route===route):[];
  const catalogVersion=row?digest([projectId,revision,row]):null;
  return {votes:new Map(voteRows.map(item=>[item.capability,item])),
    stamp:{active,route,revision:String(grant.grant_revision),catalogVersion,expiresAt,fresh}};
}

// The caller supplies a permitted manifest. This helper ranks logical names
// and consults only the local synthetic catalog, with no provider or file reads.
export function rank(db:DatabaseSync,p:string,task:Data,purpose:string,files:Data[],selected?:string[],transport='local'):
{items:Data[];binding:string}{
  const order=Object.hasOwn(purposeOrder,purpose)?purposeOrder[purpose]:[];
  const selectedById=new Map<string,number>(selected?.map((id,index)=>[id,index]));
  const reference=text(task.reference),title=text(task.title),objective=text(task.objective);
  const query=[reference,title,objective].filter(Boolean).join(' ');
  const terms=new Set([reference,title,objective].flatMap(lexicalTerms).filter(term=>!noise.has(term)));
  const referenceTerms=lexicalTerms(reference);
  const domain=new Set(relatedKinds(query).map(sourceFor));
  const {votes,stamp}=catalog(db,p,task,transport,query);
  const unique=new Map<string,Data>();
  for(const file of files){
    if(typeof file.fileId!=='string'||unique.has(file.fileId)||!Object.hasOwn(mappings,file.kind))continue;
    if(selected?selectedById.has(file.fileId):order.includes(file.kind))unique.set(file.fileId,file);
  }
  const rows=[...unique.values()].map(file=>{
    const mappingKind=mappings[file.kind],source=sourceFor(mappingKind),capability=source+'.read';
    const name=text(file.name);
    const nameTerms=[...new Set([...lexicalTerms(name.split('/').at(-1)??''),...lexicalTerms(name)])];
    const matches=nameTerms.filter(term=>terms.has(term));
    const exactReference=referenceTerms.length>0&&referenceTerms.every(term=>nameTerms.includes(term));
    const related=domain.has(source);
    const advisory=votes.get(capability);
    const observed=!!advisory?.evidenceCount;
    const vote=advisory?.helpful===true?1:advisory?.helpful===false?-1:0;
    const explanation=[
      selected?'Explicitly selected':file.changed?'Pending draft in this session':'',
      !selected&&exactReference?'Logical name matches the work reference':'',
      !selected&&matches.length?'Shared name terms '+matches.slice(0,4).join(', '):'',
      !selected&&related?'Mapped source matches the task topic':'',
      !selected&&observed?'Synthetic catalog has observed support for '+capability:'',
      !selected&&vote?'Local feedback marked '+capability+(vote>0?' useful':' less useful'):'',
      file.kind+' evidence for '+purpose
    ].filter(Boolean).join(' · ');
    const item:Data={...file,mappingKind,mappingVersion:'snapshot.'+file.kind+'.v1',source,capability,reason:explanation};
    return {item,
      order:order.indexOf(file.kind),position:selectedById.get(file.fileId)??0,exactReference,matches:matches.length,related,observed,vote};
  });
  rows.sort((a,b)=>selected?a.position-b.position:
    Number(Boolean(b.item.changed))-Number(Boolean(a.item.changed))||Number(b.exactReference)-Number(a.exactReference)||
    b.matches-a.matches||Number(b.related)-Number(a.related)||Number(b.observed)-Number(a.observed)||b.vote-a.vote||
    a.order-b.order||String(a.item.name).localeCompare(String(b.item.name),'en')||String(a.item.fileId).localeCompare(String(b.item.fileId),'en'));
  const items=rows.map(row=>row.item);
  return {items,binding:digest([rankingVersion,p,purpose,transport,task.grant_revision==null?null:String(task.grant_revision),
    stamp,selected??null,items.map(item=>[item.fileId,item.mappingVersion,item.capability,item.reason])])};
}
