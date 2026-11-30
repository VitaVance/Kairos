import type { Instant, ListId, NewEvent, NewList, TaskList } from '../domain/types.js';
import type { CalendarEvent, EventId } from '../domain/types.js';
import type { Item, ItemPatch, NewItem } from '../domain/item.js';
import { itemLocalDate } from '../domain/item.js';
import { endOfDay, startOfDay } from '../shared/date.js';
import type { Clock, IdGenerator, ItemRepository, UnitOfWork } from '../ports/repository.js';

/**
 * List use cases. Kept separate from TaskService because list lifecycle has
 * its own rules (ordering, deletion safety) and changing one should never
 * require touching the other — Interface Segregation at the service level.
 */
export class ListService {
  constructor(
    private readonly deps: { uow: UnitOfWork; clock: Clock; ids: IdGenerator },
  ) {}

  async listAll(): Promise<readonly TaskList[]> {
    return [...(await this.deps.uow.lists.list())].sort((a, b) => a.order - b.order);
  }

  async create(input: NewList): Promise<TaskList> {
    const name = input.name.trim();
    if (name.length === 0) throw new ListValidationError('清单名称不能为空');
    const existing = await this.deps.uow.lists.list();
    if (existing.some((l) => l.name === name && !l.archived)) {
      throw new ListValidationError(`清单已存在: ${name}`);
    }
    const order = input.order ?? existing.length;
    return this.deps.uow.lists.create({ ...input, name, order }, this.deps.clock.now());
  }

  async rename(id: ListId, name: string): Promise<TaskList> {
    const trimmed = name.trim();
    if (trimmed.length === 0) throw new ListValidationError('清单名称不能为空');
    await this.require(id);
    return this.deps.uow.lists.update(id, { name: trimmed }, this.deps.clock.now());
  }

  async recolor(id: ListId, color: string): Promise<TaskList> {
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
      throw new ListValidationError(`颜色格式无效: ${color}`);
    }
    await this.require(id);
    return this.deps.uow.lists.update(id, { color }, this.deps.clock.now());
  }

  async reorder(id: ListId, order: number): Promise<TaskList> {
    await this.require(id);
    return this.deps.uow.lists.update(id, { order }, this.deps.clock.now());
  }

  /**
   * Deletes a list. Refuses while it still holds tasks unless `force` is set —
   * an implicit cascade would silently destroy the user's work.
   */
  async remove(id: ListId, options: { force?: boolean } = {}): Promise<void> {
    await this.require(id);
    // 清单里的每一件事都是 `items` 里的一行 —— 占用与意图同表。
    const items = await this.items().list({ listId: id });
    if (items.length > 0 && !options.force) {
      throw new ListNotEmptyError(id, items.length);
    }
    await this.deps.uow.lists.remove(id);
  }

  private items(): ItemRepository {
    const repo = this.deps.uow.items;
    if (!repo) throw new Error('这个 UnitOfWork 不提供 items（schema v6 起必需）');
    return repo;
  }

  private async require(id: ListId): Promise<TaskList> {
    const list = await this.deps.uow.lists.get(id);
    if (!list) throw new ListValidationError(`清单不存在: ${id}`);
    return list;
  }
}

/**
 * Event use cases. Events are calendar-only (they are not tasks), so this is
 * the write side that CalendarService deliberately does not have.
 *
 * 存储层与 `TaskService` 共用一张 `items` 表（ADR 0008）：一个表、两个用例
 * 门面。日程就是 `blocksTime = true` 的 `time` 档条目 —— 它占用时间
 * （ADR 0006），所以日历读它，看板不读。对外形状仍是 `CalendarEvent`。
 */
export class EventService {
  constructor(
    private readonly deps: { uow: UnitOfWork; clock: Clock; ids: IdGenerator },
  ) {}

  private items(): ItemRepository {
    const repo = this.deps.uow.items;
    if (!repo) throw new Error('这个 UnitOfWork 不提供 items（schema v6 起必需）');
    return repo;
  }

  async listBetween(from: Instant, to: Instant): Promise<readonly CalendarEvent[]> {
    // 日历只读占用：`blocksTime: true`。「某天/半天」的任务是意图，不该在这里。
    const items = await this.items().list({ from, to, blocksTime: true });
    return items.map(eventFromItem);
  }

  /**
   * One event by id.
   *
   * The event inspector edits fields in place, so it needs the full stored row —
   * `CalendarEntry` is a view projection and cannot represent every field. The
   * repository already had `get()`; this only exposes it.
   */
  async get(id: EventId): Promise<CalendarEvent | null> {
    const item = await this.items().get(id);
    return item ? eventFromItem(item) : null;
  }

  async create(input: NewEvent): Promise<CalendarEvent> {
    const title = input.title.trim();
    if (title.length === 0) throw new EventValidationError('日程标题不能为空');
    // An all-day event has no clock time, so the "end after start" rule only
    // applies to the timed rung — its range is the day it starts on.
    if (!input.allDay && Date.parse(input.endAt) <= Date.parse(input.startAt)) {
      throw new EventValidationError('结束时间必须晚于开始时间');
    }
    const item = await this.items().create(eventToItemInput(input, title), this.deps.clock.now());
    return eventFromItem(item);
  }

  async update(
    id: EventId,
    patch: Partial<Omit<CalendarEvent, 'id' | 'createdAt'>>,
  ): Promise<CalendarEvent> {
    const currentItem = await this.items().get(id);
    if (!currentItem) throw new EventValidationError(`日程不存在: ${id}`);
    const current = eventFromItem(currentItem);
    // Switching to all-day drops the instants, so there is no range to order;
    // going back to a timed rung restores the check with the new values.
    const allDay = patch.allDay ?? current.allDay;
    if (!allDay) {
      const startAt = patch.startAt ?? current.startAt;
      const endAt = patch.endAt ?? current.endAt;
      if (Date.parse(endAt) <= Date.parse(startAt)) {
        throw new EventValidationError('结束时间必须晚于开始时间');
      }
    }
    /*
     * 从全天切回定时时，必须把**读出来的**起止写回去。
     *
     * 全天日程在库里没有 start_at/end_at（它们由 due_date 派生）。若调用方
     * 只传 `{ allDay: false }` 不传起止，itemPatchForEvent 会把 granularity
     * 改成 'time' 却不写任何时刻 —— 落成一条**没有起止的定时日程**，日历上
     * 直接消失。编辑器目前总是带起止，但服务层不该依赖调用方的自觉。
     */
    const turningTimed = current.allDay && patch.allDay === false;
    const effectivePatch = turningTimed
      ? { ...patch, startAt: patch.startAt ?? current.startAt, endAt: patch.endAt ?? current.endAt }
      : patch;
    const item = await this.items().update(id, itemPatchForEvent(effectivePatch), this.deps.clock.now());
    return eventFromItem(item);
  }

  async reschedule(id: EventId, startAt: Instant, endAt: Instant): Promise<CalendarEvent> {
    return this.update(id, { startAt, endAt });
  }

  async remove(id: EventId): Promise<void> {
    const current = await this.items().get(id);
    if (!current) throw new EventValidationError(`日程不存在: ${id}`);
    await this.items().remove(id);
  }
}

/** `Item` → `CalendarEvent`. The reverse of `eventToItemInput`, for reads. */
function eventFromItem(item: Item): CalendarEvent {
  const allDay = item.granularity !== 'time';
  /*
   * An all-day event has no stored instants (the whole local day is the
   * truth), but the editor still needs a range to seed its fields and to send
   * back on save. Derive the day's boundaries with the same helpers the
   * calendar strip uses (`itemToEntry`), rather than inventing a stored
   * midnight. A time item keeps its own start/end.
   */
  const startAt =
    allDay && item.dueDate !== null
      ? startOfDay(item.dueDate)
      : (item.startAt ?? item.dueDate ?? '1970-01-01T00:00:00.000Z');
  const endAt =
    allDay && item.dueDate !== null
      ? endOfDay(item.dueDate)
      : (item.endAt ?? item.startAt ?? item.dueDate ?? '1970-01-01T00:00:00.000Z');
  return {
    id: item.id as EventId,
    listId: item.listId === '' ? null : (item.listId as ListId),
    title: item.title,
    notes: item.notes,
    // A time item always has a start; a malformed one reads as a zero-length
    // moment at the epoch rather than throwing inside a list call.
    startAt: startAt as Instant,
    endAt: endAt as Instant,
    allDay,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

/**
 * `NewEvent` → the `NewItem` a calendar event is stored as. Always
 * `blocksTime: true` (ADR 0006) — an event occupies time whether it is a
 * timed block or a whole day.
 *
 * The user-visible `allDay` flag picks the rung:
 * - timed → `time`: real `startAt`/`endAt`, `dueDate` derived from the start's
 *   local date so the calendar can still locate it.
 * - all-day → `day`: only the start's local date is stored, `startAt`/`endAt`
 *   are null. The whole day is the truth; storing a midnight instant would be
 *   the fabricated-midnight bug the item model exists to avoid, and it made
 *   every all-day event render as `0:00 - 0:00` (ADR 0008 §2.2).
 *
 * The event's `endAt` is exclusive, so the stored `dueDate` is the start day:
 * a same-day all-day event (`start < end` on one local date) is one day.
 */
function eventToItemInput(input: NewEvent, title: string): NewItem {
  const day = itemLocalDate(input.startAt);
  if (input.allDay) {
    return {
      listId: input.listId ?? '',
      title,
      notes: input.notes ?? '',
      granularity: 'day',
      startAt: null,
      endAt: null,
      dueDate: day,
      blocksTime: true,
    };
  }
  return {
    listId: input.listId ?? '',
    title,
    notes: input.notes ?? '',
    granularity: 'time',
    startAt: input.startAt,
    endAt: input.endAt,
    dueDate: day,
    blocksTime: true,
  };
}

/**
 * Calendar-editor patch → `ItemPatch`. The fields the editor touches, plus the
 * rung switch: a patch that carries `allDay` flips between `time` and `day`.
 *
 * - `allDay: true` → `day`: null the instants and keep only the start day, so
 *   an all-day event reads back as `allDay: true` instead of a `0:00 - 0:00`
 *   block. `startAt` is the anchor; if the patch omits it the caller's
 *   `allDay` toggle still needs a date, so `dueDate` falls back alone.
 * - `allDay: false` → `time`: write the new instants back.
 * - no `allDay` → unchanged: a plain edit (title/notes/time) must never
 *   quietly change the rung.
 */
function itemPatchForEvent(
  patch: Partial<Omit<CalendarEvent, 'id' | 'createdAt'>>,
): ItemPatch {
  const allDay = patch.allDay;
  if (allDay === true) {
    return {
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
      ...(patch.listId !== undefined ? { listId: patch.listId ?? '' } : {}),
      granularity: 'day',
      startAt: null,
      endAt: null,
      ...(patch.startAt !== undefined ? { dueDate: itemLocalDate(patch.startAt) } : {}),
    };
  }
  return {
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
    ...(patch.listId !== undefined ? { listId: patch.listId ?? '' } : {}),
    ...(allDay === false ? { granularity: 'time' as const } : {}),
    ...(patch.startAt !== undefined
      ? { startAt: patch.startAt, dueDate: itemLocalDate(patch.startAt) }
      : {}),
    ...(patch.endAt !== undefined ? { endAt: patch.endAt } : {}),
  };
}

export class ListValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ListValidationError';
  }
}

export class ListNotEmptyError extends Error {
  constructor(
    readonly id: ListId,
    readonly taskCount: number,
  ) {
    super(`清单仍有 ${taskCount} 个任务`);
    this.name = 'ListNotEmptyError';
  }
}

export class EventValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EventValidationError';
  }
}
