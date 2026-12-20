import {
  PRESET_BLUEPRINTS,
  PVP_RULES,
  cloneBlueprint,
  getPvpArena,
  type AiDifficulty,
  type GameConfig,
  type GamePhase,
  type GameSnapshot,
  type InputState,
  type MatchEndReason,
  type MatchStats,
  type PlatformDef,
  type PvpArenaDef,
  type TeamSide,
} from '@shared/index';
import { computeAiInput } from './ai';
import { applyHorizontalMovement, resolveEntityCollisions, stepEntityPhysics, tryJump } from './physics';
import { stepHazards, createRuntimeHazards } from './pveMode';
import {
  EventQueue,
  createEmptyMatchStats,
  createRng,
  createRuntimeEntity,
  toEntitySnapshot,
  toHazardSnapshot,
  toProjectileSnapshot,
  type CombatContext,
  type RuntimeEntity,
  type RuntimeHazard,
  type RuntimeProjectile,
  type WorldBounds,
} from './runtime';
import {
  applyDamageToEntity,
  stepActiveMelee,
  stepEntityTimers,
  stepProjectiles,
  stepShield,
  tryFirePrimary,
  tryTriggerSecondary,
} from './weapons';

export class PvpModeState {
  readonly mode = 'pvp' as const;
  private arena: PvpArenaDef;
  private opponentType: 'ai' | 'local2p';
  private aiDifficulty: AiDifficulty;
  private rng: () => number;
  private events: EventQueue;

  private tick = 0;
  private timeMs = 0;
  private phase: GamePhase = 'playing';
  private timeRemainingMs: number = PVP_RULES.timeLimitSec * 1000;
  private suddenDeath = false;
  private cameraShake = 0;

  private platforms: PlatformDef[];
  private hazards: RuntimeHazard[];
  private p1: RuntimeEntity;
  private p2: RuntimeEntity;
  private entities: RuntimeEntity[];
  private projectiles: RuntimeProjectile[] = [];
  private stats: MatchStats = createEmptyMatchStats();
  private winner: TeamSide | 'draw' | null = null;
  private endReason: MatchEndReason = null;
  private projSeq = 1;
  private bounds: WorldBounds;

  constructor(config: GameConfig, events: EventQueue) {
    this.arena = getPvpArena(config.pvpArenaId);
    this.opponentType = config.pvpOpponentType ?? 'ai';
    this.aiDifficulty = config.aiDifficulty ?? 'normal';
    this.rng = createRng(config.seed);
    this.events = events;

    this.bounds = {
      worldWidth: this.arena.width,
      worldHeight: this.arena.height,
      groundY: this.arena.groundY,
      wallInset: this.arena.wallInset,
      unlockRightWall: false,
    };

    this.platforms = this.arena.platforms.map((p) => ({ ...p }));
    this.hazards = createRuntimeHazards(this.arena.hazards);

    const bp1 = cloneBlueprint(config.playerBlueprint);
    const bp2 = cloneBlueprint(config.opponentBlueprint ?? PRESET_BLUEPRINTS[1]!);

    // PVP strict invariants: zero reserve ammo, fixed 3 non-regenerable shields.
    this.p1 = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: bp1,
      x: this.arena.p1SpawnX,
      groundY: this.arena.groundY,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: PVP_RULES.shieldCharges,
    });
    this.p2 = createRuntimeEntity({
      id: 'p2',
      team: 'p2',
      isPlayer: false,
      blueprint: bp2,
      x: this.arena.p2SpawnX,
      groundY: this.arena.groundY,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: PVP_RULES.shieldCharges,
    });

    this.entities = [this.p1, this.p2];
  }

  private buildCombatContext(): CombatContext {
    return {
      mode: 'pvp',
      rng: this.rng,
      events: this.events,
      entities: this.entities,
      boss: null,
      projectiles: this.projectiles,
      crates: [],
      secretDoor: null,
      platforms: this.platforms,
      bounds: this.bounds,
      stats: this.stats,
      suddenDeath: this.suddenDeath,
      hasShieldRule: PVP_RULES.hasShield,
      nextEntityId: () => 'unused',
      nextProjectileId: () => `proj_${this.projSeq++}`,
      requestCameraShake: (amount) => {
        this.cameraShake = Math.max(this.cameraShake, amount);
      },
    };
  }

  private finishMatch(winner: TeamSide | 'draw', reason: MatchEndReason): void {
    this.winner = winner;
    this.endReason = reason;
    if (winner === 'player') {
      this.phase = 'victory';
      this.stats.scrapEarned = 90;
      this.events.emitAudio('victory', { volume: 0.88 });
    } else if (winner === 'draw') {
      this.phase = 'draw';
      this.stats.scrapEarned = 40;
      this.events.emitAudio('draw', { volume: 0.82 });
    } else {
      this.phase = 'defeat';
      this.stats.scrapEarned = 25;
      this.events.emitAudio('defeat', { volume: 0.82 });
    }
  }

  step(dtMs: number, p1Input: InputState, p2Input?: InputState): void {
    if (this.isFinished()) return;

    const dtSec = dtMs / 1000;
    this.tick += 1;
    this.timeMs += dtMs;
    this.timeRemainingMs = Math.max(0, this.timeRemainingMs - dtMs);
    this.stats.durationSec = Math.round(this.timeMs / 100) / 10;
    this.cameraShake = Math.max(0, this.cameraShake - dtSec * 28);

    const ctx = this.buildCombatContext();
    const resolvedP2Input =
      this.opponentType === 'local2p' && p2Input
        ? p2Input
        : computeAiInput(this.p2, this.p1, this.projectiles, this.platforms, this.aiDifficulty, dtMs, this.rng);

    const pairs: Array<[RuntimeEntity, InputState]> = [
      [this.p1, p1Input],
      [this.p2, resolvedP2Input],
    ];

    for (const [ent, input] of pairs) {
      if (!ent.alive) continue;
      // Enforce zero reserve invariant in PVP.
      ent.reserveAmmo = 0;
      const canControl = ent.flags.stunnedTimerMs <= 0 && !ent.flags.flipped;
      const moveDir = (input.right ? 1 : 0) - (input.left ? 1 : 0);

      stepEntityTimers(ctx, ent, dtMs);
      stepShield(ctx, ent, input, dtMs);
      applyHorizontalMovement(ent, moveDir, dtSec, canControl);

      const jumpPressed = input.jump && !ent.jumpInputPrev;
      ent.jumpInputPrev = input.jump;
      tryJump(ent, jumpPressed, input.down, input.jump, this.platforms, this.events);

      if (Number.isFinite(input.aimAngle)) {
        ent.aimAngle = input.aimAngle;
      }
      tryFirePrimary(ctx, ent, input);
      tryTriggerSecondary(ctx, ent, input);
      stepActiveMelee(ctx, ent, dtMs);
      stepEntityPhysics(ent, dtSec, this.bounds, this.platforms, this.events);
    }

    resolveEntityCollisions(this.entities, null, dtSec, {
      onContactDamage: (atk, def, dmg, kx, ky, reason) => {
        applyDamageToEntity(ctx, def, dmg, atk, {
          knockX: kx,
          knockY: ky,
          armorBypass: reason === 'saw' ? 0.1 : 0.15,
        });
      },
    });

    stepProjectiles(ctx, dtSec);
    stepHazards(ctx, this.hazards, this.entities, dtMs);

    // KO victory checks.
    if (!this.p1.alive && !this.p2.alive) {
      this.finishMatch('draw', 'hp_zero');
      return;
    }
    if (!this.p1.alive) {
      this.finishMatch('p2', 'hp_zero');
      return;
    }
    if (!this.p2.alive) {
      this.finishMatch('player', 'hp_zero');
      return;
    }

    // Strict 90s timer -> tie triggers 15s sudden death -> second expiry settles winner or draw.
    if (this.timeRemainingMs <= 0) {
      const r1 = this.p1.hp / Math.max(1, this.p1.maxHp);
      const r2 = this.p2.hp / Math.max(1, this.p2.maxHp);
      const diff = r1 - r2;

      if (!this.suddenDeath) {
        if (Math.abs(diff) <= 0.001) {
          this.suddenDeath = true;
          this.phase = 'sudden_death';
          this.timeRemainingMs = PVP_RULES.suddenDeathSec * 1000;
          this.events.emitAudio('sudden_death', { volume: 0.92 });
          this.events.emitVfx('shockwave', this.bounds.worldWidth * 0.5, this.bounds.groundY * 0.6, {
            radius: 320,
            color: '#ff4238',
            intensity: 1.4,
            durationMs: 480,
          });
          this.events.emitVfx('hit_text', this.bounds.worldWidth * 0.5, 220, {
            text: 'SUDDEN DEATH',
            color: '#ff4b3e',
            intensity: 1.5,
          });
          this.cameraShake = 10;
        } else {
          this.finishMatch(diff > 0 ? 'player' : 'p2', 'timeout_hp');
        }
      } else {
        if (Math.abs(diff) <= 0.001) {
          this.finishMatch('draw', 'sudden_death');
        } else {
          this.finishMatch(diff > 0 ? 'player' : 'p2', 'sudden_death');
        }
      }
    }
  }

  getSnapshot(overridePhase?: GamePhase): GameSnapshot {
    const stepEvts = this.events.getStepEvents();
    return {
      tick: this.tick,
      timeMs: this.timeMs,
      mode: 'pvp',
      phase: overridePhase ?? this.phase,
      phaseTimerMs: 0,
      countdownValue: 0,
      timeRemainingMs: this.timeRemainingMs,
      suddenDeath: this.suddenDeath,
      stageId: undefined,
      arenaId: this.arena.id,
      stageName: this.arena.name,
      bgArt: this.arena.bgArt,
      skyTint: this.arena.skyTint,
      accentColor: this.arena.accentColor,
      zoneIndex: 0,
      totalZones: 1,
      zoneName: this.arena.name,
      isBossZone: false,
      zoneCleared: false,
      advanceArrowVisible: false,
      cameraX: 0,
      cameraY: 0,
      cameraShake: this.cameraShake,
      worldWidth: this.bounds.worldWidth,
      worldHeight: this.bounds.worldHeight,
      groundY: this.bounds.groundY,
      wallInset: this.bounds.wallInset,
      platforms: this.platforms.map((p) => ({ ...p })),
      hazards: this.hazards.map(toHazardSnapshot),
      entities: this.entities.map(toEntitySnapshot),
      boss: null,
      projectiles: this.projectiles.map(toProjectileSnapshot),
      pickups: [],
      crates: [],
      secretDoor: null,
      vfxEvents: stepEvts.vfx,
      audioEvents: stepEvts.audio,
      winner: this.winner,
      endReason: this.endReason,
      stats: { ...this.stats },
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
  }

  getActivePhase(): GamePhase {
    return this.phase;
  }

  isFinished(): boolean {
    return this.phase === 'victory' || this.phase === 'defeat' || this.phase === 'draw';
  }
}
