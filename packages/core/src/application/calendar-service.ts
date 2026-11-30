import { colorOfList, itemToEntry } from '../domain/calendar.js';
import type { CalendarEntry, Instant } from '../domain/types.js';
import type { UnitOfWork } from '../ports/repository.js';

export interface CalendarServiceDeps {
  readonly uow: UnitOfWork;
}

/**
 * Read-side projections for calendar surfaces. Everything is an `Item` now
 * (ADR 0008), so the calendar reads one source and merges nothing.
 */
export class CalendarService {
  constructor(private readonly deps: CalendarServiceDeps) {}

  async entriesBetween(from: Instant, to: Instant): Promise<readonly CalendarEntry[]> {
    const repo = this.deps.uow.items;
    if (!repo) throw new Error('这个 UnitOfWork 不提供 items（schema v6 起必需）');

    // Read every item, then window in JS — NOT `list({ from, to })`. The coarse
    // rungs (day/period) store `start_at = NULL` by design (ADR 0008 §2.2), and
    // the repository's instant-range filter (`start_at < to`) would drop them
    // entirely, so a 「周五」 task would silently vanish from the calendar. The
    // old code read all tasks unfiltered and placed them in JS; this keeps that
    // behaviour now that both sources are one table.
    const [lists, items] = await Promise.all([
      this.deps.uow.lists.list(),
      repo.list(),
    ]);

    const fromMs = Date.parse(from);
    const toMs = Date.parse(to);

    return items
      .map((item) => itemToEntry(item, colorOfList(lists, item.listId)))
      .filter((e): e is CalendarEntry => e !== null)
      // Reproduce the pre-migration windows exactly: an occupancy (`event`) is
      // an interval, so it shows while any part of it is in range; an intention
      // (`task`) is placed by its start. `itemToEntry` gives coarse items a real
      // start (`startOfDay(dueDate)`), which is what makes them visible here.
      .filter((e) =>
        e.source === 'event'
          ? Date.parse(e.startAt) < toMs && Date.parse(e.endAt) > fromMs
          : Date.parse(e.startAt) >= fromMs && Date.parse(e.startAt) < toMs,
      )
      .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
  }
}
