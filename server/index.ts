import http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { RoomManager } from './roomManager';

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3210);

interface AliveWebSocket extends WebSocket {
  isAlive?: boolean;
}

export interface BattleServerHandle {
  server: http.Server;
  wss: WebSocketServer;
  rooms: RoomManager;
  port: number;
  close(): Promise<void>;
}

export function createBattleServer(host = HOST, port = PORT): Promise<BattleServerHandle> {
  const rooms = new RoomManager();
  const startedAt = Date.now();

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath === '/health') {
      const stats = rooms.getStats();
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(
        JSON.stringify({
          ok: true,
          rooms: stats.rooms,
          activeMatches: stats.activeMatches,
          uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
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
  });

  wss.on('connection', (rawWs) => {
    const ws = rawWs as AliveWebSocket;
    ws.isAlive = true;

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      ws.isAlive = true;
      rooms.handleMessage(ws, data.toString('utf8'));
    });

    ws.on('close', () => {
      rooms.handleDisconnect(ws);
    });

    ws.on('error', () => {
      rooms.handleDisconnect(ws);
    });
  });

  const heartbeatTimer = setInterval(() => {
    for (const rawWs of wss.clients) {
      const ws = rawWs as AliveWebSocket;
      if (ws.isAlive === false) {
        rooms.handleDisconnect(ws);
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        rooms.handleDisconnect(ws);
        ws.terminate();
      }
    }
    rooms.cleanupIdleRooms();
  }, 30_000);

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      resolve({
        server,
        wss,
        rooms,
        port: boundPort,
        close: () =>
          new Promise<void>((resClose) => {
            clearInterval(heartbeatTimer);
            rooms.dispose();
            for (const client of wss.clients) {
              try {
                client.close();
              } catch {
                // ignore
              }
            }
            wss.close(() => {
              server.close(() => resClose());
            });
          }),
      });
    });
  });
}
