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

interface InputLatch {
  jump: boolean;
  firePrimary: boolean;
  fireSecondary: boolean;
  shield: boolean;
  interact: boolean;
}

function createEmptyLatch(): InputLatch {
  return {
    jump: false,
    firePrimary: false,
    fireSecondary: false,
    shield: false,
    interact: false,
  };
}

function captureLatch(latch: InputLatch, prev: InputState | null, curr: InputState): void {
  if (curr.jump && !prev?.jump) latch.jump = true;
  if (curr.firePrimary && !prev?.firePrimary) latch.firePrimary = true;
  if (curr.fireSecondary && !prev?.fireSecondary) latch.fireSecondary = true;
  if (curr.shield && !prev?.shield) latch.shield = true;
  if (curr.interact && !prev?.interact) latch.interact = true;
}

function applyLatch(curr: InputState, latch: InputLatch): InputState {
  if (
    !latch.jump &&
    !latch.firePrimary &&
    !latch.fireSecondary &&
    !latch.shield &&
    !latch.interact
  ) {
    return curr;
  }
  return {
    ...curr,
    jump: curr.jump || latch.jump,
    firePrimary: curr.firePrimary || latch.firePrimary,
    fireSecondary: curr.fireSecondary || latch.fireSecondary,
    shield: curr.shield || latch.shield,
    interact: curr.interact || latch.interact,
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
  const p1Latch = createEmptyLatch();
  const p2Latch = createEmptyLatch();
  let prevRawP1: InputState | null = null;
  let prevRawP2: InputState | null = null;

  const resetLatches = (): void => {
    p1Latch.jump = false;
    p1Latch.firePrimary = false;
    p1Latch.fireSecondary = false;
    p1Latch.shield = false;
    p1Latch.interact = false;
    p2Latch.jump = false;
    p2Latch.firePrimary = false;
    p2Latch.fireSecondary = false;
    p2Latch.shield = false;
    p2Latch.interact = false;
    prevRawP1 = null;
    prevRawP2 = null;
  };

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
      resetLatches();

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

      // Latch brief rising-edge presses received between 60Hz ticks on high-refresh monitors.
      captureLatch(p1Latch, prevRawP1, p1Input);
      prevRawP1 = { ...p1Input };
      if (p2Input) {
        captureLatch(p2Latch, prevRawP2, p2Input);
        prevRawP2 = { ...p2Input };
      }

      const clampedDt = Number.isFinite(dtMs) ? clamp(dtMs, 0, MAX_STEP_DT_MS) : 0;
      accumulatorMs += clampedDt;
      events.beginStep();

      let stepped = false;
      let usedLatch = false;
      while (accumulatorMs >= FIXED_DT_MS - 1e-4) {
        accumulatorMs = Math.max(0, accumulatorMs - FIXED_DT_MS);
        const effP1 = usedLatch ? p1Input : applyLatch(p1Input, p1Latch);
        const effP2 = p2Input ? (usedLatch ? p2Input : applyLatch(p2Input, p2Latch)) : undefined;
        if (!usedLatch) {
          p1Latch.jump = false;
          p1Latch.firePrimary = false;
          p1Latch.fireSecondary = false;
          p1Latch.shield = false;
          p1Latch.interact = false;
          p2Latch.jump = false;
          p2Latch.firePrimary = false;
          p2Latch.fireSecondary = false;
          p2Latch.shield = false;
          p2Latch.interact = false;
          usedLatch = true;
        }
        if (activeMode.mode === 'pvp') {
          activeMode.step(FIXED_DT_MS, effP1, effP2);
        } else {
          activeMode.step(FIXED_DT_MS, effP1);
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
      resetLatches();
      if (!activeMode || activeMode.isFinished()) {
        paused = true;
        return;
      }
      paused = true;
      refreshSnapshot();
    },

    resume(): void {
      paused = false;
      resetLatches();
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
      if (paused || !activeMode || activeMode.mode !== 'pve') {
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
      resetLatches();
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
