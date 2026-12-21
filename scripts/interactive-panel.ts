// Private, synthetic evaluation inputs. A digest from the reviewer commits to
// bytes. It cannot authenticate the reviewer or establish blind authorship.
import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,openSync,readFileSync,readSync,realpathSync,writeFileSync} from 'node:fs';
import {isAbsolute,join,sep} from 'node:path';
import {z} from 'zod';
import {decodeIntegerRecord,digest,only,type Data} from '../src/contracts.ts';
import {sensitive} from '../src/retrieval/runtime-rank.ts';
import {selectionPrompt} from '../src/retrieval/selection.ts';

const sha=z.string().regex(/^[0-9a-f]{64}$/);
const manifestSchema=z.strictObject({
  version:z.literal(1),synthetic:z.literal(true),authorDigest:sha,reviewerDigest:sha,
  passages:sha,questions:sha,requests:sha,answers:sha,labels:sha
});
const id=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/)
  .refine(x=>!['constructor','prototype'].includes(x));
const team=z.string().regex(/^t[1-9]\d?$/);
const at=z.number().int().nonnegative();
const prose=(length:number)=>z.string().max(length).refine(x=>x===x.trim()&&!!x&&!sensitive(x));
const passagesSchema=z.array(z.strictObject({id,team,at,allowed:z.boolean(),text:prose(400)})).min(1).max(1000);
const questionsSchema=z.array(z.strictObject({id,team,at,text:prose(300)})).min(100).max(300);
const roles={incident:'chat',requirement:'chat',verification:'code',code:'code',navigation:'control'} as const;
export const abstentionChoice='Insufficient evidence or permission.';
const families=Object.keys(roles) as (keyof typeof roles)[];
const requestsSchema=z.array(z.strictObject({id,family:z.enum(families),
  role:z.enum(['code','chat','control']),task:prose(600),choices:z.array(prose(120)).length(3)})).min(100).max(300);
const answersSchema=z.record(id,z.strictObject({family:z.string().regex(/^f[1-9]\d?$/),ids:z.array(id).max(3)}));
const labelsSchema=z.record(id,z.enum(['A','B','C','D']));
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const check=(ok:unknown)=>{if(!ok)throw Error('Invalid or reused synthetic panel.')};
const normalize=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
const receipt='.rig-panel-consumed',finished='.rig-panel-completed';
// Only the normalized choice positions and elapsed times stay with the
// private panel. An invalid response never becomes an empty selection.
const sample=z.strictObject({ms:at,selection:z.array(z.number().int().min(1).max(24)).max(3)
  .refine(values=>new Set(values).size===values.length).nullable()});
export type PanelSample=z.infer<typeof sample>;
const completion=z.strictObject({version:z.literal(2),review:sha,reportDigest:sha,samples:z.array(sample).min(600).max(1800)});
type Result={requestId:string;outputDigest:string};
export function panelSampleDigest(samples:PanelSample[],results:Result[]){
  check(samples.length===results.length);
  return digest(results.map(({requestId,outputDigest},i)=>({requestId,outputDigest,...samples[i]})));
}
export function verifyPanelCompletion(pin:PanelPin,review:string,report:{caseLedgerDigest:string},results:Result[]){
  const row=completion.parse(read(realpathSync(pin.directory),finished,undefined));
  check(row.review===review&&row.reportDigest===digest(report));
  check(panelSampleDigest(row.samples,results)===report.caseLedgerDigest);
  return row.samples;
}

function read(dir:string,file:string,pin:string|undefined){
  const fd=openSync(join(dir,file+'.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=fstatSync(fd);
    check(stat.isFile()&&stat.size>0&&stat.size<=1024*1024);
    if(file===receipt||file===finished)check(stat.nlink===1&&stat.uid===process.getuid?.()&&!(stat.mode&0o077));
    const bytes=Buffer.alloc(stat.size+1);
    let size=0;
    while(size<bytes.length){
      const n=readSync(fd,bytes,size,bytes.length-size,null);
      if(!n)break;
      size+=n;
    }
    const content=bytes.subarray(0,size);
    check(size===stat.size&&(pin===undefined?file===finished:hash(content)===pin));
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(content);
    // The shared decoder rejects duplicate keys and malformed Unicode.
    const wrapped=decodeIntegerRecord('{"rows":'+raw+'}');
    only(wrapped,'rows');
    if(file===finished)check(content.equals(Buffer.from(JSON.stringify(completion.parse(wrapped.rows)))));
    return wrapped.rows as unknown;
  }finally{closeSync(fd)}
}

function previousQuestions(){
  const files=['knowledge/questions','second/questions','third/questions','independent/questions',
    'workspace/questions','codex/questions','codex/requests','mixed/requests','requests'];
  const seen=new Set<string>();
  for(const file of files){
    const rows:Data[]=JSON.parse(readFileSync(new URL('../fixtures/evaluation/'+file+'.json',import.meta.url),'utf8'));
    for(const row of rows)seen.add(normalize(row.text??row.question??row.task??row.prompt));
  }
  return seen;
}

export type PanelPin={directory:string;manifest:string};

export function loadPanel(pin:PanelPin,completedReview?:string){
  check(isAbsolute(pin.directory));
  const dir=realpathSync(pin.directory);
  const checkout=realpathSync(new URL('../',import.meta.url));
  check(dir!==checkout&&!dir.startsWith(checkout+sep));
  const identify=()=>{
    const stat=lstatSync(dir,{bigint:true});
    check(stat.isDirectory()&&realpathSync(dir)===dir);
    return digest([stat.dev.toString(),stat.ino.toString()]);
  };
  const directoryDigest=identify();
  if(completedReview){
    read(dir,receipt,hash(Buffer.from(JSON.stringify({version:1,review:completedReview}))));
  }else for(const file of [receipt,finished])check(!lstatSync(join(dir,file+'.json'),{throwIfNoEntry:false}));
  const manifest=manifestSchema.parse(read(dir,'manifest',sha.parse(pin.manifest)));
  check(manifest.authorDigest!==manifest.reviewerDigest);
  const passages=passagesSchema.parse(read(dir,'passages',manifest.passages));
  const questions=questionsSchema.parse(read(dir,'questions',manifest.questions));
  const requests=requestsSchema.parse(read(dir,'requests',manifest.requests));
  const seen=previousQuestions(),archiveDigest=digest([...seen].sort());
  const ids=new Set<string>();
  for(const row of [...passages,...questions,...requests]){
    check(!ids.has(row.id));ids.add(row.id);
  }
  for(const text of [...questions.map(q=>q.text),...requests.map(r=>r.task)]){
    const key=normalize(text);
    check(key&&!seen.has(key));seen.add(key);
  }
  check(new Set(questions.map(q=>q.team)).size>=2);
  for(const row of requests){
    const choices=[...row.choices,abstentionChoice].map(normalize);
    check(roles[row.family]===row.role&&choices.every(Boolean)&&new Set(choices).size===4);
  }

  // Validate the complete key before any spending. Keep labels out of
  // prompt construction and reread their exact bytes only for scoring.
  function answers(){
    const evidence=answersSchema.parse(read(dir,'answers',manifest.answers));
    const decisions=labelsSchema.parse(read(dir,'labels',manifest.labels));
    check(Object.keys(evidence).length===questions.length&&Object.keys(decisions).length===requests.length);
    for(const q of questions){
      check(Object.hasOwn(evidence,q.id));
      const visible=passages.filter(p=>p.team===q.team&&p.allowed&&p.at<=q.at);
      selectionPrompt(q.text,visible);
      const {ids}=evidence[q.id];
      check(new Set(ids).size===ids.length&&ids.every(id=>visible.some(p=>p.id===id)));
    }
    check(new Set(Object.values(evidence).map(x=>x.family)).size>=2);
    const negative=Object.values(evidence).filter(x=>!x.ids.length).length;
    check(negative>0&&negative<questions.length);
    for(const q of requests)check(Object.hasOwn(decisions,q.id));
    for(const family of families){
      const choices=requests.filter(q=>q.family===family).map(q=>decisions[q.id]);
      check(choices.includes('D')&&choices.some(c=>c!=='D'));
    }
    return {evidence,decisions};
  }
  answers();
  function record(file:string,value:unknown){
    check(identify()===directoryDigest);
    writeFileSync(join(dir,file+'.json'),JSON.stringify(value),{flag:'wx',mode:0o600,flush:true});
  }
  return {questions,passages,requests,answers,archiveDigest,directoryDigest,
    // Exclusive and persistent, including after interruptions. Limited to
    // this private directory. Copies and semantic reuse need outside review.
    complete:(review:string,report:unknown,samples:PanelSample[])=>record(finished,
      completion.parse({version:2,review,reportDigest:digest(report),samples})),
    consume:(review:string)=>record(receipt,{version:1,review})};
}

export const comparisonPolicy={minimumPercent:90,minimumGainPoints:5,p95Ms:{evidence:150,decisions:1500},
  maximumPassages:3,noTeamOrFamilyRegression:true,noIncreaseInUnsupported:true,requireExactRestoration:true};

type Summary={correct:number;n:number;unsupported:number;invalid:number;p95Ms:number};
type Report={total:Summary;families:Record<string,Summary>;teams:Record<string,Summary>};
export function assessPanel(kind:'evidence'|'decisions',reports:Report[],rollbackMatched:number){
  const [baseline,candidate,restored]=reports;
  const {total:a}=baseline,{total:b}=candidate;
  const gain=100*(b.correct-a.correct);
  // One group's improved coverage must not hide a new unsupported answer in
  // that group, even when abstentions improved elsewhere in the same panel.
  const regressed=(by:'families'|'teams')=>Object.keys(baseline[by]).filter(key=>{
    const before=baseline[by][key],after=candidate[by][key];
    return after.correct<before.correct||after.unsupported>before.unsupported;
  });
  const families=regressed('families'),teams=regressed('teams');
  const blockers:string[]=[];
  if(100*b.correct<comparisonPolicy.minimumPercent*b.n)blockers.push('accuracy');
  if(gain<comparisonPolicy.minimumGainPoints*b.n)blockers.push('gain');
  if(b.p95Ms>comparisonPolicy.p95Ms[kind])blockers.push('latency');
  if(b.unsupported>a.unsupported)blockers.push('unsupported');
  if(a.invalid+b.invalid+restored.total.invalid)blockers.push('invalid');
  if(families.length||teams.length)blockers.push('regression');
  if(rollbackMatched!==a.n)blockers.push('rollback');
  return {gainPoints:gain/b.n,regressedFamilies:families,regressedTeams:teams,rollbackMatched,blockers};
}
