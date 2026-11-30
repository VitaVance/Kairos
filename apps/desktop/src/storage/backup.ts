import type { SqlDriver } from '@todolist/adapters';

/**
 * Database backup, restore and post-migration integrity checks (ADR 0008 §3).
 *
 * Why this exists: the v6 migration ("one table, one concept") rewrites every
 * task and event row into a new `items` table. There is no undo, so the only
 * safety net is a copy taken before `migrate(driver)` runs. This module is that
 * net. It is deliberately independent of the migration itself so it can ship,
 * be reviewed and be tested before the destructive change.
 *
 * Layering: this lives in the *host app*, not in `@todolist/adapters`, because
 * it touches the filesystem. Adapters only speak the abstract `SqlDriver` port
 * and stay host-agnostic.
 *
 * Node built-ins are imported **dynamically**, never at module top level: this
 * file is reachable from the webview bundle via `storage/index.ts`, and a
 * static `node:fs` import would drag (or stub) a Node module into it. The
 * defaults below are only ever evaluated when no host implementation was
 * injected — i.e. in tests or a Node recovery script, never in the webview
 * (where `createStorage` injects the Tauri bridge, see `./tauri-backup.ts`).
 */

export interface BackupOptions {
  /** The database file's absolute path. */
  readonly dbPath: string;
  /** Target schema version, used to name the backup (`pre-v{N}`). */
  readonly targetVersion: number;
  /** Injected clock, so tests can pin the timestamp. */
  readonly now: () => Date;
  /**
   * File copy. Defaults to `node:fs/promises`'s `copyFile` — correct on a
   * closed file, but the running app cannot use it because SQLite's pool holds
   * the database open. `createStorage` injects the Tauri bridge instead.
   */
  readonly copyFile?: (from: string, to: string) => Promise<void>;
  /**
   * "Does this path already exist?" — used to keep backups unique within the
   * same second. Defaults to a `node:fs` access probe. Tests can supply a set.
   */
  readonly exists?: (path: string) => Promise<boolean>;
}

/**
 * The host's filesystem surface, as the app uses it.
 *
 * `createTauriBackupIo` (see `./tauri-backup.ts`) supplies these from Tauri;
 * tests supply fakes. `backupBeforeMigration` accepts a spread of this plus a
 * version and clock: `backupBeforeMigration({ ...io, targetVersion, now })`.
 */
export interface BackupFileIo {
  /** Absolute path of the live database file. */
  readonly dbPath: string;
  readonly copyFile: (from: string, to: string) => Promise<void>;
  readonly exists?: (path: string) => Promise<boolean>;
}

/**
 * Extra host capabilities the app needs beyond a plain `BackupFileIo`, because
 * SQLite keeps the database open while migrate runs. They are absent in tests,
 * which use a closed file and the `BackupFileIo.copyFile` above.
 */
export interface BackupHostIo extends BackupFileIo {
  /** Close SQLite's pool for `dbPath`, so the file on disk is complete. */
  readonly closeDatabase: () => Promise<void>;
  /** Re-open it afterwards; returns false when the file no longer opens. */
  readonly reopenDatabase: () => Promise<boolean>;
}

/**
 * Node's `fs/promises`, loaded lazily.
 *
 * The specifier is assembled rather than written literally for two reasons:
 * (1) `String.fromCharCode` keeps Vite from statically resolving it and
 * emitting "node:fs/promises externalized" warnings for a Node-only branch of
 * a webview bundle; (2) the type check for a computed dynamic import still
 * yields the real module type via the cast below. These defaults run only in
 * Node (tests / recovery tooling) — the app always injects `tauri-backup.ts`.
 */
async function nodeFs(): Promise<typeof import('node:fs/promises')> {
  const specifier = 'node:' + 'fs/promises';
  return (await import(/* @vite-ignore */ specifier)) as typeof import('node:fs/promises');
}

/** Default copy: Node's `fs/promises.copyFile`, loaded lazily. */
async function defaultCopyFile(from: string, to: string): Promise<void> {
  const { copyFile } = await nodeFs();
  await copyFile(from, to);
}

/** Default existence probe: Node's `fs/promises.access`. */
async function defaultExists(path: string): Promise<boolean> {
  const { access } = await nodeFs();
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * `2026-11-30T09:33:12.456Z` → `2026-11-30T09-33-12-456Z`.
 *
 * Two properties matter:
 * - **A Windows filename cannot contain `:`.** Replacing them with `-` is the
 *   minimum needed to create the file at all.
 * - **Lexicographic order must match chronological order.** `toISOString()`
 *   always emits fixed-width fields, and the trailing `Z` stays glued to the
 *   milliseconds, so a plain string sort of `pre-v6-…bak` files lists
 *   oldest → newest — what someone restoring by hand will assume.
 */
export function timestampForFileName(date: Date): string {
  return date.toISOString().replaceAll(':', '-');
}

/** `todolist.db` + v6 + t → `todolist.db.pre-v6-{stamp}.bak`. */
export function backupFileName(dbPath: string, targetVersion: number, date: Date): string {
  return `${dbPath}.pre-v${targetVersion}-${timestampForFileName(date)}.bak`;
}

/**
 * Copy the database next to itself as `todolist.db.pre-v{N}-{ISO}.bak`, and
 * return that path.
 *
 * Never overwrites an existing backup: when the chosen name is already taken
 * (two boots within the same millisecond, or a clock that went backwards),
 * `-1`, `-2`, … is appended before `.bak`. Suffixing before the extension
 * rather than after keeps every backup matching the `pre-v{N}-*` shape, so a
 * future "list backups" scan needs no special case for duplicates.
 *
 * Throws if the copy fails: the caller (`createStorage`) treats that as
 * "abort this start", never "continue without a net".
 */
export async function backupBeforeMigration(options: BackupOptions): Promise<string> {
  const copy = options.copyFile ?? defaultCopyFile;
  const exists = options.exists ?? defaultExists;
  const base = backupFileName(options.dbPath, options.targetVersion, options.now());
  const stem = base.slice(0, -'.bak'.length);

  for (let suffix = 0; ; suffix += 1) {
    const candidate = suffix === 0 ? base : `${stem}-${suffix}.bak`;
    if (await exists(candidate)) continue;
    await copy(options.dbPath, candidate);
    return candidate;
  }
}

/**
 * Overwrite `dbPath` with the contents of `backupPath`.
 *
 * The backup file is **not** deleted: it is the audit trail of what the
 * database looked like before the migration. A restore that destroys its own
 * evidence is the exact bug this module exists to prevent.
 *
 * Same caveat as backup: the running app must not use a plain file copy while
 * SQLite holds the database open, so `createStorage` restores through the Tauri
 * bridge instead. This plain-copy version is what integration tests and any
 * offline recovery tool use.
 */
export async function restoreFromBackup(
  backupPath: string,
  dbPath: string,
  copyFile: (from: string, to: string) => Promise<void> = defaultCopyFile,
): Promise<void> {
  await copyFile(backupPath, dbPath);
}

/** What a successful migration must have produced, in item terms. */
export interface IntegrityExpectation {
  /** Expected number of rows in `items`. */
  readonly expectedItemCount: number;
  /** Every id that exists in `lists`; each item's `list_id` must be one of them. */
  readonly expectedListIds: readonly string[];
}

/**
 * Post-migration assertions (ADR 0008 §3.3). Throws on the first violation; the
 * caller restores the backup and refuses to enter the app.
 *
 * Three independent checks, because each fails for a different reason:
 * 1. **Count** — did the backfill miss (or duplicate) rows?
 * 2. **Readability** — the `SELECT *` itself is the test: a row the migration
 *    wrote but cannot read back is a corrupt database a COUNT reports as fine.
 *    A null `id` also means the row "exists" but cannot be identified.
 * 3. **References** — a non-null `list_id` must be one of `expectedListIds` (the
 *    ids actually present in `lists`). This is checked against the caller's
 *    snapshot rather than a `SELECT ... FROM lists` join so the assertion stays
 *    a pure function of the driver plus its expectation (and does not depend on
 *    `PRAGMA foreign_keys`, which is per-session).
 *
 *    A **null** `list_id` is legitimate, not a failure: `items.list_id` is
 *    nullable (ADR 0008 §2.2) precisely because `events.list_id` is (`ON DELETE
 *    SET NULL`), so deleting a list leaves list-less events behind. Treating
 *    null as corruption would make the assertion fire on a healthy database —
 *    and the tempting "fix" is to drop those rows from the expectation, which
 *    turns real data loss into a passing check.
 */
export async function assertMigrationIntegrity(
  driver: SqlDriver,
  expectation: IntegrityExpectation,
): Promise<void> {
  const rows = await driver.query<{ id?: unknown; list_id?: unknown }>('SELECT * FROM items');

  if (rows.length !== expectation.expectedItemCount) {
    throw new Error(
      `迁移完整性校验失败：items 应有 ${expectation.expectedItemCount} 条，实际 ${rows.length} 条。`,
    );
  }

  for (const [index, row] of rows.entries()) {
    if (row === null || typeof row !== 'object' || row.id === null || row.id === undefined) {
      throw new Error(`迁移完整性校验失败：第 ${index + 1} 条条目无法读出（缺少 id）。`);
    }
  }

  const listIds = new Set(expectation.expectedListIds);
  for (const row of rows) {
    // null 合法（无清单的日程）；只有「有值但指向不存在的清单」才是问题。
    if (row.list_id === null || row.list_id === undefined) continue;
    const listId = row.list_id as string;
    if (!listIds.has(listId)) {
      throw new Error(
        `迁移完整性校验失败：条目 ${String(row.id)} 指向不存在的清单 ${listId}。`,
      );
    }
  }
}
