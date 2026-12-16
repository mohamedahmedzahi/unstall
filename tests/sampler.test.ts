import { describe, expect, it } from 'vitest';
import {
  baseName,
  classifyInterrupt,
  filterRelevant,
  hostOf,
  toView,
} from '../src/core/sampler';

describe('hostOf', () => {
  it('extracts the hostname', () => {
    expect(hostOf('https://cdn.example.net/a/b.zip?x=1')).toBe('cdn.example.net');
  });

  it('uses a placeholder for opaque URLs', () => {
    expect(hostOf('blob:https://example.com/uuid')).toBe('(none)');
  });

  it('uses a placeholder for junk', () => {
    expect(hostOf('not a url')).toBe('(invalid)');
  });
});

describe('baseName', () => {
  it('handles POSIX and Windows separators', () => {
    expect(baseName('/home/u/Downloads/big.iso')).toBe('big.iso');
    expect(baseName('C:\\Users\\u\\Downloads\\big.iso')).toBe('big.iso');
  });
});

describe('toView', () => {
  it('maps the Chrome flavor (interruptReason)', () => {
    const view = toView({
      id: 3,
      state: 'interrupted',
      paused: false,
      bytesReceived: 10,
      totalBytes: 100,
      url: 'https://x.example/f.zip',
      filename: '/home/u/Downloads/f.zip',
      interruptReason: 'NETWORK_FAILED',
    });
    expect(view.reason).toBe('NETWORK_FAILED');
    expect(view.host).toBe('x.example');
    expect(view.filename).toBe('f.zip');
  });

  it('maps the Firefox flavor (error)', () => {
    const view = toView({
      id: 3,
      state: 'in_progress',
      paused: false,
      bytesReceived: 0,
      totalBytes: 0,
      url: 'https://y.example/f.zip',
      error: 'NETWORK_TIMEOUT',
    });
    expect(view.reason).toBe('NETWORK_TIMEOUT');
  });

  it('tolerates missing optionals', () => {
    const view = toView({ id: 7, state: 'in_progress', paused: false, bytesReceived: 4 });
    expect(view.url).toBe('');
    expect(view.host).toBe('(invalid)');
    expect(view.filename).toBeUndefined();
    expect(view.reason).toBe('');
    expect(view.canResume).toBeUndefined();
  });

  it('carries canResume through when the browser reports it (D45)', () => {
    expect(toView({ id: 1, canResume: false, state: 'interrupted', paused: false, bytesReceived: 2, totalBytes: 4 }).canResume).toBe(false);
    expect(toView({ id: 1, canResume: true, state: 'in_progress', paused: true, bytesReceived: 2, totalBytes: 4 }).canResume).toBe(true);
    // junk values fall back to unknown, never to a wrong boolean
    expect(toView({ id: 1, canResume: 'false', state: 'in_progress', paused: false, bytesReceived: 2, totalBytes: 4 }).canResume).toBeUndefined();
  });
});

describe('classifyInterrupt', () => {
  it('network, server and crash reasons are recoverable', () => {
    expect(classifyInterrupt('NETWORK_FAILED')).toBe('recoverable');
    expect(classifyInterrupt('NETWORK_TIMEOUT')).toBe('recoverable');
    expect(classifyInterrupt('SERVER_FORBIDDEN')).toBe('recoverable');
    expect(classifyInterrupt('CRASH')).toBe('recoverable');
  });

  it('user reasons are untouchable', () => {
    expect(classifyInterrupt('USER_CANCELED')).toBe('user');
    expect(classifyInterrupt('USER_SHUTDOWN')).toBe('user');
  });

  it('file problems are fatal', () => {
    expect(classifyInterrupt('FILE_NO_SPACE')).toBe('fatal');
  });

  it('empty reasons get one bounded attempt', () => {
    expect(classifyInterrupt('')).toBe('recoverable');
  });
});

describe('filterRelevant', () => {
  const items = [
    { id: 1, state: 'in_progress' },
    { id: 2, state: 'complete' },
    { id: 3, state: 'interrupted' },
    { id: 4, state: 'interrupted' },
  ];

  it('keeps in-progress plus interrupted-but-tracked', () => {
    const got = filterRelevant(items as any[], new Set([4]));
    expect(got.map((i) => i.id)).toEqual([1, 4]);
  });

  it('drops interrupted downloads we never tracked', () => {
    const got = filterRelevant(items as any[], new Set([99]));
    expect(got.map((i) => i.id)).toEqual([1]);
  });
});
