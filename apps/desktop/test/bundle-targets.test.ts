import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Guards the bundle-target list in `tauri.conf.json`.
 *
 * Tauri writes `latest.json` — the file the in-app updater reads — from the
 * **first** entry in `bundle.targets`. With `["msi", "nsis"]` that meant the
 * updater advertised the MSI, so every update downloaded an installer that
 * cannot replace a perMachine NSIS install: `msiexec` rolls it back with
 * 1603, and the user sees an update that never installs.
 *
 * Two more reasons the MSI does not belong here, both specific to this app:
 *   - `installerHooks` is NSIS-only. The cross-install-mode eviction and the
 *     "keep kairos.db across an uninstall" logic live in
 *     `windows/nsis-hooks.nsh`; an MSI never runs them.
 *   - Shipping two installers for one perMachine app produces two entries in
 *     "Apps & features" and two uninstallers pointing at the same directory.
 *
 * If a second target is ever added, it must not be first, and it must not be a
 * packaging format that ignores the hooks.
 */

const CONF = JSON.parse(
  readFileSync(resolve(__dirname, '../src-tauri/tauri.conf.json'), 'utf8'),
) as {
  bundle?: {
    targets?: unknown;
    createUpdaterArtifacts?: unknown;
    windows?: { nsis?: { installerHooks?: unknown; installMode?: unknown } };
  };
};

describe('bundle targets', () => {
  it('uses NSIS only, so latest.json points at an installer that can upgrade', () => {
    expect(CONF.bundle?.targets).toEqual(['nsis']);
  });

  it('does not list msi anywhere in the targets', () => {
    const targets = CONF.bundle?.targets;
    const list = Array.isArray(targets) ? targets : [targets];
    expect(list).not.toContain('msi');
  });

  it('keeps the updater manifest enabled', () => {
    // Dropping createUpdaterArtifacts would silently disable updates; keeping
    // it asserted means a future edit has to be deliberate.
    expect(CONF.bundle?.createUpdaterArtifacts).toBe(true);
  });

  it('still routes installs through the NSIS hooks that protect the database', () => {
    // Only NSIS runs installerHooks — the reason a second packaging format is
    // not an acceptable substitute.
    expect(CONF.bundle?.windows?.nsis?.installerHooks).toBe('windows/nsis-hooks.nsh');
    expect(CONF.bundle?.windows?.nsis?.installMode).toBe('perMachine');
  });
});
