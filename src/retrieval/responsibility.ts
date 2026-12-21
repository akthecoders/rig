import {normalizeResearch} from './runtime-rank.ts';

// Match a whole assignment, never a person's proximity to a service name.
// The caller still decides whether the original passage is eligible to quote.
type Support = 'supported' | 'ambiguous' | undefined;
type Role = {
  active: string;
  passive?: string;
  label?: string;
  escalation?: boolean;
  hint: RegExp;
};

function roles(past:boolean,shift:string):Role[]{
  const be=past?'was':'is';
  return [
    {active:past?'maintained':'maintains',passive:be+' maintained by',label:'maintainer',
      hint:/\bmaintain(?:s|ed|er)?\b/},
    {active:(past?'covered':'covers')+' (?:the )?'+shift+'on-call (?:rotation )?for',
      label:shift+'on-call(?: engineer| contact| team| responder)?',hint:/\bon-call\b/},
    {active:(past?'(?:handled|received)':'(?:handles|receives)')+' escalations for',
      label:'escalation (?:contact|owner|team|point)|point of escalation',escalation:true,
      passive:'escalations '+(past?'went':'go')+' to',hint:/\bescalat(?:e[ds]?|ions?)\b/},
    // Designated authority and a recorded decision are different facts.
    {active:be+' (?:authorized to approve|responsible for approving)'+(past?'':'|approves|can approve|signs off on'),
      label:'approver|approval authority',passive:past?undefined:'can be approved by',
      hint:/\b(?:approver|approval|approves|can approve|signs off)\b/},
    ...(past?[{active:'(?:has )?(?:approved|signed off on)',passive:'was (?:approved|signed off(?: on)?) by|has been approved by',
      hint:/\b(?:approved|signed off)\b/}]:[]),
    {active:(past?'owned':'owns')+'|'+be+' (?:responsible for|in charge of)',
      passive:be+' owned by|'+(past?'belonged':'belongs')+' to',label:'owner|responsible team|owning team',
      hint:/\b(?:owns?|owned|ownership|owner|responsible|in charge|belongs?)\b/}
  ];
}

function normalize(s:string){
  return normalizeResearch(s).replace(/’/g,"'").replace(/\bon[ -]?call\b/g,'on-call');
}

function requested(body:string,role:Role,be:string){
  const direct=new RegExp('^(?:'+role.active+') (.+)$').exec(body);
  if(direct)return direct[1];
  if(role.escalation){
    const indirect=/^(?:do|should) (?:i|we) escalate (.+) to$/.exec(body);
    if(indirect)return indirect[1];
  }
  if(role.label){
    const title='(?:'+role.label+')';
    const label=new RegExp('^'+be+' (?:the )?'+title+' (?:of|for) (.+)$').exec(body);
    if(label)return label[1];
    const possessive=new RegExp('^'+be+" (.+?)(?:'s)? "+title+'$').exec(body);
    if(possessive)return possessive[1];
  }
  if(role.passive?.startsWith(be+' ')){
    const passive=new RegExp('^'+be+' (.+?) (?:'+role.passive.slice(be.length+1)+')$').exec(body);
    if(passive)return passive[1];
  }
}

const uncertain=/\b(?:probably|possibly|maybe|might|could|should|would|will|not|never|no|former|previous|proposed|expected|pending|planned|unconfirmed|unknown|unassigned|unclear|tentative|unresolved|withdrawn|revoked|tbd|tba|none|either|or|and|if|until|instead)\b|n't\b|\?/;
const indirect=/\b(?:ask(?:ed)?|please|awaiting|request(?:ed)?|suggested|reported|said|says|thinks?|believes?|claims?|observed|told|wrote|noted|apparently|that|who|which|for|from|by|to|of|with|the|it|they|we|i|you|he|she|someone|nobody|is|was|are|were|has|had)\b/;
function named(agent:string){
  const name=agent.replace(/^the /,'');
  return /^@?[\p{L}\p{N}][\p{L}\p{M}\p{N}_.@'-]*(?: [\p{L}\p{N}][\p{L}\p{M}\p{N}_.'-]*){0,3}$/u.test(name)&&
    /\p{L}/u.test(name)&&!indirect.test(name)&&!/^an? |^(?:team|owner|engineer|contact|on-call|maintainer|approver)$/.test(name);
}

export function prepareResponsibility(question:string):{subject:string;read:(text:string)=>Support}|undefined{
  if(question.length>600)return;
  const query=normalize(question).replace(/\?$/,'').replace(/^who's /,'who is ');
  const body=/^(?:who|whom|(?:what|which) (?:team|group|squad|person|engineer)|what) (.+)$/.exec(query)?.[1];
  if(!body)return;
  const past=/^(?:was|owned|maintained|handled|received|covered|(?:has )?(?:approved|signed off))\b/.test(body);
  const be=past?'was':'is';
  const shift=/\b(primary |secondary |backup )on-call\b/.exec(body)?.[1]??'(?:primary )?';
  for(const role of roles(past,shift)){
    const raw=requested(body,role,be);
    if(!raw)continue;
    const subject=raw.replace(/^the /,'').replace(/^["“](.+)["”]$/,'$1');
    if(!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._'-]*$/u.test(subject)||!/\p{L}/u.test(subject)||
      /^(?:it|this|that|they|these|those|service|system|project|repository|team|issue|incident|task)$/.test(subject))return;
    // Only a leading article or enclosing quotes may differ. A service's
    // caller, launch checklist or documentation is a different subject.
    const entity='(?:the )?(?:["“])?'+subject.replaceAll('.','\\.')+'(?:["”])?';
    const title='(?:'+role.label+')';
    const active=role.active+(role.label?'|'+be+' (?:the )?'+title+' (?:of|for)':'');
    const forms=['^(.+) (?:'+active+') '+entity+'$'];
    if(role.passive)forms.push('^'+entity+' (?:'+role.passive+') (.+)$');
    if(role.escalation){
      const routing=past?'went to|were (?:handled by|routed to)':'go to|are (?:handled by|routed to)';
      forms.push('^escalations for '+entity+' (?:'+routing+') (.+)$');
    }
    if(role.label){
      const assign=past?' was ':'(?: is | *[:=] *)';
      forms.push('^(?:the )?'+title+' (?:of|for) '+entity+assign+'(.+)$',
        '^'+entity+"(?:'s|:)? "+title+assign+'(.+)$');
    }
    const assignments=forms.map(pattern=>new RegExp(pattern,'u'));
    const mentioned=new RegExp('(?:^|[^\\p{L}\\p{N}_.-])'+entity+'(?![\\p{L}\\p{N}_.-])','u');
    return {subject,read:text=>{
      if(text.length>640||/[\r\n]/.test(text))return;
      const line=normalize(text).replace(/\.$/,'');
      for(const pattern of assignments){
        const agent=pattern.exec(line)?.[1];
        if(agent)return !uncertain.test(line)&&named(agent)?'supported':'ambiguous';
      }
      if(uncertain.test(line)&&role.hint.test(line)&&mentioned.test(line))return 'ambiguous';
    }};
  }
}
