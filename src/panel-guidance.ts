import {fail,id,isRecord,missing,only,type Data} from './contracts.ts';

// A foreground Mac sheet can report only known control names. Visible does
// not mean enabled. Never read field contents or treat a label as permission.
const shared={stop:'Stop voice',close:'Close panel',panels:'panel selector'};
const pages={
  research:{name:'Research',controls:{question:'question field',sources:'source choices',search:'Search'},
    guidance:'Ask a question across your private projects or narrow the search. Inspect the passages and limits before sending anything to a model.'},
  context:{name:'Project map',controls:{reloadMap:'Reload map'},
    guidance:'Check the mapped repositories and their revisions. Select a node to inspect its evidence and the nearby dependencies.'},
  goals:{name:'Goals',controls:{newGoal:'New goal',refresh:'Refresh'},
    guidance:'Describe an outcome, inspect the plan and choose which sources it can use. Review any proposed change separately.'},
  playbooks:{name:'Playbooks',controls:{},
    guidance:'Use your own steps and dependencies. Review a local definition before starting it. A completed step cannot grant approval or run a tool.'},
  delivery:{name:'Delivery review',controls:{newDelivery:'New delivery',coordinate:'Coordinate file changes',refresh:'Refresh'},
    guidance:'Inspect the proposed changes, compare the diff and check the evidence. Reviewing a proposal here does not publish it.'},
  skills:{name:'Private skills',controls:{teach:'Teach',refresh:'Refresh'},
    guidance:'Review a saved lesson or teach one from an example. Check what the lesson will retain before saving it.'}
};
// Only structural facts from the currently exposed Rig sheet are accepted.
// No strings from its contents, coordinates, source names or screenshots.
function panelFacts(page:string,payload:unknown){
  if(!isRecord(payload)||!['research','delivery','playbooks'].includes(page))missing();
  only(payload,'state count attention positions');
  const {state,count,attention,positions}=payload;
  const bounded=(n:unknown):n is number=>Number.isSafeInteger(n)&&Number(n)>=0&&Number(n)<=64;
  if(typeof state!=='string'||!bounded(count)||!bounded(attention)||!Array.isArray(positions)||positions.length>12||
    positions.some((n,i)=>!bounded(n)||n===0||n>count||i>0&&n<=positions[i-1]))missing();
  const common=['pending','partial','stale'];
  if(state==='none'||state==='unselected'){
    if(count||attention||positions.length)missing();
  }else if(page==='research'){
    if(![...common,'results','empty','conflict'].includes(state)||attention!==count||
      state==='empty'&&count!==0||['results','conflict'].includes(state)&&!count)missing();
  }else if(page==='delivery'){
    if(![...common,'draft','reviewed','unavailable'].includes(state)||state==='unavailable'&&(count||attention))missing();
  }else if(![...common,'open','complete'].includes(state)||count<1||count>12||attention>count||
    state==='complete'&&attention!==0)missing();
  return {state,count,attention,positions:positions.slice() as number[]};
}

function describePanel(page:string,focus:string,e:ReturnType<typeof panelFacts>){
  const {state,count,attention,positions}=e;
  const plural=(n:number,word:string)=>n+' '+word+(n===1?'':'s');
  if(state==='unselected'){
    if(page==='research')return 'There is no result summary here. Run a search first, then ask about the results.';
    if(page==='delivery')return 'Open a saved delivery and return to its details before asking about its status.';
    return 'Open a current checklist to ask about the remaining steps. Stopped checklists and editors are not included.';
  }
  if(state==='none')return 'I cannot see the panel status. Scroll the status line fully into view, then ask again.';
  if(state==='unavailable')return 'The delivery is unavailable. Refresh access before reviewing file changes.';
  const where=positions.length?' Included visible '+(positions.length===1?'row number is ':'row numbers are ')+positions.join(', ')+'.':'';
  const warning=state==='stale'?'This view is stale. Refresh before relying on these details. ':
    state==='partial'?'Coverage is partial. ':
    state==='pending'?'A review or update is pending. ':'';
  if(page==='research'){
    if(state==='empty')return 'No matching results appear in this view. Try a different question or review the selected sources.';
    const advice=state==='conflict'?'The evidence may be qualified or inconsistent. Check the original revisions.':
      attention?'Check the matching excerpts before drawing a conclusion.':'No excerpts are shown.';
    return warning+plural(count,'result')+'. '+advice+(focus==='details'?where:'');
  }
  if(page==='delivery'){
    const status=state==='draft'?'This is a delivery draft. ':state==='reviewed'?'There is a private review. ':'';
    const notes=state==='stale'||state==='pending'?'Recheck the assessment after refresh.':
      attention?plural(attention,'assessment note')+'. Review the notes, which can include information as well as concerns.':
      'No assessment notes appear here.';
    return warning+status+plural(count,'file')+'. '+notes+
      (focus==='details'?where:' A private review does not confirm that tests ran or a release occurred.');
  }
  const progress=attention?plural(attention,'required step')+' remaining.':
    state==='complete'?'All required steps are recorded. This does not prove that actions ran.':'Check the current requirements.';
  return warning+plural(count,'playbook step')+'. '+progress+(focus==='details'?where:'');
}

export function panelGuide(a:Data,hasProject:boolean,hasTask:boolean){
  const {page,intent,controls,targetPage}=a;
  const eligible=(value:unknown)=>typeof value==='string'&&Object.hasOwn(pages,value)&&
    (value==='research'||hasProject&&(value==='context'||hasTask));
  if(!eligible(page))missing();
  if(typeof intent!=='string')fail(400,'Choose a panel request.');
  const entry=pages[page as keyof typeof pages],labels:Record<string,string>={...shared,...entry.controls};
  if(!Array.isArray(controls)||!controls.includes('stop')||controls.length>Object.keys(labels).length||
    controls.some((key,i)=>typeof key!=='string'||!Object.hasOwn(labels,key)||i>0&&key<=controls[i-1]))
    fail(400,'The visible controls changed. Reopen the panel.');
  const disclosure=intent==='expandItem'||intent==='collapseItem';
  if(!disclosure&&a.expanded!==undefined)missing();
  const highlight=intent==='highlightResult'||intent==='clearHighlight';
  if(intent==='details'||intent==='attention'||highlight||disclosure){
    if(targetPage!==undefined)missing();
    const evidence=panelFacts(page,a.evidence);
    const response={version:1,page,intent,controls:[...controls],observationId:id(a.observationId),evidence};
    if(disclosure){
      const selected=page==='delivery'&&['draft','reviewed'].includes(evidence.state)&&evidence.count<=10||
        page==='playbooks'&&['open','complete'].includes(evidence.state)&&evidence.count<=12;
      if(!selected||a.expanded!==(intent==='collapseItem')||!Number.isSafeInteger(a.position)||
        !evidence.positions.includes(a.position))missing();
      return {...response,position:a.position,expanded:a.expanded,validForMs:1500};
    }
    if(highlight){
      if(page!=='research'||!['results','partial','conflict'].includes(evidence.state)||evidence.count>16||
        !Number.isSafeInteger(a.position)||!evidence.positions.includes(a.position))missing();
      return {...response,position:a.position,validForMs:1500};
    }
    if(a.position!==undefined)missing();
    return {...response,summary:entry.name+'. '+describePanel(page,intent,evidence),validForMs:3000};
  }
  if(a.evidence!==undefined||a.position!==undefined)missing();
  if(!['location','controls','guidance'].includes(intent)){
    // This acknowledges only a single, local observation. The foreground
    // client checks the same visible instance again before applying a draft.
    const role=intent==='switchPanel'?'panels':intent==='closePanel'?'close':
      ['focusQuestion','dictateQuestion','correctQuestion'].includes(intent)&&page==='research'?'question':null;
    if(!role||!controls.includes(role)|| (intent==='switchPanel'?
      !eligible(targetPage)||targetPage===page:targetPage!==undefined))missing();
    return {version:1,page,intent,controls:[...controls],observationId:id(a.observationId),
      ...(intent==='switchPanel'&&{targetPage}),validForMs:1500};
  }
  if(a.observationId!==undefined||targetPage!==undefined)missing();
  const location='You are in '+entry.name+' in Rig. ';
  const summary=intent==='location'?location+'Local guidance is on. Ask what is visible or what you can do here.':
    intent==='controls'?location+'I can see '+controls.map(key=>labels[key]).join(', ')+'. Stop voice to interact with the panel.':
    location+entry.guidance+' Stop voice to use the controls.';
  return {version:1,page,intent,controls:[...controls],summary,validForMs:3000};
}
