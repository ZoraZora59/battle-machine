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
import { PVP_ARENAS, PVP_RULES, getPvpArena } from './stages';
import {
  EMBLEM_PIXEL_COUNT,
  createNeutralInput,
  type AudioEvent,
  type ChassisId,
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
  type PilotId,
  type PrimaryWeaponId,
  type ProjectileSnapshot,
  type PvpArenaId,
  type SecondaryWeaponId,
  type TeamSide,
  type VehicleBlueprint,
  type VfxEvent,
} from './types';

export type OnlineSeat = 'p1' | 'p2';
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
}

export type WireEntitySnapshot = Omit<EntitySnapshot, 'blueprint'>;

export interface MatchStartPayload {
  roomCode: string;
  arenaId: PvpArenaId;
  p1Blueprint: VehicleBlueprint;
  p2Blueprint: VehicleBlueprint;
  seed: number;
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
}

export type ClientMessage =
  | { type: 'create_room'; arenaId?: PvpArenaId; blueprint: VehicleBlueprint }
  | { type: 'join_room'; code: string; blueprint: VehicleBlueprint }
  | { type: 'update_blueprint'; blueprint: VehicleBlueprint }
  | { type: 'set_arena'; arenaId: PvpArenaId }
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

function cleanString(value: unknown, maxLen: number, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLen);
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

export function sanitizeArenaId(raw: unknown): PvpArenaId {
  if (typeof raw === 'string' && VALID_ARENAS.has(raw)) {
    return raw as PvpArenaId;
  }
  return 'iron_pit';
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
        ? src.code.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 4)
        : fallback.code,
    pixelGrid: grid,
  };
}

export function sanitizeBlueprint(raw: unknown): VehicleBlueprint {
  const fallback = cloneBlueprint(PRESET_BLUEPRINTS[0]!);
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
    roleTag: typeof src.roleTag === 'string' ? cleanString(src.roleTag, 12, '') || undefined : undefined,
  };
}

export function sanitizeInput(raw: unknown): InputState {
  const neutral = createNeutralInput();
  if (!raw || typeof raw !== 'object') return neutral;
  const src = raw as Record<string, unknown>;
  let aimAngle = typeof src.aimAngle === 'number' && Number.isFinite(src.aimAngle) ? src.aimAngle : 0;
  // Normalize to [-PI, PI]
  while (aimAngle > Math.PI) aimAngle -= Math.PI * 2;
  while (aimAngle < -Math.PI) aimAngle += Math.PI * 2;

  return {
    left: Boolean(src.left),
    right: Boolean(src.right),
    up: Boolean(src.up),
    down: Boolean(src.down),
    jump: Boolean(src.jump),
    aimAngle,
    firePrimary: Boolean(src.firePrimary),
    fireSecondary: Boolean(src.fireSecondary),
    shield: Boolean(src.shield),
    interact: Boolean(src.interact),
    pause: false,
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
  };
}

export function buildSnapshotFromWire(
  arenaId: PvpArenaId,
  p1Blueprint: VehicleBlueprint,
  p2Blueprint: VehicleBlueprint,
  frame: WireFramePayload,
): GameSnapshot {
  const arena = getPvpArena(arenaId);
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
    platforms: arena.platforms.map((p) => ({ ...p })),
    hazards: frame.hazards,
    entities,
    boss: null,
    projectiles: frame.projectiles,
    pickups: [],
    crates: [],
    secretDoor: null,
    vfxEvents: frame.vfxEvents,
    audioEvents: frame.audioEvents,
    winner: frame.winner,
    endReason: frame.endReason,
    stats: frame.stats,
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

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = b - a;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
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
    return {
      ...ce,
      x: lerp(pe.x, ce.x, t),
      y: lerp(pe.y, ce.y, t),
      wheelAngle: lerp(pe.wheelAngle, ce.wheelAngle, t),
      legPhase: lerp(pe.legPhase, ce.legPhase, t),
      tiltAngle: lerp(pe.tiltAngle, ce.tiltAngle, t),
      aimAngle: lerpAngle(pe.aimAngle, ce.aimAngle, t),
    };
  });

  const projectiles = curr.projectiles.map((cp) => {
    const pp = prevProjs.get(cp.id);
    if (!pp) return cp;
    if (Math.hypot(cp.x - pp.x, cp.y - pp.y) > 280) {
      return cp;
    }
    return {
      ...cp,
      x: lerp(pp.x, cp.x, t),
      y: lerp(pp.y, cp.y, t),
    };
  });

  return {
    ...curr,
    entities,
    projectiles,
  };
}
