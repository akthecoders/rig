import {createHash} from 'node:crypto';
import {isIPv6} from 'node:net';

export type TeamSettings={origin:string;token:string;central?:boolean;expectedProfile?:string};

// Both setup and the daemon use the canonical origin and the same ordered identity tuple.
export function teamProfile(origin:string,{orgId,principalId,deviceId}:{orgId:string;principalId:string;deviceId:string}){
  return createHash('sha256').update(JSON.stringify([origin,orgId,principalId,deviceId])).digest('hex');
}

function invalid():never{throw Error('Enter a valid HTTPS server address without a path, credentials, query or fragment.');}

function fixture(origin:string){
  return /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)&&URL.canParse(origin)&&new URL(origin).origin===origin;
}

// Check the raw authority before URL parsing can fold a path, strip whitespace,
// reinterpret an integer as IPv4 or discard empty credentials and delimiters.
export function centralOrigin(text:string):string{
  if(typeof text!=='string'||!text||text.length>320||/[\s\\@?#%]/.test(text))invalid();
  const input=isIPv6(text)?'['+text+']':text;
  const match=/^(?:(https?):\/\/)?(\[[a-f0-9:.]+\]|[a-z0-9.-]+)(?::([1-9]\d{0,4}))?\/?$/i.exec(input);
  if(!match)invalid();
  const [,scheme='https',host,port]=match;
  const candidate=scheme.toLowerCase()+'://'+host+(port?':'+port:'');
  if(!URL.canParse(candidate))invalid();
  const url=new URL(candidate);
  if(url.protocol==='http:'){
    if(!fixture(candidate))invalid();
    return url.origin;
  }
  if(!host.startsWith('[')&&(host.length>253||url.hostname!==host.toLowerCase()||
      host.split('.').some(label=>!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))))invalid();
  return url.origin;
}

export function teamOrigin(origin:string,central?:boolean){
  if(central===true)return centralOrigin(origin);
  if(!fixture(origin))throw Error('Use only the loopback fixture endpoint.');
  return origin;
}

export function teamSettings({origin,token,central,expectedProfile}:TeamSettings):TeamSettings{
  if(typeof token!=='string'||!/^[!-~]{24,4096}$/.test(token))throw Error('Invalid team credential.');
  if(expectedProfile!==undefined&&(typeof expectedProfile!=='string'||!/^[a-f0-9]{64}$/.test(expectedProfile)))
    throw Error('Invalid team profile.');
  return {origin:teamOrigin(origin,central),token,central:central===true,expectedProfile};
}
