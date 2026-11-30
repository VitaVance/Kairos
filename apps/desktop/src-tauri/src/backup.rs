// Database file helpers for the pre-migration backup (ADR 0008 §3).
//
// The TypeScript side owns naming, uniqueness and the integrity assertions
// (`apps/desktop/src/storage/backup.ts`). Rust supplies only what the webview
// cannot do without a broad filesystem permission: copy one file and answer
// "does this path exist".
//
// Deliberate constraints keep the blast radius small:
//
// 1. **No new plugin.** `tauri-plugin-fs` would add a capability surface for a
//    single copy; these two commands touch only `todolist.db` and its
//    `todolist.db.pre-v*.bak` siblings, inside the database's own directory.
// 2. **No SQL access needed.** Both calls happen while the database pool is
//    closed — the backup runs before `Database.load()`, and a restore runs
//    after the pool is closed. A plain `std::fs::copy` of a closed SQLite file
//    is therefore the consistent-copy case, and this module avoids adding an
//    `sqlx` dependency just to reach a pool.
//
// WAL note: `tauri-plugin-sql` connects with sqlx's default journal mode
// (delete/rollback), not WAL, so a closed database is fully contained in the
// single `.db` file. If that ever changes, this is the place to also copy
// `-wal`/`-shm`.
use std::path::{Component, Path, PathBuf};

use serde::Serialize;

/// The live database filename.
const DATABASE_FILE: &str = "todolist.db";
/// Prefix of every backup this app creates (see `backupFileName` in TS).
const BACKUP_PREFIX: &str = "todolist.db.pre-v";

#[derive(Debug, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum BackupError {
    /// Path is empty, relative, outside the database directory, contains `..`,
    /// or is not the database / one of our backup files.
    InvalidPath,
    /// Copy failed (missing source, permissions, target exists, …).
    CopyFailed,
}

/// The directory the database lives in — every path must stay inside it.
fn database_dir(app: &tauri::AppHandle) -> Result<PathBuf, BackupError> {
    tauri::Manager::path(app)
        .app_config_dir()
        .map_err(|_| BackupError::InvalidPath)
}

/// Accept only `<root>/todolist.db` or `<root>/todolist.db.pre-v….bak`.
///
/// `starts_with` is component-wise, but a path that never leaves `root` still
/// cannot be reached through a `..` component; reject those outright so the
/// check does not depend on textual normalization.
fn checked_path(raw: &str, root: &Path) -> Result<PathBuf, BackupError> {
    let path = PathBuf::from(raw);
    if !path.is_absolute() || !path.starts_with(root) {
        return Err(BackupError::InvalidPath);
    }
    if path
        .components()
        .any(|component| matches!(component, Component::ParentDir))
    {
        return Err(BackupError::InvalidPath);
    }

    let name = path
        .file_name()
        .and_then(|os| os.to_str())
        .ok_or(BackupError::InvalidPath)?;
    let is_database = name == DATABASE_FILE;
    let is_backup = name.starts_with(BACKUP_PREFIX) && name.ends_with(".bak");
    if is_database || is_backup {
        Ok(path)
    } else {
        Err(BackupError::InvalidPath)
    }
}

/// Copy one database/backup file to another. Used in both directions: backup
/// (`todolist.db` → `.bak`) and restore (`.bak` → `todolist.db`).
///
/// Both paths are validated on every call: a Tauri command is a public IPC
/// entry point, so the TS-side caller's intent is not trusted.
#[tauri::command]
pub fn backup_copy_db_file(
    app: tauri::AppHandle,
    from: String,
    to: String,
) -> Result<(), BackupError> {
    let root = database_dir(&app)?;
    let from = checked_path(&from, &root)?;
    let to = checked_path(&to, &root)?;
    std::fs::copy(&from, &to)
        .map(|_| ())
        .map_err(|_| BackupError::CopyFailed)
}

/// "Does this path already exist?" — lets the TS side suffix a same-second
/// backup instead of overwriting it (`backupBeforeMigration`).
#[tauri::command]
pub fn backup_db_file_exists(
    app: tauri::AppHandle,
    path: String,
) -> Result<bool, BackupError> {
    let root = database_dir(&app)?;
    Ok(checked_path(&path, &root)?.exists())
}
