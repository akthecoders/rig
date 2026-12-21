// Keep only simple, credential-free literals. URL parsing here validates the
// authority. It must never turn traversal, encoded input or a template into a
// different path that happens to match a known endpoint.
export function plainPath(path:string){
  return path.length<=160&&/^\/(?:[a-zA-Z0-9._~-]+\/)*[a-zA-Z0-9._~-]*$/.test(path)&&
    !path.split('/').some(segment=>segment==='.'||segment==='..');
}

export function literalBase(value:string|undefined):value is string{
  if(!value||value.length>180)return false;
  const match=/^https?:\/\/([a-zA-Z0-9.-]+)(?::([1-9]\d{0,4}))?(\/.*)?$/.exec(value);
  if(!match||match[2]&&Number(match[2])>65535||match[3]&&!plainPath(match[3]))return false;
  if(match[1].split('.').some(label=>!/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label)))return false;
  try{return new URL(value).hostname===match[1].toLowerCase()}catch{return false}
}

// axios and HTTPX append a relative path to a configured base, including
// its path prefix. A scheme-relative URL can replace the entire authority.
export function appendPath(base:string,path:string|undefined){
  if(!literalBase(base)||!path||path.includes(':'))return;
  const suffix=path.startsWith('/')?path:'/'+path;
  const target=base.replace(/\/$/,'')+suffix;
  if(plainPath(suffix)&&literalBase(target))return target;
}
