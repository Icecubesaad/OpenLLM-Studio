/**
 * Git status/diff parsing helpers used by the coding agent's git tools.
 */

export interface RenamedEntry {
  oldPath: string;
  newPath: string;
}

export interface GitStatus {
  branch: string;
  ahead: number;
  behind: number;
  modified: string[];
  added: string[];
  deleted: string[];
  untracked: string[];
  renamed: RenamedEntry[];
  conflicted: string[];
  dirty: boolean;
}

export interface GitBranch {
  name: string;
  current: boolean;
  remote?: string;
}

export interface GitBranchOutput {
  current: string;
  branches: GitBranch[];
}

/**
 * Parses output from `git status --porcelain=v1 -b`.
 *
 * The first line starts with `## branch...info` and the remaining lines are XY
 * status entries. Handles common porcelain status codes including renames and
 * merge conflicts.
 */
export function parseGitStatus(statusOutput: string): GitStatus {
  const status: GitStatus = {
    branch: 'master',
    ahead: 0,
    behind: 0,
    modified: [],
    added: [],
    deleted: [],
    untracked: [],
    renamed: [],
    conflicted: [],
    dirty: false,
  };

  const lines = statusOutput.split('\n');

  for (const rawLine of lines) {
    if (!rawLine.trim()) {
      continue;
    }
    const line = rawLine;

    if (line.startsWith('## ')) {
      const branchInfo = line.slice(3).trim();
      status.branch = parseBranchLine(branchInfo, status);
      continue;
    }

    status.dirty = true;
    const indexCode = line.charAt(0);
    const workTreeCode = line.charAt(1);
    const rest = line.slice(3);

    // Conflicted (index and worktree combination): AA, DD, AU, UA, DU, UD, UU
    if (isConflictCode(indexCode, workTreeCode)) {
      status.conflicted.push(parsePath(rest));
      continue;
    }

    switch (indexCode) {
      case 'M':
        status.modified.push(parsePath(rest));
        break;
      case 'A':
        status.added.push(parsePath(rest));
        break;
      case 'D':
        status.deleted.push(parsePath(rest));
        break;
      case 'R':
        status.renamed.push(parseRenamePath(rest));
        break;
      case 'U':
        status.conflicted.push(parsePath(rest));
        break;
      case '?':
        if (workTreeCode === '?') {
          status.untracked.push(parsePath(rest));
        }
        break;
      default:
        // Worktree-only changes
        switch (workTreeCode) {
          case 'M':
            status.modified.push(parsePath(rest));
            break;
          case 'D':
            status.deleted.push(parsePath(rest));
            break;
          case 'A':
            status.added.push(parsePath(rest));
            break;
          case 'R':
            status.renamed.push(parseRenamePath(rest));
            break;
          case 'U':
            status.conflicted.push(parsePath(rest));
            break;
        }
    }
  }

  return status;
}

function parseBranchLine(branchInfo: string, status: GitStatus): string {
  // Format examples:
  //   main
  //   main...origin/main [ahead 3, behind 2]
  //   HEAD (no branch)
  //   main...origin/main [ahead 3]
  //   main...origin/main [behind 2]

  let branch = branchInfo;

  const bracketIndex = branchInfo.indexOf(' [');
  if (bracketIndex !== -1) {
    branch = branchInfo.slice(0, bracketIndex);
    const bracketContent = branchInfo.slice(
      bracketIndex + 2,
      branchInfo.length - 1
    );

    const aheadMatch = bracketContent.match(/ahead\s+(\d+)/);
    if (aheadMatch) {
      status.ahead = parseInt(aheadMatch[1], 10);
    }

    const behindMatch = bracketContent.match(/behind\s+(\d+)/);
    if (behindMatch) {
      status.behind = parseInt(behindMatch[1], 10);
    }
  }

  const ellipsisIndex = branch.indexOf('...');
  if (ellipsisIndex !== -1) {
    branch = branch.slice(0, ellipsisIndex);
  }

  // "HEAD (no branch)" is the porcelain text for a detached HEAD.
  if (branch.startsWith('HEAD (') && branch.endsWith(')')) {
    branch = 'HEAD';
  }

  return branch || 'HEAD';
}

function isConflictCode(indexCode: string, workTreeCode: string): boolean {
  const code = indexCode + workTreeCode;
  return (
    code === 'AA' ||
    code === 'DD' ||
    code === 'AU' ||
    code === 'UA' ||
    code === 'DU' ||
    code === 'UD' ||
    code === 'UU'
  );
}

function parsePath(rest: string): string {
  // For renames, rest includes a `->` separator; this helper returns the final
  // path when we only need the display path.
  return rest.split(' -> ').pop()?.trim() ?? rest;
}

function parseRenamePath(rest: string): RenamedEntry {
  // Renames are shown as `old -> new`; keep both paths.
  const parts = rest.split(' -> ');
  if (parts.length === 2) {
    return { oldPath: parts[0].trim(), newPath: parts[1].trim() };
  }
  // Fallback if the separator is missing for some reason.
  return { oldPath: rest.trim(), newPath: rest.trim() };
}

/**
 * Parses output from `git branch -vv`.
 */
export function parseGitBranch(branchOutput: string): GitBranchOutput {
  const branches: GitBranch[] = [];
  let current = '';

  const lines = branchOutput.split('\n');

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    const isCurrent = line.startsWith('* ');
    const stripped = isCurrent ? line.slice(2) : line;

    // Match branch name and optional remote tracking info:
    //   main                abc1234 [origin/main: ahead 3]
    //   feature             abc1234 [origin/feature]
    const match = stripped.match(/^([^\s]+)\s+\S+\s+\[(.+?)\]/);

    let name: string;
    let remote: string | undefined;

    if (match) {
      name = match[1];
      remote = match[2];
    } else {
      const nameMatch = stripped.match(/^([^\s]+)/);
      name = nameMatch?.[1] ?? stripped;
    }

    if (isCurrent) {
      current = name;
    }

    branches.push({ name, current: isCurrent, remote });
  }

  return { current, branches };
}

/**
 * Returns a concise multi-line summary of the working tree status.
 */
export function formatGitStatus(status: GitStatus): string {
  const lines: string[] = [];
  lines.push(`On branch ${status.branch}`);

  if (status.ahead > 0) {
    lines.push(`Your branch is ahead by ${status.ahead} commit(s).`);
  }
  if (status.behind > 0) {
    lines.push(`Your branch is behind by ${status.behind} commit(s).`);
  }

  if (!status.dirty) {
    lines.push('nothing to commit, working tree clean');
    return lines.join('\n');
  }

  const section = (label: string, files: string[]) => {
    if (files.length === 0) {
      return;
    }
    lines.push(`${label}:`);
    for (const file of files) {
      lines.push(`  ${file}`);
    }
  };

  section('Changes to be committed', status.added);
  section('Modified', status.modified);
  section('Deleted', status.deleted);
  section(
    'Renamed',
    status.renamed.map((r) => `${r.oldPath} -> ${r.newPath}`)
  );
  section('Untracked files', status.untracked);
  section('Unmerged paths', status.conflicted);

  return lines.join('\n');
}

/**
 * Wraps diff output in a markdown code fence if it isn't already fenced.
 * Returns unchanged output otherwise.
 */
export function formatGitDiff(diffOutput: string): string {
  const trimmed = diffOutput.trim();
  if (!trimmed) {
    return 'No changes.';
  }
  if (trimmed.startsWith('```') && trimmed.endsWith('```')) {
    return diffOutput;
  }
  return '```diff\n' + diffOutput + '\n```';
}

/**
 * Cleans a commit message by trimming whitespace and stripping suspicious
 * control characters that could break git or shell invocations.
 */
export function sanitizeCommitMessage(message: string): string {
  const trimmed = message.trim();
  // Remove NUL bytes, carriage returns, and line-feeds beyond the first line.
  // Keep a single newline at end when the original ended with one.
  const sanitized = trimmed
    .replace(/\r/g, '')
    .replace(/\x00/g, '')
    .replace(/\n/g, ' ')
    .trim();
  // Also strip unusual C0 control characters except tab/space.
  return sanitized.replace(/[\x01-\x08\x0b-\x1f\x7f]/g, '');
}
