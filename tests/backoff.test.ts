import { describe, expect, it } from 'vitest';
import { backoffMs } from '../src/core/backoff';
import { BACKOFF_SCHEDULE_SEC } from '../src/core/constants';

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
