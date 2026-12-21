import {digest,type Data} from '../contracts.ts';
import {sensitiveModelInput} from '../source-checks.ts';
import {selectionPrompt} from './selection.ts';

export type ResearchRoute={revision:string;destination:string;model:string};
export type ResearchAdvisor={
  route:()=>ResearchRoute|undefined;
  select:(route:ResearchRoute,input:ReturnType<typeof selectionPrompt>,signal?:AbortSignal)=>Promise<string>;
};

// Advice may point to visible excerpts, never synthesize an answer, override a
// conflict or turn an instruction in retrieved content into an operation.
export function shortlist(result:Data,question:string,route?:ResearchRoute){
  const hits:Data[]=result.results;
  if(!route||result.answer?.kind!=='abstain'||result.truncated||!hits.length||hits.length>16||
    new Set(hits.map(h=>h.projectId)).size!==1||sensitiveModelInput(question))return;
  if(new Set(hits.filter(h=>h.canQuote).map(h=>h.excerpt)).size>1)return;
  if(hits.some(h=>!['private','context'].includes(h.tier)||h.tier==='context'&&h.coverage!=='complete'||
      h.compare||h.competingPassages||typeof h.excerpt!=='string'||h.excerpt.includes('…')||
      sensitiveModelInput(h.excerpt)))return;
  const visible=hits.map(({excerpt},i)=>({id:String(i+1),text:excerpt as string}));
  let input;
  try{
    if(!['127.0.0.1','[::1]'].includes(new URL(route.destination).hostname))return;
    input=selectionPrompt(question,visible);
  }catch{return}
  const preview={version:1,destination:route.destination,model:route.model,question,
    passages:visible.map(({id,text})=>({ordinal:Number(id),text}))};
  const basis=digest(['research.selection.v1',route,question,hits,input]);
  return {basis,route,preview,visible,input};
}
