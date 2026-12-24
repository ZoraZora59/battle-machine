import {
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  PVE_RULES,
  cloneBlueprint,
  evaluatePlatforms,
  getChipById,
  getComboRank,
  getPlatformSurfaceY,
  getPveStage,
  hasPartMilestone,
  rollChipDraftChoices,
  rollSecretDoorSpawn,
  type ActiveChipSnapshot,
  type AiDifficulty,
  type BossDef,
  type ChipDraftSnapshot,
  type ComboRank,
  type DailyMutatorId,
  type EnemyArchetype,
  type EnemyEliteKind,
  type EnemySpawnDef,
  type GameConfig,
  type GamePhase,
  type GameSnapshot,
  type HazardDef,
  type InputState,
  type MatchEndReason,
  type MatchStats,
  type PickupKind,
  type PlatformDef,
  type PvePickupKind,
  type PveStageDef,
  type StagePropDef,
  type TeamSide,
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
  EventQueue,
  GRAVITY,
  MAX_FALL_SPEED,
  clamp,
  createEmptyMatchStats,
  createRng,
  createRuntimeEntity,
  getCenteredRect,
  getTopLeftRect,
  lerp,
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
  toSecretDoorSnapshot,
  type CombatContext,
  type PlatformRuntimeState,
  type RuntimeBoss,
  type RuntimeCrate,
  type RuntimeDeployable,
  type RuntimeEntity,
  type RuntimeHazard,
  type RuntimeJumpPad,
  type RuntimePickup,
  type RuntimeProjectile,
  type RuntimeProp,
  type RuntimeSecretDoor,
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

const CRATE_WIDTH = 44;
const CRATE_HEIGHT = 44;
const CRATE_MAX_HP = 35;
const SECRET_DOOR_MAX_HP = 60;
const PICKUP_LIFE_MS = 18000;
const ENEMY_DROP_CHANCE = 0.35;
const OVERCHARGE_DURATION_MS = 8000;
const RAPID_FIRE_DURATION_MS = 8000;
const SCRAP_PICKUP_VALUE = 25;
const SECRET_DOOR_BONUS_SCRAP = 100;
const BOSS_INTRO_MS = 1100;
const HAZARD_WARNING_MS = 600;
const HAZARD_INVULN_MS = 650;
const LAVA_VENT_HEIGHT = 52;
const BUNKER_RANGE_PX = 860;
const BUNKER_MG_BURST_COUNT = 3;
const BUNKER_MG_BURST_INTERVAL_MS = 120;
const BUNKER_SCORE_REWARD = 220;
const BUNKER_SCRAP_REWARD = 35;

export function findSupportPlatformIdx(
  cx: number,
  bottomY: number,
  platforms: readonly PlatformDef[],
): number {
  for (let i = 0; i < platforms.length; i++) {
    const plat = platforms[i]!;
    if (plat.broken) continue;
    if (cx < plat.x || cx > plat.x + plat.width) continue;
    const surfY = getPlatformSurfaceY(plat, cx);
    if (Math.abs(bottomY - surfY) <= 10) {
      return i;
    }
  }
  return -1;
}

function getPlatformKey(plat: PlatformDef, index: number): string {
  return plat.id ?? `plat_${index}`;
}

export function createRuntimeProps(
  defs: readonly StagePropDef[] | undefined,
  platforms: readonly PlatformDef[],
  groundY: number,
): RuntimeProp[] {
  if (!defs || defs.length === 0) return [];
  return defs.map((def) => {
    const cx = def.x + def.width * 0.5;
    const bottomY = def.y + def.height;
    const platIdx = findSupportPlatformIdx(cx, bottomY, platforms);
    const onGround = Math.abs(bottomY - groundY) <= 10;
    const facing: 1 | -1 = def.facing ?? -1;
    return {
      id: def.id,
      kind: def.kind,
      x: def.x,
      y: def.y,
      width: def.width,
      height: def.height,
      hp: def.hp,
      maxHp: def.hp,
      hitFlash: 0,
      facing,
      aimAngle: facing === 1 ? 0 : Math.PI,
      muzzleFlash: 0,
      alive: true,
      blastRadius: def.blastRadius,
      blastDamage: def.blastDamage,
      fireIntervalMs: def.fireIntervalMs,
      dropGuaranteed: def.dropGuaranteed,
      vy: 0,
      grounded: platIdx >= 0 || onGround,
      standingPlatformIdx: platIdx,
      fireCooldownMs: (def.fireIntervalMs ?? (def.kind === 'bunker_mg' ? 1250 : 2100)) * 0.5,
      telegraphTimerMs: 0,
      burstLeft: 0,
      burstTimerMs: 0,
      chainDetonateTimerMs: null,
      detonated: false,
      destroyAgeMs: 0,
    };
  });
}

const PVE_DIFFICULTY_SCALE: Readonly<Record<AiDifficulty, { hp: number; dmg: number }>> = {
  rookie: { hp: 0.75, dmg: 0.7 },
  easy: { hp: 0.85, dmg: 0.8 },
  normal: { hp: 1.0, dmg: 1.0 },
  hard: { hp: 1.32, dmg: 1.28 },
  nightmare: { hp: 1.5, dmg: 1.45 },
};

function computePveGrade(stats: MatchStats, maxHp: number): 'S' | 'A' | 'B' | 'C' {
  const dmgRatio = stats.damageTaken / Math.max(1, maxHp);
  let pts = 0;
  if (dmgRatio <= 0.35) pts += 40;
  else if (dmgRatio <= 0.7) pts += 28;
  else if (dmgRatio <= 1.2) pts += 16;
  else pts += 6;

  if (stats.durationSec <= 75) pts += 35;
  else if (stats.durationSec <= 130) pts += 25;
  else if (stats.durationSec <= 200) pts += 15;
  else pts += 8;

  if (stats.maxCombo >= 15) pts += 25;
  else if (stats.maxCombo >= 8) pts += 18;
  else if (stats.maxCombo >= 4) pts += 10;
  else pts += 4;

  if (stats.usedSecretDoor) pts += 10;

  if (pts >= 85) return 'S';
  if (pts >= 65) return 'A';
  if (pts >= 45) return 'B';
  return 'C';
}

export function addOrStackActiveChip(
  activeChips: ActiveChipSnapshot[],
  chipId: string,
): ActiveChipSnapshot | null {
  const def = getChipById(chipId);
  if (!def) return null;
  const existing = activeChips.find((c) => c.id === chipId);
  if (existing) {
    existing.stacks += 1;
    return existing;
  }
  const created: ActiveChipSnapshot = {
    id: def.id,
    name: def.name,
    rarity: def.rarity,
    chip: def.chip,
    color: def.color,
    icon: def.icon,
    stacks: 1,
  };
  activeChips.push(created);
  return created;
}

export function createRuntimeHazards(defs: readonly HazardDef[]): RuntimeHazard[] {
  return defs.map((def) => ({
    id: def.id,
    kind: def.kind,
    x: def.x,
    y: def.y,
    width: def.width,
    height: def.height,
    active: def.kind === 'saw_pit' || (def.kind === 'updraft_vent' && !def.intervalMs),
    warning: false,
    cycleProgress: 0,
    def,
    timerMs: 0,
  }));
}

export function stepHazards(
  ctx: CombatContext,
  hazards: RuntimeHazard[],
  entities: RuntimeEntity[],
  dtMs: number,
): void {
  for (const h of hazards) {
    if (h.def.kind === 'saw_pit') {
      h.active = true;
      h.warning = false;
      h.cycleProgress = (h.cycleProgress + dtMs / 1000) % 1;
    } else if (h.def.kind === 'updraft_vent' && !h.def.intervalMs) {
      h.active = true;
      h.warning = false;
      h.cycleProgress = (h.cycleProgress + dtMs / 1000) % 1;
      continue;
    } else {
      const interval = Math.max(1200, h.def.intervalMs ?? 3200);
      const activeMs = Math.min(interval - 300, h.def.activeMs ?? 1100);
      h.timerMs = (h.timerMs + dtMs) % interval;
      h.cycleProgress = h.timerMs / interval;
      const activeStart = interval - activeMs;
      h.active = h.timerMs >= activeStart;
      h.warning = !h.active && h.timerMs >= Math.max(0, activeStart - HAZARD_WARNING_MS);
    }

    if (!h.active || h.def.kind === 'updraft_vent') continue;
    const isLava = h.def.kind === 'lava_vent';
    const isCryo = h.def.kind === 'cryo_vent';
    const effectiveHeight = isLava ? LAVA_VENT_HEIGHT : h.height;
    const effectiveTop = isLava ? h.y + h.height - LAVA_VENT_HEIGHT : h.y;
    const hRect = {
      left: h.x,
      right: h.x + h.width,
      top: effectiveTop,
      bottom: effectiveTop + effectiveHeight,
      cx: h.x + h.width * 0.5,
      cy: effectiveTop + effectiveHeight * 0.5,
    };

    for (const ent of entities) {
      if (!ent.alive || ent.hazardInvulnMs > 0) continue;
      // Hover jets skim briefly above low floor traps only while airborne.
      if (ent.y + ent.height < hRect.top + 4) continue;
      const eRect = getCenteredRect(ent.x, ent.y, ent.width * 0.85, ent.height);
      if (rectsOverlap(eRect, hRect)) {
        ent.hazardInvulnMs = HAZARD_INVULN_MS;
        const center = h.x + h.width * 0.5;
        const knockX =
          h.def.kind === 'saw_pit'
            ? ent.x >= center
              ? 210
              : -210
            : ent.vx >= 0
              ? -90
              : 90;
        if (isCryo) {
          ent.cryoSlowTimerMs = Math.max(ent.cryoSlowTimerMs, 2200);
          ent.flags.chilled = true;
          ctx.events.emitVfx('cryo_burst', ent.x, ent.y + ent.height * 0.5, {
            radius: 56,
            color: '#6be7ff',
            secondaryColor: '#e8fbff',
            intensity: 0.9,
            durationMs: 280,
          });
          ctx.events.emitAudio('cryo_hit', { volume: 0.55 });
        }
        applyDamageToEntity(ctx, ent, h.def.damage, null, {
          armorBypass: 0.25,
          knockX,
          knockY: isCryo ? -160 : -220,
          stunMs: isCryo ? 120 : 180,
          ignoreInvuln: true,
        });
      }
    }
  }
}

export function rollRandomEliteKind(rng: () => number): EnemyEliteKind {
  const r = rng();
  if (r < 0.36) return 'armored';
  if (r < 0.7) return 'berserk';
  return 'volatile';
}

export function getComboScrapMult(comboCountOrRank: number | ComboRank): number {
  const rank =
    typeof comboCountOrRank === 'number'
      ? getComboRank(comboCountOrRank)
      : comboCountOrRank;
  if (rank === 'SS') return 1.35;
  if (rank === 'S') return 1.2;
  if (rank === 'A') return 1.1;
  return 1;
}

const PICKUP_WEIGHTS: ReadonlyArray<{ kind: PvePickupKind; weight: number }> = [
  { kind: 'ammo', weight: 32 },
  { kind: 'repair', weight: 28 },
  { kind: 'overcharge', weight: 14 },
  { kind: 'rapid_fire', weight: 14 },
  { kind: 'scrap', weight: 12 },
];

export function rollSmartPickupKind(
  player: RuntimeEntity,
  rng: () => number,
  allowRepair = true,
): PvePickupKind {
  const hpRatio = player.hp / Math.max(1, player.maxHp);
  const lowAmmo = player.ammo + player.reserveAmmo <= player.maxAmmo;

  if (allowRepair && hpRatio < 0.35 && player.lowHpKillPity >= 3) {
    player.lowHpKillPity = 0;
    return 'repair';
  }

  let pool: Array<{ kind: PvePickupKind; weight: number }>;
  if (allowRepair && hpRatio < 0.35) {
    pool = [
      { kind: 'repair', weight: 62 },
      { kind: 'ammo', weight: 18 },
      { kind: 'overcharge', weight: 8 },
      { kind: 'rapid_fire', weight: 7 },
      { kind: 'scrap', weight: 5 },
    ];
  } else if (hpRatio > 0.88 || !allowRepair) {
    pool = [
      { kind: 'overcharge', weight: 30 },
      { kind: 'rapid_fire', weight: 28 },
      { kind: 'scrap', weight: 22 },
      { kind: 'ammo', weight: 20 },
    ];
  } else {
    pool = PICKUP_WEIGHTS.map((item) => ({ ...item }));
  }

  if (lowAmmo) {
    for (const item of pool) {
      if (item.kind === 'ammo') {
        item.weight *= 2;
        break;
      }
    }
  }

  const total = pool.reduce((sum, item) => sum + item.weight, 0);
  let r = rng() * total;
  let picked: PvePickupKind = pool[pool.length - 1]?.kind ?? 'ammo';
  for (const item of pool) {
    r -= item.weight;
    if (r <= 0) {
      picked = item.kind;
      break;
    }
  }
  if (picked === 'repair') {
    player.lowHpKillPity = 0;
  }
  return picked;
}

interface PendingEnemySpawn {
  def: EnemySpawnDef;
  remainingMs: number;
}

export class PveModeState {
  readonly mode = 'pve' as const;
  private stage: PveStageDef;
  private rng: () => number;
  private events: EventQueue;

  private tick = 0;
  private timeMs = 0;
  private phase: GamePhase = 'playing';
  private phaseTimerMs = 0;
  private zoneIndex = 0;
  private isBossZone = false;
  private zoneCleared = false;
  private advanceArrowVisible = false;
  private cameraX = 0;
  private cameraY = 0;
  private cameraShake = 0;
  private hitstopMs = 0;
  private slowMoTimerMs = 0;
  private slowMoScale = 1;
  private difficultyScale: { hp: number; dmg: number };

  private basePlatforms: PlatformDef[] = [];
  private platformStates = new Map<string, PlatformRuntimeState>();
  private platforms: PlatformDef[] = [];
  private jumpPads: RuntimeJumpPad[] = [];
  private props: RuntimeProp[] = [];
  private hazards: RuntimeHazard[] = [];
  private entities: RuntimeEntity[] = [];
  private player!: RuntimeEntity;
  private boss: RuntimeBoss | null = null;
  private bossDef: BossDef;
  private projectiles: RuntimeProjectile[] = [];
  private pickups: RuntimePickup[] = [];
  private crates: RuntimeCrate[] = [];
  private secretDoor: RuntimeSecretDoor | null = null;
  private pendingSpawns: PendingEnemySpawn[] = [];
  private stats: MatchStats = createEmptyMatchStats();
  private winner: TeamSide | 'draw' | null = null;
  private endReason: MatchEndReason = null;

  private entitySeq = 1;
  private projSeq = 1;
  private deploySeq = 1;
  private crateSeq = 1;
  private pickupSeq = 1;
  private bounds: WorldBounds;
  private enableChipDraft: boolean;
  private dailyMutators: DailyMutatorId[];
  private gravityScale: number;
  private deployables: RuntimeDeployable[] = [];
  private chipDraft: ChipDraftSnapshot | null = null;
  private activeChips: ActiveChipSnapshot[] = [];
  private chipDraftOpenedZones = new Set<number>();

  constructor(config: GameConfig, events: EventQueue) {
    this.stage = getPveStage(config.pveStageId);
    this.bossDef = this.stage.boss;
    this.difficultyScale = PVE_DIFFICULTY_SCALE[config.pveDifficulty ?? 'normal'];
    this.rng = createRng(config.seed);
    this.events = events;
    this.enableChipDraft = Boolean(config.enableChipDraft);
    this.dailyMutators = config.dailyMutators ? [...config.dailyMutators] : [];
    this.gravityScale = this.dailyMutators.includes('low_gravity') ? 0.62 : 1;

    const firstZone = this.stage.zones[0]!;
    this.bounds = {
      worldWidth: firstZone.width,
      worldHeight: LOGICAL_HEIGHT,
      groundY: firstZone.groundY,
      wallInset: 36,
      unlockRightWall: false,
    };

    const bp = cloneBlueprint(config.playerBlueprint);
    this.player = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: bp,
      x: 180,
      groundY: firstZone.groundY,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    if (this.dailyMutators.includes('glass_cannon')) {
      this.player.maxHp = Math.max(40, Math.round(this.player.maxHp * 0.75));
      this.player.hp = this.player.maxHp;
    }
    // PVE starting reserve ammo derived strictly from PVE_RULES.
    this.player.reserveAmmo = this.player.stats.magSize * PVE_RULES.startingReserveMags;
    this.entities = [this.player];

    // Roll optional random secret door across Zone 0 / Zone 1 using injectable seed RNG.
    if (PVE_RULES.secretDoorEnabled) {
      const rolled = rollSecretDoorSpawn(this.stage, this.rng);
      if (rolled) {
        this.secretDoor = {
          id: 'secret_door_boss',
          x: rolled.x,
          y: rolled.y,
          width: rolled.width,
          height: rolled.height,
          zoneIndex: rolled.zoneIndex,
          active: false,
          discovered: false,
          openProgress: 0,
          promptVisible: false,
          pulsePhase: 0,
          label: rolled.label,
          hp: SECRET_DOOR_MAX_HP,
          maxHp: SECRET_DOOR_MAX_HP,
          hitFlash: 0,
          triggered: false,
        };
      }
    }

    this.loadZone(0);
  }

  private clearPlayerTransientStates(): void {
    const p = this.player;
    p.flags.burningTimerMs = 0;
    p.burnDpsActive = 0;
    p.burnTickAccumMs = 0;
    p.burnSourceId = null;
    p.burnSourceTeam = null;
    p.flags.stunnedTimerMs = 0;
    p.flags.flipped = false;
    p.flipDurationMs = 0;
    p.flipElapsedMs = 0;
    p.flags.flipProgress = 0;
    p.tiltAngle = 0;
    p.flags.hooked = false;
    p.hookedTimerMs = 0;
    p.hookSourceId = null;
    p.flags.meleeActive = false;
    p.flags.dashing = false;
    p.meleeTimerMs = 0;
    p.hazardInvulnMs = 0;
    p.weaponHeat = 0;
    p.sawVampHealedThisCast = 0;
    p.flamerDetonateCooldowns.clear();
    p.coyoteTimerMs = 110;
    p.jumpBufferTimerMs = 0;
  }

  private initPlatforms(defs: readonly PlatformDef[]): void {
    this.basePlatforms = defs.map((p) => ({ ...p }));
    this.platformStates.clear();
    for (let i = 0; i < this.basePlatforms.length; i++) {
      const p = this.basePlatforms[i]!;
      if (p.breakableHp && p.breakableHp > 0) {
        this.platformStates.set(getPlatformKey(p, i), {
          hp: p.breakableHp,
          maxHp: p.breakableHp,
          hitFlash: 0,
          broken: false,
        });
      }
    }
    this.platforms = this.evaluateActivePlatforms(this.timeMs);
  }

  private evaluateActivePlatforms(timeMs: number): PlatformDef[] {
    const evaluated = evaluatePlatforms(this.basePlatforms, timeMs);
    for (let i = 0; i < evaluated.length; i++) {
      const plat = evaluated[i]!;
      const st = this.platformStates.get(getPlatformKey(plat, i));
      if (st) {
        plat.hp = st.hp;
        plat.maxHp = st.maxHp;
        plat.hitFlash = st.hitFlash;
        plat.broken = st.broken;
      }
    }
    return evaluated;
  }

  private decayPlatformFlashes(dtSec: number): void {
    for (const st of this.platformStates.values()) {
      if (st.hitFlash > 0) {
        st.hitFlash = Math.max(0, st.hitFlash - dtSec * 6);
      }
    }
  }

  private releaseObjectsFromPlatform(platIdx: number): void {
    for (const ent of this.entities) {
      if (ent.standingPlatformIdx === platIdx) {
        ent.standingPlatformIdx = -1;
        ent.flags.grounded = false;
      }
    }
    for (const crate of this.crates) {
      if (crate.standingPlatformIdx === platIdx) {
        crate.standingPlatformIdx = -1;
        crate.grounded = false;
      }
    }
    for (const pickup of this.pickups) {
      if (pickup.standingPlatformIdx === platIdx) {
        pickup.standingPlatformIdx = -1;
        pickup.grounded = false;
      }
    }
    for (const prop of this.props) {
      if (prop.standingPlatformIdx === platIdx) {
        prop.standingPlatformIdx = -1;
        prop.grounded = false;
      }
    }
  }

  private loadZone(index: number): void {
    const zone = this.stage.zones[index] ?? this.stage.zones[0]!;
    this.zoneIndex = index;
    this.isBossZone = false;
    this.zoneCleared = false;
    this.advanceArrowVisible = false;
    this.phase = 'playing';
    this.phaseTimerMs = 0;

    this.bounds = {
      worldWidth: zone.width,
      worldHeight: LOGICAL_HEIGHT,
      groundY: zone.groundY,
      wallInset: 36,
      unlockRightWall: false,
    };

    this.initPlatforms(zone.platforms);
    this.jumpPads = createRuntimeJumpPads(zone.jumpPads);
    this.props = createRuntimeProps(zone.props, this.platforms, zone.groundY);
    this.hazards = createRuntimeHazards(zone.hazards);
    this.projectiles = [];
    this.deployables = [];
    this.pickups = [];
    this.crates = zone.crateSpawns.map((cs) => {
      const bottomY = cs.y + CRATE_HEIGHT;
      const platIdx = findSupportPlatformIdx(cs.x, bottomY, this.platforms);
      return {
        id: `crate_${this.crateSeq++}`,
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
        grounded: platIdx >= 0 || Math.abs(bottomY - zone.groundY) <= 10,
        standingPlatformIdx: platIdx,
      };
    });

    this.player.x = 160;
    this.player.y = zone.groundY - this.player.height;
    this.player.vx = 0;
    this.player.vy = 0;
    this.player.facing = 1;
    this.player.flags.grounded = true;
    this.player.standingPlatformIdx = -1;
    this.player.lastStandAvailable = true;
    if (index > 0) {
      this.clearPlayerTransientStates();
    }
    this.entities = [this.player];
    this.pendingSpawns = [];

    for (const def of zone.enemies) {
      if ((def.delayMs ?? 0) > 0) {
        this.pendingSpawns.push({ def, remainingMs: def.delayMs ?? 0 });
      } else {
        this.spawnEnemyFromDef(def);
      }
    }

    if (this.secretDoor) {
      const inThisZone = this.secretDoor.zoneIndex === index && !this.secretDoor.triggered;
      this.secretDoor.active = inThisZone;
      if (inThisZone) {
        this.secretDoor.discovered = true;
      }
      this.secretDoor.promptVisible = false;
    }

    this.cameraX = 0;
    this.cameraY = 0;
  }

  private spawnEnemyFromDef(def: EnemySpawnDef): void {
    const x = clamp(def.xOffset, 120, this.bounds.worldWidth - 100);
    const eliteKind =
      def.eliteKind ??
      (this.dailyMutators.includes('elite_surge') ? rollRandomEliteKind(this.rng) : undefined);
    const enemy = createEnemyEntity(
      `enemy_${this.entitySeq++}`,
      def.enemyType,
      x,
      this.bounds.groundY,
      (def.hpScale ?? 1) * this.difficultyScale.hp,
      (def.damageScale ?? 1) * this.difficultyScale.dmg,
      def.blueprintId,
      eliteKind,
    );
    this.entities.push(enemy);
  }

  private summonBossMinion(archetype: EnemyArchetype, x: number): void {
    const eliteKind = this.dailyMutators.includes('elite_surge')
      ? rollRandomEliteKind(this.rng)
      : undefined;
    const minion = createEnemyEntity(
      `enemy_${this.entitySeq++}`,
      archetype,
      x,
      this.bounds.groundY,
      0.55 * this.difficultyScale.hp,
      0.75 * this.difficultyScale.dmg,
      undefined,
      eliteKind,
    );
    this.entities.push(minion);
  }

  private enterBossZone(viaSecretDoor: boolean): void {
    this.isBossZone = true;
    this.zoneIndex = this.stage.zones.length;
    this.zoneCleared = false;
    this.advanceArrowVisible = false;
    this.phase = 'boss_intro';
    this.phaseTimerMs = BOSS_INTRO_MS;

    this.bounds = {
      worldWidth: LOGICAL_WIDTH,
      worldHeight: LOGICAL_HEIGHT,
      groundY: this.stage.groundY,
      wallInset: 40,
      unlockRightWall: false,
    };

    if (this.stage.bossArena) {
      this.initPlatforms(this.stage.bossArena.platforms);
      this.jumpPads = createRuntimeJumpPads(this.stage.bossArena.jumpPads);
      this.props = createRuntimeProps(this.stage.bossArena.props, this.platforms, this.bounds.groundY);
      this.hazards = createRuntimeHazards(this.stage.bossArena.hazards);
      this.crates = this.stage.bossArena.crateSpawns.map((cs) => {
        const bottomY = cs.y + CRATE_HEIGHT;
        const platIdx = findSupportPlatformIdx(cs.x, bottomY, this.platforms);
        return {
          id: `crate_${this.crateSeq++}`,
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
          grounded: platIdx >= 0 || Math.abs(bottomY - this.bounds.groundY) <= 10,
          standingPlatformIdx: platIdx,
        };
      });
    } else {
      this.initPlatforms([
        { x: 180, y: 486, width: 220, height: 22, oneWay: true, kind: 'steel' },
        { x: 520, y: 422, width: 240, height: 22, oneWay: true, kind: 'bridge' },
        { x: 880, y: 486, width: 220, height: 22, oneWay: true, kind: 'steel' },
      ]);
      this.jumpPads = [];
      this.props = [];
      this.hazards = [];
      this.crates = [
        {
          id: `crate_${this.crateSeq++}`,
          x: 290,
          y: 486 - CRATE_HEIGHT,
          width: CRATE_WIDTH,
          height: CRATE_HEIGHT,
          hp: CRATE_MAX_HP,
          maxHp: CRATE_MAX_HP,
          hitFlash: 0,
          dropHint: 'ammo',
          guaranteed: 'ammo',
          vy: 0,
          grounded: true,
          standingPlatformIdx: 0,
        },
        {
          id: `crate_${this.crateSeq++}`,
          x: 640,
          y: 422 - CRATE_HEIGHT,
          width: CRATE_WIDTH,
          height: CRATE_HEIGHT,
          hp: CRATE_MAX_HP,
          maxHp: CRATE_MAX_HP,
          hitFlash: 0,
          dropHint: 'repair',
          guaranteed: 'repair',
          vy: 0,
          grounded: true,
          standingPlatformIdx: 1,
        },
      ];
    }
    this.projectiles = [];
    this.deployables = [];
    this.pickups = [];
    this.pendingSpawns = [];

    this.player.x = 180;
    this.player.y = this.bounds.groundY - this.player.height;
    this.player.vx = 0;
    this.player.vy = 0;
    this.player.facing = 1;
    this.player.flags.grounded = true;
    this.player.standingPlatformIdx = -1;
    this.player.lastStandAvailable = true;
    // Boss arena respite resupply (+20% HP unless vampiric_armor, +1 reserve mag).
    if (!this.dailyMutators.includes('vampiric_armor')) {
      this.player.hp = Math.min(
        this.player.maxHp,
        this.player.hp + Math.round(this.player.maxHp * 0.2),
      );
    }
    const maxReserve = this.player.stats.magSize * PVE_RULES.maxReserveMags;
    this.player.reserveAmmo = Math.min(
      maxReserve,
      this.player.reserveAmmo + this.player.stats.magSize,
    );
    this.clearPlayerTransientStates();
    this.entities = [this.player];

    if (this.secretDoor) {
      this.secretDoor.active = false;
      this.secretDoor.promptVisible = false;
      if (viaSecretDoor) {
        this.secretDoor.triggered = true;
        this.secretDoor.openProgress = 1;
      }
    }

    this.boss = createRuntimeBoss(
      this.bossDef,
      this.bounds.worldWidth,
      this.bounds.groundY,
      this.difficultyScale.hp,
      this.difficultyScale.dmg,
    );
    this.cameraX = 0;
    this.cameraY = 0;
    this.cameraShake = 10;

    this.events.emitVfx('boss_roar', this.boss.x, this.boss.y + this.boss.height * 0.45, {
      radius: 200,
      color: this.boss.accentColor,
      intensity: 1.4,
      durationMs: 800,
    });
    this.events.emitAudio('boss_warning', { volume: 0.92 });
  }

  triggerSecretDoor(): boolean {
    if (this.isBossZone || !this.secretDoor || this.secretDoor.triggered) {
      return false;
    }
    if (this.phase === 'victory' || this.phase === 'defeat') {
      return false;
    }
    this.secretDoor.triggered = true;
    this.secretDoor.active = true;
    this.secretDoor.discovered = true;
    this.secretDoor.openProgress = 1;
    this.stats.usedSecretDoor = true;
    this.player.score += 300;
    this.stats.score = Math.round(this.player.score);
    this.events.emitVfx('door_open', this.secretDoor.x + this.secretDoor.width * 0.5, this.secretDoor.y + this.secretDoor.height * 0.5, {
      radius: 90,
      color: '#ffd452',
      intensity: 1.2,
    });
    this.events.emitVfx('hit_text', this.player.x, this.player.y - 24, {
      text: '暗门突破!',
      color: '#ffe066',
      intensity: 1.3,
    });
    this.events.emitAudio('door_open', { volume: 0.9 });
    this.enterBossZone(true);
    return true;
  }

  private spawnPickup(x: number, y: number, kind: PickupKind): void {
    const resolvedKind: PickupKind =
      kind === 'repair' && this.dailyMutators.includes('vampiric_armor') ? 'ammo' : kind;
    const value =
      resolvedKind === 'scrap'
        ? SCRAP_PICKUP_VALUE
        : resolvedKind === 'ammo'
          ? this.player.stats.magSize * 2
          : resolvedKind === 'repair'
            ? Math.round(this.player.maxHp * 0.35)
            : 8000;
    this.pickups.push({
      id: `pickup_${this.pickupSeq++}`,
      kind: resolvedKind,
      x: clamp(x, 60, this.bounds.worldWidth - 60),
      y,
      vy: -240,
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

  private stepCrates(dtSec: number): void {
    const minX = this.bounds.wallInset + CRATE_WIDTH * 0.5;
    const maxX = this.bounds.worldWidth - this.bounds.wallInset - CRATE_WIDTH * 0.5;
    for (const c of this.crates) {
      c.hitFlash = Math.max(0, c.hitFlash - dtSec * 6);
      let carried = false;
      if (c.grounded && c.standingPlatformIdx >= 0) {
        const carrier = this.platforms[c.standingPlatformIdx];
        if (carrier && !carrier.broken) {
          c.x = clamp(c.x + ((carrier.vx ?? 0) + (carrier.conveyorSpeed ?? 0)) * dtSec, minX, maxX);
          const surfY = getPlatformSurfaceY(carrier, c.x);
          if (c.x >= carrier.x && c.x <= carrier.x + carrier.width) {
            c.y = surfY - c.height;
            c.vy = 0;
            carried = true;
          } else {
            c.standingPlatformIdx = -1;
            c.grounded = false;
          }
        } else {
          c.standingPlatformIdx = -1;
          c.grounded = false;
        }
      }

      if (!carried && (!c.grounded || c.y + c.height < this.bounds.groundY - 1)) {
        const prevBottom = c.y + c.height;
        c.vy = Math.min(MAX_FALL_SPEED, c.vy + GRAVITY * dtSec);
        c.y += c.vy * dtSec;
        const newBottom = c.y + c.height;
        for (let i = 0; i < this.platforms.length; i++) {
          const plat = this.platforms[i]!;
          if (plat.broken) continue;
          if (c.x < plat.x || c.x > plat.x + plat.width) continue;
          const surfY = getPlatformSurfaceY(plat, c.x);
          if (c.vy >= 0 && prevBottom <= surfY + 12 && newBottom >= surfY) {
            c.y = surfY - c.height;
            c.vy = 0;
            c.grounded = true;
            c.standingPlatformIdx = i;
            break;
          }
        }
        if (c.y + c.height >= this.bounds.groundY) {
          c.y = this.bounds.groundY - c.height;
          c.vy = 0;
          c.grounded = true;
          c.standingPlatformIdx = -1;
        }
      }
    }
  }

  private fireBunkerMgRound(prop: RuntimeProp, ctx: CombatContext): void {
    const cx = prop.x + prop.width * 0.5;
    const pivotY = prop.y + prop.height * 0.34;
    const muzzleX = cx + Math.cos(prop.aimAngle) * (prop.width * 0.5 + 8);
    const muzzleY = pivotY + Math.sin(prop.aimAngle) * 18;
    const speed = 620;
    const spread = (this.rng() - 0.5) * 0.08;
    const shotAngle = prop.aimAngle + spread;
    this.projectiles.push({
      id: ctx.nextProjectileId(),
      ownerId: prop.id,
      sourceRefId: prop.id,
      team: 'enemy',
      ownerTeam: 'enemy',
      kind: 'bullet',
      x: muzzleX,
      y: muzzleY,
      prevX: muzzleX,
      prevY: muzzleY,
      vx: Math.cos(shotAngle) * speed,
      vy: Math.sin(shotAngle) * speed,
      radius: 5,
      angle: shotAngle,
      damage: 8 * this.difficultyScale.dmg,
      blastRadius: 0,
      color: '#ffcb5c',
      ageMs: 0,
      maxLifeMs: 1700,
      piercing: false,
      gravityScale: 0.02,
      trail: [{ x: muzzleX, y: muzzleY }],
      hitIds: new Set<string>(),
      armorBypass: 0,
      knockback: 50,
      pullForce: 0,
    });
    prop.muzzleFlash = 1;
    this.events.emitVfx('muzzle', muzzleX, muzzleY, {
      angle: shotAngle,
      radius: 16,
      color: '#ffcb5c',
      intensity: 0.9,
    });
    this.events.emitAudio('fire_mg', { volume: 0.45, pitch: 0.92 });
  }

  private fireBunkerMortar(prop: RuntimeProp, ctx: CombatContext): void {
    const cx = prop.x + prop.width * 0.5;
    const pivotY = prop.y + prop.height * 0.28;
    const targetX = this.player.x;
    const targetY = this.player.y + this.player.height * 0.5;
    const dx = targetX - cx;
    const dy = targetY - pivotY;
    const gScale = 0.78;
    const g = GRAVITY * gScale;
    const flightTime = clamp(Math.abs(dx) / 420 + 0.55, 0.8, 1.38);
    const vx = clamp(dx / flightTime, -520, 520);
    const vy = clamp((dy - 0.5 * g * flightTime * flightTime) / flightTime, -780, -240);
    const shotAngle = Math.atan2(vy, vx);
    prop.aimAngle = shotAngle;
    const muzzleX = cx + Math.cos(shotAngle) * 28;
    const muzzleY = pivotY + Math.sin(shotAngle) * 20;
    this.projectiles.push({
      id: ctx.nextProjectileId(),
      ownerId: prop.id,
      sourceRefId: prop.id,
      team: 'enemy',
      ownerTeam: 'enemy',
      kind: 'mortar',
      x: muzzleX,
      y: muzzleY,
      prevX: muzzleX,
      prevY: muzzleY,
      vx,
      vy,
      radius: 9,
      angle: shotAngle,
      damage: 18 * this.difficultyScale.dmg,
      blastRadius: 56,
      color: '#ff7b29',
      ageMs: 0,
      maxLifeMs: 3200,
      piercing: false,
      gravityScale: gScale,
      trail: [{ x: muzzleX, y: muzzleY }],
      hitIds: new Set<string>(),
      armorBypass: 0.1,
      knockback: 140,
      pullForce: 0,
    });
    prop.muzzleFlash = 1;
    this.events.emitVfx('muzzle', muzzleX, muzzleY, {
      angle: shotAngle,
      radius: 24,
      color: '#ff7b29',
      intensity: 1,
    });
    this.events.emitAudio('fire_mortar', { volume: 0.58, pitch: 0.88 });
  }

  private stepProps(ctx: CombatContext, dtSec: number, dtMs: number): void {
    const canBunkersFire =
      this.player.alive && (this.phase === 'playing' || this.phase === 'zone_clear');

    for (const prop of this.props) {
      prop.hitFlash = Math.max(0, prop.hitFlash - dtSec * 6);
      prop.muzzleFlash = Math.max(0, prop.muzzleFlash - dtSec * 9);

      if (!prop.alive) {
        prop.destroyAgeMs += dtMs;
        continue;
      }

      // Chain-detonation countdown for ignited barrels.
      if (prop.kind === 'barrel' && prop.chainDetonateTimerMs !== null) {
        prop.chainDetonateTimerMs -= dtMs;
        prop.hitFlash = 1;
        if (prop.chainDetonateTimerMs <= 0) {
          detonateBarrel(ctx, prop, null);
          continue;
        }
      }

      // Platform carry & gravity for dynamic props (barrels & barricades; bunkers follow moving deck if mounted).
      const minX = this.bounds.wallInset;
      const maxX = Math.max(minX, this.bounds.worldWidth - this.bounds.wallInset - prop.width);
      let carried = false;
      if (prop.grounded && prop.standingPlatformIdx >= 0) {
        const carrier = this.platforms[prop.standingPlatformIdx];
        if (carrier && !carrier.broken) {
          const carryX = ((carrier.vx ?? 0) + (carrier.conveyorSpeed ?? 0)) * dtSec;
          prop.x = clamp(prop.x + carryX, minX, maxX);
          const cx = prop.x + prop.width * 0.5;
          if (cx >= carrier.x && cx <= carrier.x + carrier.width) {
            prop.y = getPlatformSurfaceY(carrier, cx) - prop.height;
            prop.vy = 0;
            carried = true;
          } else {
            prop.standingPlatformIdx = -1;
            prop.grounded = false;
          }
        } else {
          prop.standingPlatformIdx = -1;
          prop.grounded = false;
        }
      }

      if (
        !carried &&
        (prop.kind === 'barrel' || prop.kind === 'barricade') &&
        (!prop.grounded || prop.y + prop.height < this.bounds.groundY - 1)
      ) {
        const prevBottom = prop.y + prop.height;
        prop.vy = Math.min(MAX_FALL_SPEED, prop.vy + GRAVITY * dtSec);
        prop.y += prop.vy * dtSec;
        const newBottom = prop.y + prop.height;
        const cx = prop.x + prop.width * 0.5;
        for (let i = 0; i < this.platforms.length; i++) {
          const plat = this.platforms[i]!;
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
        if (prop.y + prop.height >= this.bounds.groundY) {
          prop.y = this.bounds.groundY - prop.height;
          prop.vy = 0;
          prop.grounded = true;
          prop.standingPlatformIdx = -1;
        }
      }

      if (prop.kind === 'barrel') {
        const bRect = getTopLeftRect(prop.x, prop.y, prop.width, prop.height);
        // Active saw pits / lava vents ignite dropped barrels!
        for (const h of this.hazards) {
          if (!h.active) continue;
          const isLava = h.def.kind === 'lava_vent';
          const effectiveTop = isLava ? h.y + h.height - LAVA_VENT_HEIGHT : h.y;
          const effectiveHeight = isLava ? LAVA_VENT_HEIGHT : h.height;
          const hRect = getTopLeftRect(h.x, effectiveTop, h.width, effectiveHeight);
          if (rectsOverlap(bRect, hRect)) {
            damageProp(ctx, prop, Math.max(60, h.def.damage * 3) * dtSec, null);
            break;
          }
        }
        if (!prop.alive) continue;

        // High-speed ram (dash or fast player ram) detonates barrel without patrolling enemies self-detonating.
        for (const ent of this.entities) {
          if (!ent.alive) continue;
          if (!(ent.flags.dashing || (ent.isPlayer && Math.abs(ent.vx) >= 240))) continue;
          const eRect = getCenteredRect(ent.x, ent.y, ent.width, ent.height);
          if (rectsOverlap(eRect, bRect)) {
            damageProp(ctx, prop, Math.max(prop.hp, 32), ent);
            break;
          }
        }
        if (!prop.alive) continue;

        // Boss charge or slam ram detonates barrel right in the Boss's face!
        if (this.boss && this.boss.alive) {
          const bossRect = getCenteredRect(this.boss.x, this.boss.y, this.boss.width, this.boss.height);
          if (
            rectsOverlap(bossRect, bRect) &&
            (this.boss.attackState === 'charge' ||
              this.boss.attackState === 'slam' ||
              Math.abs(this.boss.vx) >= 130)
          ) {
            damageProp(ctx, prop, prop.hp, null);
          }
        }
        continue;
      }

      if (prop.kind !== 'bunker_mg' && prop.kind !== 'bunker_mortar') {
        continue;
      }

      if (!canBunkersFire) {
        prop.telegraphTimerMs = 0;
        prop.burstLeft = 0;
        continue;
      }

      const cx = prop.x + prop.width * 0.5;
      const pivotY = prop.y + prop.height * 0.34;
      const dx = this.player.x - cx;
      const dy = this.player.y + this.player.height * 0.45 - pivotY;
      const dist = Math.hypot(dx, dy);
      prop.facing = dx < 0 ? -1 : 1;
      if (prop.kind === 'bunker_mg') {
        prop.aimAngle = Math.atan2(dy, dx);
      } else {
        prop.aimAngle = prop.facing === 1 ? -0.78 : Math.PI + 0.78;
      }

      const intervalMs = prop.fireIntervalMs ?? (prop.kind === 'bunker_mg' ? 1250 : 2100);
      if (prop.burstLeft > 0) {
        prop.burstTimerMs -= dtMs;
        if (prop.burstTimerMs <= 0) {
          this.fireBunkerMgRound(prop, ctx);
          prop.burstLeft -= 1;
          prop.burstTimerMs = BUNKER_MG_BURST_INTERVAL_MS;
        }
      } else if (prop.telegraphTimerMs > 0) {
        prop.telegraphTimerMs -= dtMs;
        prop.hitFlash = Math.max(prop.hitFlash, 0.55);
        if (prop.telegraphTimerMs <= 0) {
          prop.telegraphTimerMs = 0;
          prop.fireCooldownMs = intervalMs;
          if (prop.kind === 'bunker_mg') {
            this.fireBunkerMgRound(prop, ctx);
            prop.burstLeft = BUNKER_MG_BURST_COUNT - 1;
            prop.burstTimerMs = BUNKER_MG_BURST_INTERVAL_MS;
          } else {
            this.fireBunkerMortar(prop, ctx);
          }
        }
      } else {
        prop.fireCooldownMs = Math.max(0, prop.fireCooldownMs - dtMs);
        if (prop.fireCooldownMs <= 0 && dist <= BUNKER_RANGE_PX) {
          prop.telegraphTimerMs = prop.kind === 'bunker_mg' ? 320 : 480;
          prop.hitFlash = 0.75;
        }
      }
    }
  }

  private stepPickups(dtSec: number): void {
    const dtMs = dtSec * 1000;
    for (let i = this.pickups.length - 1; i >= 0; i--) {
      const p = this.pickups[i]!;
      p.ageMs += dtMs;
      p.bobPhase += dtSec * 4.5;
      p.lifeRatio = clamp(1 - p.ageMs / p.maxLifeMs, 0, 1);
      if (p.ageMs >= p.maxLifeMs) {
        this.pickups.splice(i, 1);
        continue;
      }

      if (p.grounded && p.standingPlatformIdx >= 0) {
        const carrier = this.platforms[p.standingPlatformIdx];
        if (carrier && !carrier.broken) {
          p.x = clamp(
            p.x + ((carrier.vx ?? 0) + (carrier.conveyorSpeed ?? 0)) * dtSec,
            48,
            this.bounds.worldWidth - 48,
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
        for (let pIdx = 0; pIdx < this.platforms.length; pIdx++) {
          const plat = this.platforms[pIdx]!;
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
        if (p.y + p.radius >= this.bounds.groundY) {
          p.y = this.bounds.groundY - p.radius;
          p.vy = 0;
          p.grounded = true;
          p.standingPlatformIdx = -1;
        }
      }

      if (this.player.alive) {
        // Magnetic vacuum pulls leftover drops to the player after clearing a zone.
        const targetY = this.player.y + this.player.height * 0.5;
        const maxReserve = this.player.stats.magSize * PVE_RULES.maxReserveMags;
        const canCollect =
          p.kind === 'repair'
            ? this.player.hp < this.player.maxHp
            : p.kind === 'ammo'
              ? this.player.ammo < this.player.maxAmmo || this.player.reserveAmmo < maxReserve
              : true;

        if (this.zoneCleared && canCollect) {
          const dx = this.player.x - p.x;
          const dy = targetY - p.y;
          const d = Math.max(1, Math.hypot(dx, dy));
          const pull = 540 * dtSec;
          p.x += (dx / d) * Math.min(pull, d);
          p.y += (dy / d) * Math.min(pull, d);
          p.grounded = true;
        }

        const dist = Math.hypot(p.x - this.player.x, p.y - targetY);
        if (canCollect && dist <= p.radius + Math.max(this.player.width, this.player.height) * 0.52) {
          this.collectPickup(p);
          this.pickups.splice(i, 1);
        }
      }
    }
  }

  private collectPickup(p: RuntimePickup): void {
    this.stats.pickupsCollected += 1;
    this.player.score += 15;
    this.stats.score = Math.round(this.player.score);
    let label = '';
    let color = '#ffe066';

    switch (p.kind) {
      case 'ammo': {
        const maxReserve = this.player.stats.magSize * PVE_RULES.maxReserveMags;
        this.player.reserveAmmo = Math.min(maxReserve, this.player.reserveAmmo + p.value);
        this.player.ammo = this.player.maxAmmo;
        this.player.ammoRegenTimerMs = 0;
        this.player.ammoRegenProgress = 0;
        label = `+${p.value} AMMO`;
        color = '#ffe066';
        break;
      }
      case 'repair':
        this.player.hp = Math.min(this.player.maxHp, this.player.hp + p.value);
        label = `+${p.value} HP`;
        color = '#6ef58f';
        break;
      case 'overcharge': {
        const buffMult =
          this.player.blueprint.hullId === 'hull_dome' &&
          hasPartMilestone(this.player.blueprint, 'hull', 2)
            ? 1.45
            : 1;
        this.player.flags.overchargeTimerMs = Math.max(
          this.player.flags.overchargeTimerMs,
          Math.round(OVERCHARGE_DURATION_MS * buffMult),
        );
        label = 'OVERCHARGE';
        color = '#ff9d2e';
        break;
      }
      case 'rapid_fire': {
        const buffMult =
          this.player.blueprint.hullId === 'hull_dome' &&
          hasPartMilestone(this.player.blueprint, 'hull', 2)
            ? 1.45
            : 1;
        this.player.flags.rapidFireTimerMs = Math.max(
          this.player.flags.rapidFireTimerMs,
          Math.round(RAPID_FIRE_DURATION_MS * buffMult),
        );
        label = 'RAPID FIRE';
        color = '#5ee3ff';
        break;
      }
      case 'scrap':
        this.stats.scrapEarned += p.value;
        label = `+${p.value} SCRAP`;
        color = '#ffd452';
        break;
    }

    this.events.emitVfx('pickup', p.x, p.y, { radius: 34, color });
    this.events.emitVfx('hit_text', this.player.x, this.player.y - 18, { text: label, color });
    this.events.emitAudio('pickup', { volume: 0.72 });
  }

  private buildCombatContext(): CombatContext {
    return {
      mode: 'pve',
      rng: this.rng,
      events: this.events,
      entities: this.entities,
      boss: this.boss,
      projectiles: this.projectiles,
      crates: this.crates,
      props: this.props,
      secretDoor: this.secretDoor,
      platforms: this.platforms,
      bounds: this.bounds,
      stats: this.stats,
      suddenDeath: false,
      hasShieldRule: PVE_RULES.hasShield,
      dailyMutators: this.dailyMutators.length > 0 ? this.dailyMutators : undefined,
      deployables: this.deployables,
      gravityScale: this.gravityScale,
      nextEntityId: () => `enemy_${this.entitySeq++}`,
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
      onCrateBroken: (crate) => {
        this.player.score += 20;
        this.stats.score = Math.round(this.player.score);
        const allowRepair = !this.dailyMutators.includes('vampiric_armor');
        const dropKind = crate.guaranteed && (allowRepair || crate.guaranteed !== 'repair')
          ? crate.guaranteed
          : rollSmartPickupKind(this.player, this.rng, allowRepair);
        if (dropKind === 'repair') {
          this.player.lowHpKillPity = 0;
        }
        this.spawnPickup(crate.x, crate.y + crate.height * 0.4, dropKind);
      },
      onSecretDoorBroken: () => {
        this.triggerSecretDoor();
      },
      onEntityKilled: (victim) => {
        if (victim.team === 'enemy') {
          this.stats.scrapEarned += this.difficultyScale.dmg > 1 ? 16 : 12;
          const allowRepair = !this.dailyMutators.includes('vampiric_armor');
          const hpRatio = this.player.hp / Math.max(1, this.player.maxHp);
          const lowHp = allowRepair && hpRatio < 0.35;
          if (lowHp && this.player.lowHpKillPity >= 3) {
            this.player.lowHpKillPity = 0;
            this.spawnPickup(victim.x, victim.y + victim.height * 0.45, 'repair');
          } else if (this.rng() < (lowHp ? 0.58 : ENEMY_DROP_CHANCE)) {
            const dropKind = rollSmartPickupKind(this.player, this.rng, allowRepair);
            if (dropKind === 'repair') {
              this.player.lowHpKillPity = 0;
            } else if (lowHp) {
              this.player.lowHpKillPity += 1;
            }
            this.spawnPickup(victim.x, victim.y + victim.height * 0.45, dropKind);
          } else if (lowHp) {
            this.player.lowHpKillPity += 1;
          }
        }
      },
      onPlatformDamaged: (platIdx, hp, hitFlash, broken) => {
        const basePlat = this.basePlatforms[platIdx];
        if (!basePlat) return;
        const key = getPlatformKey(basePlat, platIdx);
        const st = this.platformStates.get(key);
        if (st) {
          st.hp = hp;
          st.hitFlash = hitFlash;
          st.broken = broken;
        }
      },
      onPlatformBroken: (platIdx) => {
        this.releaseObjectsFromPlatform(platIdx);
      },
      onPropDestroyed: (prop) => {
        const cx = prop.x + prop.width * 0.5;
        if (prop.kind === 'bunker_mg' || prop.kind === 'bunker_mortar') {
          this.stats.enemiesDestroyed += 1;
          this.player.score += BUNKER_SCORE_REWARD;
          this.stats.score = Math.round(this.player.score);
          this.stats.scrapEarned += BUNKER_SCRAP_REWARD;
          if (prop.dropGuaranteed) {
            this.spawnPickup(cx, prop.y + prop.height * 0.4, prop.dropGuaranteed);
          }
        } else if (prop.kind === 'barricade' && prop.dropGuaranteed) {
          this.spawnPickup(cx, prop.y + prop.height * 0.4, prop.dropGuaranteed);
        }
      },
    };
  }

  selectChip(chipId: string): boolean {
    if (this.phase !== 'chip_draft' || !this.chipDraft) return false;
    const valid = this.chipDraft.choices.find((c) => c.id === chipId);
    if (!valid) return false;
    applyChipImmediateEffect(this.player, chipId);
    addOrStackActiveChip(this.activeChips, chipId);
    this.stats.chipsPicked = (this.stats.chipsPicked ?? 0) + 1;
    this.chipDraft = null;
    this.phase = 'zone_clear';
    this.events.emitAudio('chip_pick', { volume: 0.8 });
    this.events.emitVfx('pickup', this.player.x, this.player.y + this.player.height * 0.4, {
      radius: 56,
      color: valid.color,
      intensity: 1.2,
    });
    this.events.emitVfx('hit_text', this.player.x, this.player.y - 36, {
      text: valid.name,
      color: valid.color,
      intensity: 1.25,
    });
    return true;
  }

  rerollChipDraft(): boolean {
    if (this.phase !== 'chip_draft' || !this.chipDraft || this.chipDraft.rerollsLeft <= 0) {
      return false;
    }
    const choices = rollChipDraftChoices(this.player.chipIds, this.rng, 3);
    this.chipDraft = {
      choices,
      rerollsLeft: this.chipDraft.rerollsLeft - 1,
      roundLabel: this.chipDraft.roundLabel,
    };
    this.events.emitAudio('ui_click', { volume: 0.65, pitch: 1.15 });
    return true;
  }

  step(dtMs: number, p1Input: InputState): void {
    if (
      this.phase === 'victory' ||
      this.phase === 'defeat' ||
      this.phase === 'draw' ||
      this.phase === 'chip_draft'
    ) {
      return;
    }

    // Authentic arcade hitstop freezes simulation physics briefly on heavy impact.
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
    this.stats.durationSec = Math.round(this.timeMs / 100) / 10;
    this.cameraShake = Math.max(0, this.cameraShake - (dtMs / 1000) * 28);
    this.decayPlatformFlashes(dtSec);
    this.platforms = this.evaluateActivePlatforms(this.timeMs);

    // During boss_intro (1100ms), lock player & boss movement and attacks.
    if (this.phase === 'boss_intro') {
      this.phaseTimerMs -= dtMs;
      if (this.boss) {
        this.boss.hitFlash = Math.max(0, this.boss.hitFlash - dtSec * 4);
      }
      const maxCamX = Math.max(0, this.bounds.worldWidth - LOGICAL_WIDTH);
      const targetCamX = clamp(this.player.x - LOGICAL_WIDTH * 0.42, 0, maxCamX);
      this.cameraX = lerp(this.cameraX, targetCamX, clamp(dtSec * 7.5, 0, 1));
      this.cameraY = lerp(this.cameraY, 0, clamp(dtSec * 6.5, 0, 1));
      if (this.phaseTimerMs <= 0) {
        this.phase = 'playing';
        this.phaseTimerMs = 0;
      }
      return;
    }

    // Release delayed enemy spawns.
    for (let i = this.pendingSpawns.length - 1; i >= 0; i--) {
      const pending = this.pendingSpawns[i]!;
      pending.remainingMs -= simDtMs;
      if (pending.remainingMs <= 0) {
        this.pendingSpawns.splice(i, 1);
        this.spawnEnemyFromDef(pending.def);
      }
    }

    const ctx = this.buildCombatContext();

    // Update crate gravity/carry & door hit flashes.
    this.stepCrates(dtSec);
    if (this.secretDoor && this.secretDoor.active && !this.secretDoor.triggered) {
      this.secretDoor.pulsePhase += dtSec * 4;
      this.secretDoor.hitFlash = Math.max(0, this.secretDoor.hitFlash - dtSec * 6);
      const doorCx = this.secretDoor.x + this.secretDoor.width * 0.5;
      const near =
        Math.abs(this.player.x - doorCx) <= this.secretDoor.width * 0.85 + 48 &&
        Math.abs(this.player.y + this.player.height - (this.secretDoor.y + this.secretDoor.height)) <= 90;
      this.secretDoor.promptVisible = near;

      const interactPressed = p1Input.interact && !this.player.interactInputPrev;
      this.player.interactInputPrev = p1Input.interact;
      if (near && interactPressed) {
        this.triggerSecretDoor();
        return;
      }
    } else {
      this.player.interactInputPrev = p1Input.interact;
    }

    const wasBossZone = this.isBossZone;

    // Step player and enemies.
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
        tryDash(ent, moveDir, input, this.events, (dasher) => triggerDashEffects(ctx, dasher));
      }
      stepDash(ent, simDtMs, this.events);
      stepShield(ctx, ent, input, simDtMs);
      applyHorizontalMovement(ent, moveDir, dtSec, canControl, this.platforms);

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
      stepActiveMelee(ctx, ent, simDtMs);
      // Stop processing the old zone immediately if melee broke the secret door.
      if (!wasBossZone && this.isBossZone) {
        return;
      }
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

    // Remove dead enemy corpses promptly after spawning explosion VFX.
    this.entities = this.entities.filter((e) => e.isPlayer || e.alive);

    // Step Boss if in boss zone.
    if (this.boss) {
      stepBoss(ctx, this.boss, this.bossDef, this.player, dtSec, {
        onSummonEnemy: (archetype, x) => this.summonBossMinion(archetype, x),
        onDeathSequenceComplete: () => {
          this.stats.bossDefeated = true;
          const baseClearScrap =
            this.stage.scrapReward +
            this.bossDef.scrapReward +
            (this.stats.usedSecretDoor ? SECRET_DOOR_BONUS_SCRAP : 0);
          const rewardMult = this.difficultyScale.dmg > 1 ? 1.35 : 1;
          const comboMult = getComboScrapMult(this.stats.maxCombo);
          this.stats.scrapEarned += Math.floor(baseClearScrap * rewardMult * comboMult);
          if (this.dailyMutators.includes('elite_surge')) {
            this.stats.scrapEarned = Math.round(this.stats.scrapEarned * 1.8);
          }
          this.stats.score = Math.round(this.player.score);
          this.stats.grade = computePveGrade(this.stats, this.player.maxHp);
          this.winner = 'player';
          this.endReason = 'boss_defeated';
          this.phase = 'victory';
          this.slowMoScale = 1;
          this.slowMoTimerMs = 0;
          this.events.emitAudio('victory', { volume: 0.9 });
        },
      });
    }

    // Collisions, projectiles, hazards, pickups.
    resolveEntityCollisions(this.entities, this.boss, dtSec, this.bounds, {
      onContactDamage: (atk, def, dmg, kx, ky, reason) => {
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
      onBossContact: (_boss, victim, dmg, kx) => {
        applyDamageToEntity(ctx, victim, dmg * this.difficultyScale.dmg, null, {
          knockX: kx,
          knockY: -220,
          stunMs: 260,
        });
      },
      onBossHitByEntity: (atk, boss, dmg, hitX, hitY, reason) => {
        const sawShred =
          reason === 'saw' &&
          atk.blueprint.chassisId === 'chassis_saw_wheel' &&
          hasPartMilestone(atk.blueprint, 'chassis', 1);
        const spikeRam =
          reason === 'ram' &&
          atk.blueprint.hullId === 'hull_spike' &&
          hasPartMilestone(atk.blueprint, 'hull', 1);
        applyDamageToBoss(
          ctx,
          boss,
          dmg,
          atk,
          hitX,
          hitY,
          sawShred || spikeRam ? 0.35 : reason === 'ram' ? 0.25 : 0.12,
        );
      },
    });

    const doorBroken = stepProjectiles(ctx, dtSec);
    if (doorBroken) {
      return;
    }
    this.stepProps(ctx, dtSec, simDtMs);
    stepHazards(ctx, this.hazards, this.entities, simDtMs);
    this.stepPickups(dtSec);

    // Boss hit by enemy? Already guarded by isHostileTeam.
    if (this.boss && this.boss.alive && this.player.alive && this.boss.hp <= 0) {
      applyDamageToBoss(ctx, this.boss, 0, this.player, this.boss.x, this.boss.y);
    }

    // Check player defeat.
    if (!this.player.alive) {
      const bossProgress =
        this.isBossZone && this.boss
          ? clamp(1 - this.boss.hp / Math.max(1, this.boss.maxHp), 0, 1)
          : 0;
      const defeatProgressScrap = Math.round(
        this.zoneIndex * 25 + bossProgress * this.bossDef.scrapReward * 0.35,
      );
      this.stats.scrapEarned += defeatProgressScrap;
      this.stats.score = Math.round(this.player.score);
      this.stats.grade = 'C';
      this.winner = this.isBossZone ? 'boss' : 'enemy';
      this.endReason = 'hp_zero';
      this.phase = 'defeat';
      this.slowMoScale = 1;
      this.slowMoTimerMs = 0;
      this.events.emitAudio('defeat', { volume: 0.85 });
      return;
    }

    // Zone clear & GO! progression logic (non-boss zones; bunkers count as clear targets!).
    if (!this.isBossZone) {
      const aliveEnemies = this.entities.filter((e) => e.team === 'enemy' && e.alive).length;
      const aliveBunkers = this.props.filter(
        (p) => p.alive && (p.kind === 'bunker_mg' || p.kind === 'bunker_mortar'),
      ).length;
      if (!this.zoneCleared && aliveEnemies === 0 && aliveBunkers === 0 && this.pendingSpawns.length === 0) {
        this.zoneCleared = true;
        this.advanceArrowVisible = true;
        this.bounds.unlockRightWall = true;
        if (this.phase === 'playing') {
          if (
            this.enableChipDraft &&
            (this.zoneIndex === 0 || this.zoneIndex === 1) &&
            !this.chipDraftOpenedZones.has(this.zoneIndex)
          ) {
            this.chipDraftOpenedZones.add(this.zoneIndex);
            this.chipDraft = {
              choices: rollChipDraftChoices(this.player.chipIds, this.rng, 3),
              rerollsLeft: 1,
              roundLabel: `战区 ${this.zoneIndex + 1} 通关`,
            };
            this.phase = 'chip_draft';
          } else {
            this.phase = 'zone_clear';
          }
        }
        this.events.emitAudio('zone_clear', { volume: 0.82 });
        if (this.phase === 'zone_clear') {
          this.events.emitVfx('hit_text', this.player.x, this.player.y - 36, {
            text: 'GO! >>>',
            color: '#ffe066',
            intensity: 1.3,
          });
        }
      }

      if (this.zoneCleared && this.player.x >= this.bounds.worldWidth - this.bounds.wallInset - this.player.width * 0.85) {
        if (this.zoneIndex + 1 < this.stage.zones.length) {
          this.loadZone(this.zoneIndex + 1);
        } else {
          this.enterBossZone(false);
        }
      }
    }

    // Smooth camera tracking clamped to world bounds (with vertical elevation follow).
    const maxCamX = Math.max(0, this.bounds.worldWidth - LOGICAL_WIDTH);
    const targetCamX = clamp(this.player.x - LOGICAL_WIDTH * 0.42, 0, maxCamX);
    this.cameraX = lerp(this.cameraX, targetCamX, clamp(dtSec * 7.5, 0, 1));
    const targetCamY = this.player.y < 290 ? clamp(this.player.y - 290, -90, 0) : 0;
    this.cameraY = lerp(this.cameraY, targetCamY, clamp(dtSec * 6.5, 0, 1));
  }

  getSnapshot(overridePhase?: GamePhase): GameSnapshot {
    const stepEvts = this.events.getStepEvents();
    const currentZone = this.stage.zones[Math.min(this.zoneIndex, this.stage.zones.length - 1)]!;
    return {
      tick: this.tick,
      timeMs: this.timeMs,
      mode: 'pve',
      phase: overridePhase ?? this.phase,
      phaseTimerMs: this.phaseTimerMs,
      countdownValue: 0,
      timeRemainingMs: 0,
      suddenDeath: false,
      stageId: this.stage.id,
      arenaId: undefined,
      stageName: this.stage.name,
      bgArt: this.stage.bgArt,
      skyTint: this.stage.skyTint,
      accentColor: this.stage.accentColor,
      zoneIndex: this.zoneIndex,
      totalZones: this.stage.zones.length,
      zoneName: this.isBossZone ? this.bossDef.name : currentZone.name,
      isBossZone: this.isBossZone,
      zoneCleared: this.zoneCleared,
      advanceArrowVisible: this.advanceArrowVisible,
      cameraX: this.cameraX,
      cameraY: this.cameraY,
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
      secretDoor: this.secretDoor ? toSecretDoorSnapshot(this.secretDoor) : null,
      vfxEvents: stepEvts.vfx,
      audioEvents: stepEvts.audio,
      winner: this.winner,
      endReason: this.endReason,
      stats: { ...this.stats },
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
        timeLimitSec: PVE_RULES.timeLimitSec,
        suddenDeathSec: PVE_RULES.suddenDeathSec,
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
