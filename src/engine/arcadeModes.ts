import {
  DEFAULT_GROUND_Y,
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  PVE_RULES,
  cloneBlueprint,
  createNeutralInput,
  evaluatePlatforms,
  getPlatformSurfaceY,
  getPveStage,
  hasPartMilestone,
  rollChipDraftChoices,
  type ActiveChipSnapshot,
  type BossRushGrade,
  type ChipDraftSnapshot,
  type DailyMutatorId,
  type EnemyArchetype,
  type GameConfig,
  type GamePhase,
  type GameSnapshot,
  type InputState,
  type MatchEndReason,
  type MatchStats,
  type PickupKind,
  type PlatformDef,
  type PveStageDef,
  type PveStageId,
  type StagePropDef,
  type TeamSide,
  type TestRangeMetricsSnapshot,
  type TutorialStepSnapshot,
} from '@shared/index';
import { computeEnemyInput, createEnemyEntity, createRuntimeBoss, stepBoss } from './enemies';
import {
  applyHorizontalMovement,
  createRuntimeJumpPads,
  resolveEntityCollisions,
  stepDash,
  stepEntityPhysics,
  stepJumpPads,
  stepUpdraftVents,
  tryDash,
  tryJump,
} from './physics';
import {
  addOrStackActiveChip,
  createRuntimeHazards,
  createRuntimeProps,
  findSupportPlatformIdx,
  getComboScrapMult,
  rollRandomEliteKind,
  rollSmartPickupKind,
  stepHazards,
} from './pveMode';
import {
  EventQueue,
  GRAVITY,
  MAX_FALL_SPEED,
  clamp,
  createEmptyMatchStats,
  createRng,
  createRuntimeEntity,
  getCenteredRect,
  getTopLeftRect,
  rectsOverlap,
  toBossSnapshot,
  toCrateSnapshot,
  toDeployableSnapshot,
  toEntitySnapshot,
  toHazardSnapshot,
  toJumpPadSnapshot,
  toPickupSnapshot,
  toProjectileSnapshot,
  toPropSnapshot,
  type CombatContext,
  type RuntimeBoss,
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
  applyChipImmediateEffect,
  applyDamageToBoss,
  applyDamageToEntity,
  damageProp,
  detonateBarrel,
  stepActiveMelee,
  stepCryoAndOverdrive,
  stepDeployables,
  stepEntityTimers,
  stepProjectiles,
  stepShield,
  triggerDashEffects,
  triggerHardLandingShock,
  tryActivateOverdrive,
  tryFirePrimary,
  tryTriggerSecondary,
  updateComboRank,
} from './weapons';

const BOSS_INTRO_MS = 1000;
const CRATE_WIDTH = 44;
const CRATE_HEIGHT = 44;
const CRATE_MAX_HP = 35;
const PICKUP_LIFE_MS = 16000;
const ENDLESS_SKIP_CHIP_ID = '__skip__';
const BOSS_RUSH_ORDER: readonly PveStageId[] = [
  'ruins',
  'foundry',
  'fortress',
  'glacier',
  'orbital',
];
const ENDLESS_ENEMY_POOL: readonly EnemyArchetype[] = [
  'scout_bot',
  'saw_roller',
  'mortar_buggy',
  'shield_bruiser',
  'flamer_walker',
  'plasma_drone',
  'sniper_mech',
  'cryo_bomber',
];

const BOSS_RUSH_HP_SCALES: readonly number[] = [0.88, 0.9, 0.92, 0.95, 0.98];

function getEndlessWaveScales(wave: number): {
  hpScale: number;
  dmgScale: number;
  bossHpScale: number;
} {
  return {
    hpScale: 0.88 + wave * 0.2 + Math.max(0, wave - 5) * 0.14,
    dmgScale: 0.85 + wave * 0.075 + Math.max(0, wave - 8) * 0.06,
    bossHpScale: 0.9 + Math.floor(wave / 5) * 0.42,
  };
}

function computeBossRushGrade(durationSec: number): BossRushGrade {
  if (durationSec <= 145) return 'S+';
  if (durationSec <= 195) return 'S';
  if (durationSec <= 265) return 'A';
  if (durationSec <= 350) return 'B';
  return 'C';
}

function mapBossRushGradeToMatchGrade(grade: BossRushGrade): 'S' | 'A' | 'B' | 'C' {
  return grade === 'S+' ? 'S' : grade;
}

function clearTransientStates(ent: RuntimeEntity): void {
  ent.flags.burningTimerMs = 0;
  ent.burnDpsActive = 0;
  ent.burnTickAccumMs = 0;
  ent.flags.stunnedTimerMs = 0;
  ent.flags.flipped = false;
  ent.flipDurationMs = 0;
  ent.flipElapsedMs = 0;
  ent.flags.flipProgress = 0;
  ent.tiltAngle = 0;
  ent.flags.hooked = false;
  ent.hookedTimerMs = 0;
  ent.flags.meleeActive = false;
  ent.flags.dashing = false;
  ent.dashTimerMs = 0;
  ent.meleeTimerMs = 0;
  ent.cryoSlowTimerMs = 0;
  ent.flags.chilled = false;
  ent.weaponHeat = 0;
  ent.hazardInvulnMs = 0;
  ent.coyoteTimerMs = 110;
}

function stepFloatingPickups(
  pickups: RuntimePickup[],
  platforms: readonly PlatformDef[],
  bounds: WorldBounds,
  player: RuntimeEntity,
  dtSec: number,
  onCollect: (p: RuntimePickup) => void,
): void {
  const dtMs = dtSec * 1000;
  for (let i = pickups.length - 1; i >= 0; i--) {
    const p = pickups[i]!;
    p.ageMs += dtMs;
    p.bobPhase += dtSec * 4.5;
    p.lifeRatio = clamp(1 - p.ageMs / p.maxLifeMs, 0, 1);
    if (p.ageMs >= p.maxLifeMs) {
      pickups.splice(i, 1);
      continue;
    }

    if (p.grounded && p.standingPlatformIdx >= 0) {
      const carrier = platforms[p.standingPlatformIdx];
      if (carrier && !carrier.broken) {
        p.x = clamp(
          p.x + ((carrier.vx ?? 0) + (carrier.conveyorSpeed ?? 0)) * dtSec,
          48,
          bounds.worldWidth - 48,
        );
        if (p.x >= carrier.x && p.x <= carrier.x + carrier.width) {
          p.y = getPlatformSurfaceY(carrier, p.x) - p.radius;
        } else {
          p.standingPlatformIdx = -1;
          p.grounded = false;
        }
      } else {
        p.standingPlatformIdx = -1;
        p.grounded = false;
      }
    }

    if (!p.grounded) {
      const prevBottom = p.y + p.radius;
      p.vy = Math.min(720, p.vy + GRAVITY * 0.8 * dtSec);
      p.y += p.vy * dtSec;
      const newBottom = p.y + p.radius;
      for (let pIdx = 0; pIdx < platforms.length; pIdx++) {
        const plat = platforms[pIdx]!;
        if (plat.broken) continue;
        const surfY = getPlatformSurfaceY(plat, p.x);
        if (p.x >= plat.x && p.x <= plat.x + plat.width && p.vy >= 0 && prevBottom <= surfY + 10 && newBottom >= surfY) {
          p.y = surfY - p.radius;
          p.vy = 0;
          p.grounded = true;
          p.standingPlatformIdx = pIdx;
          break;
        }
      }
      if (p.y + p.radius >= bounds.groundY) {
        p.y = bounds.groundY - p.radius;
        p.vy = 0;
        p.grounded = true;
        p.standingPlatformIdx = -1;
      }
    }

    if (player.alive) {
      const targetY = player.y + player.height * 0.5;
      const dist = Math.hypot(p.x - player.x, p.y - targetY);
      if (dist <= p.radius + Math.max(player.width, player.height) * 0.52) {
        onCollect(p);
        pickups.splice(i, 1);
      }
    }
  }
}

function stepArenaPropsShared(
  ctx: CombatContext,
  props: RuntimeProp[],
  entities: RuntimeEntity[],
  boss: RuntimeBoss | null,
  hazards: RuntimeHazard[],
  platforms: readonly PlatformDef[],
  bounds: WorldBounds,
  dtSec: number,
  dtMs: number,
): void {
  for (const prop of props) {
    prop.hitFlash = Math.max(0, prop.hitFlash - dtSec * 6);
    prop.muzzleFlash = Math.max(0, prop.muzzleFlash - dtSec * 9);
    if (!prop.alive) {
      prop.destroyAgeMs += dtMs;
      continue;
    }

    if (prop.kind === 'barrel' && prop.chainDetonateTimerMs !== null) {
      prop.chainDetonateTimerMs -= dtMs;
      prop.hitFlash = 1;
      if (prop.chainDetonateTimerMs <= 0) {
        detonateBarrel(ctx, prop, null);
        continue;
      }
    }

    if (
      (prop.kind === 'barrel' || prop.kind === 'barricade') &&
      (!prop.grounded || prop.y + prop.height < bounds.groundY - 1)
    ) {
      const prevBottom = prop.y + prop.height;
      prop.vy = Math.min(MAX_FALL_SPEED, prop.vy + GRAVITY * dtSec);
      prop.y += prop.vy * dtSec;
      const newBottom = prop.y + prop.height;
      const cx = prop.x + prop.width * 0.5;
      for (let i = 0; i < platforms.length; i++) {
        const plat = platforms[i]!;
        if (plat.broken) continue;
        if (cx < plat.x || cx > plat.x + plat.width) continue;
        const surfY = getPlatformSurfaceY(plat, cx);
        if (prop.vy >= 0 && prevBottom <= surfY + 12 && newBottom >= surfY) {
          prop.y = surfY - prop.height;
          prop.vy = 0;
          prop.grounded = true;
          prop.standingPlatformIdx = i;
          break;
        }
      }
      if (prop.y + prop.height >= bounds.groundY) {
        prop.y = bounds.groundY - prop.height;
        prop.vy = 0;
        prop.grounded = true;
        prop.standingPlatformIdx = -1;
      }
    }

    if (prop.kind === 'barrel') {
      const bRect = getTopLeftRect(prop.x, prop.y, prop.width, prop.height);
      for (const h of hazards) {
        if (!h.active || h.def.kind === 'updraft_vent') continue;
        const hRect = getTopLeftRect(h.x, h.y, h.width, h.height);
        if (rectsOverlap(bRect, hRect)) {
          damageProp(ctx, prop, Math.max(60, h.def.damage * 3) * dtSec, null);
          break;
        }
      }
      if (!prop.alive) continue;
      for (const ent of entities) {
        if (!ent.alive) continue;
        if (!(ent.flags.dashing || (ent.isPlayer && Math.abs(ent.vx) >= 240))) continue;
        if (rectsOverlap(getCenteredRect(ent.x, ent.y, ent.width, ent.height), bRect)) {
          damageProp(ctx, prop, Math.max(prop.hp, 32), ent);
          break;
        }
      }
      if (!prop.alive) continue;
      if (boss && boss.alive) {
        if (
          rectsOverlap(getCenteredRect(boss.x, boss.y, boss.width, boss.height), bRect) &&
          (boss.attackState === 'charge' || boss.attackState === 'slam' || Math.abs(boss.vx) >= 130)
        ) {
          damageProp(ctx, prop, prop.hp, null);
        }
      }
    }
  }
}

function applyPickedPickup(
  player: RuntimeEntity,
  p: RuntimePickup,
  stats: MatchStats,
  events: EventQueue,
): void {
  stats.pickupsCollected += 1;
  player.score += 15;
  stats.score = Math.round(player.score);
  let label = '';
  let color = '#ffe066';
  switch (p.kind) {
    case 'ammo': {
      const maxReserve = player.stats.magSize * PVE_RULES.maxReserveMags;
      player.reserveAmmo = Math.min(maxReserve, player.reserveAmmo + p.value);
      player.ammo = player.maxAmmo;
      label = `+${p.value} AMMO`;
      color = '#ffe066';
      break;
    }
    case 'repair':
      player.hp = Math.min(player.maxHp, player.hp + p.value);
      label = `+${p.value} HP`;
      color = '#6ef58f';
      break;
    case 'overcharge':
      player.flags.overchargeTimerMs = Math.max(player.flags.overchargeTimerMs, 8000);
      label = 'OVERCHARGE';
      color = '#ff9d2e';
      break;
    case 'rapid_fire':
      player.flags.rapidFireTimerMs = Math.max(player.flags.rapidFireTimerMs, 8000);
      label = 'RAPID FIRE';
      color = '#5ee3ff';
      break;
    case 'scrap':
      stats.scrapEarned += p.value;
      label = `+${p.value} SCRAP`;
      color = '#ffd452';
      break;
  }
  events.emitVfx('pickup', p.x, p.y, { radius: 34, color });
  events.emitVfx('hit_text', player.x, player.y - 18, { text: label, color });
  events.emitAudio('pickup', { volume: 0.72 });
}

function createArenaCrates(stage: PveStageDef, platforms: readonly PlatformDef[], seqStart: () => number): RuntimeCrate[] {
  const defs = stage.bossArena?.crateSpawns ?? [];
  return defs.map((cs) => {
    const bottomY = cs.y + CRATE_HEIGHT;
    const platIdx = findSupportPlatformIdx(cs.x, bottomY, platforms);
    return {
      id: `crate_${seqStart()}`,
      x: cs.x,
      y: cs.y,
      width: CRATE_WIDTH,
      height: CRATE_HEIGHT,
      hp: CRATE_MAX_HP,
      maxHp: CRATE_MAX_HP,
      hitFlash: 0,
      dropHint: cs.guaranteed ?? 'mystery',
      guaranteed: cs.guaranteed,
      vy: 0,
      grounded: platIdx >= 0 || Math.abs(bottomY - stage.groundY) <= 10,
      standingPlatformIdx: platIdx,
    };
  });
}

function createStandardContactCallbacks(
  getCtx: () => CombatContext,
  bossDamageScale: number,
) {
  return {
    onContactDamage: (
      atk: RuntimeEntity,
      def: RuntimeEntity,
      dmg: number,
      kx: number,
      ky: number,
      reason: 'ram' | 'saw',
    ) => {
      const ctx = getCtx();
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
    onBossContact: (_boss: RuntimeBoss, victim: RuntimeEntity, dmg: number, kx: number) => {
      applyDamageToEntity(getCtx(), victim, dmg * bossDamageScale, null, {
        knockX: kx,
        knockY: -220,
        stunMs: 260,
      });
    },
    onBossHitByEntity: (
      atk: RuntimeEntity,
      boss: RuntimeBoss,
      dmg: number,
      hitX: number,
      hitY: number,
      reason: 'ram' | 'saw',
    ) => {
      const sawShred =
        reason === 'saw' &&
        atk.blueprint.chassisId === 'chassis_saw_wheel' &&
        hasPartMilestone(atk.blueprint, 'chassis', 1);
      const spikeRam =
        reason === 'ram' &&
        atk.blueprint.hullId === 'hull_spike' &&
        hasPartMilestone(atk.blueprint, 'hull', 1);
      applyDamageToBoss(
        getCtx(),
        boss,
        dmg,
        atk,
        hitX,
        hitY,
        sawShred || spikeRam ? 0.35 : reason === 'ram' ? 0.25 : 0.12,
      );
    },
  };
}

// =============================================================================
// 1. Endless Survival Arena (无尽波次大擂台)
// =============================================================================
export class EndlessModeState {
  readonly mode = 'endless' as const;
  private stage: PveStageDef;
  private rng: () => number;
  private events: EventQueue;
  private dailyMutators: DailyMutatorId[];
  private gravityScale: number;

  private tick = 0;
  private timeMs = 0;
  private phase: GamePhase = 'playing';
  private phaseTimerMs = 0;
  private waveNumber = 1;
  private cameraShake = 0;
  private hitstopMs = 0;
  private slowMoTimerMs = 0;
  private slowMoScale = 1;

  private basePlatforms: PlatformDef[];
  private platforms: PlatformDef[];
  private jumpPads: RuntimeJumpPad[];
  private props: RuntimeProp[];
  private hazards: RuntimeHazard[];
  private entities: RuntimeEntity[];
  private player: RuntimeEntity;
  private boss: RuntimeBoss | null = null;
  private bossStageDef: PveStageDef | null = null;
  private projectiles: RuntimeProjectile[] = [];
  private deployables: RuntimeDeployable[] = [];
  private pickups: RuntimePickup[] = [];
  private crates: RuntimeCrate[] = [];
  private pendingSpawns: Array<{ archetype: EnemyArchetype; x: number; delayMs: number }> = [];
  private chipDraft: ChipDraftSnapshot | null = null;
  private activeChips: ActiveChipSnapshot[] = [];
  private stats: MatchStats = createEmptyMatchStats();
  private winner: TeamSide | 'draw' | null = null;
  private endReason: MatchEndReason = null;

  private entitySeq = 1;
  private projSeq = 1;
  private deploySeq = 1;
  private crateSeq = 1;
  private pickupSeq = 1;
  private bounds: WorldBounds;

  constructor(config: GameConfig, events: EventQueue) {
    this.stage = getPveStage(config.pveStageId);
    this.rng = createRng(config.seed);
    this.events = events;
    this.dailyMutators = config.dailyMutators ? [...config.dailyMutators] : [];
    this.gravityScale = this.dailyMutators.includes('low_gravity') ? 0.62 : 1;

    this.bounds = {
      worldWidth: LOGICAL_WIDTH,
      worldHeight: LOGICAL_HEIGHT,
      groundY: this.stage.groundY,
      wallInset: 40,
      unlockRightWall: false,
    };

    const arena = this.stage.bossArena;
    this.basePlatforms = (
      arena?.platforms ?? [
        { id: 'end_l', x: 160, y: 492, width: 250, height: 22, oneWay: true, kind: 'steel' },
        { id: 'end_c', x: 490, y: 402, width: 300, height: 22, oneWay: true, kind: 'bridge' },
        { id: 'end_r', x: 870, y: 492, width: 250, height: 22, oneWay: true, kind: 'steel' },
      ]
    ).map((p) => ({ ...p }));
    this.platforms = evaluatePlatforms(this.basePlatforms, 0);
    this.jumpPads = createRuntimeJumpPads(arena?.jumpPads);
    this.props = createRuntimeProps(arena?.props, this.platforms, this.bounds.groundY);
    this.hazards = createRuntimeHazards(arena?.hazards ?? []);
    this.crates = createArenaCrates(this.stage, this.platforms, () => this.crateSeq++);

    this.player = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: cloneBlueprint(config.playerBlueprint),
      x: 240,
      groundY: this.bounds.groundY,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    if (this.dailyMutators.includes('glass_cannon')) {
      this.player.maxHp = Math.max(40, Math.round(this.player.maxHp * 0.75));
      this.player.hp = this.player.maxHp;
    }
    this.player.reserveAmmo = this.player.stats.magSize * PVE_RULES.startingReserveMags;
    this.entities = [this.player];
    this.stats.waveReached = 1;
    this.spawnWave(1);
  }

  private spawnWave(wave: number): void {
    this.waveNumber = wave;
    this.stats.waveReached = Math.max(this.stats.waveReached ?? 0, wave);
    this.player.lastStandAvailable = true;
    this.pendingSpawns = [];
    this.boss = null;
    this.bossStageDef = null;

    // Refill crates & barrels smoothly on each new wave.
    if (this.crates.length === 0) {
      this.crates = createArenaCrates(this.stage, this.platforms, () => this.crateSeq++);
    }
    if (this.props.filter((p) => p.kind === 'barrel' && p.alive).length < 2 && this.stage.bossArena?.props) {
      this.props = createRuntimeProps(this.stage.bossArena.props, this.platforms, this.bounds.groundY);
    }

    const isBossWave = wave % 5 === 0;
    const { hpScale, dmgScale, bossHpScale } = getEndlessWaveScales(wave);

    if (isBossWave) {
      const bossIdx = (Math.floor(wave / 5) - 1) % BOSS_RUSH_ORDER.length;
      const bossStage = getPveStage(BOSS_RUSH_ORDER[bossIdx]);
      this.bossStageDef = bossStage;
      this.boss = createRuntimeBoss(
        bossStage.boss,
        this.bounds.worldWidth,
        this.bounds.groundY,
        bossHpScale,
        dmgScale,
      );
      this.events.emitAudio('boss_warning', { volume: 0.9 });
      this.events.emitVfx('boss_roar', this.boss.x, this.boss.y + this.boss.height * 0.45, {
        radius: 190,
        color: this.boss.accentColor,
        intensity: 1.35,
      });
      this.pendingSpawns.push(
        { archetype: 'scout_bot', x: 980, delayMs: 2200 },
        { archetype: 'plasma_drone', x: 260, delayMs: 3600 },
      );
    } else {
      const count = 3 + Math.min(7, wave);
      for (let i = 0; i < count; i++) {
        const maxPoolIdx = Math.min(ENDLESS_ENEMY_POOL.length, 3 + Math.floor(wave * 0.9));
        const archetype = ENDLESS_ENEMY_POOL[Math.floor(this.rng() * maxPoolIdx) % maxPoolIdx]!;
        const x = i % 2 === 0 ? 960 + (this.rng() * 190) : 130 + (this.rng() * 200);
        const clampedX = Math.abs(x - this.player.x) < 180 ? (this.player.x > 640 ? 180 : 1080) : x;
        if (i < 2) {
          this.spawnEnemy(archetype, clampedX, hpScale, dmgScale);
        } else {
          this.pendingSpawns.push({ archetype, x: clampedX, delayMs: (i - 1) * 950 });
        }
      }
    }

    this.events.emitVfx('hit_text', LOGICAL_WIDTH * 0.5, 220, {
      text: isBossWave ? `WAVE ${wave} · BOSS` : `WAVE ${wave}`,
      color: isBossWave ? '#ff5b4d' : '#ffe066',
      intensity: 1.4,
    });
  }

  private spawnEnemy(archetype: EnemyArchetype, x: number, hpScale: number, dmgScale: number): void {
    const eliteChance = this.dailyMutators.includes('elite_surge')
      ? 1
      : Math.min(0.65, 0.08 * Math.max(0, this.waveNumber - 1));
    const eliteKind = this.rng() < eliteChance ? rollRandomEliteKind(this.rng) : undefined;
    const enemy = createEnemyEntity(
      `end_e_${this.entitySeq++}`,
      archetype,
      clamp(x, 100, this.bounds.worldWidth - 100),
      this.bounds.groundY,
      hpScale,
      dmgScale,
      undefined,
      eliteKind,
    );
    this.entities.push(enemy);
  }

  private spawnPickup(x: number, y: number, kind: PickupKind): void {
    const value =
      kind === 'scrap'
        ? 12
        : kind === 'ammo'
          ? this.player.stats.magSize * 2
          : kind === 'repair'
            ? Math.round(this.player.maxHp * 0.35)
            : 8000;
    this.pickups.push({
      id: `end_p_${this.pickupSeq++}`,
      kind,
      x: clamp(x, 60, this.bounds.worldWidth - 60),
      y,
      vy: -220,
      radius: 17,
      value,
      bobPhase: this.rng() * Math.PI * 2,
      lifeRatio: 1,
      grounded: false,
      ageMs: 0,
      maxLifeMs: PICKUP_LIFE_MS,
      standingPlatformIdx: -1,
    });
  }

  private buildCombatContext(): CombatContext {
    return {
      mode: 'endless',
      rng: this.rng,
      events: this.events,
      entities: this.entities,
      boss: this.boss,
      projectiles: this.projectiles,
      crates: this.crates,
      props: this.props,
      secretDoor: null,
      platforms: this.platforms,
      bounds: this.bounds,
      stats: this.stats,
      suddenDeath: false,
      hasShieldRule: PVE_RULES.hasShield,
      dailyMutators: this.dailyMutators.length > 0 ? this.dailyMutators : undefined,
      deployables: this.deployables,
      gravityScale: this.gravityScale,
      nextEntityId: () => `end_e_${this.entitySeq++}`,
      nextProjectileId: () => `end_pr_${this.projSeq++}`,
      nextDeployableId: () => `end_dep_${this.deploySeq++}`,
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
      onCrateBroken: (crate) => {
        const allowRepair = !this.dailyMutators.includes('vampiric_armor');
        const drop = crate.guaranteed && (allowRepair || crate.guaranteed !== 'repair')
          ? crate.guaranteed
          : rollSmartPickupKind(this.player, this.rng, allowRepair);
        if (drop === 'repair') {
          this.player.lowHpKillPity = 0;
        }
        this.spawnPickup(crate.x, crate.y + crate.height * 0.4, drop);
      },
      onEntityKilled: (victim) => {
        if (victim.team === 'enemy') {
          const scrapBase = victim.eliteKind ? 4 : 2;
          this.stats.scrapEarned += this.dailyMutators.includes('elite_surge')
            ? Math.round(scrapBase * 1.8)
            : scrapBase;
          this.player.score += victim.eliteKind ? 160 : 85;
          this.stats.score = Math.round(this.player.score);
          const allowRepair = !this.dailyMutators.includes('vampiric_armor');
          const hpRatio = this.player.hp / Math.max(1, this.player.maxHp);
          const lowHp = allowRepair && hpRatio < 0.35;
          if (lowHp && this.player.lowHpKillPity >= 3) {
            this.player.lowHpKillPity = 0;
            this.spawnPickup(victim.x, victim.y + victim.height * 0.4, 'repair');
          } else if (this.rng() < (lowHp ? 0.58 : 0.34)) {
            const drop = rollSmartPickupKind(this.player, this.rng, allowRepair);
            if (drop === 'repair') {
              this.player.lowHpKillPity = 0;
            } else if (lowHp) {
              this.player.lowHpKillPity += 1;
            }
            this.spawnPickup(victim.x, victim.y + victim.height * 0.4, drop);
          } else if (lowHp) {
            this.player.lowHpKillPity += 1;
          }
        }
      },
    };
  }

  private openWaveChipDraft(): void {
    const waveScrap = 12 + Math.min(this.waveNumber, 12) * 2;
    this.stats.scrapEarned += this.dailyMutators.includes('elite_surge')
      ? Math.round(waveScrap * 1.8)
      : waveScrap;
    this.player.score += 200 * this.waveNumber;
    this.stats.score = Math.round(this.player.score);

    // Small wave recovery & ammo resupply.
    if (!this.dailyMutators.includes('vampiric_armor')) {
      this.player.hp = Math.min(this.player.maxHp, this.player.hp + Math.round(this.player.maxHp * 0.14));
    }
    const maxReserve = this.player.stats.magSize * PVE_RULES.maxReserveMags;
    this.player.reserveAmmo = Math.min(maxReserve, this.player.reserveAmmo + this.player.stats.magSize * 2);
    this.player.ammo = this.player.maxAmmo;

    this.chipDraft = {
      choices: rollChipDraftChoices(this.player.chipIds, this.rng, 3),
      rerollsLeft: 1,
      roundLabel: `第 ${this.waveNumber} 波清场`,
    };
    this.phase = 'chip_draft';
    this.events.emitAudio('zone_clear', { volume: 0.85 });
  }

  selectChip(chipId: string): boolean {
    if (this.phase !== 'chip_draft' || !this.chipDraft) return false;
    if (chipId !== ENDLESS_SKIP_CHIP_ID) {
      const valid = this.chipDraft.choices.find((c) => c.id === chipId);
      if (!valid) return false;
      applyChipImmediateEffect(this.player, chipId);
      addOrStackActiveChip(this.activeChips, chipId);
      this.stats.chipsPicked = (this.stats.chipsPicked ?? 0) + 1;
      this.events.emitAudio('chip_pick', { volume: 0.8 });
      this.events.emitVfx('hit_text', this.player.x, this.player.y - 36, {
        text: valid.name,
        color: valid.color,
        intensity: 1.2,
      });
    }
    this.chipDraft = null;
    this.phase = 'playing';
    this.spawnWave(this.waveNumber + 1);
    return true;
  }

  rerollChipDraft(): boolean {
    if (this.phase !== 'chip_draft' || !this.chipDraft || this.chipDraft.rerollsLeft <= 0) {
      return false;
    }
    this.chipDraft = {
      choices: rollChipDraftChoices(this.player.chipIds, this.rng, 3),
      rerollsLeft: this.chipDraft.rerollsLeft - 1,
      roundLabel: this.chipDraft.roundLabel,
    };
    this.events.emitAudio('ui_click', { volume: 0.65, pitch: 1.15 });
    return true;
  }

  step(dtMs: number, p1Input: InputState): void {
    if (this.isFinished() || this.phase === 'chip_draft') return;
    if (this.hitstopMs > 0) {
      this.hitstopMs = Math.max(0, this.hitstopMs - dtMs);
      return;
    }

    let simDtMs = dtMs;
    if (this.slowMoTimerMs > 0) {
      this.slowMoTimerMs = Math.max(0, this.slowMoTimerMs - dtMs);
      simDtMs = dtMs * this.slowMoScale;
      if (this.slowMoTimerMs <= 0) this.slowMoScale = 1;
    }

    const dtSec = simDtMs / 1000;
    this.tick += 1;
    this.timeMs += dtMs;
    this.stats.durationSec = Math.round(this.timeMs / 100) / 10;
    this.cameraShake = Math.max(0, this.cameraShake - (dtMs / 1000) * 28);
    this.platforms = evaluatePlatforms(this.basePlatforms, this.timeMs);

    for (let i = this.pendingSpawns.length - 1; i >= 0; i--) {
      const p = this.pendingSpawns[i]!;
      p.delayMs -= simDtMs;
      if (p.delayMs <= 0) {
        this.pendingSpawns.splice(i, 1);
        const { hpScale, dmgScale } = getEndlessWaveScales(this.waveNumber);
        this.spawnEnemy(p.archetype, p.x, hpScale, dmgScale);
      }
    }

    const ctx = this.buildCombatContext();
    for (const ent of this.entities) {
      if (!ent.alive) continue;
      const input = ent.isPlayer
        ? p1Input
        : computeEnemyInput(
            ent,
            this.player,
            simDtMs,
            this.rng,
            this.hazards,
            this.bounds,
            this.platforms,
            this.props,
            this.jumpPads,
            this.events,
          );
      const canControl = ent.flags.stunnedTimerMs <= 0 && !ent.flags.flipped;
      const moveDir = (input.right ? 1 : 0) - (input.left ? 1 : 0);

      stepEntityTimers(ctx, ent, simDtMs);
      stepCryoAndOverdrive(ctx, ent, simDtMs);
      if (ent.isPlayer) {
        tryActivateOverdrive(ctx, ent, input);
        tryDash(ent, moveDir, input, this.events, (d) => triggerDashEffects(ctx, d));
      }
      stepDash(ent, simDtMs, this.events);
      stepShield(ctx, ent, input, simDtMs);
      applyHorizontalMovement(ent, moveDir, dtSec, canControl, this.platforms);
      const jumpPressed = input.jump && !ent.jumpInputPrev;
      tryJump(ent, jumpPressed, input.down, input.jump, this.platforms, this.events, dtSec);
      if (Number.isFinite(input.aimAngle)) {
        ent.aimAngle = input.aimAngle;
        if (canControl && !ent.flags.dashing && input.aimX !== undefined && Math.abs(input.aimX - ent.x) > 12) {
          ent.facing = input.aimX >= ent.x ? 1 : -1;
        }
      }
      tryFirePrimary(ctx, ent, input);
      tryTriggerSecondary(ctx, ent, input);
      stepActiveMelee(ctx, ent, simDtMs);
      stepEntityPhysics(
        ent,
        dtSec,
        this.bounds,
        this.platforms,
        this.events,
        this.props,
        (landingEnt, impactVy) => triggerHardLandingShock(ctx, landingEnt, impactVy),
        this.gravityScale,
      );
    }

    updateComboRank(this.player, this.events);
    stepUpdraftVents(this.hazards, this.entities, dtSec, this.events);
    stepJumpPads(this.jumpPads, this.entities, simDtMs, this.events);
    stepDeployables(ctx, simDtMs);
    this.entities = this.entities.filter((e) => e.isPlayer || e.alive);

    if (this.boss && this.bossStageDef) {
      stepBoss(ctx, this.boss, this.bossStageDef.boss, this.player, dtSec, {
        onSummonEnemy: (archetype, x) => {
          const { hpScale, dmgScale } = getEndlessWaveScales(this.waveNumber);
          this.spawnEnemy(archetype, x, hpScale * 0.65, dmgScale * 0.75);
        },
        onDeathSequenceComplete: () => {
          this.stats.bossDefeated = true;
          const bossScrap = Math.round(50 * getComboScrapMult(this.stats.maxCombo));
          this.stats.scrapEarned += this.dailyMutators.includes('elite_surge')
            ? Math.round(bossScrap * 1.8)
            : bossScrap;
          this.player.score += 750;
          this.stats.score = Math.round(this.player.score);
          this.boss = null;
          this.bossStageDef = null;
        },
      });
    }

    resolveEntityCollisions(
      this.entities,
      this.boss,
      dtSec,
      this.bounds,
      createStandardContactCallbacks(() => ctx, getEndlessWaveScales(this.waveNumber).dmgScale),
    );
    stepProjectiles(ctx, dtSec);
    stepArenaPropsShared(ctx, this.props, this.entities, this.boss, this.hazards, this.platforms, this.bounds, dtSec, simDtMs);
    stepHazards(ctx, this.hazards, this.entities, simDtMs);
    stepFloatingPickups(this.pickups, this.platforms, this.bounds, this.player, dtSec, (p) =>
      applyPickedPickup(this.player, p, this.stats, this.events),
    );

    if (!this.player.alive) {
      this.stats.score = Math.round(this.player.score);
      this.stats.waveReached = this.waveNumber;
      this.winner = 'enemy';
      this.endReason = 'hp_zero';
      this.phase = 'defeat';
      this.events.emitAudio('defeat', { volume: 0.85 });
      return;
    }

    const aliveEnemies = this.entities.filter((e) => e.team === 'enemy' && e.alive).length;
    if (aliveEnemies === 0 && !this.boss && this.pendingSpawns.length === 0) {
      this.openWaveChipDraft();
    }
  }

  getSnapshot(overridePhase?: GamePhase): GameSnapshot {
    const stepEvts = this.events.getStepEvents();
    return {
      tick: this.tick,
      timeMs: this.timeMs,
      mode: 'endless',
      phase: overridePhase ?? this.phase,
      phaseTimerMs: this.phaseTimerMs,
      countdownValue: 0,
      timeRemainingMs: 0,
      suddenDeath: false,
      stageId: this.stage.id,
      stageName: `无尽擂台 · ${this.stage.name}`,
      bgArt: this.stage.bgArt,
      skyTint: this.stage.skyTint,
      accentColor: this.stage.accentColor,
      zoneIndex: this.waveNumber - 1,
      totalZones: this.waveNumber,
      zoneName: `第 ${this.waveNumber} 波`,
      isBossZone: Boolean(this.boss),
      zoneCleared: false,
      advanceArrowVisible: false,
      cameraX: 0,
      cameraY: 0,
      cameraShake: this.cameraShake,
      hitstopMs: this.hitstopMs,
      slowMoScale: this.slowMoScale,
      worldWidth: this.bounds.worldWidth,
      worldHeight: this.bounds.worldHeight,
      groundY: this.bounds.groundY,
      wallInset: this.bounds.wallInset,
      platforms: this.platforms.map((p) => ({ ...p })),
      hazards: this.hazards.map(toHazardSnapshot),
      jumpPads: this.jumpPads.map(toJumpPadSnapshot),
      props: this.props.map(toPropSnapshot),
      entities: this.entities.map(toEntitySnapshot),
      boss: this.boss ? toBossSnapshot(this.boss) : null,
      projectiles: this.projectiles.map(toProjectileSnapshot),
      pickups: this.pickups.map(toPickupSnapshot),
      crates: this.crates.map(toCrateSnapshot),
      secretDoor: null,
      vfxEvents: stepEvts.vfx,
      audioEvents: stepEvts.audio,
      winner: this.winner,
      endReason: this.endReason,
      stats: { ...this.stats },
      waveNumber: this.waveNumber,
      chipDraft: this.chipDraft
        ? { ...this.chipDraft, choices: this.chipDraft.choices.map((c) => ({ ...c })) }
        : null,
      activeChips: this.activeChips.map((c) => ({ ...c })),
      dailyMutators: this.dailyMutators.length > 0 ? [...this.dailyMutators] : undefined,
      comboRank: this.player.comboRank,
      deployables: this.deployables.map(toDeployableSnapshot),
      rules: {
        allowPickups: PVE_RULES.allowPickups,
        allowCrates: PVE_RULES.allowCrates,
        hasReserveAmmo: PVE_RULES.hasReserveAmmo,
        hasShield: PVE_RULES.hasShield,
        shieldCharges: PVE_RULES.shieldCharges,
        timeLimitSec: 0,
        suddenDeathSec: 0,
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

// =============================================================================
// 2. Boss Rush (5 首领车轮战)
// =============================================================================
export class BossRushModeState {
  readonly mode = 'boss_rush' as const;
  private rng: () => number;
  private events: EventQueue;
  private stageIndex = 0;
  private stage: PveStageDef;

  private tick = 0;
  private timeMs = 0;
  private phase: GamePhase = 'boss_intro';
  private phaseTimerMs = BOSS_INTRO_MS;
  private cameraShake = 0;
  private hitstopMs = 0;
  private slowMoTimerMs = 0;
  private slowMoScale = 1;

  private basePlatforms: PlatformDef[] = [];
  private platforms: PlatformDef[] = [];
  private jumpPads: RuntimeJumpPad[] = [];
  private props: RuntimeProp[] = [];
  private hazards: RuntimeHazard[] = [];
  private entities: RuntimeEntity[] = [];
  private player: RuntimeEntity;
  private boss: RuntimeBoss | null = null;
  private projectiles: RuntimeProjectile[] = [];
  private deployables: RuntimeDeployable[] = [];
  private pickups: RuntimePickup[] = [];
  private crates: RuntimeCrate[] = [];
  private chipDraft: ChipDraftSnapshot | null = null;
  private activeChips: ActiveChipSnapshot[] = [];
  private stats: MatchStats = createEmptyMatchStats();
  private winner: TeamSide | 'draw' | null = null;
  private endReason: MatchEndReason = null;

  private entitySeq = 1;
  private projSeq = 1;
  private deploySeq = 1;
  private crateSeq = 1;
  private pickupSeq = 1;
  private bounds: WorldBounds;

  constructor(config: GameConfig, events: EventQueue) {
    this.rng = createRng(config.seed);
    this.events = events;
    this.stage = getPveStage(BOSS_RUSH_ORDER[0]);
    this.bounds = {
      worldWidth: LOGICAL_WIDTH,
      worldHeight: LOGICAL_HEIGHT,
      groundY: this.stage.groundY,
      wallInset: 40,
      unlockRightWall: false,
    };

    this.player = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: cloneBlueprint(config.playerBlueprint),
      x: 180,
      groundY: this.bounds.groundY,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    this.player.reserveAmmo = this.player.stats.magSize * PVE_RULES.maxReserveMags;
    this.loadBossStage(0);
  }

  private loadBossStage(index: number): void {
    this.stageIndex = index;
    this.stage = getPveStage(BOSS_RUSH_ORDER[index] ?? 'ruins');
    this.bounds.groundY = this.stage.groundY;

    const arena = this.stage.bossArena;
    this.basePlatforms = (arena?.platforms ?? []).map((p) => ({ ...p }));
    this.platforms = evaluatePlatforms(this.basePlatforms, this.timeMs);
    this.jumpPads = createRuntimeJumpPads(arena?.jumpPads);
    this.props = createRuntimeProps(arena?.props, this.platforms, this.bounds.groundY);
    this.hazards = createRuntimeHazards(arena?.hazards ?? []);
    this.crates = createArenaCrates(this.stage, this.platforms, () => this.crateSeq++);
    this.projectiles = [];
    this.deployables = [];
    this.pickups = [];

    this.player.x = 180;
    this.player.y = this.bounds.groundY - this.player.height;
    this.player.vx = 0;
    this.player.vy = 0;
    this.player.facing = 1;
    this.player.flags.grounded = true;
    this.player.lastStandAvailable = true;
    clearTransientStates(this.player);
    this.entities = [this.player];

    this.boss = createRuntimeBoss(
      this.stage.boss,
      this.bounds.worldWidth,
      this.bounds.groundY,
      BOSS_RUSH_HP_SCALES[index] ?? 0.94,
      0.9,
    );
    this.phase = 'boss_intro';
    this.phaseTimerMs = BOSS_INTRO_MS;
    this.cameraShake = 8;
    this.events.emitAudio('boss_warning', { volume: 0.9 });
    this.events.emitVfx('boss_roar', this.boss.x, this.boss.y + this.boss.height * 0.45, {
      radius: 200,
      color: this.boss.accentColor,
      intensity: 1.35,
    });
  }

  private buildCombatContext(): CombatContext {
    return {
      mode: 'boss_rush',
      rng: this.rng,
      events: this.events,
      entities: this.entities,
      boss: this.boss,
      projectiles: this.projectiles,
      crates: this.crates,
      props: this.props,
      secretDoor: null,
      platforms: this.platforms,
      bounds: this.bounds,
      stats: this.stats,
      suddenDeath: false,
      hasShieldRule: PVE_RULES.hasShield,
      deployables: this.deployables,
      nextEntityId: () => `br_e_${this.entitySeq++}`,
      nextProjectileId: () => `br_pr_${this.projSeq++}`,
      nextDeployableId: () => `br_dep_${this.deploySeq++}`,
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
      onCrateBroken: (crate) => {
        const dropKind = crate.guaranteed ?? rollSmartPickupKind(this.player, this.rng, true);
        if (dropKind === 'repair') {
          this.player.lowHpKillPity = 0;
        }
        this.pickups.push({
          id: `br_p_${this.pickupSeq++}`,
          kind: dropKind,
          x: crate.x,
          y: crate.y + crate.height * 0.4,
          vy: -220,
          radius: 17,
          value: dropKind === 'repair' ? Math.round(this.player.maxHp * 0.35) : this.player.stats.magSize * 2,
          bobPhase: 0,
          lifeRatio: 1,
          grounded: false,
          ageMs: 0,
          maxLifeMs: PICKUP_LIFE_MS,
          standingPlatformIdx: -1,
        });
      },
    };
  }

  selectChip(chipId: string): boolean {
    if (this.phase !== 'chip_draft' || !this.chipDraft) return false;
    if (chipId !== ENDLESS_SKIP_CHIP_ID) {
      const valid = this.chipDraft.choices.find((c) => c.id === chipId);
      if (!valid) return false;
      applyChipImmediateEffect(this.player, chipId);
      addOrStackActiveChip(this.activeChips, chipId);
      this.stats.chipsPicked = (this.stats.chipsPicked ?? 0) + 1;
      this.events.emitAudio('chip_pick', { volume: 0.8 });
    }
    this.chipDraft = null;
    this.loadBossStage(this.stageIndex + 1);
    return true;
  }

  rerollChipDraft(): boolean {
    if (this.phase !== 'chip_draft' || !this.chipDraft || this.chipDraft.rerollsLeft <= 0) {
      return false;
    }
    this.chipDraft = {
      choices: rollChipDraftChoices(this.player.chipIds, this.rng, 3),
      rerollsLeft: this.chipDraft.rerollsLeft - 1,
      roundLabel: this.chipDraft.roundLabel,
    };
    this.events.emitAudio('ui_click', { volume: 0.65, pitch: 1.15 });
    return true;
  }

  step(dtMs: number, p1Input: InputState): void {
    if (this.isFinished() || this.phase === 'chip_draft') return;
    if (this.hitstopMs > 0) {
      this.hitstopMs = Math.max(0, this.hitstopMs - dtMs);
      return;
    }

    let simDtMs = dtMs;
    if (this.slowMoTimerMs > 0) {
      this.slowMoTimerMs = Math.max(0, this.slowMoTimerMs - dtMs);
      simDtMs = dtMs * this.slowMoScale;
      if (this.slowMoTimerMs <= 0) this.slowMoScale = 1;
    }

    const dtSec = simDtMs / 1000;
    this.tick += 1;
    this.timeMs += dtMs;
    this.stats.durationSec = Math.round(this.timeMs / 100) / 10;
    this.cameraShake = Math.max(0, this.cameraShake - (dtMs / 1000) * 28);
    this.platforms = evaluatePlatforms(this.basePlatforms, this.timeMs);

    if (this.phase === 'boss_intro') {
      this.phaseTimerMs -= dtMs;
      if (this.phaseTimerMs <= 0) {
        this.phase = 'playing';
        this.phaseTimerMs = 0;
      }
      return;
    }

    const ctx = this.buildCombatContext();
    for (const ent of this.entities) {
      if (!ent.alive) continue;
      const input = ent.isPlayer
        ? p1Input
        : computeEnemyInput(ent, this.player, simDtMs, this.rng, this.hazards, this.bounds, this.platforms, this.props, this.jumpPads, this.events);
      const canControl = ent.flags.stunnedTimerMs <= 0 && !ent.flags.flipped;
      const moveDir = (input.right ? 1 : 0) - (input.left ? 1 : 0);

      stepEntityTimers(ctx, ent, simDtMs);
      stepCryoAndOverdrive(ctx, ent, simDtMs);
      if (ent.isPlayer) {
        tryActivateOverdrive(ctx, ent, input);
        tryDash(ent, moveDir, input, this.events, (d) => triggerDashEffects(ctx, d));
      }
      stepDash(ent, simDtMs, this.events);
      stepShield(ctx, ent, input, simDtMs);
      applyHorizontalMovement(ent, moveDir, dtSec, canControl, this.platforms);
      const jumpPressed = input.jump && !ent.jumpInputPrev;
      tryJump(ent, jumpPressed, input.down, input.jump, this.platforms, this.events, dtSec);
      if (Number.isFinite(input.aimAngle)) {
        ent.aimAngle = input.aimAngle;
        if (canControl && !ent.flags.dashing && input.aimX !== undefined && Math.abs(input.aimX - ent.x) > 12) {
          ent.facing = input.aimX >= ent.x ? 1 : -1;
        }
      }
      tryFirePrimary(ctx, ent, input);
      tryTriggerSecondary(ctx, ent, input);
      stepActiveMelee(ctx, ent, simDtMs);
      stepEntityPhysics(
        ent,
        dtSec,
        this.bounds,
        this.platforms,
        this.events,
        this.props,
        (landingEnt, impactVy) => triggerHardLandingShock(ctx, landingEnt, impactVy),
      );
    }

    updateComboRank(this.player, this.events);
    stepUpdraftVents(this.hazards, this.entities, dtSec, this.events);
    stepJumpPads(this.jumpPads, this.entities, simDtMs, this.events);
    stepDeployables(ctx, simDtMs);
    this.entities = this.entities.filter((e) => e.isPlayer || e.alive);

    if (this.boss) {
      stepBoss(ctx, this.boss, this.stage.boss, this.player, dtSec, {
        onSummonEnemy: (archetype, x) => {
          this.entities.push(
            createEnemyEntity(`br_e_${this.entitySeq++}`, archetype, x, this.bounds.groundY, 0.52, 0.72),
          );
        },
        onDeathSequenceComplete: () => {
          this.stats.scrapEarned += 110;
          this.player.score += 600;
          this.stats.score = Math.round(this.player.score);

          if (this.stageIndex + 1 >= BOSS_RUSH_ORDER.length) {
            const rushGrade = computeBossRushGrade(this.stats.durationSec);
            this.stats.bossDefeated = true;
            this.stats.scrapEarned += Math.round(650 * getComboScrapMult(this.stats.maxCombo));
            this.stats.grade = mapBossRushGradeToMatchGrade(rushGrade);
            this.winner = 'player';
            this.endReason = 'boss_defeated';
            this.phase = 'victory';
            this.events.emitAudio('victory', { volume: 0.92 });
            return;
          }

          // Recover 45% HP + refill ammo & reserve mags before next boss.
          this.player.hp = Math.min(
            this.player.maxHp,
            this.player.hp + Math.round(this.player.maxHp * 0.45),
          );
          this.player.ammo = this.player.maxAmmo;
          this.player.reserveAmmo = this.player.stats.magSize * PVE_RULES.maxReserveMags;
          this.boss = null;
          this.chipDraft = {
            choices: rollChipDraftChoices(this.player.chipIds, this.rng, 3),
            rerollsLeft: 1,
            roundLabel: `首领 ${this.stageIndex + 1}/${BOSS_RUSH_ORDER.length} 击破`,
          };
          this.phase = 'chip_draft';
          this.events.emitAudio('zone_clear', { volume: 0.85 });
        },
      });
    }

    resolveEntityCollisions(
      this.entities,
      this.boss,
      dtSec,
      this.bounds,
      createStandardContactCallbacks(() => ctx, 0.9),
    );
    stepProjectiles(ctx, dtSec);
    stepArenaPropsShared(ctx, this.props, this.entities, this.boss, this.hazards, this.platforms, this.bounds, dtSec, simDtMs);
    stepHazards(ctx, this.hazards, this.entities, simDtMs);
    stepFloatingPickups(this.pickups, this.platforms, this.bounds, this.player, dtSec, (p) =>
      applyPickedPickup(this.player, p, this.stats, this.events),
    );

    if (!this.player.alive) {
      this.stats.scrapEarned += this.stageIndex * 85;
      this.stats.score = Math.round(this.player.score);
      this.stats.grade = 'C';
      this.winner = 'boss';
      this.endReason = 'hp_zero';
      this.phase = 'defeat';
      this.events.emitAudio('defeat', { volume: 0.85 });
    }
  }

  getSnapshot(overridePhase?: GamePhase): GameSnapshot {
    const stepEvts = this.events.getStepEvents();
    return {
      tick: this.tick,
      timeMs: this.timeMs,
      mode: 'boss_rush',
      phase: overridePhase ?? this.phase,
      phaseTimerMs: this.phaseTimerMs,
      countdownValue: 0,
      timeRemainingMs: 0,
      suddenDeath: false,
      stageId: this.stage.id,
      stageName: `首领连战 · ${this.stage.boss.name}`,
      bgArt: this.stage.bgArt,
      skyTint: this.stage.skyTint,
      accentColor: this.stage.accentColor,
      zoneIndex: this.stageIndex,
      totalZones: BOSS_RUSH_ORDER.length,
      zoneName: `${this.stageIndex + 1}/5 · ${this.stage.boss.name}`,
      isBossZone: true,
      zoneCleared: false,
      advanceArrowVisible: false,
      cameraX: 0,
      cameraY: 0,
      cameraShake: this.cameraShake,
      hitstopMs: this.hitstopMs,
      slowMoScale: this.slowMoScale,
      worldWidth: this.bounds.worldWidth,
      worldHeight: this.bounds.worldHeight,
      groundY: this.bounds.groundY,
      wallInset: this.bounds.wallInset,
      platforms: this.platforms.map((p) => ({ ...p })),
      hazards: this.hazards.map(toHazardSnapshot),
      jumpPads: this.jumpPads.map(toJumpPadSnapshot),
      props: this.props.map(toPropSnapshot),
      entities: this.entities.map(toEntitySnapshot),
      boss: this.boss ? toBossSnapshot(this.boss) : null,
      projectiles: this.projectiles.map(toProjectileSnapshot),
      pickups: this.pickups.map(toPickupSnapshot),
      crates: this.crates.map(toCrateSnapshot),
      secretDoor: null,
      vfxEvents: stepEvts.vfx,
      audioEvents: stepEvts.audio,
      winner: this.winner,
      endReason: this.endReason,
      stats: { ...this.stats },
      bossRushIndex: this.stageIndex + 1,
      bossRushTotal: BOSS_RUSH_ORDER.length,
      chipDraft: this.chipDraft
        ? { ...this.chipDraft, choices: this.chipDraft.choices.map((c) => ({ ...c })) }
        : null,
      activeChips: this.activeChips.map((c) => ({ ...c })),
      comboRank: this.player.comboRank,
      deployables: this.deployables.map(toDeployableSnapshot),
      rules: {
        allowPickups: PVE_RULES.allowPickups,
        allowCrates: PVE_RULES.allowCrates,
        hasReserveAmmo: PVE_RULES.hasReserveAmmo,
        hasShield: PVE_RULES.hasShield,
        shieldCharges: PVE_RULES.shieldCharges,
        timeLimitSec: 0,
        suddenDeathSec: 0,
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

// =============================================================================
// 3. Interactive Tutorial (45 秒新兵演习场 - 5 步真实事件驱动)
// =============================================================================
interface TutorialStepMeta {
  id: 'move_jump' | 'barrel_boom' | 'melee_hit' | 'dash_dodge' | 'overdrive_finish';
  title: string;
  keyHint: string;
}

const TUTORIAL_STEPS: readonly TutorialStepMeta[] = [
  { id: 'move_jump', title: '移动与跳跃', keyHint: 'A/D + W/Space' },
  { id: 'barrel_boom', title: '引爆红油桶', keyHint: '左键射击' },
  { id: 'melee_hit', title: '副装近战命中', keyHint: '右键 / F' },
  { id: 'dash_dodge', title: '喷射闪避冲刺', keyHint: 'Shift / L' },
  { id: 'overdrive_finish', title: '过载终结靶机', keyHint: 'Q 释放过载' },
];

export class TutorialModeState {
  readonly mode = 'tutorial' as const;
  private rng: () => number;
  private events: EventQueue;
  private tick = 0;
  private timeMs = 0;
  private phase: GamePhase = 'playing';
  private cameraShake = 0;
  private hitstopMs = 0;

  private platforms: PlatformDef[];
  private jumpPads: RuntimeJumpPad[];
  private props: RuntimeProp[] = [];
  private hazards: RuntimeHazard[] = [];
  private entities: RuntimeEntity[] = [];
  private player: RuntimeEntity;
  private projectiles: RuntimeProjectile[] = [];
  private deployables: RuntimeDeployable[] = [];
  private stats: MatchStats = createEmptyMatchStats();
  private winner: TeamSide | 'draw' | null = null;
  private endReason: MatchEndReason = null;

  private stepIndex = 0;
  private stepProgress = 0;
  private stepJumped = false;
  private stepDashed = false;
  private stepOverdriveTriggered = false;
  private stepBarrelDetonated = false;
  private stepMeleeHit = false;
  private stepTargetDummyId: string | null = null;
  private projSeq = 1;
  private deploySeq = 1;
  private entitySeq = 1;
  private bounds: WorldBounds;

  constructor(config: GameConfig, events: EventQueue) {
    this.rng = createRng(config.seed ?? 42);
    this.events = events;
    this.bounds = {
      worldWidth: LOGICAL_WIDTH,
      worldHeight: LOGICAL_HEIGHT,
      groundY: DEFAULT_GROUND_Y,
      wallInset: 40,
      unlockRightWall: false,
    };

    this.platforms = [
      { id: 'tut_ramp', x: 340, y: 598, yEnd: 492, width: 220, height: 22, oneWay: true, kind: 'ramp' },
      { id: 'tut_deck', x: 560, y: 492, width: 300, height: 22, oneWay: true, kind: 'steel' },
    ];
    this.jumpPads = createRuntimeJumpPads([
      { id: 'tut_pad', x: 260, y: DEFAULT_GROUND_Y, width: 64, launchVy: -820, cooldownMs: 600 },
    ]);

    this.player = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: cloneBlueprint(config.playerBlueprint),
      x: 160,
      groundY: DEFAULT_GROUND_Y,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    this.player.reserveAmmo = this.player.stats.magSize * 8;
    this.entities = [this.player];
    this.setupCurrentStep();
  }

  private clearStepActors(): void {
    this.entities = [this.player];
    this.props = [];
    this.projectiles = [];
    this.stepTargetDummyId = null;
  }

  private spawnDummy(x: number, hp: number, elite = false): RuntimeEntity {
    const id = `tut_dummy_${this.entitySeq++}`;
    const dummy = createEnemyEntity(
      id,
      'scout_bot',
      x,
      DEFAULT_GROUND_Y,
      hp / 160,
      0,
      'preset_sand_viper',
      elite ? 'berserk' : undefined,
    );
    dummy.name = elite ? '精英靶机' : '演习靶机';
    dummy.maxHp = hp;
    dummy.hp = hp;
    dummy.armor = 0;
    this.entities.push(dummy);
    this.stepTargetDummyId = id;
    return dummy;
  }

  private setupCurrentStep(): void {
    this.clearStepActors();
    this.stepProgress = 0;
    const step = TUTORIAL_STEPS[this.stepIndex];
    if (!step) return;

    if (step.id === 'barrel_boom') {
      const spawnLeft = this.player.x > 800;
      const barrelGap = 96;
      const barrelCenter = spawnLeft
        ? clamp(this.player.x - 190, 240, 740)
        : clamp(this.player.x + 190, 320, 960);
      const dummyX = spawnLeft ? barrelCenter - barrelGap : barrelCenter + barrelGap;
      const barrelX = barrelCenter - 17;
      this.props = createRuntimeProps(
        [
          {
            id: 'tut_brl_1',
            kind: 'barrel',
            x: barrelX,
            y: DEFAULT_GROUND_Y - 46,
            width: 34,
            height: 46,
            hp: 20,
            blastRadius: 170,
            blastDamage: 160,
          },
        ],
        this.platforms,
        DEFAULT_GROUND_Y,
      );
      this.spawnDummy(dummyX, 95);
      this.stepBarrelDetonated = false;
    } else if (step.id === 'melee_hit') {
      const spawnLeft = this.player.x > 960;
      const dummyX = spawnLeft
        ? clamp(this.player.x - 125, 220, 940)
        : clamp(this.player.x + 125, 280, 1060);
      this.spawnDummy(dummyX, 180);
      this.stepMeleeHit = false;
    } else if (step.id === 'dash_dodge') {
      this.stepDashed = false;
      this.player.dashCooldownMs = 0;
    } else if (step.id === 'overdrive_finish') {
      this.player.overdriveGauge = 100;
      this.stepOverdriveTriggered = false;
      const spawnLeft = this.player.x > 860;
      const dummyX = spawnLeft
        ? clamp(this.player.x - 240, 220, 820)
        : clamp(this.player.x + 240, 420, 1060);
      this.spawnDummy(dummyX, 160, true);
    }
  }

  private advanceStep(): void {
    this.events.emitAudio('zone_clear', { volume: 0.78, pitch: 1.08 });
    this.events.emitVfx('hit_text', this.player.x, this.player.y - 42, {
      text: '完成!',
      color: '#6ef58f',
      intensity: 1.25,
    });
    this.stepIndex += 1;
    if (this.stepIndex >= TUTORIAL_STEPS.length) {
      this.stats.scrapEarned = 200;
      this.stats.score = 500;
      this.stats.grade = 'S';
      this.winner = 'player';
      this.endReason = 'boss_defeated';
      this.phase = 'victory';
      this.events.emitAudio('victory', { volume: 0.9 });
      return;
    }
    this.setupCurrentStep();
  }

  private buildCombatContext(): CombatContext {
    return {
      mode: 'tutorial',
      rng: this.rng,
      events: this.events,
      entities: this.entities,
      boss: null,
      projectiles: this.projectiles,
      crates: [],
      props: this.props,
      secretDoor: null,
      platforms: this.platforms,
      bounds: this.bounds,
      stats: this.stats,
      suddenDeath: false,
      hasShieldRule: false,
      deployables: this.deployables,
      nextEntityId: () => `tut_dummy_${this.entitySeq++}`,
      nextProjectileId: () => `tut_pr_${this.projSeq++}`,
      nextDeployableId: () => `tut_dep_${this.deploySeq++}`,
      requestCameraShake: (amount) => {
        this.cameraShake = Math.max(this.cameraShake, amount);
      },
      requestHitstop: (ms) => {
        this.hitstopMs = Math.max(this.hitstopMs, ms);
      },
      onPropDestroyed: (prop) => {
        if (prop.kind === 'barrel') {
          this.stepBarrelDetonated = true;
        }
      },
      onDashUsed: (ent) => {
        if (ent.isPlayer) this.stepDashed = true;
      },
      onOverdriveUsed: (ent) => {
        if (ent.isPlayer) this.stepOverdriveTriggered = true;
      },
    };
  }

  step(dtMs: number, p1Input: InputState): void {
    if (this.isFinished()) return;
    if (this.hitstopMs > 0) {
      this.hitstopMs = Math.max(0, this.hitstopMs - dtMs);
      return;
    }

    const dtSec = dtMs / 1000;
    this.tick += 1;
    this.timeMs += dtMs;
    this.stats.durationSec = Math.round(this.timeMs / 100) / 10;
    this.cameraShake = Math.max(0, this.cameraShake - dtSec * 28);

    // Keep player safe and stocked in tutorial.
    this.player.hp = Math.max(this.player.hp, Math.round(this.player.maxHp * 0.45));
    this.player.reserveAmmo = this.player.stats.magSize * 8;
    const currentStep = TUTORIAL_STEPS[this.stepIndex]!;
    if (currentStep.id === 'overdrive_finish' && this.player.overdriveActiveMs <= 0) {
      this.player.overdriveGauge = 100;
    }

    const dummyBefore = this.stepTargetDummyId
      ? this.entities.find((e) => e.id === this.stepTargetDummyId)
      : undefined;
    const dummyHpBefore = dummyBefore?.hp ?? 0;

    const ctx = this.buildCombatContext();
    for (const ent of this.entities) {
      if (!ent.alive) continue;
      const input = ent.isPlayer ? p1Input : createNeutralInput();
      const canControl = ent.flags.stunnedTimerMs <= 0 && !ent.flags.flipped;
      const moveDir = ent.isPlayer ? (input.right ? 1 : 0) - (input.left ? 1 : 0) : 0;

      stepEntityTimers(ctx, ent, dtMs);
      stepCryoAndOverdrive(ctx, ent, dtMs);
      if (ent.isPlayer) {
        tryActivateOverdrive(ctx, ent, input);
        tryDash(ent, moveDir, input, this.events, (d) => {
          this.stepDashed = true;
          triggerDashEffects(ctx, d);
        });
      }
      stepDash(ent, dtMs, this.events);
      applyHorizontalMovement(ent, moveDir, dtSec, canControl, this.platforms);
      const jumpPressed = input.jump && !ent.jumpInputPrev;
      if (ent.isPlayer && jumpPressed) {
        this.stepJumped = true;
      }
      tryJump(ent, jumpPressed, input.down, input.jump, this.platforms, this.events, dtSec);
      if (ent.isPlayer && Number.isFinite(input.aimAngle)) {
        ent.aimAngle = input.aimAngle;
        if (canControl && !ent.flags.dashing && input.aimX !== undefined && Math.abs(input.aimX - ent.x) > 12) {
          ent.facing = input.aimX >= ent.x ? 1 : -1;
        }
      }
      if (ent.isPlayer) {
        tryFirePrimary(ctx, ent, input);
        tryTriggerSecondary(ctx, ent, input);
      }
      stepActiveMelee(ctx, ent, dtMs);
      stepEntityPhysics(ent, dtSec, this.bounds, this.platforms, this.events, this.props);
    }

    stepUpdraftVents(this.hazards, this.entities, dtSec, this.events);
    stepJumpPads(this.jumpPads, this.entities, dtMs, this.events);
    stepDeployables(ctx, dtMs);
    resolveEntityCollisions(
      this.entities,
      null,
      dtSec,
      this.bounds,
      createStandardContactCallbacks(() => ctx, 0),
    );
    stepProjectiles(ctx, dtSec);
    stepArenaPropsShared(ctx, this.props, this.entities, null, this.hazards, this.platforms, this.bounds, dtSec, dtMs);

    const dummyAfter = this.stepTargetDummyId
      ? this.entities.find((e) => e.id === this.stepTargetDummyId)
      : undefined;
    const dummyDamaged = dummyAfter ? dummyAfter.hp < dummyHpBefore : dummyHpBefore > 0;
    const dummyDead = !dummyAfter || !dummyAfter.alive;

    // Evaluate step completion from real simulation events.
    if (currentStep.id === 'move_jump') {
      const moveRatio = clamp((this.player.x - 160) / 480, 0, 1);
      this.stepProgress = clamp(moveRatio * 0.7 + (this.stepJumped ? 0.3 : 0), 0, 1);
      if (this.player.x >= 640 && this.stepJumped) {
        this.advanceStep();
      }
    } else if (currentStep.id === 'barrel_boom') {
      this.stepProgress = this.stepBarrelDetonated ? (dummyDead ? 1 : 0.7) : 0;
      if (this.stepBarrelDetonated && dummyDead) {
        this.advanceStep();
      } else if (this.stepBarrelDetonated && dummyAfter && dummyAfter.alive) {
        // Auto-finish if barrel clipped dummy down low.
        if (dummyAfter.hp < dummyAfter.maxHp * 0.5) {
          this.advanceStep();
        }
      } else if (this.props.length === 0 || !this.props.some((p) => p.alive)) {
        // Respawn barrel if somehow broken without hitting dummy.
        if (!dummyDead) {
          this.setupCurrentStep();
        }
      }
    } else if (currentStep.id === 'melee_hit') {
      if ((this.player.meleeTimerMs > 0 || this.deployables.length > 0) && dummyDamaged) {
        this.stepMeleeHit = true;
      }
      this.stepProgress = this.stepMeleeHit ? 1 : 0;
      if (this.stepMeleeHit) {
        this.advanceStep();
      } else if (dummyDead) {
        this.setupCurrentStep();
      }
    } else if (currentStep.id === 'dash_dodge') {
      this.stepProgress = this.stepDashed ? 1 : 0;
      if (this.stepDashed) {
        this.advanceStep();
      }
    } else if (currentStep.id === 'overdrive_finish') {
      this.stepProgress = this.stepOverdriveTriggered ? (dummyDead ? 1 : 0.6) : 0.2;
      if (this.stepOverdriveTriggered && (dummyDead || dummyDamaged)) {
        this.advanceStep();
      }
    }

    this.entities = this.entities.filter((e) => e.isPlayer || e.alive);
  }

  getSnapshot(overridePhase?: GamePhase): GameSnapshot {
    const stepEvts = this.events.getStepEvents();
    const meta = TUTORIAL_STEPS[Math.min(this.stepIndex, TUTORIAL_STEPS.length - 1)]!;
    const tutSnap: TutorialStepSnapshot = {
      stepIndex: Math.min(this.stepIndex, TUTORIAL_STEPS.length - 1),
      totalSteps: TUTORIAL_STEPS.length,
      id: meta.id,
      title: meta.title,
      keyHint: meta.keyHint,
      progress: this.stepIndex >= TUTORIAL_STEPS.length ? 1 : this.stepProgress,
      completed: this.stepIndex >= TUTORIAL_STEPS.length,
      canSkip: true,
    };

    return {
      tick: this.tick,
      timeMs: this.timeMs,
      mode: 'tutorial',
      phase: overridePhase ?? this.phase,
      phaseTimerMs: 0,
      countdownValue: 0,
      timeRemainingMs: 0,
      suddenDeath: false,
      stageId: 'ruins',
      stageName: '新兵演习场',
      bgArt: '/assets/art/bg-arena.png',
      skyTint: '#2c312c',
      accentColor: '#ffd452',
      zoneIndex: this.stepIndex,
      totalZones: TUTORIAL_STEPS.length,
      zoneName: meta.title,
      isBossZone: false,
      zoneCleared: false,
      advanceArrowVisible: false,
      cameraX: 0,
      cameraY: 0,
      cameraShake: this.cameraShake,
      hitstopMs: this.hitstopMs,
      worldWidth: this.bounds.worldWidth,
      worldHeight: this.bounds.worldHeight,
      groundY: this.bounds.groundY,
      wallInset: this.bounds.wallInset,
      platforms: this.platforms.map((p) => ({ ...p })),
      hazards: this.hazards.map(toHazardSnapshot),
      jumpPads: this.jumpPads.map(toJumpPadSnapshot),
      props: this.props.map(toPropSnapshot),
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
      tutorialStep: tutSnap,
      comboRank: this.player.comboRank,
      deployables: this.deployables.map(toDeployableSnapshot),
      rules: {
        allowPickups: false,
        allowCrates: false,
        hasReserveAmmo: true,
        hasShield: false,
        shieldCharges: 0,
        timeLimitSec: 0,
        suddenDeathSec: 0,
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

// =============================================================================
// 4. Garage Test Range (车库试驾靶场 + 滚动 3s DPS 仪表)
// =============================================================================
const TEST_BARREL_DEFS: readonly StagePropDef[] = [
  { id: 'tr_brl_1', kind: 'barrel', x: 560, y: DEFAULT_GROUND_Y - 46, width: 34, height: 46, hp: 30, blastRadius: 145, blastDamage: 90 },
  { id: 'tr_brl_2', kind: 'barrel', x: 860, y: DEFAULT_GROUND_Y - 46, width: 34, height: 46, hp: 30, blastRadius: 145, blastDamage: 90 },
];

export class TestRangeModeState {
  readonly mode = 'test_range' as const;
  private rng: () => number;
  private events: EventQueue;
  private tick = 0;
  private timeMs = 0;
  private phase: GamePhase = 'playing';
  private cameraShake = 0;
  private hitstopMs = 0;

  private platforms: PlatformDef[];
  private jumpPads: RuntimeJumpPad[];
  private props: RuntimeProp[] = [];
  private hazards: RuntimeHazard[] = [];
  private entities: RuntimeEntity[] = [];
  private player: RuntimeEntity;
  private projectiles: RuntimeProjectile[] = [];
  private deployables: RuntimeDeployable[] = [];
  private stats: MatchStats = createEmptyMatchStats();

  private damageLog: Array<{ timeMs: number; dmg: number }> = [];
  private peakDps = 0;
  private totalDamage = 0;
  private lastHitDamage = 0;
  private shotsFired = 0;
  private hitsLanded = 0;
  private barrelRespawnMs = 0;
  private prevPlayerAmmo = 0;
  private projSeq = 1;
  private deploySeq = 1;
  private entitySeq = 1;
  private bounds: WorldBounds;

  constructor(config: GameConfig, events: EventQueue) {
    this.rng = createRng(config.seed ?? 77);
    this.events = events;
    this.bounds = {
      worldWidth: LOGICAL_WIDTH,
      worldHeight: LOGICAL_HEIGHT,
      groundY: DEFAULT_GROUND_Y,
      wallInset: 36,
      unlockRightWall: false,
    };

    this.platforms = [
      { id: 'tr_ramp', x: 110, y: 598, yEnd: 492, width: 220, height: 22, oneWay: true, kind: 'ramp' },
      { id: 'tr_ice', x: 400, y: 492, width: 340, height: 22, oneWay: true, kind: 'ice_deck', friction: 0.25 },
      { id: 'tr_hi', x: 820, y: 416, width: 280, height: 22, oneWay: true, kind: 'grate' },
    ];
    this.jumpPads = createRuntimeJumpPads([
      { id: 'tr_pad', x: 750, y: DEFAULT_GROUND_Y, width: 64, launchVy: -860, cooldownMs: 600 },
    ]);
    this.hazards = createRuntimeHazards([
      { id: 'tr_updraft', kind: 'updraft_vent', x: 1090, y: DEFAULT_GROUND_Y - 220, width: 96, height: 220, damage: 0 },
    ]);

    this.player = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: cloneBlueprint(config.playerBlueprint),
      x: 180,
      groundY: DEFAULT_GROUND_Y,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    this.player.reserveAmmo = this.player.stats.magSize * 8;
    this.prevPlayerAmmo = this.player.ammo;
    this.resetDummies();
    this.spawnBarrels();
  }

  private resetDummies(): void {
    const heavy = createEnemyEntity(
      `tr_heavy_${this.entitySeq++}`,
      'shield_bruiser',
      700,
      DEFAULT_GROUND_Y,
      8.0,
      0,
      'preset_iron_reaper',
      'armored',
    );
    heavy.name = '重甲靶机';
    heavy.maxHp = 2500;
    heavy.hp = 2500;
    heavy.armor = 18;

    const drone = createEnemyEntity(
      `tr_drone_${this.entitySeq++}`,
      'plasma_drone',
      980,
      DEFAULT_GROUND_Y,
      4.0,
      0,
      'preset_sky_hunter',
    );
    drone.name = '巡航靶机';
    drone.maxHp = 800;
    drone.hp = 800;
    drone.y = 330;

    this.entities = [this.player, heavy, drone];
    this.damageLog = [];
  }

  private spawnBarrels(): void {
    this.props = createRuntimeProps(TEST_BARREL_DEFS, this.platforms, DEFAULT_GROUND_Y);
    this.barrelRespawnMs = 0;
  }

  triggerTestRangeAction(action: 'reset_dummies' | 'fill_overdrive' | 'spawn_barrels'): void {
    if (action === 'reset_dummies') {
      this.resetDummies();
      this.peakDps = 0;
      this.totalDamage = 0;
      this.lastHitDamage = 0;
      this.shotsFired = 0;
      this.hitsLanded = 0;
      this.events.emitAudio('ui_equip', { volume: 0.7 });
    } else if (action === 'fill_overdrive') {
      this.player.overdriveGauge = 100;
      this.events.emitAudio('overdrive_activate', { volume: 0.55, pitch: 1.2 });
    } else if (action === 'spawn_barrels') {
      this.spawnBarrels();
      this.events.emitAudio('ui_click', { volume: 0.7 });
    }
  }

  private buildCombatContext(): CombatContext {
    return {
      mode: 'test_range',
      rng: this.rng,
      events: this.events,
      entities: this.entities,
      boss: null,
      projectiles: this.projectiles,
      crates: [],
      props: this.props,
      secretDoor: null,
      platforms: this.platforms,
      bounds: this.bounds,
      stats: this.stats,
      suddenDeath: false,
      hasShieldRule: false,
      deployables: this.deployables,
      nextEntityId: () => `tr_d_${this.entitySeq++}`,
      nextProjectileId: () => `tr_pr_${this.projSeq++}`,
      nextDeployableId: () => `tr_dep_${this.deploySeq++}`,
      requestCameraShake: (amount) => {
        this.cameraShake = Math.max(this.cameraShake, amount);
      },
      requestHitstop: (ms) => {
        this.hitstopMs = Math.max(this.hitstopMs, ms);
      },
    };
  }

  step(dtMs: number, p1Input: InputState): void {
    if (this.hitstopMs > 0) {
      this.hitstopMs = Math.max(0, this.hitstopMs - dtMs);
      return;
    }

    const dtSec = dtMs / 1000;
    this.tick += 1;
    this.timeMs += dtMs;
    this.cameraShake = Math.max(0, this.cameraShake - dtSec * 28);

    // Keep player topped up on HP & reserve ammo.
    this.player.hp = this.player.maxHp;
    this.player.reserveAmmo = this.player.stats.magSize * 8;
    const prevDmgDealt = this.stats.damageDealt;

    const ctx = this.buildCombatContext();
    for (const ent of this.entities) {
      if (!ent.alive) continue;
      const input = ent.isPlayer ? p1Input : createNeutralInput();
      const canControl = ent.flags.stunnedTimerMs <= 0 && !ent.flags.flipped;
      const moveDir = ent.isPlayer ? (input.right ? 1 : 0) - (input.left ? 1 : 0) : 0;

      if (!ent.isPlayer && ent.archetype === 'plasma_drone') {
        ent.y = 310 + Math.sin(this.timeMs * 0.0022) * 32;
        ent.x = 960 + Math.cos(this.timeMs * 0.0014) * 110;
      }

      stepEntityTimers(ctx, ent, dtMs);
      stepCryoAndOverdrive(ctx, ent, dtMs);
      if (ent.isPlayer) {
        tryActivateOverdrive(ctx, ent, input);
        tryDash(ent, moveDir, input, this.events, (d) => triggerDashEffects(ctx, d));
      }
      stepDash(ent, dtMs, this.events);
      applyHorizontalMovement(ent, moveDir, dtSec, canControl, this.platforms);
      const jumpPressed = input.jump && !ent.jumpInputPrev;
      tryJump(ent, jumpPressed, input.down, input.jump, this.platforms, this.events, dtSec);
      if (ent.isPlayer && Number.isFinite(input.aimAngle)) {
        ent.aimAngle = input.aimAngle;
        if (canControl && !ent.flags.dashing && input.aimX !== undefined && Math.abs(input.aimX - ent.x) > 12) {
          ent.facing = input.aimX >= ent.x ? 1 : -1;
        }
      }
      if (ent.isPlayer) {
        tryFirePrimary(ctx, ent, input);
        tryTriggerSecondary(ctx, ent, input);
      }
      stepActiveMelee(ctx, ent, dtMs);
      stepEntityPhysics(ent, dtSec, this.bounds, this.platforms, this.events, this.props);
    }

    if (this.player.ammo < this.prevPlayerAmmo) {
      this.shotsFired += this.prevPlayerAmmo - this.player.ammo;
    }
    this.prevPlayerAmmo = this.player.ammo;

    updateComboRank(this.player, this.events);
    stepUpdraftVents(this.hazards, this.entities, dtSec, this.events);
    stepJumpPads(this.jumpPads, this.entities, dtMs, this.events);
    stepDeployables(ctx, dtMs);
    resolveEntityCollisions(
      this.entities,
      null,
      dtSec,
      this.bounds,
      createStandardContactCallbacks(() => ctx, 0),
    );
    stepProjectiles(ctx, dtSec);
    stepArenaPropsShared(ctx, this.props, this.entities, null, this.hazards, this.platforms, this.bounds, dtSec, dtMs);

    // Track rolling 3-second DPS window.
    const deltaDmg = Math.max(0, this.stats.damageDealt - prevDmgDealt);
    if (deltaDmg > 0) {
      this.damageLog.push({ timeMs: this.timeMs, dmg: deltaDmg });
      this.totalDamage += deltaDmg;
      this.lastHitDamage = Math.round(deltaDmg);
      this.hitsLanded += 1;
    }
    const cutoff = this.timeMs - 3000;
    while (this.damageLog.length > 0 && this.damageLog[0]!.timeMs < cutoff) {
      this.damageLog.shift();
    }
    const rollingDmg = this.damageLog.reduce((sum, entry) => sum + entry.dmg, 0);
    const currentDps = rollingDmg / 3;
    if (currentDps > this.peakDps) {
      this.peakDps = currentDps;
    }

    // Auto-respawn dummies & barrels seamlessly.
    const aliveDummies = this.entities.filter((e) => !e.isPlayer && e.alive).length;
    if (aliveDummies < 2) {
      this.resetDummies();
    }
    if (!this.props.some((p) => p.alive)) {
      this.barrelRespawnMs += dtMs;
      if (this.barrelRespawnMs >= 2200) {
        this.spawnBarrels();
      }
    }
  }

  getSnapshot(overridePhase?: GamePhase): GameSnapshot {
    const stepEvts = this.events.getStepEvents();
    const rollingDmg = this.damageLog.reduce((sum, entry) => sum + entry.dmg, 0);
    const metrics: TestRangeMetricsSnapshot = {
      currentDps: Math.round(rollingDmg / 3),
      peakDps: Math.round(this.peakDps),
      totalDamage: Math.round(this.totalDamage),
      lastHitDamage: this.lastHitDamage,
      shotsFired: this.shotsFired,
      hitsLanded: this.hitsLanded,
      accuracyPct: this.shotsFired > 0 ? Math.min(100, Math.round((this.hitsLanded / this.shotsFired) * 100)) : 0,
      activeDummyCount: this.entities.filter((e) => !e.isPlayer && e.alive).length,
      elapsedSec: Math.round(this.timeMs / 100) / 10,
    };

    return {
      tick: this.tick,
      timeMs: this.timeMs,
      mode: 'test_range',
      phase: overridePhase ?? this.phase,
      phaseTimerMs: 0,
      countdownValue: 0,
      timeRemainingMs: 0,
      suddenDeath: false,
      stageId: 'ruins',
      stageName: '车库试驾靶场',
      bgArt: '/assets/art/bg-arena-dock.png',
      skyTint: '#243038',
      accentColor: '#56d8f5',
      zoneIndex: 0,
      totalZones: 1,
      zoneName: '试驾靶场',
      isBossZone: false,
      zoneCleared: false,
      advanceArrowVisible: false,
      cameraX: 0,
      cameraY: 0,
      cameraShake: this.cameraShake,
      hitstopMs: this.hitstopMs,
      worldWidth: this.bounds.worldWidth,
      worldHeight: this.bounds.worldHeight,
      groundY: this.bounds.groundY,
      wallInset: this.bounds.wallInset,
      platforms: this.platforms.map((p) => ({ ...p })),
      hazards: this.hazards.map(toHazardSnapshot),
      jumpPads: this.jumpPads.map(toJumpPadSnapshot),
      props: this.props.map(toPropSnapshot),
      entities: this.entities.map(toEntitySnapshot),
      boss: null,
      projectiles: this.projectiles.map(toProjectileSnapshot),
      pickups: [],
      crates: [],
      secretDoor: null,
      vfxEvents: stepEvts.vfx,
      audioEvents: stepEvts.audio,
      winner: null,
      endReason: null,
      stats: { ...this.stats },
      testRangeMetrics: metrics,
      comboRank: this.player.comboRank,
      deployables: this.deployables.map(toDeployableSnapshot),
      rules: {
        allowPickups: false,
        allowCrates: false,
        hasReserveAmmo: true,
        hasShield: false,
        shieldCharges: 0,
        timeLimitSec: 0,
        suddenDeathSec: 0,
      },
    };
  }

  getActivePhase(): GamePhase {
    return this.phase;
  }

  isFinished(): boolean {
    return false;
  }
}
