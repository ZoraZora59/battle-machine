import http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { RoomManager } from './roomManager';

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3210);
const DEFAULT_MAX_CONNECTIONS = 250;
const DEFAULT_MAX_CONNECTIONS_PER_IP = 12;
const DEFAULT_MAX_ROOMS_PER_IP = 6;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 10_000;
const SHUTDOWN_FORCE_TERMINATE_MS = 300;

interface AliveWebSocket extends WebSocket {
  isAlive?: boolean;
  lastPingSentAt?: number;
  clientIp?: string;
  cleanedUp?: boolean;
}

export interface BattleServerOptions {
  allowedOrigins?: string[];
  maxConnections?: number;
  maxConnectionsPerIp?: number;
  maxRoomsPerIp?: number;
  heartbeatIntervalMs?: number;
  idleTimeoutMs?: number;
  trustProxy?: boolean;
}

export interface BattleServerHandle {
  server: http.Server;
  wss: WebSocketServer;
  rooms: RoomManager;
  port: number;
  close(): Promise<void>;
}

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, '').toLowerCase();
}

function parseAllowedOrigins(raw: string | undefined): Set<string> | null {
  if (!raw || !raw.trim()) return null;
  const list = raw
    .split(',')
    .map(normalizeOrigin)
    .filter((entry) => entry.length > 0);
  return list.length > 0 ? new Set(list) : null;
}

function getClientIp(req: http.IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    const first = raw?.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress || 'unknown';
}

function toMb(bytes: number): number {
  return Math.round((bytes / (1024 * 1024)) * 10) / 10;
}

export function createBattleServer(
  host = HOST,
  port = PORT,
  options: BattleServerOptions = {},
): Promise<BattleServerHandle> {
  const maxConnections = options.maxConnections ?? DEFAULT_MAX_CONNECTIONS;
  const maxConnectionsPerIp = options.maxConnectionsPerIp ?? DEFAULT_MAX_CONNECTIONS_PER_IP;
  const maxRoomsPerIp = options.maxRoomsPerIp ?? DEFAULT_MAX_ROOMS_PER_IP;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const trustProxy = options.trustProxy ?? process.env.TRUST_PROXY === '1';

  const allowedOrigins =
    options.allowedOrigins !== undefined
      ? options.allowedOrigins.length > 0
        ? new Set(options.allowedOrigins.map(normalizeOrigin).filter(Boolean))
        : null
      : parseAllowedOrigins(process.env.ALLOWED_ORIGINS);

  const rooms = new RoomManager({
    maxRoomsPerOwner: maxRoomsPerIp,
    idleTimeoutMs: options.idleTimeoutMs,
  });
  const startedAt = Date.now();
  const ipCounts = new Map<string, number>();

  const decrementIp = (ip: string): void => {
    const next = (ipCounts.get(ip) ?? 0) - 1;
    if (next <= 0) {
      ipCounts.delete(ip);
    } else {
      ipCounts.set(ip, next);
    }
  };

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath === '/health') {
      const stats = rooms.getStats();
      const mem = process.memoryUsage();
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(
        JSON.stringify({
          ok: true,
          rooms: stats.rooms,
          activeMatches: stats.activeMatches,
          connections: wss.clients.size,
          maxConnections,
          uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
          memory: {
            rssMb: toMb(mem.rss),
            heapUsedMb: toMb(mem.heapUsed),
            heapTotalMb: toMb(mem.heapTotal),
          },
        }),
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'not_found' }));
  });

  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 64 * 1024,
    verifyClient: (info, callback) => {
      if (allowedOrigins) {
        const originHeader = info.req.headers.origin;
        const normalized =
          typeof originHeader === 'string' && originHeader.trim()
            ? normalizeOrigin(originHeader)
            : '';
        if (!normalized || !allowedOrigins.has(normalized)) {
          callback(false, 403, 'Origin not allowed');
          return;
        }
      }

      if (wss.clients.size >= maxConnections) {
        callback(false, 503, 'Server full');
        return;
      }

      const ip = getClientIp(info.req, trustProxy);
      if ((ipCounts.get(ip) ?? 0) >= maxConnectionsPerIp) {
        callback(false, 429, 'Too many connections');
        return;
      }

      callback(true);
    },
  });

  const cleanupSocket = (ws: AliveWebSocket): void => {
    if (ws.cleanedUp) return;
    ws.cleanedUp = true;
    rooms.handleDisconnect(ws);
    if (ws.clientIp) {
      decrementIp(ws.clientIp);
    }
  };

  wss.on('connection', (rawWs, req) => {
    const ws = rawWs as AliveWebSocket;
    const ip = getClientIp(req, trustProxy);
    ws.isAlive = true;
    ws.clientIp = ip;
    ws.cleanedUp = false;
    ipCounts.set(ip, (ipCounts.get(ip) ?? 0) + 1);
    rooms.setSocketOwner(ws, ip);

    // Trigger an immediate protocol-level ping to populate lobby RTT without clock skew.
    ws.lastPingSentAt = performance.now();
    try {
      ws.ping();
    } catch {
      // handled on heartbeat/close
    }

    ws.on('pong', () => {
      ws.isAlive = true;
      if (typeof ws.lastPingSentAt === 'number') {
        const rtt = Math.max(0, Math.round(performance.now() - ws.lastPingSentAt));
        rooms.setSeatPing(ws, rtt);
      }
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      ws.isAlive = true;
      rooms.handleMessage(ws, data.toString('utf8'));
    });

    ws.on('close', () => {
      cleanupSocket(ws);
    });

    ws.on('error', () => {
      cleanupSocket(ws);
    });
  });

  const heartbeatTimer = setInterval(() => {
    for (const rawWs of wss.clients) {
      const ws = rawWs as AliveWebSocket;
      if (ws.isAlive === false) {
        cleanupSocket(ws);
        try {
          ws.terminate();
        } catch {
          // ignore
        }
        continue;
      }
      ws.isAlive = false;
      ws.lastPingSentAt = performance.now();
      try {
        ws.ping();
      } catch {
        cleanupSocket(ws);
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
    }
    rooms.cleanupIdleRooms();
  }, heartbeatIntervalMs);
  heartbeatTimer.unref?.();

  let closePromise: Promise<void> | null = null;

  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    closePromise = new Promise<void>((resClose) => {
      clearInterval(heartbeatTimer);
      rooms.dispose();
      ipCounts.clear();

      for (const client of wss.clients) {
        try {
          client.close(1001, 'Server shutting down');
        } catch {
          try {
            client.terminate();
          } catch {
            // ignore
          }
        }
      }

      const forceTimer = setTimeout(() => {
        for (const client of wss.clients) {
          try {
            client.terminate();
          } catch {
            // ignore
          }
        }
        server.closeAllConnections?.();
      }, SHUTDOWN_FORCE_TERMINATE_MS);
      forceTimer.unref?.();

      wss.close(() => {
        server.closeAllConnections?.();
        server.close(() => {
          clearTimeout(forceTimer);
          resClose();
        });
      });
    });
    return closePromise;
  };

  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      clearInterval(heartbeatTimer);
      reject(err);
    };
    server.once('error', onError);
    server.listen(port, host, () => {
      server.removeListener('error', onError);
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      resolve({
        server,
        wss,
        rooms,
        port: boundPort,
        close,
      });
    });
  });
}
