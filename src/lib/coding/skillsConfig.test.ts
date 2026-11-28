import { describe, it, expect } from 'vitest';
import {
  parseSkillsConfig,
  serializeSkillsConfig,
  DEFAULT_SKILLS_CONFIG,
  type OpenLlmSkillsConfig,
} from './skillsConfig';

describe('skillsConfig', () => {
  it('returns defaults for null/empty/invalid input', () => {
    expect(parseSkillsConfig(null)).toEqual(DEFAULT_SKILLS_CONFIG);
    expect(parseSkillsConfig('')).toEqual(DEFAULT_SKILLS_CONFIG);
    expect(parseSkillsConfig('not json')).toEqual(DEFAULT_SKILLS_CONFIG);
  });

  it('parses disabled ids and drops non-string entries', () => {
    const cfg = parseSkillsConfig('{"version":1,"disabled":["a","b",42,null]}');
    expect(cfg.disabled).toEqual(['a', 'b']);
  });

  it('falls back to empty disabled when disabled is not an array', () => {
    const cfg = parseSkillsConfig('{"disabled":"oops"}');
    expect(cfg.disabled).toEqual([]);
  });

  it('parses imports and filters malformed ones', () => {
    const cfg = parseSkillsConfig(
      JSON.stringify({
        version: 1,
        disabled: [],
        imports: [
          { id: 'x', from: 'claude', sourcePath: '/p', importedAt: 't' },
          { from: 'claude' },
          'garbage',
        ],
      }),
    );
    expect(cfg.imports).toHaveLength(1);
    expect(cfg.imports[0].id).toBe('x');
  });

  it('round-trips through serialize/parse', () => {
    const cfg: OpenLlmSkillsConfig = {
      version: 1,
      disabled: ['alpha', 'beta'],
      imports: [{ id: 'x', from: 'hermes', sourcePath: '/p', importedAt: 't' }],
    };
    const round = parseSkillsConfig(serializeSkillsConfig(cfg));
    expect(round).toEqual(cfg);
  });
});
