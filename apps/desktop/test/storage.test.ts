import { describe, expect, it } from 'vitest';
import type { SqlDriver } from '@todolist/adapters';
import type { BackupHostIo } from '../src/storage/backup';
import { migrateWithBackup } from '../src/storage';

/**
 * Integration tests for the backup → migrate → assert → (restore) sequence.
 *
 * `migrateWithBackup` takes a real `SqlDriver` plus a host I/O port, so these
 * tests drive it with a stateful fake database and an in-memory filesystem.
 * No Tauri, no real SQLite file, no user path.
 */

/**
 * A fake SQLite database good enough for `migrateWithBackup`'s two reads
 * (`tasks`/`events` counts, `lists`, `schema_version`) and the v6 `items` check.
 *
 * `failOn` makes the specified DDL throw, simulating a migration that dies
 * halfway — the exact case the restore path exists for.
 */
function fakeDatabase(options: {
  schemaVersion: number;
  tasks: number;
  events: number;
  listIds: readonly string[];
  items?: readonly { id: string; list_id: string }[];
  failOn?: RegExp;
}) {
  const calls: string[] = [];
  const driver: SqlDriver = {
    execute: async (sql) => {
      calls.push(`execute: ${sql}`);
      if (options.failOn !== undefined && options.failOn.test(sql)) {
        throw new Error(`simulated failure on: ${sql}`);
      }
    },
    query: async <T>(sql: string): Promise<readonly T[]> => {
      calls.push(`query: ${sql}`);
      if (/FROM schema_version/i.test(sql)) {
        return [{ version: options.schemaVersion }] as unknown as readonly T[];
      }
      if (/FROM tasks/i.test(sql)) {
        // `COUNT(*)` is what the snapshot reads; `SELECT *` is what the v6
        // data step reads. A fake that answers both with the count row makes
        // the migration try to decode `{n: 2}` as a task — which is exactly
        // the "unrealistic fake, useless test" failure this split avoids.
        return /COUNT\(\*\)/i.test(sql)
          ? ([{ n: options.tasks }] as unknown as readonly T[])
          : (taskRows(options.tasks) as unknown as readonly T[]);
      }
      if (/FROM events/i.test(sql)) {
        return /COUNT\(\*\)/i.test(sql)
          ? ([{ n: options.events }] as unknown as readonly T[])
          : (eventRows(options.events) as unknown as readonly T[]);
      }
      if (/FROM lists/i.test(sql)) {
        return options.listIds.map((id) => ({ id })) as unknown as readonly T[];
      }
      if (/FROM items/i.test(sql)) return (options.items ?? []) as unknown as readonly T[];
      throw new Error(`unexpected query: ${sql}`);
    },
  };
  return { driver, calls };
}

/**
 * 一条形状完整的 v5 任务行。
 *
 * 字段一个不能少：v6 的搬迁真的会 `rowToTask()` 解码它，少一个字段
 * 就会在 `migrate()` 里抛错 —— 那正是这些集成测试想覆盖的路径，
 * 而不是想绕开的噪音。
 */
function taskRow(i: number, listId: string) {
  return {
    id: `task_${i}`,
    list_id: listId,
    title: `任务 ${i}`,
    notes: '',
    status: 'open',
    important: 0,
    urgent: 0,
    due_at: null,
    due_date: null,
    all_day: 0,
    due_period: null,
    recurrence: null,
    completed_at: null,
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z',
  };
}

function taskRows(count: number): unknown[] {
  return Array.from({ length: count }, (_, i) => taskRow(i, 'list-1'));
}

function eventRows(count: number): unknown[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `event_${i}`,
    list_id: 'list-1',
    title: `日程 ${i}`,
    notes: '',
    start_at: '2026-11-02T10:00:00.000Z',
    end_at: '2026-11-02T11:00:00.000Z',
    all_day: 0,
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z',
  }));
}

function fakeIo(files: Map<string, string>, overrides: Partial<BackupHostIo> = {}) {
  const events: string[] = [];
  const dbPath = '/config/todolist.db';
  const io: BackupHostIo = {
    dbPath,
    copyFile: async (from, to) => {
      const content = files.get(from);
      if (content === undefined) throw new Error(`missing: ${from}`);
      events.push(`copy ${from} -> ${to}`);
      files.set(to, content);
    },
    exists: async (path) => files.has(path),
    closeDatabase: async () => {
      events.push('close');
    },
    reopenDatabase: async () => {
      events.push('reopen');
      return true;
    },
    ...overrides,
  };
  return { io, events };
}

const NOW = () => new Date('2026-11-30T09:33:12.456Z');
const TARGET = 6;

describe('migrateWithBackup', () => {
  it('backs up before migrating when data exists and schema is behind', async () => {
    const files = new Map([['/config/todolist.db', 'v5-bytes']]);
    const { io, events } = fakeIo(files);
    // After migration the v6 items must satisfy the expectation (3 = 2+1 tasks+events).
    const { driver } = fakeDatabase({
      schemaVersion: 5,
      tasks: 2,
      events: 1,
      listIds: ['list-1'],
      items: [
        { id: 'task_a', list_id: 'list-1' },
        { id: 'task_b', list_id: 'list-1' },
        { id: 'event_c', list_id: 'list-1' },
      ],
    });

    await migrateWithBackup(driver, { io, now: NOW, targetVersion: TARGET });

    // The backup exists with the pre-migration bytes, and the pool was closed
    // before the copy and reopened after.
    const backup = '/config/todolist.db.pre-v6-2026-11-30T09-33-12.456Z.bak';
    expect(files.get(backup)).toBe('v5-bytes');
    expect(events).toEqual(['close', `copy /config/todolist.db -> ${backup}`, 'reopen']);
  });

  it('aborts before migrating when the backup fails (no silent continue)', async () => {
    const files = new Map<string, string>(); // database file is missing → copy fails
    const { io } = fakeIo(files);
    const { driver, calls } = fakeDatabase({
      schemaVersion: 5,
      tasks: 2,
      events: 1,
      listIds: ['list-1'],
    });

    await expect(
      migrateWithBackup(driver, { io, now: NOW, targetVersion: TARGET }),
    ).rejects.toThrow(/missing/);

    // migrate() never ran: no further DDL was issued.
    expect(calls.some((call) => /CREATE TABLE/i.test(call))).toBe(false);
  });

  it('restores the backup when the post-migration assertion fails', async () => {
    const backup = '/config/todolist.db.pre-v6-2026-11-30T09-33-12.456Z.bak';
    const files = new Map([['/config/todolist.db', 'v5-bytes']]);
    const { io, events } = fakeIo(files);
    const { driver } = fakeDatabase({
      schemaVersion: 5,
      tasks: 2,
      events: 1,
      listIds: ['list-1'],
      // Backfill lost a row: count is 2, expectation is 3.
      items: [
        { id: 'task_a', list_id: 'list-1' },
        { id: 'task_b', list_id: 'list-1' },
      ],
    });

    await expect(
      migrateWithBackup(driver, { io, now: NOW, targetVersion: TARGET }),
    ).rejects.toThrow(/已回滚到迁移前的备份/);

    // The restore overwrote the half-migrated file, and the backup survives.
    expect(files.get('/config/todolist.db')).toBe('v5-bytes');
    expect(files.get(backup)).toBe('v5-bytes');
    expect(events).toContain(`copy ${backup} -> /config/todolist.db`);
  });

  it('reports both paths when the restore itself fails', async () => {
    const files = new Map([['/config/todolist.db', 'v5-bytes']]);
    let copies = 0;
    const { io } = fakeIo(files, {
      copyFile: async (from, to) => {
        copies += 1;
        // First copy (the backup) succeeds; the restore copy fails.
        if (copies === 1) {
          files.set(to, files.get(from) ?? '');
          return;
        }
        throw new Error('disk full');
      },
    });
    const { driver } = fakeDatabase({
      schemaVersion: 5,
      tasks: 2,
      events: 1,
      listIds: ['list-1'],
      items: [],
    });

    await expect(
      migrateWithBackup(driver, { io, now: NOW, targetVersion: TARGET }),
    ).rejects.toThrow(/自动回滚也失败[\s\S]*disk full/);
  });

  it('skips backup on a fresh database (no data to protect)', async () => {
    const files = new Map<string, string>();
    const { io, events } = fakeIo(files);
    const { driver, calls } = fakeDatabase({
      schemaVersion: 0,
      tasks: 0,
      events: 0,
      listIds: [],
    });

    await migrateWithBackup(driver, { io, now: NOW, targetVersion: TARGET });

    expect(events).toEqual([]); // no close, copy or reopen
    expect(calls.some((call) => /CREATE TABLE IF NOT EXISTS schema_version/i.test(call))).toBe(true);
  });

  it('backs up when data exists even if the target is still pre-v6 (B0 before B1)', async () => {
    const files = new Map([['/config/todolist.db', 'v4-bytes']]);
    const { io, events } = fakeIo(files);
    const { driver } = fakeDatabase({
      schemaVersion: 4,
      tasks: 2,
      events: 1,
      listIds: ['list-1'],
    });

    // targetVersion 5: the v6 items table does not exist yet, so no assertion,
    // but a v4→v5 upgrade on real data must still be protected.
    await migrateWithBackup(driver, { io, now: NOW, targetVersion: 5 });

    const backup = '/config/todolist.db.pre-v5-2026-11-30T09-33-12.456Z.bak';
    expect(files.get(backup)).toBe('v4-bytes');
    expect(events).toContain('close');
  });

  it('skips backup when the schema is already current', async () => {
    const files = new Map([['/config/todolist.db', 'v6-bytes']]);
    const { io, events } = fakeIo(files);
    const { driver } = fakeDatabase({
      schemaVersion: 6,
      tasks: 0,
      events: 0,
      listIds: ['list-1'],
    });

    await migrateWithBackup(driver, { io, now: NOW, targetVersion: 6 });

    expect(events).toEqual([]);
  });
});
