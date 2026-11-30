import { describe, expect, it } from 'vitest';
import { CalendarService } from '../src/application/calendar-service.js';
import { EventService } from '../src/application/list-service.js';
import { TaskService } from '../src/application/task-service.js';
import { quadrantOf } from '../src/domain/task.js';
import { endOfDay, startOfDay } from '../src/shared/date.js';
import type {
  CalendarEvent,
  EventId,
  Instant,
  Item,
  ItemPatch,
  ListId,
  LocalDate,
  NewEvent,
  NewItem,
  NewList,
  NewTask,
  Task,
  TaskId,
  TaskList,
  TaskPatch,
  UnitOfWork,
} from '../src/index.js';

/** Tiny in-memory adapter — proves the ports are actually swappable. */
function makeHarness() {
  const lists: TaskList[] = [];
  const tasks: Task[] = [];
  const events: CalendarEvent[] = [];
  /** Storage the services actually read/write (schema v6). */
  const items: Item[] = [];
  let seq = 0;
  const now = '2026-09-06T02:00:00.000Z' as Instant;

  const uow: UnitOfWork = {
    lists: {
      async list() {
        return lists;
      },
      async get(id: ListId) {
        return lists.find((l) => l.id === id) ?? null;
      },
      async create(input: NewList, at: Instant) {
        const list: TaskList = {
          id: `l${++seq}` as ListId,
          name: input.name,
          color: input.color,
          order: input.order ?? lists.length,
          archived: false,
          createdAt: at,
          updatedAt: at,
        };
        lists.push(list);
        return list;
      },
      async restore(list: TaskList) { lists.push(list); return list; },
      async update(id: ListId, patch: Partial<Omit<TaskList, 'id' | 'createdAt'>>, at: Instant) {
        const i = lists.findIndex((l) => l.id === id);
        lists[i] = { ...lists[i]!, ...patch, updatedAt: at };
        return lists[i]!;
      },
      async remove(id: ListId) {
        const i = lists.findIndex((l) => l.id === id);
        if (i >= 0) lists.splice(i, 1);
      },
    },
    tasks: {
      async list(filter) {
        return tasks.filter(
          (t) =>
            (filter?.listId === undefined || t.listId === filter.listId) &&
            (filter?.status === undefined || t.status === filter.status),
        );
      },
      async get(id: TaskId) {
        return tasks.find((t) => t.id === id) ?? null;
      },
      async create(input: NewTask, at: Instant) {
        const task: Task = {
          id: `t${++seq}` as TaskId,
          listId: input.listId ?? ('l1' as ListId),
          title: input.title,
          notes: input.notes ?? '',
          status: 'open',
          important: input.important ?? false,
          urgent: input.urgent ?? false,
          dueAt: input.dueAt ?? null,
          dueDate: input.dueDate ?? null,
          allDay: input.allDay ?? false,
          duePeriod: input.duePeriod ?? null,
          recurrence: input.recurrence ?? null,
          completedAt: null,
          createdAt: at,
          updatedAt: at,
        };
        tasks.push(task);
        return task;
      },
      async restore(task: Task) { tasks.push(task); return task; },
      async update(id: TaskId, patch: TaskPatch, at: Instant) {
        const i = tasks.findIndex((t) => t.id === id);
        tasks[i] = { ...tasks[i]!, ...patch, updatedAt: at };
        return tasks[i]!;
      },
      async remove(id: TaskId) {
        const i = tasks.findIndex((t) => t.id === id);
        if (i >= 0) tasks.splice(i, 1);
      },
    },
    events: {
      async list() {
        return events;
      },
      async get(id: EventId) {
        return events.find((e) => e.id === id) ?? null;
      },
      async create(input: NewEvent, at: Instant) {
        const event: CalendarEvent = {
          id: `e${++seq}` as EventId,
          listId: input.listId ?? null,
          title: input.title,
          notes: input.notes ?? '',
          startAt: input.startAt,
          endAt: input.endAt,
          allDay: input.allDay ?? false,
          createdAt: at,
          updatedAt: at,
        };
        events.push(event);
        return event;
      },
      async restore(event: CalendarEvent) { events.push(event); return event; },
      async update(id: EventId, patch: Partial<Omit<CalendarEvent, 'id' | 'createdAt'>>, at: Instant) {
        const i = events.findIndex((e) => e.id === id);
        events[i] = { ...events[i]!, ...patch, updatedAt: at };
        return events[i]!;
      },
      async remove(id: EventId) {
        const i = events.findIndex((e) => e.id === id);
        if (i >= 0) events.splice(i, 1);
      },
    },
    items: {
      async list(filter) {
        return items.filter(
          (item) =>
            (filter?.listId === undefined || item.listId === filter.listId) &&
            (filter?.status === undefined || item.status === filter.status) &&
            (filter?.blocksTime === undefined || item.blocksTime === filter.blocksTime) &&
            (filter?.from === undefined ||
              Date.parse(item.endAt ?? item.startAt ?? '1970-01-01T00:00:00.000Z') >
                Date.parse(filter.from)) &&
            (filter?.to === undefined ||
              (item.startAt !== null && Date.parse(item.startAt) < Date.parse(filter.to))),
        );
      },
      async get(id: string) {
        return items.find((item) => item.id === id) ?? null;
      },
      async create(input: NewItem, at: Instant) {
        const item: Item = {
          id: `t${++seq}` as TaskId,
          listId: input.listId ?? ('l1' as ListId),
          title: input.title,
          notes: input.notes ?? '',
          status: 'open',
          important: input.important ?? false,
          urgent: input.urgent ?? false,
          granularity: input.granularity ?? 'none',
          startAt: input.startAt ?? null,
          endAt: input.endAt ?? null,
          dueDate: input.dueDate ?? null,
          duePeriod: input.duePeriod ?? null,
          blocksTime: input.blocksTime ?? false,
          recurrence: input.recurrence ?? null,
          completedAt: null,
          createdAt: at,
          updatedAt: at,
        };
        items.push(item);
        return item;
      },
      async restore(item: Item) {
        items.push(item);
        return item;
      },
      async update(id: string, patch: ItemPatch, at: Instant) {
        const i = items.findIndex((item) => item.id === id);
        items[i] = { ...items[i]!, ...patch, updatedAt: at };
        return items[i]!;
      },
      async remove(id: string) {
        const i = items.findIndex((item) => item.id === id);
        if (i >= 0) items.splice(i, 1);
      },
    },
  };

  const taskService = new TaskService({
    uow,
    clock: { now: () => now },
    ids: {
      task: () => `t${++seq}` as TaskId,
      list: () => `l${++seq}` as ListId,
      event: () => `e${++seq}` as EventId,
    },
  });
  const calendarService = new CalendarService({ uow });
  const eventsService = new EventService({
    uow,
    clock: { now: () => now },
    ids: {
      task: () => `t${++seq}` as TaskId,
      list: () => `l${++seq}` as ListId,
      event: () => `e${++seq}` as EventId,
    },
  });

  return { uow, taskService, calendarService, eventsService, lists, tasks, events, items, now };
}

describe('TaskService', () => {
  it('creates an inbox task in the first list and rejects empty titles', async () => {
    const h = makeHarness();
    const list = await h.uow.lists.create({ name: '收集箱', color: '#999' }, h.now);

    const task = await h.taskService.createInbox('  晨跑  ', list.id);
    expect(task.title).toBe('晨跑');
    expect(task.status).toBe('open');
    await expect(h.taskService.createInbox('   ', list.id)).rejects.toThrow('不能为空');
  });

  it('moves a task between quadrants by flipping its axes', async () => {
    const h = makeHarness();
    const list = await h.uow.lists.create({ name: '工作', color: '#5b5bd6' }, h.now);
    const task = await h.taskService.createInbox('制定营销策略', list.id);

    const moved = await h.taskService.moveToQuadrant(task.id, 'urgent-important');
    expect(quadrantOf(moved)).toBe('urgent-important');

    const moved2 = await h.taskService.moveToQuadrant(task.id, 'not-urgent-important');
    expect(quadrantOf(moved2)).toBe('not-urgent-important');
  });

  it('toggles done and back, stamping completedAt', async () => {
    const h = makeHarness();
    const list = await h.uow.lists.create({ name: '生活', color: '#6b8a5e' }, h.now);
    const task = await h.taskService.createInbox('拿快递', list.id);

    const done = (await h.taskService.toggleDone(task.id)).task;
    expect(done.status).toBe('done');
    expect(done.completedAt).toBe(h.now);

    const reopened = (await h.taskService.toggleDone(task.id)).task;
    expect(reopened.status).toBe('open');
    expect(reopened.completedAt).toBeNull();
  });

  it('fails loudly when the task does not exist', async () => {
    const h = makeHarness();
    await expect(h.taskService.toggleDone('nope' as TaskId)).rejects.toThrow('任务不存在');
  });
});

describe('CalendarService', () => {
  it('merges scheduled tasks and events into one entry stream', async () => {
    const h = makeHarness();
    const list = await h.uow.lists.create({ name: '工作', color: '#4a6d8c' }, h.now);
    const task = await h.taskService.createInbox('产品评审', list.id);
    await h.taskService.schedule(task.id, {
      kind: 'time',
      date: '2026-09-06' as LocalDate,
      time: '13:00',
    });
    // Seed the event through the real write path (EventService), so the item is
    // a `blocksTime` time-rung row the calendar will actually read.
    await h.eventsService.create({
      title: '线上会议',
      startAt: '2026-09-06T08:00:00.000Z' as Instant,
      endAt: '2026-09-06T10:00:00.000Z' as Instant,
    });

    // One day's window, the same span `entriesForDay` used to pass through.
    const day = await h.calendarService.entriesBetween(
      startOfDay('2026-09-06' as LocalDate),
      endOfDay('2026-09-06' as LocalDate),
    );
    expect(day).toHaveLength(2);
    // Ordering is by start instant, so pick out the sources rather than
    // assuming the task's local wall clock lands before the UTC event.
    expect(day.find((e) => e.source === 'event')!.title).toBe('线上会议');
    const taskEntry = day.find((e) => e.source === 'task')!;
    expect(taskEntry.color).toBe('#4a6d8c');
    expect(taskEntry.allDay).toBe(false);
  });

  /**
   * A day-rung item stores `start_at = NULL` (ADR 0008 §2.2), so the calendar
   * must not window by the stored instant — otherwise 「周五」 tasks silently
   * disappear from the calendar even though they belong on it. This locks the
   * `repo.list()` + JS-window read that replaced the old unfiltered-task read.
   */
  it('shows a day-granularity task (no start instant) on its own date', async () => {
    const h = makeHarness();
    const list = await h.uow.lists.create({ name: '工作', color: '#4a6d8c' }, h.now);
    const task = await h.taskService.createInbox('交周报', list.id);
    await h.taskService.schedule(task.id, { kind: 'day', date: '2026-09-08' as LocalDate });

    const day = await h.calendarService.entriesBetween(
      startOfDay('2026-09-08' as LocalDate),
      endOfDay('2026-09-08' as LocalDate),
    );
    expect(day.map((e) => e.id)).toContain(task.id);

    // …and nowhere else: it must not leak into a neighbouring day.
    const before = await h.calendarService.entriesBetween(
      startOfDay('2026-09-07' as LocalDate),
      endOfDay('2026-09-07' as LocalDate),
    );
    expect(before.map((e) => e.id)).not.toContain(task.id);
  });
});

describe('domain rules', () => {
  it('derives quadrants from the two axes', () => {
    expect(quadrantOf({ important: true, urgent: true })).toBe('urgent-important');
    expect(quadrantOf({ important: true, urgent: false })).toBe('not-urgent-important');
    expect(quadrantOf({ important: false, urgent: true })).toBe('urgent-not-important');
    expect(quadrantOf({ important: false, urgent: false })).toBe('unimportant');
  });
});
