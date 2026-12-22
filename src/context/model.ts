import {sourceText} from '../source-files.ts';
import {createHash} from 'node:crypto';
import {fail,isRecord,only,textField,type Data} from '../contracts.ts';

// A change to how service transitions are assembled requires a new graph,
// but does not change the extracted facts or identity of unchanged files.
export const recipe='static-context.v12';
export const fileRecipe='static-context.v11';
// Include only the newest grammar needed by this snapshot or individual
// blob. Updating a router must not invalidate an unrelated Go or Rust map.
export function sourceRecipe(paths:string[]){
  if(paths.some(path=>!/(?:^|\/)(?:pyproject\.toml|setup\.cfg)$|\.(?:java|kt|go|pyi?|[cm]?[jt]sx?|proto|rs)$/.test(path)))return fileRecipe;
  if(paths.some(path=>/\.(?:java|kt|pyi?|[cm]?[jt]sx?)$/.test(path)))return 'static-context.v10';
  if(paths.some(path=>/\.proto$/.test(path)))return 'static-context.v9';
  if(paths.some(path=>/\.rs$/.test(path)))return 'static-context.v8';
  return 'static-context.v6';
}
export const sourceKinds=['repo','folder','link','service'] as const;
export const entityKinds=['service','package','symbol','schema','endpoint','topic','deployment','repository','decision','incident','test','file','folder','link','service-source'] as const;
export const relationKinds=['contains','calls','depends','imports','uses','implements','publishes','subscribes','event','deploys','tests','references'] as const;
export const certainties=['declared','observed','inferred','conflicting'] as const;
export const propagations=['unknown','supports','stops','incompatible'] as const;
export const directions=['incoming','outgoing','both'] as const;
export type SourceKind=typeof sourceKinds[number];
export type EntityKind=typeof entityKinds[number];
export type RelationKind=typeof relationKinds[number];
export type Certainty=typeof certainties[number];
export type Propagation=typeof propagations[number];
export type Direction=typeof directions[number];
export type LocalCheckout={instance:string;commit:string;branch:string|null;selectionDigest:string};
export type RemoteRef={repositorySourceId:string;ref:string;commit:string;observedAt:number};
export type DeploymentRevision={repositorySourceId:string;service:string;environment:string;deploymentId:string;
  artifact:string;commit:string;observedAt:number};
export type Binding={id:string;kind:SourceKind;name:string;reference:string|null;scope:string|null;version:number;
  revision:string|null;mode:'reference'|'snapshot';checkedAt:number|null;changedAt:number|null;expiresAt:number|null;gaps:string[];
  checkout?:LocalCheckout;checkoutFence?:string;remote?:RemoteRef|null;deployment?:DeploymentRevision|null};
export type Entity={key:string;name:string;kind:EntityKind;path:string|null;line:number|null;service:string|null;
  environment:string|null;version:string|null;aliases:string[]};
export type Relation={from:string;to:string;kind:RelationKind;certainty:Certainty;path:string|null;line:number|null;
  environment:string|null;propagation:Propagation;note:string|null;change?:string|null};
export type FileInput={path:string;text:string;language:string;service:string|null};
export type Reference={target:string;line:number;kind:'imports'|'calls'|'uses'};
export type Facts={references:Reference[];partial:boolean};
export type MappedFile=Omit<FileInput,'text'>&{blobId:string;facts:Facts};
export type Snapshot={binding:Binding;entities:Entity[];relations:Relation[];files:MappedFile[]};
export type Citation={id:string;sourceId:string;path:string|null;line:number|null;note:string|null;artifact:string|null};
export type NodeSummary={id:string;name:string;kind:EntityKind};
export type Node=NodeSummary&{key:string;environment:string|null;version:string|null;sourceIds:string[];aliases:string[];
  serviceIds:string[];citations:Citation[];httpRoute?:{method:string;path:string}};
export type EdgeSummary={id:string;from:string;to:string;kind:RelationKind;certainty:Certainty;httpMatch?:'route'|'host_only'};
export type Edge=EdgeSummary&{environment:string|null;propagation:Propagation;change:string|null;citations:Citation[];serviceTransition:boolean;viaEndpoint?:string};
export type MapGraph={nodes:Node[];edges:Edge[];unresolved:number;truncated:boolean};

export function choice<const T extends readonly string[]>(value:unknown,choices:T):T[number]{
  if(typeof value!=='string'||!choices.includes(value))fail(400,'Unsupported context value.');
  return value as T[number];
}
export function numberField(value:unknown,min:number,max:number):number{
  const n=typeof value==='string'&&/^(0|[1-9][0-9]{0,14})$/.test(value)?Number(value):value;
  if(typeof n!=='number'||!Number.isSafeInteger(n)||n<min||n>max)fail(400,'Invalid context number.');
  return n;
}
export function optText(value:unknown,max:number):string|null{
  return value===undefined||value===null?null:textField(value,max);
}
export function pathField(value:unknown):string{
  const path=textField(value,300);
  if(/[:\\\x00-\x1f\x7f]/.test(path)||path.split('/').some(part=>!part||part==='.'||part==='..'))fail(400,'Expected a relative snapshot path.');
  if(path.split('/').some(part=>/^(?:\.git|\.env(?:\..+)?|\.ssh|\.aws|\.npmrc|\.netrc|\.git-credentials|id_rsa|id_ed25519|credentials|secrets(?:\..+)?|.*\.(?:pem|key|pfx|p12))$/i.test(part)))
    fail(403,'This path is outside the permitted context projection.');
  return path;
}
export function record(value:unknown,keys:string):Data{
  if(!isRecord(value))fail(400,'Expected a context record.');
  only(value,keys);
  return value;
}
export function boundedArray<T>(value:unknown,max:number,convert:(item:unknown)=>T):T[]{
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.length>max)fail(400,'Invalid or excessive context items.');
  return value.map(convert);
}
export function semanticKey(value:unknown):string{
  const key=textField(value,180);
  if(/[\x00-\x1f\x7f\\]/.test(key)||key.startsWith('/')||key!==key.trim())fail(400,'Invalid semantic key.');
  return key;
}
function entity(value:unknown):Entity{
  const a=record(value,'key name kind path line service environment version aliases');
  const path=a.path===undefined?null:pathField(a.path);
  const line=a.line===undefined?null:numberField(a.line,1,1_000_000);
  if(line!==null&&!path)fail(400,'A line requires a snapshot path.');
  return {key:semanticKey(a.key),name:textField(a.name,160),kind:choice(a.kind,entityKinds),path,line,
    service:a.service===undefined?null:semanticKey(a.service),environment:optText(a.environment,60),version:optText(a.version,120),
    aliases:boundedArray(a.aliases,12,semanticKey).sort()};
}
function relation(value:unknown):Relation{
  const a=record(value,'from to kind certainty path line environment propagation note change');
  const path=a.path===undefined?null:pathField(a.path);
  const line=a.line===undefined?null:numberField(a.line,1,1_000_000);
  if(line!==null&&!path)fail(400,'A line requires a snapshot path.');
  return {from:semanticKey(a.from),to:semanticKey(a.to),kind:choice(a.kind,relationKinds),path,line,
    certainty:a.certainty===undefined?'declared':choice(a.certainty,certainties),
    propagation:a.propagation===undefined?'unknown':choice(a.propagation,propagations),
    environment:optText(a.environment,60),note:optText(a.note,600),change:optText(a.change,1800)};
}
function file(value:unknown):FileInput{
  const a=record(value,'path text language service');
  const path=pathField(a.path);
  const text=sourceText(textField(a.text,24000,true));
  if(/(?:AKIA|ASIA)[0-9A-Z]{16}|\b(?:gh[pousr]_[\w]{30,}|github_pat_[\w]{30,}|xox[baprs]-[\w-]{16,})\b/.test(text))fail(400,'Remove sensitive material before mapping.');
  const language=optText(a.language,40)?.toLowerCase()??(path.split('/').at(-1)!.split('.').pop()??'');
  return {path,text,language,service:a.service===undefined?null:semanticKey(a.service)};
}
function uniqueKeys<T>(items:T[],key:(item:T)=>string):T[]{
  if(new Set(items.map(key)).size!==items.length)fail(400,'Duplicate context key.');
  return items.sort((a,b)=>compare(key(a),key(b)));
}
export function snapshotInput(a:Data){
  const files=uniqueKeys(boundedArray(a.files,150,file),file=>file.path);
  if(files.reduce((n,f)=>n+Buffer.byteLength(f.text),0)>384000)fail(413,'Context snapshot exceeds its byte budget.');
  const paths=new Map(files.map(f=>[f.path,f.text.split(/\r\n|\n|\r/).length]));
  const entities=uniqueKeys(boundedArray(a.entities,150,entity),entity=>entity.key);
  const relations=boundedArray(a.relations,300,relation).sort((a,b)=>compare(JSON.stringify(a),JSON.stringify(b)));
  for(const item of [...entities,...relations]){
    if(item.path&&(!paths.has(item.path)||(item.line??1)>(paths.get(item.path)??0)))
      fail(400,'A citation must refer to a supplied snapshot path and line.');
  }
  return {files,entities,relations,gaps:boundedArray(a.gaps,20,v=>textField(v,260)).sort()};
}
export const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
export const hash=(...parts:unknown[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export const mapId=(...parts:unknown[])=>'map_'+hash(...parts);
export function opaqueId(value:unknown):string{
  if(typeof value!=='string'||!/^map_[\da-f]{64}$/.test(value))fail(400,'Invalid graph identifier.');
  return value;
}
export const citation=(sourceId:string,path:string|null=null,line:number|null=null,note:string|null=null,artifact:string|null=null):Citation=>
  ({id:mapId(sourceId,path,line,note,artifact),sourceId,path,line,note,artifact});
export const nodeSummary=({id,name,kind}:Node):NodeSummary=>({id,name,kind});
export const edgeSummary=({id,from,to,kind,certainty,httpMatch}:Edge):EdgeSummary=>({id,from,to,kind,certainty,...(httpMatch&&{httpMatch})});
