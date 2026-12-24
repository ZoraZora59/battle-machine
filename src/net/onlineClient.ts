import {
  ROOM_CODE_LENGTH,
  buildSnapshotFromWire,
  createNeutralInput,
  getPvpArena,
  interpolateSnapshots,
  normalizeRoomCode,
  type AudioEvent,
  type ClientMessage,
  type GameSnapshot,
  type InputState,
  type MatchEndReason,
  type MatchStartPayload,
  type OnlineSeat,
  type PvpArenaId,
  type PvpRuleMode,
  type RoomStatePayload,
  type ServerMessage,
  type TeamSide,
  type VehicleBlueprint,
  type VfxEvent,
  type WireFramePayload,
} from '@shared/index';

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected';

export interface OnlineClientCallbacks {
  onConnectionChange?: (status: ConnectionStatus) => void;
  onRoomState?: (room: RoomStatePayload | null, seat: OnlineSeat | null) => void;
  onMatchStart?: (match: MatchStartPayload, seat: OnlineSeat) => void;
  onFrameEvents?: (vfx: VfxEvent[], audio: AudioEvent[]) => void;
  onMatchEnd?: (
    snapshot: GameSnapshot,
    winner: TeamSide | 'draw',
    endReason: MatchEndReason,
  ) => void;
  onRoomClosed?: (reason: string, message: string) => void;
  onError?: (code: string, message: string) => void;
  onPingUpdate?: (pingMs: number) => void;
}

interface BufferedSnapshot {
  snapshot: GameSnapshot;
  receivedAtMs: number;
  serverTimeMs: number;
  tick: number;
}

const FRAME_INTERVAL_MS = 1000 / 30;
const BASE_JITTER_BUFFER_MS = 45;
const MIN_JITTER_BUFFER_MS = 40;
const MAX_JITTER_BUFFER_MS = 120;
const MAX_JITTER_SAMPLE_MS = 500;
const TIMELINE_SNAP_THRESHOLD_MS = 250;
const MAX_SNAPSHOT_BUFFER_SIZE = 8;

const JUMP_PAD_COMPRESSION_DECAY_MS = 280;
const JUMP_PAD_DEFAULT_COOLDOWN_MS = 650;
const JUMP_PAD_MATCH_MARGIN_X = 32;
const JUMP_PAD_MATCH_MARGIN_Y = 80;
const JUMP_PAD_PRUNE_GRACE_MS = 2000;

const INPUT_ACTIVE_MIN_INTERVAL_MS = 1000 / 60; // Strictly <= 60Hz even on 240Hz displays/mice
const INPUT_IDLE_HEARTBEAT_MS = 100; // 10Hz keepalive when unchanged
const PING_INTERVAL_MS = 3000;
const CONNECT_TIMEOUT_MS = 8000;

function defaultWsUrl(): string {
  const configured =
    typeof import.meta !== 'undefined' && import.meta.env
      ? import.meta.env.VITE_WS_URL
      : undefined;
  if (typeof configured === 'string' && configured.trim().length > 0) {
    return configured.trim();
  }
  if (typeof window === 'undefined') return 'ws://127.0.0.1:3210/ws';
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

function inputSignature(input: InputState): string {
  const safeAim = Number.isFinite(input.aimAngle) ? input.aimAngle : 0;
  const qx = input.aimX !== undefined && Number.isFinite(input.aimX) ? Math.round(input.aimX / 12) : '';
  const qy = input.aimY !== undefined && Number.isFinite(input.aimY) ? Math.round(input.aimY / 12) : '';
  return [
    input.left ? 1 : 0,
    input.right ? 1 : 0,
    input.up ? 1 : 0,
    input.down ? 1 : 0,
    input.jump ? 1 : 0,
    input.firePrimary ? 1 : 0,
    input.fireSecondary ? 1 : 0,
    input.shield ? 1 : 0,
    input.interact ? 1 : 0,
    Math.round(safeAim * 20),
    qx,
    qy,
  ].join('');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidSeat(value: unknown): value is OnlineSeat {
  return value === 'p1' || value === 'p2';
}

function isValidWinner(value: unknown): value is TeamSide | 'draw' {
  return value === 'player' || value === 'p2' || value === 'draw' || value === 'enemy' || value === 'boss';
}

function isValidRoomPayload(value: unknown): value is RoomStatePayload {
  if (!isRecord(value)) return false;
  if (typeof value.code !== 'string' || typeof value.arenaId !== 'string') return false;
  if (typeof value.status !== 'string' || !isValidSeat(value.hostSeat)) return false;
  if (!isRecord(value.players)) return false;
  return true;
}

function isValidMatchPayload(value: unknown): value is MatchStartPayload {
  if (!isRecord(value)) return false;
  if (typeof value.roomCode !== 'string' || typeof value.arenaId !== 'string') return false;
  if (!isRecord(value.p1Blueprint) || !isRecord(value.p2Blueprint)) return false;
  if (typeof value.seed !== 'number' || !Number.isFinite(value.seed)) return false;
  return true;
}

function isValidWireFrame(value: unknown): value is WireFramePayload {
  if (!isRecord(value)) return false;
  if (typeof value.tick !== 'number' || !Number.isFinite(value.tick)) return false;
  if (typeof value.timeMs !== 'number' || !Number.isFinite(value.timeMs)) return false;
  if (typeof value.phase !== 'string') return false;
  if (!Array.isArray(value.entities) || !Array.isArray(value.projectiles)) return false;
  if (!Array.isArray(value.hazards) || !Array.isArray(value.vfxEvents) || !Array.isArray(value.audioEvents)) {
    return false;
  }
  if (!isRecord(value.stats)) return false;
  return true;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export class OnlineClient {
  private readonly url: string;
  private readonly callbacks: OnlineClientCallbacks;

  private ws: WebSocket | null = null;
  private connectPromise: Promise<void> | null = null;
  private cancelPendingConnect: (() => void) | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private status: ConnectionStatus = 'disconnected';
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pingMs: number | null = null;

  private seat: OnlineSeat | null = null;
  private room: RoomStatePayload | null = null;
  private matchArenaId: PvpArenaId = 'iron_pit';
  private matchRuleMode: PvpRuleMode = 'classic';
  private p1Blueprint: VehicleBlueprint | null = null;
  private p2Blueprint: VehicleBlueprint | null = null;

  private snapshotBuffer: BufferedSnapshot[] = [];
  private lastTick: number | null = null;
  private lastPhase: GameSnapshot['phase'] | null = null;
  private lastCountdownValue: number | null = null;
  private lastArrivalMs: number | null = null;
  private jitterMs = 0;
  private timelineOffsetMs: number | null = null;
  private jumpPadTriggerTimes = new Map<string, number>();

  private inputSeq = 1;
  private hasSentInput = false;
  private lastInputSig = '';
  private lastInputSentAtMs = 0;
  private latchedJump = false;
  private latchedPrimary = false;
  private latchedSecondary = false;
  private latchedShield = false;
  private latchedInteract = false;

  constructor(callbacks: OnlineClientCallbacks = {}, url?: string) {
    this.callbacks = callbacks;
    this.url = url ?? defaultWsUrl();
  }

  getConnectionStatus(): ConnectionStatus {
    return this.status;
  }

  getSeat(): OnlineSeat | null {
    return this.seat;
  }

  getRoom(): RoomStatePayload | null {
    return this.room;
  }

  getPingMs(): number | null {
    return this.pingMs;
  }

  private setStatus(next: ConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.callbacks.onConnectionChange?.(next);
  }

  private clearPingTimer(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearConnectTimer(): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private clearSnapshots(): void {
    this.snapshotBuffer = [];
    this.lastTick = null;
    this.lastPhase = null;
    this.lastCountdownValue = null;
    this.lastArrivalMs = null;
    this.jitterMs = 0;
    this.timelineOffsetMs = null;
    this.jumpPadTriggerTimes.clear();
  }

  private recordJumpPadBoosts(vfxEvents: readonly VfxEvent[], serverTimeMs: number): void {
    const pads = getPvpArena(this.matchArenaId).jumpPads;
    if (!pads || pads.length === 0) return;

    if (this.jumpPadTriggerTimes.size > 0) {
      for (const [padId, triggeredAt] of this.jumpPadTriggerTimes.entries()) {
        const pad = pads.find((jp) => jp.id === padId);
        const maxKeepMs =
          Math.max(pad?.cooldownMs ?? JUMP_PAD_DEFAULT_COOLDOWN_MS, JUMP_PAD_COMPRESSION_DECAY_MS) +
          JUMP_PAD_PRUNE_GRACE_MS;
        if (serverTimeMs - triggeredAt > maxKeepMs) {
          this.jumpPadTriggerTimes.delete(padId);
        }
      }
    }

    for (const evt of vfxEvents) {
      if (evt.type !== 'boost') continue;
      if (!Number.isFinite(evt.x) || !Number.isFinite(evt.y)) continue;

      let matchedPadId: string | null = null;
      let bestDistSq = Infinity;
      for (const pad of pads) {
        if (evt.x < pad.x - JUMP_PAD_MATCH_MARGIN_X || evt.x > pad.x + pad.width + JUMP_PAD_MATCH_MARGIN_X) {
          continue;
        }
        const dy = Math.abs(evt.y - pad.y);
        if (dy > JUMP_PAD_MATCH_MARGIN_Y) continue;
        const dx = evt.x - (pad.x + pad.width * 0.5);
        const distSq = dx * dx + dy * dy;
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          matchedPadId = pad.id;
        }
      }
      if (matchedPadId) {
        this.jumpPadTriggerTimes.set(matchedPadId, serverTimeMs);
      }
    }
  }

  private withJumpPadCompression(snapshot: GameSnapshot, evalTimeMs: number): GameSnapshot {
    if (!snapshot.jumpPads || snapshot.jumpPads.length === 0 || this.jumpPadTriggerTimes.size === 0) {
      return snapshot;
    }

    let changed = false;
    const jumpPads = snapshot.jumpPads.map((pad) => {
      const triggeredAt = this.jumpPadTriggerTimes.get(pad.id);
      if (triggeredAt === undefined) return pad;
      const elapsedMs = evalTimeMs - triggeredAt;
      if (elapsedMs < 0) return pad;
      const cooldownMs = Math.max(1, pad.cooldownMs ?? JUMP_PAD_DEFAULT_COOLDOWN_MS);
      if (elapsedMs >= JUMP_PAD_COMPRESSION_DECAY_MS && elapsedMs >= cooldownMs) {
        return pad;
      }
      const compression = clampNumber(1 - elapsedMs / JUMP_PAD_COMPRESSION_DECAY_MS, 0, 1);
      const cooldownRatio = clampNumber(1 - elapsedMs / cooldownMs, 0, 1);
      if (compression === pad.compression && cooldownRatio === pad.cooldownRatio) {
        return pad;
      }
      changed = true;
      return {
        ...pad,
        compression,
        cooldownRatio,
      };
    });

    return changed ? { ...snapshot, jumpPads } : snapshot;
  }

  private startPingTimer(): void {
    this.clearPingTimer();
    const sendPing = () => {
      this.sendRaw({ type: 'ping', ts: Date.now() });
    };
    sendPing();
    this.pingTimer = setInterval(sendPing, PING_INTERVAL_MS);
  }

  cancelConnect(): void {
    if (!this.connectPromise) return;
    this.cancelPendingConnect?.();
  }

  connect(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve();
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.setStatus('connecting');
    this.connectPromise = new Promise<void>((resolve, reject) => {
      let ws: WebSocket;
      try {
        ws = new WebSocket(this.url);
      } catch (err) {
        this.connectPromise = null;
        this.setStatus('disconnected');
        this.callbacks.onError?.('CONNECT_FAILED', '无法连接联机服');
        reject(err instanceof Error ? err : new Error('WebSocket construction failed'));
        return;
      }

      this.ws = ws;
      let settled = false;
      let emittedConnectError = false;

      const emitConnectError = (code: string, message: string) => {
        if (emittedConnectError) return;
        emittedConnectError = true;
        this.callbacks.onError?.(code, message);
      };

      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        this.clearConnectTimer();
        this.clearPingTimer();
        this.connectPromise = null;
        this.cancelPendingConnect = null;
        if (this.ws === ws) this.ws = null;
        this.setStatus('disconnected');
        reject(err);
      };

      this.cancelPendingConnect = () => {
        if (settled) return;
        settled = true;
        this.clearConnectTimer();
        this.clearPingTimer();
        this.connectPromise = null;
        this.cancelPendingConnect = null;
        if (this.ws === ws) {
          // Detach before close so listeners ignore subsequent error/close events.
          this.ws = null;
        }
        try {
          ws.close();
        } catch {
          // ignore
        }
        this.setStatus('disconnected');
        reject(new Error('WebSocket connection cancelled'));
      };

      this.connectTimer = setTimeout(() => {
        if (settled || this.ws !== ws) return;
        emitConnectError('CONNECT_TIMEOUT', '连接联机服超时');
        this.ws = null;
        try {
          ws.close();
        } catch {
          // ignore
        }
        finishReject(new Error('WebSocket connection timed out'));
      }, CONNECT_TIMEOUT_MS);

      ws.addEventListener('open', () => {
        if (this.ws !== ws) return;
        if (settled) return;
        settled = true;
        this.clearConnectTimer();
        this.connectPromise = null;
        this.cancelPendingConnect = null;
        this.setStatus('connected');
        this.startPingTimer();
        resolve();
      });

      ws.addEventListener('message', (event) => {
        if (this.ws !== ws) return;
        if (typeof event.data !== 'string') return;
        this.handleServerMessage(event.data);
      });

      ws.addEventListener('error', () => {
        if (this.ws !== ws) return;
        if (!settled) {
          emitConnectError('CONNECT_FAILED', '无法连接联机服');
          finishReject(new Error('WebSocket connection failed'));
        }
      });

      ws.addEventListener('close', () => {
        if (this.ws !== ws) return;
        this.clearConnectTimer();
        this.clearPingTimer();
        this.ws = null;
        const hadRoom = Boolean(this.room);
        this.pingMs = null;
        this.clearSnapshots();
        this.resetInputTracking();
        this.setStatus('disconnected');
        if (!settled) {
          emitConnectError('CONNECT_FAILED', '无法连接联机服');
          finishReject(new Error('WebSocket closed before open'));
          return;
        }
        if (hadRoom) {
          this.room = null;
          this.seat = null;
          this.callbacks.onRoomState?.(null, null);
        }
      });
    });

    return this.connectPromise;
  }

  private sendRaw(msg: ClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  async createRoom(
    arenaId: PvpArenaId,
    blueprint: VehicleBlueprint,
    ruleMode?: PvpRuleMode,
    bestOf?: 1 | 3,
  ): Promise<void> {
    await this.connect();
    this.sendRaw({
      type: 'create_room',
      arenaId,
      blueprint,
      ...(ruleMode !== undefined ? { ruleMode } : {}),
      ...(bestOf !== undefined ? { bestOf } : {}),
    });
  }

  async joinRoom(code: string, blueprint: VehicleBlueprint): Promise<void> {
    const clean = normalizeRoomCode(code);
    if (clean.length !== ROOM_CODE_LENGTH) {
      this.callbacks.onError?.('INVALID_CODE', `请输入 ${ROOM_CODE_LENGTH} 位房间码`);
      return;
    }
    await this.connect();
    this.sendRaw({ type: 'join_room', code: clean, blueprint });
  }

  updateBlueprint(blueprint: VehicleBlueprint): void {
    this.sendRaw({ type: 'update_blueprint', blueprint });
  }

  setArena(arenaId: PvpArenaId): void {
    this.sendRaw({ type: 'set_arena', arenaId });
  }

  setRuleMode(ruleMode: PvpRuleMode): void {
    this.sendRaw({ type: 'set_rule_mode', ruleMode });
  }

  setBestOf(bestOf: 1 | 3): void {
    this.sendRaw({ type: 'set_best_of', bestOf });
  }

  setReady(ready: boolean): void {
    this.sendRaw({ type: 'set_ready', ready });
  }

  rematch(): void {
    this.sendRaw({ type: 'rematch' });
  }

  leaveRoom(): void {
    this.sendRaw({ type: 'leave_room' });
    this.room = null;
    this.seat = null;
    this.matchRuleMode = 'classic';
    this.clearSnapshots();
    this.resetInputTracking();
    this.callbacks.onRoomState?.(null, null);
  }

  resetInputTracking(): void {
    this.hasSentInput = false;
    this.lastInputSig = '';
    this.lastInputSentAtMs = 0;
    this.latchedJump = false;
    this.latchedPrimary = false;
    this.latchedSecondary = false;
    this.latchedShield = false;
    this.latchedInteract = false;
  }

  pushNeutralInput(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.seat) return;
    this.latchedJump = false;
    this.latchedPrimary = false;
    this.latchedSecondary = false;
    this.latchedShield = false;
    this.latchedInteract = false;
    const neutral = createNeutralInput();
    this.lastInputSig = inputSignature(neutral);
    this.lastInputSentAtMs = performance.now();
    this.hasSentInput = true;
    this.sendRaw({
      type: 'input',
      seq: this.inputSeq++,
      input: neutral,
    });
  }

  pushInput(input: InputState, nowMs: number): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.seat) return;

    const sig = inputSignature(input);
    const changed = !this.hasSentInput || sig !== this.lastInputSig;
    const elapsed = this.hasSentInput ? nowMs - this.lastInputSentAtMs : Infinity;

    if (!changed) {
      if (elapsed < INPUT_IDLE_HEARTBEAT_MS) return;
    } else if (elapsed < INPUT_ACTIVE_MIN_INTERVAL_MS) {
      // Preserve brief discrete taps until the next <= 60Hz send slot opens.
      if (input.jump) this.latchedJump = true;
      if (input.firePrimary) this.latchedPrimary = true;
      if (input.fireSecondary) this.latchedSecondary = true;
      if (input.shield) this.latchedShield = true;
      if (input.interact) this.latchedInteract = true;
      return;
    }

    const safeInput: InputState = {
      left: input.left,
      right: input.right,
      up: input.up,
      down: input.down,
      jump: input.jump || this.latchedJump,
      aimAngle: Number.isFinite(input.aimAngle) ? input.aimAngle : 0,
      ...(input.aimX !== undefined && Number.isFinite(input.aimX) ? { aimX: input.aimX } : {}),
      ...(input.aimY !== undefined && Number.isFinite(input.aimY) ? { aimY: input.aimY } : {}),
      firePrimary: input.firePrimary || this.latchedPrimary,
      fireSecondary: input.fireSecondary || this.latchedSecondary,
      shield: input.shield || this.latchedShield,
      interact: input.interact || this.latchedInteract,
      pause: false,
    };

    this.latchedJump = false;
    this.latchedPrimary = false;
    this.latchedSecondary = false;
    this.latchedShield = false;
    this.latchedInteract = false;

    this.hasSentInput = true;
    this.lastInputSig = sig;
    this.lastInputSentAtMs = nowMs;
    this.sendRaw({
      type: 'input',
      seq: this.inputSeq++,
      input: safeInput,
    });
  }

  getInterpolatedSnapshot(nowMs: number): GameSnapshot | null {
    const len = this.snapshotBuffer.length;
    if (len === 0) return null;
    const latest = this.snapshotBuffer[len - 1]!;
    if (len === 1) {
      return this.withJumpPadCompression(latest.snapshot, latest.serverTimeMs);
    }
    if (latest.snapshot.phase !== 'playing' && latest.snapshot.phase !== 'sudden_death') {
      return this.withJumpPadCompression(latest.snapshot, latest.serverTimeMs);
    }

    const targetDelayMs = clampNumber(
      BASE_JITTER_BUFFER_MS + this.jitterMs * 0.5,
      MIN_JITTER_BUFFER_MS,
      MAX_JITTER_BUFFER_MS,
    );
    const offset = this.timelineOffsetMs ?? latest.receivedAtMs - latest.serverTimeMs;
    const targetServerMs = nowMs - targetDelayMs - offset;

    const first = this.snapshotBuffer[0]!;
    if (targetServerMs <= first.serverTimeMs) {
      return this.withJumpPadCompression(first.snapshot, first.serverTimeMs);
    }

    for (let i = 1; i < len; i++) {
      const prev = this.snapshotBuffer[i - 1]!;
      const curr = this.snapshotBuffer[i]!;
      if (targetServerMs <= curr.serverTimeMs) {
        const dt = Math.max(1e-3, curr.serverTimeMs - prev.serverTimeMs);
        const alpha = (targetServerMs - prev.serverTimeMs) / dt;
        const clampedAlpha = clampNumber(alpha, 0, 1.15);
        const evalTimeMs = prev.snapshot.timeMs + (curr.snapshot.timeMs - prev.snapshot.timeMs) * clampedAlpha;
        return this.withJumpPadCompression(interpolateSnapshots(prev.snapshot, curr.snapshot, alpha), evalTimeMs);
      }
    }

    const prev = this.snapshotBuffer[len - 2]!;
    const dt = Math.max(1e-3, latest.serverTimeMs - prev.serverTimeMs);
    const alpha = 1 + (targetServerMs - latest.serverTimeMs) / dt;
    const clampedAlpha = clampNumber(alpha, 0, 1.15);
    const evalTimeMs = prev.snapshot.timeMs + (latest.snapshot.timeMs - prev.snapshot.timeMs) * clampedAlpha;
    return this.withJumpPadCompression(interpolateSnapshots(prev.snapshot, latest.snapshot, alpha), evalTimeMs);
  }

  getLatestSnapshot(): GameSnapshot | null {
    const len = this.snapshotBuffer.length;
    if (len === 0) return null;
    const latest = this.snapshotBuffer[len - 1]!;
    return this.withJumpPadCompression(latest.snapshot, latest.serverTimeMs);
  }

  dispose(): void {
    this.clearConnectTimer();
    this.clearPingTimer();
    this.cancelPendingConnect = null;
    const oldWs = this.ws;
    this.ws = null;
    if (oldWs) {
      try {
        oldWs.close();
      } catch {
        // ignore
      }
    }
    this.connectPromise = null;
    this.room = null;
    this.seat = null;
    this.pingMs = null;
    this.clearSnapshots();
    this.resetInputTracking();
    this.setStatus('disconnected');
  }

  private pushBufferedSnapshot(snapshot: GameSnapshot, tick: number, serverTimeMs: number): boolean {
    if (this.lastTick !== null && tick < this.lastTick) return false;
    if (
      this.lastTick === tick &&
      this.lastPhase === snapshot.phase &&
      this.lastCountdownValue === snapshot.countdownValue
    ) {
      return false;
    }

    // Reset timeline state cleanly on countdown -> playing transition so jitter buffer starts fresh.
    if (
      this.lastPhase === 'countdown' &&
      (snapshot.phase === 'playing' || snapshot.phase === 'sudden_death')
    ) {
      this.snapshotBuffer = [];
      this.lastArrivalMs = null;
      this.jitterMs = 0;
      this.timelineOffsetMs = null;
    }

    const receivedAtMs = performance.now();
    if (
      (snapshot.phase === 'playing' || snapshot.phase === 'sudden_death') &&
      this.lastArrivalMs !== null
    ) {
      const arrivalDelta = receivedAtMs - this.lastArrivalMs;
      if (arrivalDelta > 0 && arrivalDelta < MAX_JITTER_SAMPLE_MS) {
        const sampleJitter = Math.abs(arrivalDelta - FRAME_INTERVAL_MS);
        this.jitterMs = this.jitterMs * 0.8 + sampleJitter * 0.2;
      }
    }
    this.lastArrivalMs = receivedAtMs;
    this.lastTick = tick;
    this.lastPhase = snapshot.phase;
    this.lastCountdownValue = snapshot.countdownValue;

    const sampleOffset = receivedAtMs - serverTimeMs;
    if (
      this.timelineOffsetMs === null ||
      Math.abs(sampleOffset - this.timelineOffsetMs) > TIMELINE_SNAP_THRESHOLD_MS
    ) {
      this.timelineOffsetMs = sampleOffset;
    } else {
      this.timelineOffsetMs = this.timelineOffsetMs * 0.9 + sampleOffset * 0.1;
    }

    this.snapshotBuffer.push({
      snapshot,
      receivedAtMs,
      serverTimeMs,
      tick,
    });
    if (this.snapshotBuffer.length > MAX_SNAPSHOT_BUFFER_SIZE) {
      this.snapshotBuffer.splice(0, this.snapshotBuffer.length - MAX_SNAPSHOT_BUFFER_SIZE);
    }
    return true;
  }

  private handleServerMessage(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }

    if (!isRecord(parsed) || typeof parsed.type !== 'string') {
      return;
    }
    const msg = parsed as unknown as Partial<ServerMessage> & Record<string, unknown>;

    switch (msg.type) {
      case 'pong': {
        if (typeof msg.ts !== 'number' || !Number.isFinite(msg.ts)) return;
        const rtt = Math.max(0, Math.round(Date.now() - msg.ts));
        this.pingMs = rtt;
        this.callbacks.onPingUpdate?.(rtt);
        return;
      }
      case 'error':
        if (typeof msg.code !== 'string' || typeof msg.message !== 'string') return;
        this.callbacks.onError?.(msg.code, msg.message);
        return;
      case 'room_closed': {
        if (typeof msg.reason !== 'string' || typeof msg.message !== 'string') return;
        this.room = null;
        this.seat = null;
        this.matchRuleMode = 'classic';
        this.pingMs = null;
        this.clearSnapshots();
        this.resetInputTracking();
        // Clear lobby/room first so onRoomClosed notification is not overwritten by empty statusText.
        this.callbacks.onRoomState?.(null, null);
        this.callbacks.onRoomClosed?.(msg.reason, msg.message);
        return;
      }
      case 'room_joined':
        if (!isValidSeat(msg.seat) || !isValidRoomPayload(msg.room)) return;
        this.seat = msg.seat;
        this.room = msg.room;
        this.callbacks.onRoomState?.(msg.room, msg.seat);
        return;
      case 'room_state':
        if (!isValidRoomPayload(msg.room)) return;
        this.room = msg.room;
        this.callbacks.onRoomState?.(msg.room, this.seat);
        return;
      case 'match_start':
        if (!isValidMatchPayload(msg.match)) return;
        this.matchArenaId = msg.match.arenaId;
        this.matchRuleMode = msg.match.ruleMode ?? 'classic';
        this.p1Blueprint = msg.match.p1Blueprint;
        this.p2Blueprint = msg.match.p2Blueprint;
        this.clearSnapshots();
        this.resetInputTracking();
        if (this.seat) {
          this.callbacks.onMatchStart?.(msg.match, this.seat);
        }
        return;
      case 'frame': {
        if (!this.p1Blueprint || !this.p2Blueprint) return;
        if (!isValidWireFrame(msg.frame)) return;
        const { vfxEvents, audioEvents } = msg.frame;
        // Strip events from buffered snapshots so they are dispatched once via onFrameEvents only.
        const cleanFrame: WireFramePayload = {
          ...msg.frame,
          vfxEvents: [],
          audioEvents: [],
        };
        const snap = buildSnapshotFromWire(
          this.matchArenaId,
          this.p1Blueprint,
          this.p2Blueprint,
          cleanFrame,
          this.matchRuleMode,
        );
        const accepted = this.pushBufferedSnapshot(snap, msg.frame.tick, msg.frame.timeMs);
        if (!accepted) return;
        this.recordJumpPadBoosts(vfxEvents, msg.frame.timeMs);
        if (vfxEvents.length > 0 || audioEvents.length > 0) {
          this.callbacks.onFrameEvents?.(vfxEvents, audioEvents);
        }
        return;
      }
      case 'match_end': {
        if (!this.p1Blueprint || !this.p2Blueprint) return;
        if (!isValidWireFrame(msg.frame) || !isValidWinner(msg.winner)) return;
        const cleanFrame: WireFramePayload = {
          ...msg.frame,
          vfxEvents: [],
          audioEvents: [],
        };
        const snap = buildSnapshotFromWire(
          this.matchArenaId,
          this.p1Blueprint,
          this.p2Blueprint,
          cleanFrame,
          this.matchRuleMode,
        );
        this.snapshotBuffer = [
          {
            snapshot: snap,
            receivedAtMs: performance.now(),
            serverTimeMs: msg.frame.timeMs,
            tick: msg.frame.tick,
          },
        ];
        this.lastTick = msg.frame.tick;
        this.lastPhase = snap.phase;
        this.lastCountdownValue = snap.countdownValue;
        const endReason = (
          typeof msg.endReason === 'string' || msg.endReason === null
            ? msg.endReason
            : msg.frame.endReason
        ) as MatchEndReason;
        this.callbacks.onMatchEnd?.(snap, msg.winner, endReason);
        return;
      }
    }
  }
}
