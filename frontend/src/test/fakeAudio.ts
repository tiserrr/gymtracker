// A stand-in for the browser's AudioContext. It makes no sound: it keeps every oscillator and
// noise burst it is asked for, so a test can read back what would have been heard and when.

type ParamCall = [kind: "set" | "linear" | "exp", value: number, time: number];

class FakeParam {
  value = 0;
  calls: ParamCall[] = [];
  setValueAtTime(value: number, time: number) {
    this.calls.push(["set", value, time]);
  }
  linearRampToValueAtTime(value: number, time: number) {
    this.calls.push(["linear", value, time]);
  }
  exponentialRampToValueAtTime(value: number, time: number) {
    this.calls.push(["exp", value, time]);
  }
}

class FakeNode {
  output: FakeNode | null = null;
  connect<T extends FakeNode>(node: T): T {
    this.output = node;
    return node;
  }
}

class FakeGain extends FakeNode {
  gain = new FakeParam();
}

class FakeOscillator extends FakeNode {
  type: OscillatorType = "sine";
  frequency = new FakeParam();
  startAt = Number.NaN;
  stopAt = Number.NaN;
  start(time: number) {
    this.startAt = time;
  }
  stop(time: number) {
    this.stopAt = time;
  }
}

class FakeFilter extends FakeNode {
  type: BiquadFilterType = "lowpass";
  frequency = new FakeParam();
}

class FakeBuffer {
  private readonly data: Float32Array;
  constructor(
    readonly length: number,
    readonly sampleRate: number,
  ) {
    this.data = new Float32Array(length);
  }
  getChannelData() {
    return this.data;
  }
}

class FakeBufferSource extends FakeNode {
  buffer: FakeBuffer | null = null;
  startAt = Number.NaN;
  start(time: number) {
    this.startAt = time;
  }
}

/** What a tone or a noise burst was, read back from the nodes (same shape as a recipe's voice). */
export interface HeardTone {
  kind: "tone";
  at: number;
  hz: number;
  length: number;
  gain: number;
  wave: OscillatorType;
}
export interface HeardNoise {
  kind: "noise";
  at: number;
  length: number;
  gain: number;
  hz: number;
}

export class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  /** What `resume` does: "run" (the browser allows sound) or "refuse" (it rejects). */
  static onResume: "run" | "refuse" = "run";

  state: AudioContextState = "suspended";
  currentTime = 0;
  readonly sampleRate = 1000;
  readonly destination = new FakeNode();
  readonly oscillators: FakeOscillator[] = [];
  readonly sources: FakeBufferSource[] = [];

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  resume = vi.fn(() => {
    if (FakeAudioContext.onResume === "refuse") return Promise.reject(new Error("not allowed"));
    // As in a browser, the context runs a moment later, not inside the call.
    return Promise.resolve().then(() => {
      this.state = "running";
    });
  });

  createOscillator() {
    const oscillator = new FakeOscillator();
    this.oscillators.push(oscillator);
    return oscillator;
  }
  createGain() {
    return new FakeGain();
  }
  createBiquadFilter() {
    return new FakeFilter();
  }
  createBuffer(_channels: number, length: number, sampleRate: number) {
    return new FakeBuffer(length, sampleRate);
  }
  createBufferSource() {
    const source = new FakeBufferSource();
    this.sources.push(source);
    return source;
  }

  /** Every tone, in the order it was asked for; `at` counts from the context's current time. */
  tones(): HeardTone[] {
    return this.oscillators.map((oscillator) => {
      const gain = oscillator.output as FakeGain;
      const peak = gain.gain.calls.find(([kind]) => kind === "linear")!;
      return {
        kind: "tone",
        at: oscillator.startAt - this.currentTime,
        hz: oscillator.frequency.value,
        length: oscillator.stopAt - oscillator.startAt,
        gain: peak[1],
        wave: oscillator.type,
      };
    });
  }

  /** Every noise burst, in the order it was asked for. */
  noises(): HeardNoise[] {
    return this.sources.map((source) => {
      const filter = source.output as FakeFilter;
      const gain = filter.output as FakeGain;
      return {
        kind: "noise",
        at: source.startAt - this.currentTime,
        length: source.buffer!.length / this.sampleRate,
        gain: gain.gain.value,
        hz: filter.frequency.value,
      };
    });
  }
}

/**
 * Voices with times and gains rounded to 9 places: a start plus a length, less the start, is not
 * always the length to the last bit.
 */
export function rounded<T extends { at: number; length: number; gain: number }>(voices: T[]): T[] {
  const round = (x: number) => Math.round(x * 1e9) / 1e9;
  return voices.map((v) => ({ ...v, at: round(v.at), length: round(v.length), gain: round(v.gain) }));
}

/** Installs a fresh fake as `window.AudioContext`; resume is allowed unless told otherwise. */
export function installFakeAudio(onResume: "run" | "refuse" = "run") {
  FakeAudioContext.instances = [];
  FakeAudioContext.onResume = onResume;
  vi.stubGlobal("AudioContext", FakeAudioContext);
}

/** The one context the app made (undefined if it made none). */
export function audio(): FakeAudioContext | undefined {
  return FakeAudioContext.instances[0];
}
