import { describe, expect, it } from 'vitest';
import type { CalendarEntry, Instant, LocalDate } from '@todolist/core';
import { addDays } from '@todolist/core';

/**
 * 全天日程在编辑器里的初值。
 *
 * 这里不渲染组件（要跑 DOM，而这条规则是纯算术），而是把 EventEditor
 * seed 里那段判断原样抽出来验：**一条全天日程必须落在至少两天的区间上**，
 * 否则「开始 00:00、结束 00:00、同一天」会被判成「结束不晚于开始」，
 * 编辑器一打开就是红字、保存按钮永远是灰的 —— 而用户什么都没做。
 *
 * 这个 bug 只在 `entry.allDay` 为真时出现，普通定时日程正常，
 * 所以它躲过了所有「新建一条日程」的手动测试。
 */

const DAY = '2026-11-26' as LocalDate;

/**
 * 与 `EventEditor` seed 里的 `allDayEnd` 同一规则。
 * 复制而不是 import：seed 是组件内部的 useMemo，直接调它需要渲染。
 * 这段逻辑只有一行，重复它比抽一个 hook 出来更诚实 —— 但两处必须一致，
 * 所以下面的用例同时覆盖「原始形态」和「推后一天后的形态」。
 */
function allDayEndDate(startDate: LocalDate, endDate: LocalDate, allDay: boolean): LocalDate {
  return allDay && endDate <= startDate ? addDays(startDate, 1) : endDate;
}

/** 全天条目在表单里的有效时刻：两端都折叠成 00:00。 */
function effectiveInstants(startDate: LocalDate, endDate: LocalDate) {
  return { start: `${startDate}T00:00`, end: `${endDate}T00:00` };
}

describe('全天日程的编辑器初值', () => {
  it('pushes the end to the next day when storage says start == end', () => {
    // 存储里一条「一整天」的日程，startAt 和 endAt 常常落在同一天
    // （endAt 是当天的次日 00:00 或当天 00:00，取决于写入路径）。
    expect(allDayEndDate(DAY, DAY, true)).toBe(addDays(DAY, 1));
  });

  it('leaves a genuine multi-day span alone', () => {
    const later = addDays(DAY, 3);
    expect(allDayEndDate(DAY, later, true)).toBe(later);
  });

  it('does not touch a timed event', () => {
    // 定时日程两端是真实时刻，同一天完全正常（09:00–10:00）。
    expect(allDayEndDate(DAY, DAY, false)).toBe(DAY);
  });

  it('the corrected range is actually valid', () => {
    // 这才是真正要守的东西：修正之后，表单算出来的两个 instant
    // 必须让 end > start，否则红字照样出现。
    const corrected = allDayEndDate(DAY, DAY, true);
    const { start, end } = effectiveInstants(DAY, corrected);
    expect(Date.parse(end)).toBeGreaterThan(Date.parse(start));
  });

  it('the uncorrected range is invalid — this is the bug being fixed', () => {
    // 反证：不修正的话 end == start，这正是用户看到的红字。
    const { start, end } = effectiveInstants(DAY, DAY);
    expect(Date.parse(end)).toBeLessThanOrEqual(Date.parse(start));
  });
});

/**
 * 一条 `CalendarEntry` 的全天形态，用来确认上面的输入假设成立：
 * 存储里全日程的 startAt/endAt 确实可能是同一天。
 */
describe('存储里的全天日程形态', () => {
  it('a zero-length same-day all-day entry is representable', () => {
    const entry: Pick<CalendarEntry, 'allDay' | 'startAt' | 'endAt'> = {
      allDay: true,
      startAt: '2026-11-26T00:00:00.000Z' as Instant,
      endAt: '2026-11-26T00:00:00.000Z' as Instant,
    };
    // 没有数据库约束阻止它，所以编辑器必须自己兜住。
    expect(entry.startAt).toBe(entry.endAt);
  });
});
