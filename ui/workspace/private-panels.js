// Exact presentation intents shared by Private commands and their clients.
// No parameters, paths, setting values or follow-on actions are accepted.
const labels=new Map([
  ['research','research panel'],['delivery','delivery review panel'],['goals','goals panel'],
  ['playbooks','playbooks panel'],['skills','private skills panel'],['context','project map panel'],
  ['knowledge','knowledge panel'],['discovery','tool discovery panel'],['settings','settings'],
  ['settingsRoutes','model settings'],['settingsProviders','provider settings'],['settingsConnectors','MCP settings'],
  ['settingsRecords','research source settings'],['settingsIntake','intake settings'],
  ['settingsDiagnostics','settings diagnostics'],['settingsAssistant','settings assistant'],
  ['journey','engineering journey'],['teaching','browser teaching'],['siteJourney','browser journey']
]);
const destinations=new Map([...labels].map(([id,name])=>[name.toLowerCase(),id]));
for(const [page,aliases] of [
  ['context',['project map','repository map','repository map panel','repo map','project knowledge']],
  ['knowledge',['knowledge','knowledge library','onboarding','onboarding panel']],
  ['discovery',['tool discovery','tool catalog','tools','tools panel']],
  ['settings',['settings panel','rig settings']],
  ['settingsRoutes',['model routing','model routes','voice settings','audio settings']],
  ['settingsProviders',['providers']],['settingsConnectors',['mcp sources','m c p settings','m c p sources','connector settings']],
  ['settingsRecords',['private research sources','research sources']],['settingsIntake',['task and page intake']],
  ['settingsDiagnostics',['diagnostics']],['journey',['engineering journey panel']],
  ['teaching',['local teaching','teach from local pages']],['siteJourney',['site journey','test site journey']]
])for(const name of aliases)destinations.set(name,page);

export function requestedPanel(input){
  const command=input.normalize('NFKC').toLowerCase().replace(/’/g,"'").replace(/\s+/g,' ').trim().replace(/[.!?]+$/,'').trim()
    .replace(/^(?:(?:hey )?rig[, ]+|please[, ]+|(?:can|could|would|will) you |i (?:want|need) you to |i (?:want|need) to |let's ){1,4}/,'')
    .replace(/[, ]+please$/,'');
  const name=/^(?:open|go to|goto|take me to|switch to) (?:the )?(.+)$/.exec(command)?.[1];
  return name&&destinations.get(name);
}

export function panelLabel(page){return labels.get(page)}
const sections=new Map([['settings',''],['settingsRoutes','routes'],['settingsProviders','providers'],
  ['settingsConnectors','connectors'],['settingsRecords','records'],['settingsIntake','intake'],
  ['settingsDiagnostics','diagnostics'],['settingsAssistant','assistant']]);
export function settingsSection(page){return sections.get(page)}

// An old service can resolve an unfamiliar command to a similarly named
// task. Treat only a pure informational denial as a non-display result.
export function panelDenial(reply){
  const action=reply?.action;
  return action?.version===1&&action.phase==='answered'&&action.automaticRetry===false&&
    Object.keys(action).length===3&&typeof reply.summary==='string'&&!!reply.summary.trim()&&
    Object.keys(reply).every(key=>['action','summary','detail','unsavedProposal'].includes(key))&&
    (reply.detail===undefined||typeof reply.detail==='string')&&
    (reply.unsavedProposal===undefined||reply.unsavedProposal===true);
}

export function verifiedPanel(reply,text){
  const page=requestedPanel(text),action=reply?.action,display=reply?.display;
  if(page&&display?.kind==='adaptive'&&display.page===page&&Object.keys(display).length===2&&
     action?.version===1&&action.phase==='display_requested'&&action.verifyInClient===true&&
     action.automaticRetry===false&&Object.keys(action).length===4&&typeof reply.summary==='string'&&
     reply.summary.trim()&&Object.keys(reply).length===3)return page;
}
