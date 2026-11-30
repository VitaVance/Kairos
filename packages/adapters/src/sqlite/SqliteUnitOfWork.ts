import type { Clock, UnitOfWork } from '@todolist/core';
import type { IdGenerator } from '@todolist/core';
import type { SqlDriver } from '../sql-driver.js';
import { SystemClock } from '../system/SystemClock.js';
import {
  SqliteEventRepository,
  SqliteItemRepository,
  SqliteListRepository,
  SqliteSettingsRepository,
  SqliteTaskRepository,
} from './repositories.js';

/**
 * The whole persistence surface of the app, backed by SQLite through a
 * platform-neutral `SqlDriver`.
 *
 * The caller owns the driver lifecycle and must run `migrate(driver)` once
 * before use (see `schema.ts`). This class never calls `migrate` itself so a
 * composition root can decide when/where schema work happens.
 *
 * ```ts
 * const driver = wrapTauriSql(await Database.load('sqlite:todolist.db'));
 * await migrate(driver);
 * const uow = new SqliteUnitOfWork(driver, ids);
 * ```
 */
export class SqliteUnitOfWork implements UnitOfWork {
  readonly tasks: SqliteTaskRepository;
  readonly lists: SqliteListRepository;
  readonly events: SqliteEventRepository;
  /**
   * schema v6 的 items 表（ADR 0008）。B 阶段里它与上面三个旧仓库**并存**：
   * 迁移已经把历史数据搬了进去，但调用点还在逐个切换。这段时间内任何写入
   * 都必须落到两处，否则会出现「新表有、旧表没有」的分叉 —— 那正是这类
   * 迁移最典型的失败方式。切换完成后旧仓库整体删除。
   */
  readonly items: SqliteItemRepository;
  /**
   * App-level key/value store (migration v4). Not part of `UnitOfWork`; the
   * seed/reset helpers narrow for it. `clock` only stamps `updated_at`, so the
   * default keeps existing three-argument-free call sites working.
   */
  readonly settings: SqliteSettingsRepository;

  constructor(driver: SqlDriver, ids: IdGenerator, clock?: Clock) {
    this.tasks = new SqliteTaskRepository(driver, ids);
    this.lists = new SqliteListRepository(driver, ids);
    this.events = new SqliteEventRepository(driver, ids);
    this.items = new SqliteItemRepository(driver, ids);
    this.settings = new SqliteSettingsRepository(driver, clock ?? new SystemClock());
  }
}
