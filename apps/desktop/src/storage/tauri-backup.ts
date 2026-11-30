import type { BackupHostIo } from './backup';

/**
 * Tauri host implementation of the backup file port.
 *
 * The pure naming/uniqueness/assertion logic lives in `./backup.ts` and is
 * unit-tested with injected fakes. This module supplies the host-specific
 * pieces that logic needs:
 *
 *   - `dbPath` — where the SQL plugin keeps the database;
 *   - `copyFile` / `exists` — two small Rust commands (see
 *     `src-tauri/src/backup.rs`);
 *   - `closeDatabase` / `reopenDatabase` — close the SQL pool so the `.db`
 *     file on disk is complete before it is copied, then reopen it. Without
 *     this, a backup taken while the pool is live can copy a file that is
 *     "open but consistent only through the connection".
 *
 * Why not `@tauri-apps/plugin-fs`: adding a whole plugin (crate + capability
 * surface) for two calls would widen the app's filesystem reach far beyond the
 * one directory it needs. The two commands are scoped to the database's own
 * directory and its `todolist.db*` files.
 *
 * Path parity with the SQL plugin: `tauri-plugin-sql` resolves `sqlite:todolist.db`
 * against `app_config_dir()` (not the data dir; see its `path_mapper`), so
 * `appConfigDir()` here keeps backups next to the file they protect.
 */

const DATABASE_FILE = 'todolist.db';
const DATABASE_URL = `sqlite:${DATABASE_FILE}`;

/** Created lazily so the browser dev build never evaluates Tauri APIs. */
export async function createTauriBackupIo(): Promise<BackupHostIo> {
  const [path, core, sql] = await Promise.all([
    import('@tauri-apps/api/path'),
    import('@tauri-apps/api/core'),
    import('@tauri-apps/plugin-sql'),
  ]);

  const dbPath = await path.join(await path.appConfigDir(), DATABASE_FILE);
  const { invoke } = core;
  const Database = sql.default;
  // One instance is created by `createTauriSqlDriver`'s `load()` before any
  // backup runs, so `get()` (not `load()`) is the instance that owns the pool.
  // If it is missing — e.g. a restore path reached without an open — there is
  // no pool to close, which is exactly the state a copy wants.
  const instance = (): ReturnType<typeof Database.get> | null => {
    try {
      return Database.get(DATABASE_URL);
    } catch {
      return null;
    }
  };

  return {
    dbPath,
    copyFile: async (from, to) => {
      await invoke('backup_copy_db_file', { from, to });
    },
    exists: (candidate) => invoke<boolean>('backup_db_file_exists', { path: candidate }),
    closeDatabase: async () => {
      const db = instance();
      if (db !== null) await db.close();
    },
    reopenDatabase: async () => {
      try {
        // Loading an existing database creates nothing; a missing file is
        // reported by the plugin rather than silently recreated.
        await Database.load(DATABASE_URL);
        return true;
      } catch (error) {
        console.error('[storage] 重新打开数据库失败', error);
        return false;
      }
    },
  };
}
