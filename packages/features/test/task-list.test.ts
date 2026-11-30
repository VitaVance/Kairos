import { beforeAll, describe, expect, it } from 'vitest';
import type { Instant, LocalDate, Task, TaskId } from '@todolist/core';
import { localDateOf } from '@todolist/core';
import { initI18n } from '@todolist/ui';
import { dueGroupOf, flatListTasks, groupTasksByDue } from '../src/task/TaskListScreen';

const EN = 'en';

beforeAll(() => {
  initI18n(EN);
});

const NOW = '2026-09-09T08:00:00.000Z' as Instant;

function task(id: string, dueDate: LocalDate | null, overrides: Partial<Task> = {}): Task {
  return {
    id: id as TaskId,
    listId: 'inbox' as Task['listId'],
    title: `任务 ${id}`,
    notes: '',
    status: 'open',
    important: false,
    urgent: false,
    dueAt: null,
    dueDate,
    allDay: false,
    duePeriod: null,
    recurrence: null,
    completedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

// 2026-09-09 is a Wednesday, so the current Monday-first week runs 09-07 → 09-13.
const WEDNESDAY = '2026-09-09' as LocalDate;

describe('dueGroupOf', () => {
  it('buckets each date relative to today', () => {
    expect(dueGroupOf({ dueDate: '2026-09-08' as LocalDate }, WEDNESDAY, 4)).toBe('overdue');
    expect(dueGroupOf({ dueDate: '2026-08-01' as LocalDate }, WEDNESDAY, 4)).toBe('overdue');
    expect(dueGroupOf({ dueDate: WEDNESDAY }, WEDNESDAY, 4)).toBe('today');
    expect(dueGroupOf({ dueDate: '2026-09-10' as LocalDate }, WEDNESDAY, 4)).toBe('tomorrow');
    expect(dueGroupOf({ dueDate: '2026-09-11' as LocalDate }, WEDNESDAY, 4)).toBe('this-week');
    expect(dueGroupOf({ dueDate: '2026-09-13' as LocalDate }, WEDNESDAY, 4)).toBe('this-week');
    expect(dueGroupOf({ dueDate: '2026-09-14' as LocalDate }, WEDNESDAY, 4)).toBe('later');
    expect(dueGroupOf({ dueDate: null }, WEDNESDAY, 4)).toBe('undated');
  });

  it('treats today as the week end when today is Sunday', () => {
    // 2026-09-06 is a Sunday; the current week has no days left, so the
    // day after tomorrow falls outside 本周内.
    const sunday = '2026-09-06' as LocalDate;
    expect(dueGroupOf({ dueDate: '2026-09-07' as LocalDate }, sunday, 0)).toBe('tomorrow');
    expect(dueGroupOf({ dueDate: '2026-09-08' as LocalDate }, sunday, 0)).toBe('later');
  });
});

describe('groupTasksByDue', () => {
  it('emits groups in product order and omits empty ones', () => {
    const tasks = [
      task('later', '2026-09-20' as LocalDate),
      task('today', WEDNESDAY),
      task('undated', null),
      task('overdue', '2026-09-01' as LocalDate),
      task('tomorrow', '2026-09-10' as LocalDate),
      task('week', '2026-09-12' as LocalDate),
    ];
    const groups = groupTasksByDue(tasks, WEDNESDAY);
    expect(groups.map((g) => g.key)).toEqual([
      'overdue',
      'today',
      'tomorrow',
      'this-week',
      'later',
      'undated',
    ]);
    // `groupTasksByDue` is pure: with no formatter it emits the catalog keys.
    // The screen passes a `t`-backed formatter (covered by the UI).
    expect(groups.map((g) => g.label)).toEqual([
      'list.groups.overdue',
      'list.groups.today',
      'list.groups.tomorrow',
      'list.groups.thisWeek',
      'list.groups.later',
      'list.groups.undated',
    ]);
    expect(groups.map((g) => g.tasks.map((t) => t.id))).toEqual([
      ['overdue'],
      ['today'],
      ['tomorrow'],
      ['week'],
      ['later'],
      ['undated'],
    ]);
  });

  it('drops a group with no tasks instead of rendering an empty header', () => {
    const groups = groupTasksByDue([task('a', WEDNESDAY)], WEDNESDAY);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.key).toBe('today');
  });

  it('returns no groups for no tasks', () => {
    expect(groupTasksByDue([], WEDNESDAY)).toEqual([]);
  });

  it('orders within a group with compareTasks: open before done, then due, then created', () => {
    const tasks = [
      task('done', WEDNESDAY, { status: 'done', dueAt: '2026-09-09T01:00:00Z' as Instant }),
      task('late-open', WEDNESDAY, { dueAt: '2026-09-09T18:00:00Z' as Instant }),
      task('early-open', WEDNESDAY, { dueAt: '2026-09-09T09:00:00Z' as Instant }),
      task('undated-in-group', WEDNESDAY),
    ];
    const [group] = groupTasksByDue(tasks, WEDNESDAY);
    expect(group?.tasks.map((t) => t.id)).toEqual([
      'early-open',
      'late-open',
      'undated-in-group',
      'done',
    ]);
  });

  it('does not mutate the caller’s array', () => {
    const tasks = [task('b', '2026-09-20' as LocalDate), task('a', WEDNESDAY)];
    const before = tasks.map((t) => t.id);
    groupTasksByDue(tasks, WEDNESDAY);
    expect(tasks.map((t) => t.id)).toEqual(before);
  });
});

/*
 * 清单分组与行上的「迟到」必须同口径。
 *
 * 旧实现只比日期：一件事今天 09:00 到期、现在是 10:00，`diff === 0` 让它
 * 落进「今天」组；同一行的 `isOverdue` 却已经把它标红（四象限里它也已经
 * 自己走进 Q1）。下面第一条就是那个反证 —— 不传 `now` 时仍得到 `today`，
 * 传了才变成 `overdue`，两种读法的差别写在测试里。
 */
describe('dueGroupOf — 时钟比日期更细时以时钟为准', () => {
  // 本机时区的今天；用 localDateOf 求出来，避免测试依赖运行机器的时区。
  const today = localDateOf('2026-09-09T10:00:00.000Z' as Instant) as LocalDate;
  const at = (hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number) as [number, number];
    const d = new Date('2026-09-09T00:00:00.000Z');
    d.setUTCHours(h, m, 0, 0);
    return d.toISOString() as Instant;
  };

  it('不传 now 时保留纯日期语义（旧行为，仍然是合法调用）', () => {
    const t = task('a', today, { dueAt: at('09:00'), allDay: false });
    expect(dueGroupOf(t, today, 4)).toBe('today');
  });

  it('传了 now 时，今天已过点的事落进 overdue', () => {
    const t = task('b', today, { dueAt: at('09:00'), allDay: false });
    expect(dueGroupOf(t, today, 4, '2026-09-09T10:00:00.000Z' as Instant)).toBe('overdue');
  });

  it('今天还没到点的事仍然留在 today', () => {
    const t = task('c', today, { dueAt: at('18:00'), allDay: false });
    expect(dueGroupOf(t, today, 4, '2026-09-09T10:00:00.000Z' as Instant)).toBe('today');
  });

  it('全天的事在自己的当天不算迟到', () => {
    // `isOverdue` 对 day 档用次日零点作边界 —— 分组必须跟着它，不能
    // 因为「今天已经过去十个小时」就把一件全天的事判成迟到。
    const t = task('d', today, { dueAt: '2026-09-09T00:00:00.000Z' as Instant, allDay: true });
    expect(dueGroupOf(t, today, 4, '2026-09-09T10:00:00.000Z' as Instant)).toBe('today');
  });

  it('分组时时钟规则也作用于整批任务', () => {
    const past = task('e', today, { dueAt: at('09:00'), allDay: false });
    const future = task('f', today, { dueAt: at('18:00'), allDay: false });
    const groups = groupTasksByDue(
      [past, future],
      today,
      (k) => k,
      '2026-09-09T10:00:00.000Z' as Instant,
    );
    expect(groups.map((g) => g.key)).toEqual(['overdue', 'today']);
    expect(groups[0]!.tasks.map((t) => t.id)).toEqual(['e']);
    expect(groups[1]!.tasks.map((t) => t.id)).toEqual(['f']);
  });
});

/*
 * 已完成的行不能进扁平清单。
 *
 * 「完成：整理上周纪要」在真机截图里躺在「已逾期」组里，还顶着红色过期
 * 徽标 —— 一条划掉的行反过来指控用户迟到。下面第二条是那条真机状态的
 * 反证：把同一批任务原样交给 `groupTasksByDue`，它会诚实地把完成的行分进
 * overdue，这正是过滤必须发生在它之前的原因。
 */
describe('flatListTasks — 只有未完成的事进扁平清单', () => {
  const today = localDateOf('2026-09-09T10:00:00.000Z' as Instant) as LocalDate;
  const yesterday = Date.parse(`${today}T00:00:00.000Z`) - 86_400_000;
  const pastDate = new Date(yesterday).toISOString().slice(0, 10) as LocalDate;

  const openTask = task('open-1', pastDate, { status: 'open' });
  const doneTask = task('done-1', pastDate, { status: 'done', completedAt: NOW });

  it('drops completed tasks and keeps open ones', () => {
    expect(flatListTasks([openTask, doneTask]).map((t) => t.id)).toEqual(['open-1']);
  });

  it('the unfiltered grouping is what produced the bug — this is the counter-proof', () => {
    const groups = groupTasksByDue([openTask, doneTask], today, (k) => k);
    const overdue = groups.find((g) => g.key === 'overdue');
    expect(overdue?.tasks.map((t) => t.id)).toContain('done-1');
  });

  it('after filtering, the overdue group holds only something genuinely late', () => {
    const groups = groupTasksByDue(flatListTasks([openTask, doneTask]), today, (k) => k);
    const overdue = groups.find((g) => g.key === 'overdue');
    expect(overdue?.tasks.map((t) => t.id)).toEqual(['open-1']);
  });
});
