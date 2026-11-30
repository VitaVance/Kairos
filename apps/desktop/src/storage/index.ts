import { MemoryUnitOfWork, SqliteUnitOfWork, migrate, migrations } from '@todolist/adapters';
import type { SqlDriver } from '@todolist/adapters';
import type { IdGenerator, UnitOfWork } from '@todolist/core';
import { assertMigrationIntegrity, backupBeforeMigration, restoreFromBackup } from './backup';
import type { BackupHostIo } from './backup';
import { createTauriBackupIo } from './tauri-backup';
import { createTauriSqlDriver, isTauri } from './tauri-sql-driver';

/**
 * How this process stores data.
 *
 * - `sqlite` — a real file in the Tauri app-config dir (`todolist.db`).
 * - `memory` — the in-memory adapter, for `pnpm dev` in a plain browser.
 */
export type StorageMode = 'sqlite' | 'memory';

export interface StorageHandle {
  readonly uow: UnitOfWork;
  readonly mode: StorageMode;
  /** Release native resources; a no-op for the in-memory adapter. */
  readonly close: () => Promise<void>;
}

/**
 * What a migration must preserve, measured **before** `migrate()` runs, so the
 * post-migration assertion has something to compare against (ADR 0008 §3.3).
 *
 * Target schema v6 folds `tasks` + `events` into one `items` table, so the
 * expected count is simply `tasks + events`.
 *
 * A list-less event **does** have a valid `items` representation: `items.list_id`
 * is nullable (ADR 0008 §2.2), matching `events.list_id`. The renderer already
 * handles it — `colorOfList` falls back to the theme ink when no list matches.
 * So every legacy row is expected to survive; nothing is excluded from the
 * count. (An earlier draft of this function assumed `NOT NULL` and silently
 * dropped such events from the expectation, which would have turned a real data
 * loss into a passing assertion — the worst possible failure mode here.)
 */
export interface MigrationSnapshot {
  readonly itemCount: number;
  readonly listIds: readonly string[];
}

/**
 * Latest schema version the app knows how to create. Names backups
 * (`pre-v6`) and decides whether the integrity assertion applies.
 */
export const TARGET_SCHEMA_VERSION: number = migrations.at(-1)?.version ?? 0;

/**
 * The schema version at which `tasks` + `events` become `items` (ADR 0008
 * §2.2). The post-migration assertion only has something to compare once this
 * migration exists; until then (v5 today) it is skipped, so B0 can ship — and
 * protect every existing database with a backup — **before** B1 lands. When B1
 * appends the v6 migration, `TARGET_SCHEMA_VERSION` crosses this line and the
 * assertion turns on automatically: no second edit, no forgotten switch.
 */
export const ITEMS_SCHEMA_VERSION = 6;

/** Current `schema_version`, or 0 on a fresh database (table not yet created). */
export async function readSchemaVersion(driver: Pick<SqlDriver, 'query'>): Promise<number> {
  try {
    const rows = await driver.query<{ version: unknown }>(
      'SELECT MAX(version) AS version FROM schema_version',
    );
    const version = Number(rows[0]?.version);
    return Number.isFinite(version) ? version : 0;
  } catch {
    return 0;
  }
}

/**
 * Read the pre-migration counts an assertion will need. A missing table means a
 * fresh install (nothing to protect, nothing to assert), so it reads as 0.
 */
export async function readMigrationSnapshot(
  driver: Pick<SqlDriver, 'query'>,
): Promise<MigrationSnapshot> {
  const count = async (table: 'tasks' | 'events'): Promise<number> => {
    try {
      const rows = await driver.query<{ n: unknown }>(`SELECT COUNT(*) AS n FROM ${table}`);
      const n = Number(rows[0]?.n);
      return Number.isFinite(n) ? n : 0;
    } catch {
      // Table absent → fresh database → nothing to carry forward.
      return 0;
    }
  };
  const lists = await driver.query<{ id: unknown }>('SELECT id FROM lists').catch(() => []);
  return {
    itemCount: (await count('tasks')) + (await count('events')),
    listIds: lists
      .map((row) => row.id)
      .filter((id): id is string => typeof id === 'string' && id !== ''),
  };
}

interface MigrateWithBackupOptions {
  readonly io: BackupHostIo;
  readonly now: () => Date;
  readonly targetVersion: number;
}

/**
 * Backup → migrate → assert, in that order (ADR 0008 §3.1–3.4).
 *
 * On a **fresh** database (nothing to back up, nothing to lose) backup and
 * assertion are both skipped: `todolist.db` does not exist yet, and there are
 * zero pre-migration rows to compare. On an **existing** database there is no
 * "retry without backup" path — that is the whole point of B0.
 *
 * The assertion additionally needs a v6 (`items`) migration to exist; see
 * `ITEMS_SCHEMA_VERSION`. Until then the backup still runs, which is what makes
 * B0 useful before B1.
 *
 * A **backup** failure propagates unchanged: the caller aborts the boot. A
 * **migration/assertion** failure restores the backup first, then throws a
 * message naming both files. A failed *restore* is reported separately, with
 * both paths, because the original error would otherwise imply the data is safe.
 */
export async function migrateWithBackup(
  driver: SqlDriver,
  options: MigrateWithBackupOptions,
): Promise<void> {
  const [snapshot, currentVersion] = await Promise.all([
    readMigrationSnapshot(driver),
    readSchemaVersion(driver),
  ]);
  // Only back up when there is data AND a migration will actually run. A
  // current-schema boot just re-runs idempotent DDL; backing up on every start
  // would bury the real pre-migration snapshot under daily noise.
  const isUpgrade = snapshot.itemCount > 0 && currentVersion < options.targetVersion;
  const assertItems = isUpgrade && options.targetVersion >= ITEMS_SCHEMA_VERSION;

  let backupPath: string | null = null;
  if (isUpgrade) {
    // Close SQLite first: a copy of a file the pool still holds can miss pages.
    await options.io.closeDatabase();
    try {
      backupPath = await backupBeforeMigration({
        dbPath: options.io.dbPath,
        targetVersion: options.targetVersion,
        now: options.now,
        copyFile: options.io.copyFile,
        exists: options.io.exists,
      });
    } finally {
      if (!(await options.io.reopenDatabase())) {
        throw new Error(
          `备份已完成，但无法重新打开数据库：${options.io.dbPath}。` +
            (backupPath !== null ? `（备份在 ${backupPath}）` : ''),
        );
      }
    }
  }

  try {
    await migrate(driver);
    if (assertItems) {
      await assertMigrationIntegrity(driver, {
        expectedItemCount: snapshot.itemCount,
        expectedListIds: snapshot.listIds,
      });
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);

    // No backup was taken → nothing to roll back to (fresh install).
    if (backupPath === null) {
      throw new Error(`数据库迁移失败：${reason}`);
    }

    try {
      // The pool was reopened over the un-restored file; close it again (best
      // effort) so the overwrite is not racing an open handle.
      await options.io.closeDatabase();
      await restoreFromBackup(backupPath, options.io.dbPath, options.io.copyFile);
    } catch (restoreError) {
      const restoreReason =
        restoreError instanceof Error ? restoreError.message : String(restoreError);
      throw new Error(
        `数据库迁移失败，且自动回滚也失败。请手动用备份恢复：` +
          `备份=${backupPath}，目标=${options.io.dbPath}。` +
          `迁移错误：${reason}；回滚错误：${restoreReason}`,
      );
    }
    throw new Error(`数据库迁移失败，已回滚到迁移前的备份：${backupPath}。${reason}`);
  }
}

/** Test seam: supply a driver instead of booting Tauri's SQL plugin. */
export interface StorageTestSeams {
  readonly backupIo?: BackupHostIo;
  readonly now?: () => Date;
  readonly driver?: SqlDriver;
}

/**
 * Pick the storage backend for the current host.
 *
 * Inside the Tauri webview: open `sqlite:todolist.db`, back it up, apply the
 * adapter migrations (idempotent, safe on every start), assert the result, and
 * return a SQLite-backed `UnitOfWork`.
 *
 * Decision chain on an upgrade: a **backup failure aborts this start** with a
 * readable error — the migration is irreversible, so booting without a net is
 * worse than a boot screen. An **assertion failure restores the backup** and
 * then throws for the same reason.
 *
 * Anywhere else — `pnpm dev` opened in Chrome — there is no database *file* to
 * copy, so the whole backup path is skipped and it falls back to memory so the
 * UI still runs, saying so once in the console. (The ADR's backup requirement
 * is about the file-backed database; an in-memory store cannot be half-migrated
 * across a restart, so there is nothing to roll back to.)
 */
export async function createStorage(deps: {
  readonly ids: IdGenerator;
} & StorageTestSeams): Promise<StorageHandle> {
  const useSqlite = isTauri() || deps.driver !== undefined;

  if (useSqlite) {
    let closeNative = async (): Promise<void> => {};
    let driver: SqlDriver;
    if (deps.driver !== undefined) {
      driver = deps.driver;
    } else {
      const handle = await createTauriSqlDriver();
      driver = handle.driver;
      closeNative = handle.close;
    }
    const io = deps.backupIo ?? (await createTauriBackupIo());
    const now = deps.now ?? (() => new Date());

    try {
      await migrateWithBackup(driver, { io, now, targetVersion: TARGET_SCHEMA_VERSION });
    } catch (error) {
      // The caller never receives a handle, so close the native pool here.
      await closeNative();
      throw error;
    }

    return { uow: new SqliteUnitOfWork(driver, deps.ids), mode: 'sqlite', close: closeNative };
  }

  console.info(
    '[storage] 浏览器开发模式：数据仅保存在内存中，刷新即丢失。' +
      '持久化（SQLite）仅在打包后的 Tauri 应用中生效。',
  );
  return {
    uow: new MemoryUnitOfWork(),
    mode: 'memory',
    close: async () => {},
  };
}
