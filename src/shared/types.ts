export const LOGICAL_WIDTH = 1280;
export const LOGICAL_HEIGHT = 720;
export const DEFAULT_GROUND_Y = 604;
export const EMBLEM_GRID_SIZE = 16;
export const EMBLEM_PIXEL_COUNT = EMBLEM_GRID_SIZE * EMBLEM_GRID_SIZE;
export const SAVE_VERSION = 1;

export type PartSlot = 'hull' | 'chassis' | 'primary' | 'secondary' | 'paint' | 'pilot';

export type HullId = 'hull_scout' | 'hull_bastion' | 'hull_spike' | 'hull_dome';
export type ChassisId =
  | 'chassis_saw_wheel'
  | 'chassis_twin_tread'
  | 'chassis_quad_leg'
  | 'chassis_hover_jet';
export type PrimaryWeaponId =
  | 'primary_howitzer'
  | 'primary_twin_mg'
  | 'primary_railgun'
  | 'primary_mortar'
  | 'primary_plasma';
export type SecondaryWeaponId =
  | 'secondary_chainsaw'
  | 'secondary_flipper'
  | 'secondary_drill'
  | 'secondary_flamer'
  | 'secondary_hook';
export type PaintId =
  | 'paint_olive_steel'
  | 'paint_gunmetal'
  | 'paint_hazard_amber'
  | 'paint_crimson_rust'
  | 'paint_cobalt_storm';
export type PilotId = 'pilot_maya' | 'pilot_knox' | 'pilot_rin';

export type PartId =
  | HullId
  | ChassisId
  | PrimaryWeaponId
  | SecondaryWeaponId
  | PaintId
  | PilotId;

export type PveStageId = 'ruins' | 'foundry' | 'fortress';
export type PvpArenaId = 'iron_pit' | 'gear_furnace' | 'mech_dock';
export type BossId = 'iron_jaw' | 'furnace_arbiter' | 'dome_overlord';

export type GameMode = 'pve' | 'pvp';
export type AiDifficulty = 'rookie' | 'easy' | 'normal' | 'hard' | 'nightmare';
export type TeamSide = 'player' | 'enemy' | 'p2' | 'boss';

export type ScreenRoute =
  | 'title'
  | 'mode_select'
  | 'garage'
  | 'emblem'
  | 'stage_select'
  | 'arena_select'
  | 'battle'
  | 'result';

export type GamePhase =
  | 'idle'
  | 'countdown'
  | 'playing'
  | 'zone_clear'
  | 'zone_transition'
  | 'boss_intro'
  | 'sudden_death'
  | 'paused'
  | 'victory'
  | 'defeat'
  | 'draw';

export type UnlockCondition =
  | { type: 'default' }
  | { type: 'scrap'; cost: number }
  | { type: 'stage'; stageId: PveStageId; scrapCost?: number }
  | { type: 'pvpWins'; wins: number; scrapCost?: number };

export interface PartStatModifiers {
  hp?: number;
  armor?: number;
  weight?: number;
  moveSpeed?: number;
  jumpPower?: number;
  primaryDamage?: number;
  fireRate?: number;
  projectileSpeed?: number;
  recoil?: number;
  magSize?: number;
  ammoRegenMs?: number;
  meleeDamage?: number;
  meleeRange?: number;
  knockback?: number;
  flipForce?: number;
  sawDps?: number;
  blastRadius?: number;
  meleeCooldownMs?: number;
  spreadDeg?: number;
  contactSawDps?: number;
  burnDps?: number;
  burstCount?: number;
  airJumps?: number;
}

export type UpgradableSlot = 'hull' | 'chassis' | 'primary' | 'secondary';

export type UpgradablePartId = HullId | ChassisId | PrimaryWeaponId | SecondaryWeaponId;

export interface VehicleUpgradeLevels {
  hull: number;
  chassis: number;
  primary: number;
  secondary: number;
}

export interface PartMilestoneDef {
  level: 3 | 6;
  id: string;
  name: string;
  chip: string;
}

export interface PartUpgradeTrack {
  partId: UpgradablePartId;
  slot: UpgradableSlot;
  perLevelChip: string;
  perLevel: PartStatModifiers;
  atLevels?: Partial<Record<number, PartStatModifiers>>;
  milestone1: PartMilestoneDef;
  milestone2: PartMilestoneDef;
}

export type ProjectileKind =
  | 'shell'
  | 'bullet'
  | 'rail'
  | 'mortar'
  | 'plasma'
  | 'flame'
  | 'boss_orb'
  | 'boss_missile'
  | 'hook'
  | 'saw_wave';

export type MeleeBehaviorKind = 'saw' | 'flipper' | 'drill' | 'flamer' | 'hook';

export interface HullProfile {
  bodyWidth: number;
  bodyHeight: number;
  turretOffsetY: number;
  hatchOffsetX: number;
  hatchOffsetY: number;
  emblemOffsetX: number;
  emblemOffsetY: number;
  emblemSize: number;
  ramDamageBonus: number;
  spikeCount?: number;
}

export interface ChassisProfile {
  clearance: number;
  grip: number;
  airJumps: number;
  hoverLift: number;
  recoilResist: number;
  contactSawDps: number;
  wheelRadius: number;
}

export interface PrimaryWeaponProfile {
  projectileKind: ProjectileKind;
  damage: number;
  fireRate: number;
  projectileSpeed: number;
  recoil: number;
  magSize: number;
  ammoRegenMs: number;
  blastRadius: number;
  burstCount: number;
  spreadDeg: number;
  gravityScale: number;
  piercing: boolean;
  projectileRadius: number;
  muzzleLength: number;
  projectileColor: string;
}

export interface SecondaryWeaponProfile {
  meleeKind: MeleeBehaviorKind;
  damage: number;
  range: number;
  knockback: number;
  flipForce: number;
  sawDps: number;
  cooldownMs: number;
  durationMs: number;
  lungeSpeed: number;
  pullForce: number;
  burnDps: number;
  arcDeg: number;
  effectColor: string;
}

export interface PartDefBase<TId extends PartId = PartId, TSlot extends PartSlot = PartSlot> {
  id: TId;
  slot: TSlot;
  name: string;
  nameEn: string;
  tag: string;
  iconKey: string;
  weight: number;
  unlock: UnlockCondition;
  statMods: PartStatModifiers;
}

export interface HullDef extends PartDefBase<HullId, 'hull'> {
  profile: HullProfile;
}

export interface ChassisDef extends PartDefBase<ChassisId, 'chassis'> {
  profile: ChassisProfile;
}

export interface PrimaryWeaponDef extends PartDefBase<PrimaryWeaponId, 'primary'> {
  profile: PrimaryWeaponProfile;
}

export interface SecondaryWeaponDef extends PartDefBase<SecondaryWeaponId, 'secondary'> {
  profile: SecondaryWeaponProfile;
}

export interface PaintScheme extends PartDefBase<PaintId, 'paint'> {
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  trimColor: string;
  decalTint: string;
  wearLevel: number;
}

export interface PilotDef extends PartDefBase<PilotId, 'pilot'> {
  helmetColor: string;
  scarfColor: string;
  skinTone: string;
  hairColor: string;
  goggleColor: string;
  accentColor: string;
  trait: string;
}

export type PartDef =
  | HullDef
  | ChassisDef
  | PrimaryWeaponDef
  | SecondaryWeaponDef
  | PaintScheme
  | PilotDef;

export type EmblemShape = 'shield' | 'circle' | 'hex' | 'diamond' | 'chevron' | 'banner';

export type EmblemIcon =
  | 'gear'
  | 'skull'
  | 'bolt'
  | 'star'
  | 'saw'
  | 'fist'
  | 'crosshair'
  | 'flame'
  | 'anvil'
  | 'wings'
  | 'crown'
  | 'none';

export type EmblemMode = 'vector' | 'pixel' | 'hybrid';

export interface EmblemConfig {
  id: string;
  name: string;
  mode: EmblemMode;
  shape: EmblemShape;
  icon: EmblemIcon;
  bgColor: string;
  fgColor: string;
  accentColor: string;
  borderColor: string;
  code: string;
  /** Row-major 16x16 array (length 256). '' = transparent, '#rrggbb' = opaque pixel. */
  pixelGrid: string[];
}

export interface VehicleBlueprint {
  id: string;
  name: string;
  hullId: HullId;
  chassisId: ChassisId;
  primaryId: PrimaryWeaponId;
  secondaryId: SecondaryWeaponId;
  paintId: PaintId;
  pilotId: PilotId;
  emblem: EmblemConfig;
  /** Active combat upgrade levels (undefined treated as all 0 for legacy compatibility). */
  upgrades?: VehicleUpgradeLevels;
  /** Saved PVP point-budget DIY build for this blueprint. */
  pvpUpgrades?: VehicleUpgradeLevels;
  isPreset?: boolean;
  roleTag?: string;
  updatedAt?: number;
}

export interface CombatStats {
  hp: number;
  armor: number;
  weight: number;
  moveSpeed: number;
  jumpPower: number;
  primaryDamage: number;
  fireRate: number;
  projectileSpeed: number;
  recoil: number;
  magSize: number;
  ammoRegenMs: number;
  meleeDamage: number;
  meleeRange: number;
  knockback: number;
  flipForce: number;
  sawDps: number;
  contactSawDps: number;
  burnDps: number;
  blastRadius: number;
  meleeCooldownMs: number;
  burstCount: number;
  spreadDeg: number;
  airJumps: number;
}

export type StatBarKey =
  | 'armor'
  | 'mobility'
  | 'firepower'
  | 'fireRate'
  | 'melee'
  | 'weight';

export interface NormalizedStats {
  armor: number;
  mobility: number;
  firepower: number;
  fireRate: number;
  melee: number;
  weight: number;
}

export interface InputState {
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
  jump: boolean;
  aimAngle: number;
  aimX?: number;
  aimY?: number;
  firePrimary: boolean;
  fireSecondary: boolean;
  shield: boolean;
  interact: boolean;
  pause: boolean;
}

export interface PlatformMotion {
  axis: 'x' | 'y';
  amplitude: number;
  periodMs: number;
  phase?: number;
}

export interface PlatformDef {
  id?: string;
  x: number;
  y: number;
  /** Right-end surface Y. When different from `y`, the platform acts as a drivable ramp. */
  yEnd?: number;
  width: number;
  height: number;
  oneWay?: boolean;
  kind?: 'steel' | 'bridge' | 'crate_stack' | 'grate' | 'ramp' | 'elevator' | 'conveyor' | 'scaffold';
  motion?: PlatformMotion;
  /** Surface belt velocity in px/s (positive = right, negative = left). */
  conveyorSpeed?: number;
  breakableHp?: number;
  /** Runtime snapshot fields for destructible or moving platforms. */
  hp?: number;
  maxHp?: number;
  hitFlash?: number;
  broken?: boolean;
  /** Current platform velocity in px/s. */
  vx?: number;
  /** Current platform velocity in px/s. */
  vy?: number;
}

export interface JumpPadDef {
  id: string;
  /** Left edge X coordinate. */
  x: number;
  /** Surface Y coordinate on which the jump pad is mounted (pad extends upward from `y`). */
  y: number;
  width: number;
  /** Upward launch velocity in px/s (negative moves upward). */
  launchVy: number;
  launchVx?: number;
  cooldownMs?: number;
}

export interface JumpPadSnapshot extends JumpPadDef {
  /** 0 = idle/extended, 1 = fully compressed. */
  compression: number;
  cooldownRatio?: number;
}

export type StagePropKind = 'barrel' | 'barricade' | 'bunker_mg' | 'bunker_mortar';

export interface StagePropDef {
  id: string;
  kind: StagePropKind;
  x: number;
  y: number;
  width: number;
  height: number;
  hp: number;
  facing?: 1 | -1;
  blastRadius?: number;
  blastDamage?: number;
  fireIntervalMs?: number;
  dropGuaranteed?: PickupKind;
}

export interface StagePropSnapshot {
  id: string;
  kind: StagePropKind;
  x: number;
  y: number;
  width: number;
  height: number;
  hp: number;
  maxHp: number;
  hitFlash: number;
  facing: 1 | -1;
  aimAngle: number;
  muzzleFlash: number;
  alive: boolean;
  blastRadius?: number;
  blastDamage?: number;
  fireIntervalMs?: number;
  dropGuaranteed?: PickupKind;
}

export type HazardKind = 'saw_pit' | 'lava_vent' | 'steam_jet' | 'electric_floor';

export interface HazardDef {
  id: string;
  kind: HazardKind;
  x: number;
  y: number;
  width: number;
  height: number;
  damage: number;
  intervalMs?: number;
  activeMs?: number;
}

export type PickupKind = 'repair' | 'ammo' | 'overcharge' | 'scrap' | 'rapid_fire';

export type EnemyArchetype =
  | 'scout_bot'
  | 'saw_roller'
  | 'mortar_buggy'
  | 'shield_bruiser'
  | 'flamer_walker'
  | 'plasma_drone';

export interface EnemySpawnDef {
  enemyType: EnemyArchetype;
  blueprintId?: string;
  xOffset: number;
  delayMs?: number;
  hpScale?: number;
  damageScale?: number;
}

export interface CrateSpawnDef {
  x: number;
  y: number;
  guaranteed?: PickupKind;
}

export interface PveZoneDef {
  index: number;
  name: string;
  width: number;
  groundY: number;
  platforms: PlatformDef[];
  crateSpawns: CrateSpawnDef[];
  enemies: EnemySpawnDef[];
  hazards: HazardDef[];
  jumpPads?: JumpPadDef[];
  props?: StagePropDef[];
}

export interface SecretDoorRule {
  allowedZoneIndices: number[];
  spawnChance: number;
  candidateXOffsets: number[];
  width: number;
  height: number;
  targetBoss: true;
  label: string;
}

export interface BossPhaseDef {
  phase: number;
  hpRatioThreshold: number;
  name: string;
  attackPattern: Array<'charge' | 'barrage' | 'slam' | 'summon' | 'laser_sweep'>;
  speedMult: number;
  fireRateMult: number;
  summonTypes?: EnemyArchetype[];
}

export interface BossDef {
  id: BossId;
  name: string;
  nameEn: string;
  maxHp: number;
  armor: number;
  width: number;
  height: number;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  weakPointOffset: { x: number; y: number };
  phases: BossPhaseDef[];
  scrapReward: number;
}

export interface BossArenaDef {
  platforms: PlatformDef[];
  hazards: HazardDef[];
  crateSpawns: CrateSpawnDef[];
  jumpPads?: JumpPadDef[];
  props?: StagePropDef[];
}

export interface PveStageDef {
  id: PveStageId;
  order: number;
  name: string;
  nameEn: string;
  theme: PveStageId;
  bgArt: string;
  groundY: number;
  accentColor: string;
  skyTint: string;
  zones: PveZoneDef[];
  bossArena?: BossArenaDef;
  secretDoorRule: SecretDoorRule;
  boss: BossDef;
  scrapReward: number;
  recommendedDifficulty: number;
}

export interface PvpArenaDef {
  id: PvpArenaId;
  name: string;
  nameEn: string;
  bgArt: string;
  width: number;
  height: number;
  groundY: number;
  wallInset: number;
  platforms: PlatformDef[];
  hazards: HazardDef[];
  jumpPads?: JumpPadDef[];
  p1SpawnX: number;
  p2SpawnX: number;
  accentColor: string;
  skyTint: string;
}

export interface PveModeRules {
  ammoRegenMultiplier: number;
  hasReserveAmmo: true;
  startingReserveMags: number;
  maxReserveMags: number;
  allowPickups: true;
  allowCrates: true;
  hasShield: false;
  shieldCharges: 0;
  shieldDurationMs: 0;
  shieldCooldownMs: 0;
  timeLimitSec: 0;
  suddenDeathSec: 0;
  secretDoorEnabled: true;
}

export interface PvpModeRules {
  ammoRegenMultiplier: number;
  hasReserveAmmo: false;
  startingReserveMags: 0;
  maxReserveMags: 0;
  allowPickups: false;
  allowCrates: false;
  hasShield: true;
  shieldCharges: 3;
  shieldDurationMs: number;
  shieldCooldownMs: number;
  timeLimitSec: 90;
  suddenDeathSec: 15;
  suddenDeathDamageMult: number;
  secretDoorEnabled: false;
}

export interface GameConfig {
  mode: GameMode;
  playerBlueprint: VehicleBlueprint;
  opponentBlueprint?: VehicleBlueprint;
  pveStageId?: PveStageId;
  pvpArenaId?: PvpArenaId;
  pvpOpponentType?: 'ai' | 'local2p';
  aiDifficulty?: AiDifficulty;
  pveDifficulty?: AiDifficulty;
  pvpBestOf?: 1 | 3;
  skipCountdown?: boolean;
  sandboxMode?: boolean;
  seed?: number;
}

export interface EntityStatusFlags {
  flipped: boolean;
  flipProgress: number;
  shielding: boolean;
  shieldTimerMs: number;
  invulnTimerMs: number;
  burningTimerMs: number;
  stunnedTimerMs: number;
  overchargeTimerMs: number;
  rapidFireTimerMs: number;
  hooked: boolean;
  grounded: boolean;
  dashing: boolean;
  meleeActive: boolean;
}

export interface EntitySnapshot {
  id: string;
  team: TeamSide;
  isPlayer: boolean;
  name: string;
  archetype?: EnemyArchetype;
  blueprint: VehicleBlueprint;
  x: number;
  y: number;
  vx: number;
  vy: number;
  width: number;
  height: number;
  facing: 1 | -1;
  tiltAngle: number;
  wheelAngle: number;
  legPhase: number;
  aimAngle: number;
  recoilOffset: number;
  muzzleFlash: number;
  hp: number;
  maxHp: number;
  armor: number;
  ammo: number;
  maxAmmo: number;
  ammoRegenProgress: number;
  reserveAmmo: number;
  shieldCharges: number;
  maxShieldCharges: number;
  shieldCooldownProgress: number;
  meleeCooldownProgress: number;
  meleeTimerMs: number;
  meleeAngle: number;
  hitFlash: number;
  alive: boolean;
  score: number;
  damageDealt: number;
  kills: number;
  weaponHeat?: number;
  landingSquash?: number;
  shieldParryFlash?: number;
  comboCount?: number;
  flags: EntityStatusFlags;
}

export type BossAttackState =
  | 'idle'
  | 'telegraph'
  | 'charge'
  | 'barrage'
  | 'slam'
  | 'summon'
  | 'laser_sweep'
  | 'stunned';

export interface BossSnapshot {
  id: BossId;
  name: string;
  nameEn: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  width: number;
  height: number;
  facing: 1 | -1;
  hp: number;
  maxHp: number;
  armor: number;
  phase: number;
  totalPhases: number;
  phaseName: string;
  attackState: BossAttackState;
  attackProgress: number;
  pendingAttack?: 'charge' | 'barrage' | 'slam' | 'summon' | 'laser_sweep' | null;
  laserAngle?: number;
  laserLength?: number;
  deathProgress?: number;
  weakPointX: number;
  weakPointY: number;
  weakPointExposed: boolean;
  hitFlash: number;
  alive: boolean;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
}

export interface ProjectileSnapshot {
  id: string;
  ownerId: string;
  team: TeamSide;
  kind: ProjectileKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  angle: number;
  damage: number;
  blastRadius: number;
  color: string;
  ageMs: number;
  maxLifeMs: number;
  piercing: boolean;
  gravityScale: number;
  trail?: Array<{ x: number; y: number }>;
}

export interface PickupSnapshot {
  id: string;
  kind: PickupKind;
  x: number;
  y: number;
  vy: number;
  radius: number;
  value: number;
  bobPhase: number;
  lifeRatio: number;
  grounded: boolean;
}

export interface CrateSnapshot {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  hp: number;
  maxHp: number;
  hitFlash: number;
  dropHint?: PickupKind | 'mystery';
}

export interface SecretDoorSnapshot {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zoneIndex: number;
  active: boolean;
  discovered: boolean;
  openProgress: number;
  promptVisible: boolean;
  pulsePhase: number;
  label: string;
  hp?: number;
  maxHp?: number;
  hitFlash?: number;
}

export interface HazardSnapshot {
  id: string;
  kind: HazardKind;
  x: number;
  y: number;
  width: number;
  height: number;
  active: boolean;
  warning: boolean;
  cycleProgress: number;
}

export type VfxEventType =
  | 'explosion'
  | 'muzzle'
  | 'spark'
  | 'smoke'
  | 'debris'
  | 'slash'
  | 'flame'
  | 'hit_text'
  | 'shield_hit'
  | 'shield_break'
  | 'flip'
  | 'door_open'
  | 'pickup'
  | 'crate_break'
  | 'boss_roar'
  | 'lightning'
  | 'shockwave'
  | 'boost'
  | 'rubble';

export interface VfxEvent {
  id: number;
  type: VfxEventType;
  x: number;
  y: number;
  dx?: number;
  dy?: number;
  angle?: number;
  radius?: number;
  color?: string;
  secondaryColor?: string;
  text?: string;
  intensity?: number;
  durationMs?: number;
}

export type AudioEventType =
  | 'fire_shell'
  | 'fire_mg'
  | 'fire_rail'
  | 'fire_mortar'
  | 'fire_plasma'
  | 'melee_saw'
  | 'melee_flip'
  | 'melee_drill'
  | 'melee_flame'
  | 'melee_hook'
  | 'hit_armor'
  | 'hit_crit'
  | 'explosion_sm'
  | 'explosion_lg'
  | 'shield_up'
  | 'shield_hit'
  | 'shield_break'
  | 'pickup'
  | 'crate_break'
  | 'jump'
  | 'land'
  | 'flip'
  | 'door_open'
  | 'boss_warning'
  | 'zone_clear'
  | 'countdown_tick'
  | 'countdown_go'
  | 'sudden_death'
  | 'victory'
  | 'defeat'
  | 'draw'
  | 'ui_click'
  | 'ui_equip'
  | 'ui_unlock';

export interface AudioEvent {
  id: number;
  type: AudioEventType;
  volume?: number;
  pitch?: number;
  pan?: number;
}

export interface MatchStats {
  durationSec: number;
  damageDealt: number;
  damageTaken: number;
  enemiesDestroyed: number;
  cratesBroken: number;
  pickupsCollected: number;
  scrapEarned: number;
  usedSecretDoor: boolean;
  bossDefeated: boolean;
  maxCombo: number;
  shieldsUsed: number;
  flippedOpponents: number;
  grade?: 'S' | 'A' | 'B' | 'C';
  score?: number;
  p2DamageDealt?: number;
  p2ShieldsUsed?: number;
  p2FlippedOpponents?: number;
  perfectParries?: number;
  isNewBestTime?: boolean;
}

export interface ActiveModeRulesSnapshot {
  allowPickups: boolean;
  allowCrates: boolean;
  hasReserveAmmo: boolean;
  hasShield: boolean;
  shieldCharges: number;
  timeLimitSec: number;
  suddenDeathSec: number;
}

export type MatchEndReason =
  | 'hp_zero'
  | 'boss_defeated'
  | 'timeout_hp'
  | 'sudden_death'
  | 'disconnect'
  | 'quit'
  | null;

export interface GameSnapshot {
  tick: number;
  timeMs: number;
  mode: GameMode;
  phase: GamePhase;
  phaseTimerMs: number;
  countdownValue: number;
  timeRemainingMs: number;
  suddenDeath: boolean;
  stageId?: PveStageId;
  arenaId?: PvpArenaId;
  stageName: string;
  bgArt: string;
  skyTint: string;
  accentColor: string;
  zoneIndex: number;
  totalZones: number;
  zoneName: string;
  isBossZone: boolean;
  zoneCleared: boolean;
  advanceArrowVisible: boolean;
  cameraX: number;
  cameraY: number;
  cameraShake: number;
  hitstopMs?: number;
  slowMoScale?: number;
  roundNumber?: number;
  p1RoundsWon?: number;
  p2RoundsWon?: number;
  bestOf?: 1 | 3;
  worldWidth: number;
  worldHeight: number;
  groundY: number;
  wallInset: number;
  platforms: PlatformDef[];
  hazards: HazardSnapshot[];
  jumpPads?: JumpPadSnapshot[];
  props?: StagePropSnapshot[];
  entities: EntitySnapshot[];
  boss: BossSnapshot | null;
  projectiles: ProjectileSnapshot[];
  pickups: PickupSnapshot[];
  crates: CrateSnapshot[];
  secretDoor: SecretDoorSnapshot | null;
  vfxEvents: VfxEvent[];
  audioEvents: AudioEvent[];
  winner: TeamSide | 'draw' | null;
  endReason: MatchEndReason;
  stats: MatchStats;
  rules: ActiveModeRulesSnapshot;
}

export interface PvpRecord {
  wins: number;
  losses: number;
  draws: number;
  winStreak: number;
  bestStreak: number;
}

export interface SaveData {
  version: number;
  scrap: number;
  unlockedPartIds: string[];
  /** Permanent PVE part upgrade levels keyed by UpgradablePartId (0..6). */
  partUpgrades: Partial<Record<UpgradablePartId, number>>;
  blueprints: VehicleBlueprint[];
  activeBlueprintId: string;
  p2BlueprintId: string;
  emblems: EmblemConfig[];
  activeEmblemId: string;
  clearedStageIds: PveStageId[];
  stageBestTimes: Partial<Record<PveStageId, number>>;
  stageBestGrades?: Partial<Record<PveStageId, 'S' | 'A' | 'B' | 'C'>>;
  stageBestScores?: Partial<Record<PveStageId, number>>;
  pvpRecord: PvpRecord;
  sandboxAllUnlocked: boolean;
  muted: boolean;
  bgmVolume: number;
  sfxVolume: number;
  aiDifficulty: AiDifficulty;
  lastUpdatedAt: number;
}

export function createNeutralInput(): InputState {
  return {
    left: false,
    right: false,
    up: false,
    down: false,
    jump: false,
    aimAngle: 0,
    firePrimary: false,
    fireSecondary: false,
    shield: false,
    interact: false,
    pause: false,
  };
}
