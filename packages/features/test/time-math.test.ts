import { describe, expect, it } from 'vitest';
import type { CalendarEntry, Instant, LocalDate } from '@kairos/core';
import { initI18n } from '@kairos/ui';
import {
  MINUTES_PER_DAY,
  SNAP_MINUTES,
  bucketAgendaByDay,
  daySegments,
  eachOccupiedDay,
  entryDaySpan,
  entryTimeLabel,
  formatFullDate,
  formatMinuteRange,
  formatMinuteRangeBlock,
  formatMonthDay,
  formatMonthName,
  formatMonthYear,
  formatMinutes,
  hourLabel,
  isDragDistance,
  layoutOverlapping,
  localDateKey,
  minuteAtOffset,
  parseHourLabel,
  selectionRange,
  snapMinutes,
  snapMinuteWithin,
  weekdayLabels,
} from '../src/calendar/time-math.js';

// `entryTimeLabel` and `hourLabel` read the calendar catalog; pin the runtime
// to English so the assertions below are the translated values, not raw keys.
initI18n('en');

/**
 * 所有跨天相关的断言都钉在这个时区上。
 *
 * 被测函数（`entryDaySpan` / `daySegments` / `minutesOfDay`）缺省用
 * `APP_TIME_ZONE`，而它读的是**运行机器的时区**。CI 跑在 UTC、本机是
 * UTC+8 —— 用例里写死 +08 的期望值，却不把时区传进去，就会在 CI 上
 * 整体错位 8 小时。v0.4.0 的发布正是这样挂掉的：本地全绿，CI 4 条红。
 */
const TZ = 'Asia/Shanghai';

describe('locale date helpers', () => {
  it('starts the weekday strip on Monday even for en, whose Intl data starts Sunday', () => {
    // en-US narrow labels begin "S" if you trust Intl's week start; walking
    // from a known Monday must put Mon first and Sun last.
    expect(weekdayLabels('narrow', 'en')).toEqual(['M', 'T', 'W', 'T', 'F', 'S', 'S']);
    expect(weekdayLabels('short', 'en')).toEqual([
      'Mon',
      'Tue',
      'Wed',
      'Thu',
      'Fri',
      'Sat',
      'Sun',
    ]);
    expect(weekdayLabels('short', 'zh-CN')).toEqual([
      '周一',
      '周二',
      '周三',
      '周四',
      '周五',
      '周六',
      '周日',
    ]);
  });

  it('formats dates per locale instead of slicing ISO', () => {
    expect(formatMonthDay('2026-11-25', 'en')).toBe('Nov 25');
    expect(formatMonthDay('2026-11-25', 'zh-CN')).toBe('11月25日');
    expect(formatFullDate('2026-11-25', 'en')).toBe('November 25, 2026');
    expect(formatFullDate('2026-11-25', 'zh-CN')).toBe('2026年11月25日');
    expect(formatMonthYear(2026, 11, 'en')).toBe('November 2026');
    expect(formatMonthYear(2026, 11, 'zh-CN')).toBe('2026年11月');
    expect(formatMonthName(11, 'en')).toBe('Nov');
    expect(formatMonthName(11, 'zh-CN')).toBe('11月');
  });
});

describe('layoutOverlapping', () => {
  it('keeps non-overlapping entries in a single column', () => {
    const out = layoutOverlapping([
      { id: 'a', start: 0, end: 60 },
      { id: 'b', start: 60, end: 120 },
      { id: 'c', start: 120, end: 180 },
    ]);
    expect(out).toHaveLength(3);
    expect(out.every((b) => b.columns === 1 && b.column === 0)).toBe(true);
  });

  it('splits two overlapping entries into two columns', () => {
    const out = layoutOverlapping([
      { id: 'a', start: 0, end: 60 },
      { id: 'b', start: 30, end: 90 },
    ]);
    const a = out.find((b) => b.id === 'a')!;
    const b = out.find((b) => b.id === 'b')!;
    expect(a.columns).toBe(2);
    expect(b.columns).toBe(2);
    expect(a.column).not.toBe(b.column);
  });

  it('reuses a freed column for a later entry', () => {
    const out = layoutOverlapping([
      { id: 'a', start: 0, end: 60 },
      { id: 'b', start: 0, end: 120 },
      { id: 'c', start: 60, end: 90 },
    ]);
    const a = out.find((b) => b.id === 'a')!;
    const c = out.find((b) => b.id === 'c')!;
    expect(c.column).toBe(a.column);
    expect(a.columns).toBe(2);
  });

  it('treats touching intervals as non-overlapping', () => {
    const out = layoutOverlapping([
      { id: 'a', start: 0, end: 60 },
      { id: 'b', start: 60, end: 120 },
    ]);
    expect(out.every((b) => b.columns === 1)).toBe(true);
  });

  it('returns one entry per input, sorted by start', () => {
    const out = layoutOverlapping([
      { id: 'late', start: 120, end: 180 },
      { id: 'early', start: 0, end: 60 },
    ]);
    expect(out.map((b) => b.id)).toEqual(['early', 'late']);
  });

  it('handles an empty list', () => {
    expect(layoutOverlapping([])).toEqual([]);
  });

  it('uses two lanes for three chained overlaps (max concurrency is 2)', () => {
    const out = layoutOverlapping([
      { id: 'a', start: 0, end: 60 },
      { id: 'b', start: 30, end: 90 },
      { id: 'c', start: 60, end: 120 },
    ]);
    // a and c never overlap, so they share a lane; b needs the other one.
    expect(out.find((b) => b.id === 'a')!.columns).toBe(2);
    expect(out.find((b) => b.id === 'b')!.columns).toBe(2);
    expect(out.find((b) => b.id === 'c')!.columns).toBe(2);
    expect(out.find((b) => b.id === 'a')!.column).toBe(0);
    expect(out.find((b) => b.id === 'b')!.column).toBe(1);
    expect(out.find((b) => b.id === 'c')!.column).toBe(0);
  });

  it('splits a genuine three-way concurrent overlap into three columns', () => {
    const out = layoutOverlapping([
      { id: 'a', start: 0, end: 90 },
      { id: 'b', start: 30, end: 120 },
      { id: 'c', start: 60, end: 150 },
    ]);
    expect(out.find((b) => b.id === 'a')!.columns).toBe(3);
    expect(out.find((b) => b.id === 'b')!.columns).toBe(3);
    expect(out.find((b) => b.id === 'c')!.columns).toBe(3);
    expect(new Set(out.map((b) => b.column)).size).toBe(3);
  });

  it('makes a fully containing event share the column count', () => {
    const out = layoutOverlapping([
      { id: 'outer', start: 0, end: 120 },
      { id: 'inner', start: 30, end: 60 },
    ]);
    expect(out.find((b) => b.id === 'outer')!.columns).toBe(2);
    expect(out.find((b) => b.id === 'inner')!.columns).toBe(2);
    expect(out.find((b) => b.id === 'outer')!.column).not.toBe(out.find((b) => b.id === 'inner')!.column);
  });

  it('gives zero-duration events their own lane without splitting unrelated ones', () => {
    const out = layoutOverlapping([
      { id: 'a', start: 0, end: 60 },
      { id: 'z', start: 60, end: 60 },
    ]);
    // Touching (not overlapping) still collapses to a single column.
    expect(out.find((b) => b.id === 'a')!.columns).toBe(1);
    expect(out.find((b) => b.id === 'z')!.columns).toBe(1);
  });

  it('starts a fresh one-column cluster after the previous one ends', () => {
    const out = layoutOverlapping([
      { id: 'a', start: 0, end: 60 },
      { id: 'b', start: 30, end: 90 },
      { id: 'c', start: 120, end: 180 },
    ]);
    expect(out.find((b) => b.id === 'a')!.columns).toBe(2);
    expect(out.find((b) => b.id === 'b')!.columns).toBe(2);
    expect(out.find((b) => b.id === 'c')!.columns).toBe(1);
    expect(out.find((b) => b.id === 'c')!.column).toBe(0);
  });
});

describe('localDateKey', () => {
  it('uses the app-local day, not the UTC day', () => {
    // 2025-11-30T16:30Z is 2025-12-01 00:30 at UTC+08:00.
    expect(localDateKey('2025-11-30T16:30:00.000Z', 'Asia/Shanghai')).toBe('2025-12-01');
    expect(localDateKey('2025-11-30T16:30:00.000Z', 'UTC')).toBe('2025-11-30');
    // 23:30 local east of UTC stays on the same local day.
    expect(localDateKey('2026-06-01T15:30:00.000Z', 'Asia/Shanghai')).toBe('2026-06-01');
  });
});

describe('time helpers', () => {
  it('parses hour labels and rejects garbage', () => {
    expect(parseHourLabel('08:00')).toBe(480);
    expect(parseHourLabel('13:30')).toBe(810);
    expect(parseHourLabel('25:00')).toBeNull();
    expect(parseHourLabel('nope')).toBeNull();
  });

  it('formats minutes back to a padded label', () => {
    expect(formatMinutes(480)).toBe('08:00');
    expect(formatMinutes(0)).toBe('00:00');
  });

  it('labels noon as Noon', () => {
    expect(hourLabel(12)).toBe('Noon');
    expect(hourLabel(8)).toBe('08:00');
    expect(hourLabel(20)).toBe('20:00');
  });
});

describe('drag-to-select time math', () => {
  it('snaps minutes to the nearest slot', () => {
    expect(snapMinutes(0)).toBe(0);
    expect(snapMinutes(7)).toBe(0);
    expect(snapMinutes(8)).toBe(15);
    expect(snapMinutes(37)).toBe(30);
    expect(snapMinutes(53)).toBe(60);
    expect(SNAP_MINUTES).toBe(15);
  });

  it('snaps and clamps into the visible bounds', () => {
    const bounds = { min: 480, max: 1200 };
    expect(snapMinuteWithin(470, bounds)).toBe(480);
    expect(snapMinuteWithin(1300, bounds)).toBe(1200);
    expect(snapMinuteWithin(615, bounds)).toBe(615);
    // Rounding is applied before the clamp, so 1199 → 1200, not past it.
    expect(snapMinuteWithin(1199, bounds)).toBe(1200);
  });

  it('converts a column pixel offset to a snapped, clamped minute', () => {
    const bounds = { min: 480, max: 1200 };
    const pxPerMinute = 1; // one pixel per minute keeps the numbers readable
    expect(minuteAtOffset(0, pxPerMinute, bounds)).toBe(480);
    expect(minuteAtOffset(92, pxPerMinute, bounds)).toBe(570); // 09:30
    // Above the column and below it both clamp into range.
    expect(minuteAtOffset(-500, pxPerMinute, bounds)).toBe(480);
    expect(minuteAtOffset(5000, pxPerMinute, bounds)).toBe(1200);
    // Degenerate scale is rejected rather than producing NaN / Infinity.
    expect(minuteAtOffset(100, 0, bounds)).toBe(480);
  });

  it('tracks the real grid scale', () => {
    // 58px per hour = 0.9666..px per minute; 116px down is two hours.
    const pxPerMinute = 58 / 60;
    const bounds = { min: 480, max: 1200 };
    expect(minuteAtOffset(0, pxPerMinute, bounds)).toBe(480);
    expect(minuteAtOffset(116, pxPerMinute, bounds)).toBe(600); // 10:00
  });

  it('orders the selection so dragging upward equals dragging downward', () => {
    const down = selectionRange(630, 690); // 10:30 → 11:30
    const up = selectionRange(690, 630); // 11:30 → 10:30
    expect(down).toEqual({ start: 630, end: 690 });
    expect(up).toEqual(down);
    expect(formatMinuteRange(down.start, down.end)).toBe('10:30 – 11:30');
  });

  it('gives a zero-length selection one full slot', () => {
    expect(selectionRange(600, 600)).toEqual({ start: 600, end: 615 });
    // Snapping first means a sub-slot wobble is still a one-slot range.
    expect(selectionRange(602, 606)).toEqual({ start: 600, end: 615 });
  });

  it('clamps a selection to the column bounds', () => {
    const bounds = { min: 480, max: 1200 };
    expect(selectionRange(470, 1250, bounds)).toEqual({ start: 480, end: 1200 });
    // A one-slot selection pinned to the bottom edge stays inside.
    expect(selectionRange(1200, 1200, bounds)).toEqual({ start: 1185, end: 1200 });
  });

  it('keeps a selection inside a day column that ends at 23:45', () => {
    // DayView bounds exclude the closing 24:00 minute.
    const bounds = { min: 0, max: MINUTES_PER_DAY - SNAP_MINUTES };
    expect(selectionRange(0, MINUTES_PER_DAY, bounds)).toEqual({ start: 0, end: 1425 });
    expect(selectionRange(0, 0, bounds)).toEqual({ start: 0, end: 15 });
  });

  it('only treats real movement beyond the threshold as a drag', () => {
    expect(isDragDistance(0, 0, 3)).toBe(false);
    expect(isDragDistance(2, 2, 3)).toBe(false); // within the radius
    expect(isDragDistance(0, 4, 3)).toBe(true);
    expect(isDragDistance(-4, 0, 3)).toBe(true);
    expect(isDragDistance(4, 4, 3)).toBe(true);
  });

  it('formats a padded range label', () => {
    expect(formatMinuteRange(630, 690)).toBe('10:30 – 11:30');
    expect(formatMinuteRange(0, 60)).toBe('00:00 – 01:00');
  });
});

describe('entryTimeLabel', () => {
  const day = {
    allDay: true,
    period: null,
    startAt: '2026-12-01T00:00:00.000Z' as Instant,
    endAt: '2026-12-01T23:59:59.999Z' as Instant,
  };

  it('labels a day-precision all-day entry All day', () => {
    expect(entryTimeLabel(day)).toBe('All day');
  });

  it('labels each half-day bucket', () => {
    expect(entryTimeLabel({ ...day, period: 'morning' })).toBe('Morning');
    expect(entryTimeLabel({ ...day, period: 'afternoon' })).toBe('Afternoon');
    expect(entryTimeLabel({ ...day, period: 'evening' })).toBe('Evening');
  });

  it('keeps the formatted range for a timed entry', () => {
    expect(
      entryTimeLabel({
        allDay: false,
        period: null,
        startAt: new Date(2026, 11, 1, 8, 0).toISOString() as Instant,
        endAt: new Date(2026, 11, 1, 9, 0).toISOString() as Instant,
      }),
    ).toBe('8:00 - 9:00');
  });
});

/*
 * 跨天条目占住哪几天。
 *
 * 这条规则被月视图的 bug 逼出来：渲染层原来只按 `startAt` 分桶，于是
 * 22:00→次日 10:00 的日程在第二格（它真正占着上午的那格）里不存在，
 * 而查询层早就按重叠语义把它返回了两次。下面每个用例都对着一个具体
 * 的「第二格应该是它」的断言，而不是只测区间端点。
 */
describe('entryDaySpan / eachOccupiedDay', () => {
  // 时区固定成 +08:00 来断言，这样 UTC 时刻和本地日期差 8 小时这件事
  // 不会被机器时区掩盖（和上面 localDateKey 的用例同一个口径）。
  //
  // 必须显式传进每个被测函数：`entryDaySpan` / `daySegments` 缺省用
  // `APP_TIME_ZONE`，而它读的是运行机器的时区。CI 跑在 UTC，本机是
  // UTC+8 —— 不传时区的断言在 CI 上会全部错位 8 小时（v0.4.0 发布时
  // 就是这样挂掉的）。
  const wrap = (iso: string) => localDateKey(iso, TZ);

  it('spans both days for an evening→morning event', () => {
    // 2026-11-26 22:00 → 11-27 10:00（+08:00）
    const span = entryDaySpan({
      startAt: '2026-11-26T14:00:00.000Z' as Instant,
      endAt: '2026-11-27T02:00:00.000Z' as Instant,
    }, TZ);
    expect(wrap('2026-11-26T14:00:00.000Z')).toBe('2026-11-26');
    expect(span.first).toBe('2026-11-26');
    expect(span.last).toBe('2026-11-27');
    expect(eachOccupiedDay(span)).toEqual(['2026-11-26', '2026-11-27']);
  });

  it('does not leak a midnight-ending entry into the next day', () => {
    // `endAt` 是排他边界：10:00→次日 00:00 的条目只占一天。
    const span = entryDaySpan({
      startAt: '2026-11-26T02:00:00.000Z' as Instant, // 11-26 10:00 +08
      endAt: '2026-11-26T16:00:00.000Z' as Instant, // 11-27 00:00 +08
    }, TZ);
    expect(span.first).toBe('2026-11-26');
    expect(span.last).toBe('2026-11-26');
    expect(eachOccupiedDay(span)).toEqual(['2026-11-26']);
  });

  it('includes the day an entry ends a second before midnight', () => {
    // 反证：如果 endAt 不是排他边界（或者忘了减 1ms），这条会漏掉第二天。
    const span = entryDaySpan({
      startAt: '2026-11-26T02:00:00.000Z' as Instant,
      endAt: '2026-11-26T15:59:59.000Z' as Instant, // 11-26 23:59:59 +08
    }, TZ);
    expect(eachOccupiedDay(span)).toEqual(['2026-11-26']);
  });

  it('collapses inverted data to a single day instead of dropping it', () => {
    const span = entryDaySpan({
      startAt: '2026-11-27T02:00:00.000Z' as Instant, // 11-27 10:00 +08
      endAt: '2026-11-26T14:00:00.000Z' as Instant, // 11-26 22:00 +08
    }, TZ);
    // 起止倒挂时以**开始日**为准，条目仍然看得见（否则它从日历上消失，
    // 用户永远发现不了这条坏数据）。
    expect(span.last).toBe(span.first);
    expect(eachOccupiedDay(span)).toEqual(['2026-11-27']);
  });

  it('covers a multi-day all-day item on every day it spans', () => {
    const span = entryDaySpan({
      startAt: '2026-11-26T16:00:00.000Z' as Instant, // 11-27 00:00 +08
      endAt: '2026-11-29T16:00:00.000Z' as Instant, // 11-30 00:00 +08
    }, TZ);
    expect(eachOccupiedDay(span)).toEqual(['2026-11-27', '2026-11-28', '2026-11-29']);
  });

  it('is bounded so a corrupt span cannot spin', () => {
    const span = { first: '2026-11-27' as LocalDate, last: '2126-11-27' as LocalDate };
    expect(eachOccupiedDay(span, 5)).toHaveLength(5);
  });
});


/*
 * 跨天条目在单个日历列里的切段（`daySegments`）。
 *
 * 这条规则原来在 WeekView 和 MultiDayView 里各抄了一遍，DayView 则完全
 * 没处理（直接用 startAt 的分钟数，跨天条目得到负起点）。现在三个视图
 * 都调这一个函数，所以下面每个用例都是它们共同的契约。
 *
 * 这一组测的是**切段的结果**，不是「helper 能算距离」——
 * 第一版就栽在这里：只测了 entryDaySpan，把视图改回只按 startAt 分桶
 * 测试照样全绿。
 */
describe('daySegments — 跨天条目按列切段', () => {
  const overnight = {
    startAt: '2026-11-26T14:00:00.000Z' as Instant, // 11-26 22:00 +08
    endAt: '2026-11-27T02:00:00.000Z' as Instant, // 11-27 10:00 +08
  };

  it('produces one segment per occupied day', () => {
    const segs = daySegments(overnight, undefined, TZ);
    expect(segs.map((s) => s.day)).toEqual(['2026-11-26', '2026-11-27']);
  });

  it('head segment starts at the real minute and runs to end of day', () => {
    const [head] = daySegments(overnight, undefined, TZ);
    expect(head!.start).toBe(22 * 60);
    expect(head!.end).toBe(MINUTES_PER_DAY);
    expect(head!.first).toBe(true);
  });

  it('tail segment starts at midnight and ends at the real minute', () => {
    const tail = daySegments(overnight, undefined, TZ)[1];
    expect(tail!.start).toBe(0);
    expect(tail!.end).toBe(10 * 60);
    expect(tail!.first).toBe(false);
  });

  it('an entry ending exactly at midnight gets no tail segment', () => {
    // 反证：不处理的话会画出一条从 00:00 起的假块。
    const segs = daySegments({
      startAt: '2026-11-26T14:00:00.000Z' as Instant, // 11-26 22:00
      endAt: '2026-11-26T16:00:00.000Z' as Instant, // 11-27 00:00（排他）
    }, undefined, TZ);
    expect(segs.map((s) => s.day)).toEqual(['2026-11-26']);
  });

  it('a three-day span gets a full middle column', () => {
    const segs = daySegments({
      startAt: '2026-11-26T14:00:00.000Z' as Instant, // 11-26 22:00
      endAt: '2026-11-28T02:00:00.000Z' as Instant, // 11-28 10:00
    }, undefined, TZ);
    expect(segs.map((s) => s.day)).toEqual(['2026-11-26', '2026-11-27', '2026-11-28']);
    const middle = segs[1]!;
    expect(middle.start).toBe(0);
    expect(middle.end).toBe(MINUTES_PER_DAY);
    expect(middle.first).toBe(false);
  });

  it('a same-day event is a single segment from its start to its end', () => {
    const segs = daySegments({
      startAt: '2026-11-26T06:00:00.000Z' as Instant, // 11-26 14:00
      endAt: '2026-11-26T07:00:00.000Z' as Instant, // 11-26 15:00
    }, undefined, TZ);
    expect(segs).toHaveLength(1);
    expect(segs[0]).toMatchObject({ day: '2026-11-26', start: 14 * 60, end: 15 * 60, first: true });
  });

  it('keeps a very short event visible', () => {
    const segs = daySegments({
      startAt: '2026-11-26T06:00:00.000Z' as Instant,
      endAt: '2026-11-26T06:01:00.000Z' as Instant,
    }, undefined, TZ);
    expect(segs[0]!.end - segs[0]!.start).toBeGreaterThanOrEqual(15);
  });
});

/*
 * 日程视图（TimelineView）的分桶。
 *
 * 上面那组测的是「块在某一列里占几分到几分」，这组测的是另一件事：
 * 一个条目应当**出现在哪几天的议程里**。上一轮补跨天时漏了日程视图
 * 和年视图，就是漏在这条上 —— 切段函数早就对，视图根本没调它。
 *
 * 每个用例断言的是「第二天那行里有它」，而不是「函数返回了两个 key」：
 * 视图若退回只按 startAt 分桶，这里必须变红。
 */
describe('bucketAgendaByDay — 日程视图按占用的每一天分桶', () => {
  const entry = (over: Partial<CalendarEntry> & { id: string }): CalendarEntry =>
    ({
      source: 'event',
      title: over.id,
      startAt: '2026-11-26T14:00:00.000Z' as Instant, // 11-26 22:00 +08
      endAt: '2026-11-27T02:00:00.000Z' as Instant, // 11-27 10:00 +08
      allDay: false,
      color: '#000',
      done: false,
      ...over,
    }) as CalendarEntry;

  it('puts an overnight event on both days, in order', () => {
    const byDay = bucketAgendaByDay([entry({ id: 'a' })], 'Asia/Shanghai');
    expect(byDay.get('2026-11-26')?.map((i) => i.entry.id)).toEqual(['a']);
    expect(byDay.get('2026-11-27')?.map((i) => i.entry.id)).toEqual(['a']);
  });

  it('marks only the start day as first, so the tail renders as a continuation', () => {
    const byDay = bucketAgendaByDay([entry({ id: 'a' })], 'Asia/Shanghai');
    expect(byDay.get('2026-11-26')?.[0]?.first).toBe(true);
    expect(byDay.get('2026-11-27')?.[0]?.first).toBe(false);
  });

  it('a same-day entry appears on exactly one day', () => {
    const byDay = bucketAgendaByDay(
      [
        entry({
          id: 'b',
          startAt: '2026-11-26T06:00:00.000Z' as Instant, // 14:00
          endAt: '2026-11-26T07:00:00.000Z' as Instant, // 15:00
        }),
      ],
      'Asia/Shanghai',
    );
    expect([...byDay.keys()]).toEqual(['2026-11-26']);
  });

  it('does not leak a midnight-ending entry into the next day', () => {
    const byDay = bucketAgendaByDay(
      [
        entry({
          id: 'c',
          startAt: '2026-11-26T02:00:00.000Z' as Instant, // 10:00
          endAt: '2026-11-26T16:00:00.000Z' as Instant, // 次日 00:00（排他）
        }),
      ],
      'Asia/Shanghai',
    );
    expect([...byDay.keys()]).toEqual(['2026-11-26']);
  });

  it('keeps entries on a day sorted by their start instant', () => {
    const byDay = bucketAgendaByDay(
      [
        entry({
          id: 'late',
          startAt: '2026-11-26T10:00:00.000Z' as Instant, // 18:00, single day
          endAt: '2026-11-26T11:00:00.000Z' as Instant,
        }),
        entry({
          id: 'overnight', // starts 22:00 the same day
          startAt: '2026-11-26T14:00:00.000Z' as Instant,
          endAt: '2026-11-27T02:00:00.000Z' as Instant,
        }),
      ],
      'Asia/Shanghai',
    );
    expect(byDay.get('2026-11-26')?.map((i) => i.entry.id)).toEqual(['late', 'overnight']);
    // 次日只有跨天那条，且是续段
    expect(byDay.get('2026-11-27')?.map((i) => i.entry.id)).toEqual(['overnight']);
    expect(byDay.get('2026-11-27')?.[0]?.first).toBe(false);
  });
});

/*
 * 块里的时间标签用连字符，拖选预览用 en dash。
 * 跨天切段后块标签改走 minute 版本，两个入口必须各自稳定，
 * 否则同一个位置会冒出两种破折号。
 */
describe('formatMinuteRangeBlock — 块内标签的破折号', () => {
  it('uses a hyphen, matching the labels the blocks have always shown', () => {
    expect(formatMinuteRangeBlock(14 * 60, 15 * 60)).toBe('14:00 - 15:00');
  });

  it('the drag-preview variant keeps the en dash', () => {
    expect(formatMinuteRange(14 * 60, 15 * 60)).toContain('–');
  });

  it('formats a clipped tail segment as 00:00 to its end', () => {
    // 12-04 那一段：从零点到 10:00
    expect(formatMinuteRangeBlock(0, 10 * 60)).toBe('00:00 - 10:00');
  });
});

/*
 * 块标签的两个易错点。
 *
 * 1) 一段跑到当天结束的条目，end 会被算成 1440。直接格式化得到「24:00」——
 *    那不是钟面读数，看起来像第二天零点，而这一块明明在当天。
 * 2) 视图里的 start/end 是**相对可见起点**的偏移，不是绝对分钟；调用方
 *    必须加回 dayStartHour*60。这一条只能在视图里保证，这里锁住格式化本身。
 */
describe('formatMinuteRangeBlock — 跨天切段的读数', () => {
  it('clamps a segment that runs to end of day to 23:59, not 24:00', () => {
    expect(formatMinuteRangeBlock(22 * 60, 24 * 60)).toBe('22:00 - 23:59');
  });

  it('a tail segment reads from midnight to its end', () => {
    expect(formatMinuteRangeBlock(0, 10 * 60)).toBe('00:00 - 10:00');
  });

  it('a plain same-day segment is unchanged', () => {
    expect(formatMinuteRangeBlock(14 * 60, 15 * 60)).toBe('14:00 - 15:00');
  });
});
