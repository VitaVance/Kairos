import type {
  CalendarEvent,
  EventId,
  Instant,
  ListId,
  NewEvent,
  NewList,
  NewTask,
  Task,
  TaskId,
  TaskList,
  TaskPatch,
} from '../domain/types.js';
import type { Item, ItemPatch, NewItem } from '../domain/item.js';

/**
 * Ports (interfaces) the domain needs from the outside world.
 *
 * The core layer declares these; adapters (SQLite, Tauri, in-memory, a remote
 * API later) implement them. Nothing in core may import an adapter — that is
 * the whole point: swap storage without touching business rules.
 */

/**
 * 一个概念的持久化端口（ADR 0008）。
 *
 * 它同时覆盖原来 `TaskRepository` 和 `EventRepository` 的全部能力 ——
 * 因为它们本来就只是同一件事的两种精度。`list({ from, to })` 供日历用，
 * `list({ listId, status })` 供看板与清单用，`list()` 就是全部。
 */
export interface ItemRepository {
  /**
   * 范围过滤用**区间重叠**语义，不是「起点落在范围内」。
   *
   * 差别只在一件跨天的事上：08:00–次日 10:00 的出差，起点在前一天。
   * 按起点过滤，第二天那一格看不到它 —— 而它明明占着那一天。
   */
  list(filter?: {
    listId?: ListId;
    status?: Item['status'];
    from?: Instant;
    to?: Instant;
    /**
     * ADR 0006：`true` 只要**占用**（日程），`false` 只要**意图**（任务形态）。
     * 服务层靠它把一张表拆回两个用例门面 —— 看板读 `false`，日历读 `true`。
     *
     * 可选：不传就是全部，和旧的两个仓库各自 `list()` 的并集同义。
     * 两个适配器必须逐字同义，见 `items-contract.test.ts`。
     */
    blocksTime?: boolean;
  }): Promise<readonly Item[]>;
  get(id: string): Promise<Item | null>;
  create(input: NewItem, now: Instant): Promise<Item>;
  /** Inserts verbatim, id included. Restore/import only. */
  restore(item: Item): Promise<Item>;
  update(id: string, patch: ItemPatch, now: Instant): Promise<Item>;
  remove(id: string): Promise<void>;
}

export interface TaskRepository {
  list(filter?: { listId?: ListId; status?: Task['status'] }): Promise<readonly Task[]>;
  get(id: TaskId): Promise<Task | null>;
  create(input: NewTask, now: Instant): Promise<Task>;
  /**
   * Inserts a task verbatim, id included. Restore/import only — the id is
   * supplied by the caller, which is why it cannot reuse `create`.
   */
  restore(task: Task): Promise<Task>;
  update(id: TaskId, patch: TaskPatch, now: Instant): Promise<Task>;
  remove(id: TaskId): Promise<void>;
}

export interface ListRepository {
  list(): Promise<readonly TaskList[]>;
  get(id: ListId): Promise<TaskList | null>;
  create(input: NewList, now: Instant): Promise<TaskList>;
  restore(list: TaskList): Promise<TaskList>;
  update(id: ListId, patch: Partial<Omit<TaskList, 'id' | 'createdAt'>>, now: Instant): Promise<TaskList>;
  remove(id: ListId): Promise<void>;
}

export interface EventRepository {
  list(filter?: { from?: Instant; to?: Instant }): Promise<readonly CalendarEvent[]>;
  get(id: EventId): Promise<CalendarEvent | null>;
  create(input: NewEvent, now: Instant): Promise<CalendarEvent>;
  restore(event: CalendarEvent): Promise<CalendarEvent>;
  update(id: EventId, patch: Partial<Omit<CalendarEvent, 'id' | 'createdAt'>>, now: Instant): Promise<CalendarEvent>;
  remove(id: EventId): Promise<void>;
}

/** All persistence the app needs, grouped so a single adapter can satisfy it. */
export interface UnitOfWork {
  readonly tasks: TaskRepository;
  readonly lists: ListRepository;
  readonly events: EventRepository;
  /**
   * v6 起的新表。**可选**，因为 B 阶段是分步落地的，而「可选」在这里
   * 是有意义的：手写的测试假仓库、只读的投影、导入预览都可以合法地
   * 没有它。把必需化了只会逼它们编一个空壳实现，那比没有更糟。
   *
   * 真正的实现（SQLite / 内存）都提供它，并且必须**双写**旧仓库 ——
   * 见 `SqliteUnitOfWork` 的说明。
   */
  readonly items?: ItemRepository;
}

/** Injected clock — makes time-dependent rules testable. */
export interface Clock {
  now(): Instant;
}

/** Injected id source — keeps ids deterministic in tests. */
export interface IdGenerator {
  task(): TaskId;
  list(): ListId;
  event(): EventId;
}
