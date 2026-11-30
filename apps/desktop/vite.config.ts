import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolveAppVersion } from './src/shell/version';

/**
 * The Tauri config directory. It is also the base for the `version` field's
 * file references: Tauri resolves them against the directory holding
 * `tauri.conf.json`, so `../package.json` means `apps/desktop/package.json`.
 */
const TAURI_DIR = fileURLToPath(new URL('./src-tauri/', import.meta.url));

/**
 * The app version shown by the update panel.
 *
 * Read from the Tauri config (the single source of truth that also drives the
 * installer's `ProductVersion`) rather than hardcoded in TypeScript. Without
 * this the panel would compare every release against a stale literal and could
 * report "already up to date" forever.
 *
 * `version` there is a *reference* (`"../package.json"`), not a literal.
 * `resolveAppVersion` follows it the same way Tauri does and throws on a
 * missing file or a non-semver result, so a broken reference fails the build
 * instead of silently baking a path into the bundle (P0-9).
 */
const tauriConfig = JSON.parse(
  readFileSync(fileURLToPath(new URL('./src-tauri/tauri.conf.json', import.meta.url)), 'utf8'),
) as { version: string; plugins?: { updater?: { endpoints?: string | string[] } } };

const APP_VERSION = resolveAppVersion(tauriConfig.version, (path) =>
  readFileSync(resolve(TAURI_DIR, path), 'utf8'),
);

/**
 * The release feed the update panel checks.
 *
 * Read from `plugins.updater.endpoints` — the same value the Tauri updater
 * plugin itself uses — rather than from an env var the build never set. That
 * mismatch is why a shipped build told users "尚未配置更新源" and then printed
 * a tauri.conf.json key path at them: the endpoint was configured, but the
 * frontend never saw it.
 */
const UPDATE_ENDPOINT = (() => {
  const endpoints = tauriConfig.plugins?.updater?.endpoints;
  const first = Array.isArray(endpoints) ? endpoints[0] : endpoints;
  return typeof first === 'string' ? first : '';
})();

// Tauri expects a fixed port and a relative base for the packaged webview.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    fs: {
      /*
       * 工作区源码在仓库根之外的本包目录里，但它属于同一个 pnpm workspace。
       * 默认的 fs 白名单只放开项目根，某些 pnpm 布局下会让 monorepo 里的
       * 包解析到**旧的预打包副本** —— 症状是改了 `packages/core` 的源码，
       * 浏览器里跑的还是上一次的版本，而且没有任何报错。
       *
       * 放开仓库根是本地开发的安全边界内改动：这些文件本来就是本机的。
       */
      allow: [resolve(TAURI_DIR, '..', '..', '..')],
    },
  },
  envPrefix: ['VITE_', 'TAURI_'],
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(APP_VERSION),
    'import.meta.env.VITE_UPDATE_ENDPOINT': JSON.stringify(UPDATE_ENDPOINT),
  },
  build: { target: 'es2022', sourcemap: true },
});
