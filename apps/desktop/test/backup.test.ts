import { describe, expect, it } from 'vitest';
import {
  assertMigrationIntegrity,
  backupBeforeMigration,
  backupFileName,
  restoreFromBackup,
  timestampForFileName,
} from '../src/storage/backup';

/**
 * A tiny in-memory filesystem so the backup logic is exercised with no real
 * path and no real user database. Files are identified by their full path.
 */
function fakeFileSystem(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  const copies: Array<{ from: string; to: string }> = [];
  return {
    files,
    copies,
    copyFile: async (from: string, to: string): Promise<void> => {
      const content = files.get(from);
      if (content === undefined) throw new Error(`missing source: ${from}`);
      // A real copyFile overwrites; tracking it proves overwrite semantics.
      copies.push({ from, to });
      files.set(to, content);
    },
    exists: async (path: string): Promise<boolean> => files.has(path),
  };
}

const DB = 'C:/Users/test/AppData/Roaming/app.todolist.local/todolist.db';
const AT = new Date('2026-11-30T09:33:12.456Z');

describe('timestampForFileName', () => {
  it('replaces the colons Windows forbids and keeps a stable shape', () => {
    expect(timestampForFileName(AT)).toBe('2026-11-30T09-33-12.456Z');
    expect(timestampForFileName(AT)).not.toContain(':');
  });

  it('sorts lexicographically in chronological order', () => {
    const stamps = [
      new Date('2026-11-30T09:33:12.456Z'),
      new Date('2026-11-30T09:33:12.500Z'),
      new Date('2026-11-30T10:00:00.000Z'),
      new Date('2027-01-01T00:00:00.000Z'),
    ].map(timestampForFileName);

    const sorted = [...stamps].sort();
    expect(sorted).toEqual(stamps);
  });
});

describe('backupFileName', () => {
  it('is `{db}.pre-v{version}-{stamp}.bak` with the version in it', () => {
    expect(backupFileName(DB, 6, AT)).toBe(`${DB}.pre-v6-2026-11-30T09-33-12.456Z.bak`);
    expect(backupFileName(DB, 6, AT)).toMatch(/\.pre-v6-/);
  });
});

describe('backupBeforeMigration', () => {
  it('copies the database to the named backup and returns that path', async () => {
    const fs = fakeFileSystem({ [DB]: 'original-bytes' });
    const path = await backupBeforeMigration({
      dbPath: DB,
      targetVersion: 6,
      now: () => AT,
      copyFile: fs.copyFile,
      exists: fs.exists,
    });

    expect(path).toBe(`${DB}.pre-v6-2026-11-30T09-33-12.456Z.bak`);
    expect(fs.copies).toEqual([{ from: DB, to: path }]);
    expect(fs.files.get(path)).toBe('original-bytes');
  });

  it('never overwrites: two calls in the same millisecond make two files', async () => {
    const fs = fakeFileSystem({ [DB]: 'v1' });
    const options = {
      dbPath: DB,
      targetVersion: 6,
      now: () => AT,
      copyFile: fs.copyFile,
      exists: fs.exists,
    };

    const first = await backupBeforeMigration(options);
    // Simulate the database changing between the two calls.
    fs.files.set(DB, 'v2');
    const second = await backupBeforeMigration(options);

    expect(first).not.toBe(second);
    expect(first).toBe(`${DB}.pre-v6-2026-11-30T09-33-12.456Z.bak`);
    expect(second).toBe(`${DB}.pre-v6-2026-11-30T09-33-12.456Z-1.bak`);

    // Both survive, each holding the bytes it saw. The first is not clobbered.
    expect(fs.files.get(first)).toBe('v1');
    expect(fs.files.get(second)).toBe('v2');
    expect(fs.copies).toHaveLength(2);
  });

  it('keeps incrementing past an existing suffixed backup', async () => {
    const base = `${DB}.pre-v6-2026-11-30T09-33-12.456Z.bak`;
    const fs = fakeFileSystem({ [DB]: 'v3', [base]: 'old', [`${DB}.pre-v6-2026-11-30T09-33-12.456Z-1.bak`]: 'older' });
    const path = await backupBeforeMigration({
      dbPath: DB,
      targetVersion: 6,
      now: () => AT,
      copyFile: fs.copyFile,
      exists: fs.exists,
    });
    expect(path).toBe(`${DB}.pre-v6-2026-11-30T09-33-12.456Z-2.bak`);
  });

  it('propagates a copy failure so the caller can abort the boot', async () => {
    const fs = fakeFileSystem({});
    await expect(
      backupBeforeMigration({
        dbPath: DB,
        targetVersion: 6,
        now: () => AT,
        copyFile: fs.copyFile,
        exists: fs.exists,
      }),
    ).rejects.toThrow(/missing source/);
  });
});

describe('restoreFromBackup', () => {
  it('overwrites the target file with the backup content', async () => {
    const backup = `${DB}.pre-v6-2026-11-30T09-33-12.456Z.bak`;
    const fs = fakeFileSystem({ [backup]: 'pre-migration', [DB]: 'half-migrated' });

    await restoreFromBackup(backup, DB, fs.copyFile);

    expect(fs.files.get(DB)).toBe('pre-migration');
    expect(fs.copies).toEqual([{ from: backup, to: DB }]);
  });

  it('does not delete the backup (it is the audit trail)', async () => {
    const backup = `${DB}.pre-v6-2026-11-30T09-33-12.456Z.bak`;
    const fs = fakeFileSystem({ [backup]: 'pre-migration', [DB]: 'half-migrated' });

    await restoreFromBackup(backup, DB, fs.copyFile);

    expect(fs.files.has(backup)).toBe(true);
    expect(fs.files.get(backup)).toBe('pre-migration');
  });
});

/** A driver whose `SELECT * FROM items` returns whatever rows the test wants. */
function itemsDriver(rows: readonly Record<string, unknown>[]) {
  return {
    execute: async () => {},
    query: async <T>(sql: string): Promise<readonly T[]> => {
      if (/FROM items/i.test(sql)) return rows as unknown as readonly T[];
      throw new Error(`unexpected query: ${sql}`);
    },
  };
}

const LISTS = ['list-1', 'list-2'];

describe('assertMigrationIntegrity', () => {
  it('passes when count, readability and references all hold', async () => {
    const driver = itemsDriver([
      { id: 'task_a', list_id: 'list-1' },
      { id: 'event_b', list_id: 'list-2' },
    ]);
    await expect(
      assertMigrationIntegrity(driver, { expectedItemCount: 2, expectedListIds: LISTS }),
    ).resolves.toBeUndefined();
  });

  it('fails when the item count does not match', async () => {
    const driver = itemsDriver([{ id: 'task_a', list_id: 'list-1' }]);
    await expect(
      assertMigrationIntegrity(driver, { expectedItemCount: 2, expectedListIds: LISTS }),
    ).rejects.toThrow(/应有 2 条，实际 1 条/);
  });

  it('fails when an item points at a list that does not exist', async () => {
    const driver = itemsDriver([
      { id: 'task_a', list_id: 'list-1' },
      { id: 'task_orphan', list_id: 'list-gone' },
    ]);
    await expect(
      assertMigrationIntegrity(driver, { expectedItemCount: 2, expectedListIds: LISTS }),
    ).rejects.toThrow(/task_orphan 指向不存在的清单 list-gone/);
  });

  it('fails when a row cannot be identified (readable but corrupt)', async () => {
    const driver = itemsDriver([
      { id: 'task_a', list_id: 'list-1' },
      { list_id: 'list-2' },
    ]);
    await expect(
      assertMigrationIntegrity(driver, { expectedItemCount: 2, expectedListIds: LISTS }),
    ).rejects.toThrow(/无法读出/);
  });

  it(' accepts a null list_id — a list-less event is legitimate, not corrupt', async () => {
    // `items.list_id` 可空（ADR 0008 §2.2），因为 events.list_id 就是可空的
    // （ON DELETE SET NULL）。删掉一个清单会留下无清单的日程，那是健康状态。
    // 把 null 当失败会让断言在健康库上误报，而「修法」往往是把这些行从
    // 预期里剔除 —— 那正好把真丢数据变成一条通过的断言。
    const driver = itemsDriver([
      { id: 'task_a', list_id: 'list-1' },
      { id: 'event_no_list', list_id: null },
    ]);
    await expect(
      assertMigrationIntegrity(driver, { expectedItemCount: 2, expectedListIds: LISTS }),
    ).resolves.toBeUndefined();
  });

  it('still rejects a list_id that points at a list that no longer exists', async () => {
    // null 放行，但「有值却悬空」必须报错：那才是真的引用断裂。
    const driver = itemsDriver([{ id: 'task_orphan', list_id: 'list-gone' }]);
    await expect(
      assertMigrationIntegrity(driver, { expectedItemCount: 1, expectedListIds: LISTS }),
    ).rejects.toThrow(/指向不存在的清单/);
  });

  it('an empty table with a zero expectation passes', async () => {
    const driver = itemsDriver([]);
    await expect(
      assertMigrationIntegrity(driver, { expectedItemCount: 0, expectedListIds: LISTS }),
    ).resolves.toBeUndefined();
  });
});
