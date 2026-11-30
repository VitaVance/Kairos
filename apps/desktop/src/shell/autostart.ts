import { isTauri } from '../host';

/**
 * Boot-at-login bridge.
 *
 * The OS is the source of truth, not local storage: every read asks the Rust
 * command, every write reports back what the registry actually holds. Storing a
 * mirror in `localStorage` would only give us a value that can disagree with
 * reality — e.g. the user removed the entry via Task Manager — so there is no
 * cache here.
 *
 * Outside the Tauri webview (`pnpm dev` in a browser) there is no registry to
 * touch; every call resolves to "off" and the settings row renders disabled.
 *
 * The registry mechanics live in `src-tauri/src/autostart.rs` — this module is
 * only the transport. Do not re-derive the command names: they are the four
 * entries in that file's `#[tauri::command]` list.
 */

export const autostartAvailable = isTauri();

/** The Rust commands are thin; failures come back as rejected promises. */
async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

/** Whether the registry currently launches us at login. False in a browser. */
export async function isAutostartEnabled(): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    return await call<boolean>('autostart_enabled');
  } catch (error) {
    // A read failure must not brick the pane. Report off so the switch shows
    // something the user can act on; the console keeps the real reason.
    console.error('[autostart] 读取失败', error);
    return false;
  }
}

/**
 * Turn login launch on or off. Resolves to the state the registry ended up in,
 * or rejects with a message the settings row can show.
 *
 * Rejections are propagated on purpose — the caller needs to tell the user why
 * the switch bounced back, instead of silently flipping it.
 */
export async function setAutostartEnabled(enabled: boolean): Promise<boolean> {
  if (!isTauri()) return false;
  return call<boolean>('set_autostart', { enabled });
}

/**
 * True when this process was launched by the login entry (`<exe> --autostart`).
 *
 * Tauri 2 does **not** expose argv to the webview — `__TAURI_INTERNALS__` has
 * `invoke`/`plugins`/`ipc` but no `args`, and `plugin-process` is not installed.
 * The Rust side reads `std::env::args()` and answers through this command. The
 * window is also hidden there before the webview paints, so this is for UI
 * decisions only, never for the "stay in tray" behaviour itself.
 */
export async function launchedAtLogin(): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    return await call<boolean>('launched_at_login');
  } catch (error) {
    console.error('[autostart] 无法判断启动来源', error);
    return false;
  }
}
