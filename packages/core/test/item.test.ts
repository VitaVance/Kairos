import { describe, expect, it } from 'vitest';
import type { CalendarEvent, Instant, LocalDate, Task } from '@todolist/core';
import { itemFromEvent, itemFromTask, itemLocalDate, taskFromItem } from '@todolist/core';

/**
 * ADR 0008 的迁移规则。这些函数是 v6 迁移的**唯一**规则来源 ——
 * SQL 和内存适配器都走它们，所以错一条就是把用户的真数据洗坏。
 *
 * 每一组都从「任务的三个时间字段组合」出发，因为 `duePrecisionOf`
 * 读的是组合而不是单个字段（这个坑记在 .swarm/pitfalls.md）。
 */

const TODAY = '2026-11-26' as LocalDate;

function at(hour: number, minute = 0, date = TODAY): Instant {
  return new Date(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
    hour,
    minute,
  ).toISOString() as Instant;
}

function task(fields: Partial<Task>): Task {
  return {
    id: 'task_1' as Task['id'],
    listId: 'list_1' as Task['listId'],
    title: '一件事',
    notes: '',
    status: 'open',
    important: false,
    urgent: false,
    dueAt: null,
    dueDate: null,
    allDay: false,
    duePeriod: null,
    recurrence: null,
    completedAt: null,
    createdAt: at(9) as Instant,
    updatedAt: at(9) as Instant,
    ...fields,
  };
}

describe('itemFromTask', () => {
  it('maps a task with no date to granularity none and no time fields', () => {
    const item = itemFromTask(task({}));
    expect(item.granularity).toBe('none');
    expect(item.startAt).toBeNull();
    expect(item.dueDate).toBeNull();
    expect(item.duePeriod).toBeNull();
  });

  it('keeps the date but drops the fake midnight for a whole-day task', () => {
    // 旧 dueAt 在这一档里存的是伪造的本地午夜。搬过去就等于把伪造成真。
    const item = itemFromTask(task({ dueDate: TODAY, allDay: true, dueAt: at(0) }));
    expect(item.granularity).toBe('day');
    expect(item.dueDate).toBe(TODAY);
    expect(item.startAt).toBeNull();
    expect(item.duePeriod).toBeNull();
  });

  it('keeps the half-day bucket for a period task', () => {
    const item = itemFromTask(
      task({ dueDate: TODAY, allDay: true, duePeriod: 'afternoon', dueAt: at(0) }),
    );
    expect(item.granularity).toBe('period');
    expect(item.duePeriod).toBe('afternoon');
    expect(item.startAt).toBeNull();
  });

  it('keeps the instant for a time task', () => {
    const item = itemFromTask(task({ dueDate: TODAY, allDay: false, dueAt: at(15, 30) }));
    expect(item.granularity).toBe('time');
    expect(item.startAt).toBe(at(15, 30));
    expect(item.dueDate).toBe(TODAY);
  });

  it('never marks a task as blocking time', () => {
    // 任务是意图，不是占用（ADR 0006）。
    for (const fields of [
      {},
      { dueDate: TODAY, allDay: true },
      { dueDate: TODAY, allDay: false, dueAt: at(9) },
    ]) {
      expect(itemFromTask(task(fields)).blocksTime).toBe(false);
    }
  });

  it('carries the fields that decide the board', () => {
    const item = itemFromTask(
      task({ important: true, urgent: true, status: 'done', completedAt: at(16) }),
    );
    expect(item.important).toBe(true);
    expect(item.urgent).toBe(true);
    expect(item.status).toBe('done');
    expect(item.completedAt).toBe(at(16));
  });
});

describe('itemFromEvent', () => {
  function event(fields: Partial<CalendarEvent>): CalendarEvent {
    return {
      id: 'event_1' as CalendarEvent['id'],
      listId: 'list_1' as CalendarEvent['listId'],
      title: '一场会',
      notes: '',
      startAt: at(15),
      endAt: at(16),
      allDay: false,
      createdAt: at(9) as Instant,
      updatedAt: at(9) as Instant,
      ...fields,
    };
  }

  it('is always the time rung, even for an all-day event', () => {
    // 全天的会是「一整天」的**区间**，仍然有始有终 —— 不是某天档。
    expect(itemFromEvent(event({})).granularity).toBe('time');
    expect(itemFromEvent(event({ allDay: true })).granularity).toBe('time');
  });

  it('blocks time, because an event is occupancy', () => {
    expect(itemFromEvent(event({})).blocksTime).toBe(true);
  });

  it('has no quadrant and no completion', () => {
    const item = itemFromEvent(event({}));
    expect(item.important).toBe(false);
    expect(item.urgent).toBe(false);
    expect(item.status).toBe('open');
    expect(item.completedAt).toBeNull();
  });

  it('derives the local date from the start instant', () => {
    expect(itemFromEvent(event({ startAt: at(15) })).dueDate).toBe(TODAY);
  });

  it('an event with no list keeps an empty listId rather than null', () => {
    expect(itemFromEvent(event({ listId: null })).listId).toBe('');
  });
});

describe('localDateOf', () => {
  it('uses the local date, not the UTC date', () => {
    // 东八区 23:00 的 instant，UTC 已经是第二天。用 iso.slice(0,10)
    // 会把它画到明天的格子里。
    const late = new Date(2026, 10, 26, 23, 0).toISOString();
    expect(itemLocalDate(late as Instant)).toBe('2026-11-26');
  });

  it('keeps a midday instant on the same day', () => {
    expect(itemLocalDate(at(12) as Instant)).toBe(TODAY);
  });
});

describe('taskFromItem', () => {
  it('round-trips a time task through the item shape', () => {
    const original = task({ dueDate: TODAY, allDay: false, dueAt: at(15, 30) });
    const back = taskFromItem(itemFromTask(original));
    expect(back.dueAt).toBe(original.dueAt);
    expect(back.dueDate).toBe(original.dueDate);
    expect(back.allDay).toBe(false);
    expect(back.duePeriod).toBeNull();
  });

  it('round-trips a whole-day task by restoring local midnight', () => {
    // day 档在 Task 形状里必须有一个 dueAt（历史上如此）。读回时补本地午夜，
    // 让没改动的 isOverdue / formatDue 继续按老规矩工作。
    const original = task({ dueDate: TODAY, allDay: true, dueAt: at(0) });
    const back = taskFromItem(itemFromTask(original));
    expect(back.allDay).toBe(true);
    expect(back.dueDate).toBe(TODAY);
    expect(back.dueAt).toBe(at(0));
  });

  it('round-trips a half-day task with its bucket', () => {
    const original = task({ dueDate: TODAY, allDay: true, duePeriod: 'evening', dueAt: at(0) });
    const back = taskFromItem(itemFromTask(original));
    expect(back.duePeriod).toBe('evening');
    expect(back.allDay).toBe(true);
  });

  it('round-trips an unscheduled task as unscheduled', () => {
    const back = taskFromItem(itemFromTask(task({})));
    expect(back.dueAt).toBeNull();
    expect(back.dueDate).toBeNull();
  });

  it('preserves the quadrant axes and completion', () => {
    const original = task({ important: true, status: 'done', completedAt: at(16) });
    const back = taskFromItem(itemFromTask(original));
    expect(back.important).toBe(true);
    expect(back.status).toBe('done');
    expect(back.completedAt).toBe(at(16));
  });
});
