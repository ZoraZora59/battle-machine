import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createBattleServer, type BattleServerHandle } from '../../server/index';
import { RoomManager, type ClientSocketLike } from '../../server/roomManager';
import {
  PRESET_BLUEPRINTS,
  buildSnapshotFromWire,
  cloneBlueprint,
  createNeutralInput,
  interpolateSnapshots,
  normalizeRoomCode,
  sanitizeBlueprint,
  sanitizeInput,
  toWireFrame,
  type ClientMessage,
  type GameSnapshot,
  type ServerMessage,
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
}

function sendMsg(manager: RoomManager, sock: MockSocket, msg: ClientMessage): void {
  manager.handleMessage(sock, JSON.stringify(msg));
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

let activeServer: BattleServerHandle | null = null;

afterEach(async () => {
  if (activeServer) {
    await activeServer.close();
    activeServer = null;
  }
});

describe('online protocol sanitization & interpolation', () => {
  it('normalizes room codes and sanitizes malformed blueprints/inputs safely', () => {
    expect(normalizeRoomCode(' ab-9k!2 ')).toBe('AB9K');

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

  it('rebuilds snapshot from wire frame and interpolates entity/projectile positions', () => {
    const bp1 = cloneBlueprint(PRESET_BLUEPRINTS[0]!);
    const bp2 = cloneBlueprint(PRESET_BLUEPRINTS[1]!);
    const session = createGameSession();
    const s1 = session.start({
      mode: 'pvp',
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      playerBlueprint: bp1,
      opponentBlueprint: bp2,
      seed: 42,
    });
    const wf1 = toWireFrame(s1, [], []);
    const reconstructed1: GameSnapshot = buildSnapshotFromWire('iron_pit', bp1, bp2, wf1);
    expect(reconstructed1.entities[0]!.blueprint.id).toBe(bp1.id);
    expect(reconstructed1.entities[1]!.blueprint.id).toBe(bp2.id);

    const moved: GameSnapshot = {
      ...reconstructed1,
      entities: reconstructed1.entities.map((e, i) => (i === 0 ? { ...e, x: e.x + 20 } : e)),
    };
    const mid = interpolateSnapshots(reconstructed1, moved, 0.5);
    expect(mid.entities[0]!.x).toBeCloseTo(reconstructed1.entities[0]!.x + 10, 4);
  });
});

describe('RoomManager lobby state machine', () => {
  it('enforces create/join/full/invalid/host-arena-reset rules', () => {
    const manager = new RoomManager();
    const s1 = new MockSocket();
    const s2 = new MockSocket();
    const s3 = new MockSocket();

    sendMsg(manager, s1, {
      type: 'create_room',
      arenaId: 'iron_pit',
      blueprint: PRESET_BLUEPRINTS[0]!,
    });
    const joined1 = s1.last('room_joined');
    expect(joined1?.seat).toBe('p1');
    const code = joined1!.room.code;
    expect(code).toMatch(/^[A-Z0-9]{4}$/);

    // Invalid code rejected
    sendMsg(manager, s2, { type: 'join_room', code: 'ZZZZ', blueprint: PRESET_BLUEPRINTS[1]! });
    expect(s2.last('error')?.code).toBe('ROOM_NOT_FOUND');

    // Join succeeds
    sendMsg(manager, s2, { type: 'join_room', code, blueprint: PRESET_BLUEPRINTS[1]! });
    expect(s2.last('room_joined')?.seat).toBe('p2');

    // Third player rejected
    sendMsg(manager, s3, { type: 'join_room', code, blueprint: PRESET_BLUEPRINTS[2]! });
    expect(s3.last('error')?.code).toBe('ROOM_FULL');

    // Ready then host switches arena -> resets ready
    sendMsg(manager, s1, { type: 'set_ready', ready: true });
    expect(s1.last('room_state')?.room.players.p1?.ready).toBe(true);
    sendMsg(manager, s1, { type: 'set_arena', arenaId: 'mech_dock' });
    const afterArena = s2.last('room_state')?.room;
    expect(afterArena?.arenaId).toBe('mech_dock');
    expect(afterArena?.players.p1?.ready).toBe(false);

    // Non-host cannot switch arena
    sendMsg(manager, s2, { type: 'set_arena', arenaId: 'gear_furnace' });
    expect(s1.last('room_state')?.room.arenaId).toBe('mech_dock');

    // Blueprint update syncs to opponent
    const customBp = cloneBlueprint(PRESET_BLUEPRINTS[2]!);
    customBp.name = '联机战狼';
    sendMsg(manager, s2, { type: 'update_blueprint', blueprint: customBp });
    expect(s1.last('room_state')?.room.players.p2?.blueprint.name).toBe('联机战狼');

    manager.dispose();
  });
});

describe('WebSocket authoritative battle integration', () => {
  it('runs countdown, 30Hz sync, shield/movement/fire invariants, disconnect win, and rematch', async () => {
    activeServer = await createBattleServer('127.0.0.1', 0);
    const port = activeServer.port;

    const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { ok: boolean };
    expect(healthJson.ok).toBe(true);

    const c1 = await openWs(port);
    const c2 = await openWs(port);

    try {
      const joined1P = waitForMessage(c1, (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined');
      wsSend(c1, { type: 'create_room', arenaId: 'iron_pit', blueprint: PRESET_BLUEPRINTS[0]! });
      const joined1 = await joined1P;
      const roomCode = joined1.room.code;

      const joined2P = waitForMessage(c2, (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined');
      wsSend(c2, { type: 'join_room', code: roomCode, blueprint: PRESET_BLUEPRINTS[1]! });
      await joined2P;

      const matchStart1P = waitForMessage(c1, (m): m is Extract<ServerMessage, { type: 'match_start' }> => m.type === 'match_start');
      const matchStart2P = waitForMessage(c2, (m): m is Extract<ServerMessage, { type: 'match_start' }> => m.type === 'match_start');
      wsSend(c1, { type: 'set_ready', ready: true });
      wsSend(c2, { type: 'set_ready', ready: true });
      const [ms1, ms2] = await Promise.all([matchStart1P, matchStart2P]);
      expect(ms1.match.roomCode).toBe(roomCode);
      expect(ms2.match.seed).toBe(ms1.match.seed);

      // Wait until countdown completes and playing phase starts.
      const playingFrameP = waitForMessage(
        c1,
        (m): m is Extract<ServerMessage, { type: 'frame' }> =>
          m.type === 'frame' && m.frame.phase === 'playing',
        4500,
      );
      const firstPlay = await playingFrameP;
      const startP1X = firstPlay.frame.entities.find((e) => e.team === 'player')!.x;
      expect(firstPlay.frame.entities.every((e) => e.reserveAmmo === 0 && e.maxShieldCharges === 3)).toBe(true);

      // P1 moves right and fires; P2 pops shield.
      wsSend(c1, {
        type: 'input',
        seq: 1,
        input: { ...createNeutralInput(), right: true, firePrimary: true, aimAngle: 0 },
      });
      wsSend(c2, {
        type: 'input',
        seq: 1,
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
      const p2AfterShield = actionFrame.frame.entities.find((e) => e.team === 'p2')!;
      expect(p2AfterShield.shieldCharges).toBe(2);
      expect(actionFrame.frame.entities.every((e) => e.reserveAmmo === 0)).toBe(true);

      // Disconnect P2 mid-match -> P1 immediately wins by disconnect.
      const end1P = waitForMessage(
        c1,
        (m): m is Extract<ServerMessage, { type: 'match_end' }> => m.type === 'match_end',
        2500,
      );
      c2.close();
      const end1 = await end1P;
      expect(end1.winner).toBe('player');
      expect(end1.endReason).toBe('disconnect');

      // Also verify rematch flow inside a fresh room (c1 + c3).
      const c3 = await openWs(port);
      try {
        const j3P = waitForMessage(c3, (m): m is Extract<ServerMessage, { type: 'room_joined' }> => m.type === 'room_joined');
        wsSend(c3, { type: 'join_room', code: roomCode, blueprint: PRESET_BLUEPRINTS[2]! });
        await j3P;

        const msP = waitForMessage(c1, (m): m is Extract<ServerMessage, { type: 'match_start' }> => m.type === 'match_start');
        wsSend(c1, { type: 'set_ready', ready: true });
        wsSend(c3, { type: 'set_ready', ready: true });
        await msP;
      } finally {
        c3.close();
      }
    } finally {
      c1.close();
      c2.close();
    }
  }, 15000);
});
