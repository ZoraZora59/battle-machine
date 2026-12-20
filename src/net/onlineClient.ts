import {
  buildSnapshotFromWire,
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
  type RoomStatePayload,
  type ServerMessage,
  type TeamSide,
  type VehicleBlueprint,
  type VfxEvent,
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
  onError?: (code: string, message: string) => void;
  onPingUpdate?: (pingMs: number) => void;
}

const FRAME_INTERVAL_MS = 1000 / 30;
const INPUT_MIN_INTERVAL_MS = 33;
const PING_INTERVAL_MS = 3000;

function defaultWsUrl(): string {
  if (typeof window === 'undefined') return 'ws://127.0.0.1:3210/ws';
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

function inputSignature(input: InputState): string {
  return [
    input.left ? 1 : 0,
    input.right ? 1 : 0,
    input.up ? 1 : 0,
    input.down ? 1 : 0,
    input.jump ? 1 : 0,
    input.firePrimary ? 1 : 0,
    input.fireSecondary ? 1 : 0,
    input.shield ? 1 : 0,
    Math.round(input.aimAngle * 20),
  ].join('');
}

export class OnlineClient {
  private readonly url: string;
  private readonly callbacks: OnlineClientCallbacks;

  private ws: WebSocket | null = null;
  private connectPromise: Promise<void> | null = null;
  private status: ConnectionStatus = 'disconnected';
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pingMs: number | null = null;

  private seat: OnlineSeat | null = null;
  private room: RoomStatePayload | null = null;
  private matchArenaId: PvpArenaId = 'iron_pit';
  private p1Blueprint: VehicleBlueprint | null = null;
  private p2Blueprint: VehicleBlueprint | null = null;

  private prevSnap: GameSnapshot | null = null;
  private currSnap: GameSnapshot | null = null;
  private lastFrameAtMs = 0;

  private inputSeq = 1;
  private lastInputSig = '';
  private lastInputSentAtMs = 0;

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

  private startPingTimer(): void {
    this.clearPingTimer();
    const sendPing = () => {
      this.sendRaw({ type: 'ping', ts: Date.now() });
    };
    sendPing();
    this.pingTimer = setInterval(sendPing, PING_INTERVAL_MS);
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
      const ws = new WebSocket(this.url);
      this.ws = ws;
      let settled = false;

      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        this.connectPromise = null;
        this.clearPingTimer();
        if (this.ws === ws) this.ws = null;
        this.setStatus('disconnected');
        reject(err);
      };

      ws.addEventListener('open', () => {
        if (this.ws !== ws) return;
        settled = true;
        this.connectPromise = null;
        this.setStatus('connected');
        this.startPingTimer();
        resolve();
      });

      ws.addEventListener('message', (event) => {
        if (typeof event.data !== 'string') return;
        this.handleServerMessage(event.data);
      });

      ws.addEventListener('error', () => {
        if (!settled) {
          this.callbacks.onError?.('CONNECT_FAILED', '无法连接联机服');
          finishReject(new Error('WebSocket connection failed'));
        }
      });

      ws.addEventListener('close', () => {
        this.clearPingTimer();
        if (this.ws === ws) {
          this.ws = null;
        }
        const hadRoom = Boolean(this.room);
        this.pingMs = null;
        this.setStatus('disconnected');
        if (!settled) {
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

  async createRoom(arenaId: PvpArenaId, blueprint: VehicleBlueprint): Promise<void> {
    await this.connect();
    this.sendRaw({ type: 'create_room', arenaId, blueprint });
  }

  async joinRoom(code: string, blueprint: VehicleBlueprint): Promise<void> {
    const clean = normalizeRoomCode(code);
    if (clean.length !== 4) {
      this.callbacks.onError?.('INVALID_CODE', '请输入 4 位房间码');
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
    this.prevSnap = null;
    this.currSnap = null;
    this.lastInputSig = '';
    this.callbacks.onRoomState?.(null, null);
  }

  resetInputTracking(): void {
    this.lastInputSig = '';
    this.lastInputSentAtMs = 0;
  }

  pushInput(input: InputState, nowMs: number): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.seat) return;
    const sig = inputSignature(input);
    const changed = sig !== this.lastInputSig;
    if (!changed && nowMs - this.lastInputSentAtMs < INPUT_MIN_INTERVAL_MS) return;

    // Also allow immediate discrete presses even inside min interval.
    this.lastInputSig = sig;
    this.lastInputSentAtMs = nowMs;
    this.sendRaw({
      type: 'input',
      seq: this.inputSeq++,
      input: {
        left: input.left,
        right: input.right,
        up: input.up,
        down: input.down,
        jump: input.jump,
        aimAngle: input.aimAngle,
        firePrimary: input.firePrimary,
        fireSecondary: input.fireSecondary,
        shield: input.shield,
        interact: input.interact,
        pause: false,
      },
    });
  }

  getInterpolatedSnapshot(nowMs: number): GameSnapshot | null {
    if (!this.currSnap) return null;
    if (!this.prevSnap) return this.currSnap;
    if (this.currSnap.phase !== 'playing' && this.currSnap.phase !== 'sudden_death') {
      return this.currSnap;
    }
    const elapsed = Math.max(0, nowMs - this.lastFrameAtMs);
    const alpha = elapsed / FRAME_INTERVAL_MS;
    return interpolateSnapshots(this.prevSnap, this.currSnap, alpha);
  }

  getLatestSnapshot(): GameSnapshot | null {
    return this.currSnap;
  }

  dispose(): void {
    this.clearPingTimer();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.connectPromise = null;
    this.room = null;
    this.seat = null;
    this.prevSnap = null;
    this.currSnap = null;
    this.setStatus('disconnected');
  }

  private handleServerMessage(raw: string): void {
    let msg: ServerMessage;
    try {
      msg = JSON.parse(raw) as ServerMessage;
    } catch {
      return;
    }

    switch (msg.type) {
      case 'pong': {
        const rtt = Math.max(0, Math.round(Date.now() - msg.ts));
        this.pingMs = rtt;
        this.callbacks.onPingUpdate?.(rtt);
        return;
      }
      case 'error':
        this.callbacks.onError?.(msg.code, msg.message);
        return;
      case 'room_joined':
        this.seat = msg.seat;
        this.room = msg.room;
        this.callbacks.onRoomState?.(msg.room, msg.seat);
        return;
      case 'room_state':
        this.room = msg.room;
        this.callbacks.onRoomState?.(msg.room, this.seat);
        return;
      case 'match_start':
        this.matchArenaId = msg.match.arenaId;
        this.p1Blueprint = msg.match.p1Blueprint;
        this.p2Blueprint = msg.match.p2Blueprint;
        this.prevSnap = null;
        this.currSnap = null;
        this.lastFrameAtMs = performance.now();
        this.resetInputTracking();
        if (this.seat) {
          this.callbacks.onMatchStart?.(msg.match, this.seat);
        }
        return;
      case 'frame': {
        if (!this.p1Blueprint || !this.p2Blueprint) return;
        const snap = buildSnapshotFromWire(
          this.matchArenaId,
          this.p1Blueprint,
          this.p2Blueprint,
          msg.frame,
        );
        this.prevSnap = this.currSnap;
        this.currSnap = snap;
        this.lastFrameAtMs = performance.now();
        if (msg.frame.vfxEvents.length > 0 || msg.frame.audioEvents.length > 0) {
          this.callbacks.onFrameEvents?.(msg.frame.vfxEvents, msg.frame.audioEvents);
        }
        return;
      }
      case 'match_end': {
        if (!this.p1Blueprint || !this.p2Blueprint) return;
        const snap = buildSnapshotFromWire(
          this.matchArenaId,
          this.p1Blueprint,
          this.p2Blueprint,
          msg.frame,
        );
        this.prevSnap = snap;
        this.currSnap = snap;
        this.lastFrameAtMs = performance.now();
        this.callbacks.onMatchEnd?.(snap, msg.winner, msg.endReason);
        return;
      }
    }
  }
}
