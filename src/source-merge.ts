// Offsets refer to whole lines of the original snapshot, including their
// terminators. Two edits to the same line require a person's resolution.
type Edit={start:number;end:number;replacement:string};
type Preview={version:1;status:'ready'|'conflict'|'unavailable';reason:string;text?:string};
const lines=(text:string)=>text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g)??[];
const maxCells=1_000_000;

// Enumerate possible matching pairs in a longest common subsequence. Each
// position must have exactly one possible pairing. This rejects repeated-line
// ambiguities instead of choosing one alignment and merging the wrong lines.
function edits(base:string[],side:string[]):Edit[]|null{
  const width=side.length+1;
  const suffix=new Uint16Array((base.length+1)*width);
  for(let i=base.length-1;i>=0;i--){
    for(let j=side.length-1;j>=0;j--){
      const cell=i*width+j;
      suffix[cell]=base[i]===side[j]?1+suffix[cell+width+1]:Math.max(suffix[cell+1],suffix[cell+width]);
    }
  }
  const length=suffix[0],pairs:{i:number;j:number}[]=new Array(length);
  let previous=new Uint16Array(width),next=new Uint16Array(width);
  for(let i=0;i<base.length;i++){
    for(let j=0;j<side.length;j++){
      if(base[i]===side[j]){
        const rank=previous[j];
        if(rank+1+suffix[(i+1)*width+j+1]===length){
          if(pairs[rank])return null;
          pairs[rank]={i,j};
        }
        next[j+1]=rank+1;
      }else next[j+1]=Math.max(previous[j+1],next[j]);
    }
    [previous,next]=[next,previous];
  }
  const changes:Edit[]=[];
  let start=0,offset=0;
  for(const {i,j} of [...pairs,{i:base.length,j:side.length}]){
    if(start<i||offset<j)changes.push({start,end:i,replacement:side.slice(offset,j).join('')});
    start=i+1;
    offset=j+1;
  }
  return changes;
}

export function rebasePreview(original:string,current:string,draft:string):Preview{
  const unavailable:Preview={version:1,status:'unavailable',reason:'The snapshots exceed the local merge preview budget.'};
  const ready=(text:string):Preview=>({version:1,status:'ready',reason:'Review the combined draft against the current base.',text});
  if([original,current,draft].some(text=>text.length>128000))return unavailable;
  if(original===draft||current===draft)return ready(current);
  if(original===current)return ready(draft);
  const base=lines(original),upstream=lines(current),local=lines(draft);
  if((base.length+1)*(Math.max(upstream.length,local.length)+1)>maxCells)return unavailable;
  const left=edits(base,upstream),right=edits(base,local);
  if(!left||!right)return {version:1,status:'conflict',reason:'Repeated lines allow multiple alignments. Compare the changes manually.'};

  const combined:Edit[]=[];
  for(const edit of [...left,...right].sort((a,b)=>a.start-b.start||a.end-b.end)){
    const last=combined.at(-1);
    if(last){
      if(edit.start===last.start&&edit.end===last.end&&edit.replacement===last.replacement)continue;
      // Insertions at the same point, or on a replacement boundary, have
      // no agreed order. Two adjacent replacements do have a defined order.
      if(edit.start<last.end||edit.start===last.end&&(edit.start===edit.end||last.start===last.end))
        return {version:1,status:'conflict',reason:'The changes overlap or insert at a shared boundary. Compare the changes manually.'};
    }
    combined.push(edit);
  }
  const pieces:string[]=[];
  let start=0;
  for(const edit of combined){
    pieces.push(base.slice(start,edit.start).join(''),edit.replacement);
    start=edit.end;
  }
  pieces.push(base.slice(start).join(''));
  const text=pieces.join('');
  if([...text].length>64000||Buffer.byteLength(JSON.stringify(text))>96000)return unavailable;
  return ready(text);
}
