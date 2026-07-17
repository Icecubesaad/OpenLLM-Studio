# OpenLLM Agent Phase A — Project Knowledge & Verification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the highest-leverage harness gaps in OpenLLM Studio: project rules, reusable skills, auto-memory, and a structured verification gate. These are the primitives that turn a chat-driven tool executor into a project-aware coding agent.

**Architecture:** Add a thin project-knowledge layer (`rules.ts`, `skills.ts`, `memory.ts`) that loads/updates files from the workspace and user config. Inject that knowledge into the existing system-prompt assembly in `AgentChatPanel.tsx`. Add a `skill` tool to `tools.ts` and wire it through `ToolExecutor`. Add a verification orchestrator that auto-runs inferred checks after writes and feeds failures back into the loop.

**Tech Stack:** React + TypeScript, Tauri Rust backend, Zustand store, existing `read_workspace_file` / `write_workspace_file` Tauri commands.

---

## Task 1: Enhance Project Rules Loading (AGENTS.md / CLAUDE.md)

**Status:** Basic loading already exists in `AgentChatPanel.tsx:3261-3301`. This task adds global rules, token budgeting, and auto-refresh.

**Files:**
- Create: `src/lib/coding/rules.ts`
- Modify: `src/components/CodingWindow/AgentChatPanel.tsx:3261-3301`
- Test: `src/lib/coding/rules.test.ts`

- [ ] **Step 1: Write the failing test for global rules resolution**

```typescript
import { describe, it, expect, vi } from 'vitest';
import { resolveProjectRules, GLOBAL_RULES_PATH } from './rules';

describe('resolveProjectRules', () => {
  it('prefers AGENTS.md over CLAUDE.md in workspace', async () => {
    const read = vi.fn(async (_path: string) => {
      if (_path === 'AGENTS.md') return '# Agents rules';
      throw new Error('not found');
    });
    const result = await resolveProjectRules('/workspace', read);
    expect(result.workspaceRules).toBe('# Agents rules');
    expect(result.workspaceRulesSource).toBe('AGENTS.md');
  });

  it('falls back to CLAUDE.md when AGENTS.md missing', async () => {
    const read = vi.fn(async (_path: string) => {
      if (_path === 'CLAUDE.md') return '# Claude rules';
      throw new Error('not found');
    });
    const result = await resolveProjectRules('/workspace', read);
    expect(result.workspaceRules).toBe('# Claude rules');
    expect(result.workspaceRulesSource).toBe('CLAUDE.md');
  });

  it('truncates long rules to the budget', async () => {
    const read = vi.fn(async (_path: string) => 'x'.repeat(10000));
    const result = await resolveProjectRules('/workspace', read, { maxChars: 2000 });
    expect(result.workspaceRules.length).toBeLessThanOrEqual(2000 + 50);
  });
});
```

Run: `npx vitest run src/lib/coding/rules.test.ts`
Expected: FAIL — `resolveProjectRules` and `GLOBAL_RULES_PATH` do not exist.

- [ ] **Step 2: Implement `src/lib/coding/rules.ts`**

```typescript
import { readWorkspaceFile } from './tauri';

export const WORKSPACE_RULES_CANDIDATES = ['AGENTS.md', 'CLAUDE.md'] as const;
export const GLOBAL_RULES_PATH = '.config/openllm/AGENTS.md';

export interface ProjectRules {
  workspaceRules: string;
  workspaceRulesSource: string | null;
  globalRules: string;
  truncated: boolean;
}

export interface RulesOptions {
  /** Maximum characters for workspace + global rules combined. Default 6000. */
  maxChars?: number;
  /** Budget fraction reserved for workspace rules (rest for global). Default 0.75. */
  workspaceFraction?: number;
}

export async function resolveProjectRules(
  workspaceRoot: string,
  readFile: (path: string, workspace: string) => Promise<string> = readWorkspaceFile,
  options: RulesOptions = {}
): Promise<ProjectRules> {
  const { maxChars = 6000, workspaceFraction = 0.75 } = options;

  let workspaceRules = '';
  let workspaceRulesSource: string | null = null;
  for (const candidate of WORKSPACE_RULES_CANDIDATES) {
    try {
      workspaceRules = await readFile(candidate, workspaceRoot);
      workspaceRulesSource = candidate;
      break;
    } catch {
      // try next candidate
    }
  }

  let globalRules = '';
  try {
    // read from user's home directory — Tauri command `read_global_rules`
    globalRules = await readFile(GLOBAL_RULES_PATH, '');
  } catch {
    // no global rules
  }

  const workspaceBudget = Math.floor(maxChars * workspaceFraction);
  const globalBudget = maxChars - workspaceBudget;

  let truncated = false;
  if (workspaceRules.length > workspaceBudget) {
    workspaceRules = workspaceRules.slice(0, workspaceBudget) + '\n... (truncated)';
    truncated = true;
  }
  if (globalRules.length > globalBudget) {
    globalRules = globalRules.slice(0, globalBudget) + '\n... (truncated)';
    truncated = true;
  }

  return { workspaceRules, workspaceRulesSource, globalRules, truncated };
}
```

- [ ] **Step 3: Add Tauri backend command `read_global_rules` (optional v1)**

For the first iteration, avoid new Rust surface. Instead, read global rules from the workspace by resolving the home directory in the frontend. If a Tauri command is preferred later, add it. Skip this step in v1.

- [ ] **Step 4: Wire rules loading into `AgentChatPanel.tsx`**

Replace the existing inline AGENTS.md/CLAUDE.md loading block (`AgentChatPanel.tsx:3271-3286`) with:

```typescript
import { resolveProjectRules } from '../../lib/coding/rules';

// ... inside submit handler, after project context detection ...
const rules = await resolveProjectRules(workspaceRoot);
```

Then update the `workspaceInfo` string (`AgentChatPanel.tsx:3301`) to include global rules:

```typescript
const workspaceInfo = `Current workspace: ${workspaceRoot}${envBlock}${projectContextStr ? '\n' + projectContextStr : ''}${fileTreeStr}${codebaseMapStr ? '\n\n' + codebaseMapStr : ''}${projectMemory ? '\n\nProject memory (OPENLLM.md):\n' + projectMemory : ''}${rules.workspaceRules ? `\n\n## Project Instructions (${rules.workspaceRulesSource})\n${rules.workspaceRules}` : ''}${rules.globalRules ? `\n\n## Global User Instructions\n${rules.globalRules}` : ''}${rules.truncated ? '\n\n(Rules were truncated to fit context budget.)' : ''}`;
```

- [ ] **Step 5: Run tests**

Run: `npx vitest run src/lib/coding/rules.test.ts`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/lib/coding/rules.ts src/lib/coding/rules.test.ts src/components/CodingWindow/AgentChatPanel.tsx
git commit -m "feat(agent): add global rules support and token budget for AGENTS.md / CLAUDE.md"
```

---

## Task 2: Implement Skill System (`SKILL.md`)

**Files:**
- Create: `src/lib/coding/skills.ts`
- Create: `src/lib/coding/skills.test.ts`
- Modify: `src/lib/coding/tools.ts`
- Modify: `src/lib/coding/toolExecutor.ts`
- Modify: `src/components/CodingWindow/AgentChatPanel.tsx`

- [ ] **Step 1: Write the failing test for skill discovery and loading**

```typescript
import { describe, it, expect, vi } from 'vitest';
import { discoverSkills, loadSkill, SkillDefinition } from './skills';

describe('discoverSkills', () => {
  it('finds skills under .openllm/skills and global config', async () => {
    const list = vi.fn(async (_dir: string, _root: string) => {
      if (_dir === '.openllm/skills') return [{ name: 'deploy', type: 'directory', path: '.openllm/skills/deploy' }];
      return [];
    });
    const read = vi.fn(async (_path: string, _root: string) => {
      if (_path === '.openllm/skills/deploy/SKILL.md') {
        return '---\nname: deploy\ndescription: Deploy to staging\n---\n\n1. Run tests\n2. Run deploy script';
      }
      throw new Error('not found');
    });
    const skills = await discoverSkills('/workspace', list, read);
    expect(skills).toHaveLength(1);
    expect(skills[0].name).toBe('deploy');
    expect(skills[0].description).toBe('Deploy to staging');
  });
});
```

Run: `npx vitest run src/lib/coding/skills.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 2: Implement `src/lib/coding/skills.ts`**

```typescript
import { listWorkspaceFiles, readWorkspaceFile } from './tauri';
import type { FileNode } from './tauri';

export interface SkillDefinition {
  name: string;
  description: string;
  content: string;
  source: string;
  license?: string;
  compatibility?: string;
  metadata?: Record<string, string>;
}

const SKILL_DIRS = [
  { base: '.openllm/skills', global: false },
  { base: '.claude/skills', global: false },
  { base: '.agents/skills', global: false },
  { base: '.config/openllm/skills', global: true },
  { base: '.config/claude/skills', global: true },
] as const;

function parseFrontmatter(text: string): { frontmatter: Record<string, string>; body: string } {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) return { frontmatter: {}, body: text };
  const frontmatter: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    if (key) frontmatter[key] = value;
  }
  return { frontmatter, body: match[2] };
}

export async function discoverSkills(
  workspaceRoot: string,
  listFiles: (dir: string, root: string) => Promise<FileNode[]> = listWorkspaceFiles,
  readFile: (path: string, root: string) => Promise<string> = readWorkspaceFile,
): Promise<SkillDefinition[]> {
  const skills: SkillDefinition[] = [];
  const seen = new Set<string>();

  for (const { base, global } of SKILL_DIRS) {
    const root = global ? '' : workspaceRoot;
    let entries: FileNode[];
    try {
      entries = await listFiles(base, root);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.type !== 'directory') continue;
      const skillPath = `${base}/${entry.name}/SKILL.md`;
      try {
        const raw = await readFile(skillPath, root);
        const { frontmatter, body } = parseFrontmatter(raw);
        const name = frontmatter.name || entry.name;
        if (!name || seen.has(name)) continue;
        seen.add(name);
        skills.push({
          name,
          description: frontmatter.description || '',
          content: body.trim(),
          source: skillPath,
          license: frontmatter.license,
          compatibility: frontmatter.compatibility,
          metadata: frontmatter,
        });
      } catch {
        // ignore unreadable skill
      }
    }
  }

  return skills;
}

export function formatSkillDefinitions(skills: SkillDefinition[]): string {
  if (skills.length === 0) return '';
  const lines = ['[AVAILABLE SKILLS]', 'Invoke a skill with the skill tool.'];
  for (const s of skills) {
    lines.push(`- ${s.name}: ${s.description}`);
  }
  return lines.join('\n');
}
```

- [ ] **Step 3: Add `skill` tool to `src/lib/coding/tools.ts`**

Append to `CODING_TOOLS`:

```typescript
{
  name: 'skill',
  description:
    'Load and apply a reusable skill/instruction set. Use this when the user asks for a workflow covered by an available skill, or when you need project-specific procedures. The skill content is injected into the conversation.',
  systemMessageDescription: {
    prefix: 'To invoke a reusable skill, use skill with the skill name.',
    exampleArgs: [['name', 'deploy']],
  },
  parameters: {
    name: {
      type: 'string',
      required: true,
      description: 'Name of the skill to load',
    },
  },
},
```

Also update `READ_ONLY_TOOL_NAMES` and tool allowlists as needed (the `skill` tool should be allowed in all tiers because it only loads text).

- [ ] **Step 4: Wire skill execution in `ToolExecutor`**

In `toolExecutor.ts`, add a private field and public setter:

```typescript
export class ToolExecutor {
  // ... existing fields ...
  private availableSkills: SkillDefinition[] = [];

  setAvailableSkills(skills: SkillDefinition[]): void {
    this.availableSkills = skills;
  }

  // ...
}
```

In `executeTool`, add a branch for `skill`:

```typescript
case 'skill': {
  const name = (args.name as string) || '';
  const skill = this.availableSkills.find((s) => s.name === name);
  if (!skill) {
    const available = this.availableSkills.map((s) => s.name).join(', ') || 'none';
    return { result: `Error: Skill "${name}" not found. Available skills: ${available}` };
  }
  return {
    result: `Skill loaded: ${skill.name}\n${skill.content}`,
  };
}
```

- [ ] **Step 5: Load skills in `AgentChatPanel.tsx` and pass to executor**

Import:

```typescript
import { discoverSkills, formatSkillDefinitions, type SkillDefinition } from '../../lib/coding/skills';
```

In the submit handler (near rules loading), add:

```typescript
const skills = await discoverSkills(workspaceRoot);
const skillsSystemMessage = formatSkillDefinitions(skills);
```

Pass skills to the executor:

```typescript
executor.setAvailableSkills(skills);
```

Inject skills into system prompt context:

```typescript
const workspaceInfo = `Current workspace: ${workspaceRoot}${envBlock}${projectContextStr ? '\n' + projectContextStr : ''}${fileTreeStr}${codebaseMapStr ? '\n\n' + codebaseMapStr : ''}${projectMemory ? '\n\nProject memory (OPENLLM.md):\n' + projectMemory : ''}${rules.workspaceRules ? `\n\n## Project Instructions (${rules.workspaceRulesSource})\n${rules.workspaceRules}` : ''}${rules.globalRules ? `\n\n## Global User Instructions\n${rules.globalRules}` : ''}${skillsSystemMessage ? '\n\n' + skillsSystemMessage : ''}${rules.truncated ? '\n\n(Rules were truncated to fit context budget.)' : ''}`;
```

- [ ] **Step 6: Run tests**

Run: `npx vitest run src/lib/coding/skills.test.ts src/lib/coding/toolExecutor.test.ts`
Expected: PASS for skills; existing ToolExecutor tests should still pass.

- [ ] **Step 7: Commit**

```bash
git add src/lib/coding/skills.ts src/lib/coding/skills.test.ts src/lib/coding/tools.ts src/lib/coding/toolExecutor.ts src/components/CodingWindow/AgentChatPanel.tsx
git commit -m "feat(agent): add SKILL.md skill system with skill tool"
```

---

## Task 3: Implement Auto-Memory

**Files:**
- Create: `src/lib/coding/memory.ts`
- Create: `src/lib/coding/memory.test.ts`
- Modify: `src/components/CodingWindow/AgentChatPanel.tsx`
- Modify: `src/components/CodingWindow/PendingEditsList.tsx` (if memory is written on edit rejection)
- Modify: `src/lib/coding/tauri.ts` (add helper if needed)

- [ ] **Step 1: Write the failing test for memory update**

```typescript
import { describe, it, expect, vi } from 'vitest';
import { updateMemory, loadMemory } from './memory';

describe('updateMemory', () => {
  it('appends a correction note and keeps header', async () => {
    let written = '';
    const read = vi.fn(async () => '# User Preferences\n- Use pnpm\n');
    const write = vi.fn(async (_path: string, content: string, _root: string) => {
      written = content;
    });
    await updateMemory('/workspace', 'Always use semicolons in JS', { readFile: read, writeFile: write });
    expect(written).toContain('Use pnpm');
    expect(written).toContain('Always use semicolons in JS');
  });

  it('creates header when file is empty', async () => {
    let written = '';
    const read = vi.fn(async () => { throw new Error('not found'); });
    const write = vi.fn(async (_path: string, content: string) => { written = content; });
    await updateMemory('/workspace', 'Prefer named exports', { readFile: read, writeFile: write });
    expect(written).toContain('# Auto-Memory');
    expect(written).toContain('Prefer named exports');
  });
});
```

Run: `npx vitest run src/lib/coding/memory.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 2: Implement `src/lib/coding/memory.ts`**

```typescript
import { readWorkspaceFile, writeWorkspaceFile } from './tauri';

export const MEMORY_FILE = '.openllm/memory.md';

export interface MemoryOptions {
  readFile?: (path: string, workspaceRoot: string) => Promise<string>;
  writeFile?: (path: string, content: string, workspaceRoot: string) => Promise<void>;
}

function sanitizeNote(note: string): string {
  return note.trim().replace(/\n+/g, ' ');
}

export async function loadMemory(
  workspaceRoot: string,
  readFile: (path: string, workspaceRoot: string) => Promise<string> = readWorkspaceFile,
): Promise<string> {
  try {
    return await readFile(MEMORY_FILE, workspaceRoot);
  } catch {
    return '';
  }
}

export async function updateMemory(
  workspaceRoot: string,
  note: string,
  options: MemoryOptions = {}
): Promise<void> {
  const readFile = options.readFile ?? readWorkspaceFile;
  const writeFile = options.writeFile ?? writeWorkspaceFile;

  let existing = '';
  try {
    existing = await readFile(MEMORY_FILE, workspaceRoot);
  } catch {
    // file doesn't exist yet
  }

  const header = existing.includes('# Auto-Memory') ? '' : '# Auto-Memory\n\nThis file is automatically updated by OpenLLM based on corrections and preferences you express.\n\n';
  const safeNote = sanitizeNote(note);
  const timestamp = new Date().toISOString().split('T')[0];
  const newEntry = `- ${timestamp}: ${safeNote}`;
  const updated = existing || header + existing;
  const content = updated.trimEnd() + '\n' + newEntry + '\n';

  await writeFile(MEMORY_FILE, content, workspaceRoot);
}
```

- [ ] **Step 3: Wire memory into the system prompt**

In `AgentChatPanel.tsx`, replace the existing `OPENLLM.md` / `.openllm.md` memory loading with a call to `loadMemory`:

```typescript
import { loadMemory, MEMORY_FILE } from '../../lib/coding/memory';

// ... inside submit handler ...
const projectMemory = await loadMemory(workspaceRoot);
```

Update the memory section of `workspaceInfo` to use `MEMORY_FILE` label:

```typescript
${projectMemory ? `\n\nProject memory (${MEMORY_FILE}):\n${projectMemory}` : ''}
```

- [ ] **Step 4: Write memory on user corrections**

When the user rejects a pending edit or types a corrective message, append a note. For now, hook into the reject handler in `AgentChatPanel.tsx`. Find `onRejectEdit` usage and after rejection, write:

```typescript
await updateMemory(workspaceRoot, `User rejected edit to ${edit.path}: ${edit.description}. Do not re-apply this pattern without asking.`);
```

For broader corrections from chat input, add a lightweight heuristic: if the user's message starts with "No," or "Actually," or "Don't," append it to memory. Place this near the submit handler before invoking the agent loop:

```typescript
if (/^(no|actually|don't|do not|wrong|incorrect)\b/i.test(currentInput.trim())) {
  await updateMemory(workspaceRoot, currentInput).catch(() => {});
}
```

- [ ] **Step 5: Run tests**

Run: `npx vitest run src/lib/coding/memory.test.ts`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/lib/coding/memory.ts src/lib/coding/memory.test.ts src/components/CodingWindow/AgentChatPanel.tsx
git commit -m "feat(agent): add auto-memory that records corrections in .openllm/memory.md"
```

---

## Task 4: Structured Verification Gate

**Files:**
- Modify: `src/lib/coding/verification.ts`
- Create: `src/lib/coding/verification.test.ts` (extend existing)
- Modify: `src/components/CodingWindow/AgentChatPanel.tsx`
- Modify: `src/lib/coding/agentState.ts`

- [ ] **Step 1: Write the failing test for verification gate**

```typescript
import { describe, it, expect, vi } from 'vitest';
import { runVerificationGate, VerificationResult } from './verification';

describe('runVerificationGate', () => {
  it('returns success when all commands exit 0', async () => {
    const runner = vi.fn(async (cmd: string) => ({ stdout: 'ok', stderr: '', exitCode: 0, command: cmd }));
    const result = await runVerificationGate(['tsc --noEmit'], runner);
    expect(result.success).toBe(true);
  });

  it('returns failure and captured output when a command fails', async () => {
    const runner = vi.fn(async (cmd: string) => ({ stdout: '', stderr: 'error', exitCode: 1, command: cmd }));
    const result = await runVerificationGate(['tsc --noEmit'], runner);
    expect(result.success).toBe(false);
    expect(result.results[0].output).toContain('error');
  });
});
```

Run: `npx vitest run src/lib/coding/verification.test.ts`
Expected: FAIL — `runVerificationGate` does not exist.

- [ ] **Step 2: Extend `src/lib/coding/verification.ts`**

```typescript
export interface VerificationResult {
  success: boolean;
  results: { command: string; output: string; exitCode: number }[];
  summary: string;
}

export type CommandRunner = (command: string, options?: { timeout?: number }) => Promise<{ stdout: string; stderr: string; exitCode: number; command: string }>;

export async function runVerificationGate(
  commands: string[],
  runCommand: CommandRunner,
): Promise<VerificationResult> {
  const results: VerificationResult['results'] = [];
  for (const command of commands) {
    const { stdout, stderr, exitCode } = await runCommand(command, { timeout: 60 });
    const output = [stdout, stderr].filter(Boolean).join('\n');
    results.push({ command, output, exitCode });
    if (exitCode !== 0) {
      return {
        success: false,
        results,
        summary: `Verification failed: \`${command}\` exited with ${exitCode}.\n\n${output}`,
      };
    }
  }
  return {
    success: true,
    results,
    summary: `All ${results.length} verification command(s) passed.`,
  };
}
```

- [ ] **Step 3: Add verification orchestration to agent loop**

In `AgentChatPanel.tsx`, after a tool execution that writes/edits files, collect edited files and run verification. Find the place where `editedFilesThisRun` is updated and insert:

```typescript
import { inferVerificationCommands, runVerificationGate } from '../../lib/coding/verification';

// After a write/edit/patch tool succeeds and editedFilesThisRun changes:
const verificationCommands = inferVerificationCommands(Array.from(editedFilesThisRun), projectContext);
if (verificationCommands.length > 0 && currentAgentMode !== 'plan') {
  const commandStrings = verificationCommands.map((c) => c.command);
  const result = await runVerificationGate(commandStrings, async (cmd, opts) => {
    const output = await executor.executeTool('run_command', { command: cmd, max_time_secs: opts?.timeout ?? 60 });
    // parse run_command output — this is a simplification; actual implementation needs to match run_command return shape
    return { stdout: output.result, stderr: '', exitCode: 0, command: cmd };
  });
  if (!result.success) {
    setAgentPhase(AgentPhase.repair);
    // Inject failure summary as a system/tool message so next turn repairs it
    lastToolResults.push(`[VERIFICATION FAILED]\n${result.summary}`);
  } else {
    verificationResults.push(result.summary);
  }
}
```

Note: The actual `run_command` result shape from `ToolExecutor.executeTool` returns `{ result: string }`. You will need to parse exit code from the result string or extend `run_command` to return structured output. For the plan, assume a follow-up task refactors `run_command` to return `{ stdout, stderr, exitCode }`. In v1, parse the exit code from the result text if it includes it.

- [ ] **Step 4: Add `repair` phase label**

`agentState.ts` already has `repair = 'repair'` in `AgentPhase` and label "Repairing". Confirm it is present; if not, add it.

- [ ] **Step 5: Run tests**

Run: `npx vitest run src/lib/coding/verification.test.ts`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/lib/coding/verification.ts src/lib/coding/verification.test.ts src/components/CodingWindow/AgentChatPanel.tsx src/lib/coding/agentState.ts
git commit -m "feat(agent): structured verification gate with auto-repair phase"
```

---

## Task 5: Git Tools Integration

**Files:**
- Create: `src/lib/coding/gitTools.ts`
- Create: `src/lib/coding/gitTools.test.ts`
- Modify: `src/lib/coding/tools.ts`
- Modify: `src/lib/coding/toolExecutor.ts`
- Modify: Tauri Rust backend (`src-tauri/src/lib.rs` or new command module)

- [ ] **Step 1: Write the failing test for git status parsing**

```typescript
import { describe, it, expect } from 'vitest';
import { parseGitStatus } from './gitTools';

describe('parseGitStatus', () => {
  it('parses porcelain status output', () => {
    const output = ' M src/index.ts\n?? src/new.ts\nA  src/added.ts';
    const status = parseGitStatus(output);
    expect(status.modified).toContain('src/index.ts');
    expect(status.untracked).toContain('src/new.ts');
    expect(status.staged).toContain('src/added.ts');
  });
});
```

Run: `npx vitest run src/lib/coding/gitTools.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 2: Implement `src/lib/coding/gitTools.ts`**

```typescript
export interface GitStatus {
  branch: string;
  modified: string[];
  staged: string[];
  untracked: string[];
  ahead: number;
  behind: number;
}

export function parseGitStatus(porcelain: string, branchInfo: string = ''): GitStatus {
  const modified: string[] = [];
  const staged: string[] = [];
  const untracked: string[] = [];

  for (const line of porcelain.split('\n').filter((l) => l.length >= 4)) {
    const index = line[0];
    const worktree = line[1];
    const file = line.slice(3);
    if (index !== ' ' && index !== '?') staged.push(file);
    if (worktree !== ' ') modified.push(file);
    if (index === '?' && worktree === '?') untracked.push(file);
  }

  const branchMatch = branchInfo.match(/^## ([^\.\s]+)(?:\.\.\.[^\[]*)?(?:\[ahead (\d+), behind (\d+)\])?/m);
  const ahead = parseInt(branchMatch?.[2] || '0', 10);
  const behind = parseInt(branchMatch?.[3] || '0', 10);

  return {
    branch: branchMatch?.[1] || 'unknown',
    modified,
    staged,
    untracked,
    ahead,
    behind,
  };
}
```

- [ ] **Step 3: Add git tools to `src/lib/coding/tools.ts`**

Add to `CODING_TOOLS`:

```typescript
{
  name: 'git_status',
  description: 'Show the current git status: modified, staged, untracked files and branch.',
  parameters: {},
},
{
  name: 'git_diff',
  description: 'Show the diff for staged and unstaged changes.',
  parameters: {
    staged: { type: 'boolean', required: false, description: 'Show staged diff instead of unstaged' },
  },
},
{
  name: 'git_commit',
  description: 'Commit staged changes with a message.',
  parameters: {
    message: { type: 'string', required: true, description: 'Commit message' },
  },
},
{
  name: 'git_branch',
  description: 'List branches or create a new branch.',
  parameters: {
    create: { type: 'string', required: false, description: 'Create a new branch with this name' },
  },
},
```

- [ ] **Step 4: Add Tauri Rust command `run_git_command`**

In `src-tauri/src/lib.rs` (or a new `src-tauri/src/git.rs`), add:

```rust
#[tauri::command]
async fn run_git_command(workspace_root: String, args: Vec<String>) -> Result<String, String> {
    let output = std::process::Command::new("git")
        .arg("-C")
        .arg(&workspace_root)
        .args(&args)
        .output()
        .map_err(|e| e.to_string())?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !output.status.success() {
        return Err(format!("git failed: {}", stderr));
    }
    Ok(format!("{}{}", stdout, stderr))
}
```

Register it in `tauri::Builder`.

- [ ] **Step 5: Add frontend wrapper in `src/lib/coding/tauri.ts`**

```typescript
export async function runGitCommand(workspaceRoot: string, args: string[]): Promise<string> {
  return await invoke<string>('run_git_command', { workspaceRoot, args });
}
```

- [ ] **Step 6: Wire git tools in `ToolExecutor`**

In `executeTool`, add cases:

```typescript
case 'git_status': {
  const porcelain = await runGitCommand(this.workspaceRoot, ['status', '--porcelain', '-b']);
  const status = parseGitStatus(porcelain);
  return { result: JSON.stringify(status, null, 2) };
}
case 'git_diff': {
  const staged = args.staged ? ['--staged'] : [];
  const diff = await runGitCommand(this.workspaceRoot, ['diff', ...staged]);
  return { result: diff || 'No diff.' };
}
case 'git_commit': {
  const message = String(args.message || '');
  const result = await runGitCommand(this.workspaceRoot, ['commit', '-m', message]);
  return { result };
}
case 'git_branch': {
  if (args.create) {
    const result = await runGitCommand(this.workspaceRoot, ['checkout', '-b', String(args.create)]);
    return { result };
  }
  const result = await runGitCommand(this.workspaceRoot, ['branch', '--list']);
  return { result };
}
```

- [ ] **Step 7: Run tests**

Run: `npx vitest run src/lib/coding/gitTools.test.ts`
Expected: PASS

- [ ] **Step 8: Commit**

```bash
git add src/lib/coding/gitTools.ts src/lib/coding/gitTools.test.ts src/lib/coding/tools.ts src/lib/coding/toolExecutor.ts src/lib/coding/tauri.ts src-tauri/src/lib.rs
git commit -m "feat(agent): add git_status, git_diff, git_commit, git_branch tools"
```

---

## Task 6: Tiered Approval Model

**Files:**
- Modify: `src/lib/coding/permissions.ts`
- Modify: `src/components/CodingWindow/AgentChatPanel.tsx`
- Modify: `src/lib/coding/toolExecutor.ts`

- [ ] **Step 1: Add trust levels to permissions**

In `permissions.ts`, add:

```typescript
export type TrustLevel = 'read-only' | 'workspace-write' | 'full-access';

export const TRUST_LEVEL_PERMISSIONS: Record<TrustLevel, Record<string, ToolPermission>> = {
  'read-only': {
    read_file: 'allow',
    list_directory: 'allow',
    search_code: 'allow',
    glob: 'allow',
    grep: 'allow',
    lsp: 'allow',
    webfetch: 'ask',
    websearch: 'ask',
    attempt_completion: 'allow',
    todowrite: 'allow',
  },
  'workspace-write': {
    ...DEFAULT_PERMISSIONS,
    run_command: 'ask',
    run_tests: 'ask',
    delete_path: 'ask',
    rename_path: 'ask',
    apply_patch: 'ask',
    batch_patch: 'ask',
    webfetch: 'ask',
    websearch: 'ask',
    task: 'ask',
  },
  'full-access': {
    ...DEFAULT_PERMISSIONS,
    run_command: 'allow',
    run_tests: 'allow',
    delete_path: 'allow',
    rename_path: 'allow',
    webfetch: 'allow',
    websearch: 'allow',
    task: 'allow',
  },
};

export function getPermissionsForTrustLevel(level: TrustLevel): PermissionsMap {
  return { ...TRUST_LEVEL_PERMISSIONS[level] };
}
```

- [ ] **Step 2: Add workspace-trust prompt on first open**

In `AgentChatPanel.tsx`, when a workspace is opened and no saved trust level exists, show a simple inline trust selector (read-only / workspace-write / full-access) before the first agent run. Store the choice in `permissions.ts` via `savePermission` for the special key `_trustLevel`.

- [ ] **Step 3: Load trust level when creating executor**

In `AgentChatPanel.tsx`, where the `ToolExecutor` is created and permissions loaded, load the trust level and apply it:

```typescript
import { getPermissionsForTrustLevel, type TrustLevel } from '../../lib/coding/permissions';

const trustLevel = (savedPermissions._trustLevel as TrustLevel) || 'workspace-write';
const basePerms = getPermissionsForTrustLevel(trustLevel);
const perms = { ...basePerms, ...savedPermissions };
executor.setPermissions(perms);
```

- [ ] **Step 4: Update UI mode selector**

Map the existing `agentMode` states:
- `plan` → trust `read-only` + plan prompt
- `build` → trust `workspace-write`
- `auto` → trust `full-access`

This keeps the existing UI while giving it a coherent permission model.

- [ ] **Step 5: Run tests**

Run: `npx vitest run src/lib/coding/permissions.test.ts`
Expected: PASS (add tests if file doesn't exist).

- [ ] **Step 6: Commit**

```bash
git add src/lib/coding/permissions.ts src/components/CodingWindow/AgentChatPanel.tsx src/lib/coding/toolExecutor.ts
git commit -m "feat(agent): tiered approval model (read-only / workspace-write / full-access)"
```

---

## Self-Review

**Spec coverage:**
- Project rules enhancement ✅ Task 1
- Skill system ✅ Task 2
- Auto-memory ✅ Task 3
- Structured verification gate ✅ Task 4
- Git tools ✅ Task 5
- Tiered approvals ✅ Task 6

**Placeholder scan:**
- No `TBD` or `TODO` in steps.
- One known simplification: `runVerificationGate` uses `run_command` result parsing; a follow-up task should refactor `run_command` to return structured output.

**Type consistency:**
- `SkillDefinition` used in `skills.ts`, `tools.ts`, `toolExecutor.ts`, and `AgentChatPanel.tsx` matches.
- `TrustLevel` used in `permissions.ts` and `AgentChatPanel.tsx` matches.

**Risk:**
- The `skill` tool adds a new tool name. Ensure model-tier allowlists include it (it is read-only).
- Git tools require a Rust command; if Tauri build fails, fall back to `run_command('git ...')` in `ToolExecutor` for v1.

---

## Execution Handoff

**Plan complete and saved to:** `/mnt/c/Users/saadq/OneDrive/Documents/code/startups/OPENLLM/.kimchi/docs/plans/2026-07-02-openllm-agent-phase-a-project-knowledge-and-verification.md`

**Two execution options:**

1. **Subagent-Driven (recommended)** — I dispatch a fresh subagent per task, review between tasks, fast iteration.
2. **Inline Execution** — Execute tasks in this session using executing-plans, batch execution with checkpoints.

**Which approach?**
