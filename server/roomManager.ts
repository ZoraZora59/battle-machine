import { createGameSession } from '../src/engine/gameLoop';
import { FIXED_DT_MS } from '../src/engine/runtime';
import {
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  createNeutralInput,
  normalizeRoomCode,
  sanitizeArenaId,
  sanitizeBlueprint,
  sanitizeInput,
  toWireFrame,
  type AudioEvent,
  type ClientMessage,
  type GameSessionLike,
  type InputState,
  type OnlineSeat,
  type PvpArenaId,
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

const WS_OPEN = 1;
const MAX_ROOMS = 100;
const IDLE_TIMEOUT_MS = 10 * 60 * 1000;
const COUNTDOWN_TOTAL_MS = 2400;
const COUNTDOWN_STEP_MS = 800;
const BROADCAST_EVERY_TICKS = 2; // 60Hz sim -> 30Hz network snapshot

interface SeatState {
  socket: ClientSocketLike;
  blueprint: VehicleBlueprint;
  ready: boolean;
  latestInput: InputState;
  latchedJump: boolean;
  latchedPrimary: boolean;
  latchedSecondary: boolean;
  latchedShield: boolean;
  lastInputSeq: number;
}

interface RoomState {
  code: string;
  arenaId: PvpArenaId;
  status: RoomStatus;
  hostSeat: OnlineSeat;
  seats: Record<OnlineSeat, SeatState | null>;
  session: GameSessionLike | null;
  loopTimer: ReturnType<typeof setInterval> | null;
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
  return {
    code: room.code,
    arenaId: room.arenaId,
    status: room.status,
    hostSeat: room.hostSeat,
    players: {
      p1: toRoomPlayerInfo('p1', room.seats.p1),
      p2: toRoomPlayerInfo('p2', room.seats.p2),
    },
  };
}

function createSeatState(socket: ClientSocketLike, blueprint: VehicleBlueprint): SeatState {
  return {
    socket,
    blueprint,
    ready: false,
    latestInput: createNeutralInput(),
    latchedJump: false,
    latchedPrimary: false,
    latchedSecondary: false,
    latchedShield: false,
    lastInputSeq: 0,
  };
}

function consumeSeatInput(seat: SeatState | null): InputState {
  if (!seat) return createNeutralInput();
  const base = seat.latestInput;
  const effective: InputState = {
    ...base,
    jump: base.jump || seat.latchedJump,
    firePrimary: base.firePrimary || seat.latchedPrimary,
    fireSecondary: base.fireSecondary || seat.latchedSecondary,
    shield: base.shield || seat.latchedShield,
    pause: false,
  };
  seat.latchedJump = false;
  seat.latchedPrimary = false;
  seat.latchedSecondary = false;
  seat.latchedShield = false;
  return effective;
}

function resetSeatInputs(seat: SeatState | null): void {
  if (!seat) return;
  seat.latestInput = createNeutralInput();
  seat.latchedJump = false;
  seat.latchedPrimary = false;
  seat.latchedSecondary = false;
  seat.latchedShield = false;
  seat.lastInputSeq = 0;
}

export class RoomManager {
  private readonly rooms = new Map<string, RoomState>();
  private readonly bindings = new Map<ClientSocketLike, ClientBinding>();
  private readonly now: () => number;

  constructor(nowFn: () => number = () => Date.now()) {
    this.now = nowFn;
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
    const cutoff = this.now() - IDLE_TIMEOUT_MS;
    let removed = 0;
    for (const [code, room] of this.rooms.entries()) {
      if (room.status !== 'playing' && room.status !== 'countdown' && room.lastActivityAt < cutoff) {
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

  handleMessage(socket: ClientSocketLike, rawText: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      sendJson(socket, { type: 'error', code: 'BAD_JSON', message: '数据包格式无效' });
      return;
    }

    if (!parsed || typeof parsed !== 'object') {
      sendJson(socket, { type: 'error', code: 'BAD_MESSAGE', message: '消息结构无效' });
      return;
    }

    const msg = parsed as Partial<ClientMessage>;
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
      case 'set_ready':
        this.handleSetReady(socket, msg);
        return;
      case 'input':
        this.handleInput(socket, msg);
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
        code += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)]!;
      }
      if (!this.rooms.has(code)) return code;
    }
    return null;
  }

  private broadcast(room: RoomState, msg: ServerMessage): void {
    if (room.seats.p1) sendJson(room.seats.p1.socket, msg);
    if (room.seats.p2) sendJson(room.seats.p2.socket, msg);
  }

  private stopRoomLoop(room: RoomState): void {
    if (room.loopTimer) {
      clearInterval(room.loopTimer);
      room.loopTimer = null;
    }
  }

  private destroyRoom(code: string): void {
    const room = this.rooms.get(code);
    if (!room) return;
    this.stopRoomLoop(room);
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

    if (this.rooms.size >= MAX_ROOMS) {
      sendJson(socket, { type: 'error', code: 'SERVER_FULL', message: '房间已满，请稍后再试' });
      return;
    }

    const code = this.generateRoomCode();
    if (!code) {
      sendJson(socket, { type: 'error', code: 'CODE_EXHAUSTED', message: '无法生成房间码' });
      return;
    }

    const blueprint = sanitizeBlueprint(msg.blueprint);
    const arenaId = sanitizeArenaId(msg.arenaId);
    const room: RoomState = {
      code,
      arenaId,
      status: 'lobby',
      hostSeat: 'p1',
      seats: {
        p1: createSeatState(socket, blueprint),
        p2: null,
      },
      session: null,
      loopTimer: null,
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
      sendJson(socket, { type: 'error', code: 'INVALID_CODE', message: '请输入 4 位房间码' });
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

    const blueprint = sanitizeBlueprint(msg.blueprint);
    room.seats[openSeat] = createSeatState(socket, blueprint);
    room.status = 'lobby';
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
    found.seatState.blueprint = sanitizeBlueprint(msg.blueprint);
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

  private handleSetReady(
    socket: ClientSocketLike,
    msg: Partial<Extract<ClientMessage, { type: 'set_ready' }>>,
  ): void {
    const found = this.getBoundRoom(socket);
    if (!found || found.room.status !== 'lobby') return;

    found.seatState.ready = Boolean(msg.ready);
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
    if (found.room.status !== 'playing' && found.room.status !== 'countdown') return;

    const seq = typeof msg.seq === 'number' && Number.isFinite(msg.seq) ? msg.seq : found.seatState.lastInputSeq + 1;
    if (seq < found.seatState.lastInputSeq) return;
    found.seatState.lastInputSeq = seq;

    const clean = sanitizeInput(msg.input);
    const prev = found.seatState.latestInput;
    if (clean.jump && !prev.jump) found.seatState.latchedJump = true;
    if (clean.firePrimary && !prev.firePrimary) found.seatState.latchedPrimary = true;
    if (clean.fireSecondary && !prev.fireSecondary) found.seatState.latchedSecondary = true;
    if (clean.shield && !prev.shield) found.seatState.latchedShield = true;
    found.seatState.latestInput = clean;
    found.room.lastActivityAt = this.now();
  }

  private handleRematch(socket: ClientSocketLike): void {
    const found = this.getBoundRoom(socket);
    if (!found || found.room.status !== 'finished') return;

    this.stopRoomLoop(found.room);
    found.room.session = null;
    found.room.status = 'lobby';
    found.room.lastFrame = null;
    found.room.pendingVfx = [];
    found.room.pendingAudio = [];
    if (found.room.seats.p1) {
      found.room.seats.p1.ready = false;
      resetSeatInputs(found.room.seats.p1);
    }
    if (found.room.seats.p2) {
      found.room.seats.p2.ready = false;
      resetSeatInputs(found.room.seats.p2);
    }
    found.room.lastActivityAt = this.now();
    this.broadcast(found.room, { type: 'room_state', room: toRoomPayload(found.room) });
  }

  private leaveCurrentRoom(socket: ClientSocketLike, notifySurvivor: boolean): void {
    const binding = this.bindings.get(socket);
    if (!binding) return;
    this.bindings.delete(socket);

    const room = this.rooms.get(binding.roomCode);
    if (!room) return;

    const wasActiveMatch = room.status === 'countdown' || room.status === 'playing';
    const survivorSeat: OnlineSeat = binding.seat === 'p1' ? 'p2' : 'p1';
    const survivor = room.seats[survivorSeat];
    room.seats[binding.seat] = null;
    room.lastActivityAt = this.now();

    if (!survivor) {
      this.destroyRoom(room.code);
      return;
    }

    if (wasActiveMatch && notifySurvivor) {
      this.stopRoomLoop(room);
      const winner: TeamSide = survivorSeat === 'p1' ? 'player' : 'p2';
      const baseSnap = room.session?.getSnapshot();
      const endFrame: WireFramePayload = baseSnap
        ? {
            ...toWireFrame(baseSnap, [], [{ id: room.audioSeq++, type: 'victory', volume: 0.85 }]),
            phase: survivorSeat === 'p1' ? 'victory' : 'defeat',
            winner,
            endReason: 'disconnect',
          }
        : room.lastFrame
          ? {
              ...room.lastFrame,
              phase: survivorSeat === 'p1' ? 'victory' : 'defeat',
              winner,
              endReason: 'disconnect',
            }
          : {
              tick: 0,
              timeMs: 0,
              phase: survivorSeat === 'p1' ? 'victory' : 'defeat',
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
              stats: {
                durationSec: 0,
                damageDealt: 0,
                damageTaken: 0,
                enemiesDestroyed: 0,
                cratesBroken: 0,
                pickupsCollected: 0,
                scrapEarned: 40,
                usedSecretDoor: false,
                bossDefeated: false,
                maxCombo: 0,
                shieldsUsed: 0,
                flippedOpponents: 0,
              },
            };

      sendJson(survivor.socket, { type: 'frame', frame: endFrame });
      sendJson(survivor.socket, {
        type: 'match_end',
        frame: endFrame,
        winner,
        endReason: 'disconnect',
      });
      room.session = null;
      room.lastFrame = endFrame;
      room.status = 'lobby';
      room.hostSeat = survivorSeat;
      survivor.ready = false;
      resetSeatInputs(survivor);
      sendJson(survivor.socket, { type: 'room_state', room: toRoomPayload(room) });
      return;
    }

    if (room.status === 'finished') {
      room.session = null;
      room.status = 'lobby';
    }
    if (room.hostSeat === binding.seat) {
      room.hostSeat = survivorSeat;
    }
    survivor.ready = false;
    resetSeatInputs(survivor);
    sendJson(survivor.socket, { type: 'room_state', room: toRoomPayload(room) });
  }

  private startMatch(room: RoomState): void {
    const p1 = room.seats.p1;
    const p2 = room.seats.p2;
    if (!p1 || !p2) return;

    this.stopRoomLoop(room);
    resetSeatInputs(p1);
    resetSeatInputs(p2);

    const seed = Math.floor(Math.random() * 2147483647) + 1;
    const session = createGameSession();
    const initialSnap = session.start({
      mode: 'pvp',
      pvpArenaId: room.arenaId,
      pvpOpponentType: 'local2p',
      playerBlueprint: p1.blueprint,
      opponentBlueprint: p2.blueprint,
      seed,
    });
    session.drainEvents();

    room.session = session;
    room.status = 'countdown';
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
      },
    });

    const firstFrame: WireFramePayload = {
      ...toWireFrame(initialSnap, [], [{ id: room.audioSeq++, type: 'countdown_tick', volume: 0.7 }]),
      phase: 'countdown',
      countdownValue: 3,
    };
    room.lastFrame = firstFrame;
    this.broadcast(room, { type: 'frame', frame: firstFrame });

    room.loopTimer = setInterval(() => {
      this.tickRoom(room);
    }, FIXED_DT_MS);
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
        room.status = 'playing';
        room.lastCountdownDigit = 0;
        room.pendingAudio.push({ id: room.audioSeq++, type: 'countdown_go', volume: 0.85 });
        const snap = session.getSnapshot();
        const frame = toWireFrame(snap, room.pendingVfx, room.pendingAudio);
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
        const frame: WireFramePayload = {
          ...toWireFrame(snap, [], audio),
          phase: 'countdown',
          countdownValue: digit,
        };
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
      const frame = toWireFrame(snap, room.pendingVfx, room.pendingAudio);
      room.pendingVfx = [];
      room.pendingAudio = [];
      room.lastFrame = frame;
      this.broadcast(room, { type: 'frame', frame });

      if (finished) {
        this.stopRoomLoop(room);
        room.status = 'finished';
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
