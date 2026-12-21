// Shape checks shared by the operator and the in-app handoff guidance.
// These never establish project access, authority or test readiness.
export const maxNodeEntries=9;
export function nodeSource(file:{kind:string;name:string}){
  return file.kind==='source'&&/\.[cm]?[jt]s$/.test(file.name);
}
