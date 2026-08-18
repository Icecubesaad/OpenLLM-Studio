import { describe, it, expect } from 'vitest';
import {
  CWD_MARKER,
  wrapCommandWithCwdCapture,
  wrapCommandWithSessionState,
  parseCwdMarker,
  normalizePath,
  isPathInsideWorkspace,
  resolveCdTarget,
  tryParsePureCd,
  applyShellCwd,
  formatCwdFooter,
  tryParsePureExport,
  extractLeadingExports,
  applyShellEnv,
  buildEnvPrefix,
  isEnvKeyAllowed,
} from './shellSession';

describe('wrapCommandWithCwdCapture', () => {
  it('appends PowerShell marker on windows', () => {
    const wrapped = wrapCommandWithCwdCapture('npm test', 'windows');
    expect(wrapped).toContain('npm test');
    expect(wrapped).toContain(CWD_MARKER);
    expect(wrapped).toContain('Get-Location');
  });

  it('appends pwd marker on unix', () => {
    const wrapped = wrapCommandWithCwdCapture('npm test', 'unix');
    expect(wrapped).toContain('npm test');
    expect(wrapped).toContain(CWD_MARKER);
    expect(wrapped).toContain('pwd');
    expect(wrapped).toContain('__openllm_ec');
  });
});

describe('parseCwdMarker', () => {
  it('extracts cwd and strips marker line', () => {
    const raw = `ok line\n${CWD_MARKER}/proj/server\n`;
    const { cleaned, cwd } = parseCwdMarker(raw);
    expect(cwd).toBe('/proj/server');
    expect(cleaned).toBe('ok line');
    expect(cleaned).not.toContain(CWD_MARKER);
  });

  it('returns null cwd when marker absent', () => {
    const { cleaned, cwd } = parseCwdMarker('hello\nworld');
    expect(cwd).toBeNull();
    expect(cleaned).toBe('hello\nworld');
  });
});

describe('path helpers', () => {
  it('normalizePath strips trailing slashes', () => {
    expect(normalizePath('/a/b/')).toBe('/a/b');
    expect(normalizePath('C:\\Users\\x\\')).toBe('C:/Users/x');
  });

  it('isPathInsideWorkspace accepts root and children', () => {
    expect(isPathInsideWorkspace('/ws', '/ws', 'unix')).toBe(true);
    expect(isPathInsideWorkspace('/ws/server', '/ws', 'unix')).toBe(true);
    expect(isPathInsideWorkspace('/other', '/ws', 'unix')).toBe(false);
    expect(isPathInsideWorkspace('C:\\proj\\src', 'C:\\proj', 'windows')).toBe(true);
    expect(isPathInsideWorkspace('C:\\elsewhere', 'C:\\proj', 'windows')).toBe(false);
  });

  it('resolveCdTarget handles relative, .., and absolute', () => {
    expect(resolveCdTarget('server', '/ws')).toBe('/ws/server');
    expect(resolveCdTarget('..', '/ws/server')).toBe('/ws');
    expect(resolveCdTarget('/abs', '/ws')).toBe('/abs');
    expect(resolveCdTarget('src', 'C:/proj')).toBe('C:/proj/src');
  });
});

describe('tryParsePureCd', () => {
  it('parses simple cd and Set-Location', () => {
    expect(tryParsePureCd('cd server', '/ws')).toBe('/ws/server');
    expect(tryParsePureCd('cd "server"', '/ws')).toBe('/ws/server');
    expect(tryParsePureCd('Set-Location -Path server', '/ws')).toBe('/ws/server');
    expect(tryParsePureCd('cd server;', '/ws')).toBe('/ws/server');
  });

  it('rejects compound commands', () => {
    expect(tryParsePureCd('cd server; npm test', '/ws')).toBeNull();
    expect(tryParsePureCd('npm test', '/ws')).toBeNull();
    expect(tryParsePureCd('cd', '/ws')).toBeNull();
  });
});

describe('applyShellCwd', () => {
  it('updates when inside workspace', () => {
    const r = applyShellCwd('/ws/server', '/ws', '/ws', 'unix');
    expect(r.changed).toBe(true);
    expect(r.rejected).toBe(false);
    expect(r.cwd).toBe('/ws/server');
  });

  it('rejects paths outside workspace', () => {
    const r = applyShellCwd('/tmp', '/ws', '/ws', 'unix');
    expect(r.rejected).toBe(true);
    expect(r.cwd).toBe('/ws');
  });
});

describe('formatCwdFooter', () => {
  it('shows relative path and change arrow', () => {
    expect(formatCwdFooter('/ws', '/ws', '/ws', false)).toContain('[shell cwd: .]');
    expect(formatCwdFooter('/ws', '/ws', '/ws/server', true)).toMatch(
      /shell cwd: \. → server/,
    );
  });

  it('lists sticky env keys when provided', () => {
    const f = formatCwdFooter('/ws', '/ws', '/ws', false, ['FOO', 'BAR']);
    expect(f).toContain('shell env sticky: FOO, BAR');
  });
});

describe('tryParsePureExport', () => {
  it('parses unix export and bare assignment', () => {
    expect(tryParsePureExport('export FOO=bar', 'unix')).toEqual({ FOO: 'bar' });
    expect(tryParsePureExport('export FOO="bar baz"', 'unix')).toEqual({ FOO: 'bar baz' });
    expect(tryParsePureExport('FOO=bar', 'unix')).toEqual({ FOO: 'bar' });
  });

  it('parses PowerShell $env: assignment', () => {
    expect(tryParsePureExport('$env:FOO = "bar"', 'windows')).toEqual({ FOO: 'bar' });
    expect(tryParsePureExport("$env:FOO='bar'", 'windows')).toEqual({ FOO: 'bar' });
  });

  it('rejects blocked keys and compound commands', () => {
    expect(tryParsePureExport('export PATH=/evil', 'unix')).toBeNull();
    expect(tryParsePureExport('export FOO=1; npm test', 'unix')).toBeNull();
  });
});

describe('extractLeadingExports', () => {
  it('pulls leading exports from compound command', () => {
    const r = extractLeadingExports('export FOO=1; export BAR=2; npm test', 'unix');
    expect(r.exports).toEqual({ FOO: '1', BAR: '2' });
    expect(r.remainder).toBe('npm test');
  });

  it('returns empty when no leading export', () => {
    const r = extractLeadingExports('npm test', 'unix');
    expect(r.exports).toEqual({});
    expect(r.remainder).toBe('npm test');
  });
});

describe('applyShellEnv / buildEnvPrefix', () => {
  it('merges allowed keys and rejects blocked', () => {
    const r = applyShellEnv({ FOO: '1', PATH: '/x', LD_PRELOAD: 'y' }, {});
    expect(r.env).toEqual({ FOO: '1' });
    expect(r.rejected).toContain('PATH');
    expect(r.rejected).toContain('LD_PRELOAD');
    expect(r.applied).toEqual(['FOO']);
  });

  it('builds platform-specific prefix', () => {
    expect(buildEnvPrefix({ FOO: 'bar' }, 'unix')).toContain("export FOO='bar'");
    expect(buildEnvPrefix({ FOO: 'bar' }, 'windows')).toContain("$env:FOO = 'bar'");
  });

  it('wrapCommandWithSessionState prefixes env and keeps cwd marker', () => {
    const w = wrapCommandWithSessionState('echo hi', 'unix', { FOO: '1' });
    expect(w).toContain("export FOO='1'");
    expect(w).toContain('echo hi');
    expect(w).toContain(CWD_MARKER);
  });

  it('isEnvKeyAllowed blocks system keys', () => {
    expect(isEnvKeyAllowed('FOO')).toBe(true);
    expect(isEnvKeyAllowed('PATH')).toBe(false);
    expect(isEnvKeyAllowed('node_options')).toBe(false);
  });
});
