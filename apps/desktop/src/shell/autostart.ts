import { isTauri } from '../host';

/**
 * Boot-at-login bridge.
 *
 * The switch is a *machine* preference, not business data, so it lives in
 * `localStorage` beside the theme and palette rather than in SQLite. The
 * authoritative state is still the OS: on mount we ask the plugin, and only
 * write back when the user flips the switch. That keeps a stale localStorage
 * value from lying about whether login launch is actually on.
 *
 * Outside the Tauri webview (`pnpm dev` in a browser) there is no OS entry to
 * manage, so every call is a no-op and `available` is false. Callers render the
 * row as disabled instead of pretending it works.
 */

/** Must match `AUTOSTART_ARG` in `src-tauri/src/lib.rs`. */
export const AUTOSTART_ARG = '--autostart';
export const AUTOSTART_STORAGE_KEY = 'kairos.autostart';

export const autostartAvailable = isTauri();

/**
 * The plugin loads lazily so the browser build never pulls the native bridge
 * into the initial bundle (same reason as the SQL driver).
 */
async function plugin() {
  const { isEnabled, enable, disable } = await import('@tauri-apps/plugin-autostart');
  return { isEnabled, enable, disable };
}

/** Whether the OS currently launches us at login. False in a browser. */
export async function isAutostartEnabled(): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    const { isEnabled } = await plugin();
    return await isEnabled();
  } catch (error) {
    // A plugin/permission failure must not brick the settings pane; report
    // "off" so the switch reflects something the user can act on.
    console.error('[autostart] 读取失败', error);
    return false;
  }
}

/** Turn login launch on or off. Returns the state the OS ended up in. */
export async function setAutostartEnabled(enabled: boolean): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    const { enable, disable } = await plugin();
    if (enabled) await enable();
    else await disable();
    // Re-read instead of trusting the call: the OS is the source of truth.
    return await isAutostartEnabled();
  } catch (error) {
    console.error('[autostart] 写入失败', error);
    return isAutostartEnabled();
  }
}

/**
 * True when this process was launched by the login entry (`<exe> --autostart`),
 * so the shell can start in the tray instead of popping the window.
 */
export function launchedAtLogin(): boolean {
  if (typeof window === 'undefined') return false;
  // The webview exposes the process argv; guard because browsers do not.
  const argv = (window as { __TAURI_INTERNALS__?: { args?: string[] } }).__TAURI_INTERNALS__?.args;
  return Array.isArray(argv) && argv.includes(AUTOSTART_ARG);
}
