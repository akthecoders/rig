// Preserve the microphone's device rate during capture. A browser may ignore a
// requested track rate. Render offline once, then encode a canonical PCM WAV.
async function wav16k(samples, frames, rate) {
  if (frames < rate / 5) throw Error('Recording too short. Speak a full phrase before stopping.');
  const length = Math.min(29 * 16000, Math.floor(frames * 16000 / rate));
  const render = new OfflineAudioContext(1, length, 16000);
  const source = render.createBufferSource();
  source.buffer = render.createBuffer(1, frames, rate);
  source.buffer.copyToChannel(samples.subarray(0, frames), 0);
  source.connect(render.destination);
  source.start();
  const pcm = (await render.startRendering()).getChannelData(0);

  const buffer = new ArrayBuffer(44 + 2 * pcm.length);
  const view = new DataView(buffer);
  function label(offset, text) {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  }
  label(0, 'RIFF');
  view.setUint32(4, buffer.byteLength - 8, true);
  label(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  label(36, 'data');
  view.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) {
    const value = Math.max(-1, Math.min(1, pcm[i]));
    view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  return buffer;
}

// Treat only a complete hands-free utterance as a stop command. In particular
// Whisper base.en can transcribe the isolated word "end" as "and".
export function isEndRequest(text) {
  if(typeof text!=='string'||new TextEncoder().encode(text).length>256)return false;
  const normalized=text.toLowerCase().normalize('NFD').replace(/[\p{M}'’]/gu,'');
  const words=[];
  for(const part of normalized.match(/[\p{L}\p{N}]+/gu)??[])
    if(!['um','uh','erm'].includes(part)&&part!==words.at(-1))words.push(part);
  if(!words.length||words.length>20)return false;
  let phrase=words.join(' ');
  for(;;) {
    const before=phrase;
    phrase=phrase.replace(/^(?:(?:(?:hey|hi) rig|(?:can|could|will|would) you|(?:can|could) we|(?:i want|id like) you to|i (?:want|need) to|id like to|let us|lets|please|okay|ok|rig|no) )/,'')
      .replace(/ (?:thank you|for now|thanks|please|now|rig)$/,'');
    if(before===phrase)break;
  }
  phrase=phrase.replace(/^(.+ .+) \1$/,'$1');
  return /^(?:(?:end|stop|cancel|finish|close|exit|and) (?:(?:this|the|our|current) )?(?:voice )?(?:conversation|con versation|chat|session|call)|stop(?: talkin(?:g)?| speaking| listenin(?:g)?| listning| recording| talking to me| listening to me| it| that)?|end it|never ?mind|enough|thats (?:enough|all)|im done|we(?: are|re) done|cancel|(?:good ?)?bye|end of (?:the )?conversation)$/.test(phrase);
}

// A connected answer is one reviewed request. Only the on-device narrator
// needs shorter segments to keep playback and interruption monitoring bounded.
export function speechParts(text, local) {
  if(typeof text!=='string'||text.length>8192||!text.trim()||text.includes('\0')||!text.isWellFormed())return;
  if(!local)return Array.from(text).length<=1600?[text]:undefined;
  text=text.replace(/\[\[[\s\S]*?\]\]/g,' ');
  const parts=[];
  while(text.length>540){
    let stop=0,space=0;
    for(let i=1;i<=540;i++){
      if(/\s/u.test(text[i-1])){
        space=i;
        if(i>1&&/[.!?。\n]/u.test(text[i-2]))stop=i;
      }
    }
    const n=stop>=220?stop:space>=220?space:/[\uD800-\uDBFF]/.test(text[539])?539:540;
    if(text.slice(0,n).trim())parts.push(text.slice(0,n));
    text=text.slice(n);
  }
  if(text.trim())parts.push(text);
  return parts;
}

export function createSpeech(api, error, local = () => false) {
  let active, player, complete, playback = 0, request;

  function clearPlayer(outcome) {
    if(active?.monitor)finish(active);
    complete?.(outcome);
    complete = undefined;
    if (!player) return;
    player.onended = player.onerror = player.onplaying = null;
    player.pause();
    URL.revokeObjectURL(player.src);
    player.removeAttribute('src');
    player = undefined;
  }

  function silence() {
    playback++;
    request?.abort();
    request=undefined;
    clearPlayer(false);
  }

  async function play(text, waitForEnd = false, onPlaying = null, monitor = null) {
    if (active) return error(Error('Finish dictation before playing a reply.'));
    silence();
    const id = playback;
    function failed(reason) {
      if (id !== playback) return;
      silence();
      error(reason?.name === 'NotAllowedError'
        ? Error('Allow audio playback for this page, then play the reply again.')
        : reason instanceof Error ? reason : Error('Could not play this reply. Check your local audio output.'));
    }
    try {
      const parts=speechParts(text,local());
      if(!parts?.length)throw Error('This reply is too long for the selected voice. Read it in Rig.');
      for (const part of parts) {
        if(id!==playback)return;
        request=new AbortController();
        const blob = await api('speak', {text:part},request.signal);
        if (id !== playback) return;
        request=undefined;
        const current=player = new Audio();
        const ended = new Promise(resolve => {complete = resolve});
        current.onended = () => { if(current===player)clearPlayer(true) };
        current.onerror = reason => { if(current===player)failed(reason) };
        current.onplaying = () => { if(current===player)onPlaying?.(!!active?.monitor) };
        current.src = URL.createObjectURL(blob);
        if (monitor && waitForEnd) {
          monitor.onState('Monitoring');
          const readiness = start(monitor.onText, monitor.onState, true, current, true);
          const session = active;
          let deadline;
          try {
            await Promise.race([readiness, new Promise(resolve => {
              deadline = setTimeout(() => {
                if (session?.monitor) finish(session);
                resolve();
              }, 950);
            })]);
          } finally { clearTimeout(deadline); }
          if (id !== playback) return;
        }
        await current.play();
        const outcome=await ended;
        if(outcome!==true||id!==playback)return outcome;
      }
      return true;
    } catch (reason) { failed(reason); }
  }

  function release(session) {
    clearTimeout(session.timer);
    session.source?.disconnect();
    session.reference?.disconnect();
    if (session.node) {
      session.node.port.onmessage = session.node.onprocessorerror = null;
      session.node.port.close();
      session.node.disconnect();
    }
    for (const track of session.stream?.getTracks() ?? []) {
      track.onended = null;
      track.stop();
    }
    if (session.context && session.context.state !== 'closed') {
      session.context.close().catch(() => error(Error('Could not close audio. Reload this page.')));
    }
    session.stream = session.source = session.node = session.context = undefined;
  }

  function finish(session, problem) {
    if (session !== active) return;
    active = undefined;
    release(session);
    if (!session.monitor) session.onState('Idle');
    if (problem) error(problem instanceof Error ? problem : Error('Dictation failed. Try again.'));
  }

  function cancel() {
    silence();
    if (active) finish(active);
  }

  async function recognize(session, samples, frames, rate) {
    const wav = await wav16k(samples, frames, rate);
    if (session !== active || document.hidden || !document.hasFocus()) return;
    return api('transcribe', wav);
  }

  async function transcribe(session, {samples, frames, reuse}) {
    if (session !== active) return;
    const rate = session.context.sampleRate;
    release(session);
    try {
      session.onState('Transcribing');
      // One worker per device. Drain a discarded prefix before submitting
      // a different utterance. A failed request is never replayed.
      const early = await session.pending;
      session.pending = undefined;
      if (session !== active) return;
      if (reuse && early?.error) throw early.error;
      const result = reuse ? early : await recognize(session, samples, frames, rate);
      if (session !== active) return;
      const text = result?.text;
      if (!text?.trim()) throw Error('No speech detected. Try speaking closer to the microphone.');
      await session.onText(text.trim());
      finish(session);
    } catch (reason) { finish(session, reason); }
  }

  function stop() {
    const session = active;
    if (!session || session.stopping || session.transcribing) return;
    if (!session.node) return cancel();
    session.stopping = true;
    clearTimeout(session.timer);
    try {
      session.node.port.postMessage('stop');
      session.timer = setTimeout(() => finish(session, Error('Audio capture stalled. Try again.')), 1500);
    } catch (reason) { finish(session, reason); }
  }

  async function start(onText, onState, automatic = false, reply = null, early = false) {
    if (active) return error(Error('Finish the current recording first.'));
    if (!reply) silence();
    const session = active = {onText, onState, monitor: !!reply};
    if (!reply) session.timer = setTimeout(() => finish(session, Error('Microphone did not start. Check browser permissions and try again.')), 20000);
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia ||
          !window.AudioContext || !window.AudioWorkletNode || !window.OfflineAudioContext) {
        throw Error('Open Rig on localhost in a browser with microphone and AudioWorklet support.');
      }
      const context = session.context = new AudioContext();
      await context.resume();
      if (session !== active) return;
      await context.audioWorklet.addModule('/capture.js');
      if (session !== active) return;
      const stream = await navigator.mediaDevices.getUserMedia({audio: {channelCount: 1, echoCancellation: true, noiseSuppression: true}, video: false});
      if (session !== active) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      session.stream = stream;
      if (reply && stream.getAudioTracks()[0]?.getSettings().echoCancellation !== true) {
        // Do not listen over the speakers without browser echo cancellation.
        finish(session);
        return;
      }
      for (const track of stream.getAudioTracks()) {
        track.onended = () => finish(session, Error('Microphone disconnected. Reconnect it and try again.'));
      }
      const source = session.source = context.createMediaStreamSource(stream);
      const node = session.node = new AudioWorkletNode(context, 'rig-capture', {
        numberOfInputs: reply ? 2 : 1, channelCount: 1, channelCountMode: 'explicit',
        outputChannelCount: [1], processorOptions: {automatic, monitor: !!reply, early}
      });
      node.onprocessorerror = () => finish(session, Error('Microphone processing failed. Reload and try again.'));
      const limit = () => setTimeout(() => finish(session, Error('Recording limit reached. Conversation ended.')), 29500);
      node.port.onmessage = event => {
        if (active !== session) return;
        if (event.data.interrupted) {
          if (!session.monitor || reply !== player || reply.paused || reply.ended ||
              document.hidden || !document.hasFocus()) return cancel();
          session.monitor = false;
          clearTimeout(session.timer);
          session.timer = limit();
          complete?.('interrupted');
          silence();
          session.reference.disconnect();
          onState('Recording');
          return;
        }
        if (session.monitor) return cancel();
        if (event.data.prefix) {
          if (!early || session.pending) return cancel();
          const prefix = event.data.prefix;
          session.pending = recognize(session, prefix, prefix.length, context.sampleRate)
            .catch(error => ({error})).finally(() => prefix.fill(0));
          return;
        }
        if (event.data.problem) return finish(session, Error(event.data.problem));
        session.transcribing = true;
        void transcribe(session, event.data);
      };
      source.connect(node).connect(context.destination);
      clearTimeout(session.timer);
      if (reply) {
        session.reference = context.createMediaElementSource(reply);
        session.reference.connect(context.destination);
        session.reference.connect(node, 0, 1);
        session.timer = setTimeout(() => finish(session, Error('Reply timed out. Conversation ended.')), 180000);
        return;
      }
      session.timer = automatic ? limit() : setTimeout(stop, 29000);
      onState('Recording');
    } catch (reason) {
      if (session.monitor && !session.reference) {
        finish(session);
        return;
      }
      const hint = {
        NotAllowedError: 'Allow microphone access for Rig in your browser and system settings, then retry.',
        NotFoundError: 'No microphone found. Connect a microphone and retry.',
        NotReadableError: 'Check that another app is not blocking your microphone, then retry.'
      }[reason?.name];
      finish(session, hint ? Error(hint) : reason);
    }
  }

  window.addEventListener('pagehide', cancel);
  window.addEventListener('hashchange', cancel);
  return {start, stop, cancel, play, silence};
}
