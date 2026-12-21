import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

// Never attach to the user's tmux server or invoke their login shell. A new
// server and socket belong exclusively to this disposable rehearsal.
export const protectedText=/private-queue|queue\.delay|"metricMs"\s*:|\b1387\s*ms\b/;
export class ProtectedTerminalContent extends Error {}
export type TerminalCheck='unavailable'|'verified'|'not-run';
export type InspectPane=(kind:'plain'|'rich',history:string)=>Promise<void>;
export async function exerciseTerminal(home:string,env:NodeJS.ProcessEnv,rig:string,note:string,inspect?:InspectPane):Promise<TerminalCheck>{
  const binary=['/opt/homebrew/bin/tmux','/usr/local/bin/tmux','/usr/bin/tmux'].find(path=>existsSync(path));
  if(!binary)return 'unavailable';
  for(const session of ['plain','rich']){
    const socket=join(home,session+'.sock');
    const tmux=(...args:string[])=>{
      const result=spawnSync(binary,['-S',socket,'-f','/dev/null',...args],{cwd:home,timeout:4000,encoding:'utf8',
        env:{...env,LANG:'en_US.UTF-8',LC_ALL:'en_US.UTF-8',SHELL:'/bin/sh',TMUX_TMPDIR:home}});
      assert.ok(result.status===0,'Private terminal unavailable.');
      return result.stdout;
    };
    const rich=session==='rich';
    const capture=(all:boolean)=>{
      const output=tmux('capture-pane','-p','-t',session,...(all?['-S','-']:[]));
      if(protectedText.test(output)||/\b1387\b/.test(output))throw new ProtectedTerminalContent('Protected terminal content.');
      return output.trimEnd();
    };
    async function waitFor(marker:string,includeHistory=false){
      for(let i=0;i<100;i++){
        const text=capture(includeHistory);
        if(text.includes(marker)&&(rich?!text.includes('Working…'):text.endsWith('›')))return;
        await delay(35);
      }
      throw Error('Terminal did not reach the expected state.');
    }
    async function send(text:string,marker:string){
      tmux('send-keys','-t',session,'-l',text);
      tmux('send-keys','-t',session,'Enter');
      // Plain help can exceed the 22-line viewport. Still require the final
      // prompt and scan all retained lines for protected content.
      await waitFor(marker,!rich&&text==='/help');
    }
    try{
      tmux('new-session','-d','-x','110','-y',rich?'44':'22','-s',session,'-c',home,
        '/usr/bin/env',...(rich?['-u','NO_COLOR']:['RIG_PLAIN=1']),rig,'studio');
      await waitFor(rich?'Ctrl+D quit':'Use /work N to resume or /open N');
      await send('/page','Choose incident work');
      await send('1','Review unsent incident update');
      await send('/read','7.5× baseline');
      await send('/build','Choose feature work');
      await send('1','Review the retry budget');
      await send('/drafts',note);
      if(!rich){
        // Push both earlier responses off the visible screen. Check retained
        // scrollback independently, then confirm Up does not recall /help.
        await send('/help','Fictional Relay lab');
        const visible=capture(false),history=capture(true);
        assert.ok(!visible.includes('7.5× baseline')&&history.includes('7.5× baseline')&&history.includes(note));
        tmux('send-keys','-t',session,'Up');
        await delay(80);
        assert.ok(capture(true).endsWith('›'));
      }else{
        tmux('send-keys','-t',session,'Up');
        await delay(80);
        assert.ok(capture(true).includes('Ask about work or type / for commands'));
      }
      if(inspect){
        const history=capture(true);
        assert.ok(history.length<=65536&&!/[\p{Cc}\p{Cf}]/u.test(history.replaceAll('\n','')),
          'Terminal history cannot be displayed safely.');
        await inspect(rich?'rich':'plain',history);
      }
    }finally{
      if(existsSync(socket))tmux('kill-session','-t',session);
    }
  }
  return 'verified';
}

