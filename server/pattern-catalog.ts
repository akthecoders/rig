// Procedures consist exclusively of reviewed, neutral read/review primitives.
// Version and order form the identity. Changing semantics requires a new version.
export const patternIds=['incident.compare-signals','design.compare-contract','review.check-callers','guide.query-logs'] as const;
export const procedureSteps={
  'inspect-source':'Inspect source evidence',
  'compare-revisions':'Compare revisions',
  'check-coverage':'Check coverage',
  'trace-dependency':'Trace a dependency',
  'verify-citation':'Verify a citation',
  'record-gap':'Record missing evidence',
  'request-review':'Request human review'
};
export function procedure(id:unknown){
  if(typeof id!=='string'||id.length>120||!id.startsWith('procedure.v1.'))return;
  const steps=id.slice('procedure.v1.'.length).split('.');
  if(steps.length<2||steps.length>4||new Set(steps).size!==steps.length||steps.some(k=>!Object.hasOwn(procedureSteps,k)))return;
  return {patternId:id,version:1,steps,label:steps.map(k=>procedureSteps[k as keyof typeof procedureSteps]).join(' → ')};
}
export const validPatternId=(value:unknown):value is string=>typeof value==='string'&&
  ((patternIds as readonly string[]).includes(value)||!!procedure(value));
export function validPatternCommand(a:Record<string,unknown>){
  if(Object.keys(a).some(k=>!['expectedView','expectedRevision','patternId','level','teamId','decision'].includes(k))||
    typeof a.expectedRevision!=='string'||!(/^(?:0|[a-f0-9]{64})$/).test(a.expectedRevision)||!validPatternId(a.patternId))return false;
  const team=typeof a.teamId==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(a.teamId);
  switch(a.level){
    case 'catalog':return a.teamId===undefined&&!!procedure(a.patternId)&&(a.decision==='approve'||a.decision==='withdraw');
    case 'organization':return a.teamId===undefined&&a.decision==='promote';
    case 'team':return team&&a.decision==='promote';
    case 'personal':return team&&(a.decision==='withdraw'||a.decision==='share');
    default:return false;
  }
}
