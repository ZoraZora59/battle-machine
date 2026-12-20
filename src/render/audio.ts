import type { AudioControllerLike, AudioEvent, BgmTrackId } from '@shared/index';

/**
 * Minimal Phase 0 stub implementing AudioControllerLike.
 * Replaced by procedural Web Audio API synth/BGM engine in Phase 1.
 */
export function createAudioController(): AudioControllerLike {
  let muted = false;

  return {
    unlock(): void {
      // Stub
    },
    play(_event: AudioEvent): void {
      // Stub
    },
    playBatch(_events: AudioEvent[]): void {
      // Stub
    },
    playBgm(_track: BgmTrackId): void {
      // Stub
    },
    stopBgm(): void {
      // Stub
    },
    setMuted(next: boolean): void {
      muted = next;
    },
    isMuted(): boolean {
      return muted;
    },
    toggleMute(): boolean {
      muted = !muted;
      return muted;
    },
    setVolumes(_bgmVolume: number, _sfxVolume: number): void {
      // Stub
    },
    dispose(): void {
      // Stub
    },
  };
}
