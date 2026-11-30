import type { CalendarEvent, Instant, Task, TaskList } from '../domain/types.js';
import type { Item } from '../domain/item.js';
import { itemFromEvent, itemFromTask } from '../domain/item.js';
import type { Clock, ItemRepository, UnitOfWork } from '../ports/repository.js';

export interface BackupPayload {
  readonly tasks: readonly Task[];
  readonly lists: readonly TaskList[];
  readonly events: readonly CalendarEvent[];
}

export type ImportMode = 'replace' | 'merge';

export interface ImportOutcome {
  readonly addedLists: number;
  readonly addedTasks: number;
  readonly addedEvents: number;
  readonly updated: number;
  readonly skipped: number;
}

/**
 * Restores a backup. This is the one place that writes records with their
 * original ids, so a restored file stays referentially intact (a task still
 * points at the list it belonged to).
 *
 * `replace` empties the store first; `merge` keeps what exists and only adds
 * ids that are missing. Both are idempotent for a given backup: importing the
 * same file twice in `merge` mode adds nothing the second time.
 */
export class ImportService {
  constructor(private readonly deps: { uow: UnitOfWork; clock: Clock }) {}

  private items(): ItemRepository {
    const repo = this.deps.uow.items;
    if (!repo) throw new Error('这个 UnitOfWork 不提供 items（schema v6 起必需）');
    return repo;
  }

  async apply(payload: BackupPayload, mode: ImportMode): Promise<ImportOutcome> {
    // Validate BEFORE touching storage. A `replace` import wipes everything
    // first, so any referential problem found mid-restore would leave the user
    // with a half-empty database. Fail here instead, with nothing changed.
    this.validate(payload);

    const now = this.deps.clock.now();
    const outcome = { addedLists: 0, addedTasks: 0, addedEvents: 0, updated: 0, skipped: 0 };

    if (mode === 'replace') {
      await this.wipe();
    }

    // Merge semantics: an id that already exists is UPDATED when the backup's
    // copy is newer, and skipped when it is not. The confirm dialog promises
    // "用较新的数据覆盖同 id 的现有记录" — this is what makes that true.
    const isNewer = (incoming: { updatedAt: string }, current: { updatedAt: string }) =>
      Date.parse(incoming.updatedAt) > Date.parse(current.updatedAt);

    // Lists first: tasks reference list ids.
    const listsById = new Map((await this.deps.uow.lists.list()).map((l) => [l.id, l]));
    for (const list of payload.lists) {
      const current = listsById.get(list.id);
      if (!current) {
        await this.deps.uow.lists.restore(list);
        outcome.addedLists += 1;
      } else if (isNewer(list, current)) {
        await this.deps.uow.lists.update(list.id, list, now);
        outcome.updated += 1;
      } else {
        outcome.skipped += 1;
      }
    }

    // One table now: tasks and events both restore into `items`. The backup's
    // `Task` / `CalendarEvent` shapes are the user-facing promise and do not
    // change — only how they land here does, through the same functions the v6
    // migration uses.
    const items = await this.items().list();
    const itemsById = new Map(items.map((i) => [i.id, i]));

    for (const task of payload.tasks) {
      const result = await this.restoreOrUpdate(itemsById, itemFromTask(task), isNewer, now);
      if (result === 'added') outcome.addedTasks += 1;
      else if (result === 'updated') outcome.updated += 1;
      else outcome.skipped += 1;
    }

    for (const event of payload.events) {
      const result = await this.restoreOrUpdate(itemsById, itemFromEvent(event), isNewer, now);
      if (result === 'added') outcome.addedEvents += 1;
      else if (result === 'updated') outcome.updated += 1;
      else outcome.skipped += 1;
    }

    return outcome;
  }

  /**
   * Restore-if-missing, update-if-newer, skip otherwise — keyed on the item id.
   * Mirrors the pre-v6 per-table merge: a new id is inserted verbatim (so the
   * file's `updatedAt` survives), an existing older row is overwritten and
   * stamped with `now` (the same instant the old task/event update used).
   */
  private async restoreOrUpdate(
    itemsById: Map<string, Item>,
    item: Item,
    isNewer: (incoming: { updatedAt: string }, current: { updatedAt: string }) => boolean,
    now: Instant,
  ): Promise<'added' | 'updated' | 'skipped'> {
    const current = itemsById.get(item.id);
    if (!current) {
      await this.items().restore(item);
      itemsById.set(item.id, item);
      return 'added';
    }
    if (!isNewer(item, current)) return 'skipped';

    // Patch with the item's whole field set so the stored row matches the file
    // exactly. `id` and `createdAt` are not patchable; the repository stamps
    // `updatedAt` from `now`.
    await this.items().update(
      item.id,
      {
        listId: item.listId,
        title: item.title,
        notes: item.notes,
        status: item.status,
        important: item.important,
        urgent: item.urgent,
        granularity: item.granularity,
        startAt: item.startAt,
        endAt: item.endAt,
        dueDate: item.dueDate,
        duePeriod: item.duePeriod,
        blocksTime: item.blocksTime,
        recurrence: item.recurrence,
        completedAt: item.completedAt,
      },
      now,
    );
    itemsById.set(item.id, item);
    return 'updated';
  }

  /**
   * Rejects a payload that cannot be restored faithfully: duplicate ids,
   * tasks or events pointing at a list the file does not contain, and
   * inverted time ranges. Throws with every problem listed, before any write.
   */
  private validate(payload: BackupPayload): void {
    const problems: string[] = [];

    const listIds = new Set<string>();
    for (const list of payload.lists) {
      if (listIds.has(list.id)) problems.push(`清单 id 重复: ${list.id}`);
      listIds.add(list.id);
    }

    const taskIds = new Set<string>();
    for (const task of payload.tasks) {
      if (taskIds.has(task.id)) problems.push(`任务 id 重复: ${task.id}`);
      taskIds.add(task.id);
      if (task.listId && !listIds.has(task.listId)) {
        problems.push(`任务「${task.title}」指向不存在的清单 ${task.listId}`);
      }
    }

    const eventIds = new Set<string>();
    for (const event of payload.events) {
      if (eventIds.has(event.id)) problems.push(`日程 id 重复: ${event.id}`);
      eventIds.add(event.id);
      if (event.listId && !listIds.has(event.listId)) {
        problems.push(`日程「${event.title}」指向不存在的清单 ${event.listId}`);
      }
      if (Date.parse(event.endAt) <= Date.parse(event.startAt)) {
        problems.push(`日程「${event.title}」结束时间不晚于开始时间`);
      }
    }

    if (problems.length > 0) {
      throw new ImportValidationError(problems);
    }
  }

  private async wipe(): Promise<void> {
    // One table: clearing every item, then the lists they point at.
    for (const item of await this.items().list()) {
      await this.items().remove(item.id);
    }

    const lists = await this.deps.uow.lists.list();
    for (const list of lists) await this.deps.uow.lists.remove(list.id);
  }
}

export class ImportValidationError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`备份文件无法导入：${problems.join('；')}`);
    this.name = 'ImportValidationError';
  }
}
