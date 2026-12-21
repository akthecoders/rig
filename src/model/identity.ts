// Structured reports are checked against these optional requirements.
// Labels are for local review only. They never become provider instructions.
export type IdentityPin={reportedModel?:string;deploymentRevision?:string};
export type ReviewedEndpoint={destination:string;model:string;pin?:IdentityPin};
export function pinLabel(pin?:IdentityPin){
  if(!pin)return '';
  return [pin.reportedModel&&' · reported model '+pin.reportedModel,
    pin.deploymentRevision&&' · deployment '+pin.deploymentRevision].filter(Boolean).join('');
}
