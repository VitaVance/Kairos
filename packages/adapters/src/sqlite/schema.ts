import type { Item } from '@todolist/core';
import { itemFromEvent, itemFromTask } from '@todolist/core';
import type { SqlDriver } from '../sql-driver.js';
import { encodeRecurrenceValue } from '../recurrence-codec.js';
import { rowToEvent, rowToTask } from './mapping.js';
import type { EventRow, TaskRow } from './mapping.js';

/**
 * Ordered, append-only migrations.
 *
 * Rules for future changes:
 * - Never edit a shipped migration; append a new `{ version: n + 1 }` entry.
 * - Every statement must be safe to run against a database whose schema is
 *   already current from an earlier process (IF NOT EXISTS for DDL).
 * - Values are never interpolated into DDL here; DDL is static by nature.
 *
 * Conventions:
 * - ids/instants are TEXT (ISO-8601 sorts lexicographically, so range filters
 *   are plain `>` / `<` comparisons).
 * - booleans are INTEGER 0/1 with CHECK constraints.
 * - foreign keys are declared; `migrate` turns enforcement on per connection.
 */
export interface Migration {
  readonly version: number;
  readonly statements: readonly string[];
  /**
   * 可选的**数据搬迁**步骤，在 `statements` 全部执行完之后、记录版本之前跑。
   *
   * 为什么需要它：v6 要把 `tasks` 和 `events` 合成 `items`，而「一个任务
   * 属于哪一档精度」不是 SQL 能表达的条件 —— 它读的是 `due_date` /
   * `all_day` / `due_period` 三者的组合（见 `duePrecisionOf`）。把那段判断
   * 抄成 CASE WHEN 就等于给它第二份真相，两份迟早会不一致。
   *
   * 规则：只允许读旧表、写新表，不许改 schema；必须是幂等的（重复跑不产生
   * 重复行）；必须能在 `migrate()` 打开的单个事务里完成。
   */
  readonly data?: (driver: SqlDriver) => Promise<void>;
}

export const migrations: readonly Migration[] = [
  {
    version: 1,
    statements: [
      `CREATE TABLE IF NOT EXISTS lists (
        id          TEXT PRIMARY KEY NOT NULL,
        name        TEXT NOT NULL,
        color       TEXT NOT NULL,
        "order"     INTEGER NOT NULL,
        archived    INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS tasks (
        id            TEXT PRIMARY KEY NOT NULL,
        list_id       TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
        title         TEXT NOT NULL,
        notes         TEXT NOT NULL DEFAULT '',
        status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
        important     INTEGER NOT NULL DEFAULT 0 CHECK (important IN (0, 1)),
        urgent        INTEGER NOT NULL DEFAULT 0 CHECK (urgent IN (0, 1)),
        due_at        TEXT,
        due_date      TEXT,
        all_day       INTEGER NOT NULL DEFAULT 0 CHECK (all_day IN (0, 1)),
        completed_at  TEXT,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS events (
        id          TEXT PRIMARY KEY NOT NULL,
        list_id     TEXT REFERENCES lists(id) ON DELETE SET NULL,
        title       TEXT NOT NULL,
        notes       TEXT NOT NULL DEFAULT '',
        start_at    TEXT NOT NULL,
        end_at      TEXT NOT NULL,
        all_day     INTEGER NOT NULL DEFAULT 0 CHECK (all_day IN (0, 1)),
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_tasks_list_id ON tasks(list_id)`,
      `CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status)`,
      `CREATE INDEX IF NOT EXISTS idx_tasks_due_at ON tasks(due_at)`,
      `CREATE INDEX IF NOT EXISTS idx_events_start_at ON events(start_at)`,
      `CREATE INDEX IF NOT EXISTS idx_events_end_at ON events(end_at)`,
    ],
  },
  {
    version: 2,
    statements: [
      // Recurring tasks. NULL means "does not repeat", which is the state of
      // every row that existed before this migration — no backfill needed.
      // The COLUMN stores canonical JSON (see adapters/src/recurrence-codec.ts).
      `ALTER TABLE tasks ADD COLUMN recurrence TEXT`,
    ],
  },
  {
    version: 3,
    statements: [
      // Half-day precision. NULL means "no period", which is exactly the
      // meaning of every existing row — so there is no DEFAULT and no
      // backfill: a nullable ADD COLUMN is an O(1) metadata change in SQLite,
      // not a table rewrite.
      //
      // A non-null value implies allDay = 1 and dueDate IS NOT NULL. That
      // coupling is enforced in TaskService rather than here because a
      // cross-column CHECK cannot be added by ADD COLUMN (SQLite rejects it),
      // and re-creating the table to get one would rewrite every row.
      //
      // No index: nothing filters by period; range queries still use
      // due_at/due_date. The CHECK only references its own column, which is
      // what makes it legal on this path on every bundled SQLite version.
      `ALTER TABLE tasks ADD COLUMN due_period TEXT
        CHECK (due_period IS NULL OR due_period IN ('morning', 'afternoon', 'evening'))`,
    ],
  },
  {
    version: 4,
    statements: [
      // Small key/value store for app-level decisions that must live with the
      // data (today: "onboarding dismissed", so a cleared demo never re-seeds).
      // A row per key, not a column on an existing table: nothing here is a
      // property of a task or a list. `IF NOT EXISTS` keeps it replay-safe.
      `CREATE TABLE IF NOT EXISTS settings (
        key         TEXT PRIMARY KEY NOT NULL,
        value       TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      )`,
    ],
  },
  {
    version: 5,
    statements: [
      // Stable identity for app-owned lists ("inbox"), so the sidebar can render
      // its name from the active catalog instead of freezing the word chosen at
      // first run. NULL = ordinary user list, which is the meaning of every row
      // that existed before this column, so it is a nullable ADD COLUMN with no
      // backfill and no DEFAULT — an O(1) metadata change, not a table rewrite.
      //
      // Existing installs therefore keep their frozen inbox name (unflagged) and
      // it renders exactly as stored. Backfilling by position was rejected:
      // `order` 0 is a heuristic that would relabel a user list in any database
      // whose first list is not the seeded inbox, and a wrong identity is worse
      // than none. See .handoff/i18n-seed-language.md.
      `ALTER TABLE lists ADD COLUMN system_key TEXT`,
    ],
  },
  {
    version: 6,
    statements: [
      /*
       * 一张表，一个概念（ADR 0008）。
       *
       * 这一条**只建新表**，数据搬迁在 `data` 里做 —— 因为它需要
       * `duePrecisionOf` 那份判断，而那份判断不该在 SQL 里再写一遍。
       *
       * `tasks` 和 `events` 这一版**不删**。理由是回滚：如果迁移后断言失败，
       * 备份恢复之外，旧表还在，用户的数据没有物理消失过第二次。
       * 删表留到 v7 —— 等这一版在真实数据上跑稳一两个版本之后。
       */
      `CREATE TABLE IF NOT EXISTS items (
        id           TEXT PRIMARY KEY NOT NULL,
        /*
          list_id 可空，和 events 保持一致。
          一条没有清单的日程是合法的（v1 的 ON DELETE SET NULL 会造出它），
          而把它在迁移里丢掉就是丢用户数据。渲染层已经能处理：
          colorOfList 找不到清单时回退到主题色。
        */
        list_id      TEXT REFERENCES lists(id) ON DELETE CASCADE,
        title        TEXT NOT NULL,
        notes        TEXT NOT NULL DEFAULT '',
        status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
        important    INTEGER NOT NULL DEFAULT 0 CHECK (important IN (0, 1)),
        urgent       INTEGER NOT NULL DEFAULT 0 CHECK (urgent IN (0, 1)),
        granularity  TEXT NOT NULL DEFAULT 'none'
                       CHECK (granularity IN ('none', 'day', 'period', 'time')),
        start_at     TEXT,
        end_at       TEXT,
        due_date     TEXT,
        due_period   TEXT
                       CHECK (due_period IS NULL OR due_period IN ('morning', 'afternoon', 'evening')),
        blocks_time  INTEGER NOT NULL DEFAULT 0 CHECK (blocks_time IN (0, 1)),
        recurrence   TEXT,
        completed_at TEXT,
        created_at   TEXT NOT NULL,
        updated_at   TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_items_list_id ON items(list_id)`,
      `CREATE INDEX IF NOT EXISTS idx_items_status ON items(status)`,
      `CREATE INDEX IF NOT EXISTS idx_items_start_at ON items(start_at)`,
      `CREATE INDEX IF NOT EXISTS idx_items_due_date ON items(due_date)`,
    ],
    data: copyLegacyRowsIntoItems,
  },
];

/**
 * Apply every migration newer than the recorded schema version.
 *
 * Safe to call on every app start: the version table guards real migrations,
 * and the DDL itself is `IF NOT EXISTS`, so a driver that cannot report the
 * version (e.g. a recording test fake) still ends up in a valid state.
 *
 * There is no clock parameter on purpose — adapters never call `Date.now()`.
 * The applied timestamp comes from SQLite's own `CURRENT_TIMESTAMP`.
 */
/**
 * 单个迁移包在一个事务里。
 *
 * 为什么必须：v6 是**数据搬迁**。DDL 跑完、数据搬到一半崩掉，会留下一个
 * 一半条目的 `items` 表，而 `schema_version` 还没记上 —— 下次启动重跑时
 * 前半段是 `IF NOT EXISTS`（无害）、后半段是 `INSERT OR REPLACE`（幂等），
 * 但中间任何一步真的失败过，用户看到的是一张不完整的表。
 * 事务让「要么全成，要么回到迁移前」成为默认行为。
 *
 * 用显式的 BEGIN/COMMIT 而不是 TransactionPort：`migrate()` 的签名收的是
 * 最小驱动（`SqlDriver`），而 TransactionPort 是可选伴生端口 —— 测试用的
 * 记录型假驱动两个都没有。SQLite 自己保证同一连接上的 BEGIN 是可靠的。
 */
async function applyMigration(driver: SqlDriver, migration: Migration): Promise<void> {
  await driver.execute('BEGIN');
  try {
    for (const statement of migration.statements) {
      await driver.execute(statement);
    }
    if (migration.data) await migration.data(driver);
    await driver.execute(
      'INSERT INTO schema_version (version, applied_at) VALUES (?, CURRENT_TIMESTAMP)',
      [migration.version],
    );
    await driver.execute('COMMIT');
  } catch (err) {
    // ROLLBACK 本身失败时吞掉 —— 原始错误比「回滚也失败了」更有用。
    try {
      await driver.execute('ROLLBACK');
    } catch {
      /* the connection may already be gone; the original error is what matters */
    }
    throw err;
  }
}

export async function migrate(driver: SqlDriver): Promise<void> {
  // Must be set per connection; foreign keys are opt-in in SQLite.
  await driver.execute('PRAGMA foreign_keys = ON');

  await driver.execute(
    `CREATE TABLE IF NOT EXISTS schema_version (
      version     INTEGER PRIMARY KEY NOT NULL,
      applied_at  TEXT NOT NULL
    )`,
  );

  const rows = await driver.query<{ version: unknown }>(
    'SELECT MAX(version) AS version FROM schema_version',
  );
  const current = toVersion(rows[0]?.version);

  for (const migration of migrations) {
    if (migration.version <= current) continue;
    await applyMigration(driver, migration);
  }
}

function toVersion(raw: unknown): number {
  if (raw === null || raw === undefined) return 0;
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) ? n : 0;
}

/**
 * v6 data step: every legacy `tasks` / `events` row becomes one `items` row.
 *
 * The per-row decision (which granularity, whether the instant survives) lives
 * in `@todolist/core`'s `itemFromTask` / `itemFromEvent` — the same functions
 * the in-memory adapter uses. Copying that logic into SQL would give the
 * project a second source of truth for the one rule the whole migration
 * depends on.
 *
 * Idempotent: `INSERT OR REPLACE` keyed on the original id, so a retry after a
 * partial failure converges instead of duplicating. (In practice the whole
 * migration runs inside one transaction, but the guarantee is cheap and this
 * function is the one place a human might call by hand.)
 */
async function copyLegacyRowsIntoItems(driver: SqlDriver): Promise<void> {
  for (const row of await maybeSelect(driver, 'SELECT * FROM tasks')) {
    await insertItem(driver, itemFromTask(rowToTask(row as TaskRow)));
  }
  for (const row of await maybeSelect(driver, 'SELECT * FROM events')) {
    await insertItem(driver, itemFromEvent(rowToEvent(row as EventRow)));
  }
}

/**
 * 旧表可能根本不存在。
 *
 * 真实场景：一个只跑到 v3 就再没启动过的库，`schema_version` 记着 3，
 * 而 v6 的搬迁会去读 `tasks` —— 表在，没问题。但测试和手工构造的库常常
 * 只建了需要的那几张表（例如只测 v1→v2 的 recurrence 时只建 `tasks`）。
 *
 * 让搬迁对「表不存在」容错，比要求每个调用方先建全表更稳：少一张表意味着
 * 那一类数据为零，搬迁它本来就是空操作。
 */
async function maybeSelect(driver: SqlDriver, sql: string): Promise<readonly unknown[]> {
  try {
    return await driver.query(sql);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/no such table/i.test(message)) return [];
    throw err;
  }
}

async function insertItem(driver: SqlDriver, item: Item): Promise<void> {
  await driver.execute(
    `INSERT OR REPLACE INTO items (
       id, list_id, title, notes, status, important, urgent,
       granularity, start_at, end_at, due_date, due_period,
       blocks_time, recurrence, completed_at, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      item.id,
      // A list-less event has no list to point at. The column allows NULL,
      // and `itemFromEvent` already normalises "no list" to '' — write NULL so
      // the FK is genuinely empty rather than a dangling empty string.
      item.listId === '' ? null : item.listId,
      item.title,
      item.notes,
      item.status,
      item.important ? 1 : 0,
      item.urgent ? 1 : 0,
      item.granularity,
      item.startAt,
      item.endAt,
      item.dueDate,
      item.duePeriod,
      item.blocksTime ? 1 : 0,
      encodeRecurrenceValue(item.recurrence),
      item.completedAt,
      item.createdAt,
      item.updatedAt,
    ],
  );
}
