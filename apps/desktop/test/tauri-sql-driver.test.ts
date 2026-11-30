import { describe, expect, it } from 'vitest';
import { serializeStatement } from '../src/storage/tauri-sql-driver';

/**
 * 语句必须串行——不是「并发但碰巧对」。
 *
 * 背景：`tauri-plugin-sql` 每条语句都走 sqlx 的 `Pool::execute`，而它
 * **每条语句 acquire 一个连接**。`migrate()` 用 `BEGIN`/`COMMIT` 包住一次
 * 迁移，这是连接作用域的；池子一旦有 2 个连接，BEGIN 和 DDL 就落在不同
 * 连接上，SQLite 报 `database is locked`（持锁的那条连接不受 busy_timeout
 * 保护）。只有**全新库**会触发，因为只有它真的跑迁移；已经是 v6 的库每条
 * 语句都是 IF NOT EXISTS 空操作，不争锁。
 *
 * 串行链让驱动表现得像一条连接，正是 adapters 层假定的语义。
 */
describe('serializeStatement — 一条连接，语句不并发', () => {
  it('runs ops in submission order, one at a time', async () => {
    const log: string[] = [];
    const op = (name: string, ms: number) => async () => {
      log.push(`start:${name}`);
      await new Promise((r) => setTimeout(r, ms));
      log.push(`end:${name}`);
      return name;
    };
    // 故意让第一条慢：如果并发，第二条会在第一条结束前开始。
    await Promise.all([
      serializeStatement(op('a', 20)),
      serializeStatement(op('b', 1)),
      serializeStatement(op('c', 1)),
    ]);
    expect(log).toEqual([
      'start:a',
      'end:a',
      'start:b',
      'end:b',
      'start:c',
      'end:c',
    ]);
  });

  it('a rejected op does not poison the chain', async () => {
    const first = serializeStatement(async () => {
      throw new Error('boom');
    });
    await expect(first).rejects.toThrow('boom');
    // 关键：前一条失败后，后面的仍然按顺序执行（且不再被拒绝）。
    await expect(serializeStatement(async () => 'ok')).resolves.toBe('ok');
  });

  it('keeps order across a rejection in the middle', async () => {
    const log: string[] = [];
    const results = await Promise.allSettled([
      serializeStatement(async () => {
        log.push('1');
        return 1;
      }),
      serializeStatement(async () => {
        log.push('2');
        throw new Error('mid');
      }),
      serializeStatement(async () => {
        log.push('3');
        return 3;
      }),
    ]);
    expect(log).toEqual(['1', '2', '3']);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
  });
});
