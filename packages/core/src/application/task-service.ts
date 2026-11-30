import { compareTasks, daysFromToday, quadrantOf } from '../domain/task.js';
import type { Recurrence } from '../domain/recurrence.js';
import { isValidRecurrence, nextOccurrence, previousOccurrence } from '../domain/recurrence.js';
import type {
  DuePeriod,
  Instant,
  ListId,
  LocalDate,
  Quadrant,
  Task,
  TaskId,
} from '../domain/types.js';
import type { ItemPatch, NewItem } from '../domain/item.js';
import { taskFromItem } from '../domain/item.js';
import type { Clock, IdGenerator, ItemRepository, UnitOfWork } from '../ports/repository.js';
import { endOfDay, instantAtLocal, localDateOf, startOfDay } from '../shared/date.js';

/**
 * What one completion did.
 *
 * `task` is the row the caller toggled. `next` is the freshly created
 * occurrence when a recurring task was completed, and `null` for every other
 * case. The UI needs the spawned row's id to make undo exact: reversing a
 * recurring completion is "delete the next occurrence and reopen this one",
 * which is not `toggleDone` again.
 */
export interface ToggleDoneResult {
  readonly task: Task;
  readonly next: Task | null;
}

/**
 * The four mutually exclusive ways a task can be scheduled.
 *
 * This replaced `schedule(id, dueAt, dueDate, allDay)`, which forced every
 * caller to invent a midnight instant for a day-precision task and left
 * `(allDay, duePeriod)` as two parameters nothing stopped from contradicting
 * each other. As a union, "a period with an exact time" is not a state the
 * type system will let anyone express.
 *
 * `time` carries "HH:MM" rather than an `Instant`: the service already needs
 * the local `date` to write `dueDate`, and accepting an instant would let a
 * caller pass one on a different day, silently producing an entry whose
 * `dueDate` and `dueAt` disagree. One conversion, in one place, from the two
 * fields that actually define it.
 */
export type TaskSchedule =
  | { readonly kind: 'none' }
  | { readonly kind: 'day'; readonly date: LocalDate }
  | { readonly kind: 'period'; readonly date: LocalDate; readonly period: DuePeriod }
  | { readonly kind: 'time'; readonly date: LocalDate; readonly time: string };

export interface TaskServiceDeps {
  readonly uow: UnitOfWork;
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

/**
 * Use cases for tasks. One reason to change: task-related business rules.
 * Storage lives behind `uow`; time behind `clock`; identity behind `ids`.
 *
 * 存储层已经是「一个概念」（ADR 0008）：读写 `uow.items`，对外仍是 `Task`。
 * `taskFromItem` 是那条兼容缝 —— 它把 `Item` 摊平回调用点认得的形状，所以
 * 这一层以上零改动。`day` / `period` 档读回时会补一个本地午夜给 `dueAt`，
 * 但**写**的时候绝不存伪造的午夜：粗档的 `startAt` 一律写 null。
 */
export class TaskService {
  constructor(private readonly deps: TaskServiceDeps) {}

  /** v6 起 `items` 是必需的存储；旧假仓库可以没有，所以这里显式收窄。 */
  private items(): ItemRepository {
    const repo = this.deps.uow.items;
    if (!repo) throw new Error('这个 UnitOfWork 不提供 items（schema v6 起必需）');
    return repo;
  }

  async listAll(): Promise<readonly Task[]> {
    // 看板与清单只读「意图」：占用（日程）属于日历，不属于看板（ADR 0006 §2.3）。
    const items = await this.items().list({ blocksTime: false });
    return items.map(taskFromItem).sort(compareTasks);
  }

  async listByQuadrant(quadrant: Quadrant): Promise<readonly Task[]> {
    return (await this.listAll()).filter((t) => quadrantOf(t) === quadrant);
  }

  async createInbox(title: string, listId: ListId): Promise<Task> {
    const trimmed = title.trim();
    if (trimmed.length === 0) throw new TaskValidationError('任务标题不能为空');
    const input: NewItem = {
      title: trimmed,
      listId,
      notes: '',
      important: false,
      urgent: false,
      granularity: 'none',
      blocksTime: false,
      recurrence: null,
    };
    const item = await this.items().create(input, this.deps.clock.now());
    await this.ensureListExists(listId);
    return taskFromItem(item);
  }

  /**
   * Complete or reopen a task.
   *
   * A recurring task is detached, not rolled: completing the current occurrence
   * marks *this row* done and creates a new open row for the next occurrence,
   * one period later. The old shape — advance `dueDate` on the same row and
   * leave it open — meant the completion control could never produce a tick, so
   * a click was indistinguishable from a no-op and repeated clicks walked the
   * date into the next decade. See `.handoff/recurring-completion.md`.
   *
   * The second row is the cost, and it is the honest one: the list history shows
   * "last Friday: done" and "next Friday: open" as two facts, which is exactly
   * what happened. In-place completion (done *and* future-dated on one row) was
   * rejected because a done row is read as history everywhere in the UI.
   *
   * Reopening closes the loop: a done recurring row reopens in place. The next
   * occurrence, if it exists, is a separate row and is left alone — undoing a
   * completion is the UI's job (`useTasks` deletes the row it created).
   */
  async toggleDone(id: TaskId): Promise<ToggleDoneResult> {
    const task = await this.require(id);
    const now = this.deps.clock.now();
    if (task.status === 'open') {
      // An undated task has no occurrence to advance from; it simply completes.
      if (
        task.dueDate !== null &&
        task.recurrence !== null &&
        isValidRecurrence(task.recurrence)
      ) {
        const nextDate = nextOccurrenceDate(task, now);
        if (nextDate !== null) {
          // Dedupe first: re-completing after an untick must not spawn a second
          // copy of the same occurrence. The row created the first time is still
          // open and is the series' next instance. Returning `next: null` also
          // keeps undo honest — it must not delete a row this completion did not
          // make. Checked before the status write so a no-op completion costs one
          // read instead of a needless update.
          if (await this.hasOpenOccurrence(task, nextDate)) {
            const done = await this.items().update(
              id,
              { status: 'done', completedAt: now },
              now,
            );
            return { task: taskFromItem(done), next: null };
          }
          const done = await this.items().update(
            id,
            { status: 'done', completedAt: now },
            now,
          );
          const next = await this.items().create(seedNextOccurrence(task, nextDate), now);
          return { task: taskFromItem(done), next: taskFromItem(next) };
        }
      }
      const done = await this.items().update(id, { status: 'done', completedAt: now }, now);
      return { task: taskFromItem(done), next: null };
    }
    const reopened = await this.items().update(
      id,
      { status: 'open', completedAt: null },
      now,
    );
    return { task: taskFromItem(reopened), next: null };
  }

  /**
   * Correction for the old click-to-roll bug.
   *
   * Before this fix, every completion of a recurring task advanced its due date
   * a period and left it open. A user who clicked repeatedly drove the date
   * arbitrarily far into the future (the reported row sat at 2027-05-14). Such a
   * date is corruption, not intent, so it is clamped to the nearest occurrence
   * of the task's own rule on or after today. Time of day is preserved.
   *
   * Safety rail: only a date at least `REPAIR_MIN_DRIFT_DAYS` past the rule's
   * next honest occurrence is touched, so a task the user deliberately pushed
   * out by a few weeks keeps its date. Idempotent — a repaired row no longer
   * drifts, and an overdue row (drift negative) is never repaired.
   *
   * Returns the rows that were rewritten, so the boot path can log/report them.
   *
   * Note: clamping several runaway copies of one series can land them all on
   * the same date; `dedupeOpenRecurrences()` runs afterwards to keep one.
   */
  async repairRunawayRecurrences(today?: LocalDate): Promise<readonly Task[]> {
    const now = this.deps.clock.now();
    const floor = today ?? localDateOf(now);
    const repaired: Task[] = [];

    for (const item of await this.items().list({ blocksTime: false })) {
      const task = taskFromItem(item);
      if (task.status !== 'open') continue;
      const rule = task.recurrence;
      if (rule === null || !isValidRecurrence(rule)) continue;
      if (task.dueDate === null) continue;
      // Only a future date can be runaway corruption: an overdue task is
      // ordinary lateness and its date is what the user last saw.
      if (task.dueDate <= floor) continue;

      // Walk the rule's own grid backwards from the stored date until it
      // crosses today. The last value still on/after today is the earliest
      // honest occurrence — this step ignores the corrupt value's distance,
      // so no amount of runaway clicks can survive it.
      const expected = walkBackToFloor(rule, task.dueDate, floor);
      if (expected === null) continue;
      if (rule.until != null && expected > rule.until) continue;
      if (daysBetween(expected, task.dueDate) < REPAIR_MIN_DRIFT_DAYS) continue;

      const updated = await this.items().update(item.id, schedulingFieldsFor(task, expected), now);
      repaired.push(taskFromItem(updated));
    }

    return repaired;
  }

  /**
   * Collapse duplicate open occurrences of one recurring series.
   *
   * The old click-to-roll bug — and, for dates already on the rule's grid, the
   * repair pass above, which clamps every runaway copy onto the *same* honest
   * date — could leave several open rows of one series (same list, title and
   * rule) at different dates. `hasOpenOccurrence()` only stops a same-day
   * duplicate, so it cannot see these: each runaway row had a different date.
   * This is the backstop that removes them.
   *
   * Identity is `(listId, title, recurrence)`, compared by value via
   * `sameRecurrence` so key order and duplicate weekdays do not split a series,
   * while two tasks that share a title but not a rule stay separate. Only open
   * rows with a valid rule and a due date are candidates: completed copies are
   * history, and an undated row has no occurrence date to rank.
   *
   * Keeps the earliest-dated copy and deletes the rest (ties broken by creation
   * order, then id, so the survivor never depends on store iteration order).
   * Idempotent — a second run finds at most one open row per series. Returns the
   * deleted rows so the boot path can log their id + title for recovery.
   */
  async dedupeOpenRecurrences(): Promise<readonly Task[]> {
    const groups: Array<{
      listId: ListId;
      title: string;
      recurrence: Recurrence;
      tasks: Task[];
    }> = [];

    // 读 items —— 不是旧的 tasks 表。v6 之后 tasks 只是迁移源，往那里去重
    // 等于对着一面空墙干活（真实数据全在 items 里）。
    for (const item of await this.items().list({ blocksTime: false })) {
      const task = taskFromItem(item);
      if (task.status !== 'open') continue;
      const rule = task.recurrence;
      if (rule === null || !isValidRecurrence(rule)) continue;
      if (task.dueDate === null) continue;

      let group = groups.find(
        (g) =>
          g.listId === task.listId &&
          g.title === task.title &&
          sameRecurrence(g.recurrence, rule),
      );
      if (group === undefined) {
        group = { listId: task.listId, title: task.title, recurrence: rule, tasks: [] };
        groups.push(group);
      }
      group.tasks.push(task);
    }

    const removed: Task[] = [];
    for (const group of groups) {
      if (group.tasks.length < 2) continue;
      const sorted = [...group.tasks].sort(compareOccurrence);
      for (const task of sorted.slice(1)) {
        await this.items().remove(task.id);
        removed.push(task);
      }
    }
    return removed;
  }

  /** Moving a task between quadrants flips its two boolean axes. */
  async moveToQuadrant(id: TaskId, quadrant: Quadrant): Promise<Task> {
    await this.require(id);
    const now = this.deps.clock.now();
    const patch: ItemPatch = {
      important: quadrant === 'urgent-important' || quadrant === 'not-urgent-important',
      urgent: quadrant === 'urgent-important' || quadrant === 'urgent-not-important',
    };
    return taskFromItem(await this.items().update(id, patch, now));
  }

  /**
   * Set a task's scheduling to one of the four precisions.
   *
   * 写入的是 `Item` 的精度模型（ADR 0008 §2.2），而不是旧的三个时间字段：
   *   - `none`   ⇒ `granularity: 'none'`，时间字段全 null
   *   - `day`    ⇒ `granularity: 'day'`，只写 `dueDate`，`startAt` **null**
   *   - `period` ⇒ `granularity: 'period'`，写 `dueDate` + `duePeriod`，`startAt` **null**
   *   - `time`   ⇒ `granularity: 'time'`，写 `startAt` + `dueDate`
   * `day` / `period` 档把 `startAt` 设为 null 正是这次迁移要消灭的东西：
   * 粗档没有「时刻」，存一个伪造的本地午夜会让「某天」和「某天 00:00」
   * 在数据上再也分不开。
   *
   * Every branch is built as a whole, so a patch can never carry half of one
   * precision and half of another.
   */
  async schedule(id: TaskId, schedule: TaskSchedule): Promise<Task> {
    await this.require(id);
    return taskFromItem(
      await this.items().update(id, patchForSchedule(schedule), this.deps.clock.now()),
    );
  }

  async rename(id: TaskId, title: string): Promise<Task> {
    const trimmed = title.trim();
    if (trimmed.length === 0) throw new TaskValidationError('任务标题不能为空');
    await this.require(id);
    return taskFromItem(
      await this.items().update(id, { title: trimmed }, this.deps.clock.now()),
    );
  }

  /** Free-form notes shown in the task detail panel. */
  async updateNotes(id: TaskId, notes: string): Promise<Task> {
    await this.require(id);
    return taskFromItem(await this.items().update(id, { notes }, this.deps.clock.now()));
  }

  /** Move a task to a different list, keeping its other fields. */
  async moveToList(id: TaskId, listId: ListId): Promise<Task> {
    await this.require(id);
    await this.ensureListExists(listId);
    return taskFromItem(await this.items().update(id, { listId }, this.deps.clock.now()));
  }

  /** Clear a task's scheduling, returning it to the inbox. */
  async unschedule(id: TaskId): Promise<Task> {
    await this.require(id);
    return taskFromItem(
      await this.items().update(id, patchForSchedule({ kind: 'none' }), this.deps.clock.now()),
    );
  }

  /**
   * Set or clear how a task repeats. Rejects a structurally invalid rule so a
   * typo cannot reach storage; `null` turns repetition off.
   */
  async setRecurrence(id: TaskId, recurrence: Recurrence | null): Promise<Task> {
    if (recurrence !== null && !isValidRecurrence(recurrence)) {
      throw new TaskValidationError('重复规则无效');
    }
    await this.require(id);
    return taskFromItem(
      await this.items().update(id, { recurrence }, this.deps.clock.now()),
    );
  }

  async remove(id: TaskId): Promise<void> {
    await this.require(id);
    await this.items().remove(id);
  }

  private async require(id: TaskId): Promise<Task> {
    const item = await this.items().get(id);
    if (!item) throw new TaskNotFoundError(id);
    return taskFromItem(item);
  }

  /**
   * True when an open row already represents `date` in this task's series.
   *
   * Identity is (list, title, rule, due date): the fields the spawned row
   * copies verbatim. Two unrelated tasks that happen to match on all four are
   * indistinguishable as occurrences anyway, so treating one as the other is
   * harmless — and it is the only series identity available without a schema
   * change.
   */
  private async hasOpenOccurrence(task: Task, date: LocalDate): Promise<boolean> {
    const others = (await this.items().list({ blocksTime: false })).map(taskFromItem);
    return others.some(
      (other) =>
        other.id !== task.id &&
        other.status === 'open' &&
        other.listId === task.listId &&
        other.title === task.title &&
        other.dueDate === date &&
        sameRecurrence(other.recurrence, task.recurrence),
    );
  }

  private async ensureListExists(listId: ListId): Promise<void> {
    const list = await this.deps.uow.lists.get(listId);
    if (!list) throw new TaskValidationError(`清单不存在: ${listId}`);
  }
}

export class TaskValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TaskValidationError';
  }
}

/**
 * Translate the union into a storage patch. Kept out of the class so the
 * mapping is testable as a pure function and has exactly one definition.
 *
 * `day` / `period` write `startAt: null` on purpose (see `schedule`): the fake
 * local midnight the old model stored at `dueAt` must not be reborn in
 * `items.start_at`. Only the `time` branch resolves an instant, and
 * `instantAtLocal` throws on a malformed "HH:MM" — which surfaces as a
 * rejected promise from `schedule()`, the behaviour a bad UI value should get.
 */
function patchForSchedule(schedule: TaskSchedule): ItemPatch {
  switch (schedule.kind) {
    case 'none':
      return {
        granularity: 'none',
        startAt: null,
        endAt: null,
        dueDate: null,
        duePeriod: null,
      };
    case 'day':
      return {
        granularity: 'day',
        startAt: null,
        endAt: null,
        dueDate: schedule.date,
        duePeriod: null,
      };
    case 'period':
      return {
        granularity: 'period',
        startAt: null,
        endAt: null,
        dueDate: schedule.date,
        duePeriod: schedule.period,
      };
    case 'time':
      return {
        granularity: 'time',
        startAt: instantAtLocal(schedule.date, schedule.time),
        endAt: null,
        dueDate: schedule.date,
        duePeriod: null,
      };
  }
}

/**
 * How far past the rule's own next occurrence a stored date must sit before
 * the repair pass treats it as corruption. A user may deliberately push a
 * repeating task a few weeks out; nobody deliberately schedules a weekly
 * reminder two months ahead. Anything beyond this is the old bug's signature.
 */
const REPAIR_MIN_DRIFT_DAYS = 60;

/**
 * The local date the *next* occurrence belongs on.
 *
 * The stored date is an occurrence, so the next one is simply the following
 * step of the rule. But a series that is late (a week missed, a month of no
 * clicks) must catch up in ONE completion, or completing an overdue daily task
 * leaves it overdue again. So step until the result is on/after today.
 *
 * A future-dated task is never pulled backwards: the floor is the stored date
 * when it is later than today.
 */
function nextOccurrenceDate(task: Task, now: Instant): LocalDate | null {
  const today = localDateOf(now);
  const floor = task.dueDate !== null && task.dueDate > today ? task.dueDate : today;
  return stepOccurrence(task.recurrence!, task.dueDate!, floor);
}

/**
 * The new-row input for the occurrence after `task`. Everything the user said
 * about the task (list, notes, quadrant, precision, the rule itself) carries
 * over; only the date moves. Built as a whole so a field can never be silently
 * dropped.
 *
 * `schedulingFieldsFor` derives `granularity` / `startAt` / `dueDate` /
 * `duePeriod` from the task's own precision, so the spawned row is the same
 * rung of the ladder one step along — and a day/period occurrence never grows
 * a fabricated midnight on the way.
 */
function seedNextOccurrence(task: Task, date: LocalDate): NewItem {
  return {
    title: task.title,
    listId: task.listId,
    notes: task.notes,
    important: task.important,
    urgent: task.urgent,
    recurrence: task.recurrence,
    ...schedulingFieldsFor(task, date),
  };
}

/**
 * The scheduling columns for moving `task` to local date `to`, preserving its
 * precision. Serves both the spawned occurrence and the repair pass.
 *
 * - none: no time fields at all.
 * - day / period: `startAt` stays **null**; only `dueDate` (and the bucket)
 *   moves. This is the same rule `schedule()` writes — a coarse rung has no
 *   instant.
 * - time: the wall-clock offset from local midnight is preserved (computed
 *   with `startOfDay` on both sides, so a DST transition between the two days
 *   does not shift the time), and clamped into the target day.
 */
function schedulingFieldsFor(task: Task, to: LocalDate): ItemPatch {
  if (task.dueDate === null) {
    // Unscheduled: only a recurrence that is due gets here, and it has no
    // precision to preserve. Resolve it as a plain day on the target date.
    return { granularity: 'none', startAt: null, endAt: null, dueDate: null, duePeriod: null };
  }
  if (task.allDay) {
    const period = task.duePeriod;
    return {
      granularity: period === null ? 'day' : 'period',
      startAt: null,
      endAt: null,
      dueDate: to,
      duePeriod: period,
    };
  }
  if (task.dueAt === null) {
    return { granularity: 'day', startAt: null, endAt: null, dueDate: to, duePeriod: null };
  }
  const offsetMs = Date.parse(task.dueAt) - Date.parse(startOfDay(task.dueDate));
  const dayEnd = endOfDay(to);
  const shifted = Date.parse(startOfDay(to)) + offsetMs;
  // Clamp into the target day (e.g. 09:00 stays 09:00; an impossible offset
  // such as one born from a DST gap cannot land on the following day).
  const end = Date.parse(dayEnd);
  const startAt = new Date(shifted >= end ? end - 1 : shifted).toISOString() as Instant;
  return { granularity: 'time', startAt, endAt: null, dueDate: to, duePeriod: null };
}

/** Structural equality for two rules, tolerant of key order and optional fields. */
function sameRecurrence(a: Recurrence | null, b: Recurrence | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.frequency !== b.frequency || a.interval !== b.interval) return false;
  if ((a.until ?? null) !== (b.until ?? null)) return false;
  switch (a.frequency) {
    case 'daily':
      return true;
    case 'weekly':
      return (
        b.frequency === 'weekly' &&
        a.weekdays.length === b.weekdays.length &&
        [...a.weekdays].sort().every((day, index) => day === [...b.weekdays].sort()[index])
      );
    case 'monthly':
      return b.frequency === 'monthly' && a.monthDay === b.monthDay;
  }
}

/** Whole days from `a` to `b` (positive when `b` is later). */
function daysBetween(a: LocalDate, b: LocalDate): number {
  return daysFromToday(b, a);
}

/**
 * Deterministic order for picking the survivor among duplicate occurrences:
 * earliest due date first, then the oldest row (creation time, then id). The
 * date is the user-visible one; the tie-breakers only keep the choice stable
 * when several copies share it, so a re-run never picks a different survivor.
 */
function compareOccurrence(a: Task, b: Task): number {
  const aDate = a.dueDate ?? '';
  const bDate = b.dueDate ?? '';
  if (aDate !== bDate) return aDate < bDate ? -1 : 1;
  const aCreated = Date.parse(a.createdAt);
  const bCreated = Date.parse(b.createdAt);
  if (aCreated !== bCreated) return aCreated - bCreated;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Safety valve: how many occurrences a single walk may step over. */
const MAX_ROLL_STEPS = 1000;

/**
 * Walk the rule from `from` until the candidate is on/after `floor`.
 * `nextOccurrence` is already monotonic; the loop only exists to skip
 * occurrences that are now in the past.
 */
function stepOccurrence(
  rule: Recurrence,
  from: LocalDate,
  floor: LocalDate,
): LocalDate | null {
  let cursor = from;
  let candidate = nextOccurrence(rule, cursor);
  for (let steps = 0; candidate !== null && steps < MAX_ROLL_STEPS; steps++) {
    if (candidate >= floor) return candidate;
    cursor = candidate;
    candidate = nextOccurrence(rule, cursor);
  }
  return null;
}

/**
 * The earliest occurrence of `rule` at or after `floor`, given the task's
 * stored `stored` date is (believed to be) one of its occurrences.
 *
 * Walks backwards on the rule's own grid. When `stored` is not itself an
 * occurrence (a hand-edited row), the first backward step still lands on one,
 * so the result is always a real occurrence.
 */
function walkBackToFloor(rule: Recurrence, stored: LocalDate, floor: LocalDate): LocalDate | null {
  let cursor = stored;
  let previous = previousOccurrence(rule, cursor);
  for (let steps = 0; previous !== null && steps < MAX_ROLL_STEPS; steps++) {
    if (previous < floor) return cursor;
    cursor = previous;
    previous = previousOccurrence(rule, cursor);
  }
  return cursor >= floor ? cursor : null;
}

export class TaskNotFoundError extends Error {
  constructor(readonly id: TaskId) {
    super(`任务不存在: ${id}`);
    this.name = 'TaskNotFoundError';
  }
}
