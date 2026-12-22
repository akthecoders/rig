// The controlled journey vocabulary is deliberately smaller than HTML.
// Accept only the static subset also understood by GuideJourneyPage. No
// document callbacks, recovery parser, external entities or URL rewriting.
export const journeyLimit=256*1024;
const blocked=/password|passphrase|credentials?|secret|token|bearer|authorization|cookies?|api[ _-]?key|private[ _-]?key|[a-z0-9]{32,}|[0-9]{12,}|(?:^|[^a-z0-9])(?:log[ _-]?(?:in|out)|sign[ _-]?(?:in|out|up)|auth(?:enticate|entication)?|oauth2?|sso|mfa|otp|2fa|totp|webauthn|saml2?|pass[ _-]?key|one[ _-]?time[ _-]?(?:code|pin)|verification[ _-]?code|enter[ _-]?(?:your[ _-]?)?pin|session[ _-]?expired|verify[ _-]?identity|delete|revoke|submit|purchase|pay|approve|execute|deploy)(?:$|[^a-z0-9])/i;
// An expired session can return HTTP 200 and leave the taught headings
// and links intact. Check the whole projection, including notices outside
// those targets, before an automatic repeat can follow another step.
const accessNotices=[
  /\b(?:access|permission) (?:(?:is|was|has|has been) )?(?:denied|revoked|expired)\b/,
  /\b(?:unauthori[sz]ed|forbidden|not authori[sz]ed|request access|re ?authenticate)\b/,
  /\b(?:no longer|do not|don t) have (?:access|permission)\b/,
  /\bsession (?:(?:has|is|was|has been) )?(?:expired|ended|timed out|invalid|revoked|no longer (?:valid|active))\b/,
  /\b(?:sign|log) (?:back )?(?:in|out)\b/,
  /\b(?:(?:signed|logged) out|(?:not|must be|no longer) (?:signed|logged) in)\b/
];
// The Mac projection also handles anonymous loopback lessons without an
// HTTPS transport. Use the same reviewed expressions for both readers.
export const journeyTextRules=Object.freeze({blocked:blocked.source,notices:accessNotices.map(r=>r.source).join('|')});
function safe(s:string){
  if(blocked.test(s)||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cf}\ufffe\uffff]/u.test(s))return false;
  const normalized=s.normalize('NFKC');
  if(normalized!==s&&blocked.test(normalized))return false;
  const words=normalized.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ');
  return !accessNotices.some(pattern=>pattern.test(words));
}
export function journeyOrigin(origin:unknown):origin is string{
  if(typeof origin!=='string'||!origin.startsWith('https://'))return false;
  const host=origin.slice(8),labels=host.split('.');
  return host.length<=253&&labels.length>=2&&/^[a-z]{2,63}$/.test(labels.at(-1)!)&&
    !['local','localhost','internal','onion','arpa'].includes(labels.at(-1)!)&&
    labels.every(label=>!label.startsWith('xn--')&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}
type Site={origin:string;routes:readonly string[]};
export function journeyPath(input:unknown):input is string{
  // Even the longest accepted loopback origin must fit the 512-byte limit.
  if(typeof input!=='string'||input.length>490||!input.startsWith('/')||input.includes('//')||
     input.includes('..')||!safe(input))return false;
  if(input==='/')return true;
  return input.slice(1,input.endsWith('/')?-1:undefined).split('/').every(part=>
    /^[A-Za-z0-9_.-]{1,80}$/.test(part)&&!part.startsWith('.')&&!part.endsWith('.'));
}
const named:Record<string,string>={amp:'&',gt:'>',lt:'<',apos:"'",quot:'"'};
function decoded(raw:string){
  if(raw.includes(']]>'))throw Error();
  const text=raw.replace(/&(?:(amp|gt|lt|apos|quot)|#([0-9]{1,7})|#x([0-9a-fA-F]{1,6}));|&/g,
    (token,name,decimal,hex)=>{
      if(token==='&')throw Error();
      if(name)return named[name];
      return String.fromCodePoint(Number.parseInt(decimal??hex,decimal?10:16));
    });
  if(!text.isWellFormed()||!safe(text))throw Error();
  return text;
}
const plain=new Set('main nav header footer div section article aside ul li ol p dl dt dd table th tr tbody thead td a h1 h2 h3 h4 h5 h6'.split(' '));
const inline=new Set('span strong b i em small code br'.split(' '));
const target=(tag:string)=>tag==='a'||/^h[1-6]$/.test(tag);
function allowed(tag:string,parent:string,inside:boolean){
  if(parent==='html')return tag==='head'||tag==='body';
  if(parent==='head')return tag==='title';
  if(!parent)return tag==='html';
  if(parent==='br')return false;
  return inline.has(tag)||!inside&&plain.has(tag);
}

function attrs(tag:string,raw:string,path:string,site?:Site){
  const attr=/[ \t\r\n]+(id|class|lang|href)[ \t\r\n]*=[ \t\r\n]*(?:"([^"<]*)"|'([^'<]*)')/y;
  const names=new Set<string>();
  while(attr.lastIndex<raw.length){
    const match=attr.exec(raw);
    if(!match||names.has(match[1]))return false;
    names.add(match[1]);
    const value=decoded(match[2]??match[3]);
    if(match[1]==='href'){
      if(tag!=='a'||!value)return false;
      // No URL normalization. Exact ASCII origin, port-free authority and
      // literal path only. Reject unlisted links even when never followed.
      const destination=site&&value.startsWith(site.origin+'/')?value.slice(site.origin.length):
        value.startsWith('/')?value:path.slice(0,path.lastIndexOf('/')+1)+value;
      if(!journeyPath(destination)||site&&!site.routes.includes(destination))return false;
    }
  }
  return tag!=='a'||names.has('href');
}
export function journeyHTML(bytes:Buffer,path:string,site?:Site):boolean{
  try{
    if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>journeyLimit||!journeyPath(path))return false;
    if(site&&(!journeyOrigin(site.origin)||!Array.isArray(site.routes)||site.routes.length>32||
       !site.routes.includes(path)||new Set(site.routes).size!==site.routes.length||
       !site.routes.every(route=>journeyPath(route)&&site.origin.length+route.length<=512)))return false;
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes).trim().replace(/^<!doctype\s+html\s*>/i,'').trim();
    if(!raw||raw.includes('<!')||raw.includes('<?'))return false;
    const stack:string[]=[],all:string[]=[];
    let at=0,roots=0,heads=0,bodies=0,count=0,targets=0,label:string|undefined;
    while(at<raw.length){
      const parent=stack.at(-1)??'';
      if(raw[at]!=='<'){
        const end=raw.indexOf('<',at);
        if(end<0||!parent||parent==='br')return false;
        const text=decoded(raw.slice(at,end));
        if((parent==='html'||parent==='head')&&text.trim())return false;
        all.push(text);
        if(label!==undefined)label+=text;
        at=end;
        continue;
      }
      const end=raw.indexOf('>',at+1);
      if(end<0)return false;
      const markup=raw.slice(at,end+1);
      at=end+1;
      if(markup.startsWith('</')){
        if(!parent||markup!=='</'+stack.pop()+'>')return false;
        if(target(parent)){
          const caption=label?.trim().replace(/\s+/g,' ');
          if(!caption||caption.length>120||!safe(caption))return false;
          label=undefined;
        }
        if(!inline.has(parent))all.push(' ');
        continue;
      }
      if(parent==='head'&&/^<meta\s+charset\s*=\s*(?:"utf-8"|'utf-8'|utf-8)\s*\/?>$/i.test(markup))continue;
      const start=/^<([a-z][a-z0-9]*)/.exec(markup);
      if(!start||++count>2048||stack.length>32)return false;
      const tag=start[1],empty=markup.endsWith('/>')||/^<br\s*>$/.test(markup);
      if(!allowed(tag,parent,label!==undefined||stack.includes('title'))||
         !attrs(tag,markup.slice(start[0].length,markup.endsWith('/>')?-2:-1).trimEnd(),path,site))return false;
      if(tag==='html'&&++roots!==1||tag==='head'&&(++heads!==1||bodies)||tag==='body'&&++bodies!==1)return false;
      if(target(tag)){
        if(empty||++targets>64)return false;
        label='';
      }
      // Match the native projection. A line break separates visible words
      // and numbers, even inside a link or an inline formatting element.
      if(tag==='br'){
        all.push(' ');
        if(label!==undefined)label+=' ';
      }
      if(!empty)stack.push(tag);
    }
    return !stack.length&&roots===1&&bodies===1&&targets>0&&safe(all.join('').replace(/\s+/g,' '));
  }catch{return false}
}
