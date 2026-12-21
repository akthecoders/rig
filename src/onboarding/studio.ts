import {createHash,randomBytes} from 'node:crypto';
import type {Data} from '../contracts.ts';
import {readPlaybookDefinition} from '../playbooks.ts';
import {interactive,plain} from '../studio-terminal.ts';

type Call=(op:string,input?:Data,p?:string)=>Promise<Data>;
type State={
  projectId?:string;scope:string;selected?:string;context:string;tools:boolean;library:boolean;rich?:boolean;
  target?:{workItemId:string;taskId:string;sessionId:string;expectedTaskRevision:string};
};
type Kind='library'|'compare'|'withdraw'|'note'|'brief'|'steps'|'advice'|'scan'|'catalog'|'forget'|'replace';
type Review={kind:Kind;scope:string;data:Data;expiresAt:number;until:number};

function choice(value:string,rows:Data[]){
  const row=/^[1-9]\d{0,3}$/.test(value)?rows[Number(value)-1]:undefined;
  if(!row)throw Error('Choose a number from the current review.');
  return row;
}
const pin=(c:Data)=>createHash('sha256').update([c.source,c.protocol,c.endpoint].join(' ')).digest('hex');
const lines=(value:string)=>value.trim().replaceAll('\\n','\n');
const ref=(s:Data)=>({sourceId:s.sourceId,revision:s.revision});
const cite=(c:Data)=>c.title+' v'+c.revision+' · '+(c.heading?c.heading+' · ':'')+'L'+c.line;
const audience=(s:Data)=>[s.scope,s.group,s.purpose].filter(Boolean).join(' · ');
const fresh=()=>Error('That review expired or changed. Reopen the list or brief and review again.');
function connection(review:Data,row:Data){
  const matches=review.connections?.filter((c:Data)=>c.id===row.id);
  const c=matches?.length===1?matches[0]:undefined;
  if(c?.source&&c.endpoint&&['current','legacy'].includes(c.protocol)&&
      (c.pairing==='unpaired'||c.pairing==='paired'&&review.expiresAt<=c.expiresAt))return c;
}

export function studioLibrary(call:Call,say:(...args:unknown[])=>void,get:()=>State){
  // Only the immediately displayed choice may be acted on. A different
  // command, a cancellation, an error or a late RPC must not revive it.
  let pending:Review|undefined,timer:ReturnType<typeof setTimeout>|undefined,sequence=0;
  function clear(){
    sequence++;
    clearTimeout(timer);
    pending=timer=undefined;
  }
  function display(review:Data,shown:boolean){
    for(const row of review.locations)say(row.location,'·',row.status,'·',row.count,'found ·',row.withheld,'withheld');
    review.entries.forEach((e:Data,i:number)=>{
      say(i+1,e.label,'·',e.location,e.state,e.risk,'·',e.description);
      if(e.connectorIndex===undefined)return;
      const c=connection(review,e);
      if(!c)return say('Inspection unavailable. Check pairing and scan again.');
      if(shown)say(c.source,'·',c.protocol,'·',c.endpoint);
      else say('Destination pin starts with',pin(c).slice(0,12));
      say(c.pairing==='paired'?'Uses the paired gateway until '+new Date(c.expiresAt).toLocaleString():'No gateway pairing.');
    });
    for(const row of review.inspections)say('Inspection ·',row.status,'·',row.withheld,'withheld');
    if(review.connections?.length){
      say(shown?'/tools inspect N':'/tools inspect N PIN','sends handshake and metadata requests to one trusted loopback source. No task, resource content or tool runs.');
      if(!shown)say('Use the full lowercase SHA-256 of “source protocol endpoint” from Settings, single spaces and no final newline. Never paste an address or credential.');
    }
    say('/tools keep 1 3 [ignore 2] or /tools ignore 2 replaces saved choices in scanned locations. Review any removals or changed choices before confirming.');
  }
  async function run(cmd:string,arg:string){
    const old=pending;
    clear();
    const ticket=sequence,state=get(),{projectId,selected,target}=state;
    const scope=JSON.stringify(state),[first,...words]=arg.trim().split(/\s+/);
    const live=()=>ticket===sequence&&scope===JSON.stringify(get());
    const rich=()=>state.rich===true&&interactive();
    const current=old?.scope===scope&&old.expiresAt>Date.now()&&old.until>performance.now()?old:undefined;
    function requireReview(kind:Kind){
      if(current?.kind!==kind||!live()||current.expiresAt<=Date.now()||current.until<=performance.now())throw fresh();
      return current.data;
    }
    function offer(kind:Kind,data:Data,expiry=0,ttl=600_000){
      const remaining=expiry?Math.min(ttl,expiry-Date.now()):ttl;
      if(!live()||remaining<=0)throw fresh();
      pending={kind,scope,data,expiresAt:Date.now()+remaining,until:performance.now()+remaining};
      timer=setTimeout(clear,remaining).unref();
    }
    async function read(op:string,input:Data={}){
      if(!live())throw fresh();
      const result=await call(op,input,cmd==='/tools'?undefined:projectId);
      if(!live())throw fresh();
      if(result.validUntil&&result.validUntil<=Date.now())throw fresh();
      return result;
    }
    if(cmd==='/tools'){
      if(!state.tools)throw Error('Use a private device profile for tool discovery.');
      if(arg==='help'){
        say('/tools [TOPIC]   /tools rate N yes|no   /tools forget N   /tools cancel');
        say('/tools scan rig [codex|claude|cursor|vscode|cli|organization] · only named locations are scanned.');
        return say('/tools inspect N [PIN]   /tools keep 1 3 ignore 2 · review the locations and replacement first.');
      }
      if(arg==='cancel')return say('Tool review closed.');
      async function showScan(data:Data){
        const saved=await read('discovery.list',{query:''});
        if(!data.basis||saved.basis!==data.basis)throw fresh();
        const locations=new Set(data.locations.map((v:Data)=>v.location));
        const previous=saved.entries.filter((e:Data)=>locations.has(e.location));
        const shown=rich();
        offer('scan',{review:data,shown,previous},data.expiresAt);
        display(data,shown);
        if(previous.length)say(previous.length,'saved in these locations. Include any entries to retain. Inspect earlier MCP capabilities again to keep them.');
      }
      async function saveChoices(input:Data){
        // The review handle pins the catalog basis and scan. The daemon
        // rechecks both before committing against the exact prior revision.
        const result=await read('discovery.save',input);
        return say('Tool catalog saved · v'+result.revision);
      }
      if(arg==='replace confirm')return saveChoices(requireReview('replace'));
      if(first==='scan'){
        if(!words.length)throw Error('Name the locations to scan. Use /tools help for options.');
        return showScan(await read('discovery.scan',{locations:words}));
      }
      if(first==='inspect'||first==='keep'||first==='ignore'){
        const {review,shown,previous}=requireReview('scan');
        if(first==='inspect'){
          const row=choice(words[0],review.entries),c=connection(review,row);
          if(!c||row.connectorIndex===undefined)throw Error('Check pairing and scan again. Choose one configured Rig connector.');
          if(shown?!rich()||words.length!==1:words.length!==2||words[1]!==pin(c))
            throw Error('Scan again and confirm the exact destination. Plain mode needs /tools inspect N PIN using the full 64-character digest.');
          return showScan(await read('discovery.inspect',{review:review.review,id:row.id}));
        }
        if(!/^(?:keep(?:\s+[1-9]\d*)+(?:\s+ignore(?:\s+[1-9]\d*)+)?|ignore(?:\s+[1-9]\d*)+)$/.test(arg)||
           new Set(words).size!==words.length)throw Error('Choose distinct numbers, for example /tools keep 1 3 ignore 2.');
        const split=words.indexOf('ignore');
        const decisions=words.flatMap((w,i)=>{
          if(w==='ignore')return [];
          const {id,stamp}=choice(w,review.entries);
          return [{id,stamp,decision:first==='ignore'||split>=0&&i>split?'ignored':'kept'}];
        });
        const input={review:review.review,decisions};
        const changes=previous.flatMap((e:Data)=>{
          const next=decisions.find(row=>row.id===e.id&&row.stamp===e.stamp);
          return next?.decision===e.decision?[]:[{entry:e,decision:next?.decision??'remove'}];
        });
        if(!changes.length)return saveChoices(input);
        say('Review catalog replacement ·',decisions.length,'selected ·',changes.length,'previous choices affected');
        for(const {entry:e,decision} of changes)
          say(e.location,'·',e.label,'·',e.kind,'·',e.decision,'→',decision,'· useful',e.useful,'· less useful',e.lessUseful);
        say('Unselected entries and their feedback will be removed, including missing or uninspected capabilities. Other locations stay unchanged.');
        offer('replace',input,review.expiresAt);
        return say('/tools replace confirm to save these choices or /tools cancel to leave the catalog unchanged.');
      }
      if(arg==='forget confirm'){
        const input=requireReview('forget');
        const result=await read('discovery.forget',input);
        return say('Catalog entry removed · v'+result.revision);
      }
      if(first==='forget'||first==='rate'){
        const {basis,entries}=requireReview('catalog'),e=choice(words[0],entries);
        const input={basis,id:e.id,stamp:e.stamp};
        if(first==='forget'&&words.length===1){
          offer('forget',input);
          return say('Forget',e.label,'from',e.location,'and any linked catalog entries? /tools forget confirm or /tools cancel. The installation stays in place.');
        }
        if(first!=='rate'||words.length!==2||!['yes','no'].includes(words[1]))throw Error('Use /tools rate N yes|no or /tools forget N.');
        if(e.stale||e.decision!=='kept')throw Error('Rate only a current, kept tool. Review the catalog again.');
        await read('discovery.feedback',{...input,useful:words[1]==='yes'});
        return say('Private ranking feedback saved for',e.label+'.');
      }
      const data=await read('discovery.list',{query:first==='find'?words.join(' '):arg});
      offer('catalog',data);
      data.entries.forEach((e:Data,i:number)=>say(i+1,e.label,'·',e.location,e.decision,e.stale?'· stale':e.proven?'· confirmed use':'· use unproven',
        '·',e.risk,'·',e.reason,'· useful',e.useful,'· less useful',e.lessUseful));
      return say(data.entries.length,'saved · /tools rate N yes|no   /tools forget N   /tools scan rig   /tools help');
    }

    if(!state.library||selected&&selected!==projectId)throw Error('Choose an available private project or return to your personal library.');
    if(arg==='help'){
      say('/library [project|profile]   /library show N   /library review N   /library edit N | REPLACEMENT   /library withdraw N');
      say('/onboard add TITLE | TEXT   /onboard add-profile TITLE | TEXT   /onboard add-team GROUP | TITLE | TEXT   /onboard add-org GROUP | TITLE | TEXT');
      say('Use literal \\n for new lines. Only paste plain text without secrets. All entries stay private, including team and organization labels.');
      say('/onboard set owner|purpose|title|origin|expiry VALUE   /onboard save [REVIEWED NUMBERS]   /onboard cancel');
      say('/library renew N YYYY-MM-DD uses midnight UTC. To clear expiry or owner, set the field to none.');
      say('/library compare N LINE | QUESTION compares a known section after /library show N, using an explicit embedding provider.');
      say('/onboard [TOPIC]   /onboard source N   /onboard skip N   /onboard answer N | VALUE   /onboard steps');
      return say('/onboard advice answer|questions needs an interactive Chat review. Use /onboard find TOPIC to search for command words.');
    }
    if(arg==='cancel')return say('Knowledge review closed. No changes submitted.');
    const destination=(s:Data)=>s.projectOnly?'private project · '+state.scope:'private profile library';
    function metadata(s:Data){
      say(s.title,'· v'+s.revision,'·',s.origin,'·',audience(s),'·',destination(s));
      say(s.owner?'Owner · '+s.owner:'No owner recorded',s.clarification?'· linked answer':'',
        s.expired?'· inactive':s.expiresAt?'· expires '+new Date(s.expiresAt).toISOString():'· no expiry');
    }
    async function refresh(snapshot:string){
      const result=await read('onboarding.list');
      if(result.basis!==snapshot)throw fresh();
      return result.sources as Data[];
    }
    async function detail(s:Data,snapshot:string){
      if(s.expired&&s.clarification)throw Error('An inactive answer can only be withdrawn.');
      const data=await read('onboarding.get',ref(s));
      if(data.snapshot!==snapshot||data.source.sourceId!==s.sourceId||data.source.revision!==s.revision)throw fresh();
      return data;
    }
    function section(row:Data){
      if(row.heading)say('§',row.heading);
      row.text.split('\n').forEach((line:string,i:number)=>say('L'+(row.line+i),'·',line));
    }
    async function preview(entry:Data,snapshot?:string,previous?:Data){
      const data=await read('onboarding.preview',{entry});
      if(snapshot&&snapshot!==data.snapshot||!data.review||!data.source?.sourceId||
          previous&&data.source.sourceId!==previous.sourceId)throw fresh();
      const facts=data.index.sections.flatMap((s:Data)=>s.facts);
      say('Review private source · only the lines below will be indexed.');
      metadata(data.source);
      if(entry.scope!=='personal')say('Audience is a private label. Nothing is published.');
      if(previous){
        if(previous.title!==entry.title||previous.origin!==entry.origin)say('!','The title or origin has changed.');
        say('Replacing this source withdraws all linked answers, including other projects. Visible dependent answers ·',data.dependentAnswers);
      }
      say(data.added,'added ·',data.changed,'changed ·',data.unchanged,'unchanged ·',data.removed,'removed ·',data.excluded,'lines excluded');
      data.index.sections.forEach(section);
      for(const f of data.conflicts)say('Conflict ·',cite(f.citation),'·',f.quote);
      facts.forEach((f:Data,i:number)=>say(i+1,'· L'+f.line,'·',f.quote,data.source.reviewedFactIds.includes(f.factId)?'· previously reviewed':''));
      offer('note',{entry,facts,previous,snapshot:data.snapshot,review:data.review,source:data.source},data.validUntil);
      say('/onboard set owner|purpose|title|origin|expiry VALUE to revise. Use policy, practice or preference for purpose and a future ISO date for expiry.');
      say('/onboard save [REVIEWED NUMBERS] · select every statement you reviewed, including unchanged ones. All others remain pending. /onboard cancel');
    }
    function expiry(value:string){
      if(!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?Z)?$/.test(value))throw Error('Use YYYY-MM-DD at 00:00 UTC or YYYY-MM-DDTHH:mmZ.');
      const date=Date.parse(value);
      if(!Number.isSafeInteger(date)||date<=Date.now()||!new Date(date).toISOString().startsWith(value.replace(/Z$/,'')))
        throw Error('Use a valid future date in UTC.');
      return date;
    }
    if(cmd==='/library'){
      if(!arg||arg==='project'||arg==='profile'){
        if(arg==='project'&&!projectId)throw Error('Open a private project first.');
        const list=await read('onboarding.list');
        const sources=list.sources.filter((s:Data)=>!arg||s.projectOnly===(arg==='project'));
        offer('library',{sources,basis:list.basis},list.validUntil);
        say('Private knowledge ·',state.scope,'·',sources.length,'sources');
        sources.forEach((s:Data,i:number)=>say(i+1,s.title,'· v'+s.revision,'·',audience(s),s.expired?'· inactive':'',
          s.clarification?'· linked answer':'',s.projectOnly?'· project':'· profile'));
        say('/library show N   /library review N   /library edit N | REPLACEMENT   /library renew N DATE   /library withdraw N');
        return say('/onboard TOPIC   /onboard add TITLE | TEXT   /library help');
      }
      if(arg==='withdraw confirm'){
        const {source,basis}=requireReview('withdraw');
        await refresh(basis);
        requireReview('withdraw');
        const result=await read('onboarding.withdraw',{sourceId:source.sourceId,expectedRevision:source.revision});
        if(result.withdrawn!==true||result.sourceId!==source.sourceId)throw Error('Withdrawal unconfirmed. Check /library.');
        return say('Source withdrawn ·',source.title);
      }
      if(first==='measure'){
        const {request,previewId,code,basis,line,count}=requireReview('compare');
        if(!rich()||arg!=='measure '+code)throw fresh();
        await refresh(basis);
        requireReview('compare');
        const result=await read('onboarding.compare',{...request,previewId});
        if(!rich()||result.snapshot!==basis||result.version!==1||result.changedSearch!==false||
          result.targetLine!==line||result.count!==count)throw fresh();
        const rank=(row:Data)=>'rank '+row.rank+' of '+count+(row.tied>1?' · '+row.tied+' tied':'');
        say('L'+line,'· Rig source search ·',result.firstMatch===null?'no match':result.firstMatch?'first match':'different first match');
        say('Embedding similarity ·',rank(result.similarity),'· word overlap ·',rank(result.overlap));
        return say('Reused locally ·',result.reused,'· search settings unchanged.');
      }
      const {sources,basis}=requireReview('library');
      if(first==='compare'){
        if(!rich())throw Error('Use interactive Studio to compare a known answer.');
        const trial=/^compare\s+(\d+)\s+([1-9]\d{0,4})\s*\|\s*(.+)$/.exec(arg);
        if(!trial)throw Error('Use /library compare N LINE | QUESTION after /library show N.');
        const source=choice(trial[1],sources),data=await detail(source,basis);
        const choices=data.comparison?.choices,line=Number(trial[2]);
        if(!data.comparison?.enabled||!choices?.length)throw Error('Choose an embedding provider and a source with multiple reviewed sections.');
        const target=choices.findIndex((row:Data)=>row.line===line);
        if(target<0)throw Error('Choose a comparison line from /library show N.');
        const request={...ref(source),sectionId:choices[target].sectionId,query:trial[3].trim()};
        const start=performance.now();
        const review=await read('onboarding.compareReview',request);
        const {route,sections}=review;
        if(!rich()||review.snapshot!==basis||review.version!==1||!review.previewId||
          review.query!==request.query||review.target!==target||!route?.model||!route.destination||route.fallback||
          sections?.length!==choices.length||!sections.every((row:Data,i:number)=>{
            const section=data.index.sections.find((s:Data)=>s.sectionId===choices[i].sectionId);
            const fields=section?.facts.filter((f:Data)=>source.reviewedFactIds.includes(f.factId));
            return fields?.length&&row.line===choices[i].line&&typeof row.sent==='boolean'&&
              row.text===[section.heading,...fields.map((f:Data)=>f.quote)].filter(Boolean).join('\n');
          }))throw fresh();
        const emit=(label:string,value:unknown)=>{
          const text=JSON.stringify(value);
          if(!text||plain(text)!==text)throw Error('Cannot display this comparison exactly.');
          say(label,text);
        };
        say('One comparison. Your choice and line labels stay local. The expected passage may be sent. Search settings will stay unchanged.');
        emit('Provider',route);emit('Send question',request.query);
        for(const row of sections)emit((row.sent?'Send':'Reuse locally')+' · L'+row.line+(row.line===line?' · expected':''),row.text);
        const code=randomBytes(4).toString('hex');
        offer('compare',{basis,line,request,previewId:review.previewId,code,count:choices.length},data.validUntil,60_000-(performance.now()-start));
        return say('After reviewing the destination and text, use /library measure',code,'within 60 seconds or /library cancel.');
      }
      const edit=/^edit\s+(\d+)\s*\|\s*([\s\S]+)$/.exec(arg);
      const source=choice(edit?.[1]??words[0],sources);
      if(first==='withdraw'&&words.length===1){
        await refresh(basis);
        requireReview('library');
        metadata(source);
        say('!','Withdraw this private source and all linked answers, including those in other projects? Separate playbook copies remain.');
        offer('withdraw',{source,basis},current!.expiresAt);
        return say('/library withdraw confirm   /library cancel');
      }
      const renew=first==='renew'&&words.length===2;
      if(!edit&&!renew&&(!['show','review'].includes(first)||words.length!==1))throw Error('Use /library help to see source commands.');
      const data=await detail(source,basis);
      if(first==='show'){
        metadata(source);
        for(const part of data.index.sections) {
          section(part);
          for(const f of part.facts)say(source.reviewedFactIds.includes(f.factId)?'Reviewed':'Pending','· L'+f.line,'·',f.quote);
        }
        if(data.comparison?.enabled)say('Compare this source · /library compare',words[0],'LINE | QUESTION · choose line',
          data.comparison.choices.map((row:Data)=>row.line).join(', '));
        else if(data.comparison)say('Enable Embedding comparison in Settings to compare a known answer.');
        offer('library',{sources,basis},data.validUntil);
        return say('/library review',words[0],'to change reviewed statements. /library edit',words[0],'| REPLACEMENT replaces all text.');
      }
      if(source.expired&&!renew)throw Error('Use /library then /library renew N DATE to review a new expiry.');
      const {sourceId,revision,title,scope:level,purpose,projectOnly,origin,group,owner,expiresAt}=source;
      return preview({sourceId,expectedRevision:revision,title,scope:level,purpose,projectOnly,origin,
        ...(group&&{group}),...(owner&&{owner}),...(renew?{expiresAt:expiry(words[1])}:expiresAt?{expiresAt}:{}),
        text:edit?lines(edit[2]):data.text},basis,source);
    }

    if(['add','add-team','add-org','add-profile'].includes(first)){
      const level=first==='add-team'?'team':first==='add-org'?'organization':'personal';
      const parts=arg.slice(first.length).trim().split('|');
      const group=level==='personal'?undefined:parts.shift()?.trim();
      const title=parts.shift()?.trim(),text=lines(parts.join('|'));
      if(!title||!text||level!=='personal'&&!group)throw Error('Use /onboard add TITLE | TEXT. For a team or organization use /onboard add-team or add-org GROUP | TITLE | TEXT.');
      return preview({title,text,scope:level,...(group&&{group}),purpose:'practice',projectOnly:!!projectId&&first!=='add-profile',origin:'Studio note'});
    }
    if(first==='set'){
      const {entry,snapshot,previous}=requireReview('note');
      const change=/^set\s+(title|owner|purpose|origin|expiry)\s+(.+)$/.exec(arg);
      if(!change)throw Error('Preview a note and use /onboard set owner|purpose|title|origin|expiry VALUE.');
      const [,key,value]=change,edited:Data={...entry};
      if(key==='expiry'){
        if(value==='none')delete edited.expiresAt;
        else edited.expiresAt=expiry(value);
      }else if(key==='owner'&&value==='none')delete edited.owner;
      else edited[key]=value.trim();
      return preview(edited,snapshot,previous);
    }
    if(first==='save'){
      const {entry,review,facts,source}=requireReview('note');
      if(new Set(words).size!==words.length)throw Error('Review the source again and choose each number once.');
      const result=await read('onboarding.save',{entry,review,reviewedFactIds:words.map(w=>choice(w,facts).factId)});
      if(result.sourceId!==source.sourceId||result.revision!==source.revision)throw Error('Save unconfirmed. Check /library.');
      return say('Source saved · v'+result.revision,'·',destination(source));
    }

    function showBrief(data:Data,query:string,skipped:number[]=[]){
      const refs:Data[]=[];
      function links(citations:Data[]){
        return citations.map(c=>{
          let i=refs.findIndex(r=>r.sourceId===c.sourceId&&r.revision===c.revision&&r.sectionId===c.sectionId&&r.line===c.line);
          if(i<0)i=refs.push(c)-1;
          return '['+(i+1)+'] '+cite(c);
        }).join(', ');
      }
      say('Private brief ·',state.scope,'·',query||'overview');
      for(const point of data.brief)say(point.text,'·',links(point.citations));
      data.questions.forEach((q:Data,i:number)=>{
        if(!skipped.includes(i+1))say('Question',i+1,'·',q.prompt,'·',q.owner??'Owner unknown','·',links(q.citations));
      });
      if(data.questions.length)say('/onboard answer N | VALUE   /onboard skip N · temporary, search again to restore.');
      for(const f of data.facts)say(f.state,'·',f.quote,'·',links([f.citation]));
      for(const hit of data.hits)say('Passage ·',hit.reason,'·',hit.excerpt,'·',links([hit.citation]));
      for(const key of ['hits','facts','questions'])if(data.omitted?.[key])say(data.omitted[key],'additional',key,'omitted.');
      if(!data.hits.length)say('No matching knowledge. /library lists private sources.');
      if(refs.length)say('/onboard source N opens citation [N].');
      if(data.playbook)say('/onboard steps reviews a private playbook draft.');
      if(rich()&&data.advisor&&query&&query.length<=300){
        if(data.answerPassages?.length===0)say('Chat needs a reviewed statement naming its subject or a field directly under a matching heading.');
        else if(data.facts.some((f:Data)=>f.state==='reviewed'))say('/onboard advice answer · review Chat destinations and quotations');
        if(data.questions.length&&!skipped.length)say('/onboard advice questions · review Chat destinations and question list');
      }
      offer('brief',{query,data,refs,skipped},data.validUntil);
    }
    if(first==='source'||first==='skip'||first==='answer'){
      const {query,data,refs,skipped}=requireReview('brief');
      if(first==='source'&&words.length===1){
        const citation=choice(words[0],refs),result=await detail(citation,data.snapshot);
        const part=result.index.sections.find((s:Data)=>s.sectionId===citation.sectionId&&s.line<=citation.line&&s.endLine>=citation.line);
        if(!part)throw fresh();
        metadata(result.source);
        say('Citation',words[0],'· L'+citation.line);
        section(part);
        offer('brief',{query,data,refs,skipped},data.validUntil);
        return say('Return to the full brief with /onboard',query?'find '+query:'');
      }
      const answer=/^answer\s+(\d+)\s*\|\s*(.+)$/.exec(arg);
      const n=answer?.[1]??words[0],question=choice(n,data.questions);
      if(skipped.includes(Number(n)))throw Error('Question skipped. Search again before answering.');
      const sources=await refresh(data.snapshot);
      if(first==='skip'&&words.length===1)return showBrief(data,query,[...skipped,Number(n)]);
      if(!answer?.[2]?.trim())throw Error('Use /onboard answer N | VALUE or /onboard skip N.');
      const parents=question.citations.map((c:Data)=>sources.find(s=>s.sourceId===c.sourceId&&s.revision===c.revision));
      const parent=parents[0];
      if(!parent||parents.some((s:Data|undefined)=>!s||s.expired||s.scope!==parent.scope||s.group!==parent.group||s.purpose!==parent.purpose))
        throw Error('Check each source separately. Linked answers require current sources with the same audience, group and purpose.');
      say('Question ·',question.prompt);
      for(const c of question.citations)say('Linked to',cite(c));
      return preview({title:('Clarification · '+question.field+' · '+question.subject).slice(0,120).toWellFormed(),
        scope:parent.scope,...(parent.group&&{group:parent.group}),purpose:parent.purpose,projectOnly:!!projectId,
        ...(question.owner&&{owner:question.owner}),origin:'Private clarification',
        text:(question.subject?(question.answerHeading??'# '+question.subject)+'\n':'')+question.field+': '+answer[2].trim(),
        answerTo:{query,questionId:question.questionId,basis:data.basis}},data.snapshot);
    }

    if(['steps','step','name','save-steps'].includes(first)){
      const {data,query,definition:draft}=requireReview(first==='steps'?'brief':'steps');
      const definition=readPlaybookDefinition(draft??data.playbook);
      const canSave=target&&projectId&&data.hits.length>0;
      if(arg==='save-steps'){
        if(!canSave)throw Error('Open a private task and review a brief with matching evidence first.');
        const result=await read('onboarding.playbook',{...target,query,basis:data.basis,definition});
        if(!result.templateId||!result.revision)throw Error('Save unconfirmed. Check /playbooks.');
        return say('Private template saved · v'+result.revision,'· /playbooks to review it. No run started.');
      }
      const step=/^step\s+(\d+)\s+([^|]+)\|(.+)$/.exec(arg);
      if(step&&step[2].trim()&&step[3].trim()){
        const row=choice(step[1],definition.steps);
        row.label=step[2].trim();
        row.prompt=step[3].trim();
      }else if(first==='name'&&words.length)definition.name=arg.slice(4).trim();
      else if(arg!=='steps')throw Error('Use /onboard steps from a brief, then /onboard step N LABEL | PROMPT or /onboard name TITLE.');
      // Validate the edited copy before echoing any operator text, including
      // on redirected terminals. Saving revalidates it in the daemon.
      readPlaybookDefinition(definition);
      await refresh(data.snapshot);
      offer('steps',{data,query,definition},data.validUntil);
      say('Private template draft ·',definition.name,'·',state.scope);
      definition.steps.forEach((s:Data,i:number)=>{
        const after=s.after.map((id:string)=>definition.steps.findIndex((v:Data)=>v.id===id)+1);
        say(i+1,s.label,'·',s.required?'required':'optional','·',s.evidence==='goal'?'verified goal':'review note',
          after.length?'· after '+after.join(', '):'');
        say(s.prompt);
      });
      say('/onboard step N LABEL | PROMPT   /onboard name TITLE   /onboard cancel');
      if(canSave)return say('/onboard save-steps saves the reviewed private copy. Source changes will not update it. No work starts.');
      return say('Saving needs an open private task and a brief with matching evidence.');
    }

    if(first==='advice'){
      if(!rich())throw Error('Review Chat requests in an interactive Studio terminal. No provider contacted.');
      const {query,data,skipped}=requireReview('brief'),purpose=words[0];
      if(words.length!==1||!['questions','answer'].includes(purpose)||!data.advisor||!query||query.length>300||
        (purpose==='questions'?!data.questions.length||skipped.length:!data.facts.some((f:Data)=>f.state==='reviewed')))
        throw Error('Search again with a short topic and current reviewed statements or outstanding questions. Check Chat in Settings.');
      const request={query,basis:data.basis,purpose},start=performance.now();
      const review=await read('onboarding.adviceReview',request);
      const reviewed=data.facts.filter((f:Data)=>f.state==='reviewed');
      const excerpts:string[]=purpose==='questions'?data.questions.map((q:Data)=>q.prompt):
        data.answerPassages?.map(({factId,text}:Data)=>{
          const fact=reviewed.find((f:Data)=>f.factId===factId&&f.reviewed);
          if(fact&&text===fact.quote)return text;
          const parts=/^ {0,3}#{1,6} +(.+?) *\n\n?([^\n]+)$/u.exec(text);
          if(!fact||!parts||parts[1]!==fact.subject||parts[1]!==fact.citation.heading||parts[2]!==fact.quote)throw fresh();
          return text;
        })??reviewed.map((f:Data)=>f.quote);
      const expected=excerpts.filter(text=>text.trim()&&[...text].length<=400).slice(0,12);
      if(!rich()||review.version!==1||!review.previewId||review.question!==query||review.purpose!==purpose||
        !review.instruction||!Array.isArray(review.passages)||!expected.length||review.passages.length!==expected.length||
        !review.passages.every((p:Data,i:number)=>p.ordinal===i+1&&p.text===expected[i]))throw fresh();
      const passages=review.passages.map((p:Data)=>({id:'p'+p.ordinal,text:p.text}));
      function exact(value:unknown){
        const text=JSON.stringify(value);
        if(!text||plain(text)!==text)throw Error('The request cannot be shown exactly here. Chat review closed.');
        return text;
      }
      const endpoint=(label:string,e:Data)=>{
        if(!e.model||!e.destination)throw fresh();
        say(label,exact({model:e.model,destination:e.destination,...(e.pin&&{pin:e.pin})}));
      };
      say('Review one Chat request ·',purpose==='questions'?'rank questions':'answer from reviewed statements');
      endpoint('Primary',review);
      if(review.fallback)endpoint('Configured fallback may receive the same content',review.fallback);
      say('System instruction',exact(review.instruction));
      say('Message',exact({question:query,passages}));
      const code=randomBytes(4).toString('hex');
      offer('advice',{request,previewId:review.previewId,code},data.validUntil,90_000-(performance.now()-start));
      return say('After reviewing all content and destinations, use /onboard send',code,'within 90 seconds or /onboard cancel.');
    }
    if(first==='send'){
      const {request,previewId,code}=requireReview('advice');
      if(!rich()||arg!=='send '+code)throw Error('Chat review closed. Request a new preview before sending.');
      const response=await read('onboarding.advice',{...request,previewId});
      if(!rich()||response.version!==1)throw Error('Chat response unavailable. Review again before another request.');
      say('Chat ·',response.model,response.usedFallback?'· configured fallback':'','· check against cited evidence before relying on this reply.');
      const rows=response.questions??(response.text?[response]:[]);
      for(const row of rows)say(row.text,'·',row.citations.map(cite).join(', '));
      if(!rows.length)say('The reviewed evidence did not support a response.');
      return;
    }
    const query=first==='find'?arg.slice(4).trim():arg;
    const data=await read('onboarding.brief',{query});
    if(data.version!==1||!data.basis||!data.snapshot)throw fresh();
    showBrief(data,query);
  }
  return {run,clear};
}
