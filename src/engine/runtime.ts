import {
  computeBuildSynergies,
  computeCombatStats,
  getChassisById,
  getComboRank,
  getHullById,
  sanitizeUpgradeLevels,
  type ActiveSynergySnapshot,
  type AudioEvent,
  type AudioEventType,
  type BossSnapshot,
  type CombatStats,
  type ComboRank,
  type CrateSnapshot,
  type DailyMutatorId,
  type DeployableSnapshot,
  type EnemyArchetype,
  type EnemyEliteKind,
  type EntitySnapshot,
  type GameMode,
  type HazardDef,
  type HazardSnapshot,
  type JumpPadSnapshot,
  type MatchStats,
  type PickupKind,
  type PickupSnapshot,
  type PlatformDef,
  type ProjectileKind,
  type ProjectileSnapshot,
  type SecretDoorSnapshot,
  type StagePropSnapshot,
  type TeamSide,
  type VehicleBlueprint,
  type VehicleUpgradeLevels,
  type VfxEvent,
  type VfxEventType,
} from '@shared/index';

export const FIXED_DT_MS = 1000 / 60;
export const MAX_STEP_DT_MS = 100;
export const GRAVITY = 1350;
export const MAX_FALL_SPEED = 920;
export const BOSS_DEATH_DURATION_MS = 1500;

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Deterministic PRNG (Mulberry32) when seed is provided, else Math.random. */
export function createRng(seed?: number): () => number {
  if (seed === undefined || !Number.isFinite(seed)) {
    return () => Math.random();
  }
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface RectBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
  cx: number;
  cy: number;
}

export function getCenteredRect(x: number, y: number, width: number, height: number): RectBounds {
  return {
    left: x - width / 2,
    right: x + width / 2,
    top: y,
    bottom: y + height,
    cx: x,
    cy: y + height / 2,
  };
}

export function getTopLeftRect(x: number, y: number, width: number, height: number): RectBounds {
  return {
    left: x,
    right: x + width,
    top: y,
    bottom: y + height,
    cx: x + width / 2,
    cy: y + height / 2,
  };
}

export function rectsOverlap(a: RectBounds, b: RectBounds): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

export function circleIntersectsRect(
  cx: number,
  cy: number,
  radius: number,
  rect: RectBounds,
): boolean {
  const closestX = clamp(cx, rect.left, rect.right);
  const closestY = clamp(cy, rect.top, rect.bottom);
  const dx = cx - closestX;
  const dy = cy - closestY;
  return dx * dx + dy * dy <= radius * radius;
}

/**
 * Slab-based segment vs AABB intersection test. Returns entry parameter t in [0, 1] or null.
 */
export function segmentIntersectsRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rect: { left: number; right: number; top: number; bottom: number },
): number | null {
  const dx = x2 - x1;
  const dy = y2 - y1;
  let tMin = 0;
  let tMax = 1;

  if (Math.abs(dx) < 1e-8) {
    if (x1 < rect.left || x1 > rect.right) return null;
  } else {
    const inv = 1 / dx;
    let t1 = (rect.left - x1) * inv;
    let t2 = (rect.right - x1) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }

  if (Math.abs(dy) < 1e-8) {
    if (y1 < rect.top || y1 > rect.bottom) return null;
  } else {
    const inv = 1 / dy;
    let t1 = (rect.top - y1) * inv;
    let t2 = (rect.bottom - y1) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }

  return tMin;
}

export class EventQueue {
  private nextVfxId = 1;
  private nextAudioId = 1;
  private pendingVfx: VfxEvent[] = [];
  private pendingAudio: AudioEvent[] = [];
  private stepVfx: VfxEvent[] = [];
  private stepAudio: AudioEvent[] = [];

  beginStep(): void {
    this.stepVfx = [];
    this.stepAudio = [];
  }

  emitVfx(type: VfxEventType, x: number, y: number, extra?: Omit<VfxEvent, 'id' | 'type' | 'x' | 'y'>): VfxEvent {
    const evt: VfxEvent = {
      id: this.nextVfxId++,
      type,
      x,
      y,
      ...extra,
    };
    this.pendingVfx.push(evt);
    this.stepVfx.push(evt);
    return evt;
  }

  emitAudio(type: AudioEventType, extra?: Omit<AudioEvent, 'id' | 'type'>): AudioEvent {
    const evt: AudioEvent = {
      id: this.nextAudioId++,
      type,
      ...extra,
    };
    this.pendingAudio.push(evt);
    this.stepAudio.push(evt);
    return evt;
  }

  getStepEvents(): { vfx: VfxEvent[]; audio: AudioEvent[] } {
    return {
      vfx: [...this.stepVfx],
      audio: [...this.stepAudio],
    };
  }

  drain(): { vfx: VfxEvent[]; audio: AudioEvent[] } {
    const drained = {
      vfx: this.pendingVfx,
      audio: this.pendingAudio,
    };
    this.pendingVfx = [];
    this.pendingAudio = [];
    return drained;
  }

  reset(): void {
    this.pendingVfx = [];
    this.pendingAudio = [];
    this.stepVfx = [];
    this.stepAudio = [];
  }
}

export interface EnemyAiMemory {
  actionTimerMs: number;
  strafeDir: 1 | -1;
  jumpCooldownMs: number;
  jumpHoldMs: number;
  guardTimerMs: number;
  guardCooldownMs: number;
  firePauseTimerMs: number;
  damageScale: number;
  preferredRangeMin: number;
  preferredRangeMax: number;
  aggression: number;
}

export interface RuntimeEntity extends EntitySnapshot {
  stats: CombatStats;
  upgradeLevels: VehicleUpgradeLevels;
  fireCooldownMs: number;
  ammoRegenTimerMs: number;
  ammoRegenDelayMs: number;
  emergencyRegenTimerMs: number;
  meleeCooldownMs: number;
  meleeHitIds: Set<string>;
  meleeHitCooldowns: Map<string, number>;
  flamerCastHits: Map<string, number>;
  flamerDetonateCooldowns: Map<string, number>;
  sawVampHealedThisCast: number;
  meleeTickAccumMs: number;
  airJumpsLeft: number;
  coyoteTimerMs: number;
  jumpBufferTimerMs: number;
  dropThroughTimerMs: number;
  shieldCooldownMs: number;
  shieldActiveTimerMs: number;
  shieldElapsedMs: number;
  shieldInputPrev: boolean;
  jumpInputPrev: boolean;
  interactInputPrev: boolean;
  hazardInvulnMs: number;
  burnTickAccumMs: number;
  burnDpsActive: number;
  burnSourceId: string | null;
  burnSourceTeam: TeamSide | null;
  hookedTimerMs: number;
  hookSourceId: string | null;
  contactSawTickMs: number;
  ramCooldownMs: number;
  flipDurationMs: number;
  flipElapsedMs: number;
  outOfCombatTimerMs: number;
  bastionRegenAccumMs: number;
  dodgeCooldownMs: number;
  postMeleeBuffTimerMs: number;
  postMeleeDamageReady: boolean;
  sawSlamCooldownMs: number;
  lastAirborneVy: number;
  comboCount: number;
  comboTimerMs: number;
  weaponHeat: number;
  landingSquash: number;
  shieldParryFlash: number;
  standingPlatformIdx: number;
  dashCooldownMs: number;
  dashMaxCooldownMs: number;
  dashTimerMs: number;
  dashDir: 1 | -1;
  dashPrevInput: boolean;
  dashArcTimerMs: number;
  overdriveGauge: number;
  overdriveActiveMs: number;
  overdriveChargeLockMs: number;
  overdriveOrbitalTimerMs: number;
  eliteKind?: EnemyEliteKind;
  cryoSlowTimerMs: number;
  sniperLockProgress: number;
  sniperTargetX: number;
  sniperTargetY: number;
  activeSynergies: ActiveSynergySnapshot[];
  chipIds: string[];
  comboRank: ComboRank;
  titanReactionCooldownMs: number;
  titanShieldMs: number;
  viperFirstStrikeReady: boolean;
  omniSlamCooldownMs: number;
  magFluxAccumMs: number;
  orbitalBeaconTimerMs: number;
  reviveAvailable: boolean;
  lastStandAvailable: boolean;
  lowHpKillPity: number;
  dodgeCounterTimerMs: number;
  viperStrikeCooldownMs: number;
  omniDriftCooldownMs: number;
  lastComboVolleyId: number;
  chainProcCooldownMs: number;
  critHealCooldownMs: number;
  knoxShockwaveTimerMs: number;
  comboGainCooldownMs: number;
  comboDmgAccum: number;
  sizeScale: number;
  targetSizeScale: number;
  partyBubbleTimerMs: number;
  giantTimerMs: number;
  shrunkTimerMs: number;
  springBootsTimerMs: number;
  jackpotTimerMs: number;
  swapTimerMs: number;
  swapPartnerId: string | null;
  swapTargetX?: number;
  swapTargetY?: number;
  emergencyDropTriggered: boolean;
  enemyMeta?: EnemyAiMemory;
  aiMemory?: {
    reactionTimerMs: number;
    decisionTimerMs: number;
    strafeDir: 1 | -1;
    burstHoldMs: number;
    burstRestMs: number;
    wantJump: boolean;
    jumpHoldMs: number;
  };
}

export interface RuntimeProjectile extends ProjectileSnapshot {
  prevX: number;
  prevY: number;
  hitIds: Set<string>;
  ownerTeam: TeamSide;
  armorBypass: number;
  knockback: number;
  pullForce: number;
  sourceRefId: string;
  burnDps?: number;
  empShieldDrainMs?: number;
  parried?: boolean;
  isSubmunition?: boolean;
  splitKind?: 'howitzer_frag' | 'mortar_cluster';
  bouncesLeft?: number;
  igniteOnBlast?: boolean;
  blastBurnDps?: number;
  concussionStunMs?: number;
  chainLightningDamage?: number;
  singularityRadius?: number;
  overheatedShot?: boolean;
  cryoSlowMs?: number;
  homingStrength?: number;
  isDragonBreath?: boolean;
  armorShred?: boolean;
  empShieldBreak?: boolean;
  orbitalTargetX?: number;
  orbitalTargetY?: number;
  orbitalDelayMs?: number;
  sourceTurretId?: string;
  originX?: number;
  originY?: number;
  volleyId?: number;
  pelletScale?: number;
  chipChainLightningDamage?: number;
  anvilHoverMs?: number;
  anvilTargetX?: number;
  anvilGroundY?: number;
  partyBounceCooldowns?: Map<string, number>;
}

export interface RuntimeDeployable extends DeployableSnapshot {
  ageMs: number;
  maxLifeMs: number;
  fireCooldownMs: number;
  missileCooldownMs: number;
  vy: number;
  grounded: boolean;
  hitFlash: number;
  damage: number;
  range: number;
  detonated: boolean;
  ownerIsPlayer: boolean;
  standingPlatformIdx?: number;
}

export interface RuntimePickup extends PickupSnapshot {
  ageMs: number;
  maxLifeMs: number;
  standingPlatformIdx: number;
  vx?: number;
}

export interface RuntimeCrate extends CrateSnapshot {
  guaranteed?: PickupKind;
  vy: number;
  grounded: boolean;
  standingPlatformIdx: number;
  tier?: 'normal' | 'mystery' | 'golden';
  parachute?: boolean;
  swayPhase?: number;
  baseX?: number;
}

export interface RuntimeHazard extends HazardSnapshot {
  def: HazardDef;
  timerMs: number;
}

export interface RuntimeJumpPad extends JumpPadSnapshot {
  cooldownTimerMs: number;
}

export interface RuntimeProp extends StagePropSnapshot {
  vy: number;
  grounded: boolean;
  standingPlatformIdx: number;
  fireCooldownMs: number;
  telegraphTimerMs: number;
  burstLeft: number;
  burstTimerMs: number;
  chainDetonateTimerMs: number | null;
  detonated: boolean;
  destroyAgeMs: number;
}

export interface PlatformRuntimeState {
  hp: number;
  maxHp: number;
  hitFlash: number;
  broken: boolean;
}

export interface RuntimeSecretDoor extends SecretDoorSnapshot {
  hp: number;
  maxHp: number;
  hitFlash: number;
  triggered: boolean;
}

export interface WorldBounds {
  worldWidth: number;
  worldHeight: number;
  groundY: number;
  wallInset: number;
  unlockRightWall?: boolean;
}

export interface CombatContext {
  mode: GameMode;
  rng: () => number;
  events: EventQueue;
  entities: RuntimeEntity[];
  boss: RuntimeBoss | null;
  projectiles: RuntimeProjectile[];
  crates: RuntimeCrate[];
  props: RuntimeProp[];
  secretDoor: RuntimeSecretDoor | null;
  platforms: PlatformDef[];
  bounds: WorldBounds;
  stats: MatchStats;
  suddenDeath: boolean;
  hasShieldRule: boolean;
  dailyMutators?: DailyMutatorId[];
  deployables?: RuntimeDeployable[];
  gravityScale?: number;
  partyMode?: boolean;
  turboMayhemActive?: boolean;
  nextEntityId: () => string;
  nextProjectileId: () => string;
  nextDeployableId?: () => string;
  requestCameraShake: (amount: number) => void;
  requestHitstop?: (ms: number) => void;
  requestSlowMo?: (scale: number, durationMs: number) => void;
  onCrateBroken?: (crate: RuntimeCrate, breaker?: RuntimeEntity | null) => void;
  onSecretDoorBroken?: (door: RuntimeSecretDoor) => void;
  onEntityKilled?: (victim: RuntimeEntity, killerId: string | null) => void;
  onBossDamaged?: (boss: RuntimeBoss, dmg: number) => void;
  onPlatformDamaged?: (platIdx: number, hp: number, hitFlash: number, broken: boolean) => void;
  onPlatformBroken?: (platIdx: number) => void;
  onPropDestroyed?: (prop: RuntimeProp, source: RuntimeEntity | null) => void;
  onDashUsed?: (ent: RuntimeEntity) => void;
  onOverdriveUsed?: (ent: RuntimeEntity) => void;
  onEliteKilled?: (victim: RuntimeEntity, killerId: string | null) => void;
}

export interface BossOrbitalStrike {
  x: number;
  timerMs: number;
  maxTimerMs: number;
  radius: number;
  damage: number;
}

export interface RuntimeBoss extends BossSnapshot {
  attackTimerMs: number;
  stateDurationMs: number;
  pendingAttack: 'charge' | 'barrage' | 'slam' | 'summon' | 'laser_sweep' | null;
  attackPatternIndex: number;
  subTimerMs: number;
  laserAngle: number;
  laserLength: number;
  deathExplosionTimerMs: number;
  deathProgress: number;
  summonedCount: number;
  phaseTransitionFlashMs: number;
  chargeDir: 1 | -1;
  contactDamageCooldownMs: number;
  invulnTimerMs: number;
  speedMult: number;
  fireRateMult: number;
  burnTimerMs: number;
  burnTickAccumMs: number;
  burnDpsActive: number;
  burnSourceId: string | null;
  burnSourceTeam: TeamSide | null;
  damageScale: number;
  phaseThresholds: number[];
  cryoSlowTimerMs?: number;
  orbitalStrikes?: BossOrbitalStrike[];
}

export function createEmptyMatchStats(): MatchStats {
  return {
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
    score: 0,
    p2DamageDealt: 0,
    p2ShieldsUsed: 0,
    p2FlippedOpponents: 0,
    perfectParries: 0,
  };
}

export function createRuntimeEntity(options: {
  id: string;
  team: TeamSide;
  isPlayer: boolean;
  name?: string;
  archetype?: EnemyArchetype;
  blueprint: VehicleBlueprint;
  x: number;
  groundY: number;
  facing: 1 | -1;
  reserveAmmo: number;
  maxShieldCharges: number;
  hpScale?: number;
  eliteKind?: EnemyEliteKind;
  lastStandAvailable?: boolean;
  enemyMeta?: EnemyAiMemory;
}): RuntimeEntity {
  const hull = getHullById(options.blueprint.hullId);
  const chassis = getChassisById(options.blueprint.chassisId);
  const upgradeLevels = sanitizeUpgradeLevels(options.blueprint.upgrades);
  const stats = computeCombatStats(options.blueprint, upgradeLevels);
  const maxHp = Math.max(30, Math.round(stats.hp * (options.hpScale ?? 1)));
  const width = hull.profile.bodyWidth;
  const height = hull.profile.bodyHeight + chassis.profile.clearance;
  const synergiesEnabled =
    options.isPlayer || options.team === 'player' || options.team === 'p2';
  const activeSynergies = synergiesEnabled
    ? computeBuildSynergies(options.blueprint).active
    : [];

  return {
    id: options.id,
    team: options.team,
    isPlayer: options.isPlayer,
    name: options.name ?? options.blueprint.name,
    archetype: options.archetype,
    blueprint: {
      ...options.blueprint,
      emblem: { ...options.blueprint.emblem, pixelGrid: [...options.blueprint.emblem.pixelGrid] },
      ...(options.blueprint.upgrades ? { upgrades: { ...upgradeLevels } } : {}),
      ...(options.blueprint.pvpUpgrades ? { pvpUpgrades: { ...options.blueprint.pvpUpgrades } } : {}),
    },
    x: options.x,
    y: options.groundY - height,
    vx: 0,
    vy: 0,
    width,
    height,
    facing: options.facing,
    tiltAngle: 0,
    wheelAngle: 0,
    legPhase: 0,
    aimAngle: options.facing === 1 ? 0 : Math.PI,
    recoilOffset: 0,
    muzzleFlash: 0,
    hp: maxHp,
    maxHp,
    armor: stats.armor,
    ammo: stats.magSize,
    maxAmmo: stats.magSize,
    ammoRegenProgress: 0,
    reserveAmmo: options.reserveAmmo,
    shieldCharges: options.maxShieldCharges,
    maxShieldCharges: options.maxShieldCharges,
    shieldCooldownProgress: 1,
    meleeCooldownProgress: 1,
    meleeTimerMs: 0,
    meleeAngle: options.facing === 1 ? 0 : Math.PI,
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
      overdriving: false,
      chilled: false,
    },
    stats,
    upgradeLevels,
    fireCooldownMs: 0,
    ammoRegenTimerMs: 0,
    ammoRegenDelayMs: 0,
    emergencyRegenTimerMs: 0,
    meleeCooldownMs: 0,
    meleeHitIds: new Set<string>(),
    meleeHitCooldowns: new Map<string, number>(),
    flamerCastHits: new Map<string, number>(),
    flamerDetonateCooldowns: new Map<string, number>(),
    sawVampHealedThisCast: 0,
    meleeTickAccumMs: 0,
    airJumpsLeft: stats.airJumps,
    coyoteTimerMs: 110,
    jumpBufferTimerMs: 0,
    dropThroughTimerMs: 0,
    shieldCooldownMs: 0,
    shieldActiveTimerMs: 0,
    shieldElapsedMs: 0,
    shieldInputPrev: false,
    jumpInputPrev: false,
    interactInputPrev: false,
    hazardInvulnMs: 0,
    burnTickAccumMs: 0,
    burnDpsActive: 0,
    burnSourceId: null,
    burnSourceTeam: null,
    hookedTimerMs: 0,
    hookSourceId: null,
    contactSawTickMs: 0,
    ramCooldownMs: 0,
    flipDurationMs: 0,
    flipElapsedMs: 0,
    outOfCombatTimerMs: 0,
    bastionRegenAccumMs: 0,
    dodgeCooldownMs: 0,
    postMeleeBuffTimerMs: 0,
    postMeleeDamageReady: false,
    sawSlamCooldownMs: 0,
    lastAirborneVy: 0,
    comboCount: 0,
    comboTimerMs: 0,
    weaponHeat: 0,
    landingSquash: 0,
    shieldParryFlash: 0,
    standingPlatformIdx: -1,
    dashCooldownMs: 0,
    dashMaxCooldownMs: 1800,
    dashTimerMs: 0,
    dashDir: options.facing,
    dashPrevInput: false,
    dashArcTimerMs: 0,
    overdriveGauge: 0,
    overdriveActiveMs: 0,
    overdriveChargeLockMs: 0,
    overdriveOrbitalTimerMs: 0,
    eliteKind: options.eliteKind,
    cryoSlowTimerMs: 0,
    sniperLockProgress: 0,
    sniperTargetX: options.x + options.facing * 240,
    sniperTargetY: options.groundY - height * 0.5,
    activeSynergies,
    chipIds: [],
    comboRank: getComboRank(0),
    titanReactionCooldownMs: 0,
    titanShieldMs: 0,
    viperFirstStrikeReady: true,
    omniSlamCooldownMs: 0,
    magFluxAccumMs: 0,
    orbitalBeaconTimerMs: 6000,
    reviveAvailable: false,
    lastStandAvailable: options.lastStandAvailable ?? options.maxShieldCharges === 0,
    lowHpKillPity: 0,
    dodgeCounterTimerMs: 0,
    viperStrikeCooldownMs: 0,
    omniDriftCooldownMs: 0,
    lastComboVolleyId: -1,
    chainProcCooldownMs: 0,
    critHealCooldownMs: 0,
    knoxShockwaveTimerMs: 0,
    comboGainCooldownMs: 0,
    comboDmgAccum: 0,
    sizeScale: 1,
    targetSizeScale: 1,
    partyBubbleTimerMs: 0,
    giantTimerMs: 0,
    shrunkTimerMs: 0,
    springBootsTimerMs: 0,
    jackpotTimerMs: 0,
    swapTimerMs: 0,
    swapPartnerId: null,
    emergencyDropTriggered: false,
    enemyMeta: options.enemyMeta,
  };
}

export function isHostileTeam(a: TeamSide, b: TeamSide): boolean {
  if (a === b) return false;
  if ((a === 'enemy' || a === 'boss') && (b === 'enemy' || b === 'boss')) return false;
  return true;
}

export function toEntitySnapshot(e: RuntimeEntity): EntitySnapshot {
  return {
    id: e.id,
    team: e.team,
    isPlayer: e.isPlayer,
    name: e.name,
    archetype: e.archetype,
    blueprint: e.blueprint,
    x: e.x,
    y: e.y,
    vx: e.vx,
    vy: e.vy,
    width: e.width,
    height: e.height,
    facing: e.facing,
    tiltAngle: e.tiltAngle,
    wheelAngle: e.wheelAngle,
    legPhase: e.legPhase,
    aimAngle: e.aimAngle,
    recoilOffset: e.recoilOffset,
    muzzleFlash: e.muzzleFlash,
    hp: e.hp,
    maxHp: e.maxHp,
    armor: e.armor,
    ammo: e.ammo,
    maxAmmo: e.maxAmmo,
    ammoRegenProgress: e.ammoRegenProgress,
    reserveAmmo: e.reserveAmmo,
    shieldCharges: e.shieldCharges,
    maxShieldCharges: e.maxShieldCharges,
    shieldCooldownProgress: e.shieldCooldownProgress,
    meleeCooldownProgress: e.meleeCooldownProgress,
    meleeTimerMs: e.meleeTimerMs,
    meleeAngle: e.meleeAngle,
    hitFlash: e.hitFlash,
    alive: e.alive,
    score: e.score,
    damageDealt: e.damageDealt,
    kills: e.kills,
    weaponHeat: e.weaponHeat,
    landingSquash: e.landingSquash,
    shieldParryFlash: e.shieldParryFlash,
    comboCount: e.comboCount,
    overdriveGauge: clamp(e.overdriveGauge, 0, 100),
    overdriveActiveMs: Math.max(0, e.overdriveActiveMs),
    dashCooldownProgress:
      e.dashMaxCooldownMs > 0
        ? clamp(1 - e.dashCooldownMs / e.dashMaxCooldownMs, 0, 1)
        : 1,
    dashTimerMs: Math.max(0, e.dashTimerMs),
    eliteKind: e.eliteKind,
    cryoSlowTimerMs: Math.max(0, e.cryoSlowTimerMs),
    sniperLockProgress: clamp(e.sniperLockProgress, 0, 1),
    sniperTargetX: e.sniperTargetX,
    sniperTargetY: e.sniperTargetY,
    activeSynergies: e.activeSynergies.length > 0 ? e.activeSynergies.map((s) => ({ ...s })) : undefined,
    ...(e.sizeScale !== 1 ? { sizeScale: e.sizeScale } : {}),
    ...(e.swapTargetX !== undefined && e.swapTargetY !== undefined
      ? { swapTargetX: e.swapTargetX, swapTargetY: e.swapTargetY }
      : {}),
    flags: {
      ...e.flags,
      overdriving: e.overdriveActiveMs > 0,
      chilled: e.cryoSlowTimerMs > 0,
      ...(e.partyBubbleTimerMs > 0 ? { partyBubbleTimerMs: e.partyBubbleTimerMs } : {}),
      ...(e.giantTimerMs > 0 ? { giantTimerMs: e.giantTimerMs } : {}),
      ...(e.shrunkTimerMs > 0 ? { shrunkTimerMs: e.shrunkTimerMs } : {}),
      ...(e.springBootsTimerMs > 0 ? { springBootsTimerMs: e.springBootsTimerMs } : {}),
      ...(e.jackpotTimerMs > 0 ? { jackpotTimerMs: e.jackpotTimerMs } : {}),
      ...(e.swapTimerMs > 0 ? { swapTimerMs: e.swapTimerMs } : {}),
    },
  };
}

export function toDeployableSnapshot(d: RuntimeDeployable): DeployableSnapshot {
  return {
    id: d.id,
    ownerId: d.ownerId,
    team: d.team,
    kind: d.kind,
    x: d.x,
    y: d.y,
    width: d.width,
    height: d.height,
    hp: d.hp,
    maxHp: d.maxHp,
    aimAngle: d.aimAngle,
    muzzleFlash: d.muzzleFlash,
    lifeRatio: d.maxLifeMs > 0 ? clamp(1 - d.ageMs / d.maxLifeMs, 0, 1) : 0,
    alive: d.alive,
    levelTier: d.levelTier,
  };
}

export function toBossSnapshot(b: RuntimeBoss): BossSnapshot {
  return {
    id: b.id,
    name: b.name,
    nameEn: b.nameEn,
    x: b.x,
    y: b.y,
    vx: b.vx,
    vy: b.vy,
    width: b.width,
    height: b.height,
    facing: b.facing,
    hp: b.hp,
    maxHp: b.maxHp,
    armor: b.armor,
    phase: b.phase,
    totalPhases: b.totalPhases,
    phaseName: b.phaseName,
    attackState: b.attackState,
    attackProgress: b.attackProgress,
    pendingAttack: b.pendingAttack,
    laserAngle: b.laserAngle,
    laserLength: b.laserLength,
    deathProgress: b.alive
      ? 0
      : clamp(1 - Math.max(0, b.deathExplosionTimerMs) / BOSS_DEATH_DURATION_MS, 0, 1),
    weakPointX: b.weakPointX,
    weakPointY: b.weakPointY,
    weakPointExposed: b.weakPointExposed,
    hitFlash: b.hitFlash,
    alive: b.alive,
    primaryColor: b.primaryColor,
    secondaryColor: b.secondaryColor,
    accentColor: b.accentColor,
  };
}

export function toProjectileSnapshot(p: RuntimeProjectile): ProjectileSnapshot {
  return {
    id: p.id,
    ownerId: p.ownerId,
    team: p.team,
    kind: p.kind,
    x: p.x,
    y: p.y,
    vx: p.vx,
    vy: p.vy,
    radius: p.radius,
    angle: p.angle,
    damage: p.damage,
    blastRadius: p.blastRadius,
    color: p.color,
    ageMs: p.ageMs,
    maxLifeMs: p.maxLifeMs,
    piercing: p.piercing,
    gravityScale: p.gravityScale,
    trail: p.trail ? p.trail.map((pt) => ({ x: pt.x, y: pt.y })) : undefined,
  };
}

export function toPickupSnapshot(p: RuntimePickup): PickupSnapshot {
  return {
    id: p.id,
    kind: p.kind,
    x: p.x,
    y: p.y,
    vy: p.vy,
    radius: p.radius,
    value: p.value,
    bobPhase: p.bobPhase,
    lifeRatio: p.lifeRatio,
    grounded: p.grounded,
  };
}

export function toCrateSnapshot(c: RuntimeCrate): CrateSnapshot {
  return {
    id: c.id,
    x: c.x,
    y: c.y,
    width: c.width,
    height: c.height,
    hp: c.hp,
    maxHp: c.maxHp,
    hitFlash: c.hitFlash,
    dropHint: c.dropHint,
    ...(c.tier !== undefined ? { tier: c.tier } : {}),
    ...(c.parachute !== undefined ? { parachute: c.parachute } : {}),
    ...(c.swayPhase !== undefined ? { swayPhase: c.swayPhase } : {}),
  };
}

export function toSecretDoorSnapshot(d: RuntimeSecretDoor): SecretDoorSnapshot {
  return {
    id: d.id,
    x: d.x,
    y: d.y,
    width: d.width,
    height: d.height,
    zoneIndex: d.zoneIndex,
    active: d.active,
    discovered: d.discovered,
    openProgress: d.openProgress,
    promptVisible: d.promptVisible,
    pulsePhase: d.pulsePhase,
    label: d.label,
    hp: d.hp,
    maxHp: d.maxHp,
    hitFlash: d.hitFlash,
  };
}

export function toHazardSnapshot(h: RuntimeHazard): HazardSnapshot {
  return {
    id: h.id,
    kind: h.kind,
    x: h.x,
    y: h.y,
    width: h.width,
    height: h.height,
    active: h.active,
    warning: h.warning,
    cycleProgress: h.cycleProgress,
  };
}

export function toJumpPadSnapshot(p: RuntimeJumpPad): JumpPadSnapshot {
  return {
    id: p.id,
    x: p.x,
    y: p.y,
    width: p.width,
    launchVy: p.launchVy,
    launchVx: p.launchVx,
    cooldownMs: p.cooldownMs,
    compression: p.compression,
    cooldownRatio: p.cooldownRatio,
  };
}

export function toPropSnapshot(p: RuntimeProp): StagePropSnapshot {
  return {
    id: p.id,
    kind: p.kind,
    x: p.x,
    y: p.y,
    width: p.width,
    height: p.height,
    hp: p.hp,
    maxHp: p.maxHp,
    hitFlash: p.hitFlash,
    facing: p.facing,
    aimAngle: p.aimAngle,
    muzzleFlash: p.muzzleFlash,
    alive: p.alive,
    blastRadius: p.blastRadius,
    blastDamage: p.blastDamage,
    fireIntervalMs: p.fireIntervalMs,
    dropGuaranteed: p.dropGuaranteed,
  };
}

export type { ProjectileKind };
