// The line interface in studio.ts is the fallback for redirected and plain terminals.
// This view owns only rendering, completion and the current editor. No command history.
import {emitKeypressEvents,type Key} from 'node:readline';

export const interactive=()=>!!(process.stdin.isTTY&&process.stdout.isTTY&&
  process.env.TERM!=='dumb'&&process.env.NO_COLOR===undefined&&process.env.RIG_PLAIN!=='1'&&
  process.stdout.columns>=38&&process.stdout.rows>=12);
export const plain=(v:unknown)=>String(v??'').replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g,' ');

// Color only the active alternate screen. Never change the user's palette.
const background='\x1b[0;48;5;233m';
const palette={normal:252,muted:247,head:183,title:231,accent:80,good:156,warn:215,bad:210};
type Tone=keyof typeof palette;
export type Line={text:string,tone?:Tone};
export type Action={cmd:string,label:string,edit?:string};
export type View={
  project:string; identity:string; kind?:string; title:string; status:string; revision:string;
  lines:Line[]; actions:Action[]; shortcuts:string; focused?:boolean;
  redrawAt?:number; // Monotonic deadline for a transient display. Preserve the active editor.
};
const paint=(tone:Tone,s:string)=>'\x1b['+(['head','title'].includes(tone)?'1;':'')+'38;5;'+palette[tone]+'m'+s+'\x1b[22;39m';
const graphemes=new Intl.Segmenter(undefined,{granularity:'grapheme'});
// ANSI escapes are emitted by paint() only after clipping user-controlled text.
const cells=(s:string)=>/[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{1f000}-\u{1faff}\u{20000}-\u{3ffff}\ufe0f]/u.test(s)?2:1;
function chunks(text:string,width:number,wrap=false){
  const rows:string[]=[];
  let used=0,row='';
  for(const {segment} of graphemes.segment(plain(text))){
    const n=cells(segment);
    if(used+n>width){
      const split=wrap?row.lastIndexOf(' '):-1;
      if(split>width/2){
        rows.push(row.slice(0,split));
        row=row.slice(split+1);
        used=[...graphemes.segment(row)].reduce((n,s)=>n+cells(s.segment),0);
      }else{rows.push(row);row='';used=0}
    }
    row+=segment;used+=n;
  }
  rows.push(row);
  return rows;
}
const clip=(text:string,width:number)=>chunks(text,width)[0];
const measure=(text:string)=>[...graphemes.segment(text)].reduce((width,{segment})=>width+cells(segment),0);

export function matches(actions:Action[],input:string){
  if(!input.startsWith('/'))return [];
  const list=actions.filter(a=>a.cmd.startsWith(input));
  const exact=list.findIndex(a=>a.cmd===input);
  if(exact>0)list.unshift(...list.splice(exact,1));
  return list;
}

type Editor={input:string; cursor:number; selected:number; scroll:number; busy:boolean; edit?:Action};
export function frame(view:View,state:Editor,columns:number,rows:number){
  const width=Math.max(18,Math.min(view.focused?120:102,columns-4)),left=Math.max(0,Math.floor((columns-width)/2));
  const compact=width<66||rows<21;
  const out:string[]=[];
  const row=(text:string,tone:Tone='normal')=>out.push(paint(tone,clip(text,width)));
  if(view.focused){
    row('Focus  /  '+view.project,'title');
    row(view.identity,'muted');
  }else if(!compact){
    const status=clip(view.status,18);
    const size=width-measure(status)-23;
    const logo=['▄▄▄▄  ▄▄▄ ','█▄▄▀   █  ','█ ▀▄  ▄█▄ '];
    const tail=[' ▄▄▄▄','█ ▄▄ ','▀▄▄█ '];
    for(let i=0;i<3;i++){
      const mark=paint('good',logo[i])+paint('accent',tail[i])+'   ';
      if(i===0){
        const name=clip('Rig / '+view.project,size);
        const space=size-measure(name);
        out.push(mark+paint('title',name)+' '.repeat(space+3)+paint('good','● ')+paint('muted',status));
      }else out.push(mark+paint('muted',i===1?clip(view.identity,width-18):''));
    }
  }else row('Rig / '+clip(view.project,Math.max(8,width-26))+' · '+view.identity,'title');
  const shortcuts=[['/build','Feature','feature'],['/page','Incident','incident'],['/doc','Design','design'],['/work','All work','']];
  if(!view.focused){
    out.push(shortcuts.map(([cmd,label,kind])=>paint(view.kind===kind?'good':'accent',cmd)+
      (compact?'':paint('muted',' '+label))).join('  '));
  }
  row('─'.repeat(width),'muted');
  row((view.focused?'':'❯ ')+view.title,'title');
  const options=state.edit||state.busy?[]:matches(view.actions,state.input);
  const menuRows=Math.min(options.length,6,Math.max(0,rows-out.length-6));
  const room=Math.max(1,rows-out.length-4-menuRows);
  const lines=view.lines.flatMap(({text,tone})=>chunks(text,width,true).map(s=>paint(tone??'normal',s)));
  const max=Math.max(0,lines.length-room);
  const pos=Math.min(state.scroll,max);
  out.push(...lines.slice(pos,pos+room));
  while(out.length<rows-4-menuRows)out.push('');
  const first=Math.max(0,state.selected-menuRows+1);
  for(let i=first;i<first+menuRows;i++){
    const option=options[i],active=i===state.selected;
    row((active?'❯ ':'  ')+option.cmd.padEnd(compact?11:18)+'  '+option.label,active?'good':'muted');
  }
  const info=state.busy?'Working…':state.edit?'Esc cancel · '+state.edit.label:
    options.length?'↑↓ choose   Tab complete   Esc cancel':
    compact?view.shortcuts.split(/\s+/).filter(x=>x.startsWith('/')).join('   '):view.shortcuts;
  row(info,'accent');
  const prompt='❯ ',available=width-4;
  const before=chunks(state.input.slice(0,state.cursor),available).at(-1)!;
  const cursor=measure(before);
  const after=clip(state.input.slice(state.cursor),Math.max(1,available-cursor));
  const hint=state.edit?'Type text to apply':'Ask about work or type / for commands';
  const content=state.input?paint('normal',before+after):paint('muted',clip(compact&&!state.edit?'Ask or type / for commands':hint,available));
  out.push(paint('accent',prompt)+content);
  row('─'.repeat(width),'accent');
  const position=max?' · PgUp/PgDn '+(pos+1)+'–'+Math.min(lines.length,pos+room)+'/'+lines.length:'';
  const footer=view.focused?'   /focus exit':compact?' · /help':'   / commands   Esc clear   Ctrl+D quit';
  row(view.revision+position+footer,'muted');
  const output=out.map(s=>' '.repeat(left)+s+'\x1b[K').join('\r\n');
  return {output:background+'\x1b[H'+output+'\x1b['+(rows-2)+';'+(left+3+cursor)+'H',max,room};
}

export async function terminal(view:()=>View,execute:(line:string)=>Promise<void>,cancel?:()=>void){
  const input=process.stdin,output=process.stdout;
  const state:Editor={input:'',cursor:0,selected:0,scroll:0,busy:false};
  let screen=view(),finished=false,paste=false,room=1,max=0;
  let redrawTimer:ReturnType<typeof setTimeout>|undefined;
  const draw=()=>{
    if(finished)return;
    if(output.columns<32||output.rows<11){
      output.write(background+'\x1b[H\x1b[2J'+paint('normal','Resize to 32 × 11'));
      return;
    }
    const next=frame(screen,state,output.columns,output.rows);
    max=next.max;room=next.room;
    state.scroll=Math.min(state.scroll,max);
    output.write('\x1b[?25l'+next.output+(state.busy?'':'\x1b[?25h'));
  };
  const set=(text='',edit?:Action)=>{
    state.edit=edit;
    state.input=plain(text);
    state.cursor=state.input.length;
    state.selected=0;
  };
  const insert=(s:string)=>{
    if(state.input.length+s.length>100000){output.write('\x07');return}
    state.input=state.input.slice(0,state.cursor)+s+state.input.slice(state.cursor);
    state.cursor+=s.length;state.selected=0;
  };
  const submit=async()=>{
    const text=state.input.trim();
    if(!text){cancel?.();return}
    const action=state.edit;
    const line=action?action.cmd+' '+text:text;
    state.busy=true;
    set();draw();
    try{await execute(line)}
    finally{
      state.busy=false;
      state.scroll=0;
      clearTimeout(redrawTimer);
      screen=view();draw();
      if(!finished&&screen.redrawAt!==undefined)
        redrawTimer=setTimeout(draw,Math.max(1,Math.ceil(screen.redrawAt-performance.now())+1));
    }
  };

  let quit:()=>void;
  const done=new Promise<void>(resolve=>{quit=resolve});
  const stop=()=>quit();
  const keypress=(ch:string|undefined,key:Key)=>{
    const name=key.name;
    if(key.ctrl&&(name==='c'||name==='d'))return stop();
    if(state.busy||finished)return;
    if(name==='paste-start'){paste=true;return}
    if(name==='paste-end'){paste=false;draw();return}
    if(paste){if(ch)insert(plain(ch));return}
    if(output.columns<32||output.rows<11)return;
    const options=state.edit?[]:matches(screen.actions,state.input);
    const option=options[state.selected];
    const segments=graphemes.segment(state.input);
    const prev=()=>segments.containing(state.cursor-1)?.index??0;
    const next=()=>state.cursor+(segments.containing(state.cursor)?.segment.length??0);
    if(name==='escape'){cancel?.();set()}
    else if(name==='pageup'||name==='pagedown')state.scroll=Math.max(0,state.scroll+(name==='pageup'?-room:room));
    else if(name==='up'||name==='down'){
      const delta=name==='up'?-1:1;
      if(options.length)state.selected=(state.selected+delta+options.length)%options.length;
      else state.scroll=Math.max(0,state.scroll+delta);
    }else if(name==='home'||key.ctrl&&name==='a')state.cursor=0;
    else if(name==='end'||key.ctrl&&name==='e')state.cursor=state.input.length;
    else if(name==='left')state.cursor=prev();
    else if(name==='right')state.cursor=next();
    else if(key.ctrl&&name==='u')set('',state.edit);
    else if(name==='backspace'||name==='delete'){
      const from=name==='backspace'?prev():state.cursor,to=name==='delete'?next():state.cursor;
      state.input=state.input.slice(0,from)+state.input.slice(to);
      state.cursor=from;state.selected=0;
    }else if(name==='tab'){
      if(option)set(option.cmd);
    }else if(name==='return'||name==='enter'){
      if(!state.edit&&['/quit','/q','exit'].includes(state.input.trim()))return stop();
      // A partial command only completes. A second Enter is required before
      // a choice can save, delete or approve anything.
      if(option&&option.cmd!==state.input)set(option.cmd);
      else if(option?.edit!==undefined)set(option.edit,option);
      else {void submit();return}
    }else if(!key.ctrl&&!key.meta&&ch&&plain(ch)===ch)insert(ch);
    else return;
    draw();
  };
  const signals=['SIGINT','SIGTERM','SIGHUP'] as const;
  const leave=()=>{
    if(finished)return;
    finished=true;
    clearTimeout(redrawTimer);
    input.off('keypress',keypress);input.off('end',stop);output.off('resize',draw);
    process.off('exit',leave);
    for(const signal of signals)process.off(signal,stop);
    input.setRawMode(false);input.pause();
    output.write('\x1b[0m\x1b[?2004l\x1b[?25h\x1b[?1049l');
  };
  try{
    process.once('exit',leave);
    for(const signal of signals)process.once(signal,stop);
    emitKeypressEvents(input);
    input.setRawMode(true);
    input.on('keypress',keypress);input.once('end',stop);output.on('resize',draw);
    output.write('\x1b[?1049h\x1b[?2004h'+background+'\x1b[2J');
    draw();input.resume();
    await done;
  }finally{leave()}
}
