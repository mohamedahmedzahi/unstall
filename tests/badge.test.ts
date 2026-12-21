import { describe, expect, it } from 'vitest';
import { computeBadge } from '../src/core/badge';
import type { StalledItem } from '../src/core/types';

const item = (over: Partial<StalledItem> = {}): StalledItem => ({
  id: 1,
  name: 'big.iso',
  host: 'cdn.example',
  status: 'stalled',
  ...over,
});

describe('computeBadge (D26)', () => {
  it('shows nothing while the watchdog is disabled', () => {
    expect(computeBadge([item()], false)).toBeNull();
  });

  it('shows nothing when nothing needs attention', () => {
    expect(computeBadge([], true)).toBeNull();
  });

  it('counts stalled and recovering downloads as amber', () => {
    const badge = computeBadge([item(), item({ id: 2, status: 'recovering' })], true);
    expect(badge).toEqual({ text: '2', color: 'amber' });
  });

  it('turns red once anything was given up', () => {
    const badge = computeBadge([item(), item({ id: 2, status: 'given-up' })], true);
    expect(badge).toEqual({ text: '2', color: 'red' });
  });

  it('excludes downloads the user paused themselves', () => {
    const badge = computeBadge(
      [item({ status: 'paused-by-you' }), item({ id: 2, status: 'stalled' })],
      true,
    );
    expect(badge).toEqual({ text: '1', color: 'amber' });
  });

  it('caps the count display at 9+', () => {
    const many = Array.from({ length: 12 }, (_, i) => item({ id: i }));
    expect(computeBadge(many, true)).toEqual({ text: '9+', color: 'amber' });
  });

  it('turns red when a download needs a USER decision (F7/F9/F12, v0.3.6)', () => {
    const badge = computeBadge([item(), item({ id: 2, status: 'needs-user', reason: 'danger' })], true);
    expect(badge).toEqual({ text: '2', color: 'red' });
  });

  it('picker-pending heirs are narration, not attention — they do not light the badge (F17, v0.4.0)', () => {
    // An heir waiting for the Save-As picker is deliberately being waited
    // on; the popup lists it so the state is narrated, but the badge stays
    // quiet — a normal restart must not look like trouble.
    expect(computeBadge([item({ status: 'picker-pending' })], true)).toBeNull();
    const badge = computeBadge(
      [item({ status: 'picker-pending' }), item({ id: 2, status: 'stalled' })],
      true,
    );
    expect(badge).toEqual({ text: '1', color: 'amber' });
  });
});

describe('computeBadge — I-15 (v0.8.0): quiet mode', () => {
  it('shows nothing for stalls the ladder is still working on', () => {
    expect(
      computeBadge(
        [item({ status: 'stalled' }), item({ id: 2, status: 'recovering' })],
        true,
        true,
      ),
    ).toBeNull();
  });

  it('still lights up red for a download that was given up on', () => {
    expect(
      computeBadge(
        [item({ status: 'stalled' }), item({ id: 2, status: 'given-up' })],
        true,
        true,
      ),
    ).toEqual({ text: '1', color: 'red' });
  });

  it('still lights up red for downloads that need a USER decision', () => {
    expect(
      computeBadge(
        [item({ status: 'stalled' }), item({ id: 2, status: 'needs-user', reason: 'danger' })],
        true,
        true,
      ),
    ).toEqual({ text: '1', color: 'red' });
  });

  it('quiet mode never turns the badge amber — only human-decisions matter', () => {
    // needs-user only: red, not amber
    expect(computeBadge([item({ status: 'needs-user', reason: 'size' })], true, true)).toEqual({
      text: '1',
      color: 'red',
    });
  });
});
