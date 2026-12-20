import {InterruptionDetector} from './interruption.js';

// Playback input is only a reference for echo rejection. Output remains silent.
// The frame ceiling also stops recording if the foreground timer is throttled.
class RigCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.automatic = options.processorOptions?.automatic === true;
    this.early = this.automatic && options.processorOptions?.early === true;
    this.offered = this.resumed = false;
    this.speechFrames = 0;
    this.quiet = 0;
    this.samples = new Float32Array(Math.floor(sampleRate * 29));
    this.frames = 0;
    this.monitor = this.automatic && options.processorOptions?.monitor === true
      ? new InterruptionDetector(sampleRate) : null;
    this.port.onmessage = event => {
      if (event.data === 'stop') this.finish();
      else if (event.data === 'listen') this.monitor = null;
    };
  }

  finish(problem) {
    const samples = this.samples;
    if (!samples) return;
    this.samples = null;
    if (this.monitor) {
      this.monitor = null;
      return;
    }
    this.port.postMessage({samples, frames: this.frames, problem, reuse: this.offered && !this.resumed}, [samples.buffer]);
  }

  process(inputs) {
    if (!this.samples) return false;
    const mono = inputs[0]?.[0];
    if (this.monitor) {
      if (this.monitor.push(mono, inputs[1]?.[0])) {
        this.frames = this.monitor.copyPrefix(this.samples);
        this.speechFrames = Math.ceil(sampleRate * 0.22);
        this.monitor = null;
        this.port.postMessage({interrupted:true});
      }
      return true;
    }
    if (mono) {
      const size = Math.min(mono.length, this.samples.length - this.frames);
      this.samples.set(mono.subarray(0, size), this.frames);
      this.frames += size;
      if (this.automatic) {
        let energy = 0;
        for (let i = 0; i < size; i++) energy += mono[i] * mono[i];
        // Only an already authorized local turn can overlap transcription
        // with the end pause. Quiet words invalidate it at a lower threshold.
        const resumed = this.offered && energy > size * 0.003 ** 2;
        if (resumed) this.resumed = true;
        if (resumed || energy > size * 0.009 ** 2) {
          this.speechFrames += size;
          this.quiet = 0;
        } else this.quiet += size;
        const heard = this.speechFrames >= sampleRate * 0.22;
        if (heard && this.early && !this.offered && this.quiet >= sampleRate * 0.28 && this.frames <= sampleRate * 10) {
          this.offered = true;
          const prefix = this.samples.slice(0, this.frames);
          this.port.postMessage({prefix}, [prefix.buffer]);
        }
        if (!heard && this.frames >= 12 * sampleRate) this.finish('No speech detected. Conversation ended.');
        else if (heard && this.quiet >= 0.8 * sampleRate) this.finish();
        else if (this.frames === this.samples.length) this.finish('Recording limit reached. Nothing sent.');
      } else if (this.frames === this.samples.length) this.finish();
    }
    return this.samples !== null;
  }
}

registerProcessor('rig-capture', RigCapture);
