import { describe, it, expect } from 'vitest';
import {
  validateMonitorInput,
  makeMonitorId,
  isMonitorId,
  extractMonitorEvents,
  formatMonitorStartMessage,
  isMonitorTimedOut,
  DEFAULT_MONITOR_TIMEOUT_MS,
  type MonitorRecord,
} from './monitors';

describe('validateMonitorInput', () => {
  it('requires command and description', () => {
    expect(validateMonitorInput({ command: '', description: 'x' }).ok).toBe(false);
    expect(validateMonitorInput({ command: 'x', description: '' }).ok).toBe(false);
  });

  it('defaults timeout to 10h', () => {
    const v = validateMonitorInput({ command: 'tail -f log', description: 'log' });
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.timeoutMs).toBe(DEFAULT_MONITOR_TIMEOUT_MS);
      expect(v.persistent).toBe(false);
    }
  });

  it('persistent forces zero timeout', () => {
    const v = validateMonitorInput({
      command: 'tail -f log',
      description: 'log',
      persistent: true,
      timeoutMs: 1000,
    });
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.timeoutMs).toBe(0);
      expect(v.persistent).toBe(true);
    }
  });

  it('rejects timeout over max unless persistent', () => {
    const v = validateMonitorInput({
      command: 'x',
      description: 'y',
      timeoutMs: 99_000_000,
    });
    expect(v.ok).toBe(false);
  });
});

describe('makeMonitorId', () => {
  it('prefixes and slugs description', () => {
    const id = makeMonitorId('Watch Unit Tests!', 3);
    expect(id).toBe('monitor-watch-unit-tests-3');
    expect(isMonitorId(id)).toBe(true);
  });
});

describe('extractMonitorEvents', () => {
  it('returns only new lines since cursor', () => {
    const first = extractMonitorEvents('[running]\nline1\nline2\n', 0);
    expect(first.events.length).toBeGreaterThan(0);
    expect(first.events.join('\n')).toContain('line1');
    const second = extractMonitorEvents('[running]\nline1\nline2\nline3\n', first.newSurfaced);
    expect(second.events.join('\n')).toContain('line3');
    expect(second.events.join('\n')).not.toContain('line1');
  });

  it('detects exit', () => {
    const r = extractMonitorEvents('done\n[exit 0]\n', 0);
    expect(r.exited).toBe(true);
    expect(r.exitHint).toMatch(/exit/i);
  });
});

describe('formatMonitorStartMessage', () => {
  it('mentions id and kill_process', () => {
    const rec: MonitorRecord = {
      id: 'monitor-log-1',
      command: 'tail -f a.log',
      description: 'log',
      persistent: false,
      timeoutMs: 60000,
      startedAt: Date.now(),
      surfacedChars: 0,
      completedNotified: false,
    };
    const msg = formatMonitorStartMessage(rec);
    expect(msg).toContain('monitor-log-1');
    expect(msg).toContain('kill_process');
    expect(msg).toContain('log');
  });
});

describe('isMonitorTimedOut', () => {
  it('false for persistent', () => {
    const rec: MonitorRecord = {
      id: 'm',
      command: 'x',
      description: 'd',
      persistent: true,
      timeoutMs: 0,
      startedAt: 0,
      surfacedChars: 0,
      completedNotified: false,
    };
    expect(isMonitorTimedOut(rec, Date.now())).toBe(false);
  });

  it('true after deadline', () => {
    const rec: MonitorRecord = {
      id: 'm',
      command: 'x',
      description: 'd',
      persistent: false,
      timeoutMs: 1000,
      startedAt: 0,
      surfacedChars: 0,
      completedNotified: false,
    };
    expect(isMonitorTimedOut(rec, 2000)).toBe(true);
  });
});
