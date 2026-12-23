import {
  PRESET_BLUEPRINTS,
  PVP_RULES,
  cloneBlueprint,
  enforcePvpBlueprintBudget,
  evaluatePlatforms,
  getPvpArena,
  hasPartMilestone,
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
import {
  applyHorizontalMovement,
  createRuntimeJumpPads,
  resolveEntityCollisions,
  stepEntityPhysics,
  stepJumpPads,
  stepUpdraftVents,
  tryJump,
} from './physics';
import { stepHazards, createRuntimeHazards } from './pveMode';
import {
  EventQueue,
  clamp,
  createEmptyMatchStats,
  createRng,
  createRuntimeEntity,
  toDeployableSnapshot,
  toEntitySnapshot,
  toHazardSnapshot,
  toJumpPadSnapshot,
  toProjectileSnapshot,
  type CombatContext,
  type PlatformRuntimeState,
  type RuntimeDeployable,
  type RuntimeEntity,
  type RuntimeHazard,
  type RuntimeJumpPad,
  type RuntimeProjectile,
  type WorldBounds,
} from './runtime';
import {
  applyDamageToEntity,
  stepActiveMelee,
  stepCryoAndOverdrive,
  stepDeployables,
  stepEntityTimers,
  stepProjectiles,
  stepShield,
  triggerHardLandingShock,
  tryFirePrimary,
  tryTriggerSecondary,
} from './weapons';

const PVP_COUNTDOWN_MS = 2100;
const PVP_COUNTDOWN_STEP_MS = 700;
const PVP_KO_SLOWMO_MS = 420;
const PVP_SUDDEN_DEATH_THRESHOLD = 0.15;

export class PvpModeState {
  readonly mode = 'pvp' as const;
  private arena: PvpArenaDef;
  private opponentType: 'ai' | 'local2p';
  private aiDifficulty: AiDifficulty;
  private skipCountdown: boolean;
  private bestOf: 1 | 3;
  private roundsToWin: number;
  private roundNumber = 1;
  private p1RoundsWon = 0;
  private p2RoundsWon = 0;
  private rng: () => number;
  private events: EventQueue;

  private tick = 0;
  private timeMs = 0;
  private phase: GamePhase = 'playing';
  private phaseTimerMs = 0;
  private countdownValue = 0;
  private timeRemainingMs: number = PVP_RULES.timeLimitSec * 1000;
  private suddenDeath = false;
  private cameraShake = 0;
  private hitstopMs = 0;
  private slowMoTimerMs = 0;
  private slowMoScale = 1;
  private pendingRoundOutcome: { winner: TeamSide | 'draw'; reason: MatchEndReason; delayMs: number } | null = null;

  private basePlatforms: PlatformDef[];
  private platformStates = new Map<string, PlatformRuntimeState>();
  private platforms: PlatformDef[];
  private jumpPads: RuntimeJumpPad[];
  private hazards: RuntimeHazard[];
  private p1: RuntimeEntity;
  private p2: RuntimeEntity;
  private entities: RuntimeEntity[];
  private projectiles: RuntimeProjectile[] = [];
  private deployables: RuntimeDeployable[] = [];
  private stats: MatchStats = createEmptyMatchStats();
  private winner: TeamSide | 'draw' | null = null;
  private endReason: MatchEndReason = null;
  private projSeq = 1;
  private deploySeq = 1;
  private bounds: WorldBounds;

  constructor(config: GameConfig, events: EventQueue) {
    this.arena = getPvpArena(config.pvpArenaId);
    this.opponentType = config.pvpOpponentType ?? 'ai';
    this.aiDifficulty = config.aiDifficulty ?? 'normal';
    this.skipCountdown = Boolean(config.skipCountdown);
    this.bestOf = config.pvpBestOf === 3 ? 3 : 1;
    this.roundsToWin = this.bestOf === 3 ? 2 : 1;
    this.rng = createRng(config.seed);
    this.events = events;

    this.bounds = {
      worldWidth: this.arena.width,
      worldHeight: this.arena.height,
      groundY: this.arena.groundY,
      wallInset: this.arena.wallInset,
      unlockRightWall: false,
    };

    this.basePlatforms = this.arena.platforms.map((p) => ({ ...p }));
    this.platforms = this.evaluateActivePlatforms(0);
    this.jumpPads = createRuntimeJumpPads(this.arena.jumpPads);
    this.hazards = createRuntimeHazards(this.arena.hazards);

    const bp1 = enforcePvpBlueprintBudget(cloneBlueprint(config.playerBlueprint));
    const bp2 = enforcePvpBlueprintBudget(
      cloneBlueprint(config.opponentBlueprint ?? PRESET_BLUEPRINTS[1]!),
    );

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

    if (!this.skipCountdown) {
      this.startCountdown();
    }
  }

  private evaluateActivePlatforms(timeMs: number): PlatformDef[] {
    const evaluated = evaluatePlatforms(this.basePlatforms, timeMs);
    for (let i = 0; i < evaluated.length; i++) {
      const plat = evaluated[i]!;
      const st = this.platformStates.get(plat.id ?? `plat_${i}`);
      if (st) {
        plat.hp = st.hp;
        plat.maxHp = st.maxHp;
        plat.hitFlash = st.hitFlash;
        plat.broken = st.broken;
      }
    }
    return evaluated;
  }

  private startCountdown(): void {
    this.phase = 'countdown';
    this.phaseTimerMs = PVP_COUNTDOWN_MS;
    this.countdownValue = 3;
    this.events.emitAudio('countdown_tick', { volume: 0.72, pitch: 1 });
  }

  private resetFighterForRound(ent: RuntimeEntity, x: number, facing: 1 | -1): void {
    ent.x = x;
    ent.y = this.arena.groundY - ent.height;
    ent.vx = 0;
    ent.vy = 0;
    ent.facing = facing;
    ent.aimAngle = facing === 1 ? 0 : Math.PI;
    ent.tiltAngle = 0;
    ent.hp = ent.maxHp;
    ent.ammo = ent.maxAmmo;
    ent.ammoRegenTimerMs = 0;
    ent.ammoRegenDelayMs = 0;
    ent.ammoRegenProgress = 0;
    ent.reserveAmmo = 0;
    ent.shieldCharges = PVP_RULES.shieldCharges;
    ent.maxShieldCharges = PVP_RULES.shieldCharges;
    ent.shieldCooldownMs = 0;
    ent.shieldActiveTimerMs = 0;
    ent.shieldElapsedMs = 0;
    ent.shieldCooldownProgress = 1;
    ent.fireCooldownMs = 0;
    ent.meleeCooldownMs = 0;
    ent.meleeCooldownProgress = 1;
    ent.meleeTimerMs = 0;
    ent.meleeHitIds.clear();
    ent.meleeHitCooldowns.clear();
    ent.flamerCastHits.clear();
    ent.flamerDetonateCooldowns.clear();
    ent.sawVampHealedThisCast = 0;
    ent.meleeTickAccumMs = 0;
    ent.dropThroughTimerMs = 0;
    ent.coyoteTimerMs = 110;
    ent.jumpBufferTimerMs = 0;
    ent.jumpInputPrev = false;
    ent.shieldInputPrev = false;
    ent.interactInputPrev = false;
    ent.hazardInvulnMs = 0;
    ent.burnTickAccumMs = 0;
    ent.burnDpsActive = 0;
    ent.burnSourceId = null;
    ent.burnSourceTeam = null;
    ent.hookedTimerMs = 0;
    ent.hookSourceId = null;
    ent.contactSawTickMs = 0;
    ent.ramCooldownMs = 0;
    ent.outOfCombatTimerMs = 0;
    ent.bastionRegenAccumMs = 0;
    ent.dodgeCooldownMs = 0;
    ent.postMeleeBuffTimerMs = 0;
    ent.postMeleeDamageReady = false;
    ent.sawSlamCooldownMs = 0;
    ent.lastAirborneVy = 0;
    ent.flipDurationMs = 0;
    ent.flipElapsedMs = 0;
    ent.weaponHeat = 0;
    ent.landingSquash = 0;
    ent.shieldParryFlash = 0;
    ent.cryoSlowTimerMs = 0;
    ent.overdriveGauge = 0;
    ent.overdriveActiveMs = 0;
    ent.dashTimerMs = 0;
    ent.dashCooldownMs = 0;
    ent.standingPlatformIdx = -1;
    ent.hitFlash = 0;
    ent.recoilOffset = 0;
    ent.muzzleFlash = 0;
    ent.alive = true;
    ent.flags = {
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
      overdriving: false,
      chilled: false,
    };
    ent.aiMemory = undefined;
  }

  private resetForNextRound(): void {
    this.roundNumber += 1;
    this.timeRemainingMs = PVP_RULES.timeLimitSec * 1000;
    this.suddenDeath = false;
    this.slowMoScale = 1;
    this.slowMoTimerMs = 0;
    this.hitstopMs = 0;
    this.pendingRoundOutcome = null;
    this.projectiles = [];
    this.deployables = [];
    this.platformStates.clear();
    this.platforms = this.evaluateActivePlatforms(this.timeMs);
    this.jumpPads = createRuntimeJumpPads(this.arena.jumpPads);
    this.hazards = createRuntimeHazards(this.arena.hazards);
    this.resetFighterForRound(this.p1, this.arena.p1SpawnX, 1);
    this.resetFighterForRound(this.p2, this.arena.p2SpawnX, -1);
    this.events.emitVfx('hit_text', this.bounds.worldWidth * 0.5, 220, {
      text: `ROUND ${this.roundNumber}`,
      color: '#ffe066',
      intensity: 1.4,
    });
    if (!this.skipCountdown) {
      this.startCountdown();
    } else {
      this.phase = 'playing';
      this.phaseTimerMs = 0;
      this.countdownValue = 0;
    }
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
      props: [],
      secretDoor: null,
      platforms: this.platforms,
      bounds: this.bounds,
      stats: this.stats,
      suddenDeath: this.suddenDeath,
      hasShieldRule: PVP_RULES.hasShield,
      deployables: this.deployables,
      nextEntityId: () => 'unused',
      nextProjectileId: () => `proj_${this.projSeq++}`,
      nextDeployableId: () => `dep_${this.deploySeq++}`,
      requestCameraShake: (amount) => {
        this.cameraShake = Math.max(this.cameraShake, amount);
      },
      requestHitstop: (ms) => {
        this.hitstopMs = Math.max(this.hitstopMs, ms);
      },
      requestSlowMo: (scale, durationMs) => {
        this.slowMoScale = clamp(scale, 0.15, 1);
        this.slowMoTimerMs = Math.max(this.slowMoTimerMs, durationMs);
      },
    };
  }

  private resolveRoundEnd(roundWinner: TeamSide | 'draw', reason: MatchEndReason): void {
    if (roundWinner === 'player') {
      this.p1RoundsWon += 1;
    } else if (roundWinner === 'p2') {
      this.p2RoundsWon += 1;
    }

    if (this.bestOf === 1) {
      this.finishMatch(roundWinner, reason);
      return;
    }

    if (this.p1RoundsWon >= this.roundsToWin) {
      this.finishMatch('player', reason);
      return;
    }
    if (this.p2RoundsWon >= this.roundsToWin) {
      this.finishMatch('p2', reason);
      return;
    }

    this.resetForNextRound();
  }

  private finishMatch(winner: TeamSide | 'draw', reason: MatchEndReason): void {
    this.winner = winner;
    this.endReason = reason;
    this.slowMoScale = 1;
    this.slowMoTimerMs = 0;
    this.pendingRoundOutcome = null;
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
      this.stats.scrapEarned = this.opponentType === 'local2p' ? 90 : 25;
      // Local 2P celebrates either winner with victory fanfare!
      this.events.emitAudio(this.opponentType === 'local2p' ? 'victory' : 'defeat', { volume: 0.82 });
    }
  }

  step(dtMs: number, p1Input: InputState, p2Input?: InputState): void {
    if (this.isFinished()) return;

    // Pre-match 3-2-1-FIGHT! countdown (skipped only when config.skipCountdown is true, e.g. authoritative server).
    if (this.phase === 'countdown') {
      this.tick += 1;
      this.cameraShake = Math.max(0, this.cameraShake - (dtMs / 1000) * 28);
      this.phaseTimerMs = Math.max(0, this.phaseTimerMs - dtMs);
      this.p1.jumpInputPrev = false;
      this.p1.shieldInputPrev = false;
      this.p2.jumpInputPrev = false;
      this.p2.shieldInputPrev = false;

      const nextCount = this.phaseTimerMs > 0 ? Math.ceil(this.phaseTimerMs / PVP_COUNTDOWN_STEP_MS) : 0;
      if (nextCount > 0 && nextCount !== this.countdownValue) {
        this.countdownValue = nextCount;
        this.events.emitAudio('countdown_tick', { volume: 0.72, pitch: 1 + (3 - nextCount) * 0.08 });
      }
      if (this.phaseTimerMs <= 0) {
        this.countdownValue = 0;
        this.phase = 'playing';
        this.events.emitAudio('countdown_go', { volume: 0.92 });
        this.events.emitVfx('hit_text', this.bounds.worldWidth * 0.5, 220, {
          text: 'FIGHT!',
          color: '#ffe066',
          intensity: 1.5,
        });
      }
      return;
    }

    // Authentic arcade hitstop freezes simulation briefly on heavy hits / parries / KOs.
    if (this.hitstopMs > 0) {
      this.hitstopMs = Math.max(0, this.hitstopMs - dtMs);
      return;
    }

    let simDtMs = dtMs;
    if (this.slowMoTimerMs > 0) {
      this.slowMoTimerMs = Math.max(0, this.slowMoTimerMs - dtMs);
      simDtMs = dtMs * this.slowMoScale;
      if (this.slowMoTimerMs <= 0) {
        this.slowMoScale = 1;
      }
    }

    const dtSec = simDtMs / 1000;
    this.tick += 1;
    this.timeMs += dtMs;
    if (!this.pendingRoundOutcome) {
      this.timeRemainingMs = Math.max(0, this.timeRemainingMs - dtMs);
    }
    this.stats.durationSec = Math.round(this.timeMs / 100) / 10;
    this.cameraShake = Math.max(0, this.cameraShake - (dtMs / 1000) * 28);
    this.platforms = this.evaluateActivePlatforms(this.timeMs);

    const ctx = this.buildCombatContext();
    const resolvedP2Input =
      this.opponentType === 'local2p' && p2Input
        ? p2Input
        : computeAiInput(
            this.p2,
            this.p1,
            this.projectiles,
            this.platforms,
            this.aiDifficulty,
            simDtMs,
            this.rng,
            this.hazards,
            this.jumpPads,
          );

    const pairs: Array<[RuntimeEntity, InputState]> = [
      [this.p1, p1Input],
      [this.p2, resolvedP2Input],
    ];

    for (const [ent, input] of pairs) {
      if (!ent.alive) continue;
      // Enforce zero reserve invariant in PVP.
      ent.reserveAmmo = 0;
      const canControl = !this.pendingRoundOutcome && ent.flags.stunnedTimerMs <= 0 && !ent.flags.flipped;
      const moveDir = canControl ? (input.right ? 1 : 0) - (input.left ? 1 : 0) : 0;

      stepEntityTimers(ctx, ent, simDtMs);
      // Only cryo chill decay ticks in PVP; overdrive stays locked at 0.
      ent.overdriveGauge = 0;
      stepCryoAndOverdrive(ctx, ent, simDtMs);
      if (!this.pendingRoundOutcome) {
        stepShield(ctx, ent, input, simDtMs);
      }
      applyHorizontalMovement(ent, moveDir, dtSec, canControl, this.platforms);

      if (!this.pendingRoundOutcome) {
        const jumpPressed = input.jump && !ent.jumpInputPrev;
        tryJump(ent, jumpPressed, input.down, input.jump, this.platforms, this.events, dtSec);
        if (Number.isFinite(input.aimAngle)) {
          ent.aimAngle = input.aimAngle;
          if (
            canControl &&
            !ent.flags.dashing &&
            input.aimX !== undefined &&
            Number.isFinite(input.aimX) &&
            Math.abs(input.aimX - ent.x) > 12
          ) {
            ent.facing = input.aimX >= ent.x ? 1 : -1;
          }
        }
        tryFirePrimary(ctx, ent, input);
        tryTriggerSecondary(ctx, ent, input);
      }
      stepActiveMelee(ctx, ent, simDtMs);
      stepEntityPhysics(
        ent,
        dtSec,
        this.bounds,
        this.platforms,
        this.events,
        undefined,
        (landingEnt, impactVy) => triggerHardLandingShock(ctx, landingEnt, impactVy),
      );
    }

    if (!this.pendingRoundOutcome) {
      stepUpdraftVents(this.hazards, this.entities, dtSec, this.events);
      stepJumpPads(this.jumpPads, this.entities, simDtMs, this.events);
      stepDeployables(ctx, simDtMs);
    }

    resolveEntityCollisions(this.entities, null, dtSec, this.bounds, {
      onContactDamage: (atk, def, dmg, kx, ky, reason) => {
        if (this.pendingRoundOutcome) return;
        const sawShred =
          reason === 'saw' &&
          atk.blueprint.chassisId === 'chassis_saw_wheel' &&
          hasPartMilestone(atk.blueprint, 'chassis', 1);
        const spikeRam =
          reason === 'ram' &&
          atk.blueprint.hullId === 'hull_spike' &&
          hasPartMilestone(atk.blueprint, 'hull', 1);
        applyDamageToEntity(ctx, def, dmg, atk, {
          knockX: kx,
          knockY: ky,
          armorBypass: sawShred || spikeRam ? 0.35 : reason === 'saw' ? 0.1 : 0.15,
          stunMs: spikeRam ? 280 : undefined,
        });
      },
    });

    stepProjectiles(ctx, dtSec);
    if (!this.pendingRoundOutcome) {
      stepHazards(ctx, this.hazards, this.entities, simDtMs);
    }

    // Complete delayed KO slow-mo sequence before switching round / ending match.
    if (this.pendingRoundOutcome) {
      this.pendingRoundOutcome.delayMs -= dtMs;
      if (this.pendingRoundOutcome.delayMs <= 0) {
        const outcome = this.pendingRoundOutcome;
        this.pendingRoundOutcome = null;
        this.resolveRoundEnd(outcome.winner, outcome.reason);
      }
      return;
    }

    // KO victory checks (trigger dramatic 420ms 0.25x slow-mo).
    if (!this.p1.alive && !this.p2.alive) {
      this.slowMoScale = 0.25;
      this.slowMoTimerMs = PVP_KO_SLOWMO_MS;
      this.pendingRoundOutcome = { winner: 'draw', reason: 'hp_zero', delayMs: PVP_KO_SLOWMO_MS };
      return;
    }
    if (!this.p1.alive) {
      this.slowMoScale = 0.25;
      this.slowMoTimerMs = PVP_KO_SLOWMO_MS;
      this.pendingRoundOutcome = { winner: 'p2', reason: 'hp_zero', delayMs: PVP_KO_SLOWMO_MS };
      return;
    }
    if (!this.p2.alive) {
      this.slowMoScale = 0.25;
      this.slowMoTimerMs = PVP_KO_SLOWMO_MS;
      this.pendingRoundOutcome = { winner: 'player', reason: 'hp_zero', delayMs: PVP_KO_SLOWMO_MS };
      return;
    }

    // Strict 90s timer -> gap <= 15% triggers 15s sudden death (1.6x damage) -> second expiry settles winner or draw.
    if (this.timeRemainingMs <= 0) {
      const r1 = this.p1.hp / Math.max(1, this.p1.maxHp);
      const r2 = this.p2.hp / Math.max(1, this.p2.maxHp);
      const diff = r1 - r2;

      if (!this.suddenDeath) {
        if (Math.abs(diff) <= PVP_SUDDEN_DEATH_THRESHOLD) {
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
          this.resolveRoundEnd(diff > 0 ? 'player' : 'p2', 'timeout_hp');
        }
      } else {
        if (Math.abs(diff) <= 0.001) {
          this.resolveRoundEnd('draw', 'sudden_death');
        } else {
          this.resolveRoundEnd(diff > 0 ? 'player' : 'p2', 'sudden_death');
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
      phaseTimerMs: this.phaseTimerMs,
      countdownValue: this.countdownValue,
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
      hitstopMs: this.hitstopMs,
      slowMoScale: this.slowMoScale,
      roundNumber: this.roundNumber,
      p1RoundsWon: this.p1RoundsWon,
      p2RoundsWon: this.p2RoundsWon,
      bestOf: this.bestOf,
      worldWidth: this.bounds.worldWidth,
      worldHeight: this.bounds.worldHeight,
      groundY: this.bounds.groundY,
      wallInset: this.bounds.wallInset,
      platforms: this.platforms.map((p) => ({ ...p })),
      hazards: this.hazards.map(toHazardSnapshot),
      jumpPads: this.jumpPads.map(toJumpPadSnapshot),
      props: [],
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
      deployables: this.deployables.map(toDeployableSnapshot),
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
