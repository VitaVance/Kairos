import { describe, expect, it } from 'vitest';
import { captureScheduleFor, isPeriodSpan } from '../src/calendar/QuickEventComposer';

/**
 * The capture bar's span ladder.
 *
 * The bar used to offer only durations, with a start clock that could not be
 * changed: 「明天 9:00–10:00 开会」 meant clicking the 9:00 cell on a week grid
 * or leaving for the full editor. Adding an inline start time is only half the
 * fix — the other half is that 上午/下午/晚上 must not be written as clock
 * ranges. ADR 0004 §2 is explicit that a half-day is a *bucket*: "drawing
 * 09:00–12:00 would turn it into a block the design explicitly rejects".
 *
 * So these tests pin the mapping, not the rendering.
 */

describe('isPeriodSpan', () => {
  it('treats the three half-day buckets as periods', () => {
    expect(isPeriodSpan('morning')).toBe(true);
    expect(isPeriodSpan('afternoon')).toBe(true);
    expect(isPeriodSpan('evening')).toBe(true);
  });

  it('does not treat 全天 or 几点 as periods', () => {
    expect(isPeriodSpan('day')).toBe(false);
    expect(isPeriodSpan('time')).toBe(false);
  });
});

describe('captureScheduleFor', () => {
  it('writes 上午 as a period bucket, never as a clock range', () => {
    // The regression this guards: 上午 stored as 09:00–12:00 would draw a
    // block on the time grid and be indistinguishable from an appointment.
    expect(captureScheduleFor('morning')).toEqual({ kind: 'period', period: 'morning' });
  });

  it('writes 下午 and 晚上 as their own buckets', () => {
    expect(captureScheduleFor('afternoon')).toEqual({ kind: 'period', period: 'afternoon' });
    expect(captureScheduleFor('evening')).toEqual({ kind: 'period', period: 'evening' });
  });

  it('writes 全天 as an all-day event', () => {
    expect(captureScheduleFor('day')).toEqual({ kind: 'event', allDay: true });
  });

  it('writes 几点 as a timed, non-all-day event', () => {
    expect(captureScheduleFor('time')).toEqual({ kind: 'event', allDay: false });
  });

  it('never produces a period schedule for the clock rung', () => {
    // A period with a start instant would be two precisions at once — the
    // half-and-half patch the scheduling service is built to prevent.
    for (const span of ['day', 'time'] as const) {
      expect(captureScheduleFor(span).kind).toBe('event');
    }
  });

  it('covers every rung, so a new span cannot silently fall through', () => {
    const spans = ['day', 'morning', 'afternoon', 'evening', 'time'] as const;
    for (const span of spans) {
      expect(captureScheduleFor(span)).toBeDefined();
    }
    // The three period rungs plus the two event rungs — nothing else.
    expect(spans.filter(isPeriodSpan)).toHaveLength(3);
  });
});
