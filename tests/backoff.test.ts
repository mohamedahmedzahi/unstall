import { describe, expect, it } from 'vitest';
import { backoffMs } from '../src/core/backoff';
import {
  BACKOFF_SCHEDULE_SEC,
  DEFAULT_STALL_AFTER_SEC,
  MAX_ATTEMPTS,
} from '../src/core/constants';

describe('backoffMs', () => {
  it('follows the D12 schedule (attempt 1 → 30 s)', () => {
    expect(backoffMs(1)).toBe(30_000);
  });

  it('walks the schedule as attempts accumulate', () => {
    expect(backoffMs(2)).toBe(60_000);
    expect(backoffMs(5)).toBe(480_000);
  });

  it('caps at the last entry (15 min)', () => {
    expect(backoffMs(BACKOFF_SCHEDULE_SEC.length)).toBe(900_000);
    expect(backoffMs(BACKOFF_SCHEDULE_SEC.length + 5)).toBe(900_000);
  });

  it('treats 0 or negative attempts as the first rung', () => {
    expect(backoffMs(0)).toBe(30_000);
    expect(backoffMs(-3)).toBe(30_000);
  });

  it('honors the test-rig debug override', () => {
    expect(backoffMs(1, [5, 10])).toBe(5_000);
    expect(backoffMs(3, [5, 10])).toBe(10_000);
  });

  it('ignores an empty override', () => {
    expect(backoffMs(1, [])).toBe(30_000);
  });
});

describe('documented worst-case retry span (F-003 pin)', () => {
  it('defaults give ≈47 min of trying: 90 s stall window + 7 waits', () => {
    // README ("Safety rails") and the BACKOFF_SCHEDULE_SEC doc comment both
    // state the worst case as ≈47 min. Pin the arithmetic so the schedule
    // and the docs cannot drift apart again (verification finding F-003).
    const waits = BACKOFF_SCHEDULE_SEC.slice(0, MAX_ATTEMPTS - 1);
    const worstCaseSec =
      DEFAULT_STALL_AFTER_SEC + waits.reduce((sum, sec) => sum + sec, 0);
    expect(worstCaseSec).toBe(47 * 60);
  });
});
