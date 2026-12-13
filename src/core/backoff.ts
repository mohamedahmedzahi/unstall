import { BACKOFF_SCHEDULE_SEC } from './constants';

/**
 * Backoff before ladder attempt k+1, where k = attempts already made
 * (1-based, i.e. after the first action k=1 → 30 s).
 * Reads the debug override when present (test rig), else the D12 schedule.
 * The index is clamped to the last entry — the 15 min cap.
 */
export function backoffMs(attempts: number, override?: number[]): number {
  const schedule =
    override && override.length > 0 ? override : (BACKOFF_SCHEDULE_SEC as readonly number[]);
  const index = Math.min(Math.max(attempts, 1), schedule.length) - 1;
  return (schedule[index] ?? schedule[schedule.length - 1] ?? 0) * 1000;
}
