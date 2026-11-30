import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Instant, Item, LocalDate, ListId, UnitOfWork } from '@todolist/core';
import { migrate } from '../src/sqlite/schema.js';
import { MemoryUnitOfWork } from '../src/memory/MemoryUnitOfWork.js';
import { SqliteUnitOfWork } from '../src/sqlite/SqliteUnitOfWork.js';
import { CryptoIdGenerator } from '../src/system/CryptoIdGenerator.js';
import type { SqlDriver } from '../src/sql-driver.js';

/**
 * `items` 的跨适配器契约（schema v6，ADR 0008）。
 *
 * 同一个测试体跑两遍：内存版和 SQLite 版。两个实现必须在每一条语义上给出
 * 相同结果 —— 尤其是范围过滤。它们一旦分叉，同一份数据在浏览器里和在桌面里
 * 会画出两张不同的日历，而那种 bug 只在「同事用 dev 我用安装包」时才会
 * 被人撞见，极难复现。
 *
 * 用真实 SQLite（node:sqlite）而不是记录型假驱动：假的能证明 SQL 文本长
 * 什么样，证明不了 SQLite 接受它，也证明不了 `COALESCE` / `CHECK` 真的按
 * 我读到的语义执行。
 */

const LIST = 'list_1' as ListId;
const NOW = '2026-11-26T09:00:00.000Z' as Instant;
const TODAY = '2026-11-26' as LocalDate;

function sqliteDriver(): SqlDriver {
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

async function sqliteUow(): Promise<UnitOfWork> {
  const driver = sqliteDriver();
  await migrate(driver);
  const uow = new SqliteUnitOfWork(driver, new CryptoIdGenerator());
  await uow.lists.create({ name: '工作', color: '#5b8def' }, NOW);
  // 上面那条生成的 id 不是 LIST，把它改成固定的，好让断言稳定。
  const created = (await uow.lists.list())[0]!;
  await uow.lists.remove(created.id);
  await uow.lists.restore({ ...created, id: LIST, order: 0 });
  return uow;
}

interface Harness {
  readonly name: string;
  readonly make: () => Promise<UnitOfWork>;
}

const HARNESSES: Harness[] = [
  { name: 'memory', make: async () => new MemoryUnitOfWork(new CryptoIdGenerator()) },
  { name: 'sqlite', make: sqliteUow },
];

for (const harness of HARNESSES) {
  describe(`items — ${harness.name}`, () => {
    let uow: UnitOfWork;

    beforeEach(async () => {
      uow = await harness.make();
    });

    const items = () => uow.items!;

    it('creates with granularity none by default', async () => {
      const item = await items().create({ listId: LIST, title: '随手记' }, NOW);
      expect(item.granularity).toBe('none');
      expect(item.startAt).toBeNull();
      expect(item.dueDate).toBeNull();
      expect(item.blocksTime).toBe(false);
      expect(item.status).toBe('open');
    });

    it('round-trips every granularity', async () => {
      const cases = [
        { granularity: 'day' as const, dueDate: TODAY },
        { granularity: 'period' as const, dueDate: TODAY, duePeriod: 'afternoon' as const },
        { granularity: 'time' as const, startAt: '2026-11-26T15:00:00.000Z' as Instant, dueDate: TODAY },
      ];
      for (const [i, c] of cases.entries()) {
        await items().create({ listId: LIST, title: `第 ${i} 件`, ...c }, NOW);
      }
      const all = await items().list();
      expect(all.map((x) => x.granularity).sort()).toEqual(['day', 'period', 'time']);
      const period = all.find((x) => x.granularity === 'period')!;
      expect(period.duePeriod).toBe('afternoon');
      const time = all.find((x) => x.granularity === 'time')!;
      expect(time.startAt).toBe('2026-11-26T15:00:00.000Z');
    });

    it('round-trips blocksTime', async () => {
      const item = await items().create({ listId: LIST, title: '出差', blocksTime: true }, NOW);
      expect(item.blocksTime).toBe(true);
      const reread = await items().get(item.id);
      expect(reread?.blocksTime).toBe(true);
    });

    it('filters by listId', async () => {
      const other = await uow.lists.create({ name: '生活', color: '#d99a3d' }, NOW);
      await items().create({ listId: LIST, title: '工作的事' }, NOW);
      await items().create({ listId: other.id, title: '生活的事' }, NOW);
      const mine = await items().list({ listId: LIST });
      expect(mine).toHaveLength(1);
      expect(mine[0]!.title).toBe('工作的事');
    });

    it('filters by status', async () => {
      const a = await items().create({ listId: LIST, title: 'a' }, NOW);
      await items().create({ listId: LIST, title: 'b' }, NOW);
      await items().update(a.id, { status: 'done', completedAt: NOW }, NOW);
      expect(await items().list({ status: 'done' })).toHaveLength(1);
      expect(await items().list({ status: 'open' })).toHaveLength(1);
    });

    /**
     * 范围语义：**区间重叠**，不是「起点落在范围内」。
     *
     * 这是两个适配器最可能分叉的一条，也是唯一一条「错了以后看起来只是
     * 少显示了一件事」的规则。
     */
    describe('range filter is overlap, not start-within', () => {
      it('includes an item that started before the range but is still running', async () => {
        // 08:00 开始、次日 10:00 结束。查询「11-27 这一天」时它必须出现 ——
        // 它明明占着那一天。
        await items().create(
          {
            listId: LIST,
            title: '跨天的出差',
            granularity: 'time',
            startAt: '2026-11-26T08:00:00.000Z' as Instant,
            endAt: '2026-11-27T10:00:00.000Z' as Instant,
          },
          NOW,
        );
        const secondDay = await items().list({
          from: '2026-11-27T00:00:00.000Z' as Instant,
          to: '2026-11-28T00:00:00.000Z' as Instant,
        });
        expect(secondDay).toHaveLength(1);
        expect(secondDay[0]!.title).toBe('跨天的出差');
      });

      it('excludes an item that ended before the range starts', async () => {
        await items().create(
          {
            listId: LIST,
            title: '昨天的会',
            granularity: 'time',
            startAt: '2026-11-25T10:00:00.000Z' as Instant,
            endAt: '2026-11-25T11:00:00.000Z' as Instant,
          },
          NOW,
        );
        const today = await items().list({
          from: '2026-11-26T00:00:00.000Z' as Instant,
          to: '2026-11-27T00:00:00.000Z' as Instant,
        });
        expect(today).toHaveLength(0);
      });

      it('excludes an item that starts after the range ends', async () => {
        await items().create(
          {
            listId: LIST,
            title: '明天的会',
            granularity: 'time',
            startAt: '2026-11-27T10:00:00.000Z' as Instant,
            endAt: '2026-11-27T11:00:00.000Z' as Instant,
          },
          NOW,
        );
        const today = await items().list({
          from: '2026-11-26T00:00:00.000Z' as Instant,
          to: '2026-11-27T00:00:00.000Z' as Instant,
        });
        expect(today).toHaveLength(0);
      });

      it('treats an item with no end as a point at its start', async () => {
        await items().create(
          {
            listId: LIST,
            title: '一个瞬间',
            granularity: 'time',
            startAt: '2026-11-26T15:00:00.000Z' as Instant,
          },
          NOW,
        );
        const today = await items().list({
          from: '2026-11-26T00:00:00.000Z' as Instant,
          to: '2026-11-27T00:00:00.000Z' as Instant,
        });
        expect(today).toHaveLength(1);
      });
    });

    it('updates only the fields in the patch', async () => {
      const item = await items().create({ listId: LIST, title: '原标题', notes: '原备注' }, NOW);
      const later = '2026-11-26T10:00:00.000Z' as Instant;
      const updated = await items().update(item.id, { title: '新标题' }, later);
      expect(updated.title).toBe('新标题');
      expect(updated.notes).toBe('原备注');
      expect(updated.updatedAt).toBe(later);
    });

    it('an empty patch is a no-op that does not bump updatedAt', async () => {
      const item = await items().create({ listId: LIST, title: 'x' }, NOW);
      const later = '2026-11-26T10:00:00.000Z' as Instant;
      const same = await items().update(item.id, {}, later);
      expect(same.updatedAt).toBe(NOW);
    });

    it('throws when updating a missing item', async () => {
      await expect(items().update('nope', { title: 'x' }, NOW)).rejects.toThrow();
    });

    it('get returns null on a miss', async () => {
      expect(await items().get('nope')).toBeNull();
    });

    it('remove of a missing item is a no-op', async () => {
      await expect(items().remove('nope')).resolves.toBeUndefined();
    });

    it('restore inserts verbatim, id included', async () => {
      const verbatim: Item = {
        id: 'item_fixed',
        listId: LIST,
        title: '导入的',
        notes: '',
        status: 'open',
        important: true,
        urgent: false,
        granularity: 'day',
        startAt: null,
        endAt: null,
        dueDate: TODAY,
        duePeriod: null,
        blocksTime: false,
        recurrence: null,
        completedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      };
      await items().restore(verbatim);
      expect(await items().get('item_fixed')).toEqual(verbatim);
    });

    it('an item with no list round-trips as an empty listId', async () => {
      const item = await items().create({ listId: '', title: '无清单的日程' }, NOW);
      const reread = await items().get(item.id);
      expect(reread?.listId).toBe('');
    });
  });
}
