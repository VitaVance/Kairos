import type { CalendarEntry, CalendarEvent, Task, TaskList } from './types.js';
import type { Item } from './item.js';
import { endOfDay, startOfDay } from '../shared/date.js';
import { duePrecisionOf } from './task.js';

export function eventToEntry(event: CalendarEvent, color: string): CalendarEntry {
  return {
    source: 'event',
    id: event.id,
    title: event.title,
    startAt: event.startAt,
    endAt: event.endAt,
    allDay: event.allDay,
    color,
    done: false,
    // Events are intervals, not buckets; there is no half-day to carry.
    period: null,
    // Carried so the event inspector can edit these in place. Before this they
    // were dropped here, which is why opening an event showed a blank notes
    // field and a "no list" value that would have been written back on save.
    notes: event.notes,
    listId: event.listId,
    /*
     * 日程总是「时刻」档 —— 它有真实的起止时刻，哪怕 `allDay` 为真
     * （那是「一整天」的会议，仍然是一个有始有终的区间）。日历靠这一档
     * 把它画成时间轴块，而不是某天档的方框。
     */
    granularity: 'time',
  };
}

/**
 * A task becomes a calendar entry only when it has a scheduling window.
 *
 * `day` and `period` tasks both occupy their whole local date (`allDay: true`),
 * so the calendar's existing all-day/grid split puts them in the all-day strip
 * without any view changes; only the chip's label needs `period` to say
 * 「上午」 instead of "全天". `time` tasks stay on the instant grid.
 *
 * A period task marks its half-day only in `period`; its instant window is the
 * same whole day as a day task, because the bucket is not a duration (drawing
 * 09:00–12:00 would turn it into a block the design explicitly rejects).
 */
export function taskToEntry(task: Task, color: string): CalendarEntry | null {
  if (task.dueAt === null || task.dueDate === null) return null;
  const start = task.dueAt;
  // `endOfDay` is the exclusive next midnight. The old `${date}T23:59:59.999`
  // relied on `Date.parse` reading an untimed string as local time; going
  // through Temporal makes that guarantee explicit (and it is the boundary
  // `isOverdue` uses, so the two can never disagree).
  const end = task.allDay ? endOfDay(task.dueDate) : task.dueAt;
  return {
    source: 'task',
    id: task.id,
    title: task.title,
    startAt: start,
    endAt: end,
    allDay: task.allDay,
    color,
    done: task.status === 'done',
    period: task.duePeriod,
    // 与行上的时间阶梯同源：`duePrecisionOf` 是精度的唯一判定，
    // 在这里再写一遍 switch 就会给它第二份真相。
    granularity: duePrecisionOf(task),
  };
}

/**
 * One `Item` becomes one calendar entry, with no knowledge of which of the old
 * two tables it used to live in. `granularity` is the only thing that decides
 * the shape (ADR 0004 §2 / ADR 0008).
 *
 * - `none`: not on the calendar at all — an unscheduled intention. `null`.
 * - `day` / `period`: placed on the all-day strip, spanning the whole local
 *   date. `period` carries its bucket so the chip can say 「上午」. This is why
 *   `startAt` being null on the coarse rungs is not a problem: their start is
 *   `startOfDay(dueDate)`, derived here, not a fabricated stored instant.
 * - `time`: a real interval. `endAt` null means "a moment", so end = start. The
 *   exclusive next-midnight end is only for the all-day rungs; a timed item that
 *   happens to end at a day boundary is not stretched.
 *
 * `done` is `status === 'done'`. `period` is null for every rung but `period`,
 * so a chip never shows a bucket its item does not have.
 */
export function itemToEntry(item: Item, color: string): CalendarEntry | null {
  if (item.dueDate === null) return null;

  if (item.granularity === 'time') {
    // A time item without a start instant is malformed (the writer always sets
    // one); treat it as unplaceable rather than inventing a position.
    if (item.startAt === null) return null;
    return {
      source: item.blocksTime ? 'event' : 'task',
      id: item.id,
      title: item.title,
      startAt: item.startAt,
      endAt: item.endAt ?? item.startAt,
      allDay: false,
      color,
      done: item.status === 'done',
      period: null,
      notes: item.blocksTime ? item.notes : undefined,
      listId: item.listId === '' ? null : item.listId,
      granularity: 'time',
    };
  }

  // day / period → the all-day strip. `startAt` is deliberately null in the item;
  // the strip positions it from the date.
  return {
    source: item.blocksTime ? 'event' : 'task',
    id: item.id,
    title: item.title,
    startAt: startOfDay(item.dueDate),
    endAt: endOfDay(item.dueDate),
    allDay: true,
    color,
    done: item.status === 'done',
    period: item.granularity === 'period' ? item.duePeriod : null,
    notes: item.blocksTime ? item.notes : undefined,
    listId: item.listId === '' ? null : item.listId,
    granularity: item.granularity,
  };
}

export function colorOfList(lists: readonly TaskList[], listId: string | null): string {
  const found = lists.find((l) => l.id === listId);
  // Entries with no list inherit their chip hue from the active palette, so a
  // list-less task never paints a baked neutral that ignores the theme.
  return found?.color ?? 'var(--tl-text-tertiary)';
}