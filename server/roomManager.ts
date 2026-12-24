import { randomInt } from 'node:crypto';
import { createGameSession } from '../src/engine/gameLoop';
import { FIXED_DT_MS, MAX_STEP_DT_MS } from '../src/engine/runtime';
import {
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  createNeutralInput,
  enforcePvpBlueprintBudget,
  normalizeRoomCode,
  sanitizeArenaId,
  sanitizeBestOf,
  sanitizeBlueprint,
  sanitizeInput,
  sanitizePvpRuleMode,
  toWireFrame,
  type AudioEvent,
  type ClientMessage,
  type GameSessionLike,
  type InputState,
  type OnlineSeat,
  type PvpArenaId,
  type PvpRuleMode,
  type RoomPlayerInfo,
  type RoomStatePayload,
  type RoomStatus,
  type ServerMessage,
  type TeamSide,
  type VehicleBlueprint,
  type VfxEvent,
  type WireFramePayload,
} from '../src/shared/index';

export interface ClientSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
}

export interface RoomManagerOptions {
  nowFn?: () => number;
  perfNowFn?: () => number;
  maxRooms?: number;
  maxRoomsPerOwner?: number;
  idleTimeoutMs?: number;
  inputRatePerSec?: number;
  controlRatePerSec?: number;
}

const WS_OPEN = 1;
const DEFAULT_MAX_ROOMS = 100;
const DEFAULT_MAX_ROOMS_PER_OWNER = 6;
const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_INPUT_RATE_PER_SEC = 90;
const DEFAULT_CONTROL_RATE_PER_SEC = 15;
const RATE_LIMIT_ERROR_COOLDOWN_MS = 1000;
const COUNTDOWN_TOTAL_MS = 2400;
const COUNTDOWN_STEP_MS = 800;
const BROADCAST_EVERY_TICKS = 2; // 60Hz sim -> 30Hz network snapshot
const MAX_CATCHUP_STEPS = 6;
const PING_BROADCAST_DELTA_MS = 5;

interface TokenBucket {
  tokens: number;
  lastRefillMs: number;
}

interface SocketRateState {
  input: TokenBucket;
  control: TokenBucket;
  lastRateErrorAtMs: number;
}

interface SeatState {
  socket: ClientSocketLike;
  blueprint: VehicleBlueprint;
  ready: boolean;
  pingMs: number | null;
  latestInput: InputState;
  jumpPressedEdge: boolean;
  shieldPressedEdge: boolean;
  dropThroughEdge: boolean;
  latchedPrimary: boolean;
  latchedSecondary: boolean;
  prevTickJump: boolean;
  prevTickShield: boolean;
  lastInputSeq: number;
}

interface RoomState {
  code: string;
  arenaId: PvpArenaId;
  status: RoomStatus;
  hostSeat: OnlineSeat;
  ownerKey: string | null;
  seats: Record<OnlineSeat, SeatState | null>;
  rematchReadySeats: Set<OnlineSeat>;
  opponentLeft: boolean;
  bestOf: 1 | 3;
  ruleMode: PvpRuleMode;
  session: GameSessionLike | null;
  loopTimer: ReturnType<typeof setTimeout> | null;
  nextTickAtMs: number;
  countdownRemainingMs: number;
  lastCountdownDigit: number;
  pendingVfx: VfxEvent[];
  pendingAudio: AudioEvent[];
  simTick: number;
  audioSeq: number;
  lastActivityAt: number;
  lastFrame: WireFramePayload | null;
}

interface ClientBinding {
  roomCode: string;
  seat: OnlineSeat;
}

function sendJson(socket: ClientSocketLike, msg: ServerMessage): void {
  if (socket.readyState !== WS_OPEN) return;
  try {
    socket.send(JSON.stringify(msg));
  } catch {
    // Broken sockets will be cleaned up on close/heartbeat.
  }
}

function consumeBucket(
  bucket: TokenBucket,
  capacity: number,
  refillPerSec: number,
  nowMs: number,
): boolean {
  const elapsedMs = Math.max(0, nowMs - bucket.lastRefillMs);
  if (elapsedMs > 0) {
    bucket.tokens = Math.min(capacity, bucket.tokens + (elapsedMs * refillPerSec) / 1000);
    bucket.lastRefillMs = nowMs;
  }
  if (bucket.tokens < 1) {
    return false;
  }
  bucket.tokens -= 1;
  return true;
}

function toRoomPlayerInfo(seat: OnlineSeat, state: SeatState | null): RoomPlayerInfo | null {
  if (!state) return null;
  return {
    seat,
    ready: state.ready,
    connected: state.socket.readyState === WS_OPEN,
    blueprint: state.blueprint,
  };
}

function toRoomPayload(room: RoomState): RoomStatePayload {
  const seatPingMs: Partial<Record<OnlineSeat, number>> = {};
  if (room.seats.p1 && room.seats.p1.pingMs !== null) seatPingMs.p1 = room.seats.p1.pingMs;
  if (room.seats.p2 && room.seats.p2.pingMs !== null) seatPingMs.p2 = room.seats.p2.pingMs;

  return {
    code: room.code,
    arenaId: room.arenaId,
    status: room.status,
    hostSeat: room.hostSeat,
    players: {
      p1: toRoomPlayerInfo('p1', room.seats.p1),
      p2: toRoomPlayerInfo('p2', room.seats.p2),
    },
    rematchReadySeats: [...room.rematchReadySeats],
    seatPingMs,
    opponentLeft: room.opponentLeft,
    bestOf: room.bestOf,
    ruleMode: room.ruleMode,
  };
}

function createSeatState(
  socket: ClientSocketLike,
  blueprint: VehicleBlueprint,
  pingMs: number | null = null,
): SeatState {
  return {
    socket,
    blueprint,
    ready: false,
    pingMs,
    latestInput: createNeutralInput(),
    jumpPressedEdge: false,
    shieldPressedEdge: false,
    dropThroughEdge: false,
    latchedPrimary: false,
    latchedSecondary: false,
    prevTickJump: false,
    prevTickShield: false,
    lastInputSeq: 0,
  };
}

function consumeSeatInput(seat: SeatState | null): InputState {
  if (!seat) return createNeutralInput();
  const base = seat.latestInput;

  // Two-phase edge delivery guarantees a release+press coalesced into one tick
  // is never swallowed by the engine's !prev edge check (double-jump / shield / drop-through).
  let jump = base.jump;
  let down = base.down;
  if (seat.jumpPressedEdge || seat.dropThroughEdge) {
    if (seat.prevTickJump) {
      // Pulse low for one tick so the engine resets jumpInputPrev = false; deliver edge next tick.
      jump = false;
    } else {
      jump = true;
      if (seat.dropThroughEdge) down = true;
      seat.jumpPressedEdge = false;
      seat.dropThroughEdge = false;
    }
  }

  let shield = base.shield;
  if (seat.shieldPressedEdge) {
    if (seat.prevTickShield) {
      shield = false;
    } else {
      shield = true;
      seat.shieldPressedEdge = false;
    }
  }

  const effective: InputState = {
    ...base,
    down,
    jump,
    firePrimary: base.firePrimary || seat.latchedPrimary,
    fireSecondary: base.fireSecondary || seat.latchedSecondary,
    shield,
    pause: false,
    // Strictly reject dash/overdrive packets in authoritative PVP rooms.
    dash: false,
    overdrive: false,
  };

  seat.prevTickJump = jump;
  seat.prevTickShield = shield;
  seat.latchedPrimary = false;
  seat.latchedSecondary = false;
  return effective;
}

function resetSeatInputs(seat: SeatState | null): void {
  if (!seat) return;
  seat.latestInput = createNeutralInput();
  seat.jumpPressedEdge = false;
  seat.shieldPressedEdge = false;
  seat.dropThroughEdge = false;
  seat.latchedPrimary = false;
  seat.latchedSecondary = false;
  seat.prevTickJump = false;
  seat.prevTickShield = false;
  seat.lastInputSeq = 0;
}

function buildLastProcessedSeq(room: RoomState): Partial<Record<OnlineSeat, number>> {
  const out: Partial<Record<OnlineSeat, number>> = {};
  if (room.seats.p1) out.p1 = room.seats.p1.lastInputSeq;
  if (room.seats.p2) out.p2 = room.seats.p2.lastInputSeq;
  return out;
}

function withProcessedSeq(room: RoomState, frame: WireFramePayload): WireFramePayload {
  return {
    ...frame,
    lastProcessedSeq: buildLastProcessedSeq(room),
  };
}

export class RoomManager {
  private readonly rooms = new Map<string, RoomState>();
  private readonly bindings = new Map<ClientSocketLike, ClientBinding>();
  private readonly socketOwners = new WeakMap<ClientSocketLike, string>();
  private readonly socketPings = new WeakMap<ClientSocketLike, number>();
  private readonly rateStates = new WeakMap<ClientSocketLike, SocketRateState>();
  private readonly now: () => number;
  private readonly perfNow: () => number;
  private readonly maxRooms: number;
  private readonly maxRoomsPerOwner: number;
  private readonly idleTimeoutMs: number;
  private readonly inputRatePerSec: number;
  private readonly controlRatePerSec: number;

  constructor(nowOrOptions?: (() => number) | RoomManagerOptions) {
    if (typeof nowOrOptions === 'function') {
      this.now = nowOrOptions;
      this.perfNow = () => performance.now();
      this.maxRooms = DEFAULT_MAX_ROOMS;
      this.maxRoomsPerOwner = DEFAULT_MAX_ROOMS_PER_OWNER;
      this.idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS;
      this.inputRatePerSec = DEFAULT_INPUT_RATE_PER_SEC;
      this.controlRatePerSec = DEFAULT_CONTROL_RATE_PER_SEC;
    } else {
      const opts = nowOrOptions ?? {};
      this.now = opts.nowFn ?? (() => Date.now());
      this.perfNow = opts.perfNowFn ?? (() => performance.now());
      this.maxRooms = opts.maxRooms ?? DEFAULT_MAX_ROOMS;
      this.maxRoomsPerOwner = opts.maxRoomsPerOwner ?? DEFAULT_MAX_ROOMS_PER_OWNER;
      this.idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
      this.inputRatePerSec = opts.inputRatePerSec ?? DEFAULT_INPUT_RATE_PER_SEC;
      this.controlRatePerSec = opts.controlRatePerSec ?? DEFAULT_CONTROL_RATE_PER_SEC;
    }
  }

  setSocketOwner(socket: ClientSocketLike, ownerKey: string): void {
    this.socketOwners.set(socket, ownerKey);
  }

  setSeatPing(socket: ClientSocketLike, pingMs: number): void {
    if (!Number.isFinite(pingMs)) return;
    const clamped = Math.max(0, Math.min(9999, Math.round(pingMs)));
    this.socketPings.set(socket, clamped);

    const found = this.getBoundRoom(socket);
    if (!found) return;
    const prev = found.seatState.pingMs;
    found.seatState.pingMs = clamped;

    const changed = prev === null || Math.abs(clamped - prev) >= PING_BROADCAST_DELTA_MS;
    if (changed && (found.room.status === 'lobby' || found.room.status === 'finished')) {
      this.broadcast(found.room, { type: 'room_state', room: toRoomPayload(found.room) });
    }
  }

  getStats(): { rooms: number; activeMatches: number } {
    let activeMatches = 0;
    for (const room of this.rooms.values()) {
      if (room.status === 'countdown' || room.status === 'playing') {
        activeMatches += 1;
      }
    }
    return { rooms: this.rooms.size, activeMatches };
  }

  cleanupIdleRooms(): number {
    const cutoff = this.now() - this.idleTimeoutMs;
    let removed = 0;
    for (const [code, room] of this.rooms.entries()) {
      if (room.status !== 'playing' && room.status !== 'countdown' && room.lastActivityAt < cutoff) {
        this.broadcast(room, {
          type: 'room_closed',
          reason: 'IDLE_TIMEOUT',
          message: '房间因长时间无操作已关闭',
        });
        this.destroyRoom(code);
        removed += 1;
      }
    }
    return removed;
  }

  dispose(): void {
    for (const code of [...this.rooms.keys()]) {
      this.destroyRoom(code);
    }
    this.bindings.clear();
  }

  private getRateState(socket: ClientSocketLike, nowMs: number): SocketRateState {
    let state = this.rateStates.get(socket);
    if (!state) {
      state = {
        input: { tokens: this.inputRatePerSec, lastRefillMs: nowMs },
        control: { tokens: this.controlRatePerSec, lastRefillMs: nowMs },
        lastRateErrorAtMs: -RATE_LIMIT_ERROR_COOLDOWN_MS,
      };
      this.rateStates.set(socket, state);
    }
    return state;
  }

  private allowRate(socket: ClientSocketLike, kind: 'input' | 'control'): boolean {
    const nowMs = this.perfNow();
    const state = this.getRateState(socket, nowMs);
    const allowed =
      kind === 'input'
        ? consumeBucket(state.input, this.inputRatePerSec, this.inputRatePerSec, nowMs)
        : consumeBucket(state.control, this.controlRatePerSec, this.controlRatePerSec, nowMs);
    if (!allowed && nowMs - state.lastRateErrorAtMs >= RATE_LIMIT_ERROR_COOLDOWN_MS) {
      state.lastRateErrorAtMs = nowMs;
      sendJson(socket, {
        type: 'error',
        code: 'RATE_LIMITED',
        message: '操作过于频繁',
      });
    }
    return allowed;
  }

  handleMessage(socket: ClientSocketLike, rawText: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      if (!this.allowRate(socket, 'control')) return;
      sendJson(socket, { type: 'error', code: 'BAD_JSON', message: '数据包格式无效' });
      return;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      if (!this.allowRate(socket, 'control')) return;
      sendJson(socket, { type: 'error', code: 'BAD_MESSAGE', message: '消息结构无效' });
      return;
    }

    const msg = parsed as Partial<ClientMessage>;
    if (msg.type === 'input') {
      if (!this.allowRate(socket, 'input')) return;
      this.handleInput(socket, msg);
      return;
    }

    if (!this.allowRate(socket, 'control')) return;

    switch (msg.type) {
      case 'ping': {
        const ts = typeof msg.ts === 'number' && Number.isFinite(msg.ts) ? msg.ts : this.now();
        sendJson(socket, { type: 'pong', ts });
        return;
      }
      case 'create_room':
        this.handleCreateRoom(socket, msg);
        return;
      case 'join_room':
        this.handleJoinRoom(socket, msg);
        return;
      case 'update_blueprint':
        this.handleUpdateBlueprint(socket, msg);
        return;
      case 'set_arena':
        this.handleSetArena(socket, msg);
        return;
      case 'set_rule_mode':
        this.handleSetRuleMode(socket, msg);
        return;
      case 'set_best_of':
        this.handleSetBestOf(socket, msg);
        return;
      case 'set_ready':
        this.handleSetReady(socket, msg);
        return;
      case 'rematch':
        this.handleRematch(socket);
        return;
      case 'leave_room':
        this.leaveCurrentRoom(socket, true);
        return;
      default:
        sendJson(socket, { type: 'error', code: 'UNKNOWN_TYPE', message: '未知指令' });
    }
  }

  handleDisconnect(socket: ClientSocketLike): void {
    this.leaveCurrentRoom(socket, true);
  }

  private generateRoomCode(): string | null {
    for (let attempt = 0; attempt < 128; attempt++) {
      let code = '';
      for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
        code += ROOM_CODE_ALPHABET[randomInt(0, ROOM_CODE_ALPHABET.length)]!;
      }
      if (!this.rooms.has(code)) return code;
    }
    return null;
  }

  private countRoomsByOwner(ownerKey: string): number {
    let count = 0;
    for (const room of this.rooms.values()) {
      if (room.ownerKey === ownerKey) count += 1;
    }
    return count;
  }

  private broadcast(room: RoomState, msg: ServerMessage): void {
    if (room.seats.p1) sendJson(room.seats.p1.socket, msg);
    if (room.seats.p2) sendJson(room.seats.p2.socket, msg);
  }

  private stopRoomLoop(room: RoomState): void {
    if (room.loopTimer) {
      clearTimeout(room.loopTimer);
      room.loopTimer = null;
    }
  }

  private scheduleNextTick(room: RoomState): void {
    if (!room.session || (room.status !== 'countdown' && room.status !== 'playing')) {
      return;
    }
    const delayMs = Math.max(1, Math.floor(room.nextTickAtMs - this.perfNow()));
    room.loopTimer = setTimeout(() => {
      this.onLoopWake(room);
    }, delayMs);
  }

  private onLoopWake(room: RoomState): void {
    room.loopTimer = null;
    if (!room.session || (room.status !== 'countdown' && room.status !== 'playing')) {
      return;
    }

    const nowPerf = this.perfNow();
    if (nowPerf - room.nextTickAtMs > MAX_STEP_DT_MS) {
      // Prevent spiral-of-death bursts after long GC or host pauses.
      room.nextTickAtMs = nowPerf;
    }

    let steps = 0;
    while (
      steps < MAX_CATCHUP_STEPS &&
      room.session &&
      (room.status === 'countdown' || room.status === 'playing') &&
      nowPerf >= room.nextTickAtMs - 0.5
    ) {
      room.nextTickAtMs += FIXED_DT_MS;
      this.tickRoom(room);
      steps += 1;
    }

    // Ensure at least one tick runs if setTimeout fired slightly early (sub-ms jitter).
    if (steps === 0 && room.session && (room.status === 'countdown' || room.status === 'playing')) {
      if (room.nextTickAtMs - nowPerf <= 1) {
        room.nextTickAtMs += FIXED_DT_MS;
        this.tickRoom(room);
      }
    }

    this.scheduleNextTick(room);
  }

  private destroyRoom(code: string): void {
    const room = this.rooms.get(code);
    if (!room) return;
    this.stopRoomLoop(room);
    room.session = null;
    if (room.seats.p1) this.bindings.delete(room.seats.p1.socket);
    if (room.seats.p2) this.bindings.delete(room.seats.p2.socket);
    this.rooms.delete(code);
  }

  private handleCreateRoom(
    socket: ClientSocketLike,
    msg: Partial<Extract<ClientMessage, { type: 'create_room' }>>,
  ): void {
    this.leaveCurrentRoom(socket, true);
    this.cleanupIdleRooms();

    if (this.rooms.size >= this.maxRooms) {
      sendJson(socket, { type: 'error', code: 'SERVER_FULL', message: '房间已满，请稍后再试' });
      return;
    }

    const ownerKey = this.socketOwners.get(socket) ?? null;
    if (ownerKey && this.countRoomsByOwner(ownerKey) >= this.maxRoomsPerOwner) {
      sendJson(socket, { type: 'error', code: 'ROOM_LIMIT', message: '当前网络创建房间数已达上限' });
      return;
    }

    const code = this.generateRoomCode();
    if (!code) {
      sendJson(socket, { type: 'error', code: 'CODE_EXHAUSTED', message: '无法生成房间码' });
      return;
    }

    const blueprint = enforcePvpBlueprintBudget(sanitizeBlueprint(msg.blueprint));
    const arenaId = sanitizeArenaId(msg.arenaId);
    const ruleMode = sanitizePvpRuleMode(msg.ruleMode, 'classic');
    const bestOf = sanitizeBestOf(msg.bestOf);
    const pingMs = this.socketPings.get(socket) ?? null;
    const room: RoomState = {
      code,
      arenaId,
      status: 'lobby',
      hostSeat: 'p1',
      ownerKey,
      seats: {
        p1: createSeatState(socket, blueprint, pingMs),
        p2: null,
      },
      rematchReadySeats: new Set<OnlineSeat>(),
      opponentLeft: false,
      bestOf,
      ruleMode,
      session: null,
      loopTimer: null,
      nextTickAtMs: 0,
      countdownRemainingMs: 0,
      lastCountdownDigit: 0,
      pendingVfx: [],
      pendingAudio: [],
      simTick: 0,
      audioSeq: 1,
      lastActivityAt: this.now(),
      lastFrame: null,
    };

    this.rooms.set(code, room);
    this.bindings.set(socket, { roomCode: code, seat: 'p1' });

    const payload = toRoomPayload(room);
    sendJson(socket, { type: 'room_joined', seat: 'p1', room: payload });
    sendJson(socket, { type: 'room_state', room: payload });
  }

  private handleJoinRoom(
    socket: ClientSocketLike,
    msg: Partial<Extract<ClientMessage, { type: 'join_room' }>>,
  ): void {
    const code = normalizeRoomCode(typeof msg.code === 'string' ? msg.code : '');
    if (code.length !== ROOM_CODE_LENGTH) {
      sendJson(socket, {
        type: 'error',
        code: 'INVALID_CODE',
        message: `请输入 ${ROOM_CODE_LENGTH} 位房间码`,
      });
      return;
    }

    const existingBinding = this.bindings.get(socket);
    if (existingBinding && existingBinding.roomCode === code) {
      const sameRoom = this.rooms.get(code);
      if (sameRoom) {
        sendJson(socket, { type: 'room_joined', seat: existingBinding.seat, room: toRoomPayload(sameRoom) });
        return;
      }
    }

    const room = this.rooms.get(code);
    if (!room) {
      sendJson(socket, { type: 'error', code: 'ROOM_NOT_FOUND', message: '房间不存在' });
      return;
    }

    if (room.status === 'countdown' || room.status === 'playing') {
      sendJson(socket, { type: 'error', code: 'MATCH_IN_PROGRESS', message: '对局已开始' });
      return;
    }

    const openSeat: OnlineSeat | null = !room.seats.p1 ? 'p1' : !room.seats.p2 ? 'p2' : null;
    if (!openSeat) {
      sendJson(socket, { type: 'error', code: 'ROOM_FULL', message: '房间已满' });
      return;
    }

    this.leaveCurrentRoom(socket, true);

    const blueprint = enforcePvpBlueprintBudget(sanitizeBlueprint(msg.blueprint));
    const pingMs = this.socketPings.get(socket) ?? null;
    room.seats[openSeat] = createSeatState(socket, blueprint, pingMs);
    if (room.status === 'finished') {
      room.session = null;
      room.lastFrame = null;
      room.pendingVfx = [];
      room.pendingAudio = [];
    }
    room.status = 'lobby';
    room.opponentLeft = false;
    room.rematchReadySeats.clear();
    if (room.seats.p1) {
      room.seats.p1.ready = false;
      resetSeatInputs(room.seats.p1);
    }
    if (room.seats.p2) {
      room.seats.p2.ready = false;
      resetSeatInputs(room.seats.p2);
    }
    room.lastActivityAt = this.now();
    this.bindings.set(socket, { roomCode: code, seat: openSeat });

    const payload = toRoomPayload(room);
    sendJson(socket, { type: 'room_joined', seat: openSeat, room: payload });
    this.broadcast(room, { type: 'room_state', room: payload });
  }

  private getBoundRoom(socket: ClientSocketLike): { room: RoomState; seat: OnlineSeat; seatState: SeatState } | null {
    const binding = this.bindings.get(socket);
    if (!binding) return null;
    const room = this.rooms.get(binding.roomCode);
    if (!room) {
      this.bindings.delete(socket);
      return null;
    }
    const seatState = room.seats[binding.seat];
    if (!seatState) return null;
    return { room, seat: binding.seat, seatState };
  }

  private handleUpdateBlueprint(
    socket: ClientSocketLike,
    msg: Partial<Extract<ClientMessage, { type: 'update_blueprint' }>>,
  ): void {
    const found = this.getBoundRoom(socket);
    if (!found || found.room.status !== 'lobby') return;
    if (found.seatState.ready) {
      sendJson(socket, {
        type: 'error',
        code: 'ALREADY_READY',
        message: '已准备状态下无法更换战车',
      });
      return;
    }
    found.seatState.blueprint = enforcePvpBlueprintBudget(sanitizeBlueprint(msg.blueprint));
    found.room.lastActivityAt = this.now();
    this.broadcast(found.room, { type: 'room_state', room: toRoomPayload(found.room) });
  }

  private handleSetArena(
    socket: ClientSocketLike,
    msg: Partial<Extract<ClientMessage, { type: 'set_arena' }>>,
  ): void {
    const found = this.getBoundRoom(socket);
    if (!found || found.room.status !== 'lobby') return;
    if (found.seat !== found.room.hostSeat) return;

    const nextArena = sanitizeArenaId(msg.arenaId);
    if (nextArena === found.room.arenaId) return;

    found.room.arenaId = nextArena;
    if (found.room.seats.p1) found.room.seats.p1.ready = false;
    if (found.room.seats.p2) found.room.seats.p2.ready = false;
    found.room.lastActivityAt = this.now();
    this.broadcast(found.room, { type: 'room_state', room: toRoomPayload(found.room) });
  }

  private handleSetRuleMode(
    socket: ClientSocketLike,
    msg: Partial<Extract<ClientMessage, { type: 'set_rule_mode' }>>,
  ): void {
    const found = this.getBoundRoom(socket);
    if (!found || found.room.status !== 'lobby') return;
    if (found.seat !== found.room.hostSeat) return;

    const nextRuleMode = sanitizePvpRuleMode(msg.ruleMode, found.room.ruleMode);
    if (nextRuleMode === found.room.ruleMode) return;

    found.room.ruleMode = nextRuleMode;
    if (found.room.seats.p1) found.room.seats.p1.ready = false;
    if (found.room.seats.p2) found.room.seats.p2.ready = false;
    found.room.lastActivityAt = this.now();
    this.broadcast(found.room, { type: 'room_state', room: toRoomPayload(found.room) });
  }

  private handleSetBestOf(
    socket: ClientSocketLike,
    msg: Partial<Extract<ClientMessage, { type: 'set_best_of' }>>,
  ): void {
    const found = this.getBoundRoom(socket);
    if (!found || found.room.status !== 'lobby') return;
    if (found.seat !== found.room.hostSeat) return;

    const nextBestOf = sanitizeBestOf(msg.bestOf);
    if (nextBestOf === found.room.bestOf) return;

    found.room.bestOf = nextBestOf;
    if (found.room.seats.p1) found.room.seats.p1.ready = false;
    if (found.room.seats.p2) found.room.seats.p2.ready = false;
    found.room.lastActivityAt = this.now();
    this.broadcast(found.room, { type: 'room_state', room: toRoomPayload(found.room) });
  }

  private handleSetReady(
    socket: ClientSocketLike,
    msg: Partial<Extract<ClientMessage, { type: 'set_ready' }>>,
  ): void {
    const found = this.getBoundRoom(socket);
    if (!found || found.room.status !== 'lobby') return;

    const wantReady = Boolean(msg.ready);
    if (wantReady && (!found.room.seats.p1 || !found.room.seats.p2)) {
      sendJson(socket, {
        type: 'error',
        code: 'NEED_OPPONENT',
        message: '需要对手加入后才能准备',
      });
      return;
    }

    found.seatState.ready = wantReady;
    found.room.lastActivityAt = this.now();
    this.broadcast(found.room, { type: 'room_state', room: toRoomPayload(found.room) });

    const { p1, p2 } = found.room.seats;
    if (p1 && p2 && p1.ready && p2.ready) {
      this.startMatch(found.room);
    }
  }

  private handleInput(
    socket: ClientSocketLike,
    msg: Partial<Extract<ClientMessage, { type: 'input' }>>,
  ): void {
    const found = this.getBoundRoom(socket);
    if (!found) return;
    // Ignore inputs during countdown so held/tapped keys never leak into frame 1.
    if (found.room.status !== 'playing') return;

    const seq = typeof msg.seq === 'number' && Number.isFinite(msg.seq) ? msg.seq : found.seatState.lastInputSeq + 1;
    if (seq < found.seatState.lastInputSeq) return;
    found.seatState.lastInputSeq = seq;

    const clean = sanitizeInput(msg.input);
    const prev = found.seatState.latestInput;
    if (clean.jump && !prev.jump) {
      found.seatState.jumpPressedEdge = true;
      if (clean.down) found.seatState.dropThroughEdge = true;
    }
    if (clean.down && clean.jump && !prev.down) {
      found.seatState.jumpPressedEdge = true;
      found.seatState.dropThroughEdge = true;
    }
    if (clean.shield && !prev.shield) {
      found.seatState.shieldPressedEdge = true;
    }
    if (clean.firePrimary && !prev.firePrimary) {
      found.seatState.latchedPrimary = true;
    }
    if (clean.fireSecondary && !prev.fireSecondary) {
      found.seatState.latchedSecondary = true;
    }

    found.seatState.latestInput = clean;
    found.room.lastActivityAt = this.now();
  }

  private handleRematch(socket: ClientSocketLike): void {
    const found = this.getBoundRoom(socket);
    if (!found || found.room.status !== 'finished') return;

    const room = found.room;
    room.rematchReadySeats.add(found.seat);
    room.lastActivityAt = this.now();

    const bothPresent = Boolean(room.seats.p1 && room.seats.p2);
    const canResetToLobby =
      room.opponentLeft ||
      !bothPresent ||
      (room.rematchReadySeats.has('p1') && room.rematchReadySeats.has('p2'));

    if (!canResetToLobby) {
      this.broadcast(room, { type: 'room_state', room: toRoomPayload(room) });
      return;
    }

    this.stopRoomLoop(room);
    room.session = null;
    room.status = 'lobby';
    room.lastFrame = null;
    room.pendingVfx = [];
    room.pendingAudio = [];
    room.rematchReadySeats.clear();
    room.opponentLeft = false;
    if (room.seats.p1) {
      room.seats.p1.ready = false;
      resetSeatInputs(room.seats.p1);
    }
    if (room.seats.p2) {
      room.seats.p2.ready = false;
      resetSeatInputs(room.seats.p2);
    }
    this.broadcast(room, { type: 'room_state', room: toRoomPayload(room) });
  }

  private leaveCurrentRoom(socket: ClientSocketLike, notifySurvivor: boolean): void {
    const binding = this.bindings.get(socket);
    if (!binding) return;
    this.bindings.delete(socket);

    const room = this.rooms.get(binding.roomCode);
    if (!room) return;

    const wasCountdown = room.status === 'countdown';
    const wasActiveMatch = wasCountdown || room.status === 'playing';
    const survivorSeat: OnlineSeat = binding.seat === 'p1' ? 'p2' : 'p1';
    const survivor = room.seats[survivorSeat];
    room.seats[binding.seat] = null;
    room.rematchReadySeats.delete(binding.seat);
    room.lastActivityAt = this.now();

    if (!survivor) {
      this.destroyRoom(room.code);
      return;
    }

    if (wasActiveMatch && notifySurvivor) {
      this.stopRoomLoop(room);
      const winner: TeamSide = survivorSeat === 'p1' ? 'player' : 'p2';
      const baseSnap = room.session?.getSnapshot();
      const baseWire = baseSnap
        ? toWireFrame(baseSnap, [], [{ id: room.audioSeq++, type: 'victory', volume: 0.85 }])
        : room.lastFrame;

      const baseStats = baseWire?.stats ?? {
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
        p2DamageDealt: 0,
        p2ShieldsUsed: 0,
        p2FlippedOpponents: 0,
        perfectParries: 0,
      };

      const isShortDisconnect = wasCountdown || baseStats.durationSec < 10;
      const endStats = wasCountdown
        ? { ...baseStats, durationSec: 0, scrapEarned: 0 }
        : isShortDisconnect
          ? { ...baseStats, scrapEarned: 0 }
          : { ...baseStats, scrapEarned: baseStats.scrapEarned || 40 };

      const endFrame: WireFramePayload = withProcessedSeq(
        room,
        baseWire
          ? {
              ...baseWire,
              phase: winner === 'player' ? 'victory' : 'defeat',
              winner,
              endReason: 'disconnect',
              stats: endStats,
            }
          : {
              tick: 0,
              timeMs: 0,
              phase: winner === 'player' ? 'victory' : 'defeat',
              countdownValue: 0,
              timeRemainingMs: 0,
              suddenDeath: false,
              cameraShake: 0,
              hazards: [],
              entities: [],
              projectiles: [],
              vfxEvents: [],
              audioEvents: [],
              winner,
              endReason: 'disconnect',
              stats: endStats,
              pvpRuleMode: room.ruleMode,
            },
      );

      room.session = null;
      room.lastFrame = endFrame;
      room.status = 'finished';
      room.opponentLeft = true;
      room.rematchReadySeats.clear();
      room.hostSeat = survivorSeat;
      survivor.ready = false;
      resetSeatInputs(survivor);

      sendJson(survivor.socket, { type: 'frame', frame: endFrame });
      sendJson(survivor.socket, {
        type: 'match_end',
        frame: endFrame,
        winner,
        endReason: 'disconnect',
      });
      sendJson(survivor.socket, { type: 'room_state', room: toRoomPayload(room) });
      return;
    }

    if (room.status === 'finished') {
      // Keep finished screen alive so survivor can view results before clicking return to lobby.
      room.session = null;
      room.opponentLeft = true;
      room.rematchReadySeats.clear();
    }
    if (room.hostSeat === binding.seat) {
      room.hostSeat = survivorSeat;
    }
    survivor.ready = false;
    resetSeatInputs(survivor);
    if (notifySurvivor) {
      sendJson(survivor.socket, { type: 'room_state', room: toRoomPayload(room) });
    }
  }

  private startMatch(room: RoomState): void {
    const p1 = room.seats.p1;
    const p2 = room.seats.p2;
    if (!p1 || !p2) return;

    this.stopRoomLoop(room);
    resetSeatInputs(p1);
    resetSeatInputs(p2);

    const seed = randomInt(1, 2147483647);
    const session = createGameSession();
    const initialSnap = session.start({
      mode: 'pvp',
      pvpArenaId: room.arenaId,
      pvpOpponentType: 'local2p',
      pvpRuleMode: room.ruleMode,
      pvpBestOf: room.bestOf,
      playerBlueprint: p1.blueprint,
      opponentBlueprint: p2.blueprint,
      skipCountdown: true,
      seed,
    });
    session.drainEvents();

    room.session = session;
    room.status = 'countdown';
    room.opponentLeft = false;
    room.rematchReadySeats.clear();
    room.countdownRemainingMs = COUNTDOWN_TOTAL_MS;
    room.lastCountdownDigit = 3;
    room.pendingVfx = [];
    room.pendingAudio = [];
    room.simTick = 0;
    room.lastActivityAt = this.now();

    this.broadcast(room, { type: 'room_state', room: toRoomPayload(room) });
    this.broadcast(room, {
      type: 'match_start',
      match: {
        roomCode: room.code,
        arenaId: room.arenaId,
        p1Blueprint: p1.blueprint,
        p2Blueprint: p2.blueprint,
        seed,
        ruleMode: room.ruleMode,
        bestOf: room.bestOf,
      },
    });

    const firstFrame = withProcessedSeq(room, {
      ...toWireFrame(initialSnap, [], [{ id: room.audioSeq++, type: 'countdown_tick', volume: 0.7 }]),
      phase: 'countdown',
      countdownValue: 3,
    });
    room.lastFrame = firstFrame;
    this.broadcast(room, { type: 'frame', frame: firstFrame });

    room.nextTickAtMs = this.perfNow() + FIXED_DT_MS;
    this.scheduleNextTick(room);
  }

  private tickRoom(room: RoomState): void {
    const session = room.session;
    if (!session) {
      this.stopRoomLoop(room);
      return;
    }

    room.simTick += 1;
    room.lastActivityAt = this.now();

    if (room.status === 'countdown') {
      room.countdownRemainingMs = Math.max(0, room.countdownRemainingMs - FIXED_DT_MS);
      const digit = Math.ceil(room.countdownRemainingMs / COUNTDOWN_STEP_MS);

      if (room.countdownRemainingMs <= 0) {
        // Clear any buffered/held inputs right before live combat starts.
        resetSeatInputs(room.seats.p1);
        resetSeatInputs(room.seats.p2);
        room.status = 'playing';
        room.lastCountdownDigit = 0;
        room.pendingAudio.push({ id: room.audioSeq++, type: 'countdown_go', volume: 0.85 });
        const snap = session.getSnapshot();
        const frame = withProcessedSeq(
          room,
          toWireFrame(snap, room.pendingVfx, room.pendingAudio),
        );
        room.pendingVfx = [];
        room.pendingAudio = [];
        room.lastFrame = frame;
        this.broadcast(room, { type: 'frame', frame });
        this.broadcast(room, { type: 'room_state', room: toRoomPayload(room) });
        return;
      }

      const audio: AudioEvent[] = [];
      if (digit !== room.lastCountdownDigit && digit > 0) {
        room.lastCountdownDigit = digit;
        audio.push({ id: room.audioSeq++, type: 'countdown_tick', volume: 0.7 });
      }
      if (audio.length > 0 || room.simTick % 6 === 0) {
        const snap = session.getSnapshot();
        const frame = withProcessedSeq(room, {
          ...toWireFrame(snap, [], audio),
          phase: 'countdown',
          countdownValue: digit,
        });
        room.lastFrame = frame;
        this.broadcast(room, { type: 'frame', frame });
      }
      return;
    }

    if (room.status !== 'playing') {
      this.stopRoomLoop(room);
      return;
    }

    const p1In = consumeSeatInput(room.seats.p1);
    const p2In = consumeSeatInput(room.seats.p2);
    const snap = session.step(FIXED_DT_MS, p1In, p2In);
    const drained = session.drainEvents();
    if (drained.vfx.length > 0) room.pendingVfx.push(...drained.vfx);
    if (drained.audio.length > 0) room.pendingAudio.push(...drained.audio);

    const finished = session.isFinished();
    if (finished || room.simTick % BROADCAST_EVERY_TICKS === 0) {
      const frame = withProcessedSeq(
        room,
        toWireFrame(snap, room.pendingVfx, room.pendingAudio),
      );
      room.pendingVfx = [];
      room.pendingAudio = [];
      room.lastFrame = frame;
      this.broadcast(room, { type: 'frame', frame });

      if (finished) {
        this.stopRoomLoop(room);
        room.status = 'finished';
        room.rematchReadySeats.clear();
        room.opponentLeft = false;
        const winner: TeamSide | 'draw' = snap.winner ?? 'draw';
        this.broadcast(room, {
          type: 'match_end',
          frame,
          winner,
          endReason: snap.endReason,
        });
        this.broadcast(room, { type: 'room_state', room: toRoomPayload(room) });
      }
    }
  }
}
