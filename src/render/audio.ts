import type { AudioControllerLike, AudioEvent, AudioEventType, BgmTrackId } from '@shared/index';

interface TrackPattern {
  bpm: number;
  bassA: number[];
  bassB: number[];
  leadA: number[];
  leadB: number[];
  waveBass: OscillatorType;
  waveLead: OscillatorType;
  drumStyle: 'march' | 'rock' | 'heavy' | 'boss' | 'calm';
  driveBass: boolean;
  powerChords?: boolean;
  oneShot?: boolean;
}

const LOOKAHEAD_INTERVAL_MS = 25;
const SCHEDULE_AHEAD_SEC = 0.11;
const MAX_BGM_VOICES = 26;
const MAX_SFX_VOICES = 24;

// MIDI note -> frequency
function midiToHz(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

// Heavy industrial metal overdrive curve for WaveShaperNode
function buildDistortionCurve(amount: number): Float32Array<ArrayBuffer> {
  const samples = 256;
  const buf = new ArrayBuffer(samples * 4);
  const curve = new Float32Array(buf);
  const k = Math.max(1, amount);
  const deg = Math.PI / 180;
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = ((3 + k) * x * 20 * deg) / (Math.PI + k * Math.abs(x));
  }
  return curve;
}

const TRACK_PATTERNS: Record<BgmTrackId, TrackPattern> = {
  title: {
    bpm: 128,
    bassA: [38, 0, 38, 41, 43, 0, 41, 38, 36, 0, 36, 38, 41, 43, 45, 0],
    bassB: [38, 38, 41, 43, 45, 0, 43, 41, 36, 36, 40, 43, 45, 43, 41, 40],
    leadA: [62, 0, 65, 67, 69, 0, 67, 65, 62, 0, 60, 62, 65, 0, 64, 0],
    leadB: [69, 0, 67, 69, 72, 0, 69, 67, 65, 64, 62, 64, 65, 67, 69, 0],
    waveBass: 'sawtooth',
    waveLead: 'square',
    drumStyle: 'rock',
    driveBass: true,
    powerChords: true,
  },
  garage: {
    bpm: 102,
    bassA: [40, 0, 0, 40, 43, 0, 45, 0, 38, 0, 0, 38, 40, 0, 43, 0],
    bassB: [36, 0, 0, 36, 40, 0, 43, 0, 38, 0, 40, 0, 43, 0, 45, 0],
    leadA: [64, 0, 67, 69, 71, 69, 67, 64, 62, 0, 64, 67, 64, 0, 0, 0],
    leadB: [67, 69, 71, 0, 72, 71, 69, 67, 64, 67, 69, 67, 64, 0, 0, 0],
    waveBass: 'triangle',
    waveLead: 'triangle',
    drumStyle: 'calm',
    driveBass: false,
  },
  ruins: {
    bpm: 132,
    bassA: [40, 40, 43, 40, 45, 40, 43, 40, 38, 38, 41, 38, 43, 41, 40, 38],
    bassB: [40, 40, 45, 40, 47, 45, 43, 40, 38, 38, 43, 41, 40, 38, 36, 38],
    leadA: [64, 0, 67, 69, 71, 69, 67, 0, 62, 0, 65, 69, 67, 0, 64, 0],
    leadB: [71, 0, 69, 67, 69, 71, 74, 0, 72, 71, 69, 67, 64, 0, 62, 0],
    waveBass: 'sawtooth',
    waveLead: 'square',
    drumStyle: 'march',
    driveBass: true,
    powerChords: true,
  },
  foundry: {
    bpm: 138,
    bassA: [36, 36, 36, 39, 41, 41, 39, 36, 34, 34, 36, 39, 41, 43, 41, 39],
    bassB: [36, 36, 41, 39, 36, 36, 43, 41, 34, 34, 39, 41, 43, 44, 43, 41],
    leadA: [60, 63, 60, 67, 65, 0, 63, 60, 58, 0, 60, 63, 67, 65, 63, 62],
    leadB: [67, 0, 65, 63, 65, 67, 70, 0, 68, 67, 65, 63, 60, 62, 63, 0],
    waveBass: 'sawtooth',
    waveLead: 'sawtooth',
    drumStyle: 'heavy',
    driveBass: true,
    powerChords: true,
  },
  fortress: {
    bpm: 142,
    bassA: [42, 42, 45, 42, 47, 45, 42, 40, 39, 39, 42, 45, 47, 49, 47, 45],
    bassB: [42, 42, 47, 45, 49, 47, 45, 42, 40, 40, 44, 47, 49, 51, 49, 47],
    leadA: [66, 0, 69, 71, 73, 71, 69, 66, 64, 0, 66, 69, 73, 0, 71, 0],
    leadB: [73, 71, 69, 73, 76, 74, 73, 71, 69, 0, 71, 73, 76, 0, 74, 0],
    waveBass: 'square',
    waveLead: 'sawtooth',
    drumStyle: 'heavy',
    driveBass: true,
    powerChords: true,
  },
  glacier: {
    bpm: 136,
    bassA: [43, 0, 43, 46, 48, 0, 46, 43, 41, 0, 41, 43, 46, 48, 50, 0],
    bassB: [43, 43, 46, 48, 50, 0, 48, 46, 41, 41, 44, 48, 50, 48, 46, 44],
    leadA: [67, 70, 74, 0, 72, 70, 67, 0, 65, 69, 72, 0, 70, 67, 65, 0],
    leadB: [74, 0, 77, 74, 72, 70, 74, 0, 72, 69, 67, 69, 70, 72, 74, 0],
    waveBass: 'sawtooth',
    waveLead: 'triangle',
    drumStyle: 'march',
    driveBass: true,
    powerChords: true,
  },
  orbital: {
    bpm: 144,
    bassA: [45, 45, 57, 45, 48, 48, 60, 48, 43, 43, 55, 43, 41, 41, 53, 41],
    bassB: [45, 52, 48, 55, 50, 57, 48, 52, 43, 50, 47, 52, 45, 48, 52, 55],
    leadA: [69, 72, 76, 0, 79, 76, 72, 74, 71, 0, 74, 76, 72, 71, 69, 0],
    leadB: [76, 79, 81, 0, 79, 76, 74, 76, 74, 71, 69, 71, 72, 76, 79, 0],
    waveBass: 'sawtooth',
    waveLead: 'square',
    drumStyle: 'rock',
    driveBass: true,
    powerChords: true,
  },
  endless: {
    bpm: 150,
    bassA: [38, 38, 41, 38, 43, 38, 44, 43, 38, 38, 41, 43, 45, 43, 41, 38],
    bassB: [38, 41, 38, 43, 45, 44, 43, 41, 36, 36, 39, 41, 43, 41, 39, 36],
    leadA: [62, 65, 69, 62, 67, 65, 62, 60, 62, 65, 69, 72, 70, 69, 67, 65],
    leadB: [69, 72, 74, 0, 72, 69, 67, 69, 70, 69, 67, 65, 62, 65, 67, 0],
    waveBass: 'sawtooth',
    waveLead: 'sawtooth',
    drumStyle: 'heavy',
    driveBass: true,
    powerChords: true,
  },
  tutorial: {
    bpm: 118,
    bassA: [48, 0, 48, 0, 52, 0, 55, 0, 45, 0, 45, 0, 48, 0, 52, 0],
    bassB: [41, 0, 41, 0, 45, 0, 48, 0, 43, 0, 43, 0, 47, 0, 50, 0],
    leadA: [60, 0, 64, 67, 69, 0, 67, 64, 60, 0, 62, 64, 67, 0, 64, 0],
    leadB: [65, 0, 69, 72, 71, 0, 69, 67, 64, 67, 72, 0, 71, 69, 67, 0],
    waveBass: 'triangle',
    waveLead: 'triangle',
    drumStyle: 'calm',
    driveBass: false,
  },
  boss: {
    bpm: 156,
    bassA: [35, 35, 38, 35, 40, 35, 41, 40, 35, 35, 38, 41, 42, 41, 40, 38],
    bassB: [35, 38, 35, 41, 42, 41, 40, 38, 36, 36, 39, 42, 43, 42, 41, 39],
    leadA: [67, 66, 64, 67, 70, 69, 67, 64, 66, 64, 62, 66, 71, 69, 67, 66],
    leadB: [71, 70, 67, 71, 74, 73, 71, 69, 70, 69, 67, 70, 75, 74, 71, 69],
    waveBass: 'sawtooth',
    waveLead: 'sawtooth',
    drumStyle: 'boss',
    driveBass: true,
    powerChords: true,
  },
  pvp: {
    bpm: 146,
    bassA: [45, 0, 45, 48, 50, 0, 48, 45, 43, 0, 43, 45, 48, 50, 52, 0],
    bassB: [45, 45, 48, 50, 52, 0, 50, 48, 43, 43, 47, 50, 52, 50, 48, 47],
    leadA: [69, 72, 69, 0, 74, 72, 69, 67, 69, 0, 72, 76, 74, 72, 69, 0],
    leadB: [76, 74, 72, 76, 79, 76, 74, 72, 71, 0, 72, 74, 76, 74, 72, 0],
    waveBass: 'square',
    waveLead: 'sawtooth',
    drumStyle: 'rock',
    driveBass: true,
    powerChords: true,
  },
  victory: {
    bpm: 128,
    bassA: [48, 0, 52, 0, 55, 0, 52, 0, 53, 0, 57, 0, 55, 0, 48, 0],
    bassB: [],
    leadA: [60, 64, 67, 72, 71, 72, 74, 0, 72, 67, 72, 76, 79, 0, 0, 0],
    leadB: [],
    waveBass: 'triangle',
    waveLead: 'square',
    drumStyle: 'calm',
    driveBass: false,
    oneShot: true,
  },
  defeat: {
    bpm: 86,
    bassA: [45, 0, 44, 0, 43, 0, 41, 0, 40, 0, 0, 0, 38, 0, 0, 0],
    bassB: [],
    leadA: [64, 0, 63, 0, 62, 0, 60, 0, 57, 0, 0, 0, 0, 0, 0, 0],
    leadB: [],
    waveBass: 'triangle',
    waveLead: 'triangle',
    drumStyle: 'calm',
    driveBass: false,
    oneShot: true,
  },
};

export function createAudioController(): AudioControllerLike {
  let ctx: AudioContext | null = null;
  let noiseBuffer: AudioBuffer | null = null;
  let muted = false;
  let bgmVolume = 0.28;
  let sfxVolume = 0.65;

  let masterGain: GainNode | null = null;
  let compressor: DynamicsCompressorNode | null = null;
  let bgmGain: GainNode | null = null;
  let bgmDrive: WaveShaperNode | null = null;
  let sfxGain: GainNode | null = null;
  let sfxDrive: WaveShaperNode | null = null;

  let activeTrack: BgmTrackId | null = null;
  let bgmTimer: number | null = null;
  let bgmStep = 0;
  let nextNoteTime = 0;
  let bgmVoices = 0;
  let sfxVoices = 0;
  let unlockBound = false;
  let unlockHandler: (() => void) | null = null;
  const lastEventTime = new Map<AudioEventType, number>();

  const hasAudioApi = (): boolean =>
    typeof window !== 'undefined' &&
    Boolean(
      window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext,
    );

  function buildNoiseBuffer(audioCtx: AudioContext): AudioBuffer {
    const length = audioCtx.sampleRate;
    const buffer = audioCtx.createBuffer(1, length, audioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  function ensureContext(): AudioContext | null {
    if (!hasAudioApi()) return null;
    if (!ctx) {
      try {
        const AudioCtor =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        ctx = new AudioCtor();
        masterGain = ctx.createGain();
        bgmGain = ctx.createGain();
        sfxGain = ctx.createGain();

        // Anti-clipping master compressor for dense heavy-metal combat mixes
        if (typeof ctx.createDynamicsCompressor === 'function') {
          compressor = ctx.createDynamicsCompressor();
          compressor.threshold.setValueAtTime(-10, ctx.currentTime);
          compressor.knee.setValueAtTime(16, ctx.currentTime);
          compressor.ratio.setValueAtTime(8, ctx.currentTime);
          compressor.attack.setValueAtTime(0.004, ctx.currentTime);
          compressor.release.setValueAtTime(0.14, ctx.currentTime);
          masterGain.connect(compressor);
          compressor.connect(ctx.destination);
        } else {
          masterGain.connect(ctx.destination);
        }

        // Optional WaveShaper heavy overdrive buses
        if (typeof ctx.createWaveShaper === 'function') {
          bgmDrive = ctx.createWaveShaper();
          bgmDrive.curve = buildDistortionCurve(28);
          bgmDrive.oversample = '2x';
          bgmDrive.connect(bgmGain);

          sfxDrive = ctx.createWaveShaper();
          sfxDrive.curve = buildDistortionCurve(42);
          sfxDrive.oversample = '2x';
          sfxDrive.connect(sfxGain);
        }

        bgmGain.connect(masterGain);
        sfxGain.connect(masterGain);
        syncGains();
        noiseBuffer = buildNoiseBuffer(ctx);
      } catch {
        ctx = null;
        return null;
      }
    }
    return ctx;
  }

  function syncGains(): void {
    if (!ctx || !masterGain || !bgmGain || !sfxGain) return;
    const now = ctx.currentTime;
    masterGain.gain.setTargetAtTime(muted ? 0 : 1, now, 0.015);
    bgmGain.gain.setTargetAtTime(bgmVolume, now, 0.02);
    sfxGain.gain.setTargetAtTime(sfxVolume, now, 0.015);
  }

  function unbindAutoUnlock(): void {
    if (!unlockBound || typeof window === 'undefined' || !unlockHandler) return;
    window.removeEventListener('pointerdown', unlockHandler);
    window.removeEventListener('keydown', unlockHandler);
    unlockBound = false;
    unlockHandler = null;
  }

  function bindAutoUnlock(): void {
    if (unlockBound || typeof window === 'undefined') return;
    unlockHandler = () => {
      void unlock();
    };
    window.addEventListener('pointerdown', unlockHandler, { passive: true });
    window.addEventListener('keydown', unlockHandler, { passive: true });
    unlockBound = true;
  }

  async function unlock(): Promise<void> {
    const audioCtx = ensureContext();
    if (!audioCtx) return;
    if (audioCtx.state === 'suspended') {
      try {
        await audioCtx.resume();
      } catch {
        // Ignore browser autoplay rejection silently
      }
    }
    if (audioCtx.state === 'running') {
      unbindAutoUnlock();
      syncGains();
      if (activeTrack && bgmTimer === null) {
        startSequencer(activeTrack);
      }
    }
  }

  function reserveVoice(pool: 'bgm' | 'sfx'): (() => void) | null {
    if (pool === 'bgm') {
      if (bgmVoices >= MAX_BGM_VOICES) return null;
      bgmVoices += 1;
      let released = false;
      return () => {
        if (!released) {
          released = true;
          bgmVoices = Math.max(0, bgmVoices - 1);
        }
      };
    }
    if (sfxVoices >= MAX_SFX_VOICES) return null;
    sfxVoices += 1;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        sfxVoices = Math.max(0, sfxVoices - 1);
      }
    };
  }

  function routeWithPan(node: AudioNode, target: AudioNode, pan = 0): AudioNode | null {
    if (!ctx || Math.abs(pan) < 0.02 || typeof ctx.createStereoPanner !== 'function') {
      node.connect(target);
      return null;
    }
    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(Math.max(-1, Math.min(1, pan)), ctx.currentTime);
    node.connect(panner);
    panner.connect(target);
    return panner;
  }

  function disconnectSafe(node: AudioNode | null): void {
    if (!node) return;
    try {
      node.disconnect();
    } catch {
      // Already disconnected
    }
  }

  function playToneAt(
    startTime: number,
    freqStart: number,
    freqEnd: number,
    duration: number,
    type: OscillatorType,
    volume: number,
    target: AudioNode | null,
    pool: 'bgm' | 'sfx',
    pan = 0,
  ): void {
    if (!ctx || !target) return;
    const release = reserveVoice(pool);
    if (!release) return;
    let gain: GainNode | null = null;
    let panner: AudioNode | null = null;
    try {
      const osc = ctx.createOscillator();
      gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(20, freqStart), startTime);
      if (freqEnd !== freqStart) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), startTime + Math.max(0.01, duration));
      }
      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(Math.max(0.001, volume), startTime + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + Math.max(0.015, duration));
      osc.connect(gain);
      panner = routeWithPan(gain, target, pan);
      osc.onended = () => {
        disconnectSafe(gain);
        disconnectSafe(panner);
        release();
      };
      osc.start(startTime);
      osc.stop(startTime + duration + 0.025);
    } catch {
      disconnectSafe(gain);
      disconnectSafe(panner);
      release();
    }
  }

  /** Metallic FM clang synthesis (carrier + inharmonic modulator) for armor hits, shields & parries. */
  function playMetallicFm(
    startTime: number,
    carrierHz: number,
    modHz: number,
    modIndexHz: number,
    duration: number,
    volume: number,
    target: AudioNode | null,
    pan = 0,
  ): void {
    if (!ctx || !target) return;
    const release = reserveVoice('sfx');
    if (!release) return;
    let modGain: GainNode | null = null;
    let outGain: GainNode | null = null;
    let panner: AudioNode | null = null;
    try {
      const carrier = ctx.createOscillator();
      const mod = ctx.createOscillator();
      modGain = ctx.createGain();
      outGain = ctx.createGain();
      carrier.type = 'triangle';
      mod.type = 'square';
      carrier.frequency.setValueAtTime(Math.max(40, carrierHz), startTime);
      mod.frequency.setValueAtTime(Math.max(40, modHz), startTime);
      modGain.gain.setValueAtTime(modIndexHz, startTime);
      modGain.gain.exponentialRampToValueAtTime(1, startTime + duration);

      outGain.gain.setValueAtTime(0.0001, startTime);
      outGain.gain.linearRampToValueAtTime(Math.max(0.001, volume), startTime + 0.003);
      outGain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

      mod.connect(modGain);
      modGain.connect(carrier.frequency);
      carrier.connect(outGain);
      panner = routeWithPan(outGain, target, pan);

      carrier.onended = () => {
        disconnectSafe(modGain);
        disconnectSafe(outGain);
        disconnectSafe(panner);
        release();
      };
      mod.start(startTime);
      carrier.start(startTime);
      mod.stop(startTime + duration + 0.025);
      carrier.stop(startTime + duration + 0.025);
    } catch {
      disconnectSafe(modGain);
      disconnectSafe(outGain);
      disconnectSafe(panner);
      release();
    }
  }

  /** Dual-oscillator slightly detuned distorted power-chord layer for heavy industrial combat tracks. */
  function playDetunedPowerChordAt(
    startTime: number,
    rootMidi: number,
    duration: number,
    volume: number,
    target: AudioNode | null,
  ): void {
    if (!ctx || !target) return;
    const release = reserveVoice('bgm');
    if (!release) return;
    let filter: BiquadFilterNode | null = null;
    let outGain: GainNode | null = null;
    try {
      const rootHz = midiToHz(rootMidi + 12);
      const fifthHz = midiToHz(rootMidi + 19);
      const oscA = ctx.createOscillator();
      const oscB = ctx.createOscillator();
      oscA.type = 'sawtooth';
      oscB.type = 'sawtooth';
      oscA.frequency.setValueAtTime(rootHz, startTime);
      oscB.frequency.setValueAtTime(fifthHz, startTime);
      oscA.detune.setValueAtTime(-7, startTime);
      oscB.detune.setValueAtTime(7, startTime);

      filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1450, startTime);
      filter.frequency.exponentialRampToValueAtTime(620, startTime + duration);

      outGain = ctx.createGain();
      outGain.gain.setValueAtTime(0.0001, startTime);
      outGain.gain.linearRampToValueAtTime(volume, startTime + 0.009);
      outGain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

      oscA.connect(filter);
      oscB.connect(filter);
      filter.connect(outGain);
      outGain.connect(target);

      oscA.onended = () => {
        disconnectSafe(filter);
        disconnectSafe(outGain);
        release();
      };
      oscA.start(startTime);
      oscB.start(startTime);
      oscA.stop(startTime + duration + 0.03);
      oscB.stop(startTime + duration + 0.03);
    } catch {
      disconnectSafe(filter);
      disconnectSafe(outGain);
      release();
    }
  }

  function playNoiseAt(
    startTime: number,
    duration: number,
    volume: number,
    filterType: BiquadFilterType,
    freqStart: number,
    freqEnd: number,
    target: AudioNode | null,
    pool: 'bgm' | 'sfx',
    pan = 0,
    q = 1.2,
  ): void {
    if (!ctx || !noiseBuffer || !target) return;
    const release = reserveVoice(pool);
    if (!release) return;
    let filter: BiquadFilterNode | null = null;
    let gain: GainNode | null = null;
    let panner: AudioNode | null = null;
    try {
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer;
      filter = ctx.createBiquadFilter();
      filter.type = filterType;
      filter.frequency.setValueAtTime(Math.max(40, freqStart), startTime);
      filter.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), startTime + Math.max(0.015, duration));
      filter.Q.value = q;

      gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(Math.max(0.001, volume), startTime + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + Math.max(0.02, duration));

      src.connect(filter);
      filter.connect(gain);
      panner = routeWithPan(gain, target, pan);
      src.onended = () => {
        disconnectSafe(filter);
        disconnectSafe(gain);
        disconnectSafe(panner);
        release();
      };

      // Random start offset within noise buffer keeps rapid bursts organic & non-phasing
      const maxOffset = Math.max(0, noiseBuffer.duration - duration - 0.05);
      const offset = maxOffset > 0 ? Math.random() * maxOffset : 0;
      src.start(startTime, offset, duration + 0.03);
    } catch {
      disconnectSafe(filter);
      disconnectSafe(gain);
      disconnectSafe(panner);
      release();
    }
  }

  function playSfx(event: AudioEvent): void {
    const audioCtx = ensureContext();
    if (!audioCtx || audioCtx.state !== 'running' || muted || !sfxGain) return;

    const now = audioCtx.currentTime;
    const nowMs = now * 1000;
    const minGap =
      event.type === 'fire_mg' || event.type === 'melee_saw' || event.type === 'melee_flame'
        ? 45
        : event.type === 'hit_armor' || event.type === 'cryo_hit'
          ? 38
          : event.type === 'party_boing' || event.type === 'party_drop'
            ? 35
            : 25;
    const prev = lastEventTime.get(event.type) ?? -9999;
    if (nowMs - prev < minGap) return;
    lastEventTime.set(event.type, nowMs);

    const vol = Math.max(0.1, Math.min(1.5, event.volume ?? 1));
    const basePitch = Math.max(0.5, Math.min(2, event.pitch ?? 1));
    // Subtle ±5% pitch randomization for natural rapid-fire crunch
    const jitter =
      event.type === 'fire_mg' ||
      event.type === 'fire_shotgun' ||
      event.type === 'hit_armor' ||
      event.type === 'melee_saw' ||
      event.type === 'melee_flame' ||
      event.type === 'explosion_sm' ||
      event.type === 'explosion_lg'
        ? 0.95 + Math.random() * 0.1
        : 1;
    const pitch = basePitch * jitter;
    const pan = Math.max(-1, Math.min(1, event.pan ?? 0));
    const driveOut: AudioNode = sfxDrive ?? sfxGain;

    switch (event.type) {
      case 'fire_shell':
        playToneAt(now, 175 * pitch, 38 * pitch, 0.24, 'sawtooth', 0.28 * vol, driveOut, 'sfx', pan);
        playToneAt(now, 95 * pitch, 32, 0.28, 'sine', 0.34 * vol, sfxGain, 'sfx', pan);
        playNoiseAt(now, 0.25, 0.32 * vol, 'lowpass', 1500 * pitch, 170, sfxGain, 'sfx', pan);
        break;
      case 'fire_mg':
        playToneAt(now, 330 * pitch, 92 * pitch, 0.075, 'square', 0.14 * vol, driveOut, 'sfx', pan);
        playNoiseAt(now, 0.06, 0.24 * vol, 'bandpass', 2300 * pitch, 620, sfxGain, 'sfx', pan);
        break;
      case 'fire_rail':
        playToneAt(now, 1240 * pitch, 130 * pitch, 0.26, 'sawtooth', 0.22 * vol, driveOut, 'sfx', pan);
        playToneAt(now, 480 * pitch, 64, 0.3, 'triangle', 0.28 * vol, sfxGain, 'sfx', pan);
        playMetallicFm(now, 680 * pitch, 1140 * pitch, 540, 0.18, 0.16 * vol, sfxGain, pan);
        playNoiseAt(now, 0.19, 0.25 * vol, 'highpass', 2600, 620, sfxGain, 'sfx', pan);
        break;
      case 'fire_mortar':
        playToneAt(now, 138 * pitch, 46, 0.3, 'triangle', 0.42 * vol, sfxGain, 'sfx', pan);
        playNoiseAt(now, 0.24, 0.3 * vol, 'lowpass', 760 * pitch, 110, sfxGain, 'sfx', pan);
        break;
      case 'fire_plasma':
        playToneAt(now, 880 * pitch, 200 * pitch, 0.19, 'sine', 0.26 * vol, sfxGain, 'sfx', pan);
        playToneAt(now, 440 * pitch, 125 * pitch, 0.17, 'sawtooth', 0.13 * vol, driveOut, 'sfx', pan);
        break;
      case 'fire_shotgun':
        playToneAt(now, 150 * pitch, 34, 0.24, 'sine', 0.42 * vol, sfxGain, 'sfx', pan);
        playToneAt(now, 210 * pitch, 48, 0.18, 'sawtooth', 0.24 * vol, driveOut, 'sfx', pan);
        playNoiseAt(now, 0.22, 0.42 * vol, 'bandpass', 1480 * pitch, 220, sfxGain, 'sfx', pan, 0.9);
        playNoiseAt(now + 0.02, 0.14, 0.22 * vol, 'highpass', 2400 * pitch, 720, sfxGain, 'sfx', pan);
        break;
      case 'fire_missile':
        playToneAt(now, 260 * pitch, 540 * pitch, 0.18, 'triangle', 0.22 * vol, sfxGain, 'sfx', pan);
        playNoiseAt(now, 0.34, 0.3 * vol, 'bandpass', 880 * pitch, 2400 * pitch, sfxGain, 'sfx', pan, 1.3);
        break;
      case 'melee_saw':
        playToneAt(now, 125 * pitch, 162 * pitch, 0.11, 'sawtooth', 0.15 * vol, driveOut, 'sfx', pan);
        playNoiseAt(now, 0.09, 0.14 * vol, 'bandpass', 1950 * pitch, 2900 * pitch, sfxGain, 'sfx', pan, 2.0);
        break;
      case 'melee_flip':
        playToneAt(now, 110 * pitch, 355 * pitch, 0.19, 'triangle', 0.36 * vol, sfxGain, 'sfx', pan);
        playNoiseAt(now, 0.14, 0.2 * vol, 'bandpass', 920 * pitch, 2300 * pitch, sfxGain, 'sfx', pan);
        break;
      case 'melee_drill':
        playToneAt(now, 98 * pitch, 210 * pitch, 0.19, 'sawtooth', 0.2 * vol, driveOut, 'sfx', pan);
        playMetallicFm(now, 240 * pitch, 520 * pitch, 260, 0.16, 0.16 * vol, sfxGain, pan);
        playNoiseAt(now, 0.15, 0.18 * vol, 'bandpass', 1250 * pitch, 480, sfxGain, 'sfx', pan);
        break;
      case 'melee_flame':
        playNoiseAt(now, 0.18, 0.22 * vol, 'bandpass', 640 * pitch, 180 * pitch, sfxGain, 'sfx', pan, 0.9);
        break;
      case 'melee_hook':
        playToneAt(now, 580 * pitch, 1020 * pitch, 0.11, 'square', 0.16 * vol, sfxGain, 'sfx', pan);
        playMetallicFm(now, 320 * pitch, 640 * pitch, 220, 0.15, 0.14 * vol, sfxGain, pan);
        break;
      case 'melee_emp':
        playToneAt(now, 460 * pitch, 54, 0.34, 'sine', 0.36 * vol, sfxGain, 'sfx', pan);
        playToneAt(now, 920 * pitch, 140 * pitch, 0.26, 'sawtooth', 0.18 * vol, driveOut, 'sfx', pan);
        playMetallicFm(now, 640 * pitch, 1290 * pitch, 720, 0.24, 0.2 * vol, sfxGain, pan);
        playNoiseAt(now, 0.22, 0.24 * vol, 'highpass', 3200, 680, sfxGain, 'sfx', pan);
        break;
      case 'turret_deploy':
        playToneAt(now, 140 * pitch, 52, 0.14, 'triangle', 0.28 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.05, 420 * pitch, 580 * pitch, 0.07, 'square', 0.14 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.11, 640 * pitch, 880 * pitch, 0.08, 'square', 0.14 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.17, 880 * pitch, 1120 * pitch, 0.12, 'square', 0.16 * vol, sfxGain, 'sfx', pan);
        break;
      case 'dash_boost':
        playToneAt(now, 180 * pitch, 460 * pitch, 0.16, 'triangle', 0.22 * vol, sfxGain, 'sfx', pan);
        playNoiseAt(now, 0.22, 0.3 * vol, 'bandpass', 720 * pitch, 2600 * pitch, sfxGain, 'sfx', pan, 1.0);
        break;
      case 'overdrive_activate':
        playToneAt(now, 110 * pitch, 48, 0.42, 'sine', 0.44 * vol, sfxGain, 'sfx', pan);
        [293, 440, 587, 880].forEach((hz, idx) => {
          playToneAt(now + idx * 0.045, hz * pitch, hz * pitch * 1.04, 0.44 - idx * 0.05, 'sawtooth', 0.14 * vol, driveOut, 'sfx', pan);
        });
        playMetallicFm(now + 0.06, 880 * pitch, 1760 * pitch, 480, 0.32, 0.18 * vol, sfxGain, pan);
        playNoiseAt(now, 0.36, 0.26 * vol, 'bandpass', 900, 3400, sfxGain, 'sfx', pan);
        break;
      case 'chip_pick':
        [587, 784, 1046].forEach((hz, idx) => {
          playToneAt(now + idx * 0.055, hz * pitch, hz * pitch * 1.02, 0.14, 'triangle', 0.18 * vol, sfxGain, 'sfx', pan);
        });
        break;
      case 'combo_up':
        playToneAt(now, 520 * pitch, 780 * pitch, 0.1, 'square', 0.14 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.05, 780 * pitch, 1040 * pitch, 0.13, 'triangle', 0.16 * vol, sfxGain, 'sfx', pan);
        break;
      case 'sniper_lock':
        playToneAt(now, 1320 * pitch, 1780 * pitch, 0.09, 'sine', 0.16 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.07, 1780 * pitch, 2120 * pitch, 0.09, 'square', 0.09 * vol, sfxGain, 'sfx', pan);
        break;
      case 'cryo_hit':
        playMetallicFm(now, 1420 * pitch, 2480 * pitch, 620, 0.18, 0.2 * vol, sfxGain, pan);
        playNoiseAt(now, 0.16, 0.18 * vol, 'highpass', 3600 * pitch, 1400, sfxGain, 'sfx', pan);
        break;
      case 'achievement_unlock':
        [523, 659, 784, 1046, 1318].forEach((hz, idx) => {
          playToneAt(now + idx * 0.085, hz * pitch, hz * pitch, idx === 4 ? 0.42 : 0.14, idx >= 3 ? 'sawtooth' : 'square', 0.16 * vol, sfxGain, 'sfx', pan);
        });
        break;
      case 'level_up':
        [440, 554, 659, 880, 1108].forEach((hz, idx) => {
          playToneAt(now + idx * 0.07, hz * pitch, hz * pitch * 1.01, idx === 4 ? 0.4 : 0.13, 'triangle', 0.22 * vol, sfxGain, 'sfx', pan);
        });
        break;
      case 'hit_armor':
        playMetallicFm(now, 430 * pitch, 910 * pitch, 380, 0.095, 0.2 * vol, sfxGain, pan);
        playNoiseAt(now, 0.06, 0.15 * vol, 'bandpass', 1800 * pitch, 700, sfxGain, 'sfx', pan);
        break;
      case 'hit_crit':
        playMetallicFm(now, 780 * pitch, 1490 * pitch, 640, 0.16, 0.26 * vol, sfxGain, pan);
        playToneAt(now, 1140 * pitch, 520 * pitch, 0.12, 'square', 0.14 * vol, driveOut, 'sfx', pan);
        break;
      case 'explosion_sm':
        playToneAt(now, 145 * pitch, 28, 0.32, 'sine', 0.38 * vol, sfxGain, 'sfx', pan);
        playToneAt(now, 110 * pitch, 34, 0.26, 'sawtooth', 0.2 * vol, driveOut, 'sfx', pan);
        playNoiseAt(now, 0.34, 0.36 * vol, 'lowpass', 1750 * pitch, 130, sfxGain, 'sfx', pan);
        break;
      case 'explosion_lg':
        // Layered arcade chain-blast: sub-bass punch + overdriven roar + delayed shrapnel crackle tail
        playToneAt(now, 96 * pitch, 22, 0.72, 'sine', 0.48 * vol, sfxGain, 'sfx', pan);
        playToneAt(now, 136 * pitch, 26, 0.56, 'sawtooth', 0.26 * vol, driveOut, 'sfx', pan);
        playNoiseAt(now, 0.66, 0.46 * vol, 'lowpass', 2350 * pitch, 92, sfxGain, 'sfx', pan);
        playNoiseAt(now + 0.085, 0.38, 0.24 * vol, 'bandpass', 1650 * pitch, 320, sfxGain, 'sfx', pan, 1.4);
        break;
      case 'shield_up':
        playToneAt(now, 320 * pitch, 780 * pitch, 0.16, 'sine', 0.22 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.04, 480 * pitch, 1080 * pitch, 0.18, 'triangle', 0.14 * vol, sfxGain, 'sfx', pan);
        break;
      case 'shield_hit':
        playMetallicFm(now, 980 * pitch, 1980 * pitch, 720, 0.18, 0.24 * vol, sfxGain, pan);
        playNoiseAt(now, 0.08, 0.16 * vol, 'highpass', 2400 * pitch, 1200, sfxGain, 'sfx', pan);
        break;
      case 'shield_break':
        playMetallicFm(now, 880 * pitch, 1730 * pitch, 920, 0.34, 0.26 * vol, sfxGain, pan);
        playToneAt(now, 520 * pitch, 92, 0.36, 'sawtooth', 0.24 * vol, driveOut, 'sfx', pan);
        playNoiseAt(now, 0.32, 0.36 * vol, 'highpass', 2800 * pitch, 340, sfxGain, 'sfx', pan);
        break;
      case 'pickup':
        playToneAt(now, 523 * pitch, 659 * pitch, 0.08, 'square', 0.15 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.06, 659 * pitch, 880 * pitch, 0.12, 'square', 0.18 * vol, sfxGain, 'sfx', pan);
        break;
      case 'crate_break':
        playNoiseAt(now, 0.2, 0.28 * vol, 'bandpass', 1150 * pitch, 240, sfxGain, 'sfx', pan, 1.1);
        playNoiseAt(now + 0.04, 0.14, 0.18 * vol, 'highpass', 1800 * pitch, 680, sfxGain, 'sfx', pan);
        playToneAt(now, 180 * pitch, 56, 0.16, 'triangle', 0.24 * vol, sfxGain, 'sfx', pan);
        break;
      case 'jump':
        if (basePitch >= 1.2) {
          // Hydraulic pneumatic jump pad launch (high-pressure steam hiss + dual rising piston chirp)
          playToneAt(now, 210 * pitch, 680 * pitch, 0.18, 'triangle', 0.24 * vol, sfxGain, 'sfx', pan);
          playToneAt(now + 0.02, 320 * pitch, 880 * pitch, 0.14, 'square', 0.09 * vol, sfxGain, 'sfx', pan);
          playNoiseAt(now, 0.24, 0.26 * vol, 'bandpass', 1400 * pitch, 3200 * pitch, sfxGain, 'sfx', pan, 1.2);
        } else {
          playToneAt(now, 180 * pitch, 420 * pitch, 0.12, 'triangle', 0.18 * vol, sfxGain, 'sfx', pan);
        }
        break;
      case 'land':
        playToneAt(now, 112 * pitch, 38, 0.12, 'sine', 0.24 * vol, sfxGain, 'sfx', pan);
        playNoiseAt(now, 0.08, 0.14 * vol, 'lowpass', 520 * pitch, 110, sfxGain, 'sfx', pan);
        break;
      case 'flip':
        playToneAt(now, 190 * pitch, 580 * pitch, 0.2, 'sawtooth', 0.22 * vol, driveOut, 'sfx', pan);
        break;
      case 'door_open':
        playToneAt(now, 110 * pitch, 68, 0.44, 'sawtooth', 0.2 * vol, driveOut, 'sfx', pan);
        playMetallicFm(now + 0.1, 420 * pitch, 630 * pitch, 240, 0.22, 0.16 * vol, sfxGain, pan);
        playNoiseAt(now, 0.4, 0.24 * vol, 'bandpass', 420 * pitch, 1450 * pitch, sfxGain, 'sfx', pan);
        break;
      case 'boss_warning':
        for (let i = 0; i < 3; i++) {
          playToneAt(now + i * 0.26, 540 * pitch, 290 * pitch, 0.22, 'sawtooth', 0.22 * vol, driveOut, 'sfx', pan);
        }
        break;
      case 'zone_clear':
        playToneAt(now, 392 * pitch, 392 * pitch, 0.1, 'square', 0.16 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.09, 523 * pitch, 523 * pitch, 0.1, 'square', 0.16 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.18, 659 * pitch, 659 * pitch, 0.24, 'square', 0.2 * vol, sfxGain, 'sfx', pan);
        break;
      case 'countdown_tick':
        playToneAt(now, 520 * pitch, 440 * pitch, 0.09, 'square', 0.18 * vol, sfxGain, 'sfx', pan);
        break;
      case 'countdown_go':
        playToneAt(now, 660 * pitch, 880 * pitch, 0.22, 'sawtooth', 0.22 * vol, driveOut, 'sfx', pan);
        playToneAt(now + 0.04, 880 * pitch, 1175 * pitch, 0.26, 'square', 0.18 * vol, sfxGain, 'sfx', pan);
        break;
      case 'sudden_death':
        playToneAt(now, 220 * pitch, 105 * pitch, 0.36, 'sawtooth', 0.26 * vol, driveOut, 'sfx', pan);
        playMetallicFm(now + 0.08, 880 * pitch, 610 * pitch, 420, 0.24, 0.2 * vol, sfxGain, pan);
        break;
      case 'victory':
        [523, 659, 784, 1046].forEach((hz, idx) => {
          playToneAt(now + idx * 0.11, hz * pitch, hz * pitch, idx === 3 ? 0.44 : 0.12, 'square', 0.18 * vol, sfxGain, 'sfx', pan);
        });
        break;
      case 'defeat':
        [392, 349, 311, 261].forEach((hz, idx) => {
          playToneAt(now + idx * 0.15, hz * pitch, hz * pitch * 0.96, idx === 3 ? 0.46 : 0.18, 'triangle', 0.24 * vol, sfxGain, 'sfx', pan);
        });
        break;
      case 'draw':
        playToneAt(now, 440 * pitch, 440 * pitch, 0.2, 'triangle', 0.2 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.18, 392 * pitch, 392 * pitch, 0.28, 'triangle', 0.2 * vol, sfxGain, 'sfx', pan);
        break;
      case 'ui_click':
        playToneAt(now, 620 * pitch, 480 * pitch, 0.045, 'square', 0.12 * vol, sfxGain, 'sfx', pan);
        break;
      case 'ui_equip':
        playToneAt(now, 320 * pitch, 560 * pitch, 0.09, 'triangle', 0.16 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.04, 720 * pitch, 920 * pitch, 0.07, 'square', 0.1 * vol, sfxGain, 'sfx', pan);
        break;
      case 'ui_unlock':
        playToneAt(now, 523 * pitch, 523 * pitch, 0.09, 'square', 0.16 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.08, 659 * pitch, 659 * pitch, 0.09, 'square', 0.16 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.16, 1046 * pitch, 1046 * pitch, 0.24, 'square', 0.18 * vol, sfxGain, 'sfx', pan);
        break;
      case 'party_drop':
        // Cheerful whistling descend pop
        playToneAt(now, 980 * pitch, 420 * pitch, 0.16, 'sine', 0.2 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.14, 340 * pitch, 680 * pitch, 0.075, 'triangle', 0.22 * vol, sfxGain, 'sfx', pan);
        playNoiseAt(now + 0.14, 0.06, 0.12 * vol, 'bandpass', 1600 * pitch, 2800 * pitch, sfxGain, 'sfx', pan);
        break;
      case 'party_boing':
        // Bouncy upward pitch-bent triangle spring boing
        playToneAt(now, 165 * pitch, 540 * pitch, 0.11, 'triangle', 0.3 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.095, 520 * pitch, 280 * pitch, 0.09, 'triangle', 0.22 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.175, 290 * pitch, 460 * pitch, 0.11, 'sine', 0.18 * vol, sfxGain, 'sfx', pan);
        break;
      case 'party_slip':
        // Comical two-part slide whistle sweep (up then fast down!)
        playToneAt(now, 520 * pitch, 1380 * pitch, 0.12, 'sine', 0.24 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.12, 1380 * pitch, 230 * pitch, 0.24, 'sine', 0.26 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.12, 690 * pitch, 180 * pitch, 0.2, 'triangle', 0.1 * vol, sfxGain, 'sfx', pan);
        break;
      case 'party_anvil':
        // Heavy metallic low gong + comic clank impact
        playToneAt(now, 128 * pitch, 34, 0.38, 'sine', 0.42 * vol, sfxGain, 'sfx', pan);
        playMetallicFm(now, 290 * pitch, 645 * pitch, 720, 0.46, 0.32 * vol, sfxGain, pan);
        playMetallicFm(now + 0.02, 740 * pitch, 1185 * pitch, 420, 0.28, 0.22 * vol, sfxGain, pan);
        playNoiseAt(now, 0.18, 0.3 * vol, 'bandpass', 1200 * pitch, 220, sfxGain, 'sfx', pan, 1.3);
        break;
      case 'party_jackpot':
        // Bright arcade C-major rising arpeggio chime!
        [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((hz, idx) => {
          const t = now + idx * 0.055;
          const isPeak = idx === 4;
          playToneAt(t, hz * pitch, hz * pitch * 1.01, isPeak ? 0.34 : 0.14, isPeak ? 'triangle' : 'square', isPeak ? 0.22 * vol : 0.14 * vol, sfxGain, 'sfx', pan);
          playToneAt(t, hz * 2 * pitch, hz * 2 * pitch, isPeak ? 0.24 : 0.08, 'sine', 0.065 * vol, sfxGain, 'sfx', pan);
        });
        break;
      case 'party_swap':
        // Snappy sci-fi warp shimmer blip
        playToneAt(now, 380 * pitch, 1240 * pitch, 0.11, 'sine', 0.24 * vol, sfxGain, 'sfx', pan);
        playToneAt(now + 0.04, 1120 * pitch, 540 * pitch, 0.14, 'triangle', 0.2 * vol, sfxGain, 'sfx', pan);
        playMetallicFm(now + 0.02, 680 * pitch, 1360 * pitch, 360, 0.16, 0.14 * vol, sfxGain, pan);
        break;
    }
  }

  function stopSequencer(): void {
    if (bgmTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(bgmTimer);
    }
    bgmTimer = null;
  }

  function scheduleBgmStep(pattern: TrackPattern, stepIndex: number, when: number, stepSec: number): void {
    if (!ctx || !bgmGain || muted) return;
    const hasBarB = pattern.bassB.length > 0 && pattern.leadB.length > 0;
    const totalSteps = hasBarB ? 32 : 16;
    const wrapped = stepIndex % totalSteps;
    const isBarB = wrapped >= 16;
    const idx = wrapped % 16;

    const bassArr = isBarB ? pattern.bassB : pattern.bassA;
    const leadArr = isBarB ? pattern.leadB : pattern.leadA;
    const bassNote = bassArr[idx] ?? 0;
    const leadNote = leadArr[idx] ?? 0;

    if (bassNote > 0) {
      const bassTarget: AudioNode = pattern.driveBass && bgmDrive ? bgmDrive : bgmGain;
      playToneAt(
        when,
        midiToHz(bassNote),
        midiToHz(bassNote) * 0.992,
        stepSec * (pattern.drumStyle === 'calm' ? 1.15 : 0.84),
        pattern.waveBass,
        pattern.driveBass ? 0.11 : 0.16,
        bassTarget,
        'bgm',
      );
      // Heavy industrial dual-oscillator detuned distorted rhythm power-chord layer
      const chordHit =
        pattern.powerChords &&
        bgmDrive &&
        (pattern.drumStyle === 'boss'
          ? idx % 4 === 0 || idx === 14
          : idx % 4 === 0 || (isBarB && idx === 10));
      if (chordHit) {
        playDetunedPowerChordAt(
          when,
          bassNote,
          stepSec * (pattern.drumStyle === 'boss' ? 1.35 : 1.7),
          pattern.drumStyle === 'boss' ? 0.055 : 0.048,
          bgmDrive,
        );
      }
    }

    // Play FULL melody on ALL tracks including 'calm' (fixed odd-beat swallowing bug!)
    if (leadNote > 0) {
      const isCalm = pattern.drumStyle === 'calm';
      playToneAt(
        when,
        midiToHz(leadNote),
        midiToHz(leadNote),
        stepSec * (isCalm ? 1.05 : 0.74),
        pattern.waveLead,
        isCalm ? 0.088 : 0.095,
        bgmGain,
        'bgm',
      );
      // Subtle fifth harmony accent on Boss bar-B climax downbeats
      if (isBarB && pattern.drumStyle === 'boss' && idx % 4 === 0) {
        playToneAt(when, midiToHz(leadNote + 7), midiToHz(leadNote + 7), stepSec * 0.55, 'triangle', 0.048, bgmGain, 'bgm');
      }
    }

    // Procedural arcade heavy-metal drum kit (punchier layered kick & snare)
    const isKick =
      pattern.drumStyle === 'boss'
        ? idx % 4 === 0 || idx === 14 || (isBarB && idx === 10)
        : pattern.drumStyle === 'heavy'
          ? idx % 4 === 0 || idx === 10 || (isBarB && idx === 14)
          : pattern.drumStyle === 'calm'
            ? idx === 0 || idx === 8
            : idx % 4 === 0;
    const isSnare =
      pattern.drumStyle === 'calm'
        ? idx === 4 || idx === 12
        : idx % 8 === 4 || (isBarB && pattern.drumStyle === 'boss' && idx === 15);
    const isHat =
      pattern.drumStyle === 'boss' || pattern.drumStyle === 'heavy'
        ? idx % 2 === 1 || (isBarB && idx === 14)
        : pattern.drumStyle === 'calm'
          ? idx % 4 === 2
          : idx % 2 === 1 && (idx % 4 === 2 || pattern.drumStyle === 'rock');

    if (isKick) {
      const isCalm = pattern.drumStyle === 'calm';
      playToneAt(when, isCalm ? 124 : 148, 34, isCalm ? 0.115 : 0.13, 'sine', isCalm ? 0.17 : 0.28, bgmGain, 'bgm');
      if (!isCalm) {
        // Tight beater transient click for punchy arcade kick cut-through
        playNoiseAt(when, 0.018, 0.06, 'bandpass', 2200, 900, bgmGain, 'bgm', 0, 1.8);
      }
    }
    if (isSnare) {
      const isCalm = pattern.drumStyle === 'calm';
      playNoiseAt(when, 0.1, isCalm ? 0.075 : 0.135, 'bandpass', 1850, 500, bgmGain, 'bgm');
      if (!isCalm) {
        playToneAt(when, 210, 118, 0.06, 'triangle', 0.095, bgmGain, 'bgm');
        playNoiseAt(when, 0.065, 0.068, 'highpass', 3600, 1800, bgmGain, 'bgm');
      }
    }
    if (isHat) {
      const openHat = (pattern.drumStyle === 'heavy' || pattern.drumStyle === 'boss') && idx === 14;
      playNoiseAt(
        when,
        openHat ? 0.095 : 0.03,
        pattern.drumStyle === 'calm' ? 0.035 : openHat ? 0.062 : 0.055,
        'highpass',
        openHat ? 4800 : 5400,
        openHat ? 3200 : 3800,
        bgmGain,
        'bgm',
      );
    }
  }

  function startSequencer(track: BgmTrackId): void {
    stopSequencer();
    if (typeof window === 'undefined' || !ctx || ctx.state !== 'running') return;
    const pattern = TRACK_PATTERNS[track];
    const stepSec = Math.max(0.085, (60 / pattern.bpm) / 2);
    const totalOneShotSteps = pattern.oneShot ? pattern.leadA.length : 0;
    bgmStep = 0;
    nextNoteTime = ctx.currentTime + 0.03;

    // 25ms lookahead scheduler locked tightly to Web Audio currentTime clock
    bgmTimer = window.setInterval(() => {
      if (!ctx || ctx.state !== 'running' || !activeTrack) {
        stopSequencer();
        return;
      }
      // Recover gracefully if tab was backgrounded
      if (nextNoteTime < ctx.currentTime - 0.15) {
        nextNoteTime = ctx.currentTime + 0.02;
      }
      while (nextNoteTime < ctx.currentTime + SCHEDULE_AHEAD_SEC) {
        if (pattern.oneShot && bgmStep >= totalOneShotSteps) {
          stopSequencer();
          activeTrack = null;
          return;
        }
        scheduleBgmStep(pattern, bgmStep, nextNoteTime, stepSec);
        bgmStep += 1;
        nextNoteTime += stepSec;
      }
    }, LOOKAHEAD_INTERVAL_MS);
  }

  bindAutoUnlock();

  return {
    unlock,

    play(event: AudioEvent): void {
      playSfx(event);
    },

    playBatch(events: AudioEvent[]): void {
      for (let i = 0; i < events.length; i++) {
        playSfx(events[i]!);
      }
    },

    playBgm(track: BgmTrackId): void {
      const sameRunning = activeTrack === track && bgmTimer !== null;
      if (sameRunning) return;
      stopSequencer();
      activeTrack = track;
      const audioCtx = ensureContext();
      if (audioCtx && audioCtx.state === 'running') {
        startSequencer(track);
      }
    },

    stopBgm(): void {
      activeTrack = null;
      stopSequencer();
    },

    setMuted(next: boolean): void {
      muted = next;
      syncGains();
    },

    isMuted(): boolean {
      return muted;
    },

    toggleMute(): boolean {
      muted = !muted;
      syncGains();
      return muted;
    },

    setVolumes(nextBgm: number, nextSfx: number): void {
      bgmVolume = Math.max(0, Math.min(1, nextBgm));
      sfxVolume = Math.max(0, Math.min(1, nextSfx));
      syncGains();
    },

    dispose(): void {
      stopSequencer();
      unbindAutoUnlock();
      activeTrack = null;
      if (ctx) {
        try {
          void ctx.close();
        } catch {
          // Ignore close error
        }
        ctx = null;
      }
      masterGain = null;
      compressor = null;
      bgmGain = null;
      bgmDrive = null;
      sfxGain = null;
      sfxDrive = null;
      noiseBuffer = null;
      bgmVoices = 0;
      sfxVoices = 0;
      lastEventTime.clear();
    },
  };
}
