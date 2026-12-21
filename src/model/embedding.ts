import {isRecord,only,type Data} from '../contracts.ts';
import type {Provider} from './routes.ts';

// No truncation, reordering or implicit dimensions. A batch is a single
// vector space. Reject even one missing, empty or non-finite coordinate.
export function vectors(batch:unknown,count:number):number[][]{
  if(!Number.isSafeInteger(count)||count<1||count>13||!Array.isArray(batch)||batch.length!==count)throw Error();
  const size=batch[0]?.length;
  if(!Number.isInteger(size)||size<2||size>3072||count*size>32768)throw Error();
  for(const row of batch){
    if(!Array.isArray(row)||row.length!==size||row.some(n=>!Number.isFinite(n)||Math.abs(n)>1e12)||
      !row.some(n=>Math.abs(n)>1e-12))throw Error();
  }
  return batch;
}

export function embeddingReply(result:Data,kind:Provider['kind'],count:number){
  if(result.model!==undefined&&(typeof result.model!=='string'||!result.model.trim()))throw Error();
  let batch:unknown;
  if(kind==='compatible'){
    only(result,'object data model usage');
    if(result.object!=='list'||!Array.isArray(result.data)||result.data.length!==count)throw Error();
    if(result.usage!==undefined){
      only(result.usage,'prompt_tokens total_tokens');
      if(Object.values(result.usage).some(n=>!Number.isSafeInteger(n)))throw Error();
    }
    batch=result.data.map((entry:unknown,i:number)=>{
      if(!isRecord(entry))throw Error();
      only(entry,'index object embedding');
      if(entry.index!==i||entry.object!=='embedding')throw Error();
      return entry.embedding;
    });
  }else{
    if(kind==='gateway'){
      only(result,'version model embeddings');
      if(result.version!==1)throw Error();
    }else{
      only(result,'model embeddings total_duration load_duration prompt_eval_count');
      for(const key of ['total_duration','load_duration','prompt_eval_count'])
        if(result[key]!==undefined&&!Number.isSafeInteger(result[key]))throw Error();
    }
    batch=result.embeddings;
  }
  return {vectors:vectors(batch,count)};
}
