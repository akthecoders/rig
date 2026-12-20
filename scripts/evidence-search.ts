// Offline candidate only. Requests supply text and already authorized passages.
// Evidence that a request exists does not prove its outcome. A measurement
// question may require both a named observation and its calculation rule.
import {exact,lexical,scope} from './model-search.ts';
import type {Passage} from './guarded-search.ts';

const id=/\b(?:[\p{L}\p{N}_.+-]+@[\p{L}\p{N}.-]+\.[\p{L}]+|[\p{L}][\p{L}\d]{1,15}[-#]\d+[a-z]?)\b/giu;
const stamp=/\b\d{1,2}:\d{2}(?::\d{2})?\b/g;
const stop=new Set(('a an the of if and or for this is to in per on with by at me my we us it from do does that as under before after was '+
  'have has did been about during give tell can you will are were has had whom who when why which what where how much many '+
  'based over find show get please any may would should could would i each use using there into actual currently latest '+
  'recorded record exact report results answer only through specified provide').split(' '));
const plain=(text:string)=>text.normalize('NFKC').toLowerCase().replace(/[’']s\b/gu,'');
const words=(text:string)=>new Set((plain(text).replace(id,' ').match(/[\p{L}\p{N}]+/gu)??[])
  .filter(w=>w.length>1&&!stop.has(w)).map(w=>w.length<5?w:w.replace(/ies$/,'y').replace(/(?:ing|ed|(?<!s)s)$/,'')));
const common=(a:Set<string>,b:Set<string>)=>Array.from(a).filter(t=>b.has(t)).length;
const missing=/\b(?:no|none|never|neither|not|without|unavailable|unknown|unrecorded|unmeasured|undetermined|unresolved|absent|unverified|undecided|pending|unassigned|unreported|unconfirmed|unpublished|unreleased|missing|lacks?|omitted|omits?|excluded|elsewhere)\b|n['’]t\b/iu;
const numeric=/\b(?:how (?:many|much|long|high|wide|far|large|heavy|fast)|what (?:percentage|fraction|number|quantity|amount|weight|duration|volume|pressure|length|width|distance|price|count|total)|in (?:millis(?:econds)?|seconds|minutes|hours|metres|meters|kilograms|percent))\b/i;
const amount=/\b(?:\d+(?:[.,]\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|hundred|thousand|zero)\b/i;
const explanation=/\b(?:why|define|definition|meaning|means?|reason|rule|formula|describes?|counts as|calculated|computed|how (?:to|do|does|should|can))\b/i;
const outcome=/\b(?:ship(?:ped)?|issued|rolled out|deploy(?:ed)?|received|chose|chosen|choose|selected|outcome|result|finish(?:ed)?|installed|passed|approved)\b/i;
const tentative=/\b(?:propos\w*|requests?|requested|seeks?|plans?|planned|anticipated|scheduled|pending|draft|candidate)\b/i;
const clock=(s:string):string[]=>plain(s).match(stamp)??[];
const keys=(s:string):string[]=>plain(s).match(id)??[];

function unsupported(question:string,top:string){
  if(clock(question).some(t=>!clock(top).includes(t)))return true;
  const query=words(question);
  const measure=numeric.test(question)&&!explanation.test(question);
  const fact=top.replace(id,' ').replace(stamp,' ').replace(/\b(?:day|week|attempt|version|shift)\s*\d+\b/gi,' ');
  if(measure&&!amount.test(fact))return true;
  if(outcome.test(question)&&tentative.test(top)&&!outcome.test(top))return true;
  // Refuse an explicitly absent field, including in the last sentence of an
  // otherwise relevant record. A question about the reason can use negative facts.
  if(!explanation.test(question)&&!missing.test(question)){
    for(const statement of top.split(/[.;!?\n]|\b(?:but|however)\b/iu)){
      if(!missing.test(statement))continue;
      if(common(query,words(statement))>0||((measure||outcome.test(question))&&
         /\b(?:record|report|value|result|outcome|data|measurement|observation|decision|reading|evidence)s?\b/i.test(statement)))return true;
    }
  }
  return false;
}

export function evidenceSearch(question:string,visible:Passage[]):string[]{
  if(!question.trim()||question.length>3000||visible.length>1500||
      visible.reduce((n,d)=>n+d.text.length,0)>900_000)return [];
  const docs=visible.filter(d=>d.allowed!==false);
  const refs=keys(question);
  if(refs.some(key=>!docs.some(doc=>keys(doc.text).includes(key))))return [];
  const eligible=scope(question,docs);
  const fixed=exact(question,eligible);
  if(!eligible.length||refs.length&&!fixed.length)return [];
  const ranked=fixed.length?fixed:lexical(question,eligible);
  const where=(key:string)=>eligible.find(p=>p.id===key);
  const primary=where(ranked[0]);
  if(primary&&unsupported(question,primary.text))return [];

  // A role lookup may lack a person's name. Require distinct role evidence
  // and withhold ties. The ordinary name ambiguity fence runs before this.
  if(!refs.length&&/\b(?:who|whom|whose|contact|responsible|owner)\b/iu.test(question)){
    const terms=words(question);
    const members=docs.filter(d=>d.tool==='member.read').map(d=>({d,n:common(terms,words(d.text))}))
      .filter(row=>row.n>=2).sort((a,b)=>b.n-a.n);
    if(members.length&&members[0].n>(members[1]?.n??0)&&
       (!primary||members[0].n>=common(terms,words(primary.text))))return [members[0].d.id];
  }
  if(!primary)return [];
  if(!fixed.length||primary.tool==='member.read')return ranked.slice(0,3);
  // Join the identified record with related evidence on the same subject.
  // Do not let an unrelated record displace an explicit reference.
  const join=/\b(?:according|applying|apply|based on|under|using|combine|counts?|rule|formula|definition|schema|calculation|calculate|reportable)\b/i.test(question);
  if(!join||ranked.length>=3)return ranked.slice(0,3);
  const topic=words(question+' '+primary.text);
  const extra=eligible.filter(d=>d.tool!=='member.read'&&!fixed.includes(d.id)&&common(topic,words(d.text))>=2);
  const follow=lexical(question.replace(id,' ')+' '+primary.text,extra);
  return [...ranked,...follow].slice(0,3);
}
