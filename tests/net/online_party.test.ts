import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createBattleServer, type BattleServerHandle } from '../../server/index';
import { RoomManager, type ClientSocketLike } from '../../server/roomManager';
import {
  PRESET_BLUEPRINTS,
  buildSnapshotFromWire,
  cloneBlueprint,
  createNeutralInput,
  interpolateSnapshots,
  toWireFrame,
  type ClientMessage,
  type ServerMessage,
  type WireFramePayload,
} from '../../src/shared/index';
import { createGameSession } from '../../src/engine/gameLoop';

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

function sendMsg(manager: RoomManager, sock: MockSocket, msg: ClientMessage): void {
  manager.handleMessage(sock, JSON.stringify(msg));
}

function waitForMessage<T extends ServerMessage['type']>(
  ws: WebSocket,
  predicate: (msg: ServerMessage) => msg is Extract<ServerMessage, { type: T }>,
  timeoutMs = 15000,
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

function openWs(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function wsSend(ws: WebSocket, msg: ClientMessage): void {
  ws.send(JSON.stringify(msg));
}

function makeWireFrame(tick: number, timeMs: number, overrides: Partial<WireFramePayload> = {}): WireFramePayload {
  const session = createGameSession();
  const base = session.start({
    mode: 'pvp',
    pvpArenaId: 'iron_pit',
    pvpOpponentType: 'local2p',
    pvpRuleMode: 'party',
    playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
    opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
    skipCountdown: true,
    seed: 17,
  });
  return {
    ...toWireFrame(base, [], []),
    tick,
    timeMs,
    phase: 'playing',
    ...overrides,
  };
}

let activeServer: BattleServerHandle | null = null;
let activeManager: RoomManager | null = null;

afterEach(async () => {
  vi.useRealTimers();
  if (activeManager) {
    activeManager.dispose();
    activeManager = null;
  }
  if (activeServer) {
    await activeServer.close();
    activeServer = null;
  }
});

describe('RoomManager party mode lobby controls', () => {
  it('defaults create_room to classic when omitted and supports party + bestOf: 3', () => {
    const manager = new RoomManager();
    activeManager = manager;
    const p1a = new MockSocket();
    sendMsg(manager, p1a, {
      type: 'create_room',
      arenaId: 'iron_pit',
      blueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
    });
    const classicJoined = p1a.last('room_joined');
    expect(classicJoined?.room.ruleMode).toBe('classic');
    expect(classicJoined?.room.bestOf).toBe(1);

    const p1b = new MockSocket();
    sendMsg(manager, p1b, {
      type: 'create_room',
      arenaId: 'sky_deck',
      ruleMode: 'party',
      bestOf: 3,
      blueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
    });
    const partyJoined = p1b.last('room_joined');
    expect(partyJoined?.room.ruleMode).toBe('party');
    expect(partyJoined?.room.bestOf).toBe(3);
  });

  it('enforces host-only set_rule_mode and set_best_of in lobby and resets both ready states', () => {
    const manager = new RoomManager();
    activeManager = manager;
    const host = new MockSocket();
    const guest = new MockSocket();

    sendMsg(manager, host, {
      type: 'create_room',
      arenaId: 'iron_pit',
      ruleMode: 'classic',
      bestOf: 1,
      blueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
    });
    const code = host.last('room_joined')!.room.code;

    sendMsg(manager, guest, {
      type: 'join_room',
      code,
      blueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
    });

    // Non-host requests must be ignored.
    sendMsg(manager, guest, { type: 'set_rule_mode', ruleMode: 'party' });
    sendMsg(manager, guest, { type: 'set_best_of', bestOf: 3 });
    expect(host.last('room_state')?.room.ruleMode).toBe('classic');
    expect(host.last('room_state')?.room.bestOf).toBe(1);

    // Host marks ready; switching rule mode resets ready = false.
    sendMsg(manager, host, { type: 'set_ready', ready: true });
    expect(host.last('room_state')?.room.players.p1?.ready).toBe(true);

    sendMsg(manager, host, { type: 'set_rule_mode', ruleMode: 'party' });
    expect(host.last('room_state')?.room.ruleMode).toBe('party');
    expect(host.last('room_state')?.room.players.p1?.ready).toBe(false);
    expect(host.last('room_state')?.room.players.p2?.ready).toBe(false);

    // Guest marks ready; host switching bestOf resets both ready flags.
    sendMsg(manager, guest, { type: 'set_ready', ready: true });
    expect(host.last('room_state')?.room.players.p2?.ready).toBe(true);

    sendMsg(manager, host, { type: 'set_best_of', bestOf: 3 });
    expect(host.last('room_state')?.room.bestOf).toBe(3);
    expect(host.last('room_state')?.room.players.p1?.ready).toBe(false);
    expect(host.last('room_state')?.room.players.p2?.ready).toBe(false);
  });

  it('streams partyEvent, gravityScale, crates, pickups, and deployables through RoomManager wire frames', async () => {
    vi.useFakeTimers();
    let simNow = 0;
    const manager = new RoomManager({
      nowFn: () => 1000 + simNow,
      perfNowFn: () => simNow,
    });
    activeManager = manager;

    const p1 = new MockSocket();
    const p2 = new MockSocket();
    sendMsg(manager, p1, {
      type: 'create_room',
      arenaId: 'iron_pit',
      ruleMode: 'party',
      bestOf: 1,
      blueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
    });
    const code = p1.last('room_joined')!.room.code;
    sendMsg(manager, p2, {
      type: 'join_room',
      code,
      blueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
    });
    sendMsg(manager, p1, { type: 'set_ready', ready: true });
    sendMsg(manager, p2, { type: 'set_ready', ready: true });

    const matchStart = p1.last('match_start');
    expect(matchStart?.match.ruleMode).toBe('party');

    let sawPartyFrame = false;
    let sawParachuteCrate = false;
    let sawPartyEvent = false;
    let sawGravityField = false;
    let peakBytes = 0;

    // Step ~28s of simulated authoritative 60Hz time in small slices so opening drop (3.5s) and event #1 (24s) fire.
    const totalMs = 28500;
    while (simNow < totalMs) {
      simNow += 16;
      await vi.advanceTimersByTimeAsync(16);

      const latest = p1.last('frame')?.frame;
      if (latest?.phase === 'playing') {
        const bytes = Buffer.byteLength(JSON.stringify(latest), 'utf8');
        if (bytes > peakBytes) peakBytes = bytes;
        if (latest.pvpRuleMode === 'party') sawPartyFrame = true;
        if (typeof latest.gravityScale === 'number') sawGravityField = true;
        if (latest.crates?.some((c) => c.parachute === true)) sawParachuteCrate = true;
        if (latest.partyEvent) sawPartyEvent = true;
      }
      if (p1.last('match_end')) break;
    }

    expect(sawPartyFrame).toBe(true);
    expect(sawGravityField).toBe(true);
    expect(sawParachuteCrate).toBe(true);
    expect(sawPartyEvent).toBe(true);
    expect(peakBytes).toBeLessThan(64 * 1024);
  });
});

describe('live WebSocket authoritative 60Hz party match', () => {
  it('streams party match_start, parachute crates, pickups, and stays well below 64KB per frame', async () => {
    activeServer = await createBattleServer('127.0.0.1', 0, {
      maxConnections: 4,
      maxConnectionsPerIp: 4,
      maxRoomsPerIp: 2,
    });
    const port = activeServer.port;
    const c1 = await openWs(port);
    const c2 = await openWs(port);
    const bp1 = cloneBlueprint(PRESET_BLUEPRINTS[0]!);
    const bp2 = cloneBlueprint(PRESET_BLUEPRINTS[1]!);

    try {
      const joined1P = waitForMessage(
        c1,
        (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
      );
      wsSend(c1, {
        type: 'create_room',
        arenaId: 'iron_pit',
        ruleMode: 'party',
        bestOf: 3,
        blueprint: bp1,
      });
      const joined1 = await joined1P;
      expect(joined1.room.ruleMode).toBe('party');
      expect(joined1.room.bestOf).toBe(3);

      const joined2P = waitForMessage(
        c2,
        (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined',
      );
      wsSend(c2, { type: 'join_room', code: joined1.room.code, blueprint: bp2 });
      await joined2P;

      let sawMatchStartParty = false;
      let sawPartyFrame = false;
      let sawCrateWithParachute = false;
      let sawPickup = false;
      let sawGravityScale = false;
      let sawPartyEventField = false;
      let peakFrameBytes = 0;
      let seq1 = 1;
      let seq2 = 1;

      const done = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(
            new Error(
              `Timed out waiting for party WS frames (start=${sawMatchStartParty}, crate=${sawCrateWithParachute}, pickup=${sawPickup})`,
            ),
          );
        }, 25000);

        const onMessage = (raw: WebSocket.RawData) => {
          const text = raw.toString('utf8');
          const msg = JSON.parse(text) as ServerMessage;
          if (msg.type === 'match_start') {
            if (msg.match.ruleMode === 'party') {
              sawMatchStartParty = true;
            }
          }
          if (msg.type === 'frame') {
            const bytes = Buffer.byteLength(text, 'utf8');
            if (bytes > peakFrameBytes) peakFrameBytes = bytes;
            expect(bytes).toBeLessThan(64 * 1024);

            const f = msg.frame;
            if (f.pvpRuleMode === 'party') sawPartyFrame = true;
            if (typeof f.gravityScale === 'number') sawGravityScale = true;
            if (Object.prototype.hasOwnProperty.call(f, 'partyEvent')) sawPartyEventField = true;
            if (f.crates?.some((c) => c.parachute === true)) sawCrateWithParachute = true;
            if ((f.pickups?.length ?? 0) > 0) sawPickup = true;

            if (f.phase === 'playing') {
              const p1 = f.entities.find((e) => e.team === 'player');
              const p2 = f.entities.find((e) => e.team === 'p2');
              const crate = f.crates?.[0];
              if (p1 && crate) {
                const dx = crate.x - p1.x;
                const dy = crate.y + crate.height * 0.5 - (p1.y + p1.height * 0.45);
                const crateHigher = crate.y + crate.height < p1.y + 4;
                wsSend(c1, {
                  type: 'input',
                  seq: seq1++,
                  input: {
                    ...createNeutralInput(),
                    left: dx < -120,
                    right: dx > 120,
                    jump: crateHigher && f.tick % 24 < 12,
                    aimAngle: Math.atan2(dy, dx),
                    aimX: crate.x,
                    aimY: crate.y + crate.height * 0.5,
                    firePrimary: crate.y > 40,
                  },
                });
              } else {
                wsSend(c1, { type: 'input', seq: seq1++, input: createNeutralInput() });
              }
              if (p2 && crate) {
                const dx = crate.x - p2.x;
                const dy = crate.y + crate.height * 0.5 - (p2.y + p2.height * 0.45);
                wsSend(c2, {
                  type: 'input',
                  seq: seq2++,
                  input: {
                    ...createNeutralInput(),
                    left: dx < -240,
                    right: dx > 240,
                    aimAngle: Math.atan2(dy, dx),
                    aimX: crate.x,
                    aimY: crate.y + crate.height * 0.5,
                    firePrimary: crate.y > 40 && Math.abs(dx) < 520,
                  },
                });
              } else {
                wsSend(c2, { type: 'input', seq: seq2++, input: createNeutralInput() });
              }
            }

            if (sawMatchStartParty && sawPartyFrame && sawCrateWithParachute && sawPickup) {
              clearTimeout(timer);
              c1.off('message', onMessage);
              resolve();
            }
          }
        };

        c1.on('message', onMessage);
      });

      wsSend(c1, { type: 'set_ready', ready: true });
      wsSend(c2, { type: 'set_ready', ready: true });
      await done;

      expect(sawMatchStartParty).toBe(true);
      expect(sawPartyFrame).toBe(true);
      expect(sawGravityScale).toBe(true);
      expect(sawPartyEventField).toBe(true);
      expect(sawCrateWithParachute).toBe(true);
      expect(sawPickup).toBe(true);
      expect(peakFrameBytes).toBeLessThan(64 * 1024);
      console.log(`[online_party WS] peak frame = ${peakFrameBytes} bytes`);
    } finally {
      c1.close();
      c2.close();
    }
  }, 30000);
});

describe('party wire snapshot reconstruction & interpolation', () => {
  it('interpolates crates, pickups, deployables, and sizeScale smoothly, and snaps across swap_blink jumps (> 220px)', () => {
    const bp1 = cloneBlueprint(PRESET_BLUEPRINTS[0]!);
    const bp2 = cloneBlueprint(PRESET_BLUEPRINTS[1]!);

    const frameA = makeWireFrame(10, 160, {
      pvpRuleMode: 'party',
      gravityScale: 0.58,
      partyEvent: {
        id: 'moon_bounce',
        name: '失重弹跳派对',
        color: '#6be7ff',
        icon: 'wings',
        remainingMs: 10000,
        durationMs: 13000,
      },
      crates: [
        {
          id: 'crate_1',
          x: 400,
          y: 200,
          width: 46,
          height: 46,
          hp: 30,
          maxHp: 30,
          hitFlash: 0,
          dropHint: 'mystery',
          tier: 'golden',
          parachute: true,
          swayPhase: 0.4,
        },
      ],
      pickups: [
        {
          id: 'pk_1',
          kind: 'jackpot_star',
          x: 500,
          y: 420,
          vy: 0,
          radius: 19,
          value: 1,
          bobPhase: 0,
          lifeRatio: 1,
          grounded: false,
        },
      ],
      deployables: [
        {
          id: 'drone_1',
          ownerId: 'p1',
          team: 'player',
          kind: 'party_drone',
          x: 300,
          y: 450,
          width: 32,
          height: 24,
          hp: 38,
          maxHp: 38,
          aimAngle: 0,
          muzzleFlash: 0,
          lifeRatio: 1,
          alive: true,
          levelTier: 0,
        },
      ],
    });
    frameA.entities[0]!.x = 200;
    frameA.entities[0]!.sizeScale = 1.0;

    const frameB = makeWireFrame(12, 193, {
      pvpRuleMode: 'party',
      gravityScale: 0.58,
      partyEvent: frameA.partyEvent,
      crates: [{ ...frameA.crates![0]!, x: 420, y: 210 }],
      pickups: [{ ...frameA.pickups![0]!, x: 540, y: 460 }],
      deployables: [{ ...frameA.deployables![0]!, x: 340, y: 430, aimAngle: 0.4, lifeRatio: 0.8 }],
    });
    // Teleport P1 > 220px to simulate swap_blink.
    frameB.entities[0]!.x = 920;
    frameB.entities[0]!.sizeScale = 1.42;
    frameB.entities[1]!.x = frameA.entities[1]!.x + 40;
    frameB.entities[1]!.sizeScale = 1.4;
    frameA.entities[1]!.sizeScale = 1.0;

    const snapA = buildSnapshotFromWire('iron_pit', bp1, bp2, frameA, 'party');
    const snapB = buildSnapshotFromWire('iron_pit', bp1, bp2, frameB, 'party');

    expect(snapA.rules.pvpRuleMode).toBe('party');
    expect(snapA.gravityScale).toBeCloseTo(0.58, 2);
    expect(snapA.partyEvent?.id).toBe('moon_bounce');

    const mid = interpolateSnapshots(snapA, snapB, 0.5);
    expect(mid.crates[0]!.x).toBeCloseTo(410, 1);
    expect(mid.crates[0]!.y).toBeCloseTo(205, 1);
    expect(mid.pickups[0]!.x).toBeCloseTo(520, 1);
    expect(mid.pickups[0]!.y).toBeCloseTo(440, 1);
    expect(mid.deployables![0]!.x).toBeCloseTo(320, 1);
    expect(mid.deployables![0]!.y).toBeCloseTo(440, 1);
    expect(mid.deployables![0]!.lifeRatio).toBeCloseTo(0.9, 2);
    // Normal movement interpolates sizeScale smoothly.
    expect(mid.entities[1]!.sizeScale).toBeCloseTo(1.2, 2);
    // swap_blink jump (> 220px) snaps cleanly instead of ghost-sliding across the arena.
    expect(mid.entities[0]!.x).toBe(920);
  });
});
