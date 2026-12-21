import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const {InterruptionDetector}=await import(new URL('../ui/workspace/interruption.js',import.meta.url).href);

test('hands-free stop requires a complete command, including common speech recognition variants',async()=>{
  const {isEndRequest}=await import(new URL('../ui/workspace/speech.js',import.meta.url).href);
  for(const phrase of ['End conversation.', 'and conversation.', 'and the conversation.', 'Please stop listening.',
    "Hey Rig, please stop it.", "That's enough!", "Never mind.", "Okay, I'm done.", "Can we end this voice session now?", "Stop. Stop talking."])
    assert.equal(isEndRequest(phrase),true,phrase);
  for(const phrase of ['How do I end conversation?', "Don't stop.", 'What is the end conversation button?', 'Stop a deployment.',"I'm done with the review", 'That’s enough for the example.', 'Why did it stop?', 'Is the chat done?', 'Stop talking and publish.'])
    assert.equal(isEndRequest(phrase),false,phrase);
});

function clip(name:string,rate:number){
  const wav=readFileSync(new URL('../docs/previews/voice-'+name+'.wav',import.meta.url));
  const source=wav.readUInt32LE(24);
  return (i:number)=>i<0||44+2*Math.floor(i*source/rate)>=wav.length?0:wav.readInt16LE(44+2*Math.floor(i*source/rate))/32768;
}
for(const rate of [44100,48000]){
  test('voice interruption with actual synthesized speech and delayed speaker echo at '+rate,()=>{
    const speaker=clip('heart',rate),other=clip('michael',rate);
    let seed=24;
    const noise=()=>((seed=Math.imul(seed,1664525)+1013904223|0)/2147483648);
    function trigger(input:(i:number)=>number,connected=true){
      const detector=new InterruptionDetector(rate);
      for(let index=0;index<rate*4;index+=128){
        const mic=Float32Array.from({length:128},(_,i)=>input(index+i));
        const ref=connected?Float32Array.from({length:128},(_,i)=>speaker(index+i)):undefined;
        if(detector.push(mic,ref)){
          const head=new Float32Array(rate);
          const count=detector.copyPrefix(head);
          assert.equal(count,Math.min(index+128,Math.floor(rate*0.4)));
          assert.equal(head[count-1],mic.at(-1));
          return (index+128)/rate;
        }
      }
      return Infinity;
    }
    const echo=(i:number)=>0.35*speaker(i-Math.round(rate*0.073));
    for(const input of [()=>0,()=>0.035*noise(),(i:number)=>0.05*Math.sin(2*Math.PI*170*i/rate),
      (i:number)=>i%8192<220?0.3*noise():0,echo,(i:number)=>echo(i)+0.001*noise()]){
      assert.equal(trigger(input),Infinity);
    }
    assert.equal(trigger(other,false),Infinity);
    const cut=trigger(i=>other(i)+echo(i)*0.1);
    assert.ok(cut>0.12&&cut<2,'expected a sustained second speaker during playback, got '+cut);
  });
}

test('only a settled on-device turn reuses its early transcript, resumed soft speech invalidates it',async()=>{
  let Worklet:any;
  Object.assign(globalThis,{sampleRate:16000,AudioWorkletProcessor:class {port:any={}},
    registerProcessor:(_:string,value:any)=>{Worklet=value}});
  try{
    await import(new URL('../ui/workspace/capture.js',import.meta.url).href);
    for(const early of [true,false])for(const resume of [true,false]){
      const events:any[]=[];
      const node=new Worklet({processorOptions:{automatic:true,early}});
      node.port.postMessage=(event:any)=>events.push(event);
      const feed=(frames:number,level:number)=>{
        for(let i=0;i<frames;i++)node.process([[new Float32Array(160).fill(level)]]);
      };
      feed(50,0.05);feed(32,0);
      assert.equal(events.length,early?1:0);
      if(early)assert.ok(events[0].prefix);
      if(resume){feed(12,0.005);feed(18,0.04)}
      feed(82,0);
      assert.equal(events.length,early?2:1);
      assert.equal(events.at(-1).reuse,early&&!resume);
      assert.ok(events.at(-1).frames>=16000);
    }
    const monitor=new Worklet({processorOptions:{automatic:true,monitor:true,early:true}});
    monitor.port.postMessage=()=>assert.fail('silent playback must never submit audio');
    monitor.process([[new Float32Array(128)],[new Float32Array(128)]]);
    monitor.port.onmessage({data:'stop'});
    assert.equal(monitor.process([]),false);
  }finally{
    for(const field of ['AudioWorkletProcessor','registerProcessor','sampleRate'])Reflect.deleteProperty(globalThis,field);
  }
});

test('local playback keeps whole answers, separates utterances and cancels pending and remaining audio',async t=>{
  const {createSpeech,speechParts}=await import(new URL('../ui/workspace/speech.js',import.meta.url).href);
  const long='A bounded sentence. '.repeat(76);
  assert.deepEqual(speechParts(long,false),[long]);
  const parts=speechParts(long,true);
  assert.ok(parts.length>1&&parts.every((part:string)=>part.length<=540));
  assert.equal(parts.join(''),long);
  assert.deepEqual(speechParts('💡'.repeat(1600),false),['💡'.repeat(1600)]);
  assert.equal(speechParts('z'.repeat(1601),false),undefined);
  const unicode='z'.repeat(539)+'🌲'+'y'.repeat(571);
  const chunks=speechParts(unicode,true);
  assert.ok(chunks.every((part:string)=>part.isWellFormed()&&part.length<=540));
  assert.equal(chunks.join(''),unicode);
  assert.equal(speechParts('x'.repeat(8193),true),undefined);
  const requested:string[]=[],errors:Error[]=[];
  let stop=false,pending=false,active:AbortSignal|undefined;
  const before=['window','Audio'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)] as const);
  t.after(()=>{
    for(const [key,desc] of before){
      if(desc)Object.defineProperty(globalThis,key,desc);
      else Reflect.deleteProperty(globalThis,key);
    }
  });
  Object.defineProperty(globalThis,'window',{configurable:true,value:{addEventListener(){}}});
  const speech=createSpeech(async(_role:string,{text}:{text:string},signal:AbortSignal)=>{
    requested.push(text);active=signal;
    if(pending)await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));
    return new Blob([text]);
  },(e:Error)=>errors.push(e),()=>true);
  Object.defineProperty(globalThis,'Audio',{configurable:true,value:class {
    onended?:()=>void;
    pause(){}
    removeAttribute(){}
    async play(){queueMicrotask(()=>stop?speech.cancel():this.onended?.())}
  }});
  assert.equal(await speech.play(long,true),true);
  assert.deepEqual(requested,parts);
  requested.length=0;stop=true;
  assert.equal(await speech.play(long,true),false);
  assert.deepEqual(requested,[parts[0]]);
  pending=true;stop=false;
  const held=speech.play(long,true);
  speech.cancel();
  await held;
  assert.ok(active?.aborted);
  assert.equal(requested.length,2);
  assert.deepEqual(errors,[]);
});
