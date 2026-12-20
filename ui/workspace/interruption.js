// Speech evidence is evaluated locally in fixed 32 ms windows. The detector
// needs voiced, articulated input after checking for delayed playback echo.
export const analysisRate = 8000;
export const speechFrameSize = 256;

export class ReplySpeechGate {
  constructor() {
    this.centered = new Float32Array(speechFrameSize);
    this.levels = new Float32Array(7);
    this.periods = new Uint8Array(7);
    this.next = 0;
    this.noisePower = 0.000018;
  }

  reset() {
    this.levels.fill(0);
    this.periods.fill(0);
    this.next = 0;
    this.noisePower = 0.000018;
  }

  period(power) {
    const frame = this.centered;
    const rms = Math.sqrt(power);
    let peak = 0, crossings = 0;
    for (let i = 0; i < frame.length; i++) {
      peak = Math.max(peak, Math.abs(frame[i]));
      if (i && (frame[i] >= 0) !== (frame[i - 1] >= 0)) crossings++;
    }
    if (crossings < 3 || crossings > 54 || peak < 1.55 * rms || peak > 8.5 * rms) return 0;
    let previous = 0, rising = false;
    for (let lag = 16; lag <= 104; lag++) {
      let dot = 0, a = 0, b = 0;
      for (let i = lag; i < frame.length; i++) {
        const left = frame[i], right = frame[i - lag];
        dot += left * right;
        a += left * left;
        b += right * right;
      }
      const correlation = dot / Math.max(Math.sqrt(a * b), 0.000001);
      if (rising && correlation < previous && previous >= 0.66) return lag - 1;
      rising = correlation > previous;
      previous = correlation;
    }
    return 0;
  }

  observe(frame, reference, expectedStart) {
    if (frame.length !== speechFrameSize) return false;
    let mean = 0;
    for (let i = 0; i < frame.length; i++) mean += frame[i];
    mean /= frame.length;
    let power = 0;
    for (let i = 0; i < frame.length; i++) {
      const value = frame[i] - mean;
      this.centered[i] = value;
      power += value * value;
    }
    power /= frame.length;
    let period = 0;
    if (Number.isFinite(power)) {
      if (power >= Math.max(0.000048, 3.5 * this.noisePower)) period = this.period(power);
      else this.noisePower = 0.90 * this.noisePower + 0.10 * Math.min(power, 0.000028);
    }
    if (period && reference && correlated(this.centered, reference, expectedStart)) period = 0;
    this.levels[this.next] = period ? Math.sqrt(power) : 0;
    this.periods[this.next] = period;
    this.next = (this.next + 1) % this.periods.length;
    if (!period) return false;
    let voiced = 0, low = Infinity, high = 0, shortest = Infinity, longest = 0;
    for (let i = 0; i < this.periods.length; i++) {
      if (!this.periods[i]) continue;
      voiced++;
      low = Math.min(low, this.levels[i]);
      high = Math.max(high, this.levels[i]);
      shortest = Math.min(shortest, this.periods[i]);
      longest = Math.max(longest, this.periods[i]);
    }
    return voiced >= 5 && (high >= 1.28 * low || longest >= 1.09 * shortest);
  }
}

function correlated(centered, reference, expectedStart) {
  const lower = Math.max(0, expectedStart - 3200);
  const upper = Math.min(reference.length - speechFrameSize, expectedStart + 1280);
  if (lower > upper) return false;
  let energy = 0;
  for (let i = 0; i < speechFrameSize; i += 4) energy += centered[i] * centered[i];
  if (energy <= 0.0001) return false;
  // Search roughly 400 ms backwards to cover the speaker/microphone path.
  // The worklet reference ends at its latest received playback sample.
  for (let offset = lower; offset <= upper; offset += 4) {
    let dot = 0, sum = 0, refEnergy = 0;
    for (let i = 0; i < speechFrameSize; i += 4) {
      const value = reference[offset + i];
      dot += centered[i] * value;
      sum += value;
      refEnergy += value * value;
    }
    refEnergy -= sum * sum / (speechFrameSize / 4);
    if (refEnergy > 0.0001 && dot * dot >= 0.56 * energy * refEnergy) return true;
  }
  return false;
}

// The pure matcher takes a contiguous 8 kHz playback reference and the
// microphone window's expected start offset within that reference.
export function matchesPlayback(frame, reference, expectedStart) {
  if (frame.length !== speechFrameSize) return false;
  const mean = frame.reduce((sum, value) => sum + value, 0) / frame.length;
  return correlated(frame.map(value => value - mean), reference, expectedStart);
}

export class InterruptionDetector {
  constructor(rate) {
    if (!Number.isFinite(rate) || rate < analysisRate || rate > 192000) throw RangeError('Unsupported audio sample rate.');
    this.rate = rate;
    this.gate = new ReplySpeechGate();
    this.frame = new Float32Array(speechFrameSize);
    this.reference = new Float32Array(3200 + speechFrameSize);
    this.referenceScratch = new Float32Array(this.reference.length);
    this.prefix = new Float32Array(Math.floor(rate * 0.4));
    this.reset();
  }

  reset() {
    this.gate.reset();
    this.prefixFrames = this.referenceFrames = this.framePosition = 0;
    this.phase = this.micSum = this.refSum = this.groupFrames = 0;
    this.interrupted = false;
  }

  push(microphone, playback) {
    if (this.interrupted) return true;
    if (!microphone?.length || playback?.length !== microphone.length) {
      this.reset();
      return false;
    }
    // Preserve the whole input quantum, including samples following a trigger.
    for (let i = 0; i < microphone.length; i++) {
      this.prefix[this.prefixFrames % this.prefix.length] = microphone[i];
      this.prefixFrames++;
    }
    for (let i = 0; i < microphone.length && !this.interrupted; i++) {
      this.micSum += microphone[i];
      this.refSum += playback[i];
      this.groupFrames++;
      this.phase += analysisRate;
      if (this.phase < this.rate) continue;
      this.phase -= this.rate;
      this.frame[this.framePosition++] = this.micSum / this.groupFrames;
      this.reference[this.referenceFrames % this.reference.length] = this.refSum / this.groupFrames;
      this.referenceFrames++;
      this.micSum = this.refSum = this.groupFrames = 0;
      if (this.framePosition !== speechFrameSize) continue;
      this.framePosition = 0;
      const count = Math.min(this.referenceFrames, this.reference.length);
      const start = this.referenceFrames - count;
      for (let j = 0; j < count; j++) this.referenceScratch[j] = this.reference[(start + j) % this.reference.length];
      this.interrupted = this.gate.observe(this.frame, this.referenceScratch.subarray(0, count), count - speechFrameSize);
    }
    return this.interrupted;
  }

  copyPrefix(target) {
    if (!this.interrupted) return 0;
    const count = Math.min(this.prefixFrames, this.prefix.length, target.length);
    const start = this.prefixFrames - count;
    for (let i = 0; i < count; i++) target[i] = this.prefix[(start + i) % this.prefix.length];
    return count;
  }
}
