// Installed web client, fresh profile, fixed responses. Never capture the
// microphone. Fail the exercise if the browser requests access at any time.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';

export async function verifyVoiceReview({settingsApi,openBrowser,origin,key}){
  const calls=[];
  const answer='A mutex permits only one holder at a time. '.repeat(32).trim();
  const audio=readFileSync(new URL('../docs/previews/voice-heart.wav',import.meta.url));
  const provider=createServer(async(req,res)=>{
    const buffers=[];
    for await(const buffer of req)buffers.push(buffer);
    const body=JSON.parse(Buffer.concat(buffers).toString());
    calls.push(body);
    if(body.task==='speak'){
      res.writeHead(200,{'Content-Type':'audio/wav','Rig-Model':'speech-blue'}).end(audio);
      return;
    }
    if(body.task==='chat'){
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({text:answer}));
      return;
    }
    res.writeHead(400).end();
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  try{
    const url='http://127.0.0.1:'+provider.address().port+'/test';
    const initial=await settingsApi('settings'),config=initial.config;
    config.providers=[{id:'voice',kind:'gateway',label:'Practice audio',url}];
    const assign=(model,pin)=>({provider:'voice',model,...(pin&&{pin})});
    config.routes.chat=assign('chat-primary');
    config.routes.speak=assign('narrator',{reportedModel:'speech-blue'});
    config.routes.transcribe=assign('mic-primary',{reportedModel:'voice-v1'});
    config.fallbacks={transcribe:assign('mic-spare',{deploymentRevision:'apricot-4'}),
      speak:assign('narrator-spare',{deploymentRevision:'spring-2'})};
    const enable=revision=>settingsApi('configure',{revision,config,active:['voice'],tokens:{}});
    await enable(initial.revision);
    const {page,errors}=await openBrowser();
    let mic=0;
    await page.exposeFunction('unexpectedMic',()=>{mic++});
    await page.addInitScript(()=>{
      Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{
        await window.unexpectedMic();throw new DOMException('Microphone disabled in practice.','NotAllowedError');
      }});
    });
    await page.setViewportSize({width:390,height:700});
    await page.goto(origin+'/settings.html#key='+key);
    const ready=page.locator('[data-voice-readiness]');
    await ready.waitFor();
    assert.match(await ready.innerText(),/Ready for questions and spoken replies/);
    assert.match(await ready.innerText(),/Requires on-device transcription/);
    await page.goto(origin+'/#key='+key);
    const click=id=>page.locator('[data-act="'+id+'"]').first().click();
    const review=page.getByRole('dialog');
    await click('record');
    await review.waitFor();
    assert.match(await review.innerText(),/mic-primary.*voice-v1.*mic-spare.*apricot-4/s);
    assert.doesNotMatch(await review.innerText(),/chat-primary|narrator/);
    await review.getByRole('button',{name:'Cancel'}).click();
    await review.waitFor({state:'detached'});
    await click('conversation');
    assert.match(await review.innerText(),/mic-primary.*chat-primary.*narrator.*speech-blue.*spring-2/s);
    assert.ok(await review.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
    await page.keyboard.press('Escape');
    await review.waitFor({state:'detached'});
    assert.equal(calls.length,0);
    await page.locator('#query').fill('What is a mutex?');
    await click('send');
    await page.locator('[data-act=listen]').first().waitFor();
    await click('listen');
    assert.match(await review.innerText(),/narrator.*speech-blue.*narrator-spare.*spring-2/s);
    assert.doesNotMatch(await review.innerText(),/mic-primary|chat-primary/);
    await review.getByRole('button',{name:'Cancel'}).click();
    await review.waitFor({state:'detached'});
    assert.deepEqual(calls.map(c=>c.task),['chat']);
    await click('listen');
    const playback=page.waitForResponse(r=>r.url()===origin+'/api/speak');
    await review.getByRole('button',{name:'Read aloud'}).click();
    assert.ok((await playback).ok());
    await click('silence');
    assert.deepEqual(calls.map(c=>c.model),['chat-primary','narrator']);
    assert.equal(calls[1].input.text,answer);
    await click('listen');
    await review.waitFor();
    const saved=await settingsApi('settings');
    config.routes.speak=assign('new-narrator');
    await enable(saved.revision);
    const stale=page.waitForResponse(r=>r.url()===origin+'/api/speak');
    await review.getByRole('button',{name:'Read aloud'}).click();
    assert.equal((await stale).status(),409);
    await page.locator('[data-act=listen]').first().waitFor({state:'hidden'});
    assert.equal(calls.length,2);
    assert.equal(mic,0);
    assert.deepEqual(errors,[]);
    console.log('Voice · Installed Settings, dictation, hands-free review, complete 1,300+ character playback and stale route refusal passed. No microphone access.');
  }finally{provider.closeAllConnections();provider.close()}
}
