import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Tauri expects a fixed dev-server port (1420 by default) so the Rust shell
// can wait for it on startup. We also strictly forbid port-bumping — if 1420
// is busy, fail loudly rather than silently moving to 1421 (which would
// leave the shell pointed at nothing).
const TAURI_DEV_HOST = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react()],
  // Relative base so the built index.html works when opened via file:// too.
  base: './',
  // Tauri picks up the artifact from `dist/` and embeds it in the bundle —
  // this matches the `frontendDist` field in src-tauri/tauri.conf.json.
  clearScreen: false,
  server: {
    // Use Tauri's conventional port so `npm run tauri dev` finds the dev
    // server without configuration. Plain `npm run dev` (no Tauri) keeps
    // working — the port is a setting, not a Tauri requirement.
    port: 1420,
    strictPort: true,
    host: TAURI_DEV_HOST || false,
    hmr: TAURI_DEV_HOST
      ? { protocol: 'ws', host: TAURI_DEV_HOST, port: 1421 }
      : undefined,
    open: false,
    watch: {
      // Don't trigger Vite HMR when Rust code changes — the Tauri CLI
      // already handles those rebuilds on its own.
      ignored: ['**/src-tauri/**'],
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    // Some hosts (notably the sandbox running our automation) reject
    // recursive unlink on the dist tree. Skip the auto-empty step and
    // overwrite individual files instead — the bundle is small.
    emptyOutDir: false,
  },
});
