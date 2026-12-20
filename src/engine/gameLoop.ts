import {
  LOGICAL_HEIGHT,
  PVE_RULES,
  getPveStage,
  type DrainedEvents,
  type GameConfig,
  type GameSessionLike,
  type GameSnapshot,
  type InputState,
} from '@shared/index';
import { PveModeState } from './pveMode';
import { PvpModeState } from './pvpMode';
import { EventQueue, FIXED_DT_MS, MAX_STEP_DT_MS, clamp, createEmptyMatchStats } from './runtime';

export { FIXED_DT_MS, MAX_STEP_DT_MS } from './runtime';

function buildIdleSnapshot(): GameSnapshot {
  const stage = getPveStage('ruins');
  const zone = stage.zones[0]!;
  return {
    tick: 0,
    timeMs: 0,
    mode: 'pve',
    phase: 'idle',
    phaseTimerMs: 0,
    countdownValue: 0,
    timeRemainingMs: 0,
    suddenDeath: false,
    stageId: stage.id,
    stageName: stage.name,
    bgArt: stage.bgArt,
    skyTint: stage.skyTint,
    accentColor: stage.accentColor,
    zoneIndex: 0,
    totalZones: stage.zones.length,
    zoneName: zone.name,
    isBossZone: false,
    zoneCleared: false,
    advanceArrowVisible: false,
    cameraX: 0,
    cameraY: 0,
    cameraShake: 0,
    worldWidth: zone.width,
    worldHeight: LOGICAL_HEIGHT,
    groundY: zone.groundY,
    wallInset: 36,
    platforms: zone.platforms.map((p) => ({ ...p })),
    hazards: [],
    entities: [],
    boss: null,
    projectiles: [],
    pickups: [],
    crates: [],
    secretDoor: null,
    vfxEvents: [],
    audioEvents: [],
    winner: null,
    endReason: null,
    stats: createEmptyMatchStats(),
    rules: {
      allowPickups: PVE_RULES.allowPickups,
      allowCrates: PVE_RULES.allowCrates,
      hasReserveAmmo: PVE_RULES.hasReserveAmmo,
      hasShield: PVE_RULES.hasShield,
      shieldCharges: PVE_RULES.shieldCharges,
      timeLimitSec: PVE_RULES.timeLimitSec,
      suddenDeathSec: PVE_RULES.suddenDeathSec,
    },
  };
}

/**
 * Creates a zero-DOM, 60Hz fixed-timestep headless Battle Machine simulation session.
 */
export function createGameSession(): GameSessionLike {
  const events = new EventQueue();
  let activeMode: PveModeState | PvpModeState | null = null;
  let paused = false;
  let accumulatorMs = 0;
  let snapshot: GameSnapshot = buildIdleSnapshot();

  const refreshSnapshot = (): GameSnapshot => {
    if (!activeMode) return snapshot;
    snapshot = activeMode.getSnapshot(paused ? 'paused' : undefined);
    return snapshot;
  };

  return {
    start(config: GameConfig): GameSnapshot {
      events.reset();
      paused = false;
      accumulatorMs = 0;

      if (config.mode === 'pvp') {
        activeMode = new PvpModeState(config, events);
      } else {
        activeMode = new PveModeState(config, events);
      }

      return refreshSnapshot();
    },

    step(dtMs: number, p1Input: InputState, p2Input?: InputState): GameSnapshot {
      if (!activeMode || paused || activeMode.isFinished()) {
        return snapshot;
      }

      const clampedDt = Number.isFinite(dtMs) ? clamp(dtMs, 0, MAX_STEP_DT_MS) : 0;
      accumulatorMs += clampedDt;
      events.beginStep();

      let stepped = false;
      while (accumulatorMs >= FIXED_DT_MS - 1e-4) {
        accumulatorMs = Math.max(0, accumulatorMs - FIXED_DT_MS);
        if (activeMode.mode === 'pvp') {
          activeMode.step(FIXED_DT_MS, p1Input, p2Input);
        } else {
          activeMode.step(FIXED_DT_MS, p1Input);
        }
        stepped = true;
        if (activeMode.isFinished()) {
          accumulatorMs = 0;
          break;
        }
      }

      if (stepped) {
        return refreshSnapshot();
      }
      return snapshot;
    },

    getSnapshot(): GameSnapshot {
      return snapshot;
    },

    drainEvents(): DrainedEvents {
      return events.drain();
    },

    pause(): void {
      if (!activeMode || activeMode.isFinished()) {
        paused = true;
        return;
      }
      paused = true;
      refreshSnapshot();
    },

    resume(): void {
      paused = false;
      if (activeMode) {
        refreshSnapshot();
      }
    },

    togglePause(): boolean {
      if (paused) {
        this.resume();
      } else {
        this.pause();
      }
      return paused;
    },

    triggerSecretDoor(): boolean {
      if (!activeMode || activeMode.mode !== 'pve') {
        return false;
      }
      const triggered = activeMode.triggerSecretDoor();
      if (triggered) {
        refreshSnapshot();
      }
      return triggered;
    },

    reset(): void {
      events.reset();
      activeMode = null;
      paused = false;
      accumulatorMs = 0;
      snapshot = buildIdleSnapshot();
    },

    isPaused(): boolean {
      return paused;
    },

    isFinished(): boolean {
      return activeMode ? activeMode.isFinished() : false;
    },
  };
}
