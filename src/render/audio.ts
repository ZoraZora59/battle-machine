import type { AudioControllerLike, AudioEvent, AudioEventType, BgmTrackId } from '@shared/index';

interface TrackPattern {
  bpm: number;
  bass: number[];
  lead: number[];
  waveBass: OscillatorType;
  waveLead: OscillatorType;
  drumStyle: 'march' | 'rock' | 'heavy' | 'boss' | 'calm';
}

// MIDI note -> frequency
function midiToHz(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

const TRACK_PATTERNS: Record<BgmTrackId, TrackPattern> = {
  title: {
    bpm: 126,
    bass: [38, 0, 38, 41, 43, 0, 41, 38, 36, 0, 36, 38, 41, 43, 45, 0],
    lead: [62, 0, 65, 67, 69, 0, 67, 65, 62, 0, 60, 62, 65, 0, 64, 0],
    waveBass: 'sawtooth',
    waveLead: 'square',
    drumStyle: 'rock',
  },
  garage: {
    bpm: 102,
    bass: [40, 0, 0, 40, 43, 0, 45, 0, 38, 0, 0, 38, 40, 0, 43, 0],
    lead: [64, 0, 67, 0, 69, 67, 64, 0, 62, 0, 64, 67, 64, 0, 0, 0],
    waveBass: 'triangle',
    waveLead: 'triangle',
    drumStyle: 'calm',
  },
  ruins: {
    bpm: 132,
    bass: [40, 40, 43, 40, 45, 40, 43, 40, 38, 38, 41, 38, 43, 41, 40, 38],
    lead: [64, 0, 67, 69, 71, 69, 67, 0, 62, 0, 65, 69, 67, 0, 64, 0],
    waveBass: 'sawtooth',
    waveLead: 'square',
    drumStyle: 'march',
  },
  foundry: {
    bpm: 138,
    bass: [36, 36, 36, 39, 41, 41, 39, 36, 34, 34, 36, 39, 41, 43, 41, 39],
    lead: [60, 63, 60, 67, 65, 0, 63, 60, 58, 0, 60, 63, 67, 65, 63, 62],
    waveBass: 'sawtooth',
    waveLead: 'sawtooth',
    drumStyle: 'heavy',
  },
  fortress: {
    bpm: 142,
    bass: [42, 42, 45, 42, 47, 45, 42, 40, 39, 39, 42, 45, 47, 49, 47, 45],
    lead: [66, 0, 69, 71, 73, 71, 69, 66, 64, 0, 66, 69, 73, 0, 71, 0],
    waveBass: 'square',
    waveLead: 'sawtooth',
    drumStyle: 'heavy',
  },
  boss: {
    bpm: 154,
    bass: [35, 35, 38, 35, 40, 35, 41, 40, 35, 35, 38, 41, 42, 41, 40, 38],
    lead: [67, 66, 64, 67, 70, 69, 67, 64, 66, 64, 62, 66, 71, 69, 67, 66],
    waveBass: 'sawtooth',
    waveLead: 'sawtooth',
    drumStyle: 'boss',
  },
  pvp: {
    bpm: 146,
    bass: [45, 0, 45, 48, 50, 0, 48, 45, 43, 0, 43, 45, 48, 50, 52, 0],
    lead: [69, 72, 69, 0, 74, 72, 69, 67, 69, 0, 72, 76, 74, 72, 69, 0],
    waveBass: 'square',
    waveLead: 'square',
    drumStyle: 'rock',
  },
  victory: {
    bpm: 128,
    bass: [48, 0, 52, 0, 55, 0, 52, 0, 53, 0, 57, 0, 55, 0, 52, 0],
    lead: [60, 64, 67, 72, 71, 72, 74, 0, 72, 0, 67, 72, 76, 0, 0, 0],
    waveBass: 'triangle',
    waveLead: 'square',
    drumStyle: 'calm',
  },
  defeat: {
    bpm: 82,
    bass: [45, 0, 44, 0, 43, 0, 41, 0, 40, 0, 0, 0, 38, 0, 0, 0],
    lead: [64, 0, 63, 0, 62, 0, 60, 0, 57, 0, 0, 0, 0, 0, 0, 0],
    waveBass: 'triangle',
    waveLead: 'triangle',
    drumStyle: 'calm',
  },
};

export function createAudioController(): AudioControllerLike {
  let ctx: AudioContext | null = null;
  let noiseBuffer: AudioBuffer | null = null;
  let muted = false;
  let bgmVolume = 0.28;
  let sfxVolume = 0.65;

  let masterGain: GainNode | null = null;
  let bgmGain: GainNode | null = null;
  let sfxGain: GainNode | null = null;

  let activeTrack: BgmTrackId | null = null;
  let bgmTimer: number | null = null;
  let bgmStep = 0;
  let activeVoices = 0;
  const MAX_VOICES = 20;
  const lastEventTime = new Map<AudioEventType, number>();

  const hasAudioApi = (): boolean =>
    typeof window !== 'undefined' &&
    Boolean(
      window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext,
    );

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
        bgmGain.connect(masterGain);
        sfxGain.connect(masterGain);
        masterGain.connect(ctx.destination);
        syncGains();
        noiseBuffer = buildNoiseBuffer(ctx);
      } catch {
        ctx = null;
        return null;
      }
    }
    return ctx;
  }

  function buildNoiseBuffer(audioCtx: AudioContext): AudioBuffer {
    const length = audioCtx.sampleRate;
    const buffer = audioCtx.createBuffer(1, length, audioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  function syncGains(): void {
    if (!ctx || !masterGain || !bgmGain || !sfxGain) return;
    const now = ctx.currentTime;
    masterGain.gain.setTargetAtTime(muted ? 0 : 1, now, 0.015);
    bgmGain.gain.setTargetAtTime(bgmVolume, now, 0.02);
    sfxGain.gain.setTargetAtTime(sfxVolume, now, 0.015);
  }

  function bindAutoUnlock(): void {
    if (typeof window === 'undefined') return;
    const handler = () => {
      void unlock();
    };
    window.addEventListener('pointerdown', handler, { once: true, passive: true });
    window.addEventListener('keydown', handler, { once: true, passive: true });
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
    syncGains();
    if (activeTrack && bgmTimer === null) {
      startSequencer(activeTrack);
    }
  }

  function trackVoice(durationSec: number): boolean {
    if (activeVoices >= MAX_VOICES) return false;
    activeVoices += 1;
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        activeVoices = Math.max(0, activeVoices - 1);
      }, Math.ceil(durationSec * 1000) + 20);
    } else {
      activeVoices = Math.max(0, activeVoices - 1);
    }
    return true;
  }

  function playTone(
    freqStart: number,
    freqEnd: number,
    duration: number,
    type: OscillatorType,
    volume: number,
    target: GainNode | null,
    delay = 0,
  ): void {
    if (!ctx || !target || !trackVoice(duration + delay)) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freqStart), now);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + duration);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(Math.max(0.001, volume), now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(target);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  function playNoise(
    duration: number,
    volume: number,
    filterType: BiquadFilterType,
    freqStart: number,
    freqEnd: number,
    target: GainNode | null,
    delay = 0,
  ): void {
    if (!ctx || !noiseBuffer || !target || !trackVoice(duration + delay)) return;
    const now = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(Math.max(40, freqStart), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + duration);
    filter.Q.value = 1.2;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(Math.max(0.001, volume), now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(target);
    src.start(now);
    src.stop(now + duration + 0.03);
  }

  function playSfx(event: AudioEvent): void {
    const audioCtx = ensureContext();
    if (!audioCtx || audioCtx.state !== 'running' || muted || !sfxGain) return;

    const nowMs = audioCtx.currentTime * 1000;
    const minGap =
      event.type === 'fire_mg' || event.type === 'melee_saw' || event.type === 'melee_flame'
        ? 45
        : event.type === 'hit_armor'
          ? 38
          : 25;
    const prev = lastEventTime.get(event.type) ?? -9999;
    if (nowMs - prev < minGap) return;
    lastEventTime.set(event.type, nowMs);

    const vol = Math.max(0.1, Math.min(1.5, event.volume ?? 1));
    const pitch = Math.max(0.5, Math.min(2, event.pitch ?? 1));

    switch (event.type) {
      case 'fire_shell':
        playTone(170 * pitch, 46, 0.22, 'sawtooth', 0.36 * vol, sfxGain);
        playNoise(0.24, 0.32 * vol, 'lowpass', 1400, 180, sfxGain);
        break;
      case 'fire_mg':
        playTone(320 * pitch, 95, 0.075, 'square', 0.16 * vol, sfxGain);
        playNoise(0.06, 0.22 * vol, 'bandpass', 2200, 650, sfxGain);
        break;
      case 'fire_rail':
        playTone(1180 * pitch, 140, 0.24, 'sawtooth', 0.26 * vol, sfxGain);
        playTone(460 * pitch, 70, 0.28, 'triangle', 0.28 * vol, sfxGain);
        playNoise(0.18, 0.24 * vol, 'highpass', 2600, 600, sfxGain);
        break;
      case 'fire_mortar':
        playTone(135 * pitch, 52, 0.28, 'triangle', 0.4 * vol, sfxGain);
        playNoise(0.22, 0.28 * vol, 'lowpass', 720, 120, sfxGain);
        break;
      case 'fire_plasma':
        playTone(840 * pitch, 210, 0.18, 'sine', 0.25 * vol, sfxGain);
        playTone(420 * pitch, 130, 0.16, 'sawtooth', 0.14 * vol, sfxGain);
        break;
      case 'melee_saw':
        playTone(125 * pitch, 155 * pitch, 0.11, 'sawtooth', 0.18 * vol, sfxGain);
        playNoise(0.09, 0.14 * vol, 'bandpass', 1900, 2900, sfxGain);
        break;
      case 'melee_flip':
        playTone(110 * pitch, 340 * pitch, 0.18, 'triangle', 0.34 * vol, sfxGain);
        playNoise(0.14, 0.2 * vol, 'bandpass', 900, 2200, sfxGain);
        break;
      case 'melee_drill':
        playTone(95 * pitch, 190 * pitch, 0.18, 'sawtooth', 0.28 * vol, sfxGain);
        playNoise(0.15, 0.18 * vol, 'bandpass', 1200, 480, sfxGain);
        break;
      case 'melee_flame':
        playNoise(0.18, 0.2 * vol, 'bandpass', 620, 180, sfxGain);
        break;
      case 'melee_hook':
        playTone(580 * pitch, 980 * pitch, 0.11, 'square', 0.18 * vol, sfxGain);
        playTone(220 * pitch, 120, 0.18, 'sawtooth', 0.16 * vol, sfxGain, 0.06);
        break;
      case 'hit_armor':
        playTone(420 * pitch, 140, 0.08, 'square', 0.18 * vol, sfxGain);
        playNoise(0.06, 0.15 * vol, 'bandpass', 1800, 700, sfxGain);
        break;
      case 'hit_crit':
        playTone(760 * pitch, 240, 0.14, 'sawtooth', 0.26 * vol, sfxGain);
        playTone(1120 * pitch, 560, 0.1, 'square', 0.16 * vol, sfxGain, 0.02);
        break;
      case 'explosion_sm':
        playTone(140 * pitch, 34, 0.28, 'sawtooth', 0.28 * vol, sfxGain);
        playNoise(0.32, 0.34 * vol, 'lowpass', 1600, 140, sfxGain);
        break;
      case 'explosion_lg':
        playTone(115 * pitch, 24, 0.56, 'sawtooth', 0.4 * vol, sfxGain);
        playTone(68, 22, 0.62, 'triangle', 0.38 * vol, sfxGain);
        playNoise(0.64, 0.48 * vol, 'lowpass', 2100, 95, sfxGain);
        break;
      case 'shield_up':
        playTone(320, 780, 0.16, 'sine', 0.22 * vol, sfxGain);
        playTone(480, 1080, 0.18, 'triangle', 0.14 * vol, sfxGain, 0.04);
        break;
      case 'shield_hit':
        playTone(980, 420, 0.14, 'triangle', 0.26 * vol, sfxGain);
        playNoise(0.08, 0.16 * vol, 'highpass', 2400, 1200, sfxGain);
        break;
      case 'shield_break':
        playTone(880, 110, 0.34, 'sawtooth', 0.34 * vol, sfxGain);
        playNoise(0.32, 0.34 * vol, 'highpass', 2800, 340, sfxGain);
        break;
      case 'pickup':
        playTone(523, 659, 0.08, 'square', 0.16 * vol, sfxGain, 0);
        playTone(659, 880, 0.12, 'square', 0.18 * vol, sfxGain, 0.06);
        break;
      case 'crate_break':
        playNoise(0.18, 0.26 * vol, 'bandpass', 1100, 260, sfxGain);
        playTone(180, 62, 0.14, 'triangle', 0.22 * vol, sfxGain);
        break;
      case 'jump':
        playTone(180 * pitch, 420 * pitch, 0.12, 'triangle', 0.18 * vol, sfxGain);
        break;
      case 'land':
        playTone(110, 42, 0.1, 'triangle', 0.18 * vol, sfxGain);
        playNoise(0.08, 0.12 * vol, 'lowpass', 520, 120, sfxGain);
        break;
      case 'flip':
        playTone(190, 560, 0.2, 'sawtooth', 0.28 * vol, sfxGain);
        break;
      case 'door_open':
        playTone(110, 74, 0.42, 'sawtooth', 0.24 * vol, sfxGain);
        playTone(440, 880, 0.16, 'square', 0.18 * vol, sfxGain, 0.12);
        playNoise(0.38, 0.22 * vol, 'bandpass', 420, 1400, sfxGain);
        break;
      case 'boss_warning':
        for (let i = 0; i < 3; i++) {
          playTone(540, 290, 0.22, 'sawtooth', 0.24 * vol, sfxGain, i * 0.26);
        }
        break;
      case 'zone_clear':
        playTone(392, 392, 0.1, 'square', 0.18 * vol, sfxGain, 0);
        playTone(523, 523, 0.1, 'square', 0.18 * vol, sfxGain, 0.09);
        playTone(659, 659, 0.22, 'square', 0.2 * vol, sfxGain, 0.18);
        break;
      case 'countdown_tick':
        playTone(520, 440, 0.09, 'square', 0.18 * vol, sfxGain);
        break;
      case 'countdown_go':
        playTone(660, 880, 0.22, 'sawtooth', 0.24 * vol, sfxGain);
        playTone(880, 1175, 0.26, 'square', 0.18 * vol, sfxGain, 0.04);
        break;
      case 'sudden_death':
        playTone(220, 110, 0.35, 'sawtooth', 0.3 * vol, sfxGain);
        playTone(880, 620, 0.22, 'square', 0.22 * vol, sfxGain, 0.08);
        break;
      case 'victory':
        [523, 659, 784, 1046].forEach((hz, idx) => {
          playTone(hz, hz, idx === 3 ? 0.42 : 0.12, 'square', 0.18 * vol, sfxGain, idx * 0.11);
        });
        break;
      case 'defeat':
        [392, 349, 311, 261].forEach((hz, idx) => {
          playTone(hz, hz * 0.96, idx === 3 ? 0.46 : 0.18, 'triangle', 0.24 * vol, sfxGain, idx * 0.15);
        });
        break;
      case 'draw':
        playTone(440, 440, 0.2, 'triangle', 0.2 * vol, sfxGain, 0);
        playTone(392, 392, 0.28, 'triangle', 0.2 * vol, sfxGain, 0.18);
        break;
      case 'ui_click':
        playTone(620, 480, 0.045, 'square', 0.12 * vol, sfxGain);
        break;
      case 'ui_equip':
        playTone(320, 560, 0.09, 'triangle', 0.16 * vol, sfxGain);
        playTone(720, 920, 0.07, 'square', 0.1 * vol, sfxGain, 0.04);
        break;
      case 'ui_unlock':
        playTone(523, 523, 0.09, 'square', 0.16 * vol, sfxGain, 0);
        playTone(659, 659, 0.09, 'square', 0.16 * vol, sfxGain, 0.08);
        playTone(1046, 1046, 0.22, 'square', 0.18 * vol, sfxGain, 0.16);
        break;
    }
  }

  function stopSequencer(): void {
    if (bgmTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(bgmTimer);
    }
    bgmTimer = null;
  }

  function startSequencer(track: BgmTrackId): void {
    stopSequencer();
    if (typeof window === 'undefined') return;
    const pattern = TRACK_PATTERNS[track];
    const stepMs = Math.max(85, Math.round((60_000 / pattern.bpm) / 2));
    bgmStep = 0;

    bgmTimer = window.setInterval(() => {
      if (!ctx || ctx.state !== 'running' || muted || !bgmGain) return;
      const idx = bgmStep % 16;
      bgmStep += 1;

      const bassNote = pattern.bass[idx] ?? 0;
      const leadNote = pattern.lead[idx] ?? 0;
      const stepSec = stepMs / 1000;

      if (bassNote > 0) {
        playTone(
          midiToHz(bassNote),
          midiToHz(bassNote) * 0.99,
          stepSec * 0.85,
          pattern.waveBass,
          0.16,
          bgmGain,
        );
      }

      if (leadNote > 0 && pattern.drumStyle !== 'calm') {
        playTone(
          midiToHz(leadNote),
          midiToHz(leadNote),
          stepSec * 0.72,
          pattern.waveLead,
          0.085,
          bgmGain,
        );
      } else if (leadNote > 0 && idx % 2 === 0) {
        playTone(
          midiToHz(leadNote),
          midiToHz(leadNote),
          stepSec * 1.15,
          pattern.waveLead,
          0.075,
          bgmGain,
        );
      }

      // Procedural arcade drums
      const isKick =
        pattern.drumStyle === 'boss'
          ? idx % 4 === 0 || idx === 14
          : pattern.drumStyle === 'heavy'
            ? idx % 4 === 0 || idx === 10
            : idx % 4 === 0;
      const isSnare =
        pattern.drumStyle === 'calm'
          ? idx === 4 || idx === 12
          : idx % 8 === 4;
      const isHat =
        pattern.drumStyle === 'boss' || pattern.drumStyle === 'heavy'
          ? idx % 2 === 1
          : idx % 4 === 2;

      if (isKick) {
        playTone(128, 38, 0.11, 'sine', 0.24, bgmGain);
      }
      if (isSnare) {
        playNoise(0.09, 0.12, 'bandpass', 1800, 520, bgmGain);
      }
      if (isHat) {
        playNoise(0.032, 0.055, 'highpass', 5200, 3800, bgmGain);
      }
    }, stepMs);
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
      if (activeTrack === track && bgmTimer !== null) return;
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
      bgmGain = null;
      sfxGain = null;
      noiseBuffer = null;
      lastEventTime.clear();
    },
  };
}
