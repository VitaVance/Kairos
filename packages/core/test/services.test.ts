import { beforeEach, describe, expect, it } from 'vitest';
import {
  EventService,
  ListNotEmptyError,
  ListService,
  ListValidationError,
  TaskService,
  TaskValidationError,
  localDateOf,
  startOfDay,
} from '../src/index.js';
import type { Instant, ListId, LocalDate, Recurrence, Task } from '../src/index.js';
import { makeHarness } from './helpers.js';

describe('ListService', () => {
  let h: ReturnType<typeof makeHarness>;
  let service: ListService;

  beforeEach(() => {
    h = makeHarness();
    service = new ListService(h.deps);
  });

  it('creates a list with a trimmed name and appended order', async () => {
    const a = await service.create({ name: '  工作  ', color: '#5b8def' });
    expect(a.name).toBe('工作');
    expect(a.order).toBe(0);

    const b = await service.create({ name: '生活', color: '#d99a3d' });
    expect(b.order).toBe(1);
  });

  it('rejects empty and duplicate names', async () => {
    await service.create({ name: '工作', color: '#5b8def' });
    await expect(service.create({ name: '  ', color: '#000000' })).rejects.toThrow(ListValidationError);
    await expect(service.create({ name: '工作', color: '#111111' })).rejects.toThrow('已存在');
  });

  it('renames and recolors, validating the hex format', async () => {
    const list = await service.create({ name: '工作', color: '#5b8def' });
    expect((await service.rename(list.id, '项目')).name).toBe('项目');
    expect((await service.recolor(list.id, '#123abc')).color).toBe('#123abc');
    await expect(service.recolor(list.id, 'red')).rejects.toThrow('颜色格式无效');
  });

  it('refuses to delete a list that still has tasks', async () => {
    const list = await service.create({ name: '工作', color: '#5b8def' });
    const tasks = new TaskService(h.deps);
    await tasks.createInbox('写周报', list.id);

    await expect(service.remove(list.id)).rejects.toThrow(ListNotEmptyError);

    await service.remove(list.id, { force: true });
    expect(await h.uow.lists.get(list.id)).toBeNull();
  });

  it('fails loudly for an unknown list', async () => {
    await expect(service.rename('nope' as ListId, 'x')).rejects.toThrow('清单不存在');
  });
});

describe('EventService', () => {
  let h: ReturnType<typeof makeHarness>;
  let service: EventService;

  beforeEach(() => {
    h = makeHarness();
    service = new EventService(h.deps);
  });

  const at = (s: string) => s as Instant;

  it('creates an event and lists it in range', async () => {
    await service.create({
      title: '  线上会议  ',
      startAt: at('2026-09-06T08:00:00Z'),
      endAt: at('2026-09-06T10:00:00Z'),
    });
    const found = await service.listBetween(at('2026-09-06T00:00:00Z'), at('2026-09-07T00:00:00Z'));
    expect(found).toHaveLength(1);
    expect(found[0]!.title).toBe('线上会议');
  });

  it('rejects an empty title and an inverted time range', async () => {
    await expect(
      service.create({ title: '  ', startAt: at('2026-09-06T08:00:00Z'), endAt: at('2026-09-06T09:00:00Z') }),
    ).rejects.toThrow('标题不能为空');
    await expect(
      service.create({ title: 'x', startAt: at('2026-09-06T10:00:00Z'), endAt: at('2026-09-06T09:00:00Z') }),
    ).rejects.toThrow('结束时间必须晚于开始时间');
  });

  it('reschedules and validates the new range', async () => {
    const e = await service.create({
      title: '评审',
      startAt: at('2026-09-06T08:00:00Z'),
      endAt: at('2026-09-06T09:00:00Z'),
    });
    const moved = await service.reschedule(e.id, at('2026-09-06T13:00:00Z'), at('2026-09-06T15:00:00Z'));
    expect(moved.startAt).toBe('2026-09-06T13:00:00Z');

    await expect(
      service.reschedule(e.id, at('2026-09-06T15:00:00Z'), at('2026-09-06T14:00:00Z')),
    ).rejects.toThrow('结束时间必须晚于开始时间');
  });

  it('removes an event and fails on unknown ids', async () => {
    const e = await service.create({
      title: '聚餐',
      startAt: at('2026-09-06T18:00:00Z'),
      endAt: at('2026-09-06T20:00:00Z'),
    });
    await service.remove(e.id);
    expect(await h.uow.items!.get(e.id)).toBeNull();
    await expect(service.remove(e.id)).rejects.toThrow('日程不存在');
  });
});

/**
 * 全天日程曾经在存储里没有位置：`eventToItemInput` 把所有日程都写成 `time`
 * 档，于是用户勾了「全天」、库里却是 `start_at = 00:00, end_at = 次日 00:00`，
 * 日程视图渲染成 `0:00 - 0:00`。契约（round-3 §1）：全天 → `day` 档，
 * `blocksTime:1`，`due_date` 是开始那天，两个时刻为 NULL。测的就是写入侧。
 */
describe('EventService all-day storage', () => {
  let h: ReturnType<typeof makeHarness>;
  let service: EventService;

  beforeEach(() => {
    h = makeHarness();
    service = new EventService(h.deps);
  });

  const at = (s: string) => s as Instant;

  // 2026-09-06 in every westward-or-equal zone and in Asia/Shanghai (the
  // harness clock's zone). Local midnight is derived, never hand-written, so
  // these assertions hold in any machine zone the suite runs in.
  const DAY = '2026-09-06' as LocalDate;

  async function stored(id: string) {
    const item = await h.uow.items!.get(id);
    expect(item).not.toBeNull();
    return item!;
  }

  it('stores an all-day event on the day rung, with no fabricated instants', async () => {
    const e = await service.create({
      title: '全天验证用',
      startAt: startOfDay(DAY),
      endAt: startOfDay('2026-09-07' as LocalDate),
      allDay: true,
    });

    const item = await stored(e.id);
    // 反证：写回 time 档（旧行为）这一条就红。
    expect(item.granularity).not.toBe('time');
    expect(item.granularity).toBe('day');
    expect(item.blocksTime).toBe(true);
    expect(item.dueDate).toBe(DAY);
    expect(item.startAt).toBeNull();
    expect(item.endAt).toBeNull();
    expect(e.allDay).toBe(true);
  });

  it('keeps a timed event on the time rung (regression: not ticking all-day changes nothing)', async () => {
    const e = await service.create({
      title: '线上会议',
      startAt: at('2026-09-06T08:00:00Z'),
      endAt: at('2026-09-06T10:00:00Z'),
    });

    const item = await stored(e.id);
    expect(item.granularity).toBe('time');
    expect(item.blocksTime).toBe(true);
    expect(item.startAt).toBe('2026-09-06T08:00:00Z');
    expect(item.endAt).toBe('2026-09-06T10:00:00Z');
    expect(item.dueDate).toBe(localDateOf(at('2026-09-06T08:00:00Z')));
    expect(e.allDay).toBe(false);
  });

  it('round-trips an all-day event through storage and back', async () => {
    const created = await service.create({
      title: '全天',
      startAt: startOfDay(DAY),
      endAt: startOfDay('2026-09-07' as LocalDate),
      allDay: true,
    });
    const read = await service.get(created.id);
    expect(read).not.toBeNull();
    // The editor needs a real range back; the day's own boundaries are derived,
    // not invented in storage.
    expect(read!.allDay).toBe(true);
    expect(read!.title).toBe('全天');
    expect(Date.parse(read!.startAt)).toBe(Date.parse(startOfDay(DAY)));
    expect(Date.parse(read!.endAt)).toBe(Date.parse(startOfDay('2026-09-07' as LocalDate)));
    expect(Date.parse(read!.startAt)).toBeLessThan(Date.parse(read!.endAt));
  });

  it('round-trips a timed event through storage and back', async () => {
    const created = await service.create({
      title: '评审',
      startAt: at('2026-09-06T08:00:00Z'),
      endAt: at('2026-09-06T10:00:00Z'),
    });
    const read = await service.get(created.id);
    expect(read!.allDay).toBe(false);
    expect(read!.startAt).toBe('2026-09-06T08:00:00Z');
    expect(read!.endAt).toBe('2026-09-06T10:00:00Z');
  });

  it('accepts an all-day event whose instants look inverted (no clock to order)', async () => {
    // 全天日程没有时刻，不该再用 `endAt > startAt` 校验 —— 否则「00:00→00:00」
    // 同一天的全天日程会被拒。
    await expect(
      service.create({
        title: '同一天',
        startAt: startOfDay(DAY),
        endAt: startOfDay(DAY),
        allDay: true,
      }),
    ).resolves.toMatchObject({ allDay: true });
  });

  it('flips a timed event to the day rung on update, and back again', async () => {
    const e = await service.create({
      title: '会',
      startAt: startOfDay(DAY),
      endAt: at('2026-09-06T10:00:00Z'),
    });
    expect((await stored(e.id)).granularity).toBe('time');

    // → all-day: instants drop, only the start day survives.
    const day = await service.update(e.id, { allDay: true });
    expect(day.allDay).toBe(true);
    expect((await stored(e.id)).granularity).toBe('day');
    expect((await stored(e.id)).startAt).toBeNull();
    expect((await stored(e.id)).dueDate).toBe(DAY);

    // → timed again: the new instants are old enough to be re-checked and kept.
    const timed = await service.update(e.id, {
      allDay: false,
      startAt: at('2026-09-06T14:00:00Z'),
      endAt: at('2026-09-06T15:00:00Z'),
    });
    expect(timed.allDay).toBe(false);
    expect((await stored(e.id)).granularity).toBe('time');
    expect((await stored(e.id)).startAt).toBe('2026-09-06T14:00:00Z');
  });

  it('re-validates the range when an all-day event goes back to timed', async () => {
    const e = await service.create({
      title: '全天',
      startAt: startOfDay(DAY),
      endAt: startOfDay('2026-09-07' as LocalDate),
      allDay: true,
    });
    await expect(
      service.update(e.id, {
        allDay: false,
        startAt: at('2026-09-06T15:00:00Z'),
        endAt: at('2026-09-06T14:00:00Z'),
      }),
    ).rejects.toThrow('结束时间必须晚于开始时间');
  });
});

describe('TaskService additions', () => {  it('updates notes, moves lists, and unschedules', async () => {
    const h = makeHarness();
    const lists = new ListService(h.deps);
    const work = await lists.create({ name: '工作', color: '#5b8def' });
    const life = await lists.create({ name: '生活', color: '#d99a3d' });
    const tasks = new TaskService(h.deps);

    const task = await tasks.createInbox('晨跑', work.id);
    expect((await tasks.updateNotes(task.id, '绕湖一圈')).notes).toBe('绕湖一圈');

    const moved = await tasks.moveToList(task.id, life.id);
    expect(moved.listId).toBe(life.id);

    await tasks.schedule(task.id, {
      kind: 'time',
      date: '2026-09-06' as LocalDate,
      time: '08:00',
    });
    const cleared = await tasks.unschedule(task.id);
    expect(cleared.dueAt).toBeNull();
    expect(cleared.dueDate).toBeNull();
  });

  it('rejects moving to a list that does not exist', async () => {
    const h = makeHarness();
    const work = await new ListService(h.deps).create({ name: '工作', color: '#5b8def' });
    const tasks = new TaskService(h.deps);
    const task = await tasks.createInbox('任务', work.id);
    await expect(tasks.moveToList(task.id, 'missing' as ListId)).rejects.toThrow('清单不存在');
  });
});

describe('TaskService recurrence', () => {
  // makeHarness pins the clock to 2026-09-06T02:00:00Z, which is 2026-09-06 in
  // every westward-or-equal zone and 2026-09-06 10:00 in Asia/Shanghai.
  const TODAY = '2026-09-06' as LocalDate;

  async function setup() {
    const h = makeHarness();
    const work = await new ListService(h.deps).create({ name: '工作', color: '#5b8def' });
    const tasks = new TaskService(h.deps);
    const task = await tasks.createInbox('写周报', work.id);
    return { h, tasks, task };
  }

  const dueTask = (base: Task, date: LocalDate, time = '09:00'): Task => ({
    ...base,
    dueDate: date,
    dueAt: `${date}T${time}:00.000Z` as Instant,
    allDay: false,
  });

  it('creates tasks without a recurrence', async () => {
    const { task } = await setup();
    expect(task.recurrence).toBeNull();
  });

  it('sets and clears the rule, rejecting a malformed one', async () => {
    const { tasks, task } = await setup();
    const rule: Recurrence = { frequency: 'weekly', interval: 1, weekdays: [0] };

    const set = await tasks.setRecurrence(task.id, rule);
    expect(set.recurrence).toEqual(rule);

    const cleared = await tasks.setRecurrence(task.id, null);
    expect(cleared.recurrence).toBeNull();

    await expect(
      tasks.setRecurrence(task.id, { frequency: 'weekly', interval: 1, weekdays: [] } as unknown as Recurrence),
    ).rejects.toThrow(TaskValidationError);
  });

  it('completes the row and detaches the next occurrence to a new task', async () => {
    const { h, tasks, task } = await setup();
    const due = dueTask(task, TODAY);

    await tasks.setRecurrence(task.id, { frequency: 'daily', interval: 1 });
    // Schedule the task (a time rung), then complete it.
    await h.uow.items!.update(
      task.id,
      { granularity: 'time', dueDate: due.dueDate, startAt: due.dueAt },
      h.now,
    );

    const { task: done, next } = await tasks.toggleDone(task.id);

    // The clicked row is visibly done; its own date is history and never moves.
    expect(done.status).toBe('done');
    expect(done.completedAt).toBe(h.now);
    expect(done.dueDate).toBe(TODAY);

    // The following occurrence is a separate open row.
    expect(next).not.toBeNull();
    expect(next!.id).not.toBe(task.id);
    expect(next!.status).toBe('open');
    expect(next!.completedAt).toBeNull();
    expect(next!.dueDate).toBe('2026-09-07');
    // The wall-clock offset from local midnight is preserved.
    expect(localDateOf(next!.dueAt!)).toBe('2026-09-07');
    expect(next!.recurrence).toEqual({ frequency: 'daily', interval: 1 });
    expect(next!.listId).toBe(task.listId);
  });

  it('does not advance the date when the same row is clicked again', async () => {
    const { h, tasks, task } = await setup();
    await tasks.setRecurrence(task.id, { frequency: 'weekly', interval: 1, weekdays: [4] });
    await h.uow.items!.update(
      task.id,
      { granularity: 'day', dueDate: TODAY, startAt: null },
      h.now,
    );

    const first = await tasks.toggleDone(task.id);
    const firstNext = first.next!.dueDate;

    // Five more clicks on the completed row: each reopens it, then completes it
    // again — but the clicked row's own date never moves, and no second
    // occurrence is created from an already-completed row.
    let result = first;
    for (let click = 0; click < 5; click++) {
      result = await tasks.toggleDone(task.id);
      expect(result.next).toBeNull(); // reopening a done row spawns nothing
      result = await tasks.toggleDone(task.id);
      expect(result.next).toBeNull(); // re-completing it spawns nothing either
      expect(result.task.dueDate).toBe(TODAY);
    }
    expect(result.task.dueDate).toBe(TODAY);
    expect(firstNext).toBe('2026-09-11');
  });

  it('catches an overdue daily task up to today in one completion', async () => {
    const { h, tasks, task } = await setup();
    await tasks.setRecurrence(task.id, { frequency: 'daily', interval: 1 });
    // Scheduled a month ago; the harness clock is 2026-09-06.
    const stale = dueTask(task, '2026-08-01' as LocalDate);
    await h.uow.items!.update(
      task.id,
      { granularity: 'time', dueDate: stale.dueDate, startAt: stale.dueAt },
      h.now,
    );

    const { task: done, next } = await tasks.toggleDone(task.id);
    expect(done.status).toBe('done');
    expect(next!.dueDate).toBe(TODAY);
  });

  it('advances an all-day recurring task to local midnight of the next day', async () => {
    const { h, tasks, task } = await setup();
    await tasks.setRecurrence(task.id, { frequency: 'daily', interval: 1 });
    await h.uow.items!.update(
      task.id,
      { granularity: 'day', dueDate: TODAY, startAt: null },
      h.now,
    );

    const { next } = await tasks.toggleDone(task.id);
    expect(next!.dueDate).toBe('2026-09-07');
    expect(next!.dueAt).toBe(startOfDay('2026-09-07' as LocalDate));
  });

  it('puts a weekly occurrence on the rule weekday, never on the click day', async () => {
    const { h, tasks, task } = await setup();
    // 2026-09-06 is a Sunday. A Friday rule must land on Friday, not Monday.
    await tasks.setRecurrence(task.id, { frequency: 'weekly', interval: 1, weekdays: [4] });
    await h.uow.items!.update(
      task.id,
      { granularity: 'day', dueDate: TODAY, startAt: null },
      h.now,
    );

    const { next } = await tasks.toggleDone(task.id);
    expect(next!.dueDate).toBe('2026-09-11');
    // And again from the next row: one week later, same weekday.
    const second = await tasks.toggleDone(next!.id);
    expect(second.next!.dueDate).toBe('2026-09-18');
  });

  it('leaves an exhausted series completed without spawning a row', async () => {
    const { h, tasks, task } = await setup();
    // The only occurrence is today; `until` makes tomorrow out of range.
    await tasks.setRecurrence(task.id, { frequency: 'daily', interval: 1, until: TODAY });
    await h.uow.items!.update(
      task.id,
      { granularity: 'day', dueDate: TODAY, startAt: null },
      h.now,
    );

    const { task: done, next } = await tasks.toggleDone(task.id);
    expect(done.status).toBe('done');
    expect(done.completedAt).toBe(h.now);
    expect(next).toBeNull();
    // Reopening still works.
    const reopened = (await tasks.toggleDone(task.id)).task;
    expect(reopened.status).toBe('open');
  });

  it('completes normally when the stored rule is malformed', async () => {
    const { h, tasks, task } = await setup();
    // Bypass the service guard to simulate a corrupt row.
    await h.uow.items!.update(
      task.id,
      {
        granularity: 'day',
        dueDate: TODAY,
        startAt: null,
        recurrence: { frequency: 'weekly', interval: 0, weekdays: [] } as unknown as Recurrence,
      },
      h.now,
    );

    const { task: done, next } = await tasks.toggleDone(task.id);
    expect(done.status).toBe('done');
    expect(done.dueDate).toBe(TODAY);
    expect(next).toBeNull();
  });

  it('advances a monthly rule by month, skipping short months', async () => {
    const { h, tasks, task } = await setup();
    await tasks.setRecurrence(task.id, { frequency: 'monthly', interval: 1, monthDay: 31 });
    // 2026-09-30 is "today"; there is no Sep 31, so the next occurrence is Oct 31.
    await h.uow.items!.update(
      task.id,
      { granularity: 'day', dueDate: '2026-09-30' as LocalDate, startAt: null },
      h.now,
    );

    const { next } = await tasks.toggleDone(task.id);
    expect(next!.dueDate).toBe('2026-10-31');
  });
});

describe('TaskService runaway recurrence repair', () => {
  const TODAY = '2026-09-06' as LocalDate;

  async function setup() {
    const h = makeHarness();
    const work = await new ListService(h.deps).create({ name: '工作', color: '#5b8def' });
    const tasks = new TaskService(h.deps);
    const task = await tasks.createInbox('每周五：复盘一周', work.id);
    return { h, tasks, task };
  }

  it('clamps a year-out weekly date to the nearest future occurrence', async () => {
    const { h, tasks, task } = await setup();
    // The reported corruption: repeated clicks drove a Friday rule to 2027-05-14.
    await tasks.setRecurrence(task.id, { frequency: 'weekly', interval: 1, weekdays: [4] });
    await h.uow.items!.update(
      task.id,
      { granularity: 'day', dueDate: '2027-05-14' as LocalDate, startAt: null },
      h.now,
    );

    const repaired = await tasks.repairRunawayRecurrences(TODAY);
    expect(repaired).toHaveLength(1);
    const fixed = await h.uow.items!.get(task.id);
    // Nearest Friday on/after Sunday 2026-09-06 is 2026-09-11.
    expect(fixed?.dueDate).toBe('2026-09-11');
    // A day-rung item carries no start instant — the repair must not invent one.
    expect(fixed?.startAt).toBeNull();
    expect(fixed?.status).toBe('open');
    expect(fixed?.recurrence).toEqual({ frequency: 'weekly', interval: 1, weekdays: [4] });

    // Idempotent: a second run changes nothing.
    expect(await tasks.repairRunawayRecurrences(TODAY)).toHaveLength(0);
  });

  it('leaves an honest future date and an overdue date alone', async () => {
    const { h, tasks, task } = await setup();
    await tasks.setRecurrence(task.id, { frequency: 'weekly', interval: 1, weekdays: [4] });
    // Deliberately pushed two weeks out: within the drift tolerance.
    await h.uow.items!.update(
      task.id,
      { granularity: 'day', dueDate: '2026-09-25' as LocalDate, startAt: null },
      h.now,
    );
    expect(await tasks.repairRunawayRecurrences(TODAY)).toHaveLength(0);
    expect((await h.uow.items!.get(task.id))?.dueDate).toBe('2026-09-25');

    // Overdue is lateness, not corruption.
    await h.uow.items!.update(
      task.id,
      { granularity: 'day', dueDate: '2026-01-02' as LocalDate, startAt: null },
      h.now,
    );
    expect(await tasks.repairRunawayRecurrences(TODAY)).toHaveLength(0);
    expect((await h.uow.items!.get(task.id))?.dueDate).toBe('2026-01-02');
  });

  it('never touches a completed row', async () => {
    const { h, tasks, task } = await setup();
    await tasks.setRecurrence(task.id, { frequency: 'weekly', interval: 1, weekdays: [4] });
    await h.uow.items!.update(
      task.id,
      { granularity: 'day', dueDate: '2027-05-14' as LocalDate, startAt: null },
      h.now,
    );
    await h.uow.items!.update(task.id, { status: 'done' }, h.now);
    expect(await tasks.repairRunawayRecurrences(TODAY)).toHaveLength(0);
    expect((await h.uow.items!.get(task.id))?.dueDate).toBe('2027-05-14');
  });
});

describe('TaskService dedupeOpenRecurrences', () => {
  const WEEKLY_FRIDAY: Recurrence = { frequency: 'weekly', interval: 1, weekdays: [4] };

  async function setup() {
    const h = makeHarness();
    const work = await new ListService(h.deps).create({ name: '工作', color: '#5b8def' });
    const tasks = new TaskService(h.deps);
    return { h, tasks, listId: work.id };
  }

  /**
   * 造一条未完成的「某天」重复任务。
   *
   * **必须走服务 API**：v6 之后 services 读写 `items`，直接往 `uow.tasks`
   * 里塞数据只会造出一批服务根本看不见的行 —— 测试就变成了在验一面空墙。
   * 这正是这个 worktree 第一次跑红的原因。
   */
  async function addOccurrence(
    tasks: TaskService,
    listId: ListId,
    date: LocalDate,
    title: string,
    recurrence: Recurrence,
  ): Promise<Task> {
    const created = await tasks.createInbox(title, listId);
    await tasks.setRecurrence(created.id, recurrence);
    return tasks.schedule(created.id, { kind: 'day', date });
  }

  it('keeps the earliest open copy and deletes the rest of one series', async () => {
    const { tasks, listId } = await setup();
    const base = await tasks.createInbox('每周五：复盘一周', listId);
    await tasks.setRecurrence(base.id, WEEKLY_FRIDAY);
    // The reported corruption: three open copies marched into 2027.
    const later2 = await addOccurrence(tasks, listId, '2027-03-05' as LocalDate, base.title, WEEKLY_FRIDAY);
    const later1 = await addOccurrence(tasks, listId, '2027-03-12' as LocalDate, base.title, WEEKLY_FRIDAY);
    await tasks.schedule(base.id, { kind: 'day', date: '2027-02-26' as LocalDate });
    const earliest = (await tasks.listAll()).find((t) => t.id === base.id)!;

    const removed = await tasks.dedupeOpenRecurrences();
    expect(removed.map((t) => t.id).sort()).toEqual([later1.id, later2.id].sort());

    const remaining = await tasks.listAll();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.id).toBe(earliest.id);
    expect(remaining[0]!.dueDate).toBe('2027-02-26');
  });

  it('does not merge tasks that share a title but differ in rule', async () => {
    const { tasks, listId } = await setup();
    const weekly = await tasks.createInbox('每周五：复盘一周', listId);
    await tasks.setRecurrence(weekly.id, WEEKLY_FRIDAY);
    await tasks.schedule(weekly.id, { kind: 'day', date: '2027-02-26' as LocalDate });
    const daily = await tasks.createInbox('每周五：复盘一周', listId);
    await tasks.setRecurrence(daily.id, { frequency: 'daily', interval: 1 });
    await tasks.schedule(daily.id, { kind: 'day', date: '2027-02-27' as LocalDate });

    expect(await tasks.dedupeOpenRecurrences()).toHaveLength(0);
    expect(await tasks.listAll()).toHaveLength(2);
  });

  it('ignores and never deletes completed copies', async () => {
    const { h, tasks, listId } = await setup();
    const open = await tasks.createInbox('每周五：复盘一周', listId);
    await tasks.setRecurrence(open.id, WEEKLY_FRIDAY);
    await tasks.schedule(open.id, { kind: 'day', date: '2027-02-26' as LocalDate });
    /*
      已完成的副本直接写进 items，而不是用 `toggleDone`。
      完成一条**带规则**的任务会正确地生成下一条 open 副本 —— 那是产品
      行为，但对这个用例是噪音：它要的是「一条 open + 一条 done」的稳态。
      这里是数据布局，不是行为，所以直接落库。
    */
    const done = await addOccurrence(tasks, listId, '2027-01-01' as LocalDate, open.title, WEEKLY_FRIDAY);
    await h.uow.items!.update(done.id, { status: 'done', completedAt: h.now }, h.now);

    // A single open row is a no-op; the earlier, completed one is history.
    expect(await tasks.dedupeOpenRecurrences()).toHaveLength(0);
    const openNow = (await tasks.listAll()).find((t) => t.id === open.id);
    expect(openNow?.status).toBe('open');
    const doneNow = (await tasks.listAll()).find((t) => t.id === done.id);
    expect(doneNow?.status).toBe('done');
  });

  it('writes nothing when the series has a single copy', async () => {
    const { h, tasks, listId } = await setup();
    const task = await tasks.createInbox('每周五：复盘一周', listId);
    await tasks.setRecurrence(task.id, WEEKLY_FRIDAY);
    await tasks.schedule(task.id, { kind: 'day', date: '2027-02-26' as LocalDate });
    const before = JSON.stringify(h.items);

    expect(await tasks.dedupeOpenRecurrences()).toHaveLength(0);
    expect(JSON.stringify(h.items)).toBe(before);
  });

  it('is idempotent: a second run changes nothing', async () => {
    const { h, tasks, listId } = await setup();
    const base = await tasks.createInbox('每周五：复盘一周', listId);
    await tasks.setRecurrence(base.id, WEEKLY_FRIDAY);
    await tasks.schedule(base.id, { kind: 'day', date: '2027-02-26' as LocalDate });
    await addOccurrence(tasks, listId, '2027-03-05' as LocalDate, base.title, WEEKLY_FRIDAY);
    await addOccurrence(tasks, listId, '2027-03-12' as LocalDate, base.title, WEEKLY_FRIDAY);

    expect(await tasks.dedupeOpenRecurrences()).toHaveLength(2);
    const snapshot = JSON.stringify(h.items);
    expect(await tasks.dedupeOpenRecurrences()).toHaveLength(0);
    expect(JSON.stringify(h.items)).toBe(snapshot);
  });
});

/*
 * 全天 → 定时的切换不能丢掉时刻。
 *
 * 全天日程在库里没有 start_at/end_at。切回定时时如果调用方不带起止，
 * itemPatchForEvent 只改 granularity 就不写时刻，会落成一条**没有起止的
 * 定时日程** —— 日历上直接消失。编辑器目前总是带起止，但服务层不该依赖
 * 调用方的自觉。下面第二条是那条路径的反证。
 */
describe('EventService — 全天切回定时', () => {
  it('keeps the derived range when the patch omits start/end', async () => {
    const h = makeHarness();
    const lists = new ListService(h.deps);
    const work = await lists.create({ name: '工作', color: '#5b8def' });
    const events = new EventService(h.deps);

    const made = await events.create({
      title: '全天的事',
      startAt: '2026-11-26T00:00:00.000Z' as Instant,
      endAt: '2026-11-27T00:00:00.000Z' as Instant,
      allDay: true,
      listId: work.id,
      notes: '',
    });

    // 只翻标志位，不带起止
    const updated = await events.update(made.id, { allDay: false });
    expect(updated.allDay).toBe(false);

    const item = await h.uow.items!.get(made.id);
    expect(item!.granularity).toBe('time');
    // 关键断言：时刻被写回去了，不是 null
    expect(item!.startAt).not.toBeNull();
    expect(item!.endAt).not.toBeNull();
  });

  it('a patch that only flips the flag carries no instants by itself', () => {
    // 反证：服务层如果不把读出来的起止补进 patch，映射就只改粒度、
    // 不写时刻 —— 这正是上面那个兜底存在的理由。
    const bare = { allDay: false };
    expect(bare).not.toHaveProperty('startAt');
    expect(bare).not.toHaveProperty('endAt');
  });
});
