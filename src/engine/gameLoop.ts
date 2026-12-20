import {
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  PRESET_BLUEPRINTS,
  PVE_RULES,
  PVP_RULES,
  cloneBlueprint,
  computeCombatStats,
  getPveStage,
  getPvpArena,
  type DrainedEvents,
  type EntitySnapshot,
  type GameConfig,
  type GameSessionLike,
  type GameSnapshot,
  type InputState,
} from '@shared/index';

function createInitialEntity(
  id: string,
  team: 'player' | 'p2',
  blueprint = cloneBlueprint(PRESET_BLUEPRINTS[0]!),
  x: number,
  groundY: number,
  maxShieldCharges: number,
): EntitySnapshot {
  const stats = computeCombatStats(blueprint);
  return {
    id,
    team,
    isPlayer: team === 'player',
    name: blueprint.name,
    blueprint,
    x,
    y: groundY - 68,
    vx: 0,
    vy: 0,
    width: 82,
    height: 68,
    facing: team === 'player' ? 1 : -1,
    tiltAngle: 0,
    wheelAngle: 0,
    legPhase: 0,
    aimAngle: team === 'player' ? 0 : Math.PI,
    recoilOffset: 0,
    muzzleFlash: 0,
    hp: stats.hp,
    maxHp: stats.hp,
    armor: stats.armor,
    ammo: stats.magSize,
    maxAmmo: stats.magSize,
    ammoRegenProgress: 0,
    reserveAmmo: maxShieldCharges > 0 ? 0 : stats.magSize * PVE_RULES.startingReserveMags,
    shieldCharges: maxShieldCharges,
    maxShieldCharges,
    shieldCooldownProgress: 1,
    meleeCooldownProgress: 1,
    meleeTimerMs: 0,
    meleeAngle: 0,
    hitFlash: 0,
    alive: true,
    score: 0,
    damageDealt: 0,
    kills: 0,
    flags: {
      flipped: false,
      flipProgress: 0,
      shielding: false,
      shieldTimerMs: 0,
      invulnTimerMs: 0,
      burningTimerMs: 0,
      stunnedTimerMs: 0,
      overchargeTimerMs: 0,
      rapidFireTimerMs: 0,
      hooked: false,
      grounded: true,
      dashing: false,
      meleeActive: false,
    },
  };
}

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
    stats: {
      durationSec: 0,
      damageDealt: 0,
      damageTaken: 0,
      enemiesDestroyed: 0,
      cratesBroken: 0,
      pickupsCollected: 0,
      scrapEarned: 0,
      usedSecretDoor: false,
      bossDefeated: false,
      maxCombo: 0,
      shieldsUsed: 0,
      flippedOpponents: 0,
    },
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
 * Minimal Phase 0 stub implementing GameSessionLike.
 * Replaced by full physics/combat/AI/boss engine in Phase 1.
 */
export function createGameSession(): GameSessionLike {
  let snapshot: GameSnapshot = buildIdleSnapshot();
  let paused = false;

  return {
    start(config: GameConfig): GameSnapshot {
      paused = false;
      const bp1 = cloneBlueprint(config.playerBlueprint);

      if (config.mode === 'pvp') {
        const arena = getPvpArena(config.pvpArenaId);
        const bp2 = cloneBlueprint(config.opponentBlueprint ?? PRESET_BLUEPRINTS[1]!);
        snapshot = {
          ...buildIdleSnapshot(),
          mode: 'pvp',
          phase: 'playing',
          timeRemainingMs: PVP_RULES.timeLimitSec * 1000,
          stageId: undefined,
          arenaId: arena.id,
          stageName: arena.name,
          bgArt: arena.bgArt,
          skyTint: arena.skyTint,
          accentColor: arena.accentColor,
          totalZones: 1,
          zoneName: arena.name,
          worldWidth: arena.width,
          worldHeight: arena.height,
          groundY: arena.groundY,
          wallInset: arena.wallInset,
          platforms: arena.platforms.map((p) => ({ ...p })),
          entities: [
            createInitialEntity('p1', 'player', bp1, arena.p1SpawnX, arena.groundY, PVP_RULES.shieldCharges),
            createInitialEntity('p2', 'p2', bp2, arena.p2SpawnX, arena.groundY, PVP_RULES.shieldCharges),
          ],
          rules: {
            allowPickups: PVP_RULES.allowPickups,
            allowCrates: PVP_RULES.allowCrates,
            hasReserveAmmo: PVP_RULES.hasReserveAmmo,
            hasShield: PVP_RULES.hasShield,
            shieldCharges: PVP_RULES.shieldCharges,
            timeLimitSec: PVP_RULES.timeLimitSec,
            suddenDeathSec: PVP_RULES.suddenDeathSec,
          },
        };
      } else {
        const stage = getPveStage(config.pveStageId);
        const zone = stage.zones[0]!;
        snapshot = {
          ...buildIdleSnapshot(),
          mode: 'pve',
          phase: 'playing',
          stageId: stage.id,
          arenaId: undefined,
          stageName: stage.name,
          bgArt: stage.bgArt,
          skyTint: stage.skyTint,
          accentColor: stage.accentColor,
          totalZones: stage.zones.length,
          zoneName: zone.name,
          worldWidth: zone.width,
          worldHeight: LOGICAL_HEIGHT,
          groundY: zone.groundY,
          wallInset: 36,
          platforms: zone.platforms.map((p) => ({ ...p })),
          entities: [createInitialEntity('p1', 'player', bp1, 180, zone.groundY, 0)],
        };
      }

      return snapshot;
    },

    step(dtMs: number, _p1Input: InputState, _p2Input?: InputState): GameSnapshot {
      if (paused || snapshot.phase === 'idle') return snapshot;
      snapshot = {
        ...snapshot,
        tick: snapshot.tick + 1,
        timeMs: snapshot.timeMs + dtMs,
        worldWidth: Math.max(LOGICAL_WIDTH, snapshot.worldWidth),
        vfxEvents: [],
        audioEvents: [],
      };
      return snapshot;
    },

    getSnapshot(): GameSnapshot {
      return snapshot;
    },

    drainEvents(): DrainedEvents {
      return { vfx: [], audio: [] };
    },

    pause(): void {
      paused = true;
      if (snapshot.phase === 'playing' || snapshot.phase === 'sudden_death') {
        snapshot = { ...snapshot, phase: 'paused' };
      }
    },

    resume(): void {
      paused = false;
      if (snapshot.phase === 'paused') {
        snapshot = {
          ...snapshot,
          phase: snapshot.suddenDeath ? 'sudden_death' : 'playing',
        };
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
      return false;
    },

    reset(): void {
      paused = false;
      snapshot = buildIdleSnapshot();
    },

    isPaused(): boolean {
      return paused;
    },

    isFinished(): boolean {
      return (
        snapshot.phase === 'victory' ||
        snapshot.phase === 'defeat' ||
        snapshot.phase === 'draw'
      );
    },
  };
}
