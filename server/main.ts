import { createBattleServer } from './index';

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3210);

createBattleServer(HOST, PORT)
  .then((handle) => {
    console.log(`[battle-machine-ws] listening on http://${HOST}:${handle.port} (ws path /ws)`);
    const shutdown = () => {
      void handle.close().finally(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  })
  .catch((err) => {
    console.error('[battle-machine-ws] failed to start:', err);
    process.exit(1);
  });
