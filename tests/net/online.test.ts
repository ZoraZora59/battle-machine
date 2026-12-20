import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createBattleServer, type BattleServerHandle } from '../../server/index';
import { RoomManager, type ClientSocketLike } from '../../server/roomManager';
import { OnlineClient } from '../../src/net/onlineClient';
import { createGameSession } from '../../src/engine/gameLoop';
import {
  PRESET_BLUEPRINTS,
  PVP_UPGRADE_POINT_BUDGET,
  ROOM_CODE_LENGTH,
  buildSnapshotFromWire,
  cloneBlueprint,
  createNeutralInput,
  evaluatePlatforms,
  getPvpArena,
  interpolateSnapshots,
  normalizeRoomCode,
  sanitizeBlueprint,
  sanitizeInput,
  sumUpgradePoints,
  toWireFrame,
  type ClientMessage,
  type GameSnapshot,
  type ServerMessage,
  type WireFramePayload,
} from '../../src/shared/index';

class MockSocket implements ClientSocketLike {
  readyState = 1;
  messages: ServerMessage[] = [];
  closed = false;

  send(data: string): void {
    this.messages.push(JSON.parse(data) as ServerMessage);
  }

  close(): void {
    this.readyState = 3;
    this.closed = true;
  }

  last<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i]!;
      if (m.type === type) return m as Extract<ServerMessage, { type: T }>;
    }
    return undefined;
  }

  all<T extends ServerMessage['type']>(type: T): Array<Extract<ServerMessage, { type: T }>> {
    return this.messages.filter((m): m is Extract<ServerMessage, { type: T }> => m.type === type);
  }
}

class FakeBrowserWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeBrowserWebSocket[] = [];

  readonly url: string;
  readyState = FakeBrowserWebSocket.CONNECTING;
  sent: ClientMessage[] = [];
  closed = false;
  private listeners = new Map<string, Set<(evt: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeBrowserWebSocket.instances.push(this);
  }

  addEventListener(type: string, cb: (evt: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(cb);
  }

  removeEventListener(type: string, cb: (evt: unknown) => void): void {
    this.listeners.get(type)?.delete(cb);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as ClientMessage);
  }

  close(): void {
    this.closed = true;
    this.readyState = FakeBrowserWebSocket.CLOSED;
  }

  emitOpen(): void {
    this.readyState = FakeBrowserWebSocket.OPEN;
    this.emit('open', {});
  }

  emitMessage(payload: unknown): void {
    const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
    this.emit('message', { data });
  }

  emitError(): void {
    this.emit('error', {});
  }

  emitClose(): void {
    this.readyState = FakeBrowserWebSocket.CLOSED;
    this.emit('close', {});
  }

  private emit(type: string, evt: unknown): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const cb of [...set]) cb(evt);
  }
}

function sendMsg(manager: RoomManager, sock: MockSocket, msg: ClientMessage): void {
  manager.handleMessage(sock, JSON.stringify(msg));
}

function makeTestRoom(code = 'ABCD', status: 'lobby' | 'countdown' | 'playing' | 'finished' = 'lobby') {
  return {
    code,
    arenaId: 'iron_pit' as const,
    status,
    hostSeat: 'p1' as const,
    players: {
      p1: { seat: 'p1' as const, ready: false, connected: true, blueprint: PRESET_BLUEPRINTS[0]! },
      p2: { seat: 'p2' as const, ready: false, connected: true, blueprint: PRESET_BLUEPRINTS[1]! },
    },
    rematchReadySeats: [],
    seatPingMs: { p1: 12, p2: 18 },
    opponentLeft: false,
    bestOf: 1 as const,
  };
}

function makeWireFrame(
  tick: number,
  timeMs: number,
  overrides: Partial<WireFramePayload> = {},
  arenaId: 'iron_pit' | 'gear_furnace' | 'mech_dock' = 'iron_pit',
): WireFramePayload {
  const bp1 = cloneBlueprint(PRESET_BLUEPRINTS[0]!);
  const bp2 = cloneBlueprint(PRESET_BLUEPRINTS[1]!);
  const session = createGameSession();
  const base = session.start({
    mode: 'pvp',
    pvpArenaId: arenaId,
    pvpOpponentType: 'local2p',
    playerBlueprint: bp1,
    opponentBlueprint: bp2,
    skipCountdown: true,
    seed: 7,
  });
  const wf = toWireFrame(base, [], []);
  return {
    ...wf,
    tick,
    timeMs,
    phase: 'playing',
    ...overrides,
  };
}

function waitForMessage<T extends ServerMessage['type']>(
  ws: WebSocket,
  predicate: (msg: ServerMessage) => msg is Extract<ServerMessage, { type: T }>,
  timeoutMs = 5000,
): Promise<Extract<ServerMessage, { type: T }>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error(`Timed out waiting for WebSocket message (${timeoutMs}ms)`));
    }, timeoutMs);

    const onMsg = (raw: WebSocket.RawData) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(raw.toString('utf8')) as ServerMessage;
      } catch {
        return;
      }
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(msg);
      }
    };

    ws.on('message', onMsg);
  });
}

function openWs(port: number, headers?: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function wsSend(ws: WebSocket, msg: ClientMessage): void {
  ws.send(JSON.stringify(msg));
}

let activeServer: BattleServerHandle | null = null;

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeBrowserWebSocket.instances = [];
  if (activeServer) {
    await activeServer.close();
    activeServer = null;
  }
});

describe('online protocol sanitization & interpolation', () => {
  it('normalizes room codes and sanitizes malformed blueprints/inputs safely (incl. 1e308 DoS)', () => {
    expect(normalizeRoomCode(' ab-9k!2 ')).toBe('AB9K');
    expect(ROOM_CODE_LENGTH).toBe(4);

    const badBp = sanitizeBlueprint({
      name: 'X'.repeat(50),
      hullId: 'hacked_hull',
      chassisId: 'bad',
      primaryId: 'primary_railgun',
      emblem: {
        mode: 'invalid',
        shape: 'circle',
        icon: 'hacked_icon',
        bgColor: 'javascript:alert(1)',
        fgColor: '#ffee22',
        code: 'ABCDEF',
        pixelGrid: ['#00ff00', 'not-a-color', '#112233'],
      },
    });
    expect(badBp.name.length).toBe(18);
    expect(badBp.hullId).toBe(PRESET_BLUEPRINTS[0]!.hullId);
    expect(badBp.primaryId).toBe('primary_railgun');
    expect(badBp.emblem.shape).toBe('circle');
    expect(badBp.emblem.bgColor).toMatch(/^#[0-9a-f]{6}$/);
    expect(badBp.emblem.fgColor).toBe('#ffee22');
    expect(badBp.emblem.code).toBe('ABCD');
    expect(badBp.emblem.pixelGrid.length).toBe(256);
    expect(badBp.emblem.pixelGrid[0]).toBe('#00ff00');
    expect(badBp.emblem.pixelGrid[1]).toBe('');
    expect(badBp.emblem.pixelGrid[2]).toBe('#112233');

    const start = performance.now();
    const dosIn = sanitizeInput({ aimAngle: 1e308 });
    expect(performance.now() - start).toBeLessThan(20);
    expect(dosIn.aimAngle).toBe(0);

    const cleanIn = sanitizeInput({
      left: 1,
      right: 0,
      jump: 'yes',
      aimAngle: Math.PI * 3.5,
      pause: true,
    });
    expect(cleanIn.left).toBe(true);
    expect(cleanIn.right).toBe(false);
    expect(cleanIn.jump).toBe(true);
    expect(cleanIn.pause).toBe(false);
    expect(cleanIn.aimAngle).toBeCloseTo(-Math.PI / 2, 5);
  });

  it('rebuilds snapshot from wire frame and interpolates entity/projectile angles & trails', () => {
    const bp1 = cloneBlueprint(PRESET_BLUEPRINTS[0]!);
    const bp2 = cloneBlueprint(PRESET_BLUEPRINTS[1]!);
    const session = createGameSession();
    const s1 = session.start({
      mode: 'pvp',
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      playerBlueprint: bp1,
      opponentBlueprint: bp2,
      skipCountdown: true,
      seed: 42,
    });
    const wf1 = toWireFrame(s1, [], []);
    const reconstructed1: GameSnapshot = buildSnapshotFromWire('iron_pit', bp1, bp2, wf1);

    const startEntity = reconstructed1.entities[0]!;
    const frameA: GameSnapshot = {
      ...reconstructed1,
      entities: [
        { ...startEntity, x: 200, tiltAngle: Math.PI - 0.1, aimAngle: Math.PI - 0.2 },
        reconstructed1.entities[1]!,
      ],
      projectiles: [
        {
          id: 'p1',
          ownerId: 'p1',
          team: 'player',
          kind: 'shell',
          x: 100,
          y: 300,
          vx: 600,
          vy: 0,
          radius: 8,
          angle: Math.PI - 0.1,
          damage: 20,
          blastRadius: 40,
          color: '#ffaa00',
          ageMs: 50,
          maxLifeMs: 2000,
          piercing: false,
          gravityScale: 0.2,
          trail: [{ x: 80, y: 300 }],
        },
      ],
    };
    const frameB: GameSnapshot = {
      ...frameA,
      entities: [
        { ...startEntity, x: 220, tiltAngle: -Math.PI + 0.1, aimAngle: -Math.PI + 0.2 },
        reconstructed1.entities[1]!,
      ],
      projectiles: [
        {
          ...frameA.projectiles[0]!,
          x: 140,
          angle: -Math.PI + 0.1,
          trail: [
            { x: 100, y: 300 },
            { x: 140, y: 300 },
          ],
        },
      ],
    };

    const mid = interpolateSnapshots(frameA, frameB, 0.5);
    expect(mid.entities[0]!.x).toBeCloseTo(210, 4);
    expect(Math.abs(mid.entities[0]!.tiltAngle)).toBeCloseTo(Math.PI, 4);
    expect(Math.abs(mid.entities[0]!.aimAngle)).toBeCloseTo(Math.PI, 4);
    expect(mid.projectiles[0]!.x).toBeCloseTo(120, 4);
    expect(Math.abs(mid.projectiles[0]!.angle)).toBeCloseTo(Math.PI, 4);
    // Trail must never extend ahead of interpolated projectile head (x=120).
    expect(mid.projectiles[0]!.trail!.every((pt) => pt.x <= 120.5)).toBe(true);
  });
});

describe('OnlineClient hardening', () => {
  it('isolates stale sockets, enforces 8s connect timeout, close-before-open error, and cancelConnect', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeBrowserWebSocket);

    const errors: Array<{ code: string; message: string }> = [];
    const statuses: string[] = [];
    const client = new OnlineClient(
      {
        onError: (code, message) => errors.push({ code, message }),
        onConnectionChange: (s) => statuses.push(s),
      },
      'ws://example.test/ws',
    );

    // 1. Timeout after 8000ms
    const timeoutP = client.connect();
    const ws1 = FakeBrowserWebSocket.instances[0]!;
    vi.advanceTimersByTime(8000);
    await expect(timeoutP).rejects.toThrow(/timed out/i);
    expect(errors.at(-1)?.code).toBe('CONNECT_TIMEOUT');
    expect(ws1.closed).toBe(true);

    // Stale events from ws1 must be completely ignored.
    const errCountBefore = errors.length;
    ws1.emitError();
    ws1.emitClose();
    ws1.emitMessage({ type: 'error', code: 'STALE', message: 'should ignore' });
    expect(errors.length).toBe(errCountBefore);

    // 2. cancelConnect suppresses CONNECT_FAILED error
    const cancelP = client.connect();
    const ws2 = FakeBrowserWebSocket.instances[1]!;
    client.cancelConnect();
    await expect(cancelP).rejects.toThrow(/cancelled/i);
    ws2.emitError();
    ws2.emitClose();
    expect(errors.length).toBe(errCountBefore);
    expect(client.getConnectionStatus()).toBe('disconnected');

    // 3. Close before open reports CONNECT_FAILED exactly once
    const closeP = client.connect();
    const ws3 = FakeBrowserWebSocket.instances[2]!;
    ws3.emitClose();
    await expect(closeP).rejects.toThrow(/closed before open/i);
    expect(errors.at(-1)?.code).toBe('CONNECT_FAILED');
    expect(errors.length).toBe(errCountBefore + 1);
    expect(statuses.at(-1)).toBe('disconnected');

    client.dispose();
  });

  it('caps input sends to <= 60Hz, throttles idle keepalive to 10Hz, and supports pushNeutralInput', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeBrowserWebSocket);

    const client = new OnlineClient({}, 'ws://example.test/ws');
    const p = client.connect();
    const ws = FakeBrowserWebSocket.instances[0]!;
    ws.emitOpen();
    await p;
    ws.emitMessage({ type: 'room_joined', seat: 'p1', room: makeTestRoom() });
    ws.sent = [];

    // 240Hz varying aim angle over 1000ms (every 4ms) must emit <= 60 packets.
    for (let t = 0; t < 1000; t += 4) {
      vi.setSystemTime(t);
      client.pushInput({ ...createNeutralInput(), aimAngle: t * 0.01 }, t);
    }
    const activeInputs = ws.sent.filter((m) => m.type === 'input');
    expect(activeInputs.length).toBeLessThanOrEqual(60);
    expect(activeInputs.length).toBeGreaterThanOrEqual(45);

    // Idle unchanged input over 1000ms drops to ~10Hz heartbeat.
    ws.sent = [];
    const held = { ...createNeutralInput(), right: true, aimAngle: 0.5 };
    for (let t = 1000; t < 2000; t += 16) {
      vi.setSystemTime(t);
      client.pushInput(held, t);
    }
    const idleInputs = ws.sent.filter((m) => m.type === 'input');
    expect(idleInputs.length).toBeLessThanOrEqual(11);
    expect(idleInputs.length).toBeGreaterThanOrEqual(9);

    // pushNeutralInput bypasses throttle immediately with all-false input.
    ws.sent = [];
    client.pushNeutralInput();
    expect(ws.sent.length).toBe(1);
    const neutralMsg = ws.sent[0]!;
    expect(neutralMsg.type).toBe('input');
    if (neutralMsg.type === 'input') {
      expect(neutralMsg.input.right).toBe(false);
      expect(neutralMsg.input.jump).toBe(false);
      expect(neutralMsg.input.firePrimary).toBe(false);
      expect(neutralMsg.input.shield).toBe(false);
      expect(neutralMsg.input.aimAngle).toBe(0);
    }

    client.dispose();
  });

  it('uses a 3-frame jitter buffer, strips duplicated vfxEvents, validates JSON, and handles room_closed', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    vi.stubGlobal('WebSocket', FakeBrowserWebSocket);

    const callOrder: string[] = [];
    const dispatchedVfx: number[] = [];
    const pings: Array<number | null> = [];
    let closedInfo: { reason: string; message: string } | null = null;

    const client = new OnlineClient(
      {
        onRoomState: (room) => callOrder.push(room ? 'room_state:open' : 'room_state:null'),
        onRoomClosed: (reason, message) => {
          callOrder.push(`room_closed:${reason}`);
          closedInfo = { reason, message };
        },
        onFrameEvents: (vfx) => dispatchedVfx.push(...vfx.map((e) => e.id)),
        onPingUpdate: (ms) => pings.push(ms),
      },
      'ws://example.test/ws',
    );

    const connectP = client.connect();
    const ws = FakeBrowserWebSocket.instances[0]!;
    ws.emitOpen();
    await connectP;

    // Malformed payloads must be silently ignored without throwing.
    expect(() => {
      ws.emitMessage('{not-json');
      ws.emitMessage('null');
      ws.emitMessage('[]');
      ws.emitMessage({ type: 'frame', frame: { bad: true } });
      ws.emitMessage({ type: 'pong', ts: 'NaN' });
      ws.emitMessage({ type: 'room_joined', seat: 'p9', room: {} });
    }).not.toThrow();

    // Join + match start
    ws.emitMessage({ type: 'room_joined', seat: 'p1', room: makeTestRoom() });
    ws.emitMessage({ type: 'pong', ts: Date.now() - 25 });
    expect(pings).toEqual([25]);

    ws.emitMessage({
      type: 'match_start',
      match: {
        roomCode: 'ABCD',
        arenaId: 'iron_pit',
        p1Blueprint: PRESET_BLUEPRINTS[0]!,
        p2Blueprint: PRESET_BLUEPRINTS[1]!,
        seed: 9,
      },
    });

    // Countdown frames (all tick=0) must NOT be dropped.
    ws.emitMessage({ type: 'frame', frame: makeWireFrame(0, 0, { phase: 'countdown', countdownValue: 3 }) });
    ws.emitMessage({ type: 'frame', frame: makeWireFrame(0, 0, { phase: 'countdown', countdownValue: 2 }) });
    expect(client.getLatestSnapshot()?.countdownValue).toBe(2);

    // 3 playing frames arriving at perfNow = 100, 133, 140 (server timeMs 0, 33.33, 66.67)
    const f1 = makeWireFrame(2, 0, {
      vfxEvents: [{ id: 101, type: 'explosion', x: 500, y: 500 }],
    });
    f1.entities[0] = { ...f1.entities[0]!, x: 100, tiltAngle: Math.PI - 0.1 };
    const f2 = makeWireFrame(4, 33.33);
    f2.entities[0] = { ...f2.entities[0]!, x: 200, tiltAngle: -Math.PI + 0.1 };
    const f3 = makeWireFrame(6, 66.67);
    f3.entities[0] = { ...f3.entities[0]!, x: 300, tiltAngle: -Math.PI + 0.3 };

    const tBase = performance.now();
    vi.advanceTimersByTime(100);
    ws.emitMessage({ type: 'frame', frame: f1 });
    vi.advanceTimersByTime(33);
    ws.emitMessage({ type: 'frame', frame: f2 });
    // Simulate slight burst arrival for f3 (only 7ms after f2)
    vi.advanceTimersByTime(7);
    ws.emitMessage({ type: 'frame', frame: f3 });

    // vfxEvents dispatched once via callback, NOT duplicated in buffered snapshot.
    expect(dispatchedVfx).toEqual([101]);
    expect(client.getLatestSnapshot()?.vfxEvents).toEqual([]);

    // Sample buffered playback (~45ms behind): falls smoothly between f1 and f2, never snapping to f3.
    const interpEarly = client.getInterpolatedSnapshot(tBase + 162);
    expect(interpEarly).not.toBeNull();
    expect(interpEarly!.entities[0]!.x).toBeGreaterThan(100);
    expect(interpEarly!.entities[0]!.x).toBeLessThan(200);
    expect(Math.abs(interpEarly!.entities[0]!.tiltAngle)).toBeGreaterThan(Math.PI - 0.2);

    // Sample later playback (~33ms later): falls smoothly between f2 and f3.
    const interpLate = client.getInterpolatedSnapshot(tBase + 195);
    expect(interpLate).not.toBeNull();
    expect(interpLate!.entities[0]!.x).toBeGreaterThan(200);
    expect(interpLate!.entities[0]!.x).toBeLessThan(300);

    // Reject invalid room code length before connecting.
    await client.joinRoom('AB', PRESET_BLUEPRINTS[0]!);

    // room_closed must clear room/snapshots/ping and invoke onRoomState(null, null) BEFORE onRoomClosed.
    callOrder.length = 0;
    ws.emitMessage({ type: 'room_closed', reason: 'IDLE_TIMEOUT', message: '房间已关闭' });
    expect(callOrder).toEqual(['room_state:null', 'room_closed:IDLE_TIMEOUT']);
    expect(closedInfo).toEqual({ reason: 'IDLE_TIMEOUT', message: '房间已关闭' });
    expect(client.getRoom()).toBeNull();
    expect(client.getSeat()).toBeNull();
    expect(client.getPingMs()).toBeNull();
    expect(client.getLatestSnapshot()).toBeNull();

    // Also test disconnect clears snapshots & resets ping.
    ws.emitMessage({ type: 'room_joined', seat: 'p1', room: makeTestRoom() });
    ws.emitMessage({ type: 'pong', ts: Date.now() - 10 });
    ws.emitMessage({ type: 'frame', frame: makeWireFrame(8, 100) });
    ws.emitClose();
    expect(client.getLatestSnapshot()).toBeNull();
    expect(client.getPingMs()).toBeNull();
    expect(client.getRoom()).toBeNull();

    client.dispose();
  });

  it('interpolates moving platforms smoothly across jitter buffer and drives local jumpPad compression from boost VFX without duplicates', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    vi.stubGlobal('WebSocket', FakeBrowserWebSocket);

    const dispatchedVfx: Array<{ id: number; type: string }> = [];
    const client = new OnlineClient(
      {
        onFrameEvents: (vfx) => dispatchedVfx.push(...vfx.map((e) => ({ id: e.id, type: e.type }))),
      },
      'ws://example.test/ws',
    );

    const p = client.connect();
    const ws = FakeBrowserWebSocket.instances[0]!;
    ws.emitOpen();
    await p;

    // 1. gear_furnace: verify 3-frame jitter buffer matches evaluatePlatforms with zero tearing.
    ws.emitMessage({
      type: 'match_start',
      match: {
        roomCode: 'GF01',
        arenaId: 'gear_furnace',
        p1Blueprint: PRESET_BLUEPRINTS[0]!,
        p2Blueprint: PRESET_BLUEPRINTS[1]!,
        seed: 11,
      },
    });
    const gfArena = getPvpArena('gear_furnace');
    const gfBaseTime = performance.now();
    const gf1 = makeWireFrame(2, 0, {}, 'gear_furnace');
    const gf2 = makeWireFrame(4, 33.33, {}, 'gear_furnace');
    const gf3 = makeWireFrame(6, 66.67, {}, 'gear_furnace');
    vi.advanceTimersByTime(100);
    ws.emitMessage({ type: 'frame', frame: gf1 });
    vi.advanceTimersByTime(33);
    ws.emitMessage({ type: 'frame', frame: gf2 });
    vi.advanceTimersByTime(34);
    ws.emitMessage({ type: 'frame', frame: gf3 });

    const gfInterp = client.getInterpolatedSnapshot(gfBaseTime + 165);
    expect(gfInterp).not.toBeNull();
    const gfBridge = gfInterp!.platforms.find((plat) => plat.id === 'pvp_furnace_bridge_c')!;
    const gfMidExpected = evaluatePlatforms(gfArena.platforms, 20).find(
      (plat) => plat.id === 'pvp_furnace_bridge_c',
    )!;
    // Platform must lie smoothly between t=0 and t=66.67 with matching positive velocity.
    expect(gfBridge.x).toBeGreaterThan(520);
    expect(gfBridge.x).toBeLessThan(evaluatePlatforms(gfArena.platforms, 66.67).find((plat) => plat.id === 'pvp_furnace_bridge_c')!.x);
    expect(gfBridge.vx).toBeGreaterThan(150);
    expect(Math.abs(gfBridge.x - gfMidExpected.x)).toBeLessThan(1.5);

    // 2. mech_dock: boost VFX drives local compression decay and duplicate ticks never double-fire VFX.
    ws.emitMessage({
      type: 'match_start',
      match: {
        roomCode: 'MD01',
        arenaId: 'mech_dock',
        p1Blueprint: PRESET_BLUEPRINTS[0]!,
        p2Blueprint: PRESET_BLUEPRINTS[1]!,
        seed: 22,
      },
    });
    const boostEvent = { id: 701, type: 'boost' as const, x: 528, y: 604 };
    const md1 = makeWireFrame(2, 100, { vfxEvents: [boostEvent] }, 'mech_dock');
    vi.advanceTimersByTime(100);
    ws.emitMessage({ type: 'frame', frame: md1 });
    // Duplicate tick and stale tick must NOT dispatch boost VFX a second time.
    ws.emitMessage({ type: 'frame', frame: md1 });
    ws.emitMessage({ type: 'frame', frame: makeWireFrame(1, 80, { vfxEvents: [{ id: 700, type: 'boost', x: 528, y: 604 }] }, 'mech_dock') });

    expect(dispatchedVfx).toEqual([{ id: 701, type: 'boost' }]);
    const latestAtBoost = client.getLatestSnapshot()!;
    expect(latestAtBoost.vfxEvents).toEqual([]);
    expect(latestAtBoost.audioEvents).toEqual([]);
    const padAtBoost = latestAtBoost.jumpPads!.find((jp) => jp.id === 'pvp_dock_pad_l')!;
    const otherPad = latestAtBoost.jumpPads!.find((jp) => jp.id === 'pvp_dock_pad_r')!;
    expect(padAtBoost.compression).toBeCloseTo(1, 4);
    expect(padAtBoost.cooldownRatio).toBeCloseTo(1, 4);
    expect(otherPad.compression).toBe(0);

    // Advance 140ms -> half compression decayed; 140ms more -> fully extended while cooldownRatio > 0.
    vi.advanceTimersByTime(140);
    ws.emitMessage({ type: 'frame', frame: makeWireFrame(10, 240, {}, 'mech_dock') });
    const padMid = client.getLatestSnapshot()!.jumpPads!.find((jp) => jp.id === 'pvp_dock_pad_l')!;
    expect(padMid.compression).toBeCloseTo(0.5, 2);
    expect(padMid.cooldownRatio).toBeGreaterThan(0.8);

    vi.advanceTimersByTime(180);
    ws.emitMessage({ type: 'frame', frame: makeWireFrame(20, 420, {}, 'mech_dock') });
    const padAfter = client.getLatestSnapshot()!.jumpPads!.find((jp) => jp.id === 'pvp_dock_pad_l')!;
    expect(padAfter.compression).toBe(0);
    expect(padAfter.cooldownRatio).toBeGreaterThan(0.5);

    // Verify interpolation returns valid decayed compression without mutating buffered snapshot.
    const interpSnap = client.getInterpolatedSnapshot(performance.now());
    expect(interpSnap?.jumpPads?.find((jp) => jp.id === 'pvp_dock_pad_l')?.compression).toBeLessThanOrEqual(0.5);
    expect(client.getLatestSnapshot()?.vfxEvents).toEqual([]);

    vi.advanceTimersByTime(600);
    ws.emitMessage({ type: 'frame', frame: makeWireFrame(36, 1020, {}, 'mech_dock') });
    const padReady = client.getLatestSnapshot()!.jumpPads!.find((jp) => jp.id === 'pvp_dock_pad_l')!;
    expect(padReady.compression).toBe(0);
    expect(padReady.cooldownRatio ?? 0).toBe(0);

    client.dispose();
  });
});

describe('RoomManager lobby, combat edge-delivery, rematch & hardening', () => {
  it('enforces single-player ready block, ready blueprint lock, host migration, arena reset, and aimAngle DoS', () => {
    const manager = new RoomManager();
    const s1 = new MockSocket();
    const s2 = new MockSocket();
    const s3 = new MockSocket();

    sendMsg(manager, s1, {
      type: 'create_room',
      arenaId: 'iron_pit',
      blueprint: PRESET_BLUEPRINTS[0]!,
    });
    const code = s1.last('room_joined')!.room.code;
    expect(code).toMatch(/^[A-Z0-9]{4}$/);

    // Cannot ready alone.
    sendMsg(manager, s1, { type: 'set_ready', ready: true });
    expect(s1.last('error')?.code).toBe('NEED_OPPONENT');
    expect(s1.last('room_state')?.room.players.p1?.ready).toBe(false);

    // Invalid code rejected.
    sendMsg(manager, s2, { type: 'join_room', code: 'ZZZZ', blueprint: PRESET_BLUEPRINTS[1]! });
    expect(s2.last('error')?.code).toBe('ROOM_NOT_FOUND');

    // Join succeeds; third player rejected.
    sendMsg(manager, s2, { type: 'join_room', code, blueprint: PRESET_BLUEPRINTS[1]! });
    expect(s2.last('room_joined')?.seat).toBe('p2');
    sendMsg(manager, s3, { type: 'join_room', code, blueprint: PRESET_BLUEPRINTS[2]! });
    expect(s3.last('error')?.code).toBe('ROOM_FULL');

    // Ready player cannot update blueprint.
    sendMsg(manager, s1, { type: 'set_ready', ready: true });
    const blockedBp = cloneBlueprint(PRESET_BLUEPRINTS[2]!);
    blockedBp.name = '不应生效';
    sendMsg(manager, s1, { type: 'update_blueprint', blueprint: blockedBp });
    expect(s1.last('error')?.code).toBe('ALREADY_READY');
    expect(s1.last('room_state')?.room.players.p1?.blueprint.name).not.toBe('不应生效');

    // Host switching arena resets ready.
    sendMsg(manager, s1, { type: 'set_arena', arenaId: 'mech_dock' });
    const afterArena = s2.last('room_state')?.room;
    expect(afterArena?.arenaId).toBe('mech_dock');
    expect(afterArena?.players.p1?.ready).toBe(false);

    // Non-host cannot switch arena.
    sendMsg(manager, s2, { type: 'set_arena', arenaId: 'gear_furnace' });
    expect(s1.last('room_state')?.room.arenaId).toBe('mech_dock');

    // Ping update populates seatPingMs.
    manager.setSeatPing(s1, 24);
    expect(s2.last('room_state')?.room.seatPingMs?.p1).toBe(24);

    // Unready player can update blueprint.
    const customBp = cloneBlueprint(PRESET_BLUEPRINTS[2]!);
    customBp.name = '联机战狼';
    sendMsg(manager, s2, { type: 'update_blueprint', blueprint: customBp });
    expect(s1.last('room_state')?.room.players.p2?.blueprint.name).toBe('联机战狼');

    // Host leaves -> p2 becomes host.
    manager.handleDisconnect(s1);
    expect(s2.last('room_state')?.room.hostSeat).toBe('p2');
    expect(s2.last('room_state')?.room.players.p1).toBeNull();

    // Per-owner room limit rejects creating beyond maxRoomsPerOwner.
    const limitedManager = new RoomManager({ maxRoomsPerOwner: 1 });
    const o1 = new MockSocket();
    const o2 = new MockSocket();
    limitedManager.setSocketOwner(o1, '10.0.0.1');
    limitedManager.setSocketOwner(o2, '10.0.0.1');
    sendMsg(limitedManager, o1, { type: 'create_room', arenaId: 'iron_pit', blueprint: PRESET_BLUEPRINTS[0]! });
    sendMsg(limitedManager, o2, { type: 'create_room', arenaId: 'iron_pit', blueprint: PRESET_BLUEPRINTS[0]! });
    expect(o2.last('error')?.code).toBe('ROOM_LIMIT');
    limitedManager.dispose();

    manager.dispose();
  });

  it('clears countdown inputs, preserves coalesced double-jump/shield edges, and keeps finished state on disconnect', () => {
    vi.useFakeTimers();
    const manager = new RoomManager();
    const s1 = new MockSocket();
    const s2 = new MockSocket();

    sendMsg(manager, s1, { type: 'create_room', arenaId: 'iron_pit', blueprint: PRESET_BLUEPRINTS[0]! });
    const code = s1.last('room_joined')!.room.code;
    sendMsg(manager, s2, { type: 'join_room', code, blueprint: PRESET_BLUEPRINTS[1]! });
    sendMsg(manager, s1, { type: 'set_ready', ready: true });
    sendMsg(manager, s2, { type: 'set_ready', ready: true });

    // Spam shield/fire/1e308 aimAngle during countdown -> must NOT trigger shield on frame 1!
    const t0 = performance.now();
    sendMsg(manager, s1, {
      type: 'input',
      seq: 1,
      input: { ...createNeutralInput(), shield: true, firePrimary: true, aimAngle: 1e308 },
    });
    expect(performance.now() - t0).toBeLessThan(20);

    // Advance past 2.4s countdown into live play.
    vi.advanceTimersByTime(2500);
    const playFrame = s1.last('frame')!;
    expect(playFrame.frame.phase).toBe('playing');
    expect(playFrame.frame.entities.every((e) => e.shieldCharges === 3)).toBe(true);

    // Hold jump=true on P1 so prevTickJump becomes true.
    sendMsg(manager, s1, {
      type: 'input',
      seq: 2,
      input: { ...createNeutralInput(), jump: true },
    });
    vi.advanceTimersByTime(40);
    const jumpStartY = s1.last('frame')!.frame.entities.find((e) => e.team === 'player')!.y;
    expect(jumpStartY).toBeLessThan(520);

    // Coalesce release + re-press within a single tick (jump=false then jump=true).
    sendMsg(manager, s1, {
      type: 'input',
      seq: 3,
      input: { ...createNeutralInput(), jump: false },
    });
    sendMsg(manager, s1, {
      type: 'input',
      seq: 4,
      input: { ...createNeutralInput(), jump: true, shield: true },
    });
    vi.advanceTimersByTime(60);
    const afterCoalesced = s1.last('frame')!.frame.entities.find((e) => e.team === 'player')!;
    expect(afterCoalesced.shieldCharges).toBe(2);
    expect(afterCoalesced.y).toBeLessThan(jumpStartY);

    // P1 disconnects mid-match -> P2 wins with real winner='p2', status stays 'finished' with opponentLeft=true!
    manager.handleDisconnect(s1);
    const end2 = s2.last('match_end')!;
    expect(end2.winner).toBe('p2');
    expect(end2.endReason).toBe('disconnect');
    expect(end2.frame.stats.durationSec).toBeLessThan(10);
    expect(end2.frame.stats.scrapEarned).toBe(0);
    expect(end2.frame.stats.p2DamageDealt).toBeTypeOf('number');
    expect(end2.frame.stats.p2ShieldsUsed).toBeTypeOf('number');
    expect(end2.frame.stats.p2FlippedOpponents).toBeTypeOf('number');
    expect(end2.frame.stats.perfectParries).toBeTypeOf('number');

    const roomAfterDc = s2.last('room_state')!.room;
    expect(roomAfterDc.status).toBe('finished');
    expect(roomAfterDc.opponentLeft).toBe(true);
    expect(roomAfterDc.hostSeat).toBe('p2');
    expect(roomAfterDc.code).toBe(code);

    // Survivor confirming rematch resets room to lobby while preserving the original room code.
    sendMsg(manager, s2, { type: 'rematch' });
    const backToLobby = s2.last('room_state')!.room;
    expect(backToLobby.status).toBe('lobby');
    expect(backToLobby.code).toBe(code);
    expect(backToLobby.opponentLeft).toBe(false);
    expect(backToLobby.rematchReadySeats).toEqual([]);

    manager.dispose();
  });

  it('requires both players to confirm rematch and zeroes stats on countdown disconnect', () => {
    vi.useFakeTimers();
    const manager = new RoomManager();
    const s1 = new MockSocket();
    const s2 = new MockSocket();

    sendMsg(manager, s1, { type: 'create_room', arenaId: 'iron_pit', blueprint: PRESET_BLUEPRINTS[0]! });
    const code = s1.last('room_joined')!.room.code;
    sendMsg(manager, s2, { type: 'join_room', code, blueprint: PRESET_BLUEPRINTS[1]! });
    sendMsg(manager, s1, { type: 'set_ready', ready: true });
    sendMsg(manager, s2, { type: 'set_ready', ready: true });

    // Disconnect during countdown -> durationSec === 0 and scrapEarned === 0.
    vi.advanceTimersByTime(400);
    manager.handleDisconnect(s2);
    const cdEnd = s1.last('match_end')!;
    expect(cdEnd.winner).toBe('player');
    expect(cdEnd.frame.stats.durationSec).toBe(0);
    expect(cdEnd.frame.stats.scrapEarned).toBe(0);
    expect(s1.last('room_state')!.room.status).toBe('finished');
    expect(s1.last('room_state')!.room.opponentLeft).toBe(true);

    // Join s2 back, play >= 10s, then disconnect -> rewards victory scrap (>= 10s allowed).
    sendMsg(manager, s2, { type: 'join_room', code, blueprint: PRESET_BLUEPRINTS[1]! });
    sendMsg(manager, s1, { type: 'set_ready', ready: true });
    sendMsg(manager, s2, { type: 'set_ready', ready: true });
    vi.advanceTimersByTime(2500 + 10_500);
    manager.handleDisconnect(s2);
    const longDcEnd = s1.last('match_end')!;
    expect(longDcEnd.winner).toBe('player');
    expect(longDcEnd.endReason).toBe('disconnect');
    expect(longDcEnd.frame.stats.durationSec).toBeGreaterThanOrEqual(10);
    expect(longDcEnd.frame.stats.scrapEarned).toBeGreaterThan(0);
    expect(s1.last('room_state')!.room.code).toBe(code);
    sendMsg(manager, s1, { type: 'rematch' });
    expect(s1.last('room_state')!.room.status).toBe('lobby');
    expect(s1.last('room_state')!.room.code).toBe(code);

    // Join s2 back and play a real rematch handshake on finished status (via internal end transition).
    sendMsg(manager, s2, { type: 'join_room', code, blueprint: PRESET_BLUEPRINTS[1]! });
    sendMsg(manager, s1, { type: 'set_ready', ready: true });
    sendMsg(manager, s2, { type: 'set_ready', ready: true });
    vi.advanceTimersByTime(2500);

    // Force match to finish by feeding sustained primary fire until KO or timeout (90s).
    sendMsg(manager, s1, {
      type: 'input',
      seq: 1,
      input: { ...createNeutralInput(), right: true, firePrimary: true, aimAngle: 0 },
    });
    vi.advanceTimersByTime(95_000);
    expect(s1.last('match_end')).toBeDefined();
    expect(s1.last('room_state')!.room.status).toBe('finished');

    // Single player rematch keeps finished status and records rematchReadySeats=['p1'].
    sendMsg(manager, s1, { type: 'rematch' });
    const halfReady = s2.last('room_state')!.room;
    expect(halfReady.status).toBe('finished');
    expect(halfReady.rematchReadySeats).toEqual(['p1']);

    // Second player confirms -> both return to lobby cleanly.
    sendMsg(manager, s2, { type: 'rematch' });
    const fullLobby = s1.last('room_state')!.room;
    expect(fullLobby.status).toBe('lobby');
    expect(fullLobby.rematchReadySeats).toEqual([]);
    expect(fullLobby.opponentLeft).toBe(false);

    manager.dispose();
  });

  it('enforces dual-bucket rate limits and sends room_closed on idle timeout', () => {
    let fakeWallMs = 1_000_000;
    let fakePerfMs = 0;
    const manager = new RoomManager({
      nowFn: () => fakeWallMs,
      perfNowFn: () => fakePerfMs,
      idleTimeoutMs: 60_000,
    });
    const s1 = new MockSocket();

    // Control bucket cap: <= 15/s
    for (let i = 0; i < 20; i++) {
      sendMsg(manager, s1, { type: 'ping', ts: i });
    }
    expect(s1.all('pong').length).toBe(15);
    expect(s1.last('error')?.code).toBe('RATE_LIMITED');

    // Input bucket cap: <= 90/s
    fakePerfMs += 2000;
    const s2 = new MockSocket();
    for (let i = 0; i < 110; i++) {
      sendMsg(manager, s2, { type: 'input', seq: i + 1, input: createNeutralInput() });
    }
    expect(s2.all('error').some((e) => e.code === 'RATE_LIMITED')).toBe(true);

    // Idle cleanup broadcasts room_closed before destroying room.
    fakePerfMs += 2000;
    sendMsg(manager, s1, { type: 'create_room', arenaId: 'iron_pit', blueprint: PRESET_BLUEPRINTS[0]! });
    fakeWallMs += 65_000;
    const removed = manager.cleanupIdleRooms();
    expect(removed).toBe(1);
    const closedMsg = s1.last('room_closed');
    expect(closedMsg?.reason).toBe('IDLE_TIMEOUT');
    expect(manager.getStats().rooms).toBe(0);

    manager.dispose();
  });
});

describe('WebSocket authoritative battle integration', () => {
  it('enforces ALLOWED_ORIGINS, /health fields, full battle flow, P2 disconnect win, and re-entrant close', async () => {
    activeServer = await createBattleServer('127.0.0.1', 0, {
      allowedOrigins: ['http://allowed.test'],
      maxConnections: 4,
      maxConnectionsPerIp: 4,
      maxRoomsPerIp: 2,
    });
    const port = activeServer.port;

    const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as {
      ok: boolean;
      rooms: number;
      activeMatches: number;
      connections: number;
      maxConnections: number;
      uptimeSec: number;
      memory: { rssMb: number; heapUsedMb: number; heapTotalMb: number };
    };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.maxConnections).toBe(4);
    expect(healthJson.connections).toBe(0);
    expect(healthJson.uptimeSec).toBeGreaterThanOrEqual(0);
    expect(healthJson.memory.rssMb).toBeGreaterThan(0);

    // Blocked origin must be rejected.
    await expect(openWs(port, { Origin: 'http://evil.test' })).rejects.toThrow();

    const c1 = await openWs(port, { Origin: 'http://allowed.test' });
    const c2 = await openWs(port, { Origin: 'http://allowed.test' });

    try {
      const joined1P = waitForMessage(
        c1,
        (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
      );
      wsSend(c1, { type: 'create_room', arenaId: 'iron_pit', blueprint: PRESET_BLUEPRINTS[0]! });
      const joined1 = await joined1P;
      const roomCode = joined1.room.code;

      const joined2P = waitForMessage(
        c2,
        (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
      );
      const pingStateP = waitForMessage(
        c1,
        (m): m is Extract<ServerMessage, { type: 'room_state' }> =>
          m.type === 'room_state' &&
          typeof m.room.seatPingMs?.p1 === 'number' &&
          typeof m.room.seatPingMs?.p2 === 'number',
        3000,
      );
      wsSend(c2, { type: 'join_room', code: roomCode, blueprint: PRESET_BLUEPRINTS[1]! });
      await joined2P;
      const pingState = await pingStateP;
      expect(pingState.room.seatPingMs?.p1).toBeGreaterThanOrEqual(0);
      expect(pingState.room.seatPingMs?.p2).toBeGreaterThanOrEqual(0);

      // Verify per-IP connection limit rejects 5th socket when maxConnectionsPerIp=4.
      const c3 = await openWs(port, { Origin: 'http://allowed.test' });
      const c4 = await openWs(port, { Origin: 'http://allowed.test' });
      try {
        await expect(openWs(port, { Origin: 'http://allowed.test' })).rejects.toThrow();
      } finally {
        c3.close();
        c4.close();
      }

      const matchStart1P = waitForMessage(
        c1,
        (m): m is Extract<ServerMessage, { type: 'match_start' }> => m.type === 'match_start',
      );
      const matchStart2P = waitForMessage(
        c2,
        (m): m is Extract<ServerMessage, { type: 'match_start' }> => m.type === 'match_start',
      );
      wsSend(c1, { type: 'set_ready', ready: true });
      wsSend(c2, { type: 'set_ready', ready: true });
      const [ms1, ms2] = await Promise.all([matchStart1P, matchStart2P]);
      expect(ms1.match.roomCode).toBe(roomCode);
      expect(ms2.match.seed).toBe(ms1.match.seed);

      const firstPlay = await waitForMessage(
        c1,
        (m): m is Extract<ServerMessage, { type: 'frame' }> =>
          m.type === 'frame' && m.frame.phase === 'playing',
        4500,
      );
      const startP1X = firstPlay.frame.entities.find((e) => e.team === 'player')!.x;
      expect(firstPlay.frame.entities.every((e) => e.reserveAmmo === 0 && e.maxShieldCharges === 3)).toBe(true);

      wsSend(c1, {
        type: 'input',
        seq: 7,
        input: { ...createNeutralInput(), right: true, firePrimary: true, aimAngle: 0 },
      });
      wsSend(c2, {
        type: 'input',
        seq: 3,
        input: { ...createNeutralInput(), shield: true, aimAngle: Math.PI },
      });

      const actionFrame = await waitForMessage(
        c1,
        (m): m is Extract<ServerMessage, { type: 'frame' }> => {
          if (m.type !== 'frame') return false;
          const p1 = m.frame.entities.find((e) => e.team === 'player');
          const p2 = m.frame.entities.find((e) => e.team === 'p2');
          return Boolean(p1 && p2 && p1.x > startP1X + 12 && p2.shieldCharges === 2);
        },
        3000,
      );
      expect(actionFrame.frame.lastProcessedSeq?.p1).toBe(7);
      expect(actionFrame.frame.lastProcessedSeq?.p2).toBe(3);

      // Disconnect P1 -> P2 wins with real winner='p2' and room stays 'finished' + opponentLeft=true.
      const end2P = waitForMessage(
        c2,
        (m): m is Extract<ServerMessage, { type: 'match_end' }> => m.type === 'match_end',
        2500,
      );
      const roomFinished2P = waitForMessage(
        c2,
        (m): m is Extract<ServerMessage, { type: 'room_state' }> =>
          m.type === 'room_state' && m.room.status === 'finished' && m.room.opponentLeft === true,
        2500,
      );
      c1.close();
      const [end2, finishedState] = await Promise.all([end2P, roomFinished2P]);
      expect(end2.winner).toBe('p2');
      expect(end2.endReason).toBe('disconnect');
      expect(finishedState.room.hostSeat).toBe('p2');

      // Re-entrant close resolves cleanly.
      const close1 = activeServer.close();
      const close2 = activeServer.close();
      await Promise.all([close1, close2]);
      activeServer = null;
    } finally {
      c1.close();
      c2.close();
    }
  }, 15000);

  it('syncs gear_furnace sliding bridge pose identically across clients and applies conveyor push', async () => {
    activeServer = await createBattleServer('127.0.0.1', 0, {
      maxConnections: 4,
      maxConnectionsPerIp: 4,
      maxRoomsPerIp: 2,
    });
    const port = activeServer.port;
    const c1 = await openWs(port);
    const c2 = await openWs(port);
    const bp1 = PRESET_BLUEPRINTS[0]!;
    const bp2 = PRESET_BLUEPRINTS[1]!;

    try {
      const joined1P = waitForMessage(
        c1,
        (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
      );
      wsSend(c1, { type: 'create_room', arenaId: 'gear_furnace', blueprint: bp1 });
      const roomCode = (await joined1P).room.code;

      const joined2P = waitForMessage(
        c2,
        (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
      );
      wsSend(c2, { type: 'join_room', code: roomCode, blueprint: bp2 });
      await joined2P;

      const bridgeByTick = new Map<number, { p1X?: number; p1Vx?: number; p2X?: number; p2Vx?: number }>();
      let minBridgeX = Infinity;
      let maxBridgeX = -Infinity;
      let p1LandedOnConveyor: { x: number; timeMs: number } | null = null;
      let p1ConveyorDriftedX: number | null = null;
      let seq = 1;
      let jumped = false;

      const recordBridge = (seat: 'p1' | 'p2', frame: WireFramePayload) => {
        const snap = buildSnapshotFromWire('gear_furnace', bp1, bp2, frame);
        const bridge = snap.platforms.find((p) => p.id === 'pvp_furnace_bridge_c');
        if (!bridge) return;
        minBridgeX = Math.min(minBridgeX, bridge.x);
        maxBridgeX = Math.max(maxBridgeX, bridge.x);
        const prev = bridgeByTick.get(frame.tick) ?? {};
        if (seat === 'p1') {
          prev.p1X = bridge.x;
          prev.p1Vx = bridge.vx ?? 0;
        } else {
          prev.p2X = bridge.x;
          prev.p2Vx = bridge.vx ?? 0;
        }
        bridgeByTick.set(frame.tick, prev);
      };

      const done = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(
            new Error(
              `gear_furnace check timed out (landed=${Boolean(p1LandedOnConveyor)}, bridgeSpan=${(maxBridgeX - minBridgeX).toFixed(1)})`,
            ),
          );
        }, 12000);

        const onP2 = (raw: WebSocket.RawData) => {
          const msg = JSON.parse(raw.toString('utf8')) as ServerMessage;
          if (msg.type === 'frame' && msg.frame.phase === 'playing') {
            recordBridge('p2', msg.frame);
          }
        };
        const onP1 = (raw: WebSocket.RawData) => {
          const msg = JSON.parse(raw.toString('utf8')) as ServerMessage;
          if (msg.type !== 'frame' || msg.frame.phase !== 'playing') return;
          recordBridge('p1', msg.frame);

          const p1 = msg.frame.entities.find((e) => e.team === 'player');
          if (!p1) return;

          if (!p1LandedOnConveyor) {
            const feetY = p1.y + p1.height;
            const onConvL =
              p1.flags.grounded && Math.abs(feetY - 492) <= 5 && p1.x >= 250 && p1.x <= 410;
            if (onConvL) {
              p1LandedOnConveyor = { x: p1.x, timeMs: msg.frame.timeMs };
              wsSend(c1, { type: 'input', seq: seq++, input: createNeutralInput() });
            } else if (!jumped && p1.x >= 185) {
              jumped = true;
              wsSend(c1, { type: 'input', seq: seq++, input: { ...createNeutralInput(), right: true, jump: true } });
            } else if (jumped && !p1.flags.grounded) {
              const steerRight = p1.x < 305;
              const steerLeft = p1.x > 345;
              wsSend(c1, {
                type: 'input',
                seq: seq++,
                input: { ...createNeutralInput(), right: steerRight, left: steerLeft, jump: p1.vy < 0 },
              });
            } else if (jumped && p1.flags.grounded && p1.y + p1.height >= 598) {
              // Missed the ledge once; nudge back into jump range and retry.
              if (p1.x > 300) {
                wsSend(c1, { type: 'input', seq: seq++, input: { ...createNeutralInput(), left: true } });
              } else {
                jumped = false;
                wsSend(c1, { type: 'input', seq: seq++, input: { ...createNeutralInput(), right: true } });
              }
            } else {
              wsSend(c1, { type: 'input', seq: seq++, input: { ...createNeutralInput(), right: true } });
            }
          } else {
            wsSend(c1, { type: 'input', seq: seq++, input: createNeutralInput() });
            if (msg.frame.timeMs - p1LandedOnConveyor.timeMs >= 260 && p1.flags.grounded) {
              p1ConveyorDriftedX = p1.x;
            }
          }

          if (p1ConveyorDriftedX !== null && maxBridgeX - minBridgeX > 20) {
            clearTimeout(timer);
            c1.off('message', onP1);
            c2.off('message', onP2);
            resolve();
          }
        };

        c1.on('message', onP1);
        c2.on('message', onP2);
      });

      wsSend(c1, { type: 'set_ready', ready: true });
      wsSend(c2, { type: 'set_ready', ready: true });
      await done;

      // Verify conveyor drifted P1 strictly rightward under neutral input.
      expect(p1LandedOnConveyor).not.toBeNull();
      expect(p1ConveyorDriftedX!).toBeGreaterThan(p1LandedOnConveyor!.x + 12);

      // Verify horizontal sliding bridge moved substantially and matched across both clients on every shared tick.
      expect(maxBridgeX - minBridgeX).toBeGreaterThan(20);
      const sharedTicks = [...bridgeByTick.entries()].filter(
        ([, v]) => v.p1X !== undefined && v.p2X !== undefined,
      );
      expect(sharedTicks.length).toBeGreaterThanOrEqual(8);
      for (const [, entry] of sharedTicks) {
        expect(entry.p1X!).toBeCloseTo(entry.p2X!, 6);
        expect(entry.p1Vx!).toBeCloseTo(entry.p2Vx!, 6);
      }
    } finally {
      c1.close();
      c2.close();
    }
  }, 20000);

  it('triggers mech_dock vertical elevator carry and jump pad boost VFX without duplication', async () => {
    activeServer = await createBattleServer('127.0.0.1', 0, {
      maxConnections: 4,
      maxConnectionsPerIp: 4,
      maxRoomsPerIp: 2,
    });
    const port = activeServer.port;
    const c1 = await openWs(port);
    const c2 = await openWs(port);
    const bp1 = PRESET_BLUEPRINTS[0]!;
    const bp2 = PRESET_BLUEPRINTS[1]!;

    vi.stubGlobal('WebSocket', FakeBrowserWebSocket);
    const replayedVfxIds: number[] = [];
    const replayClient = new OnlineClient(
      {
        onFrameEvents: (vfx) => {
          for (const e of vfx) {
            if (e.type === 'boost') replayedVfxIds.push(e.id);
          }
        },
      },
      'ws://replay.test/ws',
    );
    const replayConnectP = replayClient.connect();
    const replayWs = FakeBrowserWebSocket.instances[0]!;
    replayWs.emitOpen();
    await replayConnectP;

    try {
      const joined1P = waitForMessage(
        c1,
        (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
      );
      wsSend(c1, { type: 'create_room', arenaId: 'mech_dock', blueprint: bp1 });
      const roomCode = (await joined1P).room.code;

      const joined2P = waitForMessage(
        c2,
        (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
      );
      wsSend(c2, { type: 'join_room', code: roomCode, blueprint: bp2 });
      await joined2P;

      const p1BoostIds: number[] = [];
      const p2BoostIds: number[] = [];
      let p1Launched = false;
      let p1MinY = Infinity;
      let minElevY = Infinity;
      let maxElevY = -Infinity;
      let p2RidingElev = false;
      let p2RideMinY = Infinity;
      let p2RideMaxY = -Infinity;
      let p2RideStartedAtMs = 0;
      let seq1 = 1;
      let seq2 = 1;
      let p2Jumped = false;
      let matchStarted = false;
      let compressionObservedOnReplay = false;

      const done = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(
            new Error(
              `mech_dock check timed out (launched=${p1Launched}, p1Boosts=${p1BoostIds.length}, p2Boosts=${p2BoostIds.length}, p2Riding=${p2RidingElev}, p2RideSpan=${(p2RideMaxY - p2RideMinY).toFixed(1)}, elevSpan=${(maxElevY - minElevY).toFixed(1)})`,
            ),
          );
        }, 12000);

        const maybeFinish = () => {
          if (
            p1Launched &&
            p1BoostIds.length > 0 &&
            p2BoostIds.length > 0 &&
            p2RidingElev &&
            p2RideMaxY - p2RideMinY > 8 &&
            maxElevY - minElevY > 20
          ) {
            clearTimeout(timer);
            c1.off('message', onP1);
            c2.off('message', onP2);
            resolve();
          }
        };

        const onP1 = (raw: WebSocket.RawData) => {
          const msg = JSON.parse(raw.toString('utf8')) as ServerMessage;
          if (msg.type === 'match_start') {
            matchStarted = true;
            replayWs.emitMessage(msg);
            return;
          }
          if (msg.type !== 'frame') return;
          if (matchStarted) {
            replayWs.emitMessage(msg);
            const latestReplay = replayClient.getLatestSnapshot();
            const padL = latestReplay?.jumpPads?.find((jp) => jp.id === 'pvp_dock_pad_l');
            if (padL && padL.compression > 0) {
              compressionObservedOnReplay = true;
            }
          }
          if (msg.frame.phase !== 'playing') return;

          for (const evt of msg.frame.vfxEvents) {
            if (evt.type === 'boost' && evt.x >= 464 && evt.x <= 592) {
              p1BoostIds.push(evt.id);
            }
          }

          const p1 = msg.frame.entities.find((e) => e.team === 'player');
          if (p1) {
            p1MinY = Math.min(p1MinY, p1.y);
            if (!p1Launched && p1.y + p1.height < 520 && p1.vy < -350) {
              p1Launched = true;
            }
            if (!p1Launched) {
              // Run right straight onto pvp_dock_pad_l (x=496..560) with jump=false.
              const steerRight = p1.x < 528;
              const steerLeft = p1.x > 540;
              wsSend(c1, {
                type: 'input',
                seq: seq1++,
                input: { ...createNeutralInput(), right: steerRight, left: steerLeft },
              });
            } else {
              wsSend(c1, { type: 'input', seq: seq1++, input: createNeutralInput() });
            }
          }
          maybeFinish();
        };

        const onP2 = (raw: WebSocket.RawData) => {
          const msg = JSON.parse(raw.toString('utf8')) as ServerMessage;
          if (msg.type !== 'frame' || msg.frame.phase !== 'playing') return;

          for (const evt of msg.frame.vfxEvents) {
            if (evt.type === 'boost' && evt.x >= 464 && evt.x <= 592) {
              p2BoostIds.push(evt.id);
            }
          }

          const snap = buildSnapshotFromWire('mech_dock', bp1, bp2, msg.frame);
          const elevR = snap.platforms.find((p) => p.id === 'pvp_dock_elev_r');
          const p2 = msg.frame.entities.find((e) => e.team === 'p2');
          if (elevR) {
            minElevY = Math.min(minElevY, elevR.y);
            maxElevY = Math.max(maxElevY, elevR.y);
          }
          if (elevR && p2) {
            const feetY = p2.y + p2.height;
            const onElev =
              p2.flags.grounded &&
              p2.x >= elevR.x + 8 &&
              p2.x <= elevR.x + elevR.width - 8 &&
              Math.abs(feetY - elevR.y) <= 8;
            if (onElev) {
              if (!p2RidingElev) {
                p2RidingElev = true;
                p2RideStartedAtMs = msg.frame.timeMs;
              }
              p2RideMinY = Math.min(p2RideMinY, feetY);
              p2RideMaxY = Math.max(p2RideMaxY, feetY);
              wsSend(c2, { type: 'input', seq: seq2++, input: createNeutralInput() });
            } else if (p2RidingElev && msg.frame.timeMs - p2RideStartedAtMs < 600) {
              // Keep neutral input while carried by the moving elevator.
              p2RideMinY = Math.min(p2RideMinY, feetY);
              p2RideMaxY = Math.max(p2RideMaxY, feetY);
              wsSend(c2, { type: 'input', seq: seq2++, input: createNeutralInput() });
            } else if (!p2Jumped && p2.x <= 1055 && elevR.y >= 465) {
              p2Jumped = true;
              wsSend(c2, { type: 'input', seq: seq2++, input: { ...createNeutralInput(), left: true, jump: true } });
            } else if (p2Jumped && !p2.flags.grounded) {
              const steerLeft = p2.x > 960;
              const steerRight = p2.x < 915;
              wsSend(c2, {
                type: 'input',
                seq: seq2++,
                input: { ...createNeutralInput(), left: steerLeft, right: steerRight, jump: p2.vy < 0 },
              });
            } else if (p2Jumped && p2.flags.grounded && feetY >= 598) {
              p2Jumped = false;
              const steerLeft = p2.x > 995;
              const steerRight = p2.x < 975;
              wsSend(c2, {
                type: 'input',
                seq: seq2++,
                input: { ...createNeutralInput(), left: steerLeft, right: steerRight },
              });
            } else {
              wsSend(c2, { type: 'input', seq: seq2++, input: { ...createNeutralInput(), left: p2.x > 1030 } });
            }
          }
          maybeFinish();
        };

        c1.on('message', onP1);
        c2.on('message', onP2);
      });

      wsSend(c1, { type: 'set_ready', ready: true });
      wsSend(c2, { type: 'set_ready', ready: true });
      await done;

      expect(p1Launched).toBe(true);
      expect(p1MinY).toBeLessThan(480);
      expect(maxElevY - minElevY).toBeGreaterThan(20);
      expect(p2RideMaxY - p2RideMinY).toBeGreaterThan(8);

      // Every boost VFX id delivered to each client must be unique (no duplicates).
      expect(p1BoostIds.length).toBeGreaterThan(0);
      expect(new Set(p1BoostIds).size).toBe(p1BoostIds.length);
      expect(new Set(p2BoostIds).size).toBe(p2BoostIds.length);
      expect(p2BoostIds).toEqual(p1BoostIds);

      // OnlineClient replay receives boost VFX once via callback, strips it from snapshots, and compresses jumpPad.
      expect(replayedVfxIds).toEqual(p1BoostIds);
      expect(replayClient.getLatestSnapshot()?.vfxEvents).toEqual([]);
      expect(replayClient.getLatestSnapshot()?.audioEvents).toEqual([]);
      expect(compressionObservedOnReplay).toBe(true);
    } finally {
      replayClient.dispose();
      c1.close();
      c2.close();
    }
  }, 20000);

  it('clamps cheated >10-point upgrades on create_room, update_blueprint, and match_start', async () => {
    activeServer = await createBattleServer('127.0.0.1', 0, {
      maxConnections: 4,
      maxConnectionsPerIp: 4,
      maxRoomsPerIp: 2,
    });
    const port = activeServer.port;
    const c1 = await openWs(port);
    const c2 = await openWs(port);

    try {
      const cheatedBp = {
        ...cloneBlueprint(PRESET_BLUEPRINTS[0]!),
        upgrades: { hull: 6, chassis: 6, primary: 6, secondary: 6 },
      };

      const joined1P = waitForMessage(
        c1,
        (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
      );
      wsSend(c1, { type: 'create_room', arenaId: 'iron_pit', blueprint: cheatedBp });
      const joined1 = await joined1P;
      expect(sumUpgradePoints(joined1.room.players.p1?.blueprint.upgrades)).toBeLessThanOrEqual(
        PVP_UPGRADE_POINT_BUDGET,
      );

      const joined2P = waitForMessage(
        c2,
        (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
      );
      wsSend(c2, { type: 'join_room', code: joined1.room.code, blueprint: cheatedBp });
      const joined2 = await joined2P;
      expect(sumUpgradePoints(joined2.room.players.p2?.blueprint.upgrades)).toBeLessThanOrEqual(
        PVP_UPGRADE_POINT_BUDGET,
      );

      const updatedStateP = waitForMessage(
        c1,
        (m): m is Extract<ServerMessage, { type: 'room_state' }> =>
          m.type === 'room_state' && Boolean(m.room.players.p1?.blueprint.upgrades),
      );
      wsSend(c1, {
        type: 'update_blueprint',
        blueprint: {
          ...cheatedBp,
          upgrades: { hull: 6, chassis: 6, primary: 6, secondary: 6 },
        },
      });
      const updatedState = await updatedStateP;
      expect(sumUpgradePoints(updatedState.room.players.p1?.blueprint.upgrades)).toBeLessThanOrEqual(
        PVP_UPGRADE_POINT_BUDGET,
      );

      const matchStartP = waitForMessage(
        c1,
        (m): m is Extract<ServerMessage, { type: 'match_start' }> => m.type === 'match_start',
      );
      wsSend(c1, { type: 'set_ready', ready: true });
      wsSend(c2, { type: 'set_ready', ready: true });
      const matchStart = await matchStartP;
      expect(sumUpgradePoints(matchStart.match.p1Blueprint.upgrades)).toBeLessThanOrEqual(
        PVP_UPGRADE_POINT_BUDGET,
      );
      expect(sumUpgradePoints(matchStart.match.p2Blueprint.upgrades)).toBeLessThanOrEqual(
        PVP_UPGRADE_POINT_BUDGET,
      );
    } finally {
      c1.close();
      c2.close();
    }
  }, 15000);
});
