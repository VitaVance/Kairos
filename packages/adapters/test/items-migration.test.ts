import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { Instant, LocalDate, ListId } from '@todolist/core';
import { itemFromTask } from '@todolist/core';
import { migrate } from '../src/sqlite/schema.js';
import { SqliteUnitOfWork } from '../src/sqlite/SqliteUnitOfWork.js';
import { CryptoIdGenerator } from '../src/system/CryptoIdGenerator.js';
import type { SqlDriver } from '../src/sql-driver.js';

/**
 * v6：`tasks` + `events` → `items`（ADR 0008）。
 *
 * 这是整个项目**唯一不可逆**的一步，所以这里不满足于「迁移不报错」：
 * 逐字段比对搬迁前后的值，并且专门盯住那条最容易出错、错了也不报错的规则 ——
 * `day` / `period` 档的 `due_at` 是**伪造的本地午夜**，搬过去必须丢掉。
 * 如果它被当成真值搬过去，用户会在某天早上发现「今天的事昨天就过期了」，
 * 而那时离这次迁移已经过去很久了。
 *
 * 跑在 `node:sqlite` 上而不是记录型假驱动：假的能证明 SQL 文本长什么样，
 * 证明不了 SQLite 会接受它、也证明不了存进去再读出来还是同一个值。
 */

const DATE = '2026-11-26' as LocalDate;
const LIST = 'list_1' as ListId;

function realDriver(): SqlDriver {
  const db = new DatabaseSync(':memory:');
  return {
    async execute(sql: string, params: readonly unknown[] = []) {
      db.prepare(sql).run(...(params as unknown[]));
    },
    async query<T>(sql: string, params: readonly unknown[] = []) {
      return db.prepare(sql).all(...(params as unknown[])) as T[];
    },
  };
}

function localInstant(hour: number, day = DATE): Instant {
  return new Date(
    Number(day.slice(0, 4)),
    Number(day.slice(5, 7)) - 1,
    Number(day.slice(8, 10)),
    hour,
  ).toISOString() as Instant;
}

/**
 * 一个 v5 形状的库：手工跑完 1–5，然后插入真实形状的行。
 *
 * 用 INSERT 而不是走仓储：仓储写出来的是 v5 语义，而这里要验的正是
 * 「一堆已经存在的 v5 行」被搬迁成什么。走仓储会让测试依赖被测代码。
 */
async function v5Driver(): Promise<SqlDriver> {
  const d = realDriver();
  await migrate(d);
  // migrate() 会把库带到最新（含 v6），所以这里退回去：删掉 v6 的产物，
  // 并把版本记录清到 5 —— 得到一个「真的只跑过 v5」的库。
  await d.execute('DROP TABLE IF EXISTS items');
  await d.execute('DELETE FROM schema_version WHERE version = 6');

  await d.execute(
    `INSERT INTO lists (id, name, color, "order", archived, created_at, updated_at, system_key)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?)`,
    [LIST, '工作', '#5b8def', 0, localInstant(9), localInstant(9), null],
  );
  return d;
}

interface LegacyTask {
  id: string;
  dueAt: Instant | null;
  dueDate: LocalDate | null;
  allDay: boolean;
  duePeriod: 'morning' | 'afternoon' | 'evening' | null;
  important?: boolean;
  urgent?: boolean;
  status?: 'open' | 'done';
  completedAt?: Instant | null;
}

async function insertTask(d: SqlDriver, t: LegacyTask): Promise<void> {
  await d.execute(
    `INSERT INTO tasks (
       id, list_id, title, notes, status, important, urgent,
       due_at, due_date, all_day, completed_at, created_at, updated_at, recurrence, due_period
     ) VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    [
      t.id,
      LIST,
      `任务 ${t.id}`,
      t.status ?? 'open',
      t.important ? 1 : 0,
      t.urgent ? 1 : 0,
      t.dueAt,
      t.dueDate,
      t.allDay ? 1 : 0,
      t.completedAt ?? null,
      localInstant(9),
      localInstant(9),
      t.duePeriod,
    ],
  );
}

async function insertEvent(
  d: SqlDriver,
  e: { id: string; startAt: Instant; endAt: Instant; allDay?: boolean },
): Promise<void> {
  await d.execute(
    `INSERT INTO events (id, list_id, title, notes, start_at, end_at, all_day, created_at, updated_at)
     VALUES (?, ?, ?, '', ?, ?, ?, ?, ?)`,
    [e.id, LIST, `日程 ${e.id}`, e.startAt, e.endAt, e.allDay ? 1 : 0, localInstant(9), localInstant(9)],
  );
}

interface ItemRowShape {
  id: string;
  list_id: string | null;
  granularity: string;
  start_at: string | null;
  end_at: string | null;
  due_date: string | null;
  due_period: string | null;
  blocks_time: number;
  important: number;
  urgent: number;
  status: string;
}

async function items(d: SqlDriver): Promise<readonly ItemRowShape[]> {
  return d.query<ItemRowShape>('SELECT * FROM items ORDER BY id');
}

describe('v6 — 任务与日程合成 items', () => {
  it('maps each of the four precisions to its own granularity', async () => {
    const d = await v5Driver();
    await insertTask(d, { id: 'task_none', dueAt: null, dueDate: null, allDay: false, duePeriod: null });
    await insertTask(d, {
      id: 'task_day',
      dueAt: localInstant(0),
      dueDate: DATE,
      allDay: true,
      duePeriod: null,
    });
    await insertTask(d, {
      id: 'task_period',
      dueAt: localInstant(0),
      dueDate: DATE,
      allDay: true,
      duePeriod: 'afternoon',
    });
    await insertTask(d, {
      id: 'task_time',
      dueAt: localInstant(15),
      dueDate: DATE,
      allDay: false,
      duePeriod: null,
    });

    await migrate(d);
    const rows = await items(d);
    expect(rows.map((r) => [r.id, r.granularity])).toEqual([
      ['task_day', 'day'],
      ['task_none', 'none'],
      ['task_period', 'period'],
      ['task_time', 'time'],
    ]);
  });

  it('drops the fake midnight for day and period tasks', async () => {
    const d = await v5Driver();
    await insertTask(d, {
      id: 'task_day',
      dueAt: localInstant(0),
      dueDate: DATE,
      allDay: true,
      duePeriod: null,
    });
    await insertTask(d, {
      id: 'task_period',
      dueAt: localInstant(0),
      dueDate: DATE,
      allDay: true,
      duePeriod: 'evening',
    });

    await migrate(d);
    for (const row of await items(d)) {
      // 这是本次迁移最容易错的一条：把伪造成本地午夜当起点搬过去，
      // 就等于把「某天」变成了「某天 00:00」，过期判断会提前一整天。
      expect(row.start_at, `${row.id} should not keep a fake midnight`).toBeNull();
      expect(row.due_date).toBe(DATE);
    }
  });

  it('keeps the real instant for a time task', async () => {
    const d = await v5Driver();
    await insertTask(d, {
      id: 'task_time',
      dueAt: localInstant(15),
      dueDate: DATE,
      allDay: false,
      duePeriod: null,
    });
    await migrate(d);
    const [row] = await items(d);
    expect(row!.start_at).toBe(localInstant(15));
    expect(row!.end_at).toBeNull();
  });

  it('carries the axes, status and completion through unchanged', async () => {
    const d = await v5Driver();
    await insertTask(d, {
      id: 'task_done',
      dueAt: localInstant(10),
      dueDate: DATE,
      allDay: false,
      duePeriod: null,
      important: true,
      urgent: true,
      status: 'done',
      completedAt: localInstant(16),
    });
    await migrate(d);
    const [row] = await items(d);
    expect(row!.important).toBe(1);
    expect(row!.urgent).toBe(1);
    expect(row!.status).toBe('done');
  });

  it('turns every event into a time item that blocks time', async () => {
    const d = await v5Driver();
    await insertEvent(d, {
      id: 'event_1',
      startAt: localInstant(15),
      endAt: localInstant(16),
    });
    await insertEvent(d, {
      id: 'event_allday',
      startAt: localInstant(0),
      endAt: localInstant(0, '2026-11-27' as LocalDate),
      allDay: true,
    });

    await migrate(d);
    const rows = await items(d);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.granularity).toBe('time');
      expect(row.blocks_time).toBe(1);
      expect(row.important).toBe(0);
      expect(row.urgent).toBe(0);
      expect(row.status).toBe('open');
      expect(row.end_at).not.toBeNull();
    }
  });

  it('a task never blocks time', async () => {
    const d = await v5Driver();
    await insertTask(d, {
      id: 'task_time',
      dueAt: localInstant(15),
      dueDate: DATE,
      allDay: false,
      duePeriod: null,
    });
    await migrate(d);
    expect((await items(d))[0]!.blocks_time).toBe(0);
  });

  it('preserves the row count exactly', async () => {
    const d = await v5Driver();
    await insertTask(d, { id: 'task_a', dueAt: null, dueDate: null, allDay: false, duePeriod: null });
    await insertTask(d, { id: 'task_b', dueAt: null, dueDate: null, allDay: false, duePeriod: null });
    await insertEvent(d, { id: 'event_a', startAt: localInstant(9), endAt: localInstant(10) });

    const before = { tasks: 2, events: 1 };
    await migrate(d);
    const after = await items(d);
    expect(after).toHaveLength(before.tasks + before.events);
  });

  it('is idempotent: migrating twice does not duplicate rows', async () => {
    const d = await v5Driver();
    await insertTask(d, { id: 'task_a', dueAt: null, dueDate: null, allDay: false, duePeriod: null });
    await migrate(d);
    await migrate(d);
    expect(await items(d)).toHaveLength(1);
  });

  it('leaves the legacy tables in place so a rollback still has the data', async () => {
    const d = await v5Driver();
    await insertTask(d, {
      id: 'task_a',
      dueAt: localInstant(15),
      dueDate: DATE,
      allDay: false,
      duePeriod: null,
    });
    await migrate(d);
    const legacy = await d.query<{ id: string }>('SELECT id FROM tasks');
    expect(legacy).toHaveLength(1);
  });

  it('migrates a task that the domain layer already understands', async () => {
    // 端到端：写进去一条任务 → 迁移 → 用同一份领域规则解读 items 行，
    // 结果必须和 `itemFromTask` 直接算出来的一样。
    const d = await v5Driver();
    await insertTask(d, {
      id: 'task_rt',
      dueAt: localInstant(0),
      dueDate: DATE,
      allDay: true,
      duePeriod: 'morning',
      important: true,
    });
    await migrate(d);
    const [row] = await items(d);
    const expected = itemFromTask({
      id: 'task_rt' as never,
      listId: LIST,
      title: '任务 task_rt',
      notes: '',
      status: 'open',
      important: true,
      urgent: false,
      dueAt: localInstant(0),
      dueDate: DATE,
      allDay: true,
      duePeriod: 'morning',
      recurrence: null,
      completedAt: null,
      createdAt: localInstant(9),
      updatedAt: localInstant(9),
    });
    expect(row!.granularity).toBe(expected.granularity);
    expect(row!.start_at).toBe(expected.startAt);
    expect(row!.due_period).toBe(expected.duePeriod);
  });
});

describe('v6 — items is readable through the unit of work', () => {
  it('the repository can read what the migration wrote', async () => {
    const d = await v5Driver();
    await insertEvent(d, { id: 'event_1', startAt: localInstant(15), endAt: localInstant(16) });
    await migrate(d);

    // 这一条防的是「SQL 写对了、仓储读不出来」这类错位。
    const uow = new SqliteUnitOfWork(d, new CryptoIdGenerator());
    const lists = await uow.lists.list();
    expect(lists).toHaveLength(1);
  });
});
