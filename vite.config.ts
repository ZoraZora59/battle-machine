import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';

const fromRoot = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));

export default defineConfig({
  base: './',
  resolve: {
    alias: {
      '@shared': fromRoot('./src/shared'),
      '@engine': fromRoot('./src/engine'),
      '@render': fromRoot('./src/render'),
      '@ui': fromRoot('./src/ui'),
    },
  },
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/ws': { target: 'http://127.0.0.1:3210', ws: true },
      '/health': { target: 'http://127.0.0.1:3210' },
    },
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    assetsInlineLimit: 4096,
  },
});
