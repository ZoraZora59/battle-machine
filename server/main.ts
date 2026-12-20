import { createBattleServer } from './index';

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3210);
const FORCE_EXIT_MS = 5000;

let activeClose: (() => Promise<void>) | null = null;
let shuttingDown = false;

function triggerShutdown(reason: string, exitCode: number): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[battle-machine-ws] shutting down (${reason})...`);

  const forceTimer = setTimeout(() => {
    console.error('[battle-machine-ws] forced exit after timeout');
    process.exit(exitCode || 1);
  }, FORCE_EXIT_MS);
  forceTimer.unref?.();

  const closeWork = activeClose ? activeClose() : Promise.resolve();
  void closeWork
    .catch((err) => {
      console.error('[battle-machine-ws] error during shutdown:', err);
    })
    .finally(() => {
      clearTimeout(forceTimer);
      process.exit(exitCode);
    });
}

process.on('uncaughtException', (err) => {
  console.error('[battle-machine-ws] uncaughtException:', err);
  triggerShutdown('uncaughtException', 1);
});

process.on('unhandledRejection', (reason) => {
  console.error('[battle-machine-ws] unhandledRejection:', reason);
});

process.on('SIGINT', () => triggerShutdown('SIGINT', 0));
process.on('SIGTERM', () => triggerShutdown('SIGTERM', 0));

createBattleServer(HOST, PORT)
  .then((handle) => {
    activeClose = () => handle.close();
    console.log(`[battle-machine-ws] listening on http://${HOST}:${handle.port} (ws path /ws)`);
  })
  .catch((err) => {
    console.error('[battle-machine-ws] failed to start:', err);
    process.exit(1);
  });
