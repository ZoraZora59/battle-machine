import {
  CHASSIS_CATALOG,
  HULL_CATALOG,
  PAINT_CATALOG,
  PILOT_CATALOG,
  PRESET_BLUEPRINTS,
  PRIMARY_CATALOG,
  SECONDARY_CATALOG,
  cloneBlueprint,
  createEmptyPixelGrid,
} from './partsCatalog';
import { evaluatePlatforms } from './sceneGeometry';
import { PVP_ARENAS, PVP_PARTY_RULES, PVP_RULES, getPvpArena } from './stages';
import { sanitizeUpgradeLevels } from './upgrades';
import {
  EMBLEM_PIXEL_COUNT,
  createNeutralInput,
  type AudioEvent,
  type ChassisId,
  type ComboRank,
  type CrateSnapshot,
  type DeployableSnapshot,
  type EmblemConfig,
  type EmblemIcon,
  type EmblemMode,
  type EmblemShape,
  type EntitySnapshot,
  type GamePhase,
  type GameSnapshot,
  type HazardSnapshot,
  type HullId,
  type InputState,
  type MatchEndReason,
  type MatchStats,
  type PaintId,
  type PartyEventSnapshot,
  type PickupSnapshot,
  type PilotId,
  type PrimaryWeaponId,
  type ProjectileSnapshot,
  type PvpArenaId,
  type PvpRuleMode,
  type SecondaryWeaponId,
  type StagePropSnapshot,
  type TeamSide,
  type VehicleBlueprint,
  type VfxEvent,
} from './types';

export type OnlineSeat = 'p1' | 'p2';
export type PlayerSeat = OnlineSeat;
export type RoomStatus = 'lobby' | 'countdown' | 'playing' | 'finished';

export const ROOM_CODE_LENGTH = 4;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface RoomPlayerInfo {
  seat: OnlineSeat;
  ready: boolean;
  connected: boolean;
  blueprint: VehicleBlueprint;
}

export interface RoomStatePayload {
  code: string;
  arenaId: PvpArenaId;
  status: RoomStatus;
  hostSeat: OnlineSeat;
  players: {
    p1: RoomPlayerInfo | null;
    p2: RoomPlayerInfo | null;
  };
  rematchReadySeats?: PlayerSeat[];
  seatPingMs?: Partial<Record<PlayerSeat, number>>;
  opponentLeft?: boolean;
  bestOf?: 1 | 3;
  ruleMode?: PvpRuleMode;
}

export type WireRoomState = RoomStatePayload;

export type WireEntitySnapshot = Omit<EntitySnapshot, 'blueprint'>;

export interface MatchStartPayload {
  roomCode: string;
  arenaId: PvpArenaId;
  p1Blueprint: VehicleBlueprint;
  p2Blueprint: VehicleBlueprint;
  seed: number;
  ruleMode?: PvpRuleMode;
  bestOf?: 1 | 3;
}

export interface WireFramePayload {
  tick: number;
  timeMs: number;
  phase: GamePhase;
  countdownValue: number;
  timeRemainingMs: number;
  suddenDeath: boolean;
  cameraShake: number;
  hazards: HazardSnapshot[];
  entities: WireEntitySnapshot[];
  projectiles: ProjectileSnapshot[];
  vfxEvents: VfxEvent[];
  audioEvents: AudioEvent[];
  winner: TeamSide | 'draw' | null;
  endReason: MatchEndReason;
  stats: MatchStats;
  lastProcessedSeq?: Partial<Record<PlayerSeat, number>>;
  roundNumber?: number;
  p1RoundsWon?: number;
  p2RoundsWon?: number;
  bestOf?: 1 | 3;
  deployables?: DeployableSnapshot[];
  comboRank?: ComboRank;
  crates?: CrateSnapshot[];
  pickups?: PickupSnapshot[];
  props?: StagePropSnapshot[];
  partyEvent?: PartyEventSnapshot | null;
  pvpRuleMode?: PvpRuleMode;
  gravityScale?: number;
}

export type ClientMessage =
  | {
      type: 'create_room';
      arenaId?: PvpArenaId;
      blueprint: VehicleBlueprint;
      ruleMode?: PvpRuleMode;
      bestOf?: 1 | 3;
    }
  | { type: 'join_room'; code: string; blueprint: VehicleBlueprint }
  | { type: 'update_blueprint'; blueprint: VehicleBlueprint }
  | { type: 'set_arena'; arenaId: PvpArenaId }
  | { type: 'set_rule_mode'; ruleMode: PvpRuleMode }
  | { type: 'set_best_of'; bestOf: 1 | 3 }
  | { type: 'set_ready'; ready: boolean }
  | { type: 'input'; seq: number; input: InputState }
  | { type: 'rematch' }
  | { type: 'leave_room' }
  | { type: 'ping'; ts: number };

export type ServerMessage =
  | { type: 'room_joined'; seat: OnlineSeat; room: RoomStatePayload }
  | { type: 'room_state'; room: RoomStatePayload }
  | { type: 'match_start'; match: MatchStartPayload }
  | { type: 'frame'; frame: WireFramePayload }
  | {
      type: 'match_end';
      frame: WireFramePayload;
      winner: TeamSide | 'draw';
      endReason: MatchEndReason;
    }
  | { type: 'room_closed'; reason: string; message: string }
  | { type: 'error'; code: string; message: string }
  | { type: 'pong'; ts: number };

const VALID_HULLS = new Set<string>(HULL_CATALOG.map((p) => p.id));
const VALID_CHASSIS = new Set<string>(CHASSIS_CATALOG.map((p) => p.id));
const VALID_PRIMARIES = new Set<string>(PRIMARY_CATALOG.map((p) => p.id));
const VALID_SECONDARIES = new Set<string>(SECONDARY_CATALOG.map((p) => p.id));
const VALID_PAINTS = new Set<string>(PAINT_CATALOG.map((p) => p.id));
const VALID_PILOTS = new Set<string>(PILOT_CATALOG.map((p) => p.id));
const VALID_ARENAS = new Set<string>(PVP_ARENAS.map((a) => a.id));

const VALID_EMBLEM_MODES = new Set<string>(['vector', 'pixel', 'hybrid']);
const VALID_EMBLEM_SHAPES = new Set<string>([
  'shield',
  'circle',
  'hex',
  'diamond',
  'chevron',
  'banner',
]);
const VALID_EMBLEM_ICONS = new Set<string>([
  'gear',
  'skull',
  'bolt',
  'star',
  'saw',
  'fist',
  'crosshair',
  'flame',
  'anvil',
  'wings',
  'crown',
  'none',
]);

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const UNSAFE_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

function cleanString(value: unknown, maxLen: number, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.replace(UNSAFE_CHARS_RE, '').trim();
  if (!trimmed) return fallback;
  return Array.from(trimmed).slice(0, maxLen).join('');
}

function cleanColor(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

export function normalizeRoomCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, ROOM_CODE_LENGTH);
}

export function extractRoomCode(raw: string): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const url = new URL(trimmed, 'http://localhost');
    const param = url.searchParams.get('room');
    if (param) {
      return normalizeRoomCode(param);
    }
  } catch {
    // Fall through to regex/raw parsing.
  }
  const match = trimmed.match(/[?&]room=([^&#]+)/i) ?? trimmed.match(/^room=([^&#]+)/i);
  if (match?.[1]) {
    try {
      return normalizeRoomCode(decodeURIComponent(match[1]));
    } catch {
      return normalizeRoomCode(match[1]);
    }
  }
  return normalizeRoomCode(trimmed);
}

export function sanitizeArenaId(raw: unknown): PvpArenaId {
  if (typeof raw === 'string' && VALID_ARENAS.has(raw)) {
    return raw as PvpArenaId;
  }
  return 'iron_pit';
}

export function sanitizePvpRuleMode(raw: unknown, fallback: PvpRuleMode = 'classic'): PvpRuleMode {
  if (raw === 'classic' || raw === 'party') {
    return raw;
  }
  return fallback;
}

export function sanitizeBestOf(raw: unknown): 1 | 3 {
  return raw === 3 ? 3 : 1;
}

export function sanitizeEmblem(raw: unknown, fallback: EmblemConfig): EmblemConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...fallback, pixelGrid: [...fallback.pixelGrid] };
  }
  const src = raw as Record<string, unknown>;
  const mode: EmblemMode =
    typeof src.mode === 'string' && VALID_EMBLEM_MODES.has(src.mode)
      ? (src.mode as EmblemMode)
      : fallback.mode;
  const shape: EmblemShape =
    typeof src.shape === 'string' && VALID_EMBLEM_SHAPES.has(src.shape)
      ? (src.shape as EmblemShape)
      : fallback.shape;
  const icon: EmblemIcon =
    typeof src.icon === 'string' && VALID_EMBLEM_ICONS.has(src.icon)
      ? (src.icon as EmblemIcon)
      : fallback.icon;

  const grid = createEmptyPixelGrid();
  if (Array.isArray(src.pixelGrid)) {
    const count = Math.min(EMBLEM_PIXEL_COUNT, src.pixelGrid.length);
    for (let i = 0; i < count; i++) {
      const cell = src.pixelGrid[i];
      if (typeof cell === 'string' && HEX_COLOR_RE.test(cell.trim())) {
        grid[i] = cell.trim().toLowerCase();
      }
    }
  }

  return {
    id: cleanString(src.id, 48, fallback.id),
    name: cleanString(src.name, 16, fallback.name),
    mode,
    shape,
    icon,
    bgColor: cleanColor(src.bgColor, fallback.bgColor),
    fgColor: cleanColor(src.fgColor, fallback.fgColor),
    accentColor: cleanColor(src.accentColor, fallback.accentColor),
    borderColor: cleanColor(src.borderColor, fallback.borderColor),
    code:
      typeof src.code === 'string'
        ? Array.from(src.code.replace(UNSAFE_CHARS_RE, '').trim()).slice(0, 4).join('')
        : fallback.code,
    pixelGrid: grid,
  };
}

export function sanitizeBlueprint(raw: unknown, fallbackOverride?: VehicleBlueprint): VehicleBlueprint {
  const fallback = cloneBlueprint(fallbackOverride ?? PRESET_BLUEPRINTS[0]!);
  if (!raw || typeof raw !== 'object') {
    return fallback;
  }
  const src = raw as Record<string, unknown>;

  const hullId: HullId =
    typeof src.hullId === 'string' && VALID_HULLS.has(src.hullId)
      ? (src.hullId as HullId)
      : fallback.hullId;
  const chassisId: ChassisId =
    typeof src.chassisId === 'string' && VALID_CHASSIS.has(src.chassisId)
      ? (src.chassisId as ChassisId)
      : fallback.chassisId;
  const primaryId: PrimaryWeaponId =
    typeof src.primaryId === 'string' && VALID_PRIMARIES.has(src.primaryId)
      ? (src.primaryId as PrimaryWeaponId)
      : fallback.primaryId;
  const secondaryId: SecondaryWeaponId =
    typeof src.secondaryId === 'string' && VALID_SECONDARIES.has(src.secondaryId)
      ? (src.secondaryId as SecondaryWeaponId)
      : fallback.secondaryId;
  const paintId: PaintId =
    typeof src.paintId === 'string' && VALID_PAINTS.has(src.paintId)
      ? (src.paintId as PaintId)
      : fallback.paintId;
  const pilotId: PilotId =
    typeof src.pilotId === 'string' && VALID_PILOTS.has(src.pilotId)
      ? (src.pilotId as PilotId)
      : fallback.pilotId;

  return {
    id: cleanString(src.id, 48, fallback.id),
    name: cleanString(src.name, 18, fallback.name),
    hullId,
    chassisId,
    primaryId,
    secondaryId,
    paintId,
    pilotId,
    emblem: sanitizeEmblem(src.emblem, fallback.emblem),
    ...(src.upgrades && typeof src.upgrades === 'object'
      ? { upgrades: sanitizeUpgradeLevels(src.upgrades as Partial<VehicleBlueprint['upgrades']>) }
      : {}),
    ...(src.pvpUpgrades && typeof src.pvpUpgrades === 'object'
      ? { pvpUpgrades: sanitizeUpgradeLevels(src.pvpUpgrades as Partial<VehicleBlueprint['pvpUpgrades']>) }
      : {}),
    roleTag: typeof src.roleTag === 'string' ? cleanString(src.roleTag, 12, '') || undefined : undefined,
  };
}

function normalizeAngle(value: number): number {
  if (!Number.isFinite(value) || Math.abs(value) > 1e6) return 0;
  return Math.atan2(Math.sin(value), Math.cos(value));
}

export function sanitizeInput(raw: unknown): InputState {
  const neutral = createNeutralInput();
  if (!raw || typeof raw !== 'object') return neutral;
  const src = raw as Record<string, unknown>;
  const aimAngle = typeof src.aimAngle === 'number' ? normalizeAngle(src.aimAngle) : 0;
  const aimX =
    typeof src.aimX === 'number' && Number.isFinite(src.aimX)
      ? Math.max(-200, Math.min(4000, src.aimX))
      : undefined;
  const aimY =
    typeof src.aimY === 'number' && Number.isFinite(src.aimY)
      ? Math.max(-200, Math.min(1200, src.aimY))
      : undefined;

  return {
    left: Boolean(src.left),
    right: Boolean(src.right),
    up: Boolean(src.up),
    down: Boolean(src.down),
    jump: Boolean(src.jump),
    aimAngle,
    ...(aimX !== undefined ? { aimX } : {}),
    ...(aimY !== undefined ? { aimY } : {}),
    firePrimary: Boolean(src.firePrimary),
    fireSecondary: Boolean(src.fireSecondary),
    shield: Boolean(src.shield),
    interact: Boolean(src.interact),
    pause: false,
    dash: Boolean(src.dash),
    overdrive: Boolean(src.overdrive),
  };
}

export function toWireFrame(
  snapshot: GameSnapshot,
  vfxEvents: VfxEvent[],
  audioEvents: AudioEvent[],
): WireFramePayload {
  const entities: WireEntitySnapshot[] = snapshot.entities.map(({ blueprint: _bp, ...rest }) => ({
    ...rest,
    flags: { ...rest.flags },
  }));

  return {
    tick: snapshot.tick,
    timeMs: snapshot.timeMs,
    phase: snapshot.phase,
    countdownValue: snapshot.countdownValue,
    timeRemainingMs: snapshot.timeRemainingMs,
    suddenDeath: snapshot.suddenDeath,
    cameraShake: snapshot.cameraShake,
    hazards: snapshot.hazards.map((h) => ({ ...h })),
    entities,
    projectiles: snapshot.projectiles.map((p) => ({
      ...p,
      trail: p.trail ? p.trail.map((pt) => ({ x: pt.x, y: pt.y })) : undefined,
    })),
    vfxEvents: vfxEvents.map((e) => ({ ...e })),
    audioEvents: audioEvents.map((e) => ({ ...e })),
    winner: snapshot.winner,
    endReason: snapshot.endReason,
    stats: { ...snapshot.stats },
    ...(snapshot.roundNumber !== undefined ? { roundNumber: snapshot.roundNumber } : {}),
    ...(snapshot.p1RoundsWon !== undefined ? { p1RoundsWon: snapshot.p1RoundsWon } : {}),
    ...(snapshot.p2RoundsWon !== undefined ? { p2RoundsWon: snapshot.p2RoundsWon } : {}),
    ...(snapshot.bestOf !== undefined ? { bestOf: snapshot.bestOf } : {}),
    ...(snapshot.deployables !== undefined
      ? { deployables: snapshot.deployables.map((d) => ({ ...d })) }
      : {}),
    ...(snapshot.comboRank !== undefined ? { comboRank: snapshot.comboRank } : {}),
    ...(snapshot.crates.length > 0 ? { crates: snapshot.crates.map((c) => ({ ...c })) } : {}),
    ...(snapshot.pickups.length > 0 ? { pickups: snapshot.pickups.map((p) => ({ ...p })) } : {}),
    ...(snapshot.props && snapshot.props.length > 0
      ? { props: snapshot.props.map((p) => ({ ...p })) }
      : {}),
    ...(snapshot.partyEvent !== undefined
      ? { partyEvent: snapshot.partyEvent ? { ...snapshot.partyEvent } : null }
      : {}),
    ...(snapshot.rules.pvpRuleMode !== undefined
      ? { pvpRuleMode: snapshot.rules.pvpRuleMode }
      : {}),
    ...(snapshot.gravityScale !== undefined ? { gravityScale: snapshot.gravityScale } : {}),
  };
}

export function buildSnapshotFromWire(
  arenaId: PvpArenaId,
  p1Blueprint: VehicleBlueprint,
  p2Blueprint: VehicleBlueprint,
  frame: WireFramePayload,
  ruleModeOverride?: PvpRuleMode,
): GameSnapshot {
  const arena = getPvpArena(arenaId);
  const ruleMode: PvpRuleMode = ruleModeOverride ?? frame.pvpRuleMode ?? 'classic';
  const modeRules = ruleMode === 'party' ? PVP_PARTY_RULES : PVP_RULES;
  const entities: EntitySnapshot[] = frame.entities.map((ent) => ({
    ...ent,
    blueprint: ent.team === 'p2' ? p2Blueprint : p1Blueprint,
    flags: { ...ent.flags },
  }));

  return {
    tick: frame.tick,
    timeMs: frame.timeMs,
    mode: 'pvp',
    phase: frame.phase,
    phaseTimerMs: 0,
    countdownValue: frame.countdownValue,
    timeRemainingMs: frame.timeRemainingMs,
    suddenDeath: frame.suddenDeath,
    stageId: undefined,
    arenaId: arena.id,
    stageName: arena.name,
    bgArt: arena.bgArt,
    skyTint: arena.skyTint,
    accentColor: arena.accentColor,
    zoneIndex: 0,
    totalZones: 1,
    zoneName: arena.name,
    isBossZone: false,
    zoneCleared: false,
    advanceArrowVisible: false,
    cameraX: 0,
    cameraY: 0,
    cameraShake: frame.cameraShake,
    worldWidth: arena.width,
    worldHeight: arena.height,
    groundY: arena.groundY,
    wallInset: arena.wallInset,
    platforms: evaluatePlatforms(arena.platforms, frame.timeMs),
    ...(arena.jumpPads && arena.jumpPads.length > 0
      ? { jumpPads: arena.jumpPads.map((jp) => ({ ...jp, compression: 0 })) }
      : {}),
    hazards: frame.hazards,
    entities,
    boss: null,
    projectiles: frame.projectiles,
    pickups: frame.pickups ? frame.pickups.map((p) => ({ ...p })) : [],
    crates: frame.crates ? frame.crates.map((c) => ({ ...c })) : [],
    props: frame.props ? frame.props.map((p) => ({ ...p })) : [],
    partyEvent: frame.partyEvent ? { ...frame.partyEvent } : null,
    ...(frame.gravityScale !== undefined ? { gravityScale: frame.gravityScale } : {}),
    secretDoor: null,
    vfxEvents: frame.vfxEvents,
    audioEvents: frame.audioEvents,
    winner: frame.winner,
    endReason: frame.endReason,
    stats: frame.stats,
    ...(frame.roundNumber !== undefined ? { roundNumber: frame.roundNumber } : {}),
    ...(frame.p1RoundsWon !== undefined ? { p1RoundsWon: frame.p1RoundsWon } : {}),
    ...(frame.p2RoundsWon !== undefined ? { p2RoundsWon: frame.p2RoundsWon } : {}),
    ...(frame.bestOf !== undefined ? { bestOf: frame.bestOf } : {}),
    ...(frame.deployables !== undefined
      ? { deployables: frame.deployables.map((d) => ({ ...d })) }
      : {}),
    ...(frame.comboRank !== undefined ? { comboRank: frame.comboRank } : {}),
    rules: {
      allowPickups: modeRules.allowPickups,
      allowCrates: modeRules.allowCrates,
      hasReserveAmmo: modeRules.hasReserveAmmo,
      hasShield: modeRules.hasShield,
      shieldCharges: modeRules.shieldCharges,
      timeLimitSec: modeRules.timeLimitSec,
      suddenDeathSec: modeRules.suddenDeathSec,
      pvpRuleMode: ruleMode,
    },
  };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpOptional(a: number | undefined, b: number | undefined, t: number): number | undefined {
  if (typeof b !== 'number' || !Number.isFinite(b)) return b;
  if (typeof a !== 'number' || !Number.isFinite(a)) return b;
  return lerp(a, b, t);
}

export function lerpAngle(a: number, b: number, t: number): number {
  const safeA = normalizeAngle(a);
  const safeB = normalizeAngle(b);
  const diff = Math.atan2(Math.sin(safeB - safeA), Math.cos(safeB - safeA));
  return normalizeAngle(safeA + diff * t);
}

export function interpolateSnapshots(
  prev: GameSnapshot,
  curr: GameSnapshot,
  alpha: number,
): GameSnapshot {
  const t = Math.max(0, Math.min(1.15, alpha));
  const prevEntities = new Map(prev.entities.map((e) => [e.id, e]));
  const prevProjs = new Map(prev.projectiles.map((p) => [p.id, p]));

  const entities = curr.entities.map((ce) => {
    const pe = prevEntities.get(ce.id);
    if (!pe) return ce;
    // Skip interpolation across teleports or death transitions.
    if (Math.hypot(ce.x - pe.x, ce.y - pe.y) > 220 || ce.alive !== pe.alive) {
      return ce;
    }
    const next: EntitySnapshot = {
      ...ce,
      x: lerp(pe.x, ce.x, t),
      y: lerp(pe.y, ce.y, t),
      wheelAngle: lerp(pe.wheelAngle, ce.wheelAngle, t),
      legPhase: lerp(pe.legPhase, ce.legPhase, t),
      tiltAngle: lerpAngle(pe.tiltAngle, ce.tiltAngle, t),
      aimAngle: lerpAngle(pe.aimAngle, ce.aimAngle, t),
    };
    if (ce.weaponHeat !== undefined) {
      next.weaponHeat = lerpOptional(pe.weaponHeat, ce.weaponHeat, t);
    }
    if (ce.landingSquash !== undefined) {
      next.landingSquash = lerpOptional(pe.landingSquash, ce.landingSquash, t);
    }
    if (ce.shieldParryFlash !== undefined) {
      next.shieldParryFlash = lerpOptional(pe.shieldParryFlash, ce.shieldParryFlash, t);
    }
    if (ce.comboCount !== undefined) {
      next.comboCount = ce.comboCount;
    }
    if (ce.overdriveGauge !== undefined) {
      next.overdriveGauge = lerpOptional(pe.overdriveGauge, ce.overdriveGauge, t);
    }
    if (ce.overdriveActiveMs !== undefined) {
      next.overdriveActiveMs = lerpOptional(pe.overdriveActiveMs, ce.overdriveActiveMs, t);
    }
    if (ce.dashCooldownProgress !== undefined) {
      next.dashCooldownProgress = lerpOptional(pe.dashCooldownProgress, ce.dashCooldownProgress, t);
    }
    if (ce.dashTimerMs !== undefined) {
      next.dashTimerMs = lerpOptional(pe.dashTimerMs, ce.dashTimerMs, t);
    }
    if (ce.cryoSlowTimerMs !== undefined) {
      next.cryoSlowTimerMs = lerpOptional(pe.cryoSlowTimerMs, ce.cryoSlowTimerMs, t);
    }
    if (ce.sniperLockProgress !== undefined) {
      next.sniperLockProgress = lerpOptional(pe.sniperLockProgress, ce.sniperLockProgress, t);
    }
    if (ce.sizeScale !== undefined) {
      next.sizeScale = lerpOptional(pe.sizeScale, ce.sizeScale, t);
    }
    return next;
  });

  const projectiles = curr.projectiles.map((cp) => {
    const pp = prevProjs.get(cp.id);
    if (!pp) return cp;
    if (Math.hypot(cp.x - pp.x, cp.y - pp.y) > 280) {
      return cp;
    }
    const ix = lerp(pp.x, cp.x, t);
    const iy = lerp(pp.y, cp.y, t);
    let trail = cp.trail;
    if (cp.trail && cp.trail.length > 0) {
      const dx = cp.x - pp.x;
      const dy = cp.y - pp.y;
      if (dx * dx + dy * dy > 1e-4) {
        const trimmed = cp.trail.filter((pt) => (pt.x - ix) * dx + (pt.y - iy) * dy <= 0.5);
        trail = trimmed.length > 0 ? trimmed : [];
        if (trail.length > 0) {
          const last = trail[trail.length - 1]!;
          if (Math.hypot(last.x - ix, last.y - iy) > 1) {
            trail = [...trail, { x: ix, y: iy }];
          }
        }
      }
    }
    return {
      ...cp,
      x: ix,
      y: iy,
      angle: lerpAngle(pp.angle, cp.angle, t),
      ...(trail !== undefined ? { trail } : {}),
    };
  });

  const interpTimeMs = lerp(prev.timeMs, curr.timeMs, t);
  let platforms = curr.platforms;
  if (curr.mode === 'pvp' && curr.arenaId) {
    const arena = getPvpArena(curr.arenaId);
    const evaluated = evaluatePlatforms(arena.platforms, interpTimeMs);
    const currById = new Map(curr.platforms.filter((p) => p.id).map((p) => [p.id!, p]));
    platforms = evaluated.map((plat, idx) => {
      const runtime = (plat.id ? currById.get(plat.id) : undefined) ?? curr.platforms[idx];
      if (!runtime) return plat;
      return {
        ...plat,
        ...(runtime.hp !== undefined ? { hp: runtime.hp } : {}),
        ...(runtime.maxHp !== undefined ? { maxHp: runtime.maxHp } : {}),
        ...(runtime.hitFlash !== undefined ? { hitFlash: runtime.hitFlash } : {}),
        ...(runtime.broken !== undefined ? { broken: runtime.broken } : {}),
      };
    });
  } else if (prev.platforms.length === curr.platforms.length) {
    platforms = curr.platforms.map((cp, idx) => {
      const pp = prev.platforms[idx];
      if (!pp || !cp.motion) return cp;
      const next = {
        ...cp,
        x: lerp(pp.x, cp.x, t),
        y: lerp(pp.y, cp.y, t),
        vx: lerpOptional(pp.vx, cp.vx, t),
        vy: lerpOptional(pp.vy, cp.vy, t),
      };
      if (cp.yEnd !== undefined) {
        next.yEnd = lerpOptional(pp.yEnd, cp.yEnd, t);
      }
      return next;
    });
  }

  let jumpPads = curr.jumpPads;
  if (curr.jumpPads) {
    const prevPads = new Map((prev.jumpPads ?? []).map((jp) => [jp.id, jp]));
    jumpPads = curr.jumpPads.map((jp) => {
      const prevPad = prevPads.get(jp.id);
      if (!prevPad) return { ...jp };
      const next = {
        ...jp,
        compression: lerp(prevPad.compression, jp.compression, t),
      };
      if (jp.cooldownRatio !== undefined) {
        next.cooldownRatio = lerpOptional(prevPad.cooldownRatio, jp.cooldownRatio, t);
      }
      return next;
    });
  }

  const props = curr.props
    ? curr.props.map((prop) => ({ ...prop }))
    : undefined;

  let crates = curr.crates;
  if (curr.crates.length > 0) {
    const prevCrates = new Map(prev.crates.map((c) => [c.id, c]));
    crates = curr.crates.map((cc) => {
      const pc = prevCrates.get(cc.id);
      if (!pc || Math.hypot(cc.x - pc.x, cc.y - pc.y) > 240) return { ...cc };
      return {
        ...cc,
        x: lerp(pc.x, cc.x, t),
        y: lerp(pc.y, cc.y, t),
      };
    });
  }

  let pickups = curr.pickups;
  if (curr.pickups.length > 0) {
    const prevPickups = new Map(prev.pickups.map((p) => [p.id, p]));
    pickups = curr.pickups.map((cp) => {
      const pp = prevPickups.get(cp.id);
      if (!pp || Math.hypot(cp.x - pp.x, cp.y - pp.y) > 240) return { ...cp };
      return {
        ...cp,
        x: lerp(pp.x, cp.x, t),
        y: lerp(pp.y, cp.y, t),
      };
    });
  }

  let deployables = curr.deployables;
  if (curr.deployables) {
    const prevDeploys = new Map((prev.deployables ?? []).map((d) => [d.id, d]));
    deployables = curr.deployables.map((cd) => {
      const pd = prevDeploys.get(cd.id);
      if (!pd) return { ...cd };
      const sameSpot = Math.hypot(cd.x - pd.x, cd.y - pd.y) <= 240;
      return {
        ...cd,
        x: sameSpot ? lerp(pd.x, cd.x, t) : cd.x,
        y: sameSpot ? lerp(pd.y, cd.y, t) : cd.y,
        aimAngle: lerpAngle(pd.aimAngle, cd.aimAngle, t),
        lifeRatio: lerp(pd.lifeRatio, cd.lifeRatio, t),
      };
    });
  }

  return {
    ...curr,
    platforms,
    crates,
    pickups,
    ...(jumpPads !== undefined ? { jumpPads } : {}),
    ...(props !== undefined ? { props } : {}),
    ...(deployables !== undefined ? { deployables } : {}),
    entities,
    projectiles,
  };
}
