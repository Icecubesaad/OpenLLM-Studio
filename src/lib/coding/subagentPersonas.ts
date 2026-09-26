/**
 * Subagent Personas & Roles — config resolution for subagent spawning.
 *
 * Modeled on Grok Build's xai-grok-subagent-resolution crate.
 */

import { readWorkspaceFile } from './tauri';

// ── Types ──

export type CapabilityMode = 'full' | 'code-only' | 'read-only' | 'chat-only';

export interface SubagentPersona {
  name: string;
  description?: string;
  instructions?: string;
  instructionsFile?: string;
  model?: string;
  capabilityMode?: CapabilityMode;
  tools?: string[];
  maxSteps?: number;
}

export interface SubagentRole {
  name: string;
  description?: string;
  promptFile?: string;
  prompt?: string;
  toolPolicy?: {
    add?: string[];
    remove?: string[];
  };
  capabilityMode?: CapabilityMode;
  model?: string;
}

export interface EffectiveRuntimeConfig {
  model?: string;
  capabilityMode: CapabilityMode;
  tools?: string[];
  maxSteps?: number;
  instructions: string;
  personaName?: string;
  roleName?: string;
}

export interface ResolutionContext {
  parentModel?: string;
  parentCapabilityMode?: CapabilityMode;
  parentTools?: string[];
  personas: SubagentPersona[];
  roles: SubagentRole[];
}

export interface SpawnOverrides {
  model?: string;
  capabilityMode?: CapabilityMode;
  tools?: string[];
  maxSteps?: number;
  instructions?: string;
  persona?: string;
  role?: string;
}

// ── Config resolution ──

export function resolveEffectiveConfig(
  overrides: SpawnOverrides,
  ctx: ResolutionContext,
): EffectiveRuntimeConfig {
  const persona = overrides.persona
    ? ctx.personas.find((p) => p.name === overrides.persona)
    : undefined;

  const role = overrides.role
    ? ctx.roles.find((r) => r.name === overrides.role)
    : undefined;

  const model = overrides.model ?? role?.model ?? persona?.model ?? ctx.parentModel;

  const capabilityMode =
    overrides.capabilityMode ??
    role?.capabilityMode ??
    persona?.capabilityMode ??
    ctx.parentCapabilityMode ??
    'full';

  let tools = overrides.tools ?? persona?.tools ?? ctx.parentTools;
  if (role?.toolPolicy) {
    tools = applyToolPolicy(tools ?? [], role.toolPolicy);
  }

  const maxSteps = overrides.maxSteps ?? persona?.maxSteps ?? 50;

  const instructionParts: string[] = [];
  if (overrides.instructions) instructionParts.push(overrides.instructions);
  if (role?.prompt) instructionParts.push(role.prompt);
  if (persona?.instructions) instructionParts.push(persona.instructions);

  return {
    model,
    capabilityMode,
    tools,
    maxSteps,
    instructions: instructionParts.join('\n\n'),
    personaName: persona?.name,
    roleName: role?.name,
  };
}

function applyToolPolicy(
  baseTools: string[],
  policy: { add?: string[]; remove?: string[] },
): string[] {
  let tools = [...baseTools];
  if (policy.remove) {
    tools = tools.filter((t) => !policy.remove!.includes(t));
  }
  if (policy.add) {
    tools = [...new Set([...tools, ...policy.add])];
  }
  return tools;
}

// ── Capability mode intersection ──

const CAPABILITY_HIERARCHY: Record<CapabilityMode, number> = {
  'read-only': 0,
  'chat-only': 1,
  'code-only': 2,
  'full': 3,
};

export function intersectCapabilityModes(
  a: CapabilityMode,
  b: CapabilityMode,
): CapabilityMode {
  return CAPABILITY_HIERARCHY[a] <= CAPABILITY_HIERARCHY[b] ? a : b;
}

// ── Instruction loading ──

export async function loadPersonaInstructions(
  persona: SubagentPersona,
  workspaceRoot: string,
): Promise<string> {
  const parts: string[] = [];
  if (persona.instructions) parts.push(persona.instructions);
  if (persona.instructionsFile) {
    try {
      const content = await readWorkspaceFile(persona.instructionsFile, workspaceRoot);
      parts.push(content);
    } catch {
      // File not found
    }
  }
  return parts.join('\n\n');
}

export async function loadRolePrompt(
  role: SubagentRole,
  workspaceRoot: string,
): Promise<string> {
  if (role.prompt) return role.prompt;
  if (role.promptFile) {
    try {
      return await readWorkspaceFile(role.promptFile, workspaceRoot);
    } catch {
      return '';
    }
  }
  return '';
}

// ── Resume validation ──

export interface ResumeSourceData {
  personaName?: string;
  roleName?: string;
  model?: string;
}

export interface ResumeValidationError {
  field: string;
  message: string;
}

export function validateResumeIdentity(
  resume: ResumeSourceData,
  original: ResumeSourceData,
): ResumeValidationError[] {
  const errors: ResumeValidationError[] = [];
  if (resume.personaName !== original.personaName) {
    errors.push({
      field: 'persona',
      message: `Persona mismatch: resume="${resume.personaName}" original="${original.personaName}"`,
    });
  }
  if (resume.roleName !== original.roleName) {
    errors.push({
      field: 'role',
      message: `Role mismatch: resume="${resume.roleName}" original="${original.roleName}"`,
    });
  }
  return errors;
}

// ── Agent definition discovery ──

export interface AgentDefinitionFile {
  name: string;
  path: string;
  description?: string;
  gated: boolean;
}

export async function discoverAgentDefinitions(
  workspaceRoot: string,
): Promise<AgentDefinitionFile[]> {
  const { globSearch } = await import('./tauri');
  const definitions: AgentDefinitionFile[] = [];
  try {
    const files = await globSearch(workspaceRoot, '.openllm/agents/*.md');
    for (const file of files || []) {
      const filePath = typeof file === 'string' ? file : file.path;
      const name = filePath.split('/').pop()?.replace(/\.md$/, '') ?? '';
      definitions.push({ name, path: filePath, gated: false });
    }
  } catch {
    // No agents directory
  }
  return definitions;
}

export function gateAgentDefinition(
  def: AgentDefinitionFile,
  _ctx: { capabilityMode: CapabilityMode },
): { available: boolean; reason?: string } {
  if (def.gated) {
    return { available: false, reason: 'Agent definition is gated' };
  }
  return { available: true };
}

// ── Built-in personas ──

export const BUILT_IN_PERSONAS: SubagentPersona[] = [
  {
    name: 'coder',
    description: 'General-purpose coding agent',
    capabilityMode: 'full',
    instructions: 'You are a coding agent. Write, edit, and debug code.',
  },
  {
    name: 'reviewer',
    description: 'Code review agent (read-only)',
    capabilityMode: 'read-only',
    instructions: 'You are a code reviewer. Read code and provide feedback. Do not modify files.',
  },
  {
    name: 'researcher',
    description: 'Research agent (web + read)',
    capabilityMode: 'chat-only',
    instructions: 'You are a research agent. Search the web and read files to answer questions.',
  },
  {
    name: 'tester',
    description: 'Testing agent (code + terminal)',
    capabilityMode: 'code-only',
    instructions: 'You are a testing agent. Write and run tests. Focus on test coverage.',
  },
];

export const BUILT_IN_ROLES: SubagentRole[] = [
  {
    name: 'worker',
    description: 'Default worker role',
    toolPolicy: { remove: ['spawn_subagent'] },
  },
  {
    name: 'orchestrator',
    description: 'Can spawn sub-tasks',
    toolPolicy: { add: ['spawn_subagent'] },
  },
];
