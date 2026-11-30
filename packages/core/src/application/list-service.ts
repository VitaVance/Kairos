import type { Instant, ListId, NewEvent, NewList, TaskList } from '../domain/types.js';
import type { CalendarEvent, EventId } from '../domain/types.js';
import type { Item, ItemPatch, NewItem } from '../domain/item.js';
import { itemLocalDate } from '../domain/item.js';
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
    if (Date.parse(input.endAt) <= Date.parse(input.startAt)) {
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
    const startAt = patch.startAt ?? current.startAt;
    const endAt = patch.endAt ?? current.endAt;
    if (Date.parse(endAt) <= Date.parse(startAt)) {
      throw new EventValidationError('结束时间必须晚于开始时间');
    }
    const item = await this.items().update(id, itemPatchForEvent(patch), this.deps.clock.now());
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
  return {
    id: item.id as EventId,
    listId: item.listId === '' ? null : (item.listId as ListId),
    title: item.title,
    notes: item.notes,
    // A time item always has a start; a malformed one reads as a zero-length
    // moment at the epoch rather than throwing inside a list call.
    startAt: (item.startAt ?? item.dueDate ?? '1970-01-01T00:00:00.000Z') as Instant,
    endAt: (item.endAt ?? item.startAt ?? item.dueDate ?? '1970-01-01T00:00:00.000Z') as Instant,
    allDay: item.granularity !== 'time',
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

/**
 * `NewEvent` → the `NewItem` a calendar event is stored as: always the `time`
 * rung, `blocksTime: true` (ADR 0006), and `dueDate` derived from the start's
 * local date so the calendar can locate it. An "all-day" event is still a real
 * interval — its granularity stays `time` (ADR 0008 §2.2).
 */
function eventToItemInput(input: NewEvent, title: string): NewItem {
  return {
    listId: input.listId ?? '',
    title,
    notes: input.notes ?? '',
    granularity: 'time',
    startAt: input.startAt,
    endAt: input.endAt,
    dueDate: itemLocalDate(input.startAt),
    blocksTime: true,
  };
}

/**
 * Calendar-editor patch → `ItemPatch`. Only the fields the editor touches:
 * start/end/title/notes/list. `granularity` and `blocksTime` are NOT written —
 * a calendar edit must never quietly change "this is a time interval that
 * occupies time" into something else.
 */
function itemPatchForEvent(
  patch: Partial<Omit<CalendarEvent, 'id' | 'createdAt'>>,
): ItemPatch {
  return {
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
    ...(patch.listId !== undefined ? { listId: patch.listId ?? '' } : {}),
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
