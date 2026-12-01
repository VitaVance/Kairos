import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The updater host layer: what `downloadAndInstall` reports, and what it must
 * refuse to do.
 *
 * The interesting behaviour is not "does it call the plugin" but the contract
 * the UI depends on:
 *
 *   1. `installUpdate` installs the update the *last check* resolved — not a
 *      fresh one. Re-checking would verify a second time and could install a
 *      build the user never agreed to.
 *   2. Asking to install when nothing was found is an error, not a silent
 *      no-op. The panel must be able to say why.
 *   3. Plugin download events map onto the layer's own event type, and the
 *      total arrives on `Started` only — `Progress` carries a chunk length and
 *      nothing else.
 *
 * Everything here runs without Tauri: `isTauri()` gates the bridge, and the
 * plugin module is mocked.
 */

type PluginEvent =
  | { event: 'Started'; data: { contentLength?: number } }
  | { event: 'Progress'; data: { chunkLength: number } }
  | { event: 'Finished' };

/** A fake `check()` result whose download emits the events we hand it. */
function fakeUpdate(version: string, events: PluginEvent[]) {
  return {
    version,
    body: '## 说明\n- 一项',
    downloadAndInstall: vi.fn(async (onEvent: (e: PluginEvent) => void) => {
      for (const e of events) onEvent(e);
    }),
  };
}

function setTauri(on: boolean) {
  if (on) (globalThis as { window?: unknown }).window = { __TAURI_INTERNALS__: {} };
  else (globalThis as { window?: unknown }).window = {};
}

/**
 * Load the module fresh with a stubbed plugin. `vi.resetModules()` matters:
 * the checker keeps the pending update in module scope, and a shared instance
 * would leak state between tests.
 */
async function loadChecker(update: ReturnType<typeof fakeUpdate> | null) {
  vi.resetModules();
  const check = vi.fn(async () => update);
  vi.doMock('@tauri-apps/plugin-updater', () => ({ check }));
  const mod = await import('../src/shell/tauri-update-checker');
  return { checker: mod.createTauriUpdateChecker(), mod, check };
}

afterEach(() => {
  vi.doUnmock('@tauri-apps/plugin-updater');
  setTauri(false);
});

describe('installUpdate', () => {
  it('rejects when no check has found an update', async () => {
    setTauri(true);
    const { checker } = await loadChecker(null);
    await expect(checker.installUpdate(() => {})).rejects.toThrow(/先检查更新/);
  });

  it('installs the update the last check resolved, not a new one', async () => {
    setTauri(true);
    const update = fakeUpdate('0.6.0', [{ event: 'Finished' }]);
    const { checker, check } = await loadChecker(update);

    await checker.fetchManifest({ kind: 'endpoint', url: 'https://example.test/latest.json' });
    await checker.installUpdate(() => {});

    // Exactly one check (the explicit one) and one install of that handle.
    expect(check).toHaveBeenCalledTimes(1);
    expect(update.downloadAndInstall).toHaveBeenCalledTimes(1);
  });

  it('maps Started, Progress and Finished onto the layer event type', async () => {
    setTauri(true);
    const update = fakeUpdate('0.6.0', [
      { event: 'Started', data: { contentLength: 1000 } },
      { event: 'Progress', data: { chunkLength: 400 } },
      { event: 'Progress', data: { chunkLength: 600 } },
      { event: 'Finished' },
    ]);
    const { checker } = await loadChecker(update);
    await checker.fetchManifest({ kind: 'endpoint', url: 'https://example.test/latest.json' });

    const seen: unknown[] = [];
    await checker.installUpdate((e) => seen.push(e));

    expect(seen).toEqual([
      { kind: 'started', contentLength: 1000 },
      { kind: 'progress', chunkLength: 400 },
      { kind: 'progress', chunkLength: 600 },
      { kind: 'installed' },
    ]);
  });

  it('omits contentLength when the server does not send a length', async () => {
    setTauri(true);
    const update = fakeUpdate('0.6.0', [{ event: 'Started', data: {} }, { event: 'Finished' }]);
    const { checker } = await loadChecker(update);
    await checker.fetchManifest({ kind: 'endpoint', url: 'https://example.test/latest.json' });

    const seen: unknown[] = [];
    await checker.installUpdate((e) => seen.push(e));

    // No `contentLength: undefined` key — the panel keys off its presence to
    // decide between a determinate and an indeterminate bar.
    expect(seen[0]).toEqual({ kind: 'started' });
  });
});

describe('fetchManifest', () => {
  it('reports the version but never the release body', async () => {
    setTauri(true);
    const update = fakeUpdate('0.6.0', []);
    const { checker } = await loadChecker(update);

    const outcome = await checker.fetchManifest({
      kind: 'endpoint',
      url: 'https://example.test/latest.json',
    });

    expect(outcome.status).toBe('manifest-read');
    if (outcome.status !== 'manifest-read') return;
    expect(outcome.manifest.version).toBe('0.6.0');
    // The body is GitHub-flavoured Markdown; the panel deliberately does not
    // render it, so the transport must not surface it as `notes`.
    expect(outcome.manifest.notes).toBeUndefined();
    expect(outcome.manifest.releaseUrl).toBeUndefined();
  });

  it('clears a previously pending update when a later check finds none', async () => {
    setTauri(true);
    vi.resetModules();
    let next: ReturnType<typeof fakeUpdate> | null = fakeUpdate('0.6.0', []);
    vi.doMock('@tauri-apps/plugin-updater', () => ({ check: vi.fn(async () => next) }));
    const mod = await import('../src/shell/tauri-update-checker');
    const checker = mod.createTauriUpdateChecker();

    await checker.fetchManifest({ kind: 'endpoint', url: 'https://example.test/latest.json' });
    next = null;
    await checker.fetchManifest({ kind: 'endpoint', url: 'https://example.test/latest.json' });

    // The stale handle must not survive a "you are up to date" result.
    await expect(checker.installUpdate(() => {})).rejects.toThrow(/先检查更新/);
  });

  it('refuses a non-https endpoint before touching the plugin', async () => {
    setTauri(true);
    const { checker, check } = await loadChecker(fakeUpdate('0.6.0', []));
    const outcome = await checker.fetchManifest({ kind: 'endpoint', url: 'http://example.test/x.json' });
    expect(outcome.status).toBe('invalid-source');
    expect(check).not.toHaveBeenCalled();
  });
});
