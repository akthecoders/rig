// Comparison code is separate from the held-out labels and Rig's product search.
type Candidate={id:string,text:string,tool:string};
const ignore=new Set(('a an and are as at by do does did for from has have how i in is it its of on or our should that the '+
  'this to was we were what when where which who why will with would can could please find show me after before during').split(' '));
const tokens=(text:string)=>(text.toLowerCase().match(/[a-z\d]+/g)??[]).filter(t=>!ignore.has(t));
const identifiers=(text:string):string[]=>text.toLowerCase().match(/\b(?:[a-z0-9_.+-]+@[a-z0-9.-]+\.[a-z]+|[a-z]{2,12}-\d+)\b/g)??[];
export function exact(text:string,docs:Candidate[]){
  const ids=new Set(identifiers(text));
  return docs.filter(d=>identifiers(d.text).some(k=>ids.has(k))).map(d=>d.id).slice(0,10);
}
// Never use an embedding to choose between namesakes. Require an exact
// distinguishing term in the question or withhold both candidates.
export function scope(text:string,docs:Candidate[]){
  const q=new Set(tokens(text));
  const directory=docs.filter(d=>d.tool==='member.read');
  const people=directory.filter(d=>q.has(tokens(d.text)[0]));
  if(!people.length)return docs.filter(d=>d.tool!=='member.read'||identifiers(d.text).some(k=>identifiers(text).includes(k)));
  const matches=people.filter(d=>tokens(d.text).some(t=>q.has(t)&&people.filter(p=>tokens(p.text).includes(t)).length===1));
  return matches.length===1?matches:[];
}
export function lexical(text:string,docs:Candidate[]){
  const q=new Set(tokens(text)),docsTokens=docs.map(d=>tokens(d.text));
  const avg=docsTokens.reduce((s,d)=>s+d.length,0)/Math.max(1,docs.length);
  const rows=docs.map(({id},i)=>{
    let score=0,overlap=0;
    for(const t of q){
      const tf=docsTokens[i].filter(k=>k===t).length;
      if(!tf)continue;
      overlap++;
      const df=docsTokens.filter(row=>row.includes(t)).length;
      score+=Math.log(1+(docs.length-df+.5)/(df+.5))*tf*2.2/(tf+1.2*(.25+.75*docsTokens[i].length/avg));
    }
    return {id,score,overlap};
  });
  if(!rows.some(r=>r.overlap>=Math.min(2,q.size)))return [];
  return rows.filter(r=>r.score>0).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)).map(r=>r.id);
}
export function hybrid(base:string[],query:number[],vectors:Map<string,number[]>){
  if(!vectors.size||!query.length)return base.slice(0,10);
  const sem=[...vectors].map(([id,v])=>({id,score:query.reduce((s,x,i)=>s+x*v[i],0)}))
    .sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
  // Fixed cutoffs. Do not adjust against evaluation answers.
  if(!base.length&&sem[0].score<.55)return [];
  const scores=new Map<string,number>();
  for(const list of [base,sem.map(s=>s.id)]){
    list.forEach((id,i)=>scores.set(id,(scores.get(id)??0)+1/(60+i+1)));
  }
  return [...scores].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,10).map(e=>e[0]);
}
