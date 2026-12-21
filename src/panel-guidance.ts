import {fail,id,missing,type Data} from './contracts.ts';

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
