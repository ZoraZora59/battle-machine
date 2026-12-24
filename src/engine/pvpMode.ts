import {
  PRESET_BLUEPRINTS,
  PVP_PARTY_RULES,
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
  type PartyEventId,
  type PartyEventSnapshot,
  type PlatformDef,
  type PvpArenaDef,
  type PvpModeRules,
  type PvpRuleMode,
  type TeamSide,
} from '@shared/index';
import { computeAiInput } from './ai';
import {
  PARTY_EVENT_1_THRESHOLD_MS,
  PARTY_EVENT_2_THRESHOLD_MS,
  PARTY_FINALE_DROP_MS,
  PARTY_LATE_DROP_MS,
  PARTY_OPENING_DROP_MS,
  PARTY_RESCUE_HP_THRESHOLD,
  applyPartyPickupEffect,
  createPartyEventSnapshot,
  handlePartyCrateBroken,
  pickPartyEventSchedule,
  resetPartyEntityState,
  spawnBarrelFiestaProps,
  spawnPartyCrate,
  stepPartyCrates,
  stepPartyEntityTimers,
  stepPartyPickups,
  stepPartyProps,
} from './partyItems';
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
  getCenteredRect,
  rectsOverlap,
  toCrateSnapshot,
  toDeployableSnapshot,
  toEntitySnapshot,
  toHazardSnapshot,
  toJumpPadSnapshot,
  toPickupSnapshot,
  toProjectileSnapshot,
  toPropSnapshot,
  type CombatContext,
  type PlatformRuntimeState,
  type RuntimeCrate,
  type RuntimeDeployable,
  type RuntimeEntity,
  type RuntimeHazard,
  type RuntimeJumpPad,
  type RuntimePickup,
  type RuntimeProjectile,
  type RuntimeProp,
  type WorldBounds,
} from './runtime';
import {
  applyDamageToEntity,
  damageCrate,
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
  private ruleMode: PvpRuleMode;
  private rules: Readonly<PvpModeRules>;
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
  private crates: RuntimeCrate[] = [];
  private pickups: RuntimePickup[] = [];
  private props: RuntimeProp[] = [];
  private stats: MatchStats = createEmptyMatchStats();
  private winner: TeamSide | 'draw' | null = null;
  private endReason: MatchEndReason = null;
  private projSeq = 1;
  private deploySeq = 1;
  private crateSeq = 1;
  private pickupSeq = 1;
  private propSeq = 1;
  private nextCrateDropMs = PARTY_OPENING_DROP_MS;
  private openingDropDone = false;
  private partyEvent: PartyEventSnapshot | null = null;
  private partyEventQueue: PartyEventId[] = [];
  private event1Triggered = false;
  private event2Triggered = false;
  private gravityScale = 1;
  private turboMayhemActive = false;
  private bounds: WorldBounds;

  constructor(config: GameConfig, events: EventQueue) {
    this.ruleMode = config.pvpRuleMode === 'party' ? 'party' : 'classic';
    this.rules = this.ruleMode === 'party' ? PVP_PARTY_RULES : PVP_RULES;
    this.arena = getPvpArena(config.pvpArenaId);
    this.opponentType = config.pvpOpponentType ?? 'ai';
    this.aiDifficulty = config.aiDifficulty ?? 'normal';
    this.skipCountdown = Boolean(config.skipCountdown);
    this.bestOf = config.pvpBestOf === 3 ? 3 : 1;
    this.roundsToWin = this.bestOf === 3 ? 2 : 1;
    this.rng = createRng(config.seed);
    this.events = events;
    this.timeRemainingMs = this.rules.timeLimitSec * 1000;
    if (this.ruleMode === 'party') {
      this.partyEventQueue = pickPartyEventSchedule(this.rng);
      this.nextCrateDropMs = PARTY_OPENING_DROP_MS;
      this.openingDropDone = false;
    }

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

    // PVP strict invariants: zero reserve ammo, fixed non-regenerable shields (3 classic / 4 party).
    this.p1 = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: bp1,
      x: this.arena.p1SpawnX,
      groundY: this.arena.groundY,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: this.rules.shieldCharges,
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
      maxShieldCharges: this.rules.shieldCharges,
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
    ent.shieldCharges = this.rules.shieldCharges;
    ent.maxShieldCharges = this.rules.shieldCharges;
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
    resetPartyEntityState(ent);
  }

  private resetForNextRound(): void {
    this.roundNumber += 1;
    this.timeRemainingMs = this.rules.timeLimitSec * 1000;
    this.suddenDeath = false;
    this.slowMoScale = 1;
    this.slowMoTimerMs = 0;
    this.hitstopMs = 0;
    this.pendingRoundOutcome = null;
    this.projectiles = [];
    this.deployables = [];
    this.crates = [];
    this.pickups = [];
    this.props = [];
    this.partyEvent = null;
    this.gravityScale = 1;
    this.turboMayhemActive = false;
    this.event1Triggered = false;
    this.event2Triggered = false;
    if (this.ruleMode === 'party') {
      this.partyEventQueue = pickPartyEventSchedule(this.rng);
      this.nextCrateDropMs = PARTY_OPENING_DROP_MS;
      this.openingDropDone = false;
    }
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

  private activatePartyEvent(id: PartyEventId): void {
    const evt = createPartyEventSnapshot(id);
    this.partyEvent = evt;
    this.gravityScale = id === 'moon_bounce' ? 0.58 : 1;
    this.turboMayhemActive = id === 'turbo_mayhem';
    this.stats.partyEventsTriggered = (this.stats.partyEventsTriggered ?? 0) + 1;

    this.events.emitVfx('hit_text', this.bounds.worldWidth * 0.5, 190, {
      text: evt.name,
      color: evt.color,
      intensity: 1.45,
    });
    this.events.emitVfx('shockwave', this.bounds.worldWidth * 0.5, this.bounds.groundY * 0.55, {
      radius: 260,
      color: evt.color,
      intensity: 1.15,
      durationMs: 420,
    });

    if (id === 'airdrop_bonanza') {
      const xs = [
        this.bounds.worldWidth * 0.24,
        this.bounds.worldWidth * 0.5,
        this.bounds.worldWidth * 0.76,
      ];
      spawnPartyCrate(this.crates, this.bounds, this.rng, () => `crate_${this.crateSeq++}`, this.events, {
        x: xs[0],
        tier: 'mystery',
        allowOverflow: true,
      });
      spawnPartyCrate(this.crates, this.bounds, this.rng, () => `crate_${this.crateSeq++}`, this.events, {
        x: xs[1],
        tier: 'golden',
        allowOverflow: true,
      });
      spawnPartyCrate(this.crates, this.bounds, this.rng, () => `crate_${this.crateSeq++}`, this.events, {
        x: xs[2],
        tier: 'mystery',
        allowOverflow: true,
      });
      this.events.emitAudio('party_jackpot', { volume: 0.72, pitch: 1.05 });
    } else if (id === 'barrel_fiesta') {
      spawnBarrelFiestaProps(this.props, this.bounds, this.rng, () => `prop_${this.propSeq++}`);
      this.events.emitAudio('party_drop', { volume: 0.78, pitch: 0.86 });
    } else if (id === 'moon_bounce') {
      this.events.emitAudio('party_boing', { volume: 0.78, pitch: 0.9 });
    } else if (id === 'turbo_mayhem') {
      this.p1.weaponHeat = 0;
      this.p2.weaponHeat = 0;
      this.events.emitAudio('overdrive_activate', { volume: 0.78, pitch: 1.2 });
    } else if (id === 'finale_frenzy') {
      this.nextCrateDropMs = Math.min(this.nextCrateDropMs, 400);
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
      crates: this.crates,
      props: this.props,
      secretDoor: null,
      platforms: this.platforms,
      bounds: this.bounds,
      stats: this.stats,
      suddenDeath: this.suddenDeath,
      hasShieldRule: this.rules.hasShield,
      deployables: this.deployables,
      gravityScale: this.gravityScale,
      partyMode: this.ruleMode === 'party',
      turboMayhemActive: this.turboMayhemActive,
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
      onCrateBroken: (crate, breaker) => {
        if (this.ruleMode !== 'party') return;
        const resolvedBreaker = breaker && breaker.alive ? breaker : this.p1;
        const opponent = resolvedBreaker.id === this.p1.id ? this.p2 : this.p1;
        handlePartyCrateBroken(
          this.buildCombatContext(),
          crate,
          resolvedBreaker,
          opponent,
          this.pickups,
          () => `pickup_${this.pickupSeq++}`,
        );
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
            this.props,
            this.ruleMode === 'party' ? this.crates : [],
            this.ruleMode === 'party' ? this.pickups : [],
            this.ruleMode === 'party' ? this.deployables : [],
            this.ruleMode === 'party',
          );

    const partySpeedBonus =
      this.ruleMode === 'party' && this.partyEvent?.id === 'finale_frenzy' ? 1.12 : 1;

    // Party mode: event timers, scheduled events, and recurring crate drops.
    if (this.ruleMode === 'party' && !this.pendingRoundOutcome) {
      if (this.partyEvent) {
        this.partyEvent.remainingMs = Math.max(0, this.partyEvent.remainingMs - simDtMs);
        if (this.partyEvent.remainingMs <= 0) {
          this.partyEvent = null;
          this.gravityScale = 1;
          this.turboMayhemActive = false;
        }
      }

      if (!this.suddenDeath) {
        if (!this.event1Triggered && this.timeRemainingMs <= PARTY_EVENT_1_THRESHOLD_MS) {
          this.event1Triggered = true;
          const evId = this.partyEventQueue[0];
          if (evId) this.activatePartyEvent(evId);
        } else if (!this.event2Triggered && this.timeRemainingMs <= PARTY_EVENT_2_THRESHOLD_MS) {
          this.event2Triggered = true;
          const evId = this.partyEventQueue[1];
          if (evId) this.activatePartyEvent(evId);
        }
      }

      this.nextCrateDropMs -= simDtMs;
      if (this.nextCrateDropMs <= 0) {
        if (!this.openingDropDone) {
          this.openingDropDone = true;
          spawnPartyCrate(
            this.crates,
            this.bounds,
            this.rng,
            () => `crate_${this.crateSeq++}`,
            this.events,
            { x: this.bounds.worldWidth * 0.34, tier: 'mystery', allowOverflow: true },
          );
          spawnPartyCrate(
            this.crates,
            this.bounds,
            this.rng,
            () => `crate_${this.crateSeq++}`,
            this.events,
            { x: this.bounds.worldWidth * 0.66, tier: 'mystery', allowOverflow: true },
          );
        } else {
          spawnPartyCrate(
            this.crates,
            this.bounds,
            this.rng,
            () => `crate_${this.crateSeq++}`,
            this.events,
            { collector: this.p1, opponent: this.p2 },
          );
        }
        if (this.partyEvent?.id === 'finale_frenzy') {
          this.nextCrateDropMs = PARTY_FINALE_DROP_MS;
        } else if (!this.suddenDeath && this.timeRemainingMs <= 30000) {
          this.nextCrateDropMs = PARTY_LATE_DROP_MS;
        } else {
          this.nextCrateDropMs = 6500 + this.rng() * 2000;
        }
      }
    }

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
      if (this.ruleMode === 'party') {
        stepPartyEntityTimers(ctx, ent, this.entities, simDtMs);
      }
      // Only cryo chill decay ticks in PVP; overdrive stays locked at 0.
      ent.overdriveGauge = 0;
      stepCryoAndOverdrive(ctx, ent, simDtMs);
      if (!this.pendingRoundOutcome) {
        stepShield(ctx, ent, input, simDtMs);
      }
      applyHorizontalMovement(ent, moveDir, dtSec, canControl, this.platforms, partySpeedBonus);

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
        this.gravityScale,
      );
    }

    if (!this.pendingRoundOutcome) {
      stepUpdraftVents(this.hazards, this.entities, dtSec, this.events);
      stepJumpPads(this.jumpPads, this.entities, simDtMs, this.events);
      stepDeployables(ctx, simDtMs);
    }

    resolveEntityCollisions(this.entities, null, dtSec, this.bounds, {
      onContactDamage: (atk, def, dmg, kx, ky, reason, flip) => {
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
          flip,
        });
      },
    });

    stepProjectiles(ctx, dtSec);
    if (!this.pendingRoundOutcome) {
      stepHazards(ctx, this.hazards, this.entities, simDtMs);
    }

    // Party mode: crates, ram-to-break, pickups, emergency rescue airdrop, and fiesta barrels.
    if (this.ruleMode === 'party' && !this.pendingRoundOutcome) {
      // Emergency rescue airdrop once per fighter per round below 30% HP.
      for (const fighter of [this.p1, this.p2]) {
        if (
          !fighter.emergencyDropTriggered &&
          fighter.alive &&
          fighter.hp / Math.max(1, fighter.maxHp) < PARTY_RESCUE_HP_THRESHOLD
        ) {
          fighter.emergencyDropTriggered = true;
          const dropTier = this.rng() < 0.5 ? 'mystery' : 'golden';
          const dropX = clamp(
            fighter.x,
            this.bounds.wallInset + 72,
            this.bounds.worldWidth - this.bounds.wallInset - 72,
          );
          spawnPartyCrate(
            this.crates,
            this.bounds,
            this.rng,
            () => `crate_${this.crateSeq++}`,
            this.events,
            { x: dropX, tier: dropTier, allowOverflow: true },
          );
          this.events.emitVfx('hit_text', dropX, 140, {
            text: '救援空投!',
            color: '#ffd06b',
            intensity: 1.35,
          });
          this.events.emitAudio('party_drop', { volume: 0.78, pitch: 1.12 });
        }
      }

      stepPartyCrates(this.crates, this.platforms, this.bounds, dtSec, this.events);

      // Driving into any crate shatters it immediately, crediting the rammer.
      for (let ci = this.crates.length - 1; ci >= 0; ci--) {
        const crate = this.crates[ci]!;
        const cRect = getCenteredRect(crate.x, crate.y, crate.width, crate.height);
        for (const fighter of [this.p1, this.p2]) {
          if (!fighter.alive) continue;
          const fw = fighter.width * fighter.sizeScale;
          const fh = fighter.height * fighter.sizeScale;
          const fRect = getCenteredRect(fighter.x, fighter.y + fighter.height - fh, fw, fh);
          if (rectsOverlap(fRect, cRect)) {
            damageCrate(ctx, crate, Math.max(crate.hp, 999), fighter);
            break;
          }
        }
      }

      stepPartyPickups(this.pickups, this.platforms, this.bounds, dtSec, this.gravityScale);

      // Both fighters collect pickups independently.
      for (let pi = this.pickups.length - 1; pi >= 0; pi--) {
        const pickup = this.pickups[pi]!;
        let collector: RuntimeEntity | null = null;
        for (const fighter of [this.p1, this.p2]) {
          if (!fighter.alive) continue;
          const fw = fighter.width * fighter.sizeScale;
          const fh = fighter.height * fighter.sizeScale;
          const fCy = fighter.y + fighter.height - fh * 0.5;
          const hitRadius = Math.max(fw, fh) * 0.45 + pickup.radius;
          if (Math.hypot(fighter.x - pickup.x, fCy - pickup.y) <= hitRadius) {
            collector = fighter;
            break;
          }
        }
        if (!collector) continue;
        this.pickups.splice(pi, 1);
        const opponent = collector.id === this.p1.id ? this.p2 : this.p1;
        if (collector.team === 'p2') {
          this.stats.p2PickupsCollected = (this.stats.p2PickupsCollected ?? 0) + 1;
        } else {
          this.stats.pickupsCollected += 1;
        }
        applyPartyPickupEffect(ctx, collector, opponent, pickup.kind, pickup.x, pickup.y);
      }

      if (this.props.length > 0) {
        stepPartyProps(ctx, this.props, this.platforms, this.hazards, this.entities, dtSec, simDtMs);
      }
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
          this.timeRemainingMs = this.rules.suddenDeathSec * 1000;
          if (this.ruleMode === 'party') {
            this.activatePartyEvent('finale_frenzy');
          }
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
      props: this.ruleMode === 'party' ? this.props.map(toPropSnapshot) : [],
      entities: this.entities.map(toEntitySnapshot),
      boss: null,
      projectiles: this.projectiles.map(toProjectileSnapshot),
      pickups: this.ruleMode === 'party' ? this.pickups.map(toPickupSnapshot) : [],
      crates: this.ruleMode === 'party' ? this.crates.map(toCrateSnapshot) : [],
      secretDoor: null,
      vfxEvents: stepEvts.vfx,
      audioEvents: stepEvts.audio,
      winner: this.winner,
      endReason: this.endReason,
      stats: { ...this.stats },
      deployables: this.deployables.map(toDeployableSnapshot),
      ...(this.ruleMode === 'party'
        ? {
            partyEvent: this.partyEvent ? { ...this.partyEvent } : null,
            gravityScale: this.gravityScale,
          }
        : {}),
      rules: {
        allowPickups: this.rules.allowPickups,
        allowCrates: this.rules.allowCrates,
        hasReserveAmmo: this.rules.hasReserveAmmo,
        hasShield: this.rules.hasShield,
        shieldCharges: this.rules.shieldCharges,
        timeLimitSec: this.rules.timeLimitSec,
        suddenDeathSec: this.rules.suddenDeathSec,
        pvpRuleMode: this.ruleMode,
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
