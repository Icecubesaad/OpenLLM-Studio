import { describe, expect, it } from 'vitest';
import {
  formatGitDiff,
  formatGitStatus,
  parseGitBranch,
  parseGitStatus,
  sanitizeCommitMessage,
} from './gitTools';

describe('parseGitStatus', () => {
  it('returns a clean status for empty output', () => {
    const status = parseGitStatus('');
    expect(status.branch).toBe('master');
    expect(status.dirty).toBe(false);
    expect(status.modified).toEqual([]);
    expect(status.added).toEqual([]);
    expect(status.deleted).toEqual([]);
    expect(status.untracked).toEqual([]);
    expect(status.renamed).toEqual([]);
    expect(status.conflicted).toEqual([]);
    expect(status.ahead).toBe(0);
    expect(status.behind).toBe(0);
  });

  it('parses a clean branch line', () => {
    const status = parseGitStatus('## main\n');
    expect(status.branch).toBe('main');
    expect(status.dirty).toBe(false);
  });

  it('parses ahead/behind information', () => {
    const status = parseGitStatus('## feature...origin/feature [ahead 3, behind 2]\n');
    expect(status.branch).toBe('feature');
    expect(status.ahead).toBe(3);
    expect(status.behind).toBe(2);
  });

  it('parses ahead-only information', () => {
    const status = parseGitStatus('## main...origin/main [ahead 5]\n');
    expect(status.branch).toBe('main');
    expect(status.ahead).toBe(5);
    expect(status.behind).toBe(0);
  });

  it('parses behind-only information', () => {
    const status = parseGitStatus('## main...origin/main [behind 1]\n');
    expect(status.branch).toBe('main');
    expect(status.ahead).toBe(0);
    expect(status.behind).toBe(1);
  });

  it('parses HEAD (no branch) state', () => {
    const status = parseGitStatus('## HEAD (no branch)\n');
    expect(status.branch).toBe('HEAD');
  });

  it('categorizes modified files', () => {
    const status = parseGitStatus('## main\n M src/index.ts\nM  src/lib.ts\n');
    expect(status.modified).toEqual(['src/index.ts', 'src/lib.ts']);
    expect(status.dirty).toBe(true);
  });

  it('categorizes added files', () => {
    const status = parseGitStatus('## main\nA  src/new.ts\n?? untracked.txt\n');
    expect(status.added).toEqual(['src/new.ts']);
  });

  it('categorizes deleted files', () => {
    const status = parseGitStatus('## main\n D src/old.ts\nD  src/legacy.ts\n');
    expect(status.deleted).toEqual(['src/old.ts', 'src/legacy.ts']);
  });

  it('categorizes untracked files', () => {
    const status = parseGitStatus('## main\n?? notes.md\n?? temp/\n');
    expect(status.untracked).toEqual(['notes.md', 'temp/']);
    expect(status.dirty).toBe(true);
  });

  it('categorizes renamed files', () => {
    const status = parseGitStatus('## main\nR  old.ts -> new.ts\n');
    expect(status.renamed).toEqual([{ oldPath: 'old.ts', newPath: 'new.ts' }]);
  });

  it('categorizes conflicted files', () => {
    const status = parseGitStatus(
      '## main\nUU conflict.txt\nAA both-added.txt\nDD both-deleted.txt\nAU added-by-us.txt\nUA added-by-them.txt\nDU deleted-by-us.txt\nUD deleted-by-them.txt\n'
    );
    expect(status.conflicted).toEqual([
      'conflict.txt',
      'both-added.txt',
      'both-deleted.txt',
      'added-by-us.txt',
      'added-by-them.txt',
      'deleted-by-us.txt',
      'deleted-by-them.txt',
    ]);
    expect(status.dirty).toBe(true);
  });

  it('handles mixed status output', () => {
    const status = parseGitStatus(
      [
        '## main...origin/main [ahead 2]',
        'M  staged.ts',
        ' M unstaged.ts',
        'A  added.ts',
        ' D deleted.ts',
        '?? untracked.txt',
        'R  old.ts -> new.ts',
        'UU conflict.txt',
      ].join('\n')
    );
    expect(status.branch).toBe('main');
    expect(status.ahead).toBe(2);
    expect(status.behind).toBe(0);
    expect(status.modified).toEqual(['staged.ts', 'unstaged.ts']);
    expect(status.added).toEqual(['added.ts']);
    expect(status.deleted).toEqual(['deleted.ts']);
    expect(status.untracked).toEqual(['untracked.txt']);
    expect(status.renamed).toEqual([{ oldPath: 'old.ts', newPath: 'new.ts' }]);
    expect(status.conflicted).toEqual(['conflict.txt']);
    expect(status.dirty).toBe(true);
  });
});

describe('parseGitBranch', () => {
  it('parses an empty branch output', () => {
    const result = parseGitBranch('');
    expect(result.current).toBe('');
    expect(result.branches).toEqual([]);
  });

  it('parses local branches', () => {
    const result = parseGitBranch(
      [
        '* main                abc1234 [origin/main]',
        '  feature             def5678 [origin/feature: ahead 2]',
        '  hotfix              ghi9012',
      ].join('\n')
    );
    expect(result.current).toBe('main');
    expect(result.branches).toEqual([
      { name: 'main', current: true, remote: 'origin/main' },
      { name: 'feature', current: false, remote: 'origin/feature: ahead 2' },
      { name: 'hotfix', current: false, remote: undefined },
    ]);
  });

  it('marks the current branch correctly', () => {
    const result = parseGitBranch('* develop\n  main\n');
    expect(result.current).toBe('develop');
    expect(result.branches[0]).toEqual({
      name: 'develop',
      current: true,
      remote: undefined,
    });
    expect(result.branches[1]).toEqual({
      name: 'main',
      current: false,
      remote: undefined,
    });
  });
});

describe('formatGitStatus', () => {
  it('formats a clean status', () => {
    const status = parseGitStatus('## main\n');
    expect(formatGitStatus(status)).toBe(
      'On branch main\nnothing to commit, working tree clean'
    );
  });

  it('formats ahead status', () => {
    const status = parseGitStatus('## main...origin/main [ahead 1]\n');
    expect(formatGitStatus(status)).toContain(
      'Your branch is ahead by 1 commit(s).'
    );
  });

  it('formats dirty status with all sections', () => {
    const status = parseGitStatus(
      [
        '## main',
        'M  staged.ts',
        ' M unstaged.ts',
        'A  added.ts',
        ' D deleted.ts',
        '?? untracked.txt',
        'R  old.ts -> new.ts',
        'UU conflict.txt',
      ].join('\n')
    );
    const formatted = formatGitStatus(status);
    expect(formatted).toContain('On branch main');
    expect(formatted).toContain('Changes to be committed:');
    expect(formatted).toContain('  added.ts');
    expect(formatted).toContain('Modified:');
    expect(formatted).toContain('  staged.ts');
    expect(formatted).toContain('  unstaged.ts');
    expect(formatted).toContain('Deleted:');
    expect(formatted).toContain('  deleted.ts');
    expect(formatted).toContain('Renamed:');
    expect(formatted).toContain('  old.ts -> new.ts');
    expect(formatted).toContain('Untracked files:');
    expect(formatted).toContain('  untracked.txt');
    expect(formatted).toContain('Unmerged paths:');
    expect(formatted).toContain('  conflict.txt');
  });
});

describe('formatGitDiff', () => {
  it('returns "No changes." for empty diff', () => {
    expect(formatGitDiff('')).toBe('No changes.');
    expect(formatGitDiff('   \n  \n')).toBe('No changes.');
  });

  it('wraps diff output in a code fence', () => {
    const diff = 'diff --git a/src/index.ts b/src/index.ts\n+hello';
    expect(formatGitDiff(diff)).toBe('```diff\n' + diff + '\n```');
  });

  it('does not double-wrap already fenced output', () => {
    const diff = '```diff\n+hello\n```';
    expect(formatGitDiff(diff)).toBe(diff);
  });
});

describe('sanitizeCommitMessage', () => {
  it('trims whitespace', () => {
    expect(sanitizeCommitMessage('  hello world  ')).toBe('hello world');
  });

  it('removes carriage returns and null bytes', () => {
    expect(sanitizeCommitMessage('fix bug\r\nwith null\x00')).toBe(
      'fix bug with null'
    );
  });

  it('collapses multiple lines into a single line', () => {
    expect(sanitizeCommitMessage('line one\nline two\nline three')).toBe(
      'line one line two line three'
    );
  });

  it('removes control characters', () => {
    expect(sanitizeCommitMessage('fix\x01bug\x7f')).toBe('fixbug');
  });
});
