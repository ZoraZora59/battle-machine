#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const entryFile = path.join(__dirname, 'balance-eval.ts');
const tmpFile = path.join(repoRoot, `.balance-eval.${process.pid}.tmp.mjs`);

function cleanup() {
  try {
    rmSync(tmpFile, { force: true });
  } catch {
    // Ignore cleanup errors.
  }
}

process.on('SIGINT', () => {
  cleanup();
  process.exit(130);
});
process.on('SIGTERM', () => {
  cleanup();
  process.exit(143);
});

let exitCode = 0;
try {
  await build({
    entryPoints: [entryFile],
    outfile: tmpFile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    tsconfig: path.join(repoRoot, 'tsconfig.json'),
    logLevel: 'warning',
  });

  const run = spawnSync(process.execPath, [tmpFile, ...process.argv.slice(2)], {
    cwd: repoRoot,
    stdio: 'inherit',
  });

  if (run.error) {
    console.error('[balance:eval] Failed to execute bundled script:', run.error);
    exitCode = 1;
  } else {
    exitCode = run.status ?? 1;
  }
} catch (err) {
  console.error('[balance:eval] Bundle/run error:', err);
  exitCode = 1;
} finally {
  cleanup();
}

process.exit(exitCode);
