import { useMemo } from 'react';
import type { CalendarEntry, LocalDate } from '@todolist/core';
import { addDays, eachDay, startOfWeek } from '@todolist/core';
import { useTranslation } from '@todolist/ui';
import { useRangeEntries } from '../data/useCalendarEntries';
import {
  bucketAgendaByDay,
  daySegments,
  entryTimeLabel,
  formatMinuteRangeBlock,
  formatMinutes,
  weekdayLabels,
} from './time-math';

export interface TimelineViewProps {
  cursor: LocalDate;
  today: LocalDate;
  /** How many days from the week start to show. */
  span?: number;
  /**
   * 点开某一条。别的日历视图都收这个回调；日程视图原来漏了，于是块带
   * `:hover` 却什么都不做 —— 看起来能点、点了没反应，比不可点更糟。
   */
  onOpenEntry?: (entry: CalendarEntry) => void;
}

/**
 * Agenda view: one row per day — a date slab, a start-time gutter, a tick on a
 * continuous day axis, and the event block.
 *
 * The axis is the point of the view: a day's entries hang off one line, so the
 * shape of the day (a dense morning, a single late slot) reads before any text
 * does. The block carries the time on its first line and the title beneath it,
 * which is what makes a block editable-looking at 40px tall; a single-line
 * strip read as a list row instead of an appointment.
 */
export function TimelineView({ cursor, today, span = 7, onOpenEntry }: TimelineViewProps) {
  const { t } = useTranslation('calendar');
  // Monday-first, locale-derived; the index `i` matches `eachDay` from a week start.
  const weekdays = weekdayLabels('short');
  const start = useMemo(() => startOfWeek(cursor), [cursor]);
  const days = useMemo(() => eachDay(start, addDays(start, span - 1)), [start, span]);
  const { data, loading, error } = useRangeEntries(start, addDays(start, span - 1));

  // 按「占用的每一天」分桶，和日历格同一条规则（`bucketAgendaByDay`）。
  // 原来只认 startAt：12-03 22:00 → 12-04 10:00 的日程，12-04 那行是空的。
  const byDay = useMemo(() => bucketAgendaByDay(data ?? []), [data]);

  return (
    <div className="tv">
      {loading && !data ? (
        <p className="cal-status" role="status">
          {t('loading')}
        </p>
      ) : null}
      {error ? (
        <p className="cal-error" role="alert">
          {t('loadFailed', { message: error.message })}
        </p>
      ) : null}
      {days.map((day, i) => {
        const entries = byDay.get(day) ?? [];
        const isToday = day === today;
        return (
          <section className={`tv__day${isToday ? ' tv__day--today' : ''}`} key={day}>
            {/* The date slab is one grid cell that spans every entry row, so
                the numeral stays pinned to the top of its day while the axis
                and blocks run past it. `aria-hidden` on the visual parts keeps
                the heading from being read twice by the section's label. */}
            <h2 className="tv__date-cell">
              <span className={`tv__date${isToday ? ' tv__date--today' : ''}`}>
                {Number(day.slice(8))}
              </span>
              <span className="tv__weekday">{weekdays[i]}</span>
              {isToday ? <span className="tv__badge">{t('today')}</span> : null}
            </h2>

            {entries.length === 0 ? (
              <p className="tv__empty">{t('empty')}</p>
            ) : (
              <ol className="tv__list">
                {entries.map(({ entry: e, first }) => {
                  // 跨天条目在**非首日**那行要按「本行这一段」说话：一条
                  // 12-03 22:00 → 12-04 10:00 的日程，12-04 那行占的是
                  // 00:00–10:00，照搬总起止会写「22:00 - 10:00」，两头都不对。
                  // 切段规则与日历格共用 `daySegments`，不在这一层另写算术。
                  //
                  // 全天 / 半天条目直接走 `entryTimeLabel`（「全天」「上午」）：
                  // 它们不是时间轴上的段，没有「本行几分到几分」可言。
                  const seg = e.allDay
                    ? undefined
                    : daySegments(e).find((s) => s.day === day);
                  const label = seg
                    ? formatMinuteRangeBlock(seg.start, seg.end)
                    : entryTimeLabel(e);
                  // Gutter：只放起点，让整列读成一张时刻表。续段那行留白 ——
                  // 「22:00」属于前一天，重写在今天会像又开了一场。
                  const gutter = seg
                    ? formatMinutes(seg.start)
                    : (label.includes(' - ') ? label.split(' - ')[0]! : label);
                  return (
                    <li
                      className={`tv__item${first ? '' : ' tv__item--cont'}`}
                      key={`${e.source}-${e.id}`}
                    >
                      <time className="tv__time" dateTime={e.startAt}>
                        <span className="tl-visually-hidden">{label}</span>
                        <span aria-hidden="true">{first ? gutter : ''}</span>
                      </time>
                      <span className="tv__axis" aria-hidden="true" />
                      <div
                        className={`tv__event${e.done ? ' tv__event--done' : ''}${first ? '' : ' tv__event--cont'}`}
                        style={{ ['--chip-color' as string]: e.color }}
                        role={onOpenEntry ? 'button' : undefined}
                        tabIndex={onOpenEntry ? 0 : undefined}
                        onClick={onOpenEntry ? () => onOpenEntry(e) : undefined}
                        onKeyDown={
                          onOpenEntry
                            ? (ev) => {
                                if (ev.key === 'Enter' || ev.key === ' ') {
                                  ev.preventDefault();
                                  onOpenEntry(e);
                                }
                              }
                            : undefined
                        }
                      >
                        <span className="tv__event-time">{label}</span>
                        <span className="tv__event-title">{e.title}</span>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        );
      })}
    </div>
  );
}
