/**
 * Serializable PromptContext — first-class, inspectable system prompt context.
 *
 * Modeled on Grok Build's xai-grok-agent/prompt/context.rs (1,432 lines).
 * Captures ALL inputs to prompt rendering as a serializable struct so users
 * can dump it as JSON and inspect individual sections.
 *
 * Provides:
 *   - Structured prompt sections (identity, tools, workspace, memory, etc.)
 *   - Template override system
 *   - Audience-aware rendering (compacted for subagents)
 *   - AGENTS.md → system-reminder injection
 *   - JSON serialization for debugging
 */

// ── Types ──

export type PromptAudience = 'primary' | 'subagent' | 'compacted';

export type PromptMode = 'full' | 'concise' | 'minimal';

export interface PromptSection {
  id: string;
  title: string;
  content: string;
  /** Whether this section is included for subagents. */
  includeForSubagents: boolean;
  /** Priority (higher = more important, kept during truncation). */
  priority: number;
}

export interface TemplateOverride {
  /** Section id to override. */
  sectionId: string;
  /** Replacement content (or null to remove the section). */
  content: string | null;
}

export interface AgentsMdConfig {
  /** Raw AGENTS.md content. */
  content: string;
  /** Parsed trust boundaries. */
  trustBoundaries: string[];
  /** Parsed rules. */
  rules: string[];
}

export interface PromptContextData {
  /** Agent name. */
  agentName: string;
  /** Agent description. */
  agentDescription: string;
  /** Prompt mode. */
  mode: PromptMode;
  /** Target audience. */
  audience: PromptAudience;
  /** Workspace root path. */
  workspaceRoot: string;
  /** Current working directory. */
  cwd: string;
  /** OS platform. */
  platform: string;
  /** Model name. */
  model: string;
  /** Available tool names. */
  toolNames: string[];
  /** AGENTS.md config, if present. */
  agentsMd?: AgentsMdConfig;
  /** Memory block to inject. */
  memoryBlock?: string;
  /** Skills block to inject. */
  skillsBlock?: string;
  /** Project context (language, framework, etc.). */
  projectContext?: string;
  /** Custom sections added by plugins/hooks. */
  customSections: PromptSection[];
  /** Template overrides. */
  overrides: TemplateOverride[];
  /** Timestamp of context creation. */
  createdAt: string;
}

// ── Default sections ──

function buildDefaultSections(ctx: PromptContextData): PromptSection[] {
  const sections: PromptSection[] = [];

  // Identity
  sections.push({
    id: 'identity',
    title: 'Identity',
    content: `You are ${ctx.agentName}, a coding agent. ${ctx.agentDescription}`,
    includeForSubagents: true,
    priority: 100,
  });

  // Environment
  sections.push({
    id: 'environment',
    title: 'Environment',
    content: [
      `Platform: ${ctx.platform}`,
      `Workspace: ${ctx.workspaceRoot}`,
      `CWD: ${ctx.cwd}`,
      `Model: ${ctx.model}`,
    ].join('\n'),
    includeForSubagents: true,
    priority: 90,
  });

  // Tools
  sections.push({
    id: 'tools',
    title: 'Available Tools',
    content: `Tools: ${ctx.toolNames.join(', ')}`,
    includeForSubagents: true,
    priority: 85,
  });

  // AGENTS.md
  if (ctx.agentsMd && ctx.agentsMd.content) {
    sections.push({
      id: 'agents_md',
      title: 'Project Rules (AGENTS.md)',
      content: ctx.agentsMd.content,
      includeForSubagents: true,
      priority: 95,
    });
  }

  // Memory
  if (ctx.memoryBlock) {
    sections.push({
      id: 'memory',
      title: 'Project Memory',
      content: ctx.memoryBlock,
      includeForSubagents: false,
      priority: 70,
    });
  }

  // Skills
  if (ctx.skillsBlock) {
    sections.push({
      id: 'skills',
      title: 'Available Skills',
      content: ctx.skillsBlock,
      includeForSubagents: false,
      priority: 60,
    });
  }

  // Project context
  if (ctx.projectContext) {
    sections.push({
      id: 'project_context',
      title: 'Project Context',
      content: ctx.projectContext,
      includeForSubagents: true,
      priority: 75,
    });
  }

  // Custom sections
  sections.push(...ctx.customSections);

  return sections;
}

// ── PromptContext class ──

export class PromptContext {
  private data: PromptContextData;

  constructor(data: PromptContextData) {
    this.data = data;
  }

  /** Create a PromptContext with sensible defaults. */
  static create(opts: {
    agentName: string;
    agentDescription?: string;
    workspaceRoot: string;
    cwd?: string;
    platform?: string;
    model?: string;
    toolNames?: string[];
    mode?: PromptMode;
    audience?: PromptAudience;
  }): PromptContext {
    return new PromptContext({
      agentName: opts.agentName,
      agentDescription: opts.agentDescription ?? 'An AI coding assistant.',
      mode: opts.mode ?? 'full',
      audience: opts.audience ?? 'primary',
      workspaceRoot: opts.workspaceRoot,
      cwd: opts.cwd ?? opts.workspaceRoot,
      platform: opts.platform ?? detectPlatform(),
      model: opts.model ?? 'local',
      toolNames: opts.toolNames ?? [],
      customSections: [],
      overrides: [],
      createdAt: new Date().toISOString(),
    });
  }

  /** Add a custom section. */
  addSection(section: PromptSection): void {
    this.data.customSections.push(section);
  }

  /** Add a template override. */
  addOverride(override: TemplateOverride): void {
    this.data.overrides.push(override);
  }

  /** Set AGENTS.md content. */
  setAgentsMd(content: string, trustBoundaries: string[] = [], rules: string[] = []): void {
    this.data.agentsMd = { content, trustBoundaries, rules };
  }

  /** Set memory block. */
  setMemoryBlock(block: string): void {
    this.data.memoryBlock = block;
  }

  /** Set skills block. */
  setSkillsBlock(block: string): void {
    this.data.skillsBlock = block;
  }

  /** Set project context. */
  setProjectContext(context: string): void {
    this.data.projectContext = context;
  }

  /** Change the audience (for subagent rendering). */
  withAudience(audience: PromptAudience): PromptContext {
    return new PromptContext({ ...this.data, audience });
  }

  /** Change the mode. */
  withMode(mode: PromptMode): PromptContext {
    return new PromptContext({ ...this.data, mode });
  }

  /** Render the full system prompt. */
  render(): string {
    let sections = buildDefaultSections(this.data);

    // Apply overrides
    for (const override of this.data.overrides) {
      if (override.content === null) {
        sections = sections.filter((s) => s.id !== override.sectionId);
      } else {
        const section = sections.find((s) => s.id === override.sectionId);
        if (section) {
          section.content = override.content;
        }
      }
    }

    // Filter by audience
    if (this.data.audience === 'subagent' || this.data.audience === 'compacted') {
      sections = sections.filter((s) => s.includeForSubagents);
    }

    // Sort by priority (highest first)
    sections.sort((a, b) => b.priority - a.priority);

    // Mode-based truncation
    if (this.data.mode === 'minimal') {
      sections = sections.filter((s) => s.priority >= 90);
    } else if (this.data.mode === 'concise') {
      sections = sections.filter((s) => s.priority >= 70);
    }

    // Render
    const parts = sections.map((s) => {
      if (this.data.mode === 'minimal') {
        return s.content;
      }
      return `## ${s.title}\n${s.content}`;
    });

    return parts.join('\n\n');
  }

  /** Render AGENTS.md as a system-reminder block for user-message injection. */
  renderAgentsMdReminder(): string | null {
    if (!this.data.agentsMd?.content) return null;

    const content = this.data.audience === 'subagent'
      ? this.data.agentsMd.content.slice(0, 2000) // Compact for subagents
      : this.data.agentsMd.content;

    return `<system-reminder>\n${content}\n</system-reminder>`;
  }

  /** Serialize to JSON for inspection/debugging. */
  toJSON(): string {
    return JSON.stringify(this.data, null, 2);
  }

  /** Deserialize from JSON. */
  static fromJSON(json: string): PromptContext {
    return new PromptContext(JSON.parse(json) as PromptContextData);
  }

  /** Get the raw data (for inspection). */
  getData(): PromptContextData {
    return { ...this.data };
  }

  /** Get a specific section by id. */
  getSection(id: string): PromptSection | undefined {
    return buildDefaultSections(this.data).find((s) => s.id === id);
  }

  /** List all section ids. */
  getSectionIds(): string[] {
    return buildDefaultSections(this.data).map((s) => s.id);
  }
}

function detectPlatform(): string {
  if (typeof navigator !== 'undefined') {
    return navigator.platform || 'unknown';
  }
  return 'unknown';
}
