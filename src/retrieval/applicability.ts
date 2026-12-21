import {normalizeResearch,researchAnchorMatches} from './runtime-rank.ts';

// Normalize the direction of a relation, never the entity on either side.
// "Clients support Atlas" and "Atlas supports clients" answer different questions.
const relations=[
  ['impact',/(?:affected|impacted) by/,true],
  ['support',/supported by/,true],
  ['apply',/covered by/,true],
  ['impact',/(?:affect|impact)(?:s|ed)?/],
  ['supported',/supported(?: (?:only )?(?:in|on|for)|$)/],
  ['support',/supports?|supported/],
  ['apply',/appl(?:y|ies|ied|icable)(?: (?:only )?to)?|covers?|covered/],
  ['limit',/(?:limited|restricted|confined)(?: (?:only )?to)?/],
  ['enabled',/enabled(?: (?:only )?(?:in|on|for))?/],
  ['disabled',/disabled(?: (?:only )?(?:in|on|for))?/],
  ['available',/available(?: (?:only )?(?:in|on|to|for))?/],
  ['rollout',/roll(?:s|ed)? out(?: (?:only )?(?:in|to))?/],
  ['eligible',/eligible for/,true],
  // Recognize explicit counterclaims for conflict detection only.
  ['unaffected',/unaffected by/,true],
  ['unaffected',/unaffected/],
  ['unsupported',/unsupported by/,true],
  ['unsupported',/unsupported(?: (?:in|on|for))?/],
  ['unavailable',/unavailable(?: (?:in|on|to|for))?/],
  ['ineligible',/ineligible for/,true]
] as const;
const opposite=new Map([
  ['enabled','disabled'],['disabled','enabled'],['impact','unaffected'],['available','unavailable'],
  ['support','unsupported'],['supported','unsupported'],['eligible','ineligible']
]);
const relation=new RegExp('\\b(?:'+relations.map(([,r])=>'('+r.source+')').join('|')+')\\b','g');
const dimension=/(?:(?:api |client |server |sdk |browser )?version|region|zone|environment|cluster|market|site|tenant|account|cohort|client|customer|user|tier|group|platform|browser|device|release|build|service|namespace|endpoint|shard)s?/;
const scopeQuestion=new RegExp('^(?:(?:in|to|for|on) )?(?:which|what) ('+dimension.source+') (.+)$');
const generic=/^(?:this|that|the|it|its|our|a|an|new|old|feature|fix|change|update|rule|outage|error|incident|issue|bug|release|patch|service|rollout|policy|migration|flag|restriction|experiment|pilot)$/;
const qualified=/[?;!{}…]|\.\s|\b(?:maybe|may|might|could|possibly|would|should|will|must|can|if|unless|except|but|or|yet|unknown|pending|unconfirmed|expected|never|not|no|without|plans?|planned|planning|propos\w*|schedul\w*|sample\w*|example\w*|observ\w*|report\w*|test(?:s|ed|ing)?|mention\w*|suggest\w*|suspect\w*|estimate\w*|includes?|including)\b|n['’]t\b/;

function split(sentence:string){
  const matches=[...sentence.matchAll(relation)];
  if(matches.length!==1)return;
  const [match]=matches;
  const [kind,,reverse]=relations[match.slice(1).findIndex(Boolean)];
  const left=sentence.slice(0,match.index).trim()
    .replace(/^(?:do|does|did|is|are|was|were|has|have) /,'')
    .replace(/(?:^| )(?:is|are|was|were|has been|have been|had been)$/,'');
  const right=sentence.slice(match.index+match[0].length).trim();
  const clean=(phrase:string)=>phrase.replace(/^(?:only )?(?:the )?/,'').replace(/ only$/,'')
    .replace(/^(?:"([^"]+)"|“([^”]+)”)$/,'$1$2');
  return {kind,left:clean(reverse?right:left),right:clean(reverse?left:right)};
}

// Require a label for the requested kind, or a value with an identifiable
// shape. A bare product name gives no evidence whether it is a client or cohort.
const values:Record<string,RegExp>={
  version:/^(?=v|\d+\.)(?:v?\d+(?:\.\d+){0,3})(?:-v?\d+(?:\.\d+){0,3})?$/,
  environment:/^(?:staging|development|sandbox|preprod|qa|dev)$/,
  region:/^(?:[a-z]{2}(?:-[a-z]+){1,2}-\d+|eu|us|apac|emea|latam|north america|europe|asia pacific)$/
};
function identifies(scope:string,unit:string){
  const labels=scope.split(/, (?:and )?| and /);
  if(labels.some(label=>!label||!/^[\p{L}\p{N}_. -]+$/u.test(label)))return false;
  const explicit=unit?new RegExp('^'+unit+'s? | '+unit+'s?$'):new RegExp('^'+dimension.source+' | '+dimension.source+'$');
  if(explicit.test(scope)){
    const kinds=[...scope.matchAll(new RegExp('\\b'+dimension.source+'\\b','g'))].map(m=>m[0].replace(/s$/,''));
    if(unit&&kinds.some(kind=>kind!==unit))return false;
    // A dimension label can introduce a feature ("version negotiation")
    // instead of an actual value. Require a version or range in every slot.
    if(kinds.some(kind=>kind.endsWith('version'))){
      const prefix=new RegExp('^'+kinds[0]+'s? ');
      return kinds[0].endsWith('version')&&prefix.test(scope)&&labels.every(label=>
        /^v?\d+(?:\.\d+){0,3}(?:(?:-| to )v?\d+(?:\.\d+){0,3})?$/.test(label.replace(prefix,'')));
    }
    if(/\b(?:in|for|of|on|from|by|with|when|where|during|after|before|that|which|was|were|is|are|has|have|also|logs?|notes?|documentation|requests?|data|traffic|usage|metrics?|feedback|telemetry|checks?|support|teams?|list|counts?|latency|errors?|issues?|reports?|examples?)\b/.test(scope))return false;
    if(/\bto\b/.test(scope)&&!/\d to v?\d/.test(scope))return false;
    return labels.every(label=>label.split(' ').length<=5&&!/^(?:\d+|some|several|many|a|an|few|one|two|three) \w+$/.test(label));
  }
  return Object.entries(values).some(([kind,pattern])=>(!unit||kind===unit)&&labels.every(label=>pattern.test(label)));
}

type Support='supported'|'ambiguous'|undefined;
export function prepareApplicability(question:string):{subject:string;read:(text:string)=>Support}|undefined{
  const q=normalizeResearch(question).replace(/\?$/,'');
  const target=scopeQuestion.exec(q);
  const general=/^what (?:is|was) the scope of (?:the )?(.+)$/.exec(q);
  const unit=target?target[1].replace(/s$/,''):'';
  const body=target?.[2]??q.replace(/^where /,'');
  if(!target&&!general&&body===q)return;
  const request=general?{left:general[1],kind:'apply',right:''}:split(body);
  if(!request||!!request.left===!!request.right||/^(?:unaffected|unsupported|unavailable|ineligible)$/.test(request.kind))return;
  const attached=!!target&&request.left.startsWith('of ');
  const subject=attached?request.left.replace(/^of (?:the )?/,''):request.left||request.right;
  if(subject.split(' ').every(word=>generic.test(word))||!/\p{L}/u.test(subject)||/\b(?:and|or|only|it|this|that|they)\b/.test(subject))return;
  const incident=/\b(?:outage|incident|failure|disruption|regression|bug)\b/.test(subject);
  const contrary=opposite.get(general&&incident?'impact':request.kind);
  return {subject,read:text=>{
    const sentence=normalizeResearch(text).replace(/\.$/,'');
    if(!sentence.includes(subject))return;
    const claim=split(sentence);
    if(!claim){
      // A combined sentence can otherwise silently erase the conflict.
      if(contrary&&researchAnchorMatches({type:'quote',text:contrary},sentence)&&
        researchAnchorMatches({type:'quote',text:subject},sentence))return 'ambiguous';
      return;
    }
    if(claim.kind===contrary){
      const same=attached?claim.left.startsWith(subject+' ')||claim.left.endsWith(' of '+subject):
        subject===(request.left?claim.left:claim.right);
      if(same)return 'ambiguous';
      return;
    }
    if(claim.kind!==request.kind&&!(general&&claim.kind==='impact'&&incident)&&
      !(claim.kind==='limit'&&(request.kind==='apply'||incident&&request.kind==='impact'))&&
      !(request.kind==='limit'&&/\bonly\b/.test(sentence)&&(claim.kind==='apply'||incident&&claim.kind==='impact')))return;
    if(qualified.test(sentence)||/[\r\n]/.test(text))return 'ambiguous';
    if(attached){
      // "Which versions of Atlas are affected?" binds the product to
      // the affected versions, not to an unrelated cause after "by".
      if(claim.right)return;
      const scope=claim.left.startsWith(subject+' ')?claim.left.slice(subject.length+1):
        claim.left.endsWith(' of '+subject)?claim.left.slice(0,-subject.length-4):'';
      if(scope)return identifies(scope,unit)?'supported':'ambiguous';
      return;
    }
    if(subject!==(request.left?claim.left:claim.right))return;
    return identifies(request.left?claim.right:claim.left,unit)?'supported':'ambiguous';
  }};
}
