import { beforeAll, describe, expect, it } from 'vitest';
import type { Instant, LocalDate } from '@todolist/core';
import { initI18n } from '@todolist/ui';
import { ladderLabel, rungOf } from '../src/task/time-ladder';

const TODAY = '2026-11-26' as LocalDate;

/** 本地挂钟 → instant，和 `seed-demo` 同一个算法，避免时区把测试搞乱。 */
function at(hour: number, minute = 0, date = TODAY): Instant {
  const d = new Date(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)), hour, minute);
  return d.toISOString() as Instant;
}

/**
 * 一件任务的时间字段有三个：`dueDate` / `allDay` / `dueAt`，而
 * `duePrecisionOf` 读的是**三者组合**，不是单独哪一项。
 * 少设一个字段，测出来的就不是你以为的那个档 —— 这个坑我上一轮踩过。
 */
function scheduled(fields: {
  dueDate: LocalDate | null;
  allDay: boolean;
  duePeriod?: 'morning' | 'afternoon' | 'evening' | null;
  dueAt?: Instant | null;
}) {
  return {
    dueDate: fields.dueDate,
    allDay: fields.allDay,
    duePeriod: fields.duePeriod ?? null,
    dueAt: fields.dueAt ?? null,
  };
}

beforeAll(() => {
  initI18n('en');
});

describe('rungOf', () => {
  it('reads the four rungs the model actually has', () => {
    expect(rungOf(scheduled({ dueDate: null, allDay: false }))).toBe('none');
    expect(rungOf(scheduled({ dueDate: TODAY, allDay: true, dueAt: at(0) }))).toBe('day');
    expect(
      rungOf(scheduled({ dueDate: TODAY, allDay: true, duePeriod: 'afternoon', dueAt: at(0) })),
    ).toBe('period');
    expect(rungOf(scheduled({ dueDate: TODAY, allDay: false, dueAt: at(15, 30) }))).toBe('time');
  });

  it('treats a stale dueAt on an unscheduled task as none', () => {
    // 「不限」的行可能残留一个 dueAt；`duePrecisionOf` 先看 dueDate，
    // 所以它不会被这个字段骗成 time 档。
    expect(rungOf(scheduled({ dueDate: null, allDay: false, dueAt: at(9) }))).toBe('none');
  });
});

describe('ladderLabel', () => {
  it('puts the date in the quiet slot and the clock in the loud one', () => {
    const label = ladderLabel(scheduled({ dueDate: TODAY, allDay: false, dueAt: at(14, 0) }), TODAY, 'en');
    expect(label.rung).toBe('time');
    expect(label.lead).toBe('Today');
    expect(label.main).toBe('14:00');
    expect(label.text).toBe('Today 14:00');
  });

  it('says the half-day name, not just the date', () => {
    const label = ladderLabel(
      scheduled({ dueDate: TODAY, allDay: true, duePeriod: 'afternoon', dueAt: at(0) }),
      TODAY,
      'en',
    );
    expect(label.rung).toBe('period');
    expect(label.lead).toBe('Today');
    expect(label.main).toBe('Afternoon');
  });

  it('a whole day has no second half', () => {
    const label = ladderLabel(scheduled({ dueDate: '2026-11-27' as LocalDate, allDay: true, dueAt: at(0) }), TODAY, 'en');
    expect(label.rung).toBe('day');
    expect(label.lead).toBe('Tomorrow');
    expect(label.main).toBe('');
    expect(label.text).toBe('Tomorrow');
  });

  it('an unscheduled task has no time text at all', () => {
    const label = ladderLabel(scheduled({ dueDate: null, allDay: false }), TODAY, 'en');
    expect(label.rung).toBe('none');
    expect(label.text).toBe('');
  });

  it('falls back to the day shape when the clock is unreadable', () => {
    // 精度说「时刻」但 dueAt 是坏值：形状必须跟着**能显示出来的信息**走，
    // 否则用户会看到一枚时钟却读不到时间。
    const label = ladderLabel(
      scheduled({ dueDate: TODAY, allDay: false, dueAt: 'not-a-date' as Instant }),
      TODAY,
      'en',
    );
    expect(label.rung).toBe('day');
    expect(label.main).toBe('');
    expect(label.text).toBe('Today');
  });

  it('does not translate the 24-hour reading', () => {
    // 行上的时间是读数，不是句子。上午/下午由 period 档承担。
    const label = ladderLabel(scheduled({ dueDate: TODAY, allDay: false, dueAt: at(9, 5) }), TODAY, 'en');
    expect(label.main).toBe('09:05');
  });
});
