// Presentation only. Delivery receipts and exported patches retain their
// original one-hunk encoding. A budget miss falls back to that exact diff.
type Step={i:number;j:number;mark:' '|'+'|'-';text:string};
const rows=(text:string)=>text.match(/[^\n]*\n|[^\n]+$/g)??[];
const line=({mark,text}:Step)=>mark+text+(text.endsWith('\n')?'':'\n\\ No newline at end of file\n');
const cells=1_000_000;
export function reviewDiff(name:string,before:string,after:string):string|undefined{
  if(before===after||before.length+after.length>64000||/\r(?!\n)/.test(before)||/\r(?!\n)/.test(after))return;
  const a=rows(before),b=rows(after);
  let start=0,endA=a.length,endB=b.length;
  while(start<endA&&start<endB&&a[start]===b[start])start++;
  while(endA>start&&endB>start&&a[endA-1]===b[endB-1]){endA--;endB--}
  // If there is only one affected range the existing diff is sufficient.
  const height=endA-start+1,width=endB-start+1;
  if(height<2||width<2||height*width>cells)return;
  const lengths=new Uint16Array(height*width);
  for(let i=endA-1;i>=start;i--){
    for(let j=endB-1;j>=start;j--){
      const p=(i-start)*width+j-start;
      lengths[p]=a[i]===b[j]?1+lengths[p+width+1]:Math.max(lengths[p+width],lengths[p+1]);
    }
  }
  if(!lengths[0])return;
  const steps:Step[]=[];
  let i=Math.max(0,start-3),j=i;
  const context=()=>{steps.push({i,j,mark:' ',text:a[i]});i++;j++};
  while(i<start)context();
  while(i<endA||j<endB){
    const p=(i-start)*width+j-start;
    if(i<endA&&j<endB&&a[i]===b[j])context();
    else if(i<endA&&(j===endB||lengths[p+width]>=lengths[p+1])){
      steps.push({i,j,mark:'-',text:a[i]});i++;
    }else{
      steps.push({i,j,mark:'+',text:b[j]});j++;
    }
  }
  while(i<Math.min(a.length,endA+3))context();
  let diff='--- a/'+name+'\n+++ b/'+name+'\n';
  // Include three lines either side. Merge adjacent or overlapping windows.
  for(let k=0;k<steps.length;){
    if(steps[k].mark===' '){k++;continue}
    const from=Math.max(0,k-3);
    let last=k;
    for(k++;k<steps.length&&k<=last+7;k++)if(steps[k].mark!==' ')last=k;
    const chunk=steps.slice(from,last+4);
    const old=chunk.filter(s=>s.mark!=='+').length,next=chunk.filter(s=>s.mark!=='-').length;
    const range=(offset:number,n:number)=>String(offset+(n?1:0))+','+n;
    diff+='@@ -'+range(chunk[0].i,old)+' +'+range(chunk[0].j,next)+' @@\n'+chunk.map(line).join('');
  }
  return diff;
}
